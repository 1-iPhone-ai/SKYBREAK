/**
 * Movement, traversal and camera proof. Everything runs through the real
 * controller; water exits, the practice course, windows and fallen masts use the
 * real island; render rates drive the real input layer with real key edges.
 */
import { Matrix4, Ray, Vector3, type BufferGeometry } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, type Settings } from '../src/app/settings';
import { cuesForEvent } from '../src/audio/cues';
import { createBots } from '../src/bots';
import { createInputSystem } from '../src/input/input';
import type { InputFrameInfo } from '../src/input/types';
import { gorgeAt } from '../src/map/heightfield';
import { buildIsland } from '../src/map/island';
import { DAM, QUAY } from '../src/map/layout';
import type { MapData } from '../src/map/types';
import { CameraRig } from '../src/render/camera';
import { buildParts } from '../src/render/characters/models';
import { createAnim, poseActor, Solved, solve, type PoseResult } from '../src/render/characters/rig';
import { Effects } from '../src/render/effects/effects';
import { QUALITY } from '../src/render/quality';
import type { ViewState } from '../src/render/types';
import { distXZ, v3, yawFromDir, type Vec3 } from '../src/shared/math';
import { cameraPose } from '../src/sim/combat/aim';
import { chestPoint, headCenter, rayActor } from '../src/sim/combat/hitbox';
import { giveContent, weaponStack } from '../src/sim/combat/inventory';
import type { GameEvent } from '../src/sim/events';
import type { Sim } from '../src/sim/sim';
import { HEARING, MOVEMENT as M, SIM_DT } from '../src/sim/tuning';
import type { Actor, ActorCommand, MoveState } from '../src/sim/types';
import type { ColliderDef } from '../src/sim/world/collider';
import type { Frame } from '../src/ui/hud/frame';
import { Vitals } from '../src/ui/hud/vitals';
import { cmd, flatMap, makeSim, type FlatMapOptions } from './helpers';
import { FakeDocument, FakeTarget, makePad, type FakePad } from './inputFakes';

const island = buildIsland();
const seconds = (s: number) => Math.round(s / SIM_DT);

const box = (x0: number, x1: number, z0: number, z1: number, y0: number, y1: number): ColliderDef => ({
  shape: 'box',
  x: (x0 + x1) / 2,
  z: (z0 + z1) / 2,
  y0,
  y1,
  hx: (x1 - x0) / 2,
  hz: (z1 - z0) / 2,
  surface: 'wood',
  visual: 'deck',
});

function stage(opts: FlatMapOptions = {}, spawn = v3(), count = 1) {
  const sim = makeSim({ map: flatMap({ half: 128, ...opts }), count });
  const a = sim.actor(0);
  sim.placeActor(a, spawn, 0);
  const events: GameEvent[] = [];
  const drive = (ticks: number, input: (t: number) => Partial<ActorCommand> = () => ({}), until?: () => boolean): number => {
    for (let t = 0; t < ticks; t++) {
      sim.step([cmd(sim, 0, input(t))]);
      events.push(...sim.takeEvents());
      if (until?.()) return t + 1;
    }
    return ticks;
  };
  return { sim, a, events, drive };
}

const speed = (a: Actor) => Math.hypot(a.vel.x, a.vel.z);
const embedded = (sim: Sim, a: Actor) => {
  const o = sim.world.overlapCylinder(a.pos.x, a.pos.z, a.pos.y + 0.05, a.pos.y + a.height - 0.05, M.radius - 0.02);
  return o !== null && o !== 'terrain';
};

/** View angles that put the camera ray (which starts at the shoulder) on a point. */
function reticleAt(sim: Sim, a: Actor, point: Vec3): { yaw: number; pitch: number } {
  let yaw = yawFromDir(point.x - a.pos.x, point.z - a.pos.z);
  let pitch = 0;
  for (let i = 0; i < 8; i++) {
    const cam = cameraPose(sim.world, { ...a, yaw, pitch, weapon: { ...a.weapon, recoilPitch: 0, recoilYaw: 0 } });
    const dx = point.x - cam.origin.x;
    const dz = point.z - cam.origin.z;
    yaw = yawFromDir(dx, dz);
    pitch = Math.atan2(point.y - cam.origin.y, Math.hypot(dx, dz));
  }
  return { yaw, pitch };
}

const view = (yaw: number, pitch = 0, dt = SIM_DT): ViewState => ({
  dt,
  time: 0,
  alpha: 1,
  camera: { mode: 'follow', actorId: 0, yaw, pitch },
  buildPreview: null,
  editOverlay: null,
  bracePreview: null,
  targetedPiece: null,
  waypoint: null,
  debugPath: null,
});

// ---------------------------------------------------------------- water on the island

/** Puts a swimmer at `start` and steers along the waypoints, pressing jump twice a second. */
function swimOut(start: { x: number; z: number }, route: { x: number; z: number }[], goalY: number) {
  const sim = makeSim({ map: island });
  const a = sim.actor(0);
  sim.placeActor(a, v3(start.x, island.waterLevel - M.swimFloatDepth, start.z), 0);
  a.move = 'swim';
  a.grounded = false;
  let next = 0;
  for (let t = 0; t < seconds(90); t++) {
    while (next < route.length - 1 && Math.hypot(route[next]!.x - a.pos.x, route[next]!.z - a.pos.z) < 1.2) next++;
    const w = route[next]!;
    const jump = t % 30 === 0;
    sim.step([cmd(sim, 0, { moveY: 1, yaw: yawFromDir(w.x - a.pos.x, w.z - a.pos.z), jumpPressed: jump, jumpHeld: jump })]);
    const move = a.move as MoveState;
    if (move === 'ground' && a.pos.y >= goalY) return { out: true, pos: { ...a.pos }, health: a.health };
  }
  return { out: false, pos: { ...a.pos }, health: a.health };
}

describe('swimming exits on the real island', () => {
  it('climbs out of the gorge by the two gullies, from points all along it north of the dam', () => {
    for (const z0 of [-270, -200, -160, -130, -60, -20, 10, 60, 70]) {
      const exit = z0 < -32 ? { z: -105, side: -1 } : { z: 40, side: 1 };
      const route: { x: number; z: number }[] = [];
      const step = z0 < exit.z ? 10 : -10;
      for (let z = z0 + step; step > 0 ? z < exit.z : z > exit.z; z += step) route.push({ x: gorgeAt(z).x, z });
      route.push({ x: gorgeAt(exit.z).x, z: exit.z }, { x: gorgeAt(exit.z).x + exit.side * 48, z: exit.z });
      const r = swimOut({ x: gorgeAt(z0).x, z: z0 }, route, 9.5);
      expect(r.out, `from z=${z0}, ended ${JSON.stringify(r.pos)}`).toBe(true);
    }
  });

  it('climbs out of the gorge south of the dam by the slipway and a stair', () => {
    for (const z0 of [96, 120, 160, 200, 260]) {
      const route: { x: number; z: number }[] = [];
      for (let z = z0 - 10; z > 100; z -= 10) route.push({ x: gorgeAt(z).x, z });
      route.push({ x: 5.5, z: 96 }, { x: 5.5, z: DAM.z1 - 1.5 }, { x: -3.7, z: DAM.z1 - 1.5 }, { x: -3.7, z: DAM.z1 + 22 });
      const r = swimOut({ x: gorgeAt(z0).x, z: z0 }, route, 9.5);
      expect(r.out, `from z=${z0}, ended ${JSON.stringify(r.pos)}`).toBe(true);
    }
  });

  it('climbs out of the harbour by either slipway', () => {
    const west = swimOut(
      { x: 135, z: 215 },
      [{ x: 135, z: QUAY.z1 + 4 }, { x: 135, z: QUAY.z1 + 2 }, { x: 108, z: QUAY.z1 + 2 }, { x: 108, z: QUAY.z1 - 3 }],
      QUAY.floor - 0.1,
    );
    const east = swimOut({ x: 190, z: 170 }, [{ x: QUAY.x1 + 9, z: 170 }, { x: QUAY.x1 - 4, z: 170 }], QUAY.floor - 0.1);
    expect([west.out, east.out]).toEqual([true, true]);
  });

  it('walks ashore from the open sea on bearings all round the island', () => {
    for (const bearing of [3, 15, 22, 28, 34, 40, 46, 52, 58, 64, 70]) {
      const th = (bearing / 72) * Math.PI * 2;
      const c = Math.cos(th);
      const s = Math.sin(th);
      let shore = 0;
      for (let r = 200; r < 318; r += 0.5) if (island.terrain.heightAt(c * r, s * r) > island.waterLevel) shore = r;
      const r0 = Math.min(316, shore + 12);
      expect(island.terrain.heightAt(c * r0, s * r0), `bearing ${bearing} starts in deep water`).toBeLessThan(island.waterLevel - M.swimDepth);
      const r = swimOut({ x: c * r0, z: s * r0 }, [{ x: 0, z: 0 }], 9.5);
      expect(r.out, `bearing ${bearing}, ended ${JSON.stringify(r.pos)}`).toBe(true);
    }
  });
});

