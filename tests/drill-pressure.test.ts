/**
 * The first-playtest checks for the drill, on the drill's own island and
 * loadouts: editing while being shot at, tracking a strafing rival, and
 * getting back on target after a miss. Both sides are scripted, so these prove
 * the rules allow it, not that it feels good in the hand.
 */
import { describe, expect, it } from 'vitest';
import { buildIsland } from '../src/map/island';
import { createDrill } from '../src/modes/drill';
import { sub, v3, yawFromDir, type Vec3 } from '../src/shared/math';
import { tileQuad } from '../src/sim/build/build';
import { cameraPose } from '../src/sim/combat/aim';
import { chestPoint } from '../src/sim/combat/hitbox';
import type { GameEvent } from '../src/sim/events';
import type { Sim } from '../src/sim/sim';
import { SIM_DT, WEAPONS } from '../src/sim/tuning';
import { idleCommand, type ActorCommand, type Piece, type Ruleset } from '../src/sim/types';

const map = buildIsland();
/** A flat, open stretch of the arena with the two sides 10 m apart. */
const HERE = v3(-86, 12, 122);
const THERE = v3(-86, 12, 112);

function drill(ruleset: Ruleset): Sim {
  const sim = createDrill(map, { ruleset, seed: 3, difficulty: 'normal' }).sim;
  sim.placeActor(sim.actor(0), HERE, 0);
  sim.placeActor(sim.actor(1), THERE, Math.PI);
  return sim;
}

/** Yaw and pitch that put actor `id`'s crosshair on a world point. */
function aimAt(sim: Sim, id: number, point: Vec3): { yaw: number; pitch: number } {
  const a = sim.actor(id);
  for (let i = 0; i < 24; i++) {
    const d = sub(point, cameraPose(sim.world, a).origin);
    a.yaw = yawFromDir(d.x, d.z);
    a.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
  }
  return { yaw: a.yaw, pitch: a.pitch };
}

/** One tick; both sides keep looking where they were unless told otherwise. */
function tick(sim: Sim, mine: Partial<ActorCommand> = {}, theirs: Partial<ActorCommand> = {}): GameEvent[] {
  const command = (id: number, part: Partial<ActorCommand>): ActorCommand => ({
    ...idleCommand(sim.actor(id).yaw, sim.actor(id).pitch),
    ...part,
  });
  sim.step([command(0, mine), command(1, theirs)]);
  return sim.takeEvents();
}

const hitsOn = (events: GameEvent[], actor: number) => events.filter((e) => e.type === 'hit' && e.actor === actor);
const shotsBy = (events: GameEvent[], actor: number) => events.filter((e) => e.type === 'shot' && e.actor === actor);

/** Lets the equip delays run out. */
function settle(sim: Sim): void {
  for (let i = 0; i < 60; i++) tick(sim);
}

const centre = (piece: Piece, tile: number): Vec3 => {
  const q = tileQuad(piece, tile, piece.removed);
  return v3((q[0]!.x + q[2]!.x) / 2, (q[0]!.y + q[2]!.y) / 2, (q[0]!.z + q[2]!.z) / 2);
};

