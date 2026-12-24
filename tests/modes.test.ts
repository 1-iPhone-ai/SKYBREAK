/**
 * The three game modes on the real island. The practice sequences are driven by
 * ordinary commands, the way a player would play them.
 */
import { describe, expect, it, vi } from 'vitest';
import { CONSTRUCTION_ACTIONS } from '../src/input/bindings';
import { buildIsland } from '../src/map/island';
import { createDrill, createPractice, createSolo } from '../src/modes';
import { CALLSIGNS } from '../src/modes/names';
import type { ModeController, ModeOptions } from '../src/modes/types';
import { dist, sub, v3, yawFromDir, type Vec3 } from '../src/shared/math';
import { wallPoint } from '../src/sim/build/geometry';
import { cameraPose } from '../src/sim/combat/aim';
import { chestPoint } from '../src/sim/combat/hitbox';
import type { GameEvent } from '../src/sim/events';
import type { Sim } from '../src/sim/sim';
import { BUILD, DRILL, PRACTICE, SALVAGE, SIM_DT } from '../src/sim/tuning';
import { idleCommand, type Actor, type ActorCommand, type Piece, type Ruleset } from '../src/sim/types';

// A stand-in for the bot controller: it does nothing unless a test asks it to fire.
const bots = vi.hoisted(() => ({ fire: false, created: [] as { botIds: number[]; style?: string; arena?: unknown; seed: number }[] }));
vi.mock('../src/bots', () => ({
  createBots: (sim: Sim, options: { botIds: number[]; seed: number }) => {
    bots.created.push(options);
    let tick = 0;
    return {
      commands(out: (ActorCommand | null)[]) {
        tick++;
        const target = sim.actor(0);
        for (const id of options.botIds) {
          const a = sim.actor(id);
          const dx = target.pos.x - a.pos.x;
          const dz = target.pos.z - a.pos.z;
          const cmd = idleCommand(a.yaw, a.pitch);
          if (bots.fire) {
            cmd.yaw = yawFromDir(dx, dz);
            cmd.pitch = Math.atan2(target.pos.y - a.pos.y - 0.4, Math.hypot(dx, dz));
            cmd.fire = tick % 30 < 25;
          }
          out[id] = cmd;
        }
      },
      observe() {},
      debug: () => null,
      stats: () => ({ thinkMs: 0, pathQueries: 0, pathMs: 0 }),
    };
  },
}));

const map = buildIsland();
const RULESETS: Ruleset[] = ['build', 'zero'];
const EAST = yawFromDir(1, 0);
const SOUTH = yawFromDir(0, 1);
const NORTH = yawFromDir(0, -1);

const options = (ruleset: Ruleset, extra: Partial<ModeOptions> = {}): ModeOptions => ({ ruleset, seed: 7, difficulty: 'normal', ...extra });

/** Drives the local player through a mode exactly as the app's loop does. */
class Player {
  constructor(readonly mode: ModeController) {}

  get sim(): Sim {
    return this.mode.sim;
  }

  get me(): Actor {
    return this.sim.actor(this.mode.localId);
  }

  tick(part: Partial<ActorCommand> = {}): GameEvent[] {
    const commands = new Array<ActorCommand | null>(this.sim.actors.length).fill(null);
    this.mode.commands(commands);
    commands[this.mode.localId] = { ...idleCommand(this.me.yaw, this.me.pitch), ...part };
    this.sim.step(commands);
    const events = this.sim.takeEvents();
    this.mode.afterStep(events);
    return events;
  }

  wait(seconds: number, part: Partial<ActorCommand> = {}): GameEvent[] {
    const events: GameEvent[] = [];
    for (let i = 0; i < Math.round(seconds / SIM_DT); i++) events.push(...this.tick(part));
    return events;
  }

  walkTo(x: number, z: number, { sprint = false, within = 0.3, seconds = 20 } = {}): void {
    for (let i = 0; i < seconds / SIM_DT; i++) {
      const dx = x - this.me.pos.x;
      const dz = z - this.me.pos.z;
      if (Math.hypot(dx, dz) < within) return;
      this.tick({ yaw: yawFromDir(dx, dz), moveY: 1, sprintHeld: sprint, sprintPressed: sprint && i === 0 });
    }
    throw new Error(`never reached ${x}, ${z}: stuck at ${this.me.pos.x.toFixed(2)}, ${this.me.pos.z.toFixed(2)}`);
  }