// ---------------------------------------------------------------- practice course

describe('practice course on the real island', () => {
  const groundAt = (sim: Sim, x: number) => sim.world.groundAt(x, -10, 13, M.radius).y;

  for (const approach of ['slide', 'crouch'] as const) {
    it(`goes under the beam by ${approach}, up onto the deck and over the rail`, () => {
      const sim = makeSim({ map: island });
      const a = sim.actor(0);
      sim.placeActor(a, v3(-64, groundAt(sim, -64), -10), yawFromDir(1, 0));
      let slid = false;
      let underBeam = 0;
      const climbs: string[] = [];
      for (let t = 0; t < seconds(10) && a.pos.x < -33; t++) {
        const press = approach === 'slide' && !slid && a.pos.x > -58.5;
        if (press) slid = true;
        const crouchHeld = approach === 'slide' ? slid && a.pos.x < -54 : a.pos.x > -59 && a.pos.x < -55;
        const jump = (a.pos.x > -48.9 && a.pos.x < -48.3) || (a.pos.x > -38.1 && a.pos.x < -37.6 && a.grounded);
        sim.step([cmd(sim, 0, { moveY: 1, sprintHeld: a.pos.x < -50, crouchHeld, crouchPressed: press, jumpPressed: jump, jumpHeld: jump })]);
        for (const e of sim.takeEvents()) if (e.type === 'mantle') climbs.push(e.kind);
        if (a.pos.x > -56.3 && a.pos.x < -55.45) {
          underBeam++;
          expect(a.height).toBeLessThanOrEqual(M.crouchHeight);
        }
      }
      expect(underBeam).toBeGreaterThan(0);
      expect(climbs).toEqual(['mantle', 'vault']);
      expect(a.pos.x).toBeGreaterThanOrEqual(-33.1);
      expect(a.health).toBe(100);
    });
  }

  it('stays crouched under the beam when crouch is released and jump or sprint are pressed', () => {
    const sim = makeSim({ map: island });
    const a = sim.actor(0);
    sim.placeActor(a, v3(-59, groundAt(sim, -59), -10), yawFromDir(1, 0));
    for (let t = 0; t < seconds(4) && a.pos.x < -55.9; t++) sim.step([cmd(sim, 0, { moveY: 1, crouchHeld: true })]);
    for (let t = 0; t < 30; t++) sim.step([cmd(sim, 0, { jumpPressed: t === 5, jumpHeld: t === 5, sprintPressed: t === 10, sprintHeld: t >= 10 })]);
    expect([a.crouched, a.height, a.grounded, a.sprinting]).toEqual([true, M.crouchHeight, true, false]);
  });
});

// ---------------------------------------------------------------- render rates

interface Press {
  at: number;
  type: 'keydown' | 'keyup' | 'stick';
  /** Key code, or for a stick event how far it is pushed forward (0..1). */
  code: string;
}
const hold = (code: string, at: number, ms: number): Press[] => [
  { at, type: 'keydown', code },
  { at: at + ms, type: 'keyup', code },
];

/** App.frame/advance in miniature: DOM events, one input.update per frame, then fixed steps. */
function play(map: MapData, script: Press[], fps: number, length: number, settings: Settings = defaultSettings(), pad?: FakePad) {
  const sim = makeSim({ map });
  const me = sim.actor(0);
  sim.placeActor(me, v3(0, sim.world.groundAt(0, 0, 100, M.radius).y, 0), 0);
  const target = new FakeTarget();
  const doc = new FakeDocument();
  let clock = 1000;
  const lock = {
    requestPointerLock: () => {
      doc.pointerLockElement = lock;
      doc.dispatch('pointerlockchange');
    },
  };
  const input = createInputSystem(target, settings, {
    getGamepads: () => (pad ? [pad as unknown as Gamepad] : []),
    now: () => clock,
    lockElement: lock as unknown as HTMLElement,
    document: doc,
    storage: { getItem: () => null, setItem: () => {} },
  });
  const info = (): InputFrameInfo => ({
    context: me.mode,
    ruleset: sim.ruleset,
    actor: { mode: me.mode, move: me.move, activeKind: 'empty', interaction: false, aiming: me.aiming, buildPiece: me.build.piece },
    aimFriction: 0,
  });
  input.requestPointerLock();
  input.update(SIM_DT, info());

  const queue = [...script].sort((a, b) => a.at - b.at);
  const events: GameEvent[] = [];
  const changes = { shoulder: 0, crouch: 0, sprint: 0 };
  const start = clock;
  let last = clock;
  let accumulator = 0;
  while (clock - start < length * 1000) {
    const now = last + 1000 / fps;
    while (queue.length && start + queue[0]!.at <= now) {
      const p = queue.shift()!;
      clock = start + p.at;
      if (p.type === 'stick') pad!.axes = [0, -Number(p.code), 0, 0];
      else target.dispatch(p.type, { code: p.code, key: p.code, repeat: false });
    }
    clock = now;
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    input.update(dt, info());
    accumulator += dt;
    let steps = 0;
    while (accumulator >= SIM_DT && steps < 5) {
      accumulator -= SIM_DT;
      steps++;
      const before = { shoulder: me.shoulder, crouched: me.crouched, sprinting: me.sprinting };
      sim.step([input.command(info())]);
      events.push(...sim.takeEvents());
      if (me.shoulder !== before.shoulder) changes.shoulder++;
      if (me.crouched !== before.crouched) changes.crouch++;
      if (me.sprinting !== before.sprinting) changes.sprint++;
    }
    if (steps === 5) accumulator = 0;
  }
  const story = events.filter((e) => e.type !== 'footstep').map((e) => (e.type === 'mantle' ? `mantle:${e.kind}` : e.type));
  return { sim, me, events, story, changes, end: { ...me.pos } };
}