describe('drill under pressure', () => {
  it('lets a window be cut while the rival is firing at the wall', () => {
    const sim = drill('build');
    settle(sim);
    tick(sim, { buildTogglePressed: true });
    tick(sim, { buildHold: 'wall', quickBuild: true });
    tick(sim, { quickBuild: true });
    const wall = [...sim.build.pieces.values()].find((p) => p.type === 'wall')!;
    expect(wall).toBeDefined();
    tick(sim, { buildTogglePressed: true });

    // The rival empties the carbine into the wall for the whole edit.
    const under: GameEvent[] = [];
    const rivalFires = (): Partial<ActorCommand> => ({ ...aimAt(sim, 1, centre(wall, 1)), fire: true });
    const step = (mine: Partial<ActorCommand> = {}) => under.push(...tick(sim, mine, rivalFires()));
    const full = wall.hp;
    for (let i = 0; i < 60; i++) step();
    expect(wall.hp).toBeLessThan(full);
    step({ ...aimAt(sim, 0, centre(wall, 4)), editPressed: true });
    expect(sim.actor(0).mode).toBe('edit');
    step({ ...aimAt(sim, 0, centre(wall, 4)), editSelectPressed: true, editSelectHeld: true });
    step();
    step({ editConfirmPressed: true });
    expect(sim.actor(0).mode).toBe('combat');
    expect(wall.removed).toBe(1 << 4);
    expect(shotsBy(under, 1).length).toBeGreaterThan(5);
    expect(hitsOn(under, 0)).toEqual([]);
  });

  it.each(['build', 'zero'] as const)('lets a strafing rival be tracked and hit (%s)', (ruleset) => {
    const sim = drill(ruleset);
    settle(sim);
    const events: GameEvent[] = [];
    let travelled = 0;
    let last = { ...sim.actor(1).pos };
    for (let i = 0; i < Math.round(3 / SIM_DT); i++) {
      const side = Math.floor(i * SIM_DT) % 2 === 0 ? 1 : -1;
      // Follow the rival as a player would: the crosshair held on the chest,
      // recoil pulled back down, firing in short bursts so the bloom settles.
      const on = aimAt(sim, 0, chestPoint(sim.actor(1)));
      const kick = sim.actor(0).weapon;
      const aimed = { yaw: on.yaw - kick.recoilYaw, pitch: on.pitch - kick.recoilPitch };
      events.push(...tick(sim, { ...aimed, aim: true, fire: i % 30 < 18 }, { moveX: side }));
      travelled += Math.hypot(sim.actor(1).pos.x - last.x, sim.actor(1).pos.z - last.z);
      last = { ...sim.actor(1).pos };
      if (!sim.actor(1).alive) break;
    }
    expect(travelled).toBeGreaterThan(4);
    const shots = shotsBy(events, 0).length;
    expect(shots).toBeGreaterThan(10);
    expect(hitsOn(events, 1).length).toBeGreaterThanOrEqual(Math.ceil(shots / 2));
  });

  it.each(['build', 'zero'] as const)('fires again on cadence after a miss, and hits (%s)', (ruleset) => {
    const sim = drill(ruleset);
    tick(sim, { selectSlot: 2 });
    settle(sim);
    expect(sim.actor(0).inventory.active).toBe(2);
    const sky = tick(sim, { yaw: 0, pitch: 1.2, aim: true, fire: true, firePressed: true });
    expect(shotsBy(sky, 0)).toHaveLength(1);
    expect(hitsOn(sky, 1)).toEqual([]);

    // Back on target and hammering the trigger: nothing until the bolt is closed.
    let ticks = 0;
    let next: GameEvent[] = [];
    while (!next.length && ticks < 200) {
      ticks++;
      const press = ticks % 2 === 0;
      const events = tick(sim, { ...aimAt(sim, 0, chestPoint(sim.actor(1))), aim: true, fire: press, firePressed: press });
      if (shotsBy(events, 0).length) next = events;
    }
    const interval = WEAPONS.longrifle.fireInterval;
    expect(ticks * SIM_DT).toBeGreaterThanOrEqual(interval - 2 * SIM_DT);
    expect(ticks * SIM_DT).toBeLessThanOrEqual(interval + 3 * SIM_DT);
    expect(hitsOn(next, 1)).toHaveLength(1);
  });

  it('recovers from an emptied magazine: the reload finishes and fire lands again', () => {
    const sim = drill('zero');
    settle(sim);
    // Spray the whole carbine magazine into the air.
    let events: GameEvent[] = [];
    for (let i = 0; i < 600 && !events.some((e) => e.type === 'reload' && e.actor === 0 && e.done); i++) {
      events.push(...tick(sim, { yaw: 0, pitch: 1.2, fire: true, reloadPressed: i > 300 }));
    }
    expect(events.some((e) => e.type === 'reload' && e.actor === 0 && e.done)).toBe(true);
    expect(hitsOn(events, 1)).toEqual([]);
    events = [];
    tick(sim);
    for (let i = 0; i < 90; i++) events.push(...tick(sim, { ...aimAt(sim, 0, chestPoint(sim.actor(1))), aim: true, fire: true }));
    expect(hitsOn(events, 1).length).toBeGreaterThan(0);
  });
});

/** The drill against its real bot, the player scripted to step out and then stand. */
function bout(ruleset: Ruleset) {
  const mode = createDrill(map, { ruleset, seed: 11, difficulty: 'normal' });
  const { sim } = mode;
  const trace: string[] = [];
  for (let i = 0; i < 120 / SIM_DT && sim.match.phase !== 'ended'; i++) {
    const commands: (ActorCommand | null)[] = sim.actors.map(() => null);
    mode.commands(commands);
    const me = sim.actor(0);
    const t = i * SIM_DT;
    commands[0] = { ...idleCommand(me.yaw, me.pitch), moveX: t < 1.5 ? 1 : 0, moveY: t >= 1.5 && t < 3 ? 1 : 0 };
    sim.step(commands);
    mode.afterStep(sim.takeEvents());
    if (i % 60 === 0) trace.push(JSON.stringify(sim.actors.map((a) => [a.pos, a.yaw, a.health, a.armor])));
  }
  trace.push(JSON.stringify(mode.hud().drill));
  return { stats: mode.hud().drill!, trace };
}

describe.each(['build', 'zero'] as const)('the drill against its real bot, %s', (ruleset) => {
  it('is pressed to a finish, and the same seed and inputs play out the same way', () => {
    const first = bout(ruleset);
    expect(first.stats.damageTaken).toBeGreaterThan(0);
    expect(first.stats.result).toBe('lost');
    expect(first.stats.recent.length).toBeGreaterThan(0);
    expect(bout(ruleset).trace).toEqual(first.trace);
  }, 60_000);
});