  /** Puts the crosshair on a world point (the camera sits over the shoulder). */
  aim(point: Vec3): void {
    for (let i = 0; i < 24; i++) {
      const d = sub(point, cameraPose(this.sim.world, this.me).origin);
      this.me.yaw = yawFromDir(d.x, d.z);
      this.me.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
    }
  }

  /** Holds the sights on a point long enough to settle, then fires once. */
  shoot(point: Vec3): GameEvent[] {
    for (let i = 0; i < 40; i++) {
      this.aim(point);
      this.tick({ aim: true });
    }
    this.aim(point);
    return this.tick({ aim: true, fire: true, firePressed: true });
  }

  done(): string[] {
    return this.mode
      .hud()
      .objectives.filter((o) => o.done)
      .map((o) => o.id);
  }
}

const practice = (ruleset: Ruleset) => new Player(createPractice(map, options(ruleset)));
const magazine = (a: Actor, slot: number) => (a.inventory.slots[slot] as { mag: number }).mag;

/** The part of the course both rulesets share: slide, beam, stand, mantle. */
function runToDeck(p: Player): void {
  p.walkTo(-60, -10, { sprint: true, within: 0.6 });
  p.tick({ yaw: EAST, moveY: 1, sprintHeld: true, crouchPressed: true, crouchHeld: true });
  expect(p.me.move).toBe('slide');
  while (p.me.move === 'slide') p.tick({ yaw: EAST, moveY: 1, crouchHeld: true });
  expect(p.done()).toEqual(['slide', 'beam']);
  p.wait(0.3);
  expect(p.done()).toContain('stand');

  p.walkTo(-48.6, -10, { within: 0.15 });
  p.tick({ yaw: EAST, moveY: 1, jumpPressed: true, jumpHeld: true });
  p.wait(1.5);
  expect(p.me.pos.y).toBeCloseTo(13.5, 2);
  expect(p.done()).toContain('mantle');
}

/** Stands where the over-the-shoulder camera sees `target` through the middle tile of `wall`. */
function lineUp(p: Player, wall: Piece, target: Vec3): void {
  const centre = wallPoint(wall, BUILD.cell / 2, wall.y + BUILD.level / 2);
  const length = Math.hypot(centre.x - target.x, centre.z - target.z);
  p.walkTo(centre.x + ((centre.x - target.x) / length) * 2.5, centre.z + ((centre.z - target.z) / length) * 2.5, { within: 0.1 });
  for (let pass = 0; pass < 3; pass++) {
    for (let i = 0; i < 40; i++) {
      p.aim(target);
      p.tick({ aim: true });
    }
    const ray = cameraPose(p.sim.world, p.me);
    const crossing = ray.origin.z + (ray.dir.z * (centre.x - ray.origin.x)) / ray.dir.x;
    if (Math.abs(crossing - centre.z) < 0.15) return;
    p.walkTo(p.me.pos.x, p.me.pos.z + centre.z - crossing, { within: 0.05 });
  }
}