describe('the same key presses at 30, 60, 120 and 144 frames a second', () => {
  const compare = (map: () => MapData, script: Press[], length: number, settings: () => Settings = defaultSettings) => {
    const reference = play(map(), script, 60, length, settings());
    for (const fps of [30, 120, 144]) {
      const r = play(map(), script, fps, length, settings());
      expect(r.story, `${fps} fps`).toEqual(reference.story);
      expect(r.changes, `${fps} fps`).toEqual(reference.changes);
      // At 30 fps an input can land one simulation tick earlier; positions stay close.
      expect(Math.hypot(r.end.x - reference.end.x, r.end.y - reference.end.y, r.end.z - reference.end.z), `${fps} fps`).toBeLessThan(0.3);
    }
    return reference;
  };

  it('sprints, slides, slide-jumps, jumps and swaps shoulders alike, including 5 ms taps', () => {
    const script: Press[] = [
      { at: 107, type: 'keydown', code: 'KeyW' },
      { at: 1111, type: 'keydown', code: 'ShiftLeft' },
      ...hold('KeyC', 2113, 700),
      ...hold('Space', 2617, 5),
      { at: 3611, type: 'keyup', code: 'ShiftLeft' },
      ...hold('KeyQ', 3807, 5),
      ...hold('Space', 4111, 90),
      ...hold('KeyC', 5203, 600),
      ...hold('KeyC', 6801, 5),
      { at: 7303, type: 'keyup', code: 'KeyW' },
      ...hold('KeyQ', 7501, 5),
    ];
    const r = compare(() => flatMap({ half: 128 }), script, 8);
    expect(r.story.filter((t) => t === 'slide')).toHaveLength(3);
    expect(r.story.filter((t) => t === 'jump')).toHaveLength(2);
    expect(r.changes.shoulder).toBe(2);
  });

  it('keeps toggle sprint and toggle crouch in step', () => {
    const toggles = () => {
      const s = defaultSettings();
      s.sprintMode.kbm = 'toggle';
      s.crouchMode.kbm = 'toggle';
      return s;
    };
    const script: Press[] = [
      { at: 107, type: 'keydown', code: 'KeyW' },
      ...hold('ShiftLeft', 611, 5),
      ...hold('KeyC', 2113, 5),
      ...hold('Space', 2617, 5),
      ...hold('KeyC', 3807, 5),
      ...hold('KeyC', 4509, 5),
      ...hold('ShiftLeft', 5001, 5),
      ...hold('ShiftLeft', 6003, 5),
      { at: 7303, type: 'keyup', code: 'KeyW' },
    ];
    const r = compare(() => flatMap({ half: 128 }), script, 8, toggles);
    expect(r.story).toContain('slide');
    expect(r.story).toContain('jump');
  });

  it('vaults a rail and mantles a deck alike', () => {
    const map = () => flatMap({ half: 128, colliders: [box(-3, 3, -6.62, -6.38, 0, 1), box(-3, 3, -17.5, -14.5, 0, 2.2)] });
    const script: Press[] = [
      { at: 107, type: 'keydown', code: 'KeyW' },
      ...hold('Space', 1233, 5),
      ...hold('Space', 2857, 5),
      { at: 4507, type: 'keyup', code: 'KeyW' },
    ];
    const r = compare(map, script, 5);
    expect(r.story.filter((t) => t.startsWith('mantle'))).toEqual(['mantle:vault', 'mantle:mantle']);
  });
});

describe('walking and sprinting from real devices', () => {
  it('walks while the walk key is held and auto-sprints when the setting is on', () => {
    const w: Press[] = [{ at: 50, type: 'keydown', code: 'KeyW' }];
    const walking = play(flatMap({ half: 128 }), [{ at: 10, type: 'keydown', code: 'Backquote' }, ...w], 60, 1.5);
    expect(speed(walking.me)).toBeCloseTo(M.walkSpeed, 3);
    expect(speed(play(flatMap({ half: 128 }), w, 60, 1.5).me)).toBeCloseTo(M.runSpeed, 3);
    const auto = defaultSettings();
    auto.autoSprint = true;
    expect(speed(play(flatMap({ half: 128 }), w, 60, 1.5, auto).me)).toBeCloseTo(M.sprintSpeed, 3);
  });

  it('walks at a speed that follows how far the stick is pushed', () => {
    const speeds = ['0.35', '0.6', '1'].map((push) =>
      speed(play(flatMap({ half: 128 }), [{ at: 200, type: 'stick', code: push }], 60, 1.5, defaultSettings(), makePad()).me),
    );
    expect(speeds[0]).toBeGreaterThan(0.5);
    expect(speeds[0]).toBeLessThan(speeds[1]! - 0.3);
    expect(speeds[1]).toBeLessThan(speeds[2]! - 0.3);
    expect(speeds[2]).toBeCloseTo(M.runSpeed, 3);
  });
});

// ---------------------------------------------------------------- stamina

describe('stamina', () => {
  it('still jumps, slides and pulls up with an empty bar', () => {
    const s = stage({ colliders: [box(-3, 3, -18, -12, 0, 1.6)] });
    const empty = () => {
      s.a.stamina = 0;
      s.a.exhausted = true;
    };
    const input = { moveY: 1, sprintHeld: true };
    empty();
    s.drive(seconds(0.3), () => input);
    expect([s.a.sprinting, speed(s.a)]).toEqual([false, expect.closeTo(M.runSpeed, 3)]);
    empty();
    s.drive(1, () => ({ ...input, jumpPressed: true }));
    s.drive(seconds(1), () => input, () => s.a.grounded);
    empty();
    s.drive(1, () => ({ ...input, crouchPressed: true, crouchHeld: true }));
    expect(s.a.move).toBe('slide');
    s.drive(seconds(3), () => ({ moveY: 1 }), () => s.a.pos.z < -10.9);
    empty();
    s.drive(1, () => ({ moveY: 1, jumpPressed: true, jumpHeld: true }));
    s.drive(seconds(1.2), () => ({ moveY: 1, jumpHeld: true }), () => s.a.pos.y > 1.5 && s.a.grounded);
    const moves = s.events.filter((e) => e.type === 'jump' || e.type === 'slide' || e.type === 'mantle').map((e) => e.type);
    expect(moves.slice(0, 2)).toEqual(['jump', 'slide']);
    expect(moves.at(-1)).toBe('mantle');
    expect(s.a.pos.y).toBeCloseTo(1.6);
  });
});

/** Just enough DOM for a HUD component, remembering inline styles. */
class FakeElement {
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly styles: Record<string, string> = {};
  readonly style = { setProperty: (k: string, v: string) => void (this.styles[k] = v) };
  className = '';
  textContent = '';
  innerHTML = '';
  offsetWidth = 0;
  private readonly attrs = new Map<string, string>();
  readonly classList = {
    contains: (c: string) => this.className.split(' ').includes(c),
    toggle: (c: string, on = !this.classList.contains(c)) => {
      this.className = [...this.className.split(' ').filter((x) => x && x !== c), ...(on ? [c] : [])].join(' ');
    },
    add: (c: string) => this.classList.toggle(c, true),
    remove: (c: string) => this.classList.toggle(c, false),
  };
  setAttribute = (k: string, v: string) => void this.attrs.set(k, v);
  getAttribute = (k: string) => this.attrs.get(k) ?? null;
  hasAttribute = (k: string) => this.attrs.has(k);
  removeAttribute = (k: string) => void this.attrs.delete(k);
  append(...nodes: (FakeElement | string)[]): void {
    for (const n of nodes) if (typeof n !== 'string') this.children.push(n);
  }
  find(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.find(cls);
      if (hit) return hit;
    }
    return null;
  }
}

