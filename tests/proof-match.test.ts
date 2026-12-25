/**
 * Combat, loot, survival and match-flow checks that the other test files do not
 * cover: the real sim and real island, and the app shell with only the renderer,
 * the audio engine and the DOM interface stubbed.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/app';
import { defaultSettings, SETTINGS_KEY } from '../src/app/settings';
import { newIntent, type Frame as BotFrame } from '../src/bots/frame';
import { Travel } from '../src/bots/travel';
import { createInputSystem } from '../src/input/input';
import { buildIsland } from '../src/map/island';
import type { MapData } from '../src/map/types';
import { createSolo } from '../src/modes';
import { add, dot, forwardXZ, normalize, rightXZ, sub, v3, yawFromDir, type Vec3 } from '../src/shared/math';
import { Rng } from '../src/shared/rng';
import { cameraPose } from '../src/sim/combat/aim';
import { chestPoint, headCenter } from '../src/sim/combat/hitbox';
import { giveContent, weaponStack } from '../src/sim/combat/inventory';
import { isBuried, restingHeight } from '../src/sim/combat/placement';
import type { GameEvent } from '../src/sim/events';
import { findInteraction, openCache } from '../src/sim/loot/loot';
import { canExitFlight, exitFlight } from '../src/sim/match/flight';
import { MAP_MARGIN } from '../src/sim/movement/physics';
import { isDryGround, planZones, spiralPoints, travelBudget, type ZonePlan } from '../src/sim/match/zones';
import { Sim, STALL_LIMIT } from '../src/sim/sim';
import { FLIGHT, HEALTH, MELEE, MOVEMENT, RARITY, SIM_DT, STORM, WEAPONS } from '../src/sim/tuning';
import { idleCommand, type Actor, type ActorCommand, type Ruleset, type WeaponId, type WeaponStack } from '../src/sim/types';
import type { ColliderDef } from '../src/sim/world/collider';
import type { World } from '../src/sim/world/world';
import { Hotbar } from '../src/ui/hud/hotbar';
import type { Frame as HudFrame } from '../src/ui/hud/frame';
import { Reticle } from '../src/ui/hud/reticle';
import { StormPanel } from '../src/ui/hud/storm';
import { FocusNav } from '../src/ui/focus';
import { formatClock, formatTime, resultsHeadline } from '../src/ui/logic';
import type { UiEnv } from '../src/ui/env';
import { MapLayers, renderMap } from '../src/ui/map/draw';
import { ResultsScreen } from '../src/ui/screens/results';
import type { ResultsReport, Screen, UiCallbacks } from '../src/ui/types';
import { cmd, flatMap, makeSim } from './helpers';
import { BTN, FakeDocument, FakeTarget, makePad, type FakePad } from './inputFakes';

// ---------------------------------------------------------------- stubbed shell

const shell = vi.hoisted(() => ({ ui: null as unknown, stopped: 0 }));

interface StubUi {
  callbacks: UiCallbacks;
  results: ResultsReport[];
  prompts: string[];
  /** The match the UI had last been told about, each time a pause screen opened. */
  pausedOn: string[];
  screen(): Screen;
}

vi.mock('../src/ui/ui', () => ({
  createUi: (_root: unknown, callbacks: UiCallbacks) => {
    let screen: Screen = 'loading';
    let overlay: 'map' | 'inventory' | null = null;
    let told = 'nothing';
    const ui = {
      callbacks,
      results: [] as ResultsReport[],
      prompts: [] as string[],
      pausedOn: [] as string[],
      show: (s: Screen) => {
        if (s === 'pause') ui.pausedOn.push(told);
        screen = s;
      },
      screen: () => screen,
      overlay: () => overlay,
      setOverlay: (o: 'map' | 'inventory' | null) => void (overlay = o),
      setPausePrompt: (t: string) => void ui.prompts.push(t),
      showResults: (r: ResultsReport) => {
        screen = 'results';
        ui.results.push(r);
      },
      showError: (title: string, message: string) => {
        throw new Error(`${title}: ${message}`);
      },
      setLoading: () => {},
      setNotice: () => {},
      handleEvents: () => {},
      update: (ctx: { mode: { kind: string }; sim: { ruleset: string } }) => void (told = `${ctx.mode.kind} ${ctx.sim.ruleset}`),
      navigate: () => false,
      takeInventoryOps: () => [],
      applySettings: () => {},
      dispose: () => {},
    };
    shell.ui = ui;
    return ui;
  },
}));
vi.mock('../src/render/renderer', () => ({
  createRenderer: () => ({
    setMap() {},
    setSim() {},
    handleEvents() {},
    render() {},
    resize() {},
    applySettings() {},
    stats: () => ({}),
    project: () => null,
    contextLost: () => false,
    dispose() {},
  }),
}));
vi.mock('../src/audio/engine', () => ({
  createAudioEngine: () => ({
    unlock() {},
    load: async () => ({ missing: [] }),
    handle() {},
    ui() {},
    applySettings() {},
    stopAll: () => void shell.stopped++,
    dispose() {},
  }),
}));

// ---------------------------------------------------------------- helpers

const ticks = (s: number) => Math.round(s / SIM_DT);
const DEG = Math.PI / 180;

let cached: MapData | null = null;
const island = () => (cached ??= buildIsland());