describe('practice: set-up', () => {
  it.each(RULESETS)('is a quiet course with rack, targets and rival (%s)', (ruleset) => {
    const { sim, mode } = practice(ruleset);
    expect(mode.kind).toBe('practice');
    expect(sim.options).toMatchObject({ mode: 'practice', storm: false, drop: false, loot: false });
    expect(sim.storm).toBeNull();
    expect(sim.actors.map((a) => a.name)).toEqual(['You', 'Target 1', 'Target 2', 'Target 3', 'Rival']);
    expect(dist(sim.actor(0).pos, map.practice.spawn)).toBeLessThan(0.01);
    const loot = [...sim.loot.items.values()];
    expect(loot).toHaveLength(map.practice.rack.length);
    expect(loot.every((i) => i.source === 'practice' && i.content.kind !== 'salvage')).toBe(true);
    expect(sim.actor(0).inventory.slots.map((s) => (s?.kind === 'weapon' ? s.id : null)).slice(0, 2)).toEqual(['carbine', 'scattergun']);
    expect(mode.botDebug(1)).toBeNull();
    expect(mode.takeRequest()).toBeNull();
  });

  it('lists the objectives of each sequence, with no construction in Zero Build', () => {
    const ids = (r: Ruleset) => practice(r).mode.hud().objectives.map((o) => o.id);
    expect(ids('build')).toEqual(['slide', 'beam', 'stand', 'mantle', 'harvest', 'wall', 'ramp', 'window', 'scattergun', 'fire', 'reset', 'cover']);
    expect(ids('zero')).toEqual(['slide', 'beam', 'stand', 'mantle', 'vault', 'shoulder', 'brace', 'lift', 'glide', 'fight']);
    for (const o of practice('zero').mode.hud().objectives) {
      expect(o.actions.length).toBeGreaterThan(0);
      expect(o.actions.filter((a) => CONSTRUCTION_ACTIONS.has(a))).toEqual([]);
      expect(o.text).not.toMatch(/salvage|wall|ramp|build/i);
    }
  });

  it('has no construction inputs or salvage in Zero Build', () => {
    const p = practice('zero');
    p.tick({ buildTogglePressed: true });
    p.tick({ buildHold: 'wall', quickBuild: true });
    expect(p.me.mode).toBe('combat');
    expect(p.sim.build.pieces.size).toBe(0);
    expect(p.sim.env.nodes.size).toBe(0);
    expect(p.me.inventory.salvage).toBe(0);
  });
});

describe('practice: Build sequence', () => {
  it('can be played from the start pad to cover', () => {
    const p = practice('build');
    runToDeck(p);

    p.walkTo(-46.5, -7.3, { within: 0.25 });
    for (let i = 0; i < 6; i++) {
      p.tick({ yaw: SOUTH, meleePressed: true });
      p.wait(0.6);
    }
    expect(p.me.inventory.salvage).toBe(90);
    expect(p.done()).toContain('harvest');

    p.walkTo(-42, -10, { within: 0.2 });
    p.wait(0.2, { yaw: EAST });
    p.tick({ yaw: EAST, pitch: 0, buildTogglePressed: true });
    p.tick();
    p.tick({ buildHold: 'wall' });
    p.tick();
    p.tick({ yaw: NORTH });
    p.tick({ buildHold: 'ramp' });
    p.tick();
    const [wall, ramp] = [...p.sim.build.pieces.values()];
    expect([wall?.type, ramp?.type]).toEqual(['wall', 'ramp']);
    expect(p.me.inventory.salvage).toBe(30);
    expect(p.done()).toEqual(expect.arrayContaining(['wall', 'ramp']));

    // Closed wall first: the shot goes into the wall and the target is untouched.
    const target = p.sim.actor(3);
    p.tick({ selectSlot: 1 });
    p.wait(0.6);
    lineUp(p, wall!, chestPoint(target));
    let shells = magazine(p.me, 1);
    p.shoot(chestPoint(target));
    expect(magazine(p.me, 1)).toBe(shells - 1);
    expect(target.health).toBe(100);
    expect(wall!.hp).toBeLessThan(wall!.maxHp);
    expect(p.done()).not.toContain('fire');

    p.walkTo(-42, -10, { within: 0.2 });
    p.tick({ selectSlot: 0 });
    const middle = wallPoint(wall!, BUILD.cell / 2, wall!.y + BUILD.level / 2);
    p.aim(middle);
    p.tick({ editPressed: true });
    expect(p.me.edit?.pieceId).toBe(wall!.id);
    p.aim(middle);
    p.tick({ editSelectPressed: true, editSelectHeld: true });
    p.tick();
    p.tick({ editConfirmPressed: true });
    expect(wall!.removed).toBe(1 << 4);
    expect(p.done()).toContain('window');

    p.tick({ selectSlot: 1 });
    p.wait(0.6);
    expect(p.me.mode).toBe('combat');
    expect(p.done()).toContain('scattergun');

    lineUp(p, wall!, chestPoint(target));
    shells = magazine(p.me, 1);
    p.shoot(chestPoint(target));
    expect(magazine(p.me, 1)).toBe(shells - 1);
    expect(target.health).toBeLessThan(100);
    expect(p.done()).toContain('fire');

    p.wait(0.8);
    p.walkTo(-42, -10, { within: 0.15 });
    p.aim(middle);
    p.tick({ editPressed: true });
    p.tick({ editResetPressed: true });
    expect(wall!.removed).toBe(0);
    expect(p.done()).toContain('reset');
    expect(p.done()).not.toContain('cover');

    p.wait(0.3);
    p.wait(0.5, { yaw: EAST, crouchHeld: true });
    expect(p.done()).toContain('cover');
    expect(p.mode.hud().current).toBe(-1);
    expect(p.mode.hud().banner).toMatch(/complete/i);
  });

  it('offers free materials in Build practice only', () => {
    const p = practice('build');
    expect(p.mode.unlimited).toBe(false);
    p.sim.placeActor(p.me, v3(-42, 13.5, -10), EAST);
    const place = () => {
      p.tick({ buildHold: 'wall', quickBuild: true });
      return p.tick().concat(p.wait(0.2));
    };
    p.tick({ buildTogglePressed: true });
    place();
    expect(p.sim.build.pieces.size).toBe(0);

    p.mode.setUnlimited!(true);
    expect(p.mode.unlimited).toBe(true);
    place();
    expect(p.sim.build.pieces.size).toBe(1);
    expect(p.me.inventory.salvage).toBe(0);

    // Turned off again, the next piece is refused until it is free once more.
    p.mode.setUnlimited!(false);
    p.tick({ yaw: NORTH });
    place();
    expect(p.sim.build.pieces.size).toBe(1);
    p.mode.setUnlimited!(true);
    place();
    expect(p.sim.build.pieces.size).toBe(2);
    expect(p.me.inventory.salvage).toBe(0);

    expect(practice('zero').mode.setUnlimited).toBeUndefined();
    expect(practice('zero').mode.unlimited).toBeUndefined();
  });
});