describe('stamina on the HUD', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('empties while sprinting, shows exhaustion, then visibly refills', () => {
    vi.stubGlobal('document', { createElement: () => new FakeElement(), createElementNS: () => new FakeElement() });
    const vitals = new Vitals();
    const root = vitals.el as unknown as FakeElement;
    const s = stage();
    const bar = () => ({
      fill: Number(/scaleX\((.*)\)/.exec(root.find('sb-stamina-fill')!.styles.transform ?? '')![1]),
      exhausted: root.find('sb-stamina')!.classList.contains('is-exhausted'),
      full: root.find('sb-stamina')!.classList.contains('is-full'),
    });
    const frame = () => vitals.update({ viewer: s.a, sim: s.sim, dt: SIM_DT, time: s.sim.match.time, reduced: false } as unknown as Frame);
    const run = (ticks: number, input: Partial<ActorCommand>) => {
      for (let t = 0; t < ticks; t++) {
        s.drive(1, () => input);
        frame();
      }
    };
    run(seconds(2), { moveY: 1, sprintHeld: true });
    expect(bar().fill).toBeCloseTo(1 - (2 * M.sprintDrain) / M.staminaMax, 1);
    run(seconds(6), { moveY: 1, sprintHeld: true });
    expect(bar().exhausted).toBe(true);
    expect(s.a.sprinting).toBe(false);
    const low = bar().fill;
    run(seconds(2), { moveY: 1 });
    expect(bar().fill).toBeGreaterThan(low + 0.2);
    run(seconds(5), {});
    expect(bar()).toEqual({ fill: 1, exhausted: false, full: true });
  });
});

// ---------------------------------------------------------------- crouching and sliding

describe('crouching in a fight', () => {
  /** Shooter at the origin, target 10 m north; returns the health left after one aimed shot. */
  const shootAt = (height: number, targetCrouched: boolean) => {
    const s = stage({}, v3(), 2);
    const them = s.sim.actor(1);
    s.sim.placeActor(them, v3(0, 0, -10), Math.PI);
    giveContent(s.sim, s.a, weaponStack('longrifle'));
    const theirs = () => cmd(s.sim, 1, { crouchHeld: targetCrouched });
    for (let t = 0; t < seconds(1); t++) s.sim.step([cmd(s.sim, 0, { aim: true }), theirs()]);
    const at = reticleAt(s.sim, s.a, v3(0, height, -10));
    s.sim.step([cmd(s.sim, 0, { aim: true, fire: true, firePressed: true, ...at }), theirs()]);
    return them.health + them.armor;
  };

  it('ducks the hitbox under a shot that hits a standing target', () => {
    const untouched = shootAt(3, false);
    expect(shootAt(1.45, false)).toBeLessThan(untouched);
    expect(shootAt(1.45, true)).toBe(untouched);
    expect(shootAt(0.8, true)).toBeLessThan(untouched);
  });

  it('lowers the muzzle and the rendered camera', () => {
    const heights = [false, true].map((crouchHeld) => {
      const s = stage();
      giveContent(s.sim, s.a, weaponStack('carbine'));
      s.drive(seconds(1), () => ({ crouchHeld }));
      s.drive(1, () => ({ crouchHeld, fire: true, firePressed: true }));
      const shot = s.events.find((e) => e.type === 'shot');
      const rig = new CameraRig();
      for (let i = 0; i < 30; i++) rig.update(view(0), s.sim, s.sim.map, defaultSettings());
      return { muzzle: shot?.type === 'shot' ? shot.pos.y : NaN, camera: rig.camera.position.y };
    });
    expect(heights[0]!.muzzle - heights[1]!.muzzle).toBeCloseTo(M.standView - M.crouchView, 1);
    expect(heights[0]!.camera - heights[1]!.camera).toBeCloseTo(M.standView - M.crouchView, 1);
  });

  it('walks, aims, fires and completes a reload while staying crouched', () => {
    const s = stage();
    giveContent(s.sim, s.a, weaponStack('carbine'));
    s.a.inventory.ammo.light = 60;
    const low = { moveY: 1, crouchHeld: true, aim: true };
    s.drive(seconds(1), () => low);
    expect(speed(s.a)).toBeCloseTo(M.crouchSpeed * M.adsSpeedScale, 3);
    s.drive(seconds(0.5), () => ({ ...low, fire: true }));
    expect(s.events.filter((e) => e.type === 'shot').length).toBeGreaterThan(1);
    s.drive(1, () => ({ ...low, reloadPressed: true }));
    s.drive(seconds(4), () => low);
    expect(s.events.filter((e) => e.type === 'reload' && e.done)).toHaveLength(1);
    expect([s.a.crouched, s.a.inventory.slots[s.a.inventory.active]]).toEqual([true, expect.objectContaining({ mag: 30 })]);
  });

  it('is heard by bots only at short range', () => {
    const heard = (behind: number, crouchHeld: boolean) => {
      const sim = makeSim({ count: 2 });
      sim.placeActor(sim.actor(0), v3(0, 0, 0), 0);
      sim.placeActor(sim.actor(1), v3(-2, 0, behind), 0);
      const ai = createBots(sim, { difficulty: 'normal', seed: 5, botIds: [0] });
      for (let t = 0; t < seconds(1.5); t++) {
        const out: (ActorCommand | null)[] = sim.actors.map(() => null);
        ai.commands(out);
        sim.step([null, cmd(sim, 1, { moveX: 1, crouchHeld })]);
        ai.observe(sim.takeEvents());
      }
      return ai.debug(0)!.threats.some((t) => t.actorId === 1);
    };
    expect(heard(HEARING.footstepRun - 10, false)).toBe(true);
    expect(heard(HEARING.footstepRun - 10, true)).toBe(false);
    expect(heard(HEARING.footstepCrouch - 1.5, true)).toBe(true);
  });
});

describe('sliding', () => {
  const run = { moveY: 1, sprintHeld: true };
  const low = box(-3, 3, -20, -8, 1.25, 1.7);

  it('fires from the hip mid-slide without leaving it', () => {
    const s = stage();
    giveContent(s.sim, s.a, weaponStack('carbine'));
    s.drive(seconds(0.8), () => run);
    s.drive(1, () => ({ ...run, crouchPressed: true, crouchHeld: true }));
    s.events.length = 0;
    s.drive(seconds(0.4), () => ({ ...run, crouchHeld: true, fire: true }));
    expect(s.a.move).toBe('slide');
    expect(s.events.filter((e) => e.type === 'shot').length).toBeGreaterThan(1);
  });

  it('under low cover, a jump is refused and aiming leaves the slider crouched', () => {
    const s = stage({ colliders: [low] });
    s.drive(seconds(3), () => run, () => s.a.pos.z < -6.8);
    s.drive(1, () => ({ ...run, crouchPressed: true, crouchHeld: true }));
    s.drive(seconds(1), () => ({ crouchHeld: true }), () => s.a.pos.z < -9);
    expect(s.a.move).toBe('slide');
    s.drive(1, () => ({ jumpPressed: true, jumpHeld: true }));
    expect([s.a.move, s.events.some((e) => e.type === 'jump')]).toEqual(['slide', false]);
    giveContent(s.sim, s.a, weaponStack('carbine'));
    s.drive(2, () => ({ aim: true }));
    expect([s.a.move, s.a.crouched, s.a.height, embedded(s.sim, s.a)]).toEqual(['ground', true, M.crouchHeight, false]);
  });
});

// ---------------------------------------------------------------- jumping and landing