const crew = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i}`, isBot: i > 0, variant: i }));

function islandSim(ruleset: Ruleset, seed: number, opts: { n?: number; storm?: boolean; drop?: boolean; loot?: boolean } = {}): Sim {
  const { n = 2, storm = false, drop = false, loot = false } = opts;
  return new Sim({ map: island(), ruleset, seed, mode: 'solo', players: crew(n), storm, drop, loot });
}

/** Steps `count` ticks; `input` gives command overrides by actor id (others idle). */
function play(sim: Sim, count: number, input: (t: number) => Record<number, Partial<ActorCommand>> = () => ({})): GameEvent[] {
  const events: GameEvent[] = [];
  for (let t = 0; t < count; t++) {
    const parts = input(t);
    sim.step(sim.actors.map((a) => (parts[a.id] ? cmd(sim, a.id, parts[a.id]) : null)));
    events.push(...sim.takeEvents());
  }
  return events;
}

const only = <T extends GameEvent['type']>(events: GameEvent[], type: T) =>
  events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);

/** Breaks one brace of each tower (`ways[id]` picks which) and lets the masts land. */
function fellTowers(sim: Sim, ways: readonly [0 | 1, 0 | 1]): void {
  const braces = [...sim.world.all()].filter((c) => c.owner.kind === 'tower' && (c.owner.part === 0 || c.owner.part === 1));
  for (const tower of [0, 1]) {
    const c = braces.find((b) => b.owner.id === tower && b.owner.part === ways[tower])!;
    sim.damageCollider(c, 1000, null, { x: c.def.x, y: c.def.y0, z: c.def.z });
  }
  for (let i = 0; i < ticks(8); i++) sim.step([]);
  expect(sim.env.towers.map((t) => t.phase)).toEqual(['fallen', 'fallen']);
}

/** A minimal element for HUD pieces and the results screen under Node. */
class El {
  readonly children: El[] = [];
  className = '';
  textContent = '';
  innerHTML = '';
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, unknown> = { setProperty: (name: string, value: string) => (this.style[name] = value) };
  private readonly attrs = new Map<string, string>();
  readonly classList = {
    contains: (c: string): boolean => this.className.split(' ').includes(c),
    add: (c: string) => this.classList.toggle(c, true),
    remove: (c: string) => this.classList.toggle(c, false),
    toggle: (c: string, on: boolean = !this.classList.contains(c)) => {
      this.className = [...this.className.split(' ').filter((x) => x && x !== c), ...(on ? [c] : [])].join(' ');
    },
  };
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
    if (k === 'class') this.className = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  append(...nodes: (El | string)[]): void {
    for (const n of nodes) {
      const child = typeof n === 'string' ? Object.assign(new El(), { textContent: n }) : n;
      this.children.push(child);
    }
  }
  replaceChildren(...nodes: (El | string)[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }
  private readonly listeners = new Map<string, () => void>();
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, fn);
  }
  click(): void {
    this.listeners.get('click')!();
  }
  querySelectorAll(): El[] {
    return [];
  }
}

const stubDom = () => vi.stubGlobal('document', { createElement: () => new El(), createElementNS: () => new El() });
const findAll = (el: El, cls: string): El[] => [...(el.classList.contains(cls) ? [el] : []), ...el.children.flatMap((c) => findAll(c, cls))];
const find = (el: unknown, cls: string): El => findAll(el as El, cls)[0]!;
const textOf = (el: unknown, cls: string) => find(el, cls).textContent;

const quietInput = () =>
  createInputSystem(new FakeTarget(), defaultSettings(), {
    getGamepads: () => [],
    document: new FakeDocument(),
    storage: { getItem: () => null, setItem: () => {} },
  });

// ---------------------------------------------------------------- start and survival

describe('start of a match and protection', () => {
  it.each(['zero', 'build'] as const)('gives all sixteen contestants 100 health, no armor and the right overshield (%s)', (ruleset) => {
    const { sim } = createSolo(island(), { ruleset, seed: 11, difficulty: 'normal', population: 16 });
    expect(sim.actors).toHaveLength(16);
    for (const a of sim.actors) {
      expect([a.health, a.armor, a.overshield]).toEqual([100, 0, ruleset === 'zero' ? 50 : 0]);
      // Nothing in the quick bar: the melee tool lives outside it.
      expect(a.inventory.slots).toEqual([null, null, null, null, null]);
    }
    expect([HEALTH.max, HEALTH.armorMax, HEALTH.overshieldMax, HEALTH.overshieldDelay]).toEqual([100, 100, 50, 6]);
  });

  it('caps armor at 100: a cell tops 80 up to 100 and is not used at 100', () => {
    const sim = makeSim({ ruleset: 'zero' });
    const me = sim.actor(0);
    giveContent(sim, me, { kind: 'consumable', id: 'cell', count: 3 });
    play(sim, ticks(0.5), () => ({ 0: {} }));
    me.armor = 80;
    const use = () => play(sim, ticks(3), (t) => ({ 0: t === 0 ? { fire: true, firePressed: true } : {} }));
    const cells = () => (me.inventory.slots[0] as { count: number }).count;
    use();
    expect([me.armor, cells()]).toEqual([100, 2]);
    const again = use();
    expect(only(again, 'useStart')).toHaveLength(0);
    expect(only(again, 'notice').map((e) => e.text)).toEqual(['Armor already full']);
    expect([me.armor, cells()]).toEqual([100, 2]);
  });

  it('takes fall damage straight from health, past the overshield and armor', () => {
    const sim = makeSim({ ruleset: 'zero' });
    const me = sim.actor(0);
    me.armor = 60;
    me.pos.y = 14;
    me.move = 'air';
    me.grounded = false;
    const events = play(sim, ticks(3));
    const impact = only(events, 'land')[0]!.speed;
    expect(impact).toBeGreaterThan(MOVEMENT.fallSafeSpeed);
    expect(100 - me.health).toBeCloseTo((impact - MOVEMENT.fallSafeSpeed) * MOVEMENT.fallDamagePerSpeed, 5);
    expect([me.overshield, me.armor]).toEqual([HEALTH.overshieldMax, 60]);
  });
});

// ---------------------------------------------------------------- melee

describe('the melee tool', () => {
  it.each(['build', 'zero'] as const)('works with a full quick bar, within its range and cone, once per cooldown (%s)', (ruleset) => {
    const setup = (distance: number, degrees: number) => {
      const sim = makeSim({ ruleset, count: 2 });
      const [me, them] = [sim.actor(0), sim.actor(1)];
      const angle = degrees * DEG;
      sim.placeActor(me, v3(0, 0, 0), 0);
      sim.placeActor(them, v3(Math.sin(angle) * distance, 0, -Math.cos(angle) * distance), Math.PI);
      for (let i = 0; i < 5; i++) expect(giveContent(sim, me, weaponStack('carbine'))).toBeNull();
      expect(me.inventory.slots.every((s) => s !== null)).toBe(true);
      return { sim, me, them };
    };
    const pool = (a: Actor) => a.health + a.armor + a.overshield;
    for (const [distance, degrees, lands] of [
      [MELEE.range - 0.05, 0, true],
      [MELEE.range + 0.05, 0, false],
      [1.5, MELEE.coneDeg - 5, true],
      [1.5, MELEE.coneDeg + 5, false],
    ] as const) {
      const { sim, them } = setup(distance, degrees);
      const before = pool(them);
      const events = play(sim, ticks(0.4), (t) => ({ 0: { meleePressed: t === 0 } }));
      expect(only(events, 'melee')).toHaveLength(1);
      expect([distance, degrees, before - pool(them)]).toEqual([distance, degrees, lands ? MELEE.damage : 0]);
    }

    // Emptying the bar does not take the pick away; holding the button swings on the cooldown.
    const { sim, me, them } = setup(1.5, 0);
    play(sim, 1, () => ({ 0: { inventoryOps: [0, 1, 2, 3, 4].map((slot) => ({ op: 'drop' as const, slot })) } }));
    expect(me.inventory.slots.every((s) => s === null)).toBe(true);
    const before = pool(them);
    const swings: number[] = [];
    let hits = 0;
    for (let t = 0; t < ticks(2.5); t++) {
      const events = play(sim, 1, () => ({ 0: { meleePressed: true } }));
      if (only(events, 'melee').length) swings.push(t * SIM_DT);
      hits += only(events, 'hit').length;
    }
    expect(swings.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < swings.length; i++) expect(Math.abs(swings[i]! - swings[i - 1]! - MELEE.cooldown)).toBeLessThanOrEqual(SIM_DT + 1e-9);
    expect(before - pool(them)).toBe(hits * MELEE.damage);
    expect(swings.length - hits).toBeLessThanOrEqual(1); // the last swing may still be winding up
  });
});

// ---------------------------------------------------------------- weapon handling

describe('each weapon', () => {
  const ids = ['carbine', 'scattergun', 'longrifle'] as const;

  /** Actor 0 facing a wall 30 m away, holding nothing, with `id` in slot 2. */
  function range(id: WeaponId, rarity: 0 | 1 | 2 = 0, mag = WEAPONS[id].magazine) {
    const wall: ColliderDef = { shape: 'box', x: 0, z: -30, y0: 0, y1: 12, hx: 30, hz: 0.5, surface: 'stone', visual: 'stone' };
    const sim = makeSim({ map: flatMap({ half: 128, colliders: [wall] }) });
    const me = sim.actor(0);
    me.inventory.slots[1] = weaponStack(id, rarity, mag);
    me.inventory.ammo[WEAPONS[id].ammo] = 30;
    return { sim, me, gun: me.inventory.slots[1] as WeaponStack };
  }
  const draw = (sim: Sim) => play(sim, 1, () => ({ 0: { selectSlot: 1 } }));
  const equipped = (sim: Sim, aim = false) => {
    draw(sim);
    play(sim, ticks(1), () => ({ 0: { aim } }));
  };

  it('has its own equip time and cadence', () => {
    const measured = ids.map((id) => {
      const { sim } = range(id);
      draw(sim);
      const shots: number[] = [];
      for (let t = 1; t < ticks(8) && shots.length < 4; t++) {
        // The automatic is held after one released tick; semi-automatics are pulled every other tick.
        const input: Partial<ActorCommand> = WEAPONS[id].auto
          ? t === 1
            ? {}
            : { fire: true, firePressed: t === 2 }
          : t % 2 === 0
            ? { fire: true, firePressed: true }
            : {};
        if (only(play(sim, 1, () => ({ 0: input })), 'shot').length) shots.push(t * SIM_DT);
      }
      return { id, equip: shots[0]!, cadence: (shots[3]! - shots[0]!) / 3 };
    });
    for (const m of measured) {
      const tune = WEAPONS[m.id];
      expect(m.equip).toBeGreaterThanOrEqual(tune.equip - SIM_DT);
      expect(m.equip).toBeLessThanOrEqual(tune.equip + 2 * SIM_DT);
      expect(m.cadence).toBeGreaterThanOrEqual(tune.fireInterval - SIM_DT / 2);
      expect(m.cadence).toBeLessThanOrEqual(tune.fireInterval + 2 * SIM_DT);
    }
    expect(new Set(measured.map((m) => m.equip.toFixed(2))).size).toBe(3);
  });

  it('reloads in its own time, faster at higher rarity', () => {
    for (const id of ids) {
      for (const rarity of [0, 1, 2] as const) {
        const { sim, me, gun } = range(id, rarity, 0);
        equipped(sim);
        play(sim, 1, () => ({ 0: { reloadPressed: true } }));
        expect(me.weapon.reloading).toBe(true);
        let n = 0;
        while (me.weapon.reloading && n < ticks(6)) {
          play(sim, 1);
          n++;
        }
        expect(Math.abs(n * SIM_DT - WEAPONS[id].reload * RARITY[rarity].reloadScale)).toBeLessThanOrEqual(SIM_DT);
        expect(gun.mag).toBe(WEAPONS[id].magazine);
      }
    }
  });

  it('spreads wider from the hip than down the sights, by its own amount', () => {
    /** RMS angle (degrees) of the traced rays around their mean, over 16 rested shots. */
    const spread = (id: WeaponId, aim: boolean) => {
      const { sim, gun } = range(id);
      equipped(sim, aim);
      const rays: Vec3[] = [];
      for (let k = 0; k < 16; k++) {
        gun.mag = WEAPONS[id].magazine;
        const events = play(sim, 1, () => ({ 0: { aim, fire: true, firePressed: true } }));
        for (const tr of only(events, 'shot')[0]!.tracers) rays.push(normalize(sub(tr.to, tr.from)));
        play(sim, ticks(2), () => ({ 0: { aim } }));
      }
      const mean = normalize(rays.reduce((a, d) => add(a, d), v3()));
      return Math.sqrt(rays.reduce((s, d) => s + Math.acos(Math.min(1, dot(d, mean))) ** 2, 0) / rays.length) / DEG;
    };
    for (const id of ids) {
      const [hip, ads] = [spread(id, false), spread(id, true)];
      expect(hip).toBeGreaterThan(ads);
      // A uniform cone of half-angle t has an RMS of about 0.71 t.
      for (const [rms, cone] of [[hip, WEAPONS[id].hipSpreadDeg], [ads, WEAPONS[id].adsSpreadDeg]] as const) {
        expect(rms).toBeGreaterThan(0.45 * cone);
        expect(rms).toBeLessThan(cone);
      }
    }
  });

  it('recovers from its recoil at its own rate', () => {
    const settle = ids.map((id) => {
      const { sim, me } = range(id);
      equipped(sim);
      play(sim, 1, () => ({ 0: { fire: true, firePressed: true } }));
      expect(me.weapon.recoilPitch).toBeCloseTo(WEAPONS[id].recoilPitchDeg * DEG, 6);
      let n = 0;
      while (me.weapon.recoilPitch > 0 && n < ticks(2)) {
        play(sim, 1);
        n++;
      }
      return n * SIM_DT;
    });
    expect(settle[0]!).toBeLessThan(settle[1]!);
    expect(settle[1]!).toBeLessThan(settle[2]!);
    for (const i of [1, 2]) expect(settle[i]!).toBeCloseTo(WEAPONS[ids[i]!].recoilPitchDeg / WEAPONS[ids[i]!].recoilRecoverDeg, 1);
  });

  it('has its own headshot multiplier and range falloff', () => {
    /** The first shot from `distance` metres that lands where it was aimed. */
    const land = (id: WeaponId, distance: number, at: 'head' | 'chest') => {
      const sim = makeSim({ count: 2, map: flatMap({ half: 256 }) });
      const [me, them] = [sim.actor(0), sim.actor(1)];
      sim.placeActor(me, v3(0, 0, distance / 2), 0);
      sim.placeActor(them, v3(0, 0, -distance / 2), Math.PI);
      giveContent(sim, me, weaponStack(id));
      play(sim, ticks(1), () => ({ 0: { aim: true } }));
      for (let shot = 0; shot < 40; shot++) {
        Object.assign(them, { health: 100, armor: 100 }); // a pool that no single hit can cap
        (me.inventory.slots[0] as WeaponStack).mag = WEAPONS[id].magazine;
        const aim = reticleAt(sim, me, at === 'head' ? headCenter(them) : chestPoint(them));
        const events = play(sim, 1, () => ({ 0: { aim: true, fire: true, firePressed: true, ...aim } }));
        const pellets = only(events, 'impact').filter((e) => e.surface === 'flesh').length;
        const hit = only(events, 'hit')[0];
        if (hit && hit.headshot === (at === 'head')) return { amount: hit.amount, pellets };
        play(sim, ticks(1.5), () => ({ 0: { aim: true } }));
      }
      throw new Error(`${id} never landed on the ${at} from ${distance} m`);
    };
    for (const [id, near, far] of [
      ['carbine', 3, 100],
      ['scattergun', 1.5, 30],
      ['longrifle', 3, 320],
    ] as const) {
      const { damage, headshot, falloffScale } = WEAPONS[id];
      const [body, head, distant] = [land(id, near, 'chest'), land(id, near, 'head'), land(id, far, 'chest')];
      expect([id, body.amount]).toEqual([id, Math.round(damage * body.pellets)]);
      expect([id, head.amount]).toEqual([id, Math.round(damage * headshot * head.pellets)]);
      expect([id, distant.amount]).toEqual([id, Math.round(damage * falloffScale * distant.pellets)]);
    }
    for (const key of ['headshot', 'falloffScale', 'falloffEnd'] as const) expect(new Set(ids.map((id) => WEAPONS[id][key])).size).toBe(3);
  });
});

/** View angles that put the camera ray on `point`. */
function reticleAt(sim: Sim, a: Actor, point: Vec3): { yaw: number; pitch: number } {
  let yaw = yawFromDir(point.x - a.pos.x, point.z - a.pos.z);
  let pitch = 0;
  for (let i = 0; i < 8; i++) {
    const cam = cameraPose(sim.world, { ...a, yaw, pitch, weapon: { ...a.weapon, recoilPitch: 0, recoilYaw: 0 } });
    yaw = yawFromDir(point.x - cam.origin.x, point.z - cam.origin.z);
    pitch = Math.atan2(point.y - cam.origin.y, Math.hypot(point.x - cam.origin.x, point.z - cam.origin.z));
  }
  return { yaw, pitch };
}

// ---------------------------------------------------------------- healing

describe('a heal in progress', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it('slows the walk, shows count and time on the HUD, and applies only on completion', () => {
    stubDom();
    const sim = makeSim({ map: flatMap({ half: 128 }) });
    const me = sim.actor(0);
    giveContent(sim, me, { kind: 'consumable', id: 'mend', count: 2 });
    play(sim, ticks(0.5), () => ({ 0: {} }));
    me.health = 30;
    const input = quietInput();
    const [hotbar, reticle] = [new Hotbar(), new Reticle()];
    const hud = () => {
      const frame = {
        viewer: me, sim, self: true, overlay: null, time: sim.match.time, dt: SIM_DT, height: 900, reduced: false,
        ctx: { input, settings: defaultSettings() },
      } as unknown as HudFrame;
      hotbar.update(frame, null, null);
      reticle.update(frame);
      return {
        item: textOf(hotbar.el, 'sb-item-text'),
        progress: textOf(reticle.el, 'sb-progress-label'),
        ring: !find(reticle.el, 'sb-progress-box').hasAttribute('hidden'),
      };
    };
    const speed = () => Math.hypot(me.vel.x, me.vel.z);
    expect(hud().item).toMatch(/^Mend Gel ×2 .*3\.2 s$/);
    expect(hud().ring).toBe(false);

    play(sim, 1, () => ({ 0: { fire: true, firePressed: true } }));
    play(sim, ticks(1.2), () => ({ 0: { moveY: 1 } }));
    expect(speed()).toBeCloseTo(MOVEMENT.runSpeed * MOVEMENT.consumableSpeedScale, 3);
    expect(hud()).toMatchObject({ progress: 'Using Mend Gel · 2.0 s', ring: true });
    expect(me.health).toBe(30);

    const rest = play(sim, ticks(2.2), () => ({ 0: { moveY: 1 } }));
    expect(only(rest, 'useDone')).toHaveLength(1);
    expect(me.health).toBe(80);
    expect(hud().item).toMatch(/^Mend Gel ×1 /);
    expect(hud().ring).toBe(false);
    expect(speed()).toBeCloseTo(MOVEMENT.runSpeed, 3);
  });
});

// ---------------------------------------------------------------- drop

describe('the drop', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it('shows the first safe circle from the moving ship, before anyone can have landed', () => {
    stubDom();
    const sim = islandSim('build', 4, { n: 4, storm: true, drop: true });
    const me = sim.actor(0);
    play(sim, 1);
    const start = { ...me.pos };
    play(sim, ticks(1));
    expect(me.move).toBe('transport');
    expect(Math.hypot(me.pos.x - start.x, me.pos.z - start.z)).toBeCloseTo(FLIGHT.speed, 3);
    const state = sim.storm!.state;
    expect(state.stage).toBe('loot');
    expect(state.next).toEqual(sim.storm!.circles[1]);
    expect(state.next!.radius).toBeLessThan(state.radius);
    const panel = new StormPanel();
    panel.update({ sim, viewer: me, ctx: { viewYaw: me.yaw } } as unknown as HudFrame);
    expect(textOf(panel.el, 'sb-storm-label')).toBe('Storm forms in');
    expect(textOf(panel.el, 'sb-storm-time')).toBe(formatClock(STORM.lootTime - sim.match.time));
    expect(textOf(panel.el, 'sb-storm-where')).toMatch(/^(Next zone \d+\s?m|Inside the next zone)$/);
    expect(find(panel.warning, 'sb-outside').hasAttribute('hidden')).toBe(true);
  });

  it('lets riders jump, steer, dive and open the wingsuit, and sets them down unhurt', () => {
    const sim = islandSim('build', 4, { n: 5, drop: true });
    const f = sim.flight!;
    while (f.t < f.duration / 2) play(sim, 1);
    expect(canExitFlight(sim)).toBe(true);
    const yaw = sim.actor(0).yaw;
    play(sim, 1, () => Object.fromEntries(sim.actors.map((a) => [a.id, { jumpPressed: true }])));
    expect(sim.actors.map((a) => a.move)).toEqual(['freefall', 'freefall', 'freefall', 'freefall', 'freefall']);

    // 0 lets go, 1 steers left, 2 steers right, 3 dives, 4 opens the wingsuit at once.
    const inputs: Partial<ActorCommand>[] = [{}, { moveX: -1 }, { moveX: 1 }, { moveY: 1, pitch: -1.2 }, {}];
    const glideAt: number[] = [];
    const landedAt: number[] = [];
    const exit = sim.actors.map((a) => ({ ...a.pos }));
    let fastestDive = 0;
    let fastestFall = 0;
    const deploys = new Map<number, number>();
    for (let t = 1; t <= ticks(60) && landedAt.filter((x) => x !== undefined).length < 5; t++) {
      const events = play(sim, 1, () =>
        Object.fromEntries(inputs.map((input, id) => [id, id === 4 && t === 1 ? { jumpPressed: true } : input])),
      );
      for (const e of only(events, 'deploy')) deploys.set(e.actor, (deploys.get(e.actor) ?? 0) + 1);
      for (const a of sim.actors) {
        if (a.move === 'glide') glideAt[a.id] ??= t;
        if (a.move === 'ground' || a.move === 'swim') landedAt[a.id] ??= t;
      }
      if (sim.actor(3).move === 'freefall') fastestDive = Math.max(fastestDive, -sim.actor(3).vel.y);
      if (sim.actor(0).move === 'freefall') fastestFall = Math.max(fastestFall, -sim.actor(0).vel.y);
    }
    for (const a of sim.actors) {
      expect([a.id, a.alive, a.health]).toEqual([a.id, true, 100]);
      expect(['ground', 'swim']).toContain(a.move);
      expect(deploys.get(a.id)).toBe(1);
    }
    expect(glideAt[4]).toBeLessThan(glideAt[0]!); // opened by hand
    expect(glideAt[3]!).toBeLessThan(glideAt[0]!); // diving reaches the opening height sooner
    expect(fastestDive).toBeGreaterThan(fastestFall + 5);
    expect(landedAt[4]!).toBeGreaterThan(landedAt[0]!);
    const right = rightXZ(yaw);
    const drift = (id: number) => dot(sub(sim.actor(id).pos, exit[id]!), right);
    expect(drift(1)).toBeLessThan(drift(0) - 20);
    expect(drift(2)).toBeGreaterThan(drift(0) + 20);
  });

  it('forces every idle rider off by the end of the flight and lands them unhurt, on 30 seeds', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const sim = islandSim('zero', seed, { n: 16, drop: true });
      const f = sim.flight!;
      play(sim, ticks(f.duration) + 1);
      expect(f.active).toBe(false);
      expect(sim.actors.filter((a) => a.move === 'transport')).toHaveLength(0);
      for (let t = 0; t < ticks(40) && sim.actors.some((a) => a.move !== 'ground' && a.move !== 'swim'); t++) play(sim, 1);
      for (const a of sim.actors) {
        expect([seed, a.alive, a.health]).toEqual([seed, true, 100]);
        expect(['ground', 'swim']).toContain(a.move);
      }
    }
  }, 60_000);

  it('never hurts on the way down, wherever riders jump, steer and dive (640 riders)', () => {
    const hurt: string[] = [];
    for (let seed = 1; seed <= 20; seed++) {
      const sim = islandSim(seed % 2 ? 'build' : 'zero', seed, { n: 32, drop: true });
      const rng = new Rng(seed * 991);
      const plan = sim.actors.map(() => ({
        jumpAt: rng.float(0, sim.flight!.duration),
        yaw: rng.float(-Math.PI, Math.PI),
        turn: rng.float(-0.5, 0.5),
        dive: rng.chance(0.6),
        openAfter: rng.float(0, 20),
      }));
      const landed = new Set<number>();
      for (let t = 0; t < ticks(100) && landed.size < sim.actors.length; t++) {
        const commands = sim.actors.map((a, i) => {
          const p = plan[i]!;
          const c = idleCommand(p.yaw, p.dive ? -1.3 : 0);
          if (a.move === 'transport') c.jumpPressed = sim.flight!.t >= p.jumpAt && canExitFlight(sim);
          else if (!landed.has(a.id)) {
            c.moveY = 1;
            c.moveX = p.turn;
            c.jumpPressed = c.jumpHeld = Math.abs(t * SIM_DT - p.jumpAt - p.openAfter) < SIM_DT;
          }
          return c;
        });
        sim.step(commands);
        for (const e of sim.takeEvents()) {
          if (e.type === 'hit' && !landed.has(e.actor)) hurt.push(`seed ${seed} rider ${e.actor}: ${e.cause} ${e.amount.toFixed(0)}`);
        }
        for (const a of sim.actors) if (a.move === 'ground' || a.move === 'swim') landed.add(a.id);
      }
      expect([seed, landed.size]).toEqual([seed, sim.actors.length]);
    }
    expect(hurt).toEqual([]);
  }, 120_000);
});

// ---------------------------------------------------------------- loot

const R = MOVEMENT.radius;
const STEP_UP = MOVEMENT.stepHeight;
const SWIM_FEET = -MOVEMENT.swimFloatDepth;
const TAN_MAX_WALK = Math.tan(MOVEMENT.maxWalkSlopeDeg * DEG);

/** Feet height after a short horizontal move, or null if blocked (walking only, no swimming). */
function substep(world: World, x: number, z: number, y: number, run: number): number | null {
  const ground = world.groundAt(x, z, y + STEP_UP, R);
  const next = ground.y;
  if (next < world.waterLevel - MOVEMENT.swimDepth) return null;
  const rise = next - y;
  if (rise > STEP_UP + 0.02) return null;
  if (!ground.collider && rise > TAN_MAX_WALK * run + 1e-3) {
    const t = world.terrain;
    const e = 0.02;
    const steep = Math.hypot(t.heightAt(x + e, z) - t.heightAt(x - e, z), t.heightAt(x, z + e) - t.heightAt(x, z - e)) / (2 * e);
    if (steep > TAN_MAX_WALK) return null;
  }
  const feet = Math.max(next, y, SWIM_FEET);
  if (world.overlapCylinder(x, z, feet + STEP_UP, feet + MOVEMENT.crouchHeight, R) !== null) return null;
  return next;
}

function walk(world: World, ax: number, az: number, y: number, bx: number, bz: number): number | null {
  const length = Math.hypot(bx - ax, bz - az);
  const pieces = Math.max(1, Math.ceil(length / 0.34));
  let feet = y;
  for (let i = 1; i <= pieces; i++) {
    const t = i / pieces;
    const next = substep(world, ax + (bx - ax) * t, az + (bz - az) * t, feet, length / pieces);
    if (next === null) return null;
    feet = next;
  }
  return feet;
}

function mantle(world: World, ax: number, az: number, y: number, bx: number, bz: number): number | null {
  const top = world.groundAt(bx, bz, y + MOVEMENT.mantleMaxHeight, R);
  const ledge = top.collider;
  if (!ledge || !ledge.climbable || top.y <= y + STEP_UP) return null;
  const clear = (x: number, z: number) => world.overlapCylinder(x, z, top.y + 0.05, top.y + MOVEMENT.crouchHeight, R) === null;
  if (!clear(bx, bz) || !clear((ax + bx) / 2, (az + bz) / 2)) return null;
  return world.overlapCylinder(ax, az, y + STEP_UP, top.y + 0.9, R, (c) => c.id === ledge.id) === null ? top.y : null;
}

/** A 1 m walking flood from `start`; lists the spots near `p` that can be walked to and back. */
function explore(world: World, start: Vec3): (p: Vec3, radius: number) => Vec3[] {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const preds: number[][] = [];
  const cells = new Map<number, number[]>();
  const key = (x: number, z: number) => (x + 512) * 1024 + (z + 512);
  const visit = (x: number, z: number, y: number) => {
    let list = cells.get(key(x, z));
    if (!list) cells.set(key(x, z), (list = []));
    for (const id of list) if (Math.abs(ys[id]! - y) < 0.3) return { id, fresh: false };
    const id = ys.length;
    xs.push(x);
    ys.push(y);
    zs.push(z);
    preds.push([]);
    list.push(id);
    return { id, fresh: true };
  };
  const queue = [visit(Math.round(start.x), Math.round(start.z), start.y).id];
  for (let head = 0; head < queue.length; head++) {
    const from = queue[head]!;
    const [x, y, z] = [xs[from]!, ys[from]!, zs[from]!];
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const [nx, nz] = [x + dx, z + dz];
      if (Math.abs(nx) > 300 || Math.abs(nz) > 300) continue;
      const feet = walk(world, x, z, y, nx, nz) ?? mantle(world, x, z, y, nx, nz);
      if (feet === null) continue;
      const node = visit(nx, nz, feet);
      preds[node.id]!.push(from);
      if (node.fresh) queue.push(node.id);
    }
  }
  const returns = new Uint8Array(ys.length);
  returns[0] = 1;
  const back = [0];
  for (let head = 0; head < back.length; head++) {
    for (const p of preds[back[head]!]!) {
      if (returns[p]) continue;
      returns[p] = 1;
      back.push(p);
    }
  }
  return (p, radius) => {
    const found: Vec3[] = [];
    for (let cx = Math.ceil(p.x - radius); cx <= Math.floor(p.x + radius); cx++) {
      for (let cz = Math.ceil(p.z - radius); cz <= Math.floor(p.z + radius); cz++) {
        if (Math.hypot(cx - p.x, cz - p.z) > radius) continue;
        for (const id of cells.get(key(cx, cz)) ?? []) if (returns[id] && Math.abs(ys[id]! - p.y) <= 0.8) found.push(v3(cx, ys[id]!, cz));
      }
    }
    return found;
  };
}

describe('island loot on 32 seeds in both rulesets', () => {
  const SEEDS = Array.from({ length: 32 }, (_, i) => i + 1);
  const RULESETS = ['build', 'zero'] as const;

  /** A match's map loot with every cache already opened. */
  const lootSim = (ruleset: Ruleset, seed: number) => {
    const sim = islandSim(ruleset, seed, { loot: true });
    sim.loot.caches.forEach((_, i) => openCache(sim, sim.actor(0), i));
    sim.step([]);
    return sim;
  };

  it('arms every named landmark with two different weapons, their ammunition and healing', () => {
    expect(island().landmarks.map((l) => l.id)).toEqual(['gorge', 'quay', 'sunspire', 'mossbank']);
    for (const ruleset of RULESETS) {
      for (const seed of SEEDS) {
        const items = [...islandSim(ruleset, seed, { loot: true }).loot.items.values()];
        for (const l of island().landmarks) {
          const here = items.filter((i) => Math.hypot(i.pos.x - l.x, i.pos.z - l.z) <= l.radius);
          const armed = new Set<WeaponId>();
          for (const gun of here) {
            const content = gun.content;
            if (content.kind !== 'weapon') continue;
            const fed = here.some(
              (a) => a.content.kind === 'ammo' && a.content.ammo === WEAPONS[content.id].ammo && Math.hypot(a.pos.x - gun.pos.x, a.pos.z - gun.pos.z) <= 1.5,
            );
            if (fed) armed.add(content.id);
          }
          const heals = here.filter((i) => i.content.kind === 'consumable' && i.content.id === 'mend').length;
          expect({ seed, ruleset, at: l.id, armed: armed.size >= 2, heals: heals >= 1 }).toEqual({ seed, ruleset, at: l.id, armed: true, heals: true });
        }
      }
    }
  }, 60_000);

  it('keeps every pickup, cache contents included, on open dry floor', () => {
    const bad: string[] = [];
    let total = 0;
    for (const ruleset of RULESETS) {
      for (const seed of SEEDS) {
        const sim = lootSim(ruleset, seed);
        for (const item of sim.loot.items.values()) {
          total++;
          const { x, y, z } = item.pos;
          const floor = restingHeight(sim.world, x, z, y + 0.6);
          if (isBuried(sim.world, item.pos) || y < sim.world.waterLevel - 0.05 || Math.abs(floor - y) > 0.1) {
            bad.push(`${ruleset} ${seed} ${item.content.kind} at ${x.toFixed(1)},${y.toFixed(2)},${z.toFixed(1)}`);
          }
        }
      }
    }
    expect(total).toBeGreaterThan(10_000);
    expect(bad.slice(0, 10)).toEqual([]);
  }, 60_000);

  it.each([
    ['standing', null],
    ['fallen the first way', [0, 0]],
    ['fallen the second way', [1, 1]],
  ] as const)('keeps every pickup walkable to and back, and every cache openable, with both towers %s', (_, ways) => {
    for (const ruleset of RULESETS) {
      const base = islandSim(ruleset, 1, { loot: true });
      if (ways) fellTowers(base, ways);
      const walkable = explore(base.world, island().practice.spawn);
      const bad: string[] = [];
      for (const seed of SEEDS) {
        const sim = lootSim(ruleset, seed);
        if (ways) fellTowers(sim, ways);
        for (const item of sim.loot.items.values()) {
          if (walkable(item.pos, 1.5).length === 0) {
            bad.push(`${ruleset} ${seed} ${item.content.kind} at ${item.pos.x.toFixed(1)},${item.pos.y.toFixed(2)},${item.pos.z.toFixed(1)}`);
          }
        }
      }
      expect(bad.slice(0, 10)).toEqual([]);

      // Caches: some walkable spot offers the open prompt.
      base.loot.items.clear();
      const me = base.actor(0);
      expect(base.loot.caches.length).toBeGreaterThan(20);
      const shut = base.loot.caches.filter(
        (cache, index) =>
          !walkable(cache.pos, 2.5).some((spot) => {
            base.placeActor(me, spot, yawFromDir(cache.pos.x - spot.x, cache.pos.z - spot.z));
            const offer = findInteraction(base, me);
            return offer?.kind === 'cache' && offer.index === index;
          }),
      );
      expect(shut.map((c) => `${ruleset} cache ${c.id} at ${c.pos.x},${c.pos.y},${c.pos.z}`)).toEqual([]);
    }
  }, 90_000);

  it('lets only one of sixteen contestants take a pickup or open a cache on the same tick', () => {
    const map = flatMap({ extra: { caches: [{ x: 10, y: 0, z: 0, yaw: 0 }] } });
    const sim = makeSim({ map, count: 16, loot: true });
    const ring = (cx: number) =>
      sim.actors.forEach((a, i) => {
        const angle = (i / 16) * Math.PI * 2;
        const at = v3(cx + Math.cos(angle) * 1.6, 0, Math.sin(angle) * 1.6);
        sim.placeActor(a, at, yawFromDir(cx - at.x, -at.z));
      });
    const all = () => Object.fromEntries(sim.actors.map((a) => [a.id, { interactPressed: true }]));

    ring(0);
    sim.loot.add(v3(0, 0, 0), weaponStack('longrifle'), 'spawn');
    const taken = play(sim, 1, all);
    expect(only(taken, 'pickup').filter((e) => e.content.kind === 'weapon')).toHaveLength(1);
    expect(sim.actors.filter((a) => a.inventory.slots.some((s) => s?.kind === 'weapon'))).toHaveLength(1);
    expect([...sim.loot.items.values()].filter((i) => i.content.kind === 'weapon' && i.source === 'spawn')).toHaveLength(0);

    ring(10);
    const opened = play(sim, 1, all);
    expect(only(opened, 'cacheOpen')).toHaveLength(1);
    const fromCache = [...sim.loot.items.values()].filter((i) => i.source === 'cache');
    const picked = only(opened, 'pickup');
    expect(fromCache.length + picked.length).toBeGreaterThanOrEqual(2);
    expect(fromCache.length + picked.length).toBeLessThanOrEqual(4);
  });
});

// ---------------------------------------------------------------- storm

describe('storm zones on 32 seeds, walking routes only', () => {
  const SEEDS = Array.from({ length: 32 }, (_, i) => i + 1);
  const plans = new Map<Ruleset, ZonePlan[]>();

  /** The circles a match with `seed` will use, replayed from its storm stream. */
  const planFor = (sim: Sim, seed: number) => {
    const root = new Rng(seed);
    root.fork('loot');
    return planZones(sim, root.fork('storm'));
  };
  const plansFor = (ruleset: Ruleset) => {
    let list = plans.get(ruleset);
    if (!list) {
      const base = islandSim(ruleset, 1);
      plans.set(ruleset, (list = SEEDS.map((seed) => planFor(base, seed))));
    }
    return list;
  };

  it('replays the circles a real match chooses', () => {
    for (const ruleset of ['build', 'zero'] as const) {
      for (const seed of [2, 17]) expect(plansFor(ruleset)[seed - 1]!.circles).toEqual(islandSim(ruleset, seed, { storm: true }).storm!.circles);
    }
  }, 120_000);

  it.each([
    ['build', 'standing', null],
    ['zero', 'standing', null],
    ['build', 'fallen the first way', [0, 0]],
    ['zero', 'fallen the second way', [1, 1]],
  ] as const)('keeps every next circle and the final point walkable in time (%s, both towers %s)', (ruleset, _, ways) => {
    const list = plansFor(ruleset);
    const sim = islandSim(ruleset, 1);
    if (ways) fellTowers(sim, ways);
    const share = (points: { x: number; z: number }[], field: (x: number, z: number) => number | null, budget: number) => {
      const dry = points.filter((p) => isDryGround(sim, p.x, p.z));
      expect(dry.length).toBeGreaterThan(0);
      const ok = dry.filter((p) => {
        let d = field(p.x, p.z);
        if (d === null) {
          const open = sim.nav.nearest({ x: p.x, y: sim.world.terrain.heightAt(p.x, p.z), z: p.z });
          d = open ? field(open.x, open.z) : null;
        }
        return d !== null && d <= budget;
      });
      return ok.length / dry.length;
    };
    list.forEach((plan, k) => {
      for (let cycle = 1; cycle <= STORM.cycles.length; cycle++) {
        const from = plan.circles[cycle - 1]!;
        const to = plan.circles[cycle]!;
        const { warn, close } = STORM.cycles[cycle - 1]!;
        // The opening circle reaches out to sea; sample the island inside it.
        const area = cycle === 1 ? { ...from, radius: 300 } : from;
        const inTime = share(spiralPoints(area, 48), sim.nav.distanceField(to), travelBudget(warn, close));
        expect({ seed: k + 1, cycle, ok: inTime >= 0.9 }).toEqual({ seed: k + 1, cycle, ok: true });
      }
      const last = plan.circles[STORM.cycles.length]!;
      const point = plan.circles[STORM.cycles.length + 1]!;
      const field = sim.nav.distanceField({ x: point.x, z: point.z, radius: 2 });
      const inside = share(spiralPoints(last, 48), field, travelBudget(0, STORM.finalClose));
      expect({ seed: k + 1, final: inside >= 0.9 }).toEqual({ seed: k + 1, final: true });
    });
  }, 120_000);

  it.each([
    ['build', 3, 0, 0],
    ['zero', 7, 1, 1],
    ['build', 11, 0, 1],
    ['zero', 23, 1, 0],
  ] as const)('walks six fighters in from the coast ahead of the storm with both towers down (%s seed %i)', (ruleset, seed, a, b) => {
    const sim = islandSim(ruleset, seed, { n: 6, storm: true });
    sim.actors.forEach((actor, k) => {
      const angle = (k / 6) * Math.PI * 2 + 0.3;
      let spot: Vec3 | null = null;
      for (let r = 270; r > 0 && !spot; r -= 3) {
        const [x, z] = [Math.cos(angle) * r, Math.sin(angle) * r];
        const y = island().terrain.heightAt(x, z);
        const open = y > 1 ? sim.nav.nearest({ x, y, z }) : null;
        if (open && open.y > 0.5) spot = open;
      }
      sim.placeActor(actor, spot!, 0);
    });
    const starts = sim.actors.map((actor) => ({ ...actor.pos }));
    fellTowers(sim, [a, b]);

    const legs = sim.actors.map(() => new Travel());
    const early: string[] = [];
    let aliveAtSqueeze = 0;
    let last = sim.actors.map((x) => x.health);
    for (let t = 0; t < ticks(STALL_LIMIT) && sim.match.phase !== 'ended'; t++) {
      const storm = sim.storm!.state;
      const frame = { sim, tick: sim.tick, time: sim.match.time, arena: null, paths: 8 } as unknown as BotFrame;
      const commands = sim.actors.map((actor) => {
        if (!actor.alive) return null;
        // Head for the next circle as soon as it is shown; walking only.
        const goal = storm.next ?? { x: storm.center.x, z: storm.center.z, radius: storm.radius };
        const intent = newIntent();
        const to = v3(goal.x, island().terrain.heightAt(goal.x, goal.z), goal.z);
        legs[actor.id]!.go(frame, actor, intent, to, { radius: Math.max(1.5, goal.radius * 0.5), sprint: true });
        const c: ActorCommand = idleCommand(actor.yaw, actor.pitch);
        if (Math.hypot(intent.moveX, intent.moveZ) > 0.05) c.yaw = yawFromDir(intent.moveX, intent.moveZ);
        const [f, r] = [forwardXZ(c.yaw), rightXZ(c.yaw)];
        c.moveY = intent.moveX * f.x + intent.moveZ * f.z;
        c.moveX = intent.moveX * r.x + intent.moveZ * r.z;
        c.crouchHeld = intent.crouch;
        c.jumpPressed = c.jumpHeld = intent.jump;
        c.sprintHeld = intent.sprint && c.moveY > 0.55;
        return Object.assign(c, intent.buttons);
      });
      const stage = storm.stage;
      sim.step(commands);
      sim.takeEvents();
      if (stage === 'close' && sim.storm!.state.stage === 'final') aliveAtSqueeze = sim.match.aliveCount;
      sim.actors.forEach((actor, i) => {
        if (actor.health < last[i]! && (stage === 'loot' || stage === 'warn' || stage === 'close')) early.push(`${actor.name} ${stage}`);
        last[i] = actor.health;
      });
    }
    expect(early).toEqual([]);
    expect(aliveAtSqueeze).toBe(6);
    // They really had to travel to stay ahead of it.
    sim.actors.forEach((actor, i) => expect(Math.hypot(actor.pos.x - starts[i]!.x, actor.pos.z - starts[i]!.z)).toBeGreaterThan(50));
    expect(sim.match).toMatchObject({ phase: 'ended', stalled: false });
  }, 120_000);
});

describe('the storm display', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it('shows the countdown, the damage rate and the way back to a viewer outside the zone', () => {
    stubDom();
    const sim = islandSim('zero', 9, { storm: true });
    const me = sim.actor(0);
    const storm = sim.storm!;
    while (!(storm.state.cycle === 2 && storm.state.stage === 'warn')) storm.step(0.5);
    storm.step(5);
    const { center, radius, timeLeft, dps, next } = storm.state;
    const side = center.x > 0 ? -1 : 1; // the side of the circle that is well inside the world
    sim.placeActor(me, v3(center.x + side * (radius + 40), 10, center.z), 0);
    const panel = new StormPanel();
    panel.update({ sim, viewer: me, ctx: { viewYaw: 0 } } as unknown as HudFrame);
    expect(textOf(panel.el, 'sb-storm-title')).toBe('Storm phase 2');
    expect(textOf(panel.el, 'sb-storm-label')).toBe('Zone shrinks in');
    expect(textOf(panel.el, 'sb-storm-time')).toBe(formatClock(timeLeft));
    expect(textOf(panel.el, 'sb-storm-dps')).toBe(`${dps} dmg/s outside the zone`);
    expect(textOf(panel.el, 'sb-storm-where')).toBe('Safe zone 40\u00a0m');
    expect(next!.radius).toBeLessThan(radius);
    expect(find(panel.warning, 'sb-outside').hasAttribute('hidden')).toBe(false);
    expect(textOf(panel.warning, 'sb-outside-text')).toBe('Outside the safe zone');
    expect(textOf(panel.warning, 'sb-outside-sub')).toBe(`40 m to safety · ${dps} dmg/s`);
    // Facing north, the arrow turns a quarter turn toward the centre: left of it is east, right of it is west.
    const turn = `rotate(${(-side * (Math.PI / 2)).toFixed(3)}rad)`;
    expect((findAll(panel.warning as unknown as El, 'sb-arrow')[0]!.style as Record<string, unknown>).transform).toBe(turn);
    expect((findAll(panel.el as unknown as El, 'sb-arrow')[0]!.style as Record<string, unknown>).transform).toBe(turn);

    // Back inside, the warning goes away.
    sim.placeActor(me, v3(center.x, 10, center.z), 0);
    panel.update({ sim, viewer: me, ctx: { viewYaw: 0 } } as unknown as HudFrame);
    expect(find(panel.warning, 'sb-outside').hasAttribute('hidden')).toBe(true);
  });

  it('draws the current boundary and the next one on the map', () => {
    const circles: number[][] = [];
    let arc: number[] = [];
    const state: Record<string | symbol, unknown> = {};
    // A canvas context that only remembers which circles were stroked.
    const ctx = new Proxy(state, {
      get: (t, op) =>
        t[op] ??
        ((...args: number[]) => {
          if (op === 'arc') arc = args.slice(0, 3);
          if (op === 'stroke' && arc.length) circles.push(arc);
          if (op === 'beginPath') arc = [];
        }),
      set: (t, op, value) => ((t[op] = value), true),
    });
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) });
    vi.stubGlobal(
      'ImageData',
      class {
        readonly data: Uint8ClampedArray;
        constructor(width: number, height: number) {
          this.data = new Uint8ClampedArray(width * height * 4);
        }
      },
    );
    const sim = islandSim('build', 9, { storm: true });
    const me = sim.actor(0);
    sim.storm!.step(STORM.lootTime + STORM.cycles[0].warn + STORM.cycles[0].close + 1);
    const { center, radius, next } = sim.storm!.state;
    renderMap(ctx as unknown as CanvasRenderingContext2D, { cx: 0, cz: 0, scale: 1, w: 640, h: 640 }, new MapLayers(), {
      sim, viewer: me, viewYaw: 0, waypoint: null, time: 0, flight: false, reduced: false,
    });
    expect(circles).toContainEqual([center.x, center.z, radius]);
    expect(circles).toContainEqual([next!.x, next!.z, next!.radius]);
  });
});

// ---------------------------------------------------------------- resolution

describe('resolution', () => {
  it('ends in one draw when the last two shoot each other on the same tick, then freezes', () => {
    const sim = makeSim({ ruleset: 'zero', count: 2, mode: 'solo' });
    const [a, b] = [sim.actor(0), sim.actor(1)];
    sim.placeActor(a, v3(0, 0, 2), 0);
    sim.placeActor(b, v3(0, 0, -2), Math.PI);
    for (const x of [a, b]) giveContent(sim, x, weaponStack('scattergun'));
    play(sim, ticks(1), () => ({ 0: {}, 1: {} }));
    for (const x of [a, b]) Object.assign(x, { health: 1, overshield: 0 });
    const aim = { 0: reticleAt(sim, a, v3(b.pos.x, 1.1, b.pos.z)), 1: reticleAt(sim, b, v3(a.pos.x, 1.1, a.pos.z)) };
    const events = play(sim, 1, () => ({ 0: { ...aim[0], fire: true, firePressed: true }, 1: { ...aim[1], fire: true, firePressed: true } }));
    expect(only(events, 'shot')).toHaveLength(2);
    expect(only(events, 'eliminated').map((e) => e.by).sort()).toEqual([0, 1]);
    expect(only(events, 'matchEnd')).toMatchObject([{ winner: null, draw: true }]);
    expect(sim.match).toMatchObject({ phase: 'ended', draw: true, winner: null, aliveCount: 0 });
    expect([a.stats.placement, b.stats.placement, a.stats.eliminations, b.stats.eliminations]).toEqual([1, 1, 1, 1]);
    const frozen = structuredClone([sim.match, a.stats, b.stats, a.pos, b.pos]);
    expect(play(sim, ticks(2), () => ({ 0: { fire: true, firePressed: true, moveY: 1 } }))).toEqual([]);
    expect([sim.match, a.stats, b.stats, a.pos, b.pos]).toEqual(frozen);
  });

  it('flags a match that outlives the safety limit as stalled', () => {
    const sim = makeSim({ count: 2, mode: 'solo' });
    for (let i = 0; i < ticks(STALL_LIMIT) + 5 && sim.match.phase !== 'ended'; i++) sim.step([]);
    expect(sim.match).toMatchObject({ phase: 'ended', stalled: true, winner: null });
    expect(sim.match.time).toBeGreaterThan(STALL_LIMIT);
    expect(sim.match.time).toBeLessThan(STALL_LIMIT + 1);
  }, 60_000);
});

// ---------------------------------------------------------------- app shell

describe('the app around a solo match', () => {
  let clock = 100_000;
  const queued: ((t: number) => void)[] = [];
  let pads: (FakePad | null)[] = [];
  let win: FakeTarget;
  let doc: FakeDocument & { hidden: boolean; body: unknown; createElement: unknown };
  let app: App;
  let inner: any;

  const ui = () => shell.ui as StubUi;
  const snap = () => app.snapshot() as any;
  const frame = (ms = 1000 / 60) => {
    clock += ms;
    for (const cb of queued.splice(0)) cb(clock);
  };
  const frames = (count: number, ms?: number) => {
    for (let i = 0; i < count; i++) frame(ms);
  };
  /** A match appears two frames after it is asked for, behind the loading screen. */
  const loaded = () => frames(2);
  const key = (type: 'keydown' | 'keyup', code: string) => void win.dispatch(type, { code, repeat: false });
  const tap = (code: string) => {
    key('keydown', code);
    frame();
    key('keyup', code);
  };

  beforeAll(async () => {
    win = new FakeTarget();
    doc = Object.assign(new FakeDocument(), {
      hidden: false,
      body: { appendChild: () => {} },
      createElement: () => ({ style: {}, hidden: false, textContent: '' }),
    });
    const store = new Map([[SETTINGS_KEY, JSON.stringify({ ...defaultSettings(), difficulty: 'easy' })]]);
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('navigator', { getGamepads: () => pads });
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => queued.push(cb));
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const canvas = Object.assign(new FakeTarget(), {
      requestPointerLock: () => {
        doc.pointerLockElement = canvas;
        doc.dispatch('pointerlockchange');
      },
    });
    app = new App(canvas as unknown as HTMLCanvasElement, {} as HTMLElement, new URLSearchParams('seed=5'));
    inner = app;
    let booted = false;
    const booting = app.boot().then(() => (booted = true));
    while (!booted) {
      for (const cb of queued.splice(0)) cb(clock);
      await new Promise((r) => setTimeout(r, 0));
    }
    await booting;
  }, 60_000);

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('freezes storm, health, timers and positions while paused, then resumes without catch-up or stale input', () => {
    ui().callbacks.startSolo('zero');
    // The loading screen is up first; asking again meanwhile does nothing.
    expect([snap().state, snap().screen]).toEqual(['loading', 'loading']);
    ui().callbacks.startSolo('build');
    loaded();
    expect([snap().state, snap().screen, snap().ruleset]).toEqual(['playing', 'hud', 'zero']);
    const sim: Sim = inner.mode.sim;
    inner.mode.commands = () => {}; // idle bots: only the clock, the storm and the player matter here
    const me = sim.actor(0);
    frames(60);
    tap('Space'); // off the drop ship
    expect(me.move).toBe('freefall');
    // Play into the second warning, keeping everyone alive on the way.
    for (let i = 0; i < 4000 && !(sim.storm!.state.stage === 'warn' && sim.storm!.state.cycle === 2); i++) {
      for (const a of sim.actors) a.health = HEALTH.max;
      frame(1000 / 12);
    }
    expect(sim.storm!.state).toMatchObject({ stage: 'warn', cycle: 2 });

    // Stand on dry ground outside the circle, away from the others, with a part-empty carbine.
    const { center, radius } = sim.storm!.state;
    const spots = Array.from({ length: 72 }, (_, i) => (i / 72) * Math.PI * 2)
      .map((t) => ({ x: center.x + Math.cos(t) * (radius + 15), z: center.z + Math.sin(t) * (radius + 15) }))
      .filter((p) => isDryGround(sim, p.x, p.z));
    const clearance = (p: { x: number; z: number }) => Math.min(...sim.actors.slice(1).map((a) => Math.hypot(a.pos.x - p.x, a.pos.z - p.z)));
    const spot = spots.sort((p, q) => clearance(q) - clearance(p))[0]!;
    sim.placeActor(me, v3(spot.x, sim.world.terrain.heightAt(spot.x, spot.z), spot.z), 0);
    me.inventory.slots = [weaponStack('carbine', 0, 10), null, null, null, null];
    me.inventory.ammo.light = 60;
    me.inventory.active = 0;
    frames(40);
    key('keydown', 'KeyR');
    frame();
    key('keyup', 'KeyR');
    expect(me.weapon.reloading).toBe(true);
    key('keydown', 'KeyW'); // held from here on
    frames(30);
    expect(Math.hypot(me.vel.x, me.vel.z)).toBeGreaterThan(1);

    tap('Escape');
    expect([snap().state, snap().screen, ui().prompts.at(-1)]).toEqual(['paused', 'pause', 'Paused.']);
    const freeze = () =>
      structuredClone({
        tick: sim.tick,
        time: sim.match.time,
        storm: sim.storm!.state,
        me: [me.health, me.armor, me.overshield, me.pos, me.vel, me.weapon.reloadTimer, me.inventory.slots, me.inventory.ammo],
        others: sim.actors.map((a) => [a.pos, a.health, a.alive]),
      });
    const before = freeze();
    // A minute of wall time passes with keys and mouse going down behind the menu.
    frames(20, 500);
    key('keydown', 'KeyD');
    win.dispatch('mousedown', { button: 0 });
    frames(100, 500);
    expect(freeze()).toEqual(before);
    expect(snap().state).toBe('paused');

    ui().callbacks.resume();
    expect([snap().state, snap().screen, inner.input.hasPointerLock()]).toEqual(['playing', 'hud', true]);
    frame();
    expect(sim.tick).toBe(before.tick + 1); // the paused minute is never simulated
    frames(59);
    expect(sim.tick).toBe(before.tick + 60);
    expect(sim.match.time).toBeCloseTo(before.time + 1, 6);
    expect(sim.storm!.state.timeLeft).toBeCloseTo(before.storm.timeLeft - 1, 6);
    // Storm damage (which passes the overshield) resumes at its own rate.
    expect(before.me[0] as number - me.health).toBeCloseTo(before.storm.dps, 6);
    expect(me.overshield).toBe(before.me[2]);
    // The reload carries on; W, D and the mouse button are ignored until pressed again.
    expect(me.weapon.reloadTimer).toBeCloseTo((before.me[5] as number) - 1, 6);
    expect(Math.hypot(me.pos.x - (before.me[3] as Vec3).x, me.pos.z - (before.me[3] as Vec3).z)).toBeLessThan(0.4);
    expect(Math.hypot(me.vel.x, me.vel.z)).toBeLessThan(0.01);
    frames(60);
    expect(me.weapon.reloading).toBe(false);
    expect((me.inventory.slots[0] as WeaponStack).mag).toBe(30);
    key('keyup', 'KeyW');
    key('keydown', 'KeyW');
    frames(20);
    expect(Math.hypot(me.vel.x, me.vel.z)).toBeGreaterThan(1);
    key('keyup', 'KeyW');

    // Escape on the pause screen also resumes.
    tap('Escape');
    expect(snap().state).toBe('paused');
    frames(30);
    tap('Escape');
    expect(snap().state).toBe('playing');
  }, 120_000);

  it('also pauses on a hidden tab, a blurred window, a lost pointer lock and an unplugged controller', () => {
    ui().callbacks.startSolo('zero');
    loaded();
    const sim: Sim = inner.mode.sim;
    const check = (cause: () => void) => {
      frames(10);
      expect(snap().state).toBe('playing');
      cause();
      frame();
      expect(snap().state).toBe('paused');
      const at = sim.tick;
      frames(30, 200);
      expect(sim.tick).toBe(at);
      ui().callbacks.resume();
      frame();
      expect(sim.tick).toBe(at + 1);
    };
    check(() => {
      doc.hidden = true;
      doc.visibilityState = 'hidden';
      doc.dispatch('visibilitychange');
      doc.hidden = false;
      doc.visibilityState = 'visible';
    });
    check(() => win.dispatch('blur'));
    check(() => {
      doc.pointerLockElement = null;
      doc.dispatch('pointerlockchange');
    });
    clock += 1000;
    check(() => {
      const pad = makePad();
      pads = [pad];
      pad.buttons[BTN.cross] = { pressed: true, value: 1 };
      frame();
      pad.buttons[BTN.cross] = { pressed: false, value: 0 };
      frame();
      pads = [null];
    });
    expect(ui().prompts.at(-1)).toMatch(/Controller disconnected/);
    ui().callbacks.quitToHome();
  }, 60_000);

  it('starts a match paused when focus is lost while it is still loading', () => {
    // Leave the UI holding a different match's labels.
    ui().callbacks.startPractice('build');
    loaded();
    frame();
    ui().callbacks.quitToHome();
    ui().callbacks.startSolo('zero');
    win.dispatch('blur');
    loaded();
    const sim: Sim = inner.mode.sim;
    expect([snap().state, snap().screen]).toEqual(['paused', 'pause']);
    expect(ui().pausedOn.at(-1)).toBe('solo zero');
    frames(30);
    expect(sim.tick).toBe(0);
    ui().callbacks.resume();
    frame();
    expect([snap().state, sim.tick]).toEqual(['playing', 1]);
    // The next match owes nothing to the last one.
    ui().callbacks.quitToHome();
    ui().callbacks.startSolo('zero');
    loaded();
    expect(snap().state).toBe('playing');
    ui().callbacks.quitToHome();
  }, 60_000);

  /** A new match with everyone stood on open ground and the bots' brains switched off. */
  function arena(): Sim {
    ui().callbacks.startSolo('zero');
    loaded();
    const sim: Sim = inner.mode.sim;
    inner.mode.commands = () => {};
    frame();
    sim.actors.forEach((a, i) => {
      const x = -60 + (i % 4) * 25;
      const z = 20 + Math.floor(i / 4) * 25;
      sim.placeActor(a, v3(x, sim.world.groundAt(x, z, 200, 0.4).y, z), 0);
    });
    frames(5);
    return sim;
  }
  const kill = (sim: Sim, target: number, source: number | null) => {
    const t = sim.actor(target);
    sim.queueDamage({ target, amount: 1000, source, cause: 'weapon', weapon: 'carbine', headshot: false, pos: t.pos, sourcePos: t.pos });
  };

  /** The real results screen for `report`, wired to the app, and a way to press its buttons. */
  function resultsScreen(report: ResultsReport) {
    vi.stubGlobal('document', { createElement: () => new El(), createElementNS: () => new El() });
    const screen = new ResultsScreen({ input: quietInput(), nav: new FocusNav(), callbacks: ui().callbacks } as unknown as UiEnv);
    screen.render(report, null);
    vi.stubGlobal('document', doc);
    const all = (el: El): El[] => [el, ...el.children.flatMap(all)];
    const buttons = all(screen.el as unknown as El).filter((el) => el.dataset.key);
    return {
      tiles: findAll(screen.el as unknown as El, 'sb-stat').map((t) => t.children.map((c) => c.textContent).filter(Boolean).join(' ')),
      keys: buttons.map((b) => b.dataset.key),
      press: (key: string) => buttons.find((b) => b.dataset.key === key)!.click(),
    };
  }

  it('shows the finish figures, spectates survivors, and restarts, rematches and leaves cleanly', () => {
    const sim = arena();
    ui().results.length = 0;
    kill(sim, 1, 0);
    frames(60);
    kill(sim, 0, 2);
    frames(2);
    expect(snap().state).toBe('results');
    const report = ui().results[0]!;
    expect(report).toMatchObject({
      victory: false, draw: false, placement: 15, total: 16, eliminations: 1, damage: 150,
      eliminatedBy: sim.actor(2).name, winnerName: null, canSpectate: true, mode: 'solo',
    });
    expect(report.survival).toBeCloseTo(sim.actor(0).stats.survivalTime, 6);
    expect(report.survival).toBeGreaterThan(1);

    const died = resultsScreen(report);
    expect(died.tiles).toEqual(['#15 Placement of 16', '1 Eliminations', '150 Damage', `${formatTime(report.survival)} Survived`]);
    expect(died.keys).toEqual(['restart', 'rematch', 'spectate', 'menu']);
    expect(resultsHeadline(report).title).toBe('Placed 15th of 16');

    // The fight goes on behind the results until focus is lost.
    let at = sim.tick;
    frames(10);
    expect(sim.tick).toBe(at + 10);
    win.dispatch('blur');
    at = sim.tick;
    frames(10);
    expect(sim.tick).toBe(at);

    died.press('spectate');
    expect([snap().state, snap().screen]).toEqual(['spectating', 'hud']);
    const watched = snap().viewedId;
    expect(watched).not.toBe(0);
    expect(sim.actor(watched).alive).toBe(true);
    frames(10);
    expect(sim.tick).toBe(at + 10);
    tap('KeyD');
    expect(snap().viewedId).not.toBe(watched);
    const next = snap().viewedId;
    kill(sim, next, null);
    frames(60);
    expect(snap().viewedId).toBe(next);
    frames(90);
    expect(snap().viewedId).not.toBe(next);
    expect(sim.actor(snap().viewedId).alive).toBe(true);

    // Last bot standing ends it; the results come back and nothing moves on.
    const winner = sim.alive()[0]!;
    for (const a of sim.alive()) if (a !== winner) kill(sim, a.id, null);
    frames(2);
    // The loser's own figures are those of the moment they fell.
    expect(ui().results.at(-1)).toMatchObject({
      draw: false, victory: false, winnerName: winner.name, canSpectate: false,
      placement: 15, eliminations: 1, damage: 150, survival: report.survival,
    });
    const frozen = structuredClone([sim.tick, sim.match, sim.actors.map((a) => [a.health, a.pos])]);
    frames(30, 200);
    expect([sim.tick, sim.match, sim.actors.map((a) => [a.health, a.pos])]).toEqual(frozen);

    const over = resultsScreen(ui().results.at(-1)!);
    expect(over.keys).toEqual(['restart', 'rematch', 'menu']); // nobody left to watch
    const seed = snap().seed;
    over.press('restart');
    loaded();
    expect([snap().state, snap().screen, snap().tick, snap().alive, snap().me.health]).toEqual(['playing', 'hud', 0, 16, 100]);
    expect(snap().seed).not.toBe(seed);
    frame();
    expect([snap().tick, snap().alive, snap().viewedId]).toEqual([1, 16, 0]);
    const restarted = snap().seed;
    const stops = shell.stopped;
    over.press('rematch');
    loaded();
    expect([snap().seed, snap().tick, snap().state]).toEqual([restarted, 0, 'playing']);
    // The rematch itself silences the last match, so no sound carries over or doubles.
    expect(shell.stopped).toBeGreaterThan(stops);
    over.press('menu');
    expect([snap().state, snap().screen, snap().mode, snap().tick]).toEqual(['menu', 'home', null, 0]);
    expect(shell.stopped).toBeGreaterThan(stops);
    frames(10);
    expect(snap().state).toBe('menu');

    // The restart key works straight from spectating.
    const again = arena();
    kill(again, 0, 1);
    frames(2);
    ui().callbacks.spectate(1);
    frames(60); // past the guard against a reload press meant for the fight
    const old = snap().seed;
    tap('KeyR');
    loaded();
    expect([snap().state, snap().me.alive]).toEqual(['playing', true]);
    expect(snap().seed).not.toBe(old);
    ui().callbacks.quitToHome();
  }, 60_000);

  it('reports victory to the last one standing and a draw when the final two fall together', () => {
    let sim = arena();
    ui().results.length = 0;
    for (let id = 1; id < 16; id++) kill(sim, id, 0);
    frames(2);
    expect(ui().results).toHaveLength(1);
    expect(ui().results[0]).toMatchObject({ victory: true, draw: false, placement: 1, eliminations: 15, canSpectate: false });
    expect(resultsHeadline(ui().results[0]!).title).toBe('Victory');

    sim = arena();
    ui().results.length = 0;
    for (let id = 2; id < 16; id++) kill(sim, id, null);
    frames(30);
    kill(sim, 0, 1);
    kill(sim, 1, 0);
    frames(5);
    expect(ui().results).toHaveLength(1);
    expect(ui().results[0]).toMatchObject({ victory: false, draw: true, placement: 1, canSpectate: false });
    expect(resultsHeadline(ui().results[0]!).title).toBe('Draw');
    ui().callbacks.quitToHome();
  }, 60_000);
});

describe('forced exit at the end of the flight', () => {
  it('keeps riders put off at the very end of the line on the map', () => {
    const map = buildIsland();
    const players = Array.from({ length: 16 }, (_, i) => ({ name: `P${i}`, isBot: i > 0, variant: i }));
    // These flight lines end a few metres past the edge.
    for (const seed of [3, 19, 24, 27]) {
      const sim = new Sim({ map, ruleset: 'zero', seed, mode: 'solo', players, storm: true, drop: true, loot: false });
      sim.flight!.t = sim.flight!.duration;
      for (const a of sim.actors) exitFlight(sim, a);
      const limit = sim.world.terrain.half - MAP_MARGIN;
      for (const a of sim.actors) expect(Math.max(Math.abs(a.pos.x), Math.abs(a.pos.z))).toBeLessThanOrEqual(limit);
    }
  });

  it('sets an idle rider down within a short swim (20 m) of dry land', () => {
    const map = buildIsland();
    const players = Array.from({ length: 16 }, (_, i) => ({ name: `P${i}`, isBot: i > 0, variant: i }));
    let beyond = 0;
    const toLand: number[] = [];
    // 64, 175 and 648 fly along water, with no wholly dry place to put anyone off.
    for (const seed of [...Array.from({ length: 32 }, (_, i) => i + 1), 64, 175, 648]) {
      const sim = new Sim({ map, ruleset: 'zero', seed, mode: 'solo', players, storm: true, drop: true, loot: false });
      for (let t = 0; t < Math.round(90 / SIM_DT) && sim.actors.some((a) => a.move !== 'ground' && a.move !== 'swim'); t++) {
        sim.step([]);
        sim.takeEvents();
      }
      for (const a of sim.actors) {
        if (Math.abs(a.pos.x) > sim.world.terrain.half || Math.abs(a.pos.z) > sim.world.terrain.half) beyond++;
        if (a.move !== 'swim') continue;
        let best = Infinity;
        for (let r = 2; r <= 300 && best === Infinity; r += 2) {
          for (let k = 0; k < 120; k++) {
            const x = a.pos.x + Math.cos((k / 120) * Math.PI * 2) * r;
            const z = a.pos.z + Math.sin((k / 120) * Math.PI * 2) * r;
            if (Math.abs(x) <= 320 && Math.abs(z) <= 320 && isDryGround(sim, x, z)) {
              best = r;
              break;
            }
          }
        }
        toLand.push(best);
      }
    }
    toLand.sort((a, b) => a - b);
    expect(beyond).toBe(0);
    expect(toLand.at(-1) ?? 0).toBeLessThanOrEqual(20);
  }, 400_000);
});