describe('practice: Zero Build sequence', () => {
  it.each([0, 1] as const)('can be played to the far bank, breaking brace %i', (brace) => {
    const p = practice('zero');
    const rival = p.sim.actor(4);
    runToDeck(p);

    p.walkTo(-37.9, -10, { within: 0.15 });
    p.tick({ yaw: EAST, moveY: 1, jumpPressed: true, jumpHeld: true });
    p.wait(1, { yaw: EAST });
    expect(p.me.pos.x).toBeGreaterThan(-37.2);
    expect(p.done()).toContain('vault');

    p.walkTo(-34, -10);
    p.walkTo(-32.2, -9.3, { within: 0.2 });
    p.tick({ shoulderPressed: true });
    expect(p.me.shoulder).toBe(-1);
    expect(p.done()).toContain('shoulder');

    // The north brace shows past one side of the turbine, the south brace past the other.
    if (brace === 1) p.walkTo(-32.4, -3.4, { within: 0.2 });
    const post = p.sim.env.braceInfo(map.practice.breakTower, brace)!.pos;
    const tower = p.sim.env.towers[map.practice.breakTower]!;
    p.wait(0.3);
    for (let i = 0; i < 600 && tower.phase === 'standing'; i++) {
      p.aim(post);
      p.tick({ aim: true, fire: i % 20 < 14, firePressed: i % 20 === 0 });
    }
    expect(tower).toMatchObject({ phase: 'falling', direction: brace });
    expect(p.done()).toContain('brace');
    p.wait(5);
    expect(tower.phase).toBe('fallen');

    // Over the fallen span on foot and up the second mast's wind.
    const lift = map.towers[map.practice.liftTower]!.updraft;
    for (const step of p.sim.nav.findPath(p.me.pos, v3(lift.x, 12, lift.z))!) {
      if (p.me.inUpdraft) break;
      p.walkTo(step.x, step.z, { sprint: true, within: 0.6 });
    }
    for (let i = 0; i < 600 && p.me.pos.y < 46; i++) {
      const dx = lift.x - p.me.pos.x;
      const dz = lift.z - p.me.pos.z;
      p.tick(Math.hypot(dx, dz) > 0.5 ? { yaw: yawFromDir(dx, dz), moveY: 0.5 } : {});
    }
    expect(p.done()).toContain('lift');

    const path = p.sim.env.fallenPaths()[0]!.path;
    const middle = path[Math.floor(path.length / 2)]!;
    p.tick({ jumpPressed: true, jumpHeld: true });
    expect(p.me.move).toBe('glide');
    for (let i = 0; i < 900 && (p.me.move === 'glide' || p.me.move === 'air'); i++) {
      const dx = middle.x - p.me.pos.x;
      const dz = middle.z - p.me.pos.z;
      const d = Math.hypot(dx, dz);
      p.tick({ yaw: d > 1 ? yawFromDir(dx, dz) : p.me.yaw, moveY: d < 25 ? -1 : 0 });
    }
    expect(p.me.pos.y).toBeCloseTo(middle.y, 1);
    expect(p.done()).toContain('glide');

    // The rival has taken to the rocks on this bank.
    p.walkTo(18, middle.z, { within: 0.4 });
    expect(rival.alive).toBe(true);
    expect(rival.pos.x).toBeGreaterThan(map.practice.zones.cover.minX);
    for (let i = 0; i < 600 && !p.done().includes('fight'); i++) {
      p.aim(chestPoint(rival));
      p.tick({ aim: true, fire: i % 20 < 14, firePressed: i % 20 === 0 });
    }
    expect(p.done()).toHaveLength(10);
    expect(p.mode.hud().current).toBe(-1);
    expect(p.sim.build.pieces.size).toBe(0);
    expect([...p.sim.loot.items.values()].filter((i) => i.content.kind === 'salvage')).toEqual([]);
  });
});