describe('jumping and landing', () => {
  it('gives only limited control of momentum in the air', () => {
    const back = stage();
    back.drive(seconds(1), () => ({ moveY: 1 }));
    back.drive(1, () => ({ moveY: 1, jumpPressed: true }));
    back.drive(seconds(0.3), () => ({ moveY: -1 }));
    expect(-back.a.vel.z).toBeGreaterThan(M.runSpeed - M.airAccel * 0.35);

    const still = stage();
    still.drive(1, () => ({ jumpPressed: true }));
    still.drive(seconds(0.2), () => ({ moveY: 1 }));
    expect(speed(still.a)).toBeLessThanOrEqual(M.airAccel * 0.22);
  });

  it('makes a damaging landing audible, shakes the camera and costs health', () => {
    const fall = (height: number) => {
      const s = stage();
      s.a.pos.y = height;
      s.drive(seconds(2));
      const effects = new Effects(QUALITY.low);
      effects.setMap(s.sim.map);
      effects.setSim(s.sim);
      effects.update(0, new Vector3(0, 2, 0), 1, 0);
      const shake = vi.fn();
      effects.handle(s.events, { muzzle: () => null, shake, pieceHit() {}, structureHit() {}, braceHit() {} });
      effects.dispose();
      const listener = { pos: v3(0, 1.6, 0), yaw: 0, actorId: 0 };
      const sounds: string[] = s.events.flatMap((e) => cuesForEvent(e, listener).map((c) => c.clip));
      return { sounds, shaken: shake.mock.calls.length > 0, health: s.a.health };
    };
    const hard = fall(10);
    expect(hard.health).toBeLessThan(90);
    expect(hard.shaken).toBe(true);
    expect(hard.sounds).toContain('land_hard');
    expect(hard.sounds).toContain('hurt');
    const soft = fall(1.5);
    expect([soft.health, soft.shaken]).toEqual([100, false]);
    expect(soft.sounds).toContain('land_soft');
    expect(soft.sounds).not.toContain('hurt');
  });
});

// ---------------------------------------------------------------- vaulting and mantling

const bits = (...tiles: number[]) => tiles.reduce((m, t) => m | (1 << t), 0);

describe('climbing what players and towers put there', () => {
  /** Runs at something with a jump every half second; returns the climbs and the highest footing. */
  function climb(sim: Sim, x: number, z: number, yaw: number, ticks = seconds(1.5)) {
    const a = sim.actor(0);
    sim.placeActor(a, v3(x, 0, z), yaw);
    const kinds: string[] = [];
    let top = 0;
    for (let t = 0; t < ticks; t++) {
      sim.step([cmd(sim, 0, { moveY: 1, jumpPressed: t % 30 === 0, jumpHeld: true })]);
      for (const e of sim.takeEvents()) if (e.type === 'mantle') kinds.push(e.kind);
      if (a.grounded) top = Math.max(top, a.pos.y);
    }
    return { kinds, top, health: a.health };
  }
  const built = (pieces: ['floor' | 'roof' | 'ramp' | 'wall', number, number, number][]) => {
    const sim = makeSim();
    const a = sim.actor(0);
    a.inventory.salvage = 1000;
    sim.placeActor(a, v3(2, 0, 6), 0);
    for (const [type, gx, gz, y] of pieces) expect(sim.build.placeAt(a, sim.build.placementAt(a, type, gx, gz, 'x', 0, y))).not.toBeNull();
    return sim;
  };

  it('catches and pulls up onto a player floor and a player roof at wall height', () => {
    for (const type of ['floor', 'roof'] as const) {
      const r = climb(built([['wall', 0, 0, 0], [type, 0, -1, 3]]), 2, -5.6, Math.PI);
      expect(r.kinds, type).toContain('mantle');
      expect(r.top, type).toBeGreaterThanOrEqual(3);
    }
  });

  it('walks up a player ramp and pulls up onto it from the side', () => {
    expect(climb(built([['ramp', 0, -1, 0]]), 2, 1.5, 0).top).toBeCloseTo(3, 1);
    const side = climb(built([['ramp', 0, -1, 0]]), -1.2, -2, -Math.PI / 2);
    expect(side.kinds).toContain('mantle');
    expect(side.health).toBe(100);
  });

  it('pulls up onto a full-height player wall', () => {
    const r = climb(built([['wall', 0, 0, 0]]), 2, 1, 0);
    expect(r.kinds).toContain('mantle');
    expect(r.top).toBeCloseTo(3, 1);
  });

  it('vaults through the warehouse windows on the island from both sides', () => {
    // [window centre x, z, direction into the room]
    const windows = [
      [126, 146, 0, 1],
      [158, 170, 0, -1],
      [144, 164, 1, 0],
      [110, 176, 1, 0],
    ] as const;
    const sim = makeSim({ map: island });
    const a = sim.actor(0);
    for (const [x, z, ix, iz] of windows) {
      for (const side of [-1, 1]) {
        const sx = x + ix * side * 0.9;
        const sz = z + iz * side * 0.9;
        sim.placeActor(a, v3(sx, sim.world.groundAt(sx, sz, QUAY.floor + 1, M.radius).y, sz), yawFromDir(-ix * side, -iz * side));
        const kinds: string[] = [];
        for (let t = 0; t < seconds(1.5); t++) {
          sim.step([cmd(sim, 0, { moveY: 1, jumpPressed: t === 2, jumpHeld: t >= 2 && t < 30 })]);
          for (const e of sim.takeEvents()) if (e.type === 'mantle') kinds.push(e.kind);
        }
        const beyond = -side * ((a.pos.x - x) * ix + (a.pos.z - z) * iz);
        expect(kinds, `window ${x},${z} side ${side}`).toEqual(['vault']);
        expect(beyond, `window ${x},${z} side ${side}`).toBeGreaterThan(1);
        expect(a.pos.y).toBeCloseTo(QUAY.floor, 1);
      }
    }
  });

  /** A fresh island with one mast already down; the actor waits well clear of it. */
  function fell(towerIndex: number, way: number): Sim {
    const tower = island.towers[towerIndex]!;
    const sim = makeSim({ map: island });
    const x = tower.base.x - 30;
    sim.placeActor(sim.actor(0), v3(x, sim.world.groundAt(x, tower.base.z, 40, M.radius).y, tower.base.z), 0);
    const def = tower.braces[way]!.collider;
    const brace = [...sim.world.all()].find((c) => c.def.visual === 'brace' && c.def.x === def.x && c.def.z === def.z)!;
    sim.damageCollider(brace, 1e6, null, v3(def.x, def.y0 + 1, def.z));
    for (let t = 0; t < seconds(6); t++) sim.step([null]);
    return sim;
  }

  it('walks every fallen mast from the ground to its far end', () => {
    for (const [towerIndex, tower] of island.towers.entries()) {
      for (const [way, fall] of tower.falls.entries()) {
        const sim = fell(towerIndex, way);
        const a = sim.actor(0);
        const [p0, p1] = [fall.path[0]!, fall.path[1]!];
        const len = distXZ(p0, p1);
        const sx = p0.x - ((p1.x - p0.x) / len) * 2.5;
        const sz = p0.z - ((p1.z - p0.z) / len) * 2.5;
        sim.placeActor(a, v3(sx, sim.world.groundAt(sx, sz, p0.y + 0.5, M.radius).y, sz), 0);
        let next = 0;
        for (let t = 0; t < seconds(30) && next < fall.path.length; t++) {
          const q = fall.path[next]!;
          sim.step([cmd(sim, 0, { moveY: 1, yaw: yawFromDir(q.x - a.pos.x, q.z - a.pos.z) })]);
          if (distXZ(a.pos, q) < 0.6) next++;
        }
        expect(next, `${fall.name}`).toBe(fall.path.length);
        expect(a.pos.y, `${fall.name}`).toBeGreaterThan(fall.path[fall.path.length - 1]!.y - 0.3);
      }
    }
  });

  it('pulls up onto either side of the mast that lies on the bunker roof', () => {
    const tower = island.towers[1]!;
    const fall = tower.falls[0]!;
    const [p, q] = [fall.path[1]!, fall.path[2]!];
    const len = distXZ(p, q);
    for (const side of [-1, 1]) {
      const sim = fell(1, 0);
      const a = sim.actor(0);
      const nx = (-(q.z - p.z) / len) * side;
      const nz = ((q.x - p.x) / len) * side;
      const x = p.x + nx * 2.3;
      const z = p.z + nz * 2.3;
      sim.placeActor(a, v3(x, sim.world.groundAt(x, z, p.y + 0.3, M.radius).y, z), yawFromDir(-nx, -nz));
      expect(p.y - a.pos.y).toBeGreaterThan(0.8);
      let climbed = false;
      for (let t = 0; t < seconds(2.5) && !climbed; t++) {
        sim.step([cmd(sim, 0, { moveY: 1, jumpPressed: t % 20 === 3, jumpHeld: true })]);
        climbed = a.grounded && Math.abs(a.pos.y - p.y) < 0.15;
      }
      expect(climbed, `side ${side}`).toBe(true);
    }
  });
});