describe('practice: around the course', () => {
  it('ticks an objective practised on its own', () => {
    const p = practice('zero');
    p.sim.placeActor(p.me, v3(-32.5, 12, -9), EAST);
    p.tick();
    p.tick({ shoulderPressed: true });
    expect(p.done()).toEqual(['shoulder']);
    expect(p.mode.hud().current).toBe(0);
  });

  it.each(map.practice.switches)('asks for the $ruleset rules from that switch, once', (sw) => {
    const p = practice(sw.ruleset === 'build' ? 'zero' : 'build');
    p.walkTo(sw.pos.x, sw.pos.z + 1.6);
    p.wait(0.3, { yaw: NORTH });
    p.tick({ yaw: NORTH, interactPressed: true });
    expect(p.mode.takeRequest()).toEqual({ type: 'switchRuleset', ruleset: sw.ruleset });
    expect(p.mode.takeRequest()).toBeNull();
  });

  it('walks the targets along their lanes', () => {
    const p = practice('zero');
    const [first, second] = map.practice.targets;
    const near = [new Set<string>(), new Set<string>()];
    for (let i = 0; i < 15 / SIM_DT; i++) {
      p.tick();
      for (const [n, lane] of [first!, second!].entries()) {
        const pos = p.sim.actor(1 + n).pos;
        if (dist(pos, lane.a) < 0.5) near[n]!.add('a');
        if (dist(pos, lane.b) < 0.5) near[n]!.add('b');
      }
    }
    expect(near.map((s) => s.size)).toEqual([2, 2]);
    expect(dist(p.sim.actor(3).pos, map.practice.targets[2]!.a)).toBeLessThan(0.1);
  });

  it.each(RULESETS)('stands a downed target back up and sweeps what it dropped (%s)', (ruleset) => {
    const p = practice(ruleset);
    const target = p.sim.actor(3);
    const stand = map.practice.targets[2]!.a;
    p.sim.placeActor(p.me, v3(stand.x, 12, stand.z + 6), NORTH);
    for (let i = 0; i < 600 && target.alive; i++) {
      p.aim(chestPoint(target));
      p.tick({ aim: true, fire: i % 20 < 14, firePressed: i % 20 === 0 });
    }
    expect(target.alive).toBe(false);
    expect([...p.sim.loot.items.values()].filter((i) => i.source === 'elimination')).toEqual([]);
    p.wait(PRACTICE.respawnDelay + 0.1);
    expect(target).toMatchObject({ alive: true, health: 100 });
    expect(dist(target.pos, map.practice.targets[2]!.a)).toBeLessThan(0.1);
    expect(p.sim.match.phase).toBe('active');
  });

  it.each(RULESETS)('jumps to any section of the course on dry, open ground (%s)', (ruleset) => {
    const p = practice(ruleset);
    const sections = p.mode.sections!;
    expect(sections.length).toBeGreaterThanOrEqual(3);
    for (const section of sections) {
      p.mode.startSection!(section.id);
      p.wait(0.5);
      expect(p.me.alive).toBe(true);
      expect(p.me.move).toBe('ground');
      expect(p.me.pos.y).toBeGreaterThan(p.sim.world.waterLevel + 1);
      expect(p.me.inventory.slots.filter((s) => s?.kind === 'weapon')).toHaveLength(2);
    }
  });

  it('reopens a section and guides from it, clearing the walls built there', () => {
    const p = practice('build');
    p.mode.startSection!('deck');
    expect(p.mode.hud().objectives[p.mode.hud().current]!.id).toBe('harvest');
    p.sim.build.place(p.me, 'wall');
    p.wait(0.5);
    expect(p.sim.build.pieces.size).toBe(1);
    p.mode.startSection!('deck');
    p.wait(0.1);
    expect(p.sim.build.pieces.size).toBe(0);
    expect(p.me.inventory.salvage).toBe(100);
  });

  it('stacks the scrap pile again when the deck drill is repeated', () => {
    const p = practice('build');
    const node = p.sim.map.salvageNodes.find((n) => p.sim.env.nodes.has(n.id))!;
    const collider = () => [...p.sim.world.all()].filter((c) => c.owner.kind === 'node' && c.owner.id === node.id).length;
    for (let i = 0; i < SALVAGE.nodeHits; i++) {
      const c = [...p.sim.world.all()].find((c) => c.owner.kind === 'node' && c.owner.id === node.id)!;
      p.sim.env.meleeHit(c, p.me);
    }
    expect(p.sim.env.nodes.get(node.id)!.destroyed).toBe(true);
    expect(collider()).toBe(0);
    p.mode.startSection!('deck');
    expect(p.sim.env.nodes.get(node.id)).toMatchObject({ destroyed: false, hits: 0 });
    expect(collider()).toBe(1);
  });

  it('restarts the course for a brace drill once the mast is down', () => {
    const p = practice('zero');
    const tower = p.sim.env.towers.find((t) => t.id === p.sim.map.towers[p.sim.map.practice.breakTower]!.id)!;
    p.mode.startSection!('turbine');
    expect(p.mode.takeRequest()).toBeNull();
    tower.phase = 'fallen';
    p.mode.startSection!('turbine');
    expect(p.mode.takeRequest()).toEqual({ type: 'restart', newSeed: false, section: 'turbine' });
  });

  it('puts a downed player back on the start pad, armed again', () => {
    const p = practice('build');
    p.walkTo(-70, -10);
    p.sim.queueDamage({ target: 0, amount: 500, source: null, cause: 'fall', weapon: null, headshot: false, pos: v3(), sourcePos: v3() });
    p.tick();
    expect(p.me.alive).toBe(false);
    expect(p.mode.hud().banner).toMatch(/start/i);
    p.wait(PRACTICE.respawnDelay + 0.1);
    expect(p.me).toMatchObject({ alive: true, health: 100 });
    expect(dist(p.me.pos, map.practice.spawn)).toBeLessThan(0.1);
    expect(p.me.inventory.slots[0]).toMatchObject({ kind: 'weapon', id: 'carbine' });
    expect(p.sim.loot.items.size).toBe(map.practice.rack.length);
    expect(p.mode.hud().banner).toBeNull();
    p.walkTo(-72, -10);
  });

  it('keeps the rival riding the lift unharmed, and restores it if downed', () => {
    const p = practice('zero');
    const rival = p.sim.actor(4);
    const perch = p.sim.env.liftInfo()[0]!.perch!;
    let visits = 0;
    let up = false;
    for (let i = 0; i < 60 / SIM_DT; i++) {
      p.tick();
      const onPerch = rival.move === 'ground' && Math.abs(rival.pos.y - perch.y) < 0.5;
      if (onPerch && !up) visits++;
      up = onPerch;
    }
    expect(visits).toBeGreaterThanOrEqual(2);
    expect(rival).toMatchObject({ alive: true, health: 100 });

    p.sim.queueDamage({ target: rival.id, amount: 500, source: null, cause: 'fall', weapon: null, headshot: false, pos: v3(), sourcePos: v3() });
    p.tick();
    expect(rival.alive).toBe(false);
    p.wait(PRACTICE.respawnDelay + 0.1);
    expect(rival.alive).toBe(true);
    expect(dist(rival.pos, map.practice.rival.spawn)).toBeLessThan(0.5);
  });

  it('has the rival open its wingsuit and make for the far bank when its mast falls', () => {
    const p = practice('zero');
    const rival = p.sim.actor(4);
    const perch = p.sim.env.liftInfo()[0]!.perch!;
    const onPerch = () => rival.move === 'ground' && Math.abs(rival.pos.y - perch.y) < 0.5;
    for (let i = 0; i < 20 / SIM_DT && !onPerch(); i++) p.tick();
    expect(onPerch()).toBe(true);

    const brace = p.sim.env.braceInfo(map.practice.breakTower, 0)!.pos;
    const collider = p.sim.world
      .query(brace.x - 0.1, brace.z - 0.1, brace.x + 0.1, brace.z + 0.1, [])
      .find((c) => c.owner.kind === 'tower' && c.owner.part === 0)!;
    p.sim.damageCollider(collider, 1000, null, brace);
    const events = p.wait(20);
    expect(p.sim.env.towers[map.practice.breakTower]!.phase).toBe('fallen');
    expect(events.some((e) => e.type === 'deploy' && e.actor === rival.id)).toBe(true);
    expect(events.some((e) => e.type === 'hit' && e.actor === rival.id)).toBe(false);
    expect(rival.pos.x).toBeGreaterThan(map.practice.zones.cover.minX);
  });
});

describe('drill', () => {
  const drill = (ruleset: Ruleset, seed = 7) => new Player(createDrill(map, options(ruleset, { seed })));
  const hit = (target: number, source: number | null) =>
    ({ target, amount: 500, source, cause: 'weapon' as const, weapon: 'carbine' as const, headshot: false, pos: v3(), sourcePos: v3() });

  it.each(RULESETS)('starts two matched sides behind cover with no storm (%s)', (ruleset) => {
    bots.created.length = 0;
    const { sim, mode, me } = drill(ruleset);
    const rival = sim.actor(1);
    expect(sim.options).toMatchObject({ mode: 'drill', storm: false, drop: false, loot: false });
    expect(sim.loot.items.size).toBe(0);
    expect(rival.inventory).toEqual(me.inventory);
    expect(me.inventory.slots.map((s) => s && (s.kind === 'weapon' || s.kind === 'consumable') && s.id)).toEqual(['carbine', 'scattergun', 'longrifle', 'mend', 'cell']);
    expect(me.inventory.ammo).toEqual(DRILL.ammo);
    expect(me.inventory.salvage).toBe(ruleset === 'build' ? DRILL.salvage : 0);
    expect(me.overshield).toBe(ruleset === 'zero' ? 50 : 0);
    expect(rival.overshield).toBe(me.overshield);
    expect(dist(me.pos, map.drill.playerSpawn)).toBeLessThan(0.01);
    expect(dist(rival.pos, map.drill.botSpawn)).toBeLessThan(0.01);
    expect(sim.world.segmentClear(chestPoint(me), chestPoint(rival), 'sight')).toBe(false);
    expect(bots.created).toHaveLength(1);
    expect(bots.created[0]).toMatchObject({ botIds: [1], style: 'duel', seed: 7, arena: { x: -90, z: 130, radius: map.drill.radius } });
    expect(mode.hud().drill).toEqual({ seed: 7, damageDealt: 0, damageTaken: 0, timeToFirstHit: null, recent: [], result: 'ongoing' });
  });

  it('logs damage dealt and taken and times the first hit', () => {
    const p = drill('zero');
    const rival = p.sim.actor(1);
    p.sim.placeActor(p.me, v3(-84, 12, 112), NORTH);
    p.wait(0.5);
    p.shoot(chestPoint(rival));
    p.tick();
    const stats = p.mode.hud().drill!;
    expect(stats.damageDealt).toBeGreaterThan(0);
    expect(stats.damageDealt).toBeCloseTo(150 - rival.health - rival.overshield, 5);
    expect(stats.timeToFirstHit).toBeCloseTo(p.sim.match.time, 0);
    expect(stats.recent).toEqual([expect.objectContaining({ dealt: true, amount: stats.damageDealt, text: 'Tern Carbine on Rival' })]);
    const first = stats.timeToFirstHit;

    bots.fire = true;
    p.wait(1.5);
    bots.fire = false;
    expect(stats.damageTaken).toBeGreaterThan(0);
    expect(stats.damageTaken).toBeCloseTo(150 - p.me.health - p.me.overshield, 5);
    expect(stats.recent.at(-1)).toMatchObject({ dealt: false, text: "Rival's Tern Carbine on you" });
    expect(stats.recent.length).toBeLessThanOrEqual(8);
    expect(stats.timeToFirstHit).toBe(first);
  });

  it.each([
    ['won', [[1, 0]]],
    ['lost', [[0, 1]]],
    ['draw', [[0, 1], [1, 0]]],
  ] as const)('ends as %s', (result, hits) => {
    const p = drill('build');
    for (const [target, source] of hits) p.sim.queueDamage(hit(target, source));
    p.tick();
    expect(p.sim.match.phase).toBe('ended');
    expect(p.mode.hud().drill!.result).toBe(result);
  });

  it('replays identically from the same seed and input', () => {
    const play = (seed: number) => {
      const p = drill('build', seed);
      bots.fire = true;
      p.sim.placeActor(p.me, v3(-84, 12, 112), NORTH);
      for (let i = 0; i < 180; i++) p.tick({ yaw: yawFromDir(-6, -2) + Math.sin(i / 20) * 0.2, moveX: Math.sin(i / 30), fire: i % 40 < 30, jumpPressed: i === 90 });
      bots.fire = false;
      return JSON.stringify([p.mode.hud().drill, p.sim.actors.map((a) => [a.pos, a.health, a.inventory])]);
    };
    expect(play(3)).toBe(play(3));
    expect(play(4)).not.toBe(play(3));
  });
});