describe('a ledge that breaks during the climb', () => {
  const sweep = (make: () => { sim: Sim; pieceId: number }) => {
    let tried = 0;
    for (let breakAt = 1; breakAt <= 34; breakAt++) {
      const { sim, pieceId } = make();
      const a = sim.actor(0);
      let climbing = 0;
      let broke = false;
      for (let t = 0; t < seconds(3); t++) {
        const input = t < 60 ? { moveY: t < 40 ? 1 : 0, jumpPressed: t === 1, jumpHeld: t >= 1 && t < 20 } : {};
        sim.step([cmd(sim, 0, input)]);
        if (a.move === 'mantle' && ++climbing === breakAt) {
          sim.build.damage(pieceId, 1e6, null);
          broke = true;
        }
      }
      if (!broke) break;
      tried++;
      expect([a.move, a.health, embedded(sim, a)], `broken on climb tick ${breakAt}`).toEqual(['ground', 100, false]);
    }
    return tried;
  };
  const wallAhead = (window: boolean, z: number) => () => {
    const sim = makeSim();
    const a = sim.actor(0);
    a.inventory.salvage = 300;
    sim.placeActor(a, v3(2, 0, 2.5), 0);
    const wall = sim.build.placeAt(a, sim.build.placementAt(a, 'wall', 0, 0, 'x', 0, 0))!;
    if (window) sim.build.applyEdit(a, wall.id, bits(3, 4, 5));
    sim.placeActor(a, v3(2, 0, z), 0);
    return { sim, pieceId: wall.id };
  };

  it('drops the climber safely from a window vault, whenever it happens', () => {
    expect(sweep(wallAhead(true, 0.55))).toBeGreaterThan(10);
  });

  it('drops the climber safely from a wall pull-up, whenever it happens', () => {
    expect(sweep(wallAhead(false, 1))).toBeGreaterThan(20);
  });
});

// ---------------------------------------------------------------- hands, wingsuit

describe('hands that are busy', () => {
  const trigger = (t: number) => ({ fire: true, firePressed: t % 4 === 0 });
  const armed = (opts: FlatMapOptions = {}) => {
    const s = stage(opts);
    giveContent(s.sim, s.a, weaponStack('carbine'));
    s.drive(seconds(1));
    s.events.length = 0;
    return s;
  };
  const shots = (events: GameEvent[]) => events.filter((e) => e.type === 'shot').length;
  /** Pulls the trigger for as long as the actor stays in `move`; returns [ticks tried, shots]. */
  const firingWhile = (s: ReturnType<typeof armed>, move: MoveState, extra: Partial<ActorCommand> = {}) => {
    let ticks = 0;
    let fired = 0;
    while (s.a.move === move && ticks < 60) {
      s.events.length = 0;
      s.drive(1, () => ({ ...trigger(ticks), ...extra }));
      // A shot on the tick the state ends already belongs to the next one.
      if (s.a.move !== move) break;
      ticks++;
      fired += shots(s.events);
    }
    return [ticks, fired] as const;
  };

  it('fires normally on the ground', () => {
    const s = armed();
    expect(firingWhile(s, 'ground')[1]).toBeGreaterThan(3);
  });

  it('does not fire while mantling', () => {
    const s = armed({ colliders: [box(-3, 3, -6, -2, 0, 2.2)] });
    s.drive(seconds(1), (t) => ({ moveY: 1, jumpPressed: t === 8, jumpHeld: t >= 8 }), () => s.a.move === 'mantle');
    const [ticks, fired] = firingWhile(s, 'mantle', { moveY: 1 });
    expect(ticks).toBeGreaterThan(15);
    expect(fired).toBe(0);
  });

  it('does not fire while swimming', () => {
    const s = armed({ height: () => -4, waterLevel: 0 });
    s.drive(seconds(1), () => ({}), () => s.a.move === 'swim');
    const [ticks, fired] = firingWhile(s, 'swim');
    expect(ticks).toBeGreaterThan(30);
    expect(fired).toBe(0);
  });

  it('does not fire in freefall or under the wingsuit', () => {
    const s = armed();
    s.a.pos.y = 120;
    s.a.move = 'freefall';
    s.a.grounded = false;
    const falling = firingWhile(s, 'freefall');
    s.drive(1, () => ({ jumpPressed: true }));
    expect(s.a.move).toBe('glide');
    const gliding = firingWhile(s, 'glide');
    expect(Math.min(falling[0], gliding[0])).toBeGreaterThan(30);
    expect(falling[1] + gliding[1]).toBe(0);
  });

  it('does not fire while editing', () => {
    const s = armed();
    s.a.inventory.salvage = 100;
    expect(s.sim.build.placeAt(s.a, s.sim.build.placementAt(s.a, 'wall', 0, -1, 'x', 0, 0))).not.toBeNull();
    s.sim.placeActor(s.a, v3(2, 0, -1.5), 0);
    s.drive(1, () => ({ editPressed: true }));
    expect(s.a.mode).toBe('edit');
    s.events.length = 0;
    s.drive(seconds(1), trigger);
    expect([s.a.mode, shots(s.events)]).toEqual(['edit', 0]);
  });
});

describe('wingsuit after the drop', () => {
  it('cannot be reopened by a later fall', () => {
    const s = stage();
    s.sim.flight = { from: v3(-50, 150, 0), to: v3(50, 150, 0), duration: 10, t: 8, active: true };
    s.a.move = 'transport';
    s.drive(1, () => ({ jumpPressed: true }));
    s.drive(seconds(30), () => ({}), () => s.a.move === 'ground');
    expect([s.a.move, s.events.some((e) => e.type === 'deploy')]).toEqual(['ground', true]);
    s.a.pos.y += 40;
    s.drive(20);
    s.drive(1, () => ({ jumpPressed: true }));
    expect(s.a.move).toBe('air');
  });
});

// ---------------------------------------------------------------- camera

describe('camera', () => {
  const forwardOf = (rig: CameraRig) => new Vector3(0, 0, -1).applyMatrix4(new Matrix4().extractRotation(rig.camera.matrixWorld));
  const frame = (rig: CameraRig, sim: Sim, yaw: number, pitch = 0) => {
    rig.update(view(yaw, pitch), sim, sim.map, defaultSettings());
    rig.camera.updateMatrixWorld(true);
  };

  it('turns on the frame the look changes and eases, rather than snaps, the crouch height', () => {
    const s = stage();
    const rig = new CameraRig();
    for (let i = 0; i < 30; i++) frame(rig, s.sim, 0);
    frame(rig, s.sim, -0.5, 0.2);
    const f = forwardOf(rig);
    expect(Math.atan2(-f.x, -f.z)).toBeCloseTo(-0.5, 5);
    expect(Math.asin(f.y)).toBeCloseTo(0.2, 5);

    for (let i = 0; i < 30; i++) frame(rig, s.sim, 0);
    const heights = [rig.camera.position.y];
    for (let i = 0; i < 40; i++) {
      s.drive(1, () => ({ crouchHeld: true }));
      frame(rig, s.sim, 0);
      heights.push(rig.camera.position.y);
    }
    const steps = heights.slice(1).map((h, i) => heights[i]! - h);
    expect(heights[0]! - heights.at(-1)!).toBeCloseTo(M.standView - M.crouchView, 1);
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(-1e-6);
    expect(Math.max(...steps)).toBeLessThan(0.1);
  });

  it('moves over to the other shoulder smoothly', () => {
    const s = stage();
    const rig = new CameraRig();
    for (let i = 0; i < 30; i++) frame(rig, s.sim, 0);
    const right = rig.camera.position.x;
    s.drive(1, () => ({ shoulderPressed: true }));
    const xs: number[] = [];
    for (let i = 0; i < 40; i++) {
      s.drive(1);
      frame(rig, s.sim, 0);
      xs.push(rig.camera.position.x);
    }
    expect(right).toBeGreaterThan(0.4);
    expect(xs[0]).toBeGreaterThan(0);
    expect(xs.at(-1)).toBeCloseTo(-right, 1);
  });

  it('pulls in at once against a wall behind and eases back out in the open', () => {
    const s = stage({ colliders: [box(-6, 6, 1.6, 2, 0, 5)] });
    const rig = new CameraRig();
    const gap = () => rig.camera.position.z - s.a.pos.z;
    s.sim.placeActor(s.a, v3(0, 0, -10), 0);
    for (let i = 0; i < 30; i++) frame(rig, s.sim, 0);
    const open = gap();
    s.sim.placeActor(s.a, v3(0, 0, 0.6), 0);
    frame(rig, s.sim, 0);
    expect(rig.camera.position.z).toBeLessThan(1.6);
    const tight = gap();
    // Under 6 m, so the camera treats it as movement rather than a respawn.
    s.sim.placeActor(s.a, v3(0, 0, -4), 0);
    const gaps: number[] = [];
    for (let i = 0; i < 90; i++) {
      frame(rig, s.sim, 0);
      gaps.push(gap());
    }
    expect(open - tight).toBeGreaterThan(1.5);
    expect(gaps[0]! - tight).toBeLessThan(0.6);
    expect(Math.min(...gaps.slice(1).map((g, i) => g - gaps[i]!))).toBeGreaterThanOrEqual(-1e-6);
    expect(gaps.at(-1)).toBeCloseTo(open, 1);
  });

  /** How far the drawn lens is from the line a shot fired this tick is aimed along. */
  const offLine = (rig: CameraRig, sim: Sim, a: Actor, yaw = 0, pitch = 0) => {
    const aim = cameraPose(sim.world, a, a.pos, a.viewHeight, { yaw, pitch });
    const dir = new Vector3(aim.dir.x, aim.dir.y, aim.dir.z);
    const gap = rig.camera.position.clone().sub(new Vector3(aim.origin.x, aim.origin.y, aim.origin.z));
    return gap.addScaledVector(dir, -gap.dot(dir)).length();
  };

  it('keeps the drawn crosshair on the aim line through swaps, crouches, steps and leaving cover', () => {
    // A wall behind the start, then a 0.3 m kerb up ahead.
    const s = stage({ colliders: [box(-6, 6, 1, 1.4, 0, 5), box(-6, 6, -20, -6, 0, 0.3)] });
    const rig = new CameraRig();
    for (let i = 0; i < 30; i++) frame(rig, s.sim, 0, -0.2);
    const heights: number[] = [];
    let worst = 0;
    const run = (ticks: number, input: (t: number) => Partial<ActorCommand>) => {
      for (let i = 0; i < ticks; i++) {
        s.drive(1, () => ({ pitch: -0.2, ...input(i) }));
        frame(rig, s.sim, 0, -0.2);
        worst = Math.max(worst, offLine(rig, s.sim, s.a, 0, -0.2));
        heights.push(rig.camera.position.y);
      }
    };
    run(30, (t) => ({ shoulderPressed: t === 0 }));
    run(20, () => ({ crouchHeld: true }));
    run(20, () => ({}));
    run(90, () => ({ moveY: 1 }));
    expect(s.a.pos.y).toBeCloseTo(0.3, 2);
    expect(worst).toBeLessThan(0.1);
    // The kerb moves the body 0.3 m in one tick; the eye takes a few.
    expect(Math.max(...heights.slice(1).map((h, i) => Math.abs(h - heights[i]!)))).toBeLessThan(0.1);
  });

  it('keeps the lens on the ground after a drop, so the first shot goes where it looks', () => {
    const s = stage({}, v3(0, 60, 0));
    s.a.move = 'freefall';
    s.a.grounded = false;
    const rig = new CameraRig();
    for (let i = 0; i < 1200 && !s.a.grounded; i++) {
      s.drive(1, () => ({ jumpPressed: i % 30 === 0 }));
      frame(rig, s.sim, 0);
    }
    expect(s.a.grounded).toBe(true);
    frame(rig, s.sim, 0);
    expect(offLine(rig, s.sim, s.a)).toBeLessThan(0.1);
  });

  it('stays out of the practice beam when crouched under it, and the head shot lands', () => {
    const sim = makeSim({ map: island, count: 2 });
    const a = sim.actor(0);
    const them = sim.actor(1);
    sim.placeActor(a, v3(-55.875, 12, -10), yawFromDir(-1, 0));
    sim.placeActor(them, v3(-64, sim.world.groundAt(-64, -10, 12.5, M.radius).y, -10), yawFromDir(1, 0));
    giveContent(sim, a, weaponStack('longrifle'));
    for (let t = 0; t < 60; t++) sim.step([cmd(sim, 0, { crouchHeld: true, aim: true }), null]);
    const at = reticleAt(sim, a, headCenter(them));
    sim.step([cmd(sim, 0, { crouchHeld: true, aim: true, ...at }), null]);
    const lens = cameraPose(sim.world, a).origin;
    expect(sim.world.overlapCylinder(lens.x, lens.z, lens.y - 0.05, lens.y + 0.05, 0.05)).toBeNull();
    sim.takeEvents();
    sim.step([cmd(sim, 0, { crouchHeld: true, aim: true, fire: true, firePressed: true, ...at }), null]);
    const hit = sim.takeEvents().find((e) => e.type === 'hit');
    expect(hit?.type === 'hit' && hit.headshot).toBe(true);
  });

  it('stays below the quay dock while its owner swims under it', () => {
    const sim = makeSim({ map: island });
    const a = sim.actor(0);
    sim.placeActor(a, v3(150, sim.world.waterLevel - 1.3, 200.2), 0);
    a.move = 'swim';
    a.grounded = false;
    for (let t = 0; t < 30; t++) sim.step([cmd(sim, 0, {})]);
    expect(a.move).toBe('swim');
    const rig = new CameraRig();
    for (const yaw of [0, 1.6, 3.1, -1.6]) {
      for (const pitch of [-0.4, 0, 0.4]) {
        rig.reset();
        frame(rig, sim, yaw, pitch);
        for (const p of [cameraPose(sim.world, a, a.pos, a.viewHeight, { yaw, pitch }).origin, rig.camera.position]) {
          expect(sim.world.overlapCylinder(p.x, p.z, p.y - 0.05, p.y + 0.05, 0.05)).toBeNull();
        }
      }
    }
  });
});

// ---------------------------------------------------------------- hitbox and drawn character

const parts = buildParts();