describe('solo', () => {
  it.each(RULESETS)('drops one player and fifteen named bots with storm and loot (%s)', (ruleset) => {
    bots.created.length = 0;
    const p = new Player(createSolo(map, options(ruleset)));
    const { sim } = p;
    expect(sim.options).toMatchObject({ mode: 'solo', storm: true, drop: true, loot: true });
    expect(sim.actors).toHaveLength(16);
    expect(p.me).toMatchObject({ id: 0, name: 'You', isBot: false });
    expect(sim.actors.slice(1).every((a) => a.isBot)).toBe(true);
    expect(new Set(sim.actors.map((a) => a.name)).size).toBe(16);
    expect(new Set(sim.actors.map((a) => a.variant)).size).toBe(16);
    expect(p.me.move).toBe('transport');
    expect(sim.storm).not.toBeNull();
    expect(sim.loot.items.size).toBeGreaterThan(100);
    expect(bots.created[0]).toMatchObject({ style: 'solo', botIds: Array.from({ length: 15 }, (_, i) => i + 1) });
    p.wait(1);
    expect(p.mode.hud()).toEqual({ kind: 'solo', objectives: [], current: -1, drill: null, banner: null });
    expect(p.mode.unlimited).toBeUndefined();
  });

  it.each([32, 64, 100])('seats %i with distinct names', (population) => {
    const { sim } = createSolo(map, options('zero', { population }));
    expect(sim.actors).toHaveLength(population);
    expect(new Set(sim.actors.map((a) => a.name)).size).toBe(population);
    expect(new Set(CALLSIGNS).size).toBe(CALLSIGNS.length);
  });

  it('shuffles the lobby by seed and builds afresh each time', () => {
    const names = (seed: number) => createSolo(map, options('build', { seed })).sim.actors.map((a) => a.name);
    expect(names(1)).toEqual(names(1));
    expect(names(2)).not.toEqual(names(1));
    const first = createSolo(map, options('build'));
    first.sim.loot.items.clear();
    expect(createSolo(map, options('build')).sim.loot.items.size).toBeGreaterThan(100);
  });

  it.each([
    ['victory', 0],
    ['defeat', 1],
    ['draw', null],
  ] as const)('reaches a %s', (_name, winner) => {
    const p = new Player(createSolo(map, options('zero')));
    const kill = (target: number) =>
      p.sim.queueDamage({ target, amount: 500, source: null, cause: 'storm', weapon: null, headshot: false, pos: v3(), sourcePos: v3() });
    for (const a of p.sim.actors) if (a.id !== winner) kill(a.id);
    p.tick();
    expect(p.sim.match).toMatchObject({ phase: 'ended', winner, draw: winner === null });
  });
});