/** The renderer's own animation of an actor, one call per simulated tick. */
function animator(sim: Sim, a: Actor) {
  const anim = createAnim(a);
  const result: PoseResult = { root: new Matrix4(), held: null, back: null, wings: 0, visible: true, fade: 1 };
  const solved = new Solved();
  let t = 0;
  return () => {
    const skel = poseActor(
      anim,
      { actor: a, time: t++ * SIM_DT, dt: SIM_DT, aimYaw: a.yaw, aimPitch: a.pitch, pos: a.pos, groundAt: a.grounded ? (x, z, m) => sim.world.groundAt(x, z, m, 0.08).y : undefined },
      result,
    );
    solve(skel, result.held, solved);
    const triangles: { at: [Vector3, Vector3, Vector3]; part: 'head' | 'trunk' | 'other' }[] = [];
    const add = (g: BufferGeometry, m: Matrix4, part: 'head' | 'trunk' | 'other') => {
      const world = new Matrix4().multiplyMatrices(result.root, m);
      const pos = g.getAttribute('position');
      const index = g.getIndex();
      for (let i = 0; i < (index?.count ?? pos.count); i += 3) {
        const at = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(pos, index ? index.getX(i + k) : i + k).applyMatrix4(world));
        triangles.push({ at: at as [Vector3, Vector3, Vector3], part });
      }
    };
    add(parts.head, solved.head, 'head');
    add(parts.helmets[0]!, solved.head, 'head');
    add(parts.torso, solved.torso, 'trunk');
    add(parts.pelvis, solved.pelvis, 'trunk');
    add(parts.packs[0]!, solved.torso, 'other');
    for (let i = 0; i < 2; i++) {
      add(parts.upperArm, solved.upperArm[i]!, 'other');
      add(parts.forearm, solved.forearm[i]!, 'other');
      add(parts.thigh, solved.thigh[i]!, 'other');
      add(parts.shin, solved.shin[i]!, 'other');
      add(parts.boot, solved.boot[i]!, 'other');
    }
    const centre = new Vector3(0, 0.155, 0).applyMatrix4(solved.head).applyMatrix4(result.root);
    return { triangles, centre, helmet: new Vector3(0, 0.215, 0).applyMatrix4(solved.head).applyMatrix4(result.root) };
  };
}

/**
 * Share of the head and trunk seen from one side (radians from dead ahead) that a
 * ray through that spot registers on, cast on a 3 cm grid.
 */
function hittable(a: Actor, triangles: ReturnType<ReturnType<typeof animator>>['triangles'], from: number) {
  const yaw = a.yaw - from;
  const dir = new Vector3(Math.sin(yaw), 0, Math.cos(yaw));
  const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
  const wanted = triangles.filter((t) => t.part !== 'other').flatMap((t) => t.at);
  const us = wanted.map((p) => p.dot(right));
  const vs = wanted.map((p) => p.y);
  const seen = { head: 0, trunk: 0 };
  const hit = { head: 0, trunk: 0 };
  let headshots = 0;
  const ray = new Ray();
  const point = new Vector3();
  for (let u = Math.min(...us); u <= Math.max(...us); u += 0.03) {
    for (let v = Math.min(...vs); v <= Math.max(...vs); v += 0.03) {
      ray.origin.set(0, v, 0).addScaledVector(right, u).addScaledVector(dir, a.pos.x * dir.x + a.pos.z * dir.z - 10);
      ray.direction.copy(dir);
      let nearest = Infinity;
      let part = 'other';
      for (const t of triangles) {
        if (!ray.intersectTriangle(t.at[0], t.at[1], t.at[2], false, point)) continue;
        const d = point.distanceToSquared(ray.origin);
        if (d < nearest) [nearest, part] = [d, t.part];
      }
      if (part !== 'head' && part !== 'trunk') continue;
      seen[part]++;
      const shot = rayActor(ray.origin, ray.direction, 30, a);
      if (shot) hit[part]++;
      if (shot?.head && part === 'head') headshots++;
    }
  }
  return { head: hit.head / seen.head, headshot: headshots / seen.head, trunk: hit.trunk / seen.trunk };
}

describe('hitbox and drawn character', () => {
  const rail = box(-3, 3, -1.06, -0.94, 0, 0.9);
  const deck = box(-3, 3, -7, -1, 0, 1.6);
  const water: FlatMapOptions = { height: () => -6, waterLevel: 0 };
  const run = { moveY: 1, sprintHeld: true };
  const climb = (t: number) => ({ moveY: 1, jumpPressed: t === 0, jumpHeld: true });
  const poses: { name: string; map?: FlatMapOptions; at?: Vec3; move?: MoveState; ticks: number; input: (t: number) => Partial<ActorCommand> }[] = [
    { name: 'standing', ticks: 40, input: () => ({}) },
    { name: 'aiming down', ticks: 40, input: () => ({ pitch: -0.8 }) },
    { name: 'aiming up', ticks: 40, input: () => ({ pitch: 0.8 }) },
    { name: 'sprinting', ticks: 50, input: () => run },
    { name: 'jumping', ticks: 45, input: (t) => ({ moveY: 1, jumpPressed: t === 30, jumpHeld: t >= 30 }) },
    { name: 'crouched', ticks: 40, input: () => ({ crouchHeld: true }) },
    { name: 'crouch-walking', ticks: 66, input: () => ({ crouchHeld: true, moveY: 1 }) },
    { name: 'sliding', ticks: 50, input: (t) => (t < 30 ? run : { ...run, crouchHeld: true, crouchPressed: t === 30 }) },
    { name: 'vaulting', map: { colliders: [rail] }, at: v3(0, 0, -0.5), ticks: 11, input: climb },
    { name: 'mantling', map: { colliders: [deck] }, at: v3(0, 0, -0.5), ticks: 18, input: climb },
    { name: 'treading water', map: water, at: v3(0, -1.3, 0), move: 'swim', ticks: 40, input: () => ({}) },
    { name: 'swimming', map: water, at: v3(0, -1.3, 0), move: 'swim', ticks: 90, input: () => ({ moveY: 1 }) },
    { name: 'gliding', at: v3(0, 100, 0), move: 'glide', ticks: 40, input: () => ({}) },
    { name: 'falling', at: v3(0, 300, 0), move: 'freefall', ticks: 40, input: () => ({}) },
  ];

  it.each(poses)('lands shots on the head and trunk it draws when $name', ({ map, at, move, ticks, input }) => {
    const s = stage(map, at);
    if (move) Object.assign(s.a, { move, grounded: false });
    giveContent(s.sim, s.a, weaponStack('carbine'));
    const pose = animator(s.sim, s.a);
    let drawn = pose();
    for (let t = 0; t < ticks; t++) {
      s.drive(1, () => input(t));
      drawn = pose();
    }
    for (const side of [0, Math.PI / 2]) {
      const share = hittable(s.a, drawn.triangles, side);
      for (const value of Object.values(share)) expect(value, `${JSON.stringify(share)} seen from ${side.toFixed(1)}`).toBeGreaterThan(0.85);
    }
    // Bots put the crosshair here.
    const chest = chestPoint(s.a);
    expect(rayActor(v3(chest.x, chest.y, chest.z + 10), v3(0, 0, -1), 20, s.a)).not.toBeNull();
  });

  it('takes a shot through the helmet of a crouched enemy', () => {
    const sim = makeSim({ count: 2, map: flatMap({ half: 128, colliders: [box(-6, 6, -7.2, -6.8, 0, 5)] }) });
    const me = sim.actor(0);
    const them = sim.actor(1);
    sim.placeActor(me, v3(0, 0, 6), 0);
    sim.placeActor(them, v3(0, 0, -6), Math.PI);
    giveContent(sim, me, weaponStack('longrifle'));
    const pose = animator(sim, them);
    let drawn = pose();
    for (let t = 0; t < 90; t++) {
      sim.step([cmd(sim, 0, { aim: true }), cmd(sim, 1, { crouchHeld: true })]);
      drawn = pose();
    }
    const at = reticleAt(sim, me, v3(drawn.helmet.x, drawn.helmet.y, drawn.helmet.z));
    sim.step([cmd(sim, 0, { aim: true, ...at }), cmd(sim, 1, { crouchHeld: true })]);
    sim.step([cmd(sim, 0, { aim: true, fire: true, firePressed: true, ...at }), cmd(sim, 1, { crouchHeld: true })]);
    expect(them.health).toBeLessThan(100);
  });
});
