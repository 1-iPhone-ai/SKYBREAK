import { describe, expect, it } from 'vitest';
import type { MapData } from '../src/map/types';
import { Rng } from '../src/shared/rng';
import { canExitFlight, exitFlight, flightPosition, flightVelocity } from '../src/sim/match/flight';
import { directionToSafety, StormController, stormDuration } from '../src/sim/match/storm';
import { isDryGround, planZones, travelBudget, type ZoneCircle, type ZonePlan } from '../src/sim/match/zones';
import type { PathOptions } from '../src/sim/nav/nav';
import { Sim, STALL_LIMIT } from '../src/sim/sim';
import { CONSUMABLES, FLIGHT, HEALTH, MOVEMENT, SIM_DT, SIM_HZ, STORM } from '../src/sim/tuning';
import type { Actor, Ruleset, StormState } from '../src/sim/types';
import type { ColliderDef } from '../src/sim/world/collider';
import { flatMap, makeSim, run } from './helpers';

// A round island with sea around it and a few buildings, big enough for real zones.
const ISLAND_RADIUS = 210;
const HALF = 256;
const BUILDINGS: ColliderDef[] = [
  [50, 40],
  [-80, -60],
  [0, 110],
  [130, -30],
  [-40, 90],
].map(([x, z]) => ({ shape: 'box', x: x!, z: z!, y0: 2, y1: 10, hx: 7, hz: 6, surface: 'stone', visual: 'stone' }));
const island = flatMap({
  half: HALF,
  waterLevel: 0,
  height: (x, z) => (Math.hypot(x, z) < ISLAND_RADIUS ? 2 : -4),
  colliders: BUILDINGS,
});

type Goal = { x: number; z: number; radius: number };
type Reach = (from: { x: number; z: number }, goal: Goal) => number | null;

const straight: Reach = (p, g) => Math.max(0, Math.hypot(p.x - g.x, p.z - g.z) - g.radius);

/** Replaces navigation with a fake so zone planning is tested on known distances. */
function useNav(sim: Sim, reach: Reach): PathOptions[] {
  const calls: PathOptions[] = [];
  const nav = {
    distanceField(goal: Goal, opts: PathOptions = {}) {
      calls.push(opts);
      return (x: number, z: number) => reach({ x, z }, goal);
    },
    nearest: () => null,
  };
  Object.defineProperty(sim, 'nav', { value: nav, configurable: true });
  return calls;
}

function stormSim(opts: { seed?: number; count?: number; ruleset?: Ruleset; mode?: 'solo' | 'practice' } = {}): Sim {
  const sim = makeSim({ map: island, seed: opts.seed ?? 1, count: opts.count ?? 1, ruleset: opts.ruleset, mode: opts.mode ?? 'practice' });
  useNav(sim, straight);
  return Object.assign(sim, { storm: new StormController(sim) });
}

/** Advances only the storm clock. */
function stepStorm(sim: Sim, seconds: number): void {
  for (let i = Math.round(seconds * SIM_HZ); i > 0; i--) sim.storm!.step(SIM_DT);
}

/** Steps the whole simulation, topping everyone up, until `done` holds. */
function surviveUntil(sim: Sim, done: () => boolean): void {
  for (let i = 0; i < STALL_LIMIT * SIM_HZ; i++) {
    if (done()) return;
    for (const a of sim.actors) a.health = HEALTH.max;
    sim.step([]);
  }
  throw new Error('condition never reached');
}

function standAt(sim: Sim, a: Actor, x: number, z: number): void {
  sim.placeActor(a, { x, y: sim.world.groundAt(x, z, 100, 0.4).y, z }, 0);
}

function expectNested(circles: readonly ZoneCircle[]): void {
  expect(circles.map((c) => c.radius)).toEqual([STORM.initialRadius, ...STORM.cycles.map((c) => c.radius), 0]);
  for (let i = 1; i < circles.length; i++) {
    const outer = circles[i - 1]!;
    const inner = circles[i]!;
    expect(Math.hypot(inner.x - outer.x, inner.z - outer.z) + inner.radius).toBeLessThanOrEqual(outer.radius);
  }
}

function plan(sim: Sim, seed: number): ZonePlan {
  return planZones(sim, new Rng(seed));
}

describe('zone selection', () => {
  const sim = makeSim({ map: island });
  useNav(sim, straight);
  const seeds = Array.from({ length: 30 }, (_, i) => i + 1);

  it('nests every circle inside the one before, with the first one on the map', () => {
    for (const seed of seeds) {
      const { circles } = plan(sim, seed);
      expectNested(circles);
      const first = circles[1]!;
      expect(Math.abs(first.x) + first.radius).toBeLessThanOrEqual(HALF);
      expect(Math.abs(first.z) + first.radius).toBeLessThanOrEqual(HALF);
    }
  });

  it('ends on open, dry ground away from buildings', () => {
    const rng = new Rng('final-circle');
    for (const seed of seeds) {
      const { circles } = plan(sim, seed);
      const last = circles[circles.length - 2]!;
      expect(circles[circles.length - 1]).toMatchObject({ x: last.x, z: last.z, radius: 0 });
      expect(sim.world.terrain.heightAt(last.x, last.z)).toBeGreaterThan(island.waterLevel + STORM.dryMargin);
      for (const b of BUILDINGS) {
        const gap = Math.hypot(Math.max(0, Math.abs(last.x - b.x) - b.hx), Math.max(0, Math.abs(last.z - b.z) - b.hz));
        expect(gap).toBeGreaterThan(STORM.finalClearance / 2);
      }
      let dry = 0;
      for (let k = 0; k < 200; k++) {
        const angle = rng.float(0, Math.PI * 2);
        const r = last.radius * Math.sqrt(rng.next());
        if (isDryGround(sim, last.x + Math.cos(angle) * r, last.z + Math.sin(angle) * r)) dry++;
      }
      expect(dry / 200).toBeGreaterThan(0.5);
    }
  });

  it('passes every transition and picks varied endings', () => {
    const endings = new Set<string>();
    for (const seed of seeds) {
      const p = plan(sim, seed);
      expect(p.usedNav).toBe(true);
      for (const share of p.reachable) expect(share).toBeGreaterThanOrEqual(STORM.feasibleShare);
      const last = p.circles[p.circles.length - 1]!;
      endings.add(`${Math.round(last.x / 40)},${Math.round(last.z / 40)}`);
    }
    expect(endings.size).toBeGreaterThan(10);
  });

  it('is deterministic for a match seed', () => {
    const a = stormSim({ seed: 11 });
    const b = stormSim({ seed: 11 });
    const c = stormSim({ seed: 12 });
    expect(a.storm!.circles).toEqual(b.storm!.circles);
    expect(a.storm!.schedule).toEqual(b.storm!.schedule);
    expect(a.storm!.circles).not.toEqual(c.storm!.circles);
  });

  it('checks permanent routes and avoids ending somewhere that cannot be walked into', () => {
    // A walled compound with no permanent way in or out.
    const walls = { x: -110, z: 0, radius: 36 };
    const sealed = (p: { x: number; z: number }) => Math.hypot(p.x - walls.x, p.z - walls.z) < walls.radius;
    const many = Array.from({ length: 150 }, (_, i) => i + 1);
    const endsInside = () => many.filter((seed) => sealed(plan(sim, seed).circles.at(-1)!)).length;

    const open = makeSim({ map: island });
    useNav(open, straight);
    expect(many.some((seed) => sealed(plan(open, seed).circles.at(-1)!))).toBe(true);

    const calls = useNav(sim, (p, goal) => (sealed(p) === sealed(goal) ? straight(p, goal) : null));
    expect(endsInside()).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((o) => o.permanentOnly === true)).toBe(true);
    useNav(sim, straight);
  });

  it('falls back to geometry when navigation gives no answers', () => {
    const bare = makeSim({ map: island });
    useNav(bare, () => null);
    const p = plan(bare, 5);
    expect(p.usedNav).toBe(false);
    expectNested(p.circles);
    for (const share of p.reachable) expect(share).toBeGreaterThanOrEqual(STORM.feasibleShare);
    const last = p.circles.at(-1)!;
    expect(isDryGround(bare, last.x, last.z)).toBe(true);
  });
});

describe('storm phases', () => {
  it('runs the whole schedule in about seven minutes', () => {
    const total = STORM.lootTime + STORM.cycles.reduce((t, c) => t + c.warn + c.close, 0) + STORM.finalClose;
    expect(stormDuration()).toBe(total);
    expect(total).toBeGreaterThan(6 * 60);
    expect(total).toBeLessThan(8 * 60);

    const sim = stormSim();
    const stages: string[] = [];
    let ticks = 0;
    while (sim.storm!.state.stage !== 'closed' && ticks < STALL_LIMIT * SIM_HZ) {
      sim.storm!.step(SIM_DT);
      ticks++;
      for (const e of sim.takeEvents()) if (e.type === 'stormPhase') stages.push(`${e.stage} ${e.cycle}`);
    }
    expect(ticks * SIM_DT).toBeCloseTo(total, 1);
    expect(stages).toEqual(['warn 1', 'close 1', 'warn 2', 'close 2', 'warn 3', 'close 3', 'warn 4', 'close 4', 'final 5', 'closed 5']);
  });

  it('shows the first circle while looting and moves the boundary smoothly', () => {
    const sim = stormSim();
    const storm = sim.storm!;
    const [opening, first, second] = storm.circles as [ZoneCircle, ZoneCircle, ZoneCircle];
    expect(storm.state).toMatchObject({ stage: 'loot', cycle: 0, radius: STORM.initialRadius, timeLeft: STORM.lootTime, dps: 0 });
    expect(storm.state.next).toEqual(first);

    const c = STORM.cycles[0];
    stepStorm(sim, STORM.lootTime + c.warn + c.close / 2);
    expect(storm.state).toMatchObject({ stage: 'close', cycle: 1, dps: c.dps });
    expect(storm.state.radius).toBeCloseTo((opening.radius + first.radius) / 2, 0);
    expect(storm.state.center.x).toBeCloseTo((opening.x + first.x) / 2, 0);
    expect(storm.state.center.z).toBeCloseTo((opening.z + first.z) / 2, 0);
    expect(storm.state.timeLeft).toBeCloseTo(c.close / 2, 1);

    stepStorm(sim, c.close / 2);
    expect(storm.state).toMatchObject({ stage: 'warn', cycle: 2, radius: first.radius, dps: STORM.cycles[1].dps });
    expect(storm.state.center).toEqual({ x: first.x, z: first.z });
    expect(storm.state.next).toEqual(second);
  });

  it('squeezes to nothing and then leaves nowhere safe', () => {
    const sim = stormSim();
    const storm = sim.storm!;
    const last = storm.circles.at(-1)!;
    stepStorm(sim, stormDuration() - STORM.finalClose / 2);
    expect(storm.state).toMatchObject({ stage: 'final', cycle: STORM.cycles.length + 1, dps: STORM.finalDps });
    expect(storm.state.radius).toBeCloseTo(STORM.cycles.at(-1)!.radius / 2, 0);
    expect(storm.isOutside(last.x, last.z)).toBe(false);
    stepStorm(sim, STORM.finalClose / 2);
    expect(storm.state).toMatchObject({ stage: 'closed', radius: 0, next: null, timeLeft: 0 });
    expect(storm.isOutside(last.x, last.z)).toBe(true);
    expect(storm.directionToSafety(last.x, last.z)).toBeNull();
  });

  it('only advances when the simulation is stepped', async () => {
    const sim = stormSim();
    run(sim, 600);
    const before = structuredClone(sim.storm!.state);
    await new Promise((resolve) => setTimeout(resolve, 30));
    sim.storm!.isOutside(0, 0);
    sim.storm!.directionToSafety(400, 0);
    expect(sim.storm!.state).toEqual(before);
    run(sim, 1);
    expect(before.timeLeft - sim.storm!.state.timeLeft).toBeCloseTo(SIM_DT, 9);
  });

  it('points toward safety from outside the zone', () => {
    const state: StormState = {
      cycle: 1,
      stage: 'warn',
      timeLeft: 5,
      center: { x: 0, z: 0 },
      radius: 50,
      next: null,
      from: { x: 0, z: 0, radius: 50 },
      dps: 1,
    };
    const east = directionToSafety(state, 80, 0)!;
    expect(east.inside).toBe(false);
    expect(east.distance).toBeCloseTo(30);
    expect(east.yaw).toBeCloseTo(Math.PI / 2); // west: positive yaw turns left from north
    expect(directionToSafety(state, 0, 90)!.yaw).toBeCloseTo(0); // south of the zone, so head north
    expect(directionToSafety(state, 10, 10)).toMatchObject({ inside: true, distance: 0 });
    expect(directionToSafety({ ...state, stage: 'closed', radius: 0 }, 10, 10)).toBeNull();
  });
});

describe('storm damage', () => {
  it('only hurts fighters outside the zone, straight through shields', () => {
    const sim = stormSim({ count: 2, ruleset: 'zero' });
    const storm = sim.storm!;
    const first = storm.circles[1]!;
    const [safe, exposed] = sim.actors as [Actor, Actor];
    const away = Math.hypot(first.x, first.z);
    const dir = away > 1e-6 ? { x: -first.x / away, z: -first.z / away } : { x: 1, z: 0 };
    standAt(sim, safe, first.x, first.z);
    standAt(sim, exposed, dir.x * 200, dir.z * 200);

    surviveUntil(sim, () => storm.state.stage === 'warn' && storm.state.cycle === 2);
    expect(storm.isOutside(exposed.pos.x, exposed.pos.z)).toBe(true);
    for (const a of sim.actors) Object.assign(a, { health: 100, armor: 100, overshield: 50 });
    sim.takeEvents();
    run(sim, 3 * SIM_HZ);

    expect(safe).toMatchObject({ health: 100, armor: 100, overshield: 50 });
    expect(exposed.health).toBeCloseTo(100 - STORM.cycles[1].dps * 3, 6);
    expect(exposed).toMatchObject({ armor: 100, overshield: 50 });
    expect(exposed.lastHits.at(-1)).toMatchObject({ cause: 'storm', from: null });
    const hits = sim.takeEvents().filter((e) => e.type === 'hit');
    expect(hits).toHaveLength(3 / STORM.damageInterval);
    expect(hits.every((e) => e.actor === exposed.id && e.layer === 'health')).toBe(true);
  });

  it('grows deadlier than any healing once the zone has closed', () => {
    const sim = stormSim();
    const storm = sim.storm!;
    const a = sim.actor(0);
    surviveUntil(sim, () => storm.state.stage === 'closed');
    const start = storm.state.dps;
    let ticks = 0;
    surviveUntil(sim, () => ticks++ >= 5 * SIM_HZ);
    expect(storm.state.dps - start).toBeCloseTo(5 * STORM.overtimeRampPerSecond, 1);

    // Restore health every tick at the best rate any item allows; the storm still wins.
    const healRate = CONSUMABLES.mend.amount / CONSUMABLES.mend.useTime;
    a.health = HEALTH.max;
    let seconds = 0;
    for (; a.alive && seconds < 60; seconds += SIM_DT) {
      a.health = Math.min(HEALTH.max, a.health + healRate * SIM_DT);
      sim.step([]);
    }
    expect(a.alive).toBe(false);
    expect(seconds).toBeLessThan(30);
  });
});

describe('resolution', () => {
  it('declares a draw, once, when the last two are eliminated on the same tick', () => {
    const sim = stormSim({ count: 2, mode: 'solo' });
    for (const a of sim.actors) {
      sim.queueDamage({ target: a.id, amount: 500, source: null, cause: 'storm', weapon: null, headshot: false, pos: a.pos, sourcePos: a.pos });
    }
    sim.step([]);
    run(sim, 30);
    expect(sim.match).toMatchObject({ phase: 'ended', draw: true, winner: null, aliveCount: 0 });
    expect(sim.takeEvents().filter((e) => e.type === 'matchEnd')).toHaveLength(1);
    expect(sim.actors.map((a) => a.stats.placement)).toEqual([1, 1]);
  });

  it('draws when the closed storm takes both survivors together, then freezes', () => {
    const sim = stormSim({ count: 2, mode: 'solo' });
    surviveUntil(sim, () => sim.storm!.state.stage === 'closed');
    for (const a of sim.actors) a.health = 1;
    sim.takeEvents();
    for (let i = 0; i < SIM_HZ && sim.match.phase !== 'ended'; i++) sim.step([]);
    expect(sim.match).toMatchObject({ phase: 'ended', draw: true, winner: null, stalled: false });
    expect(sim.takeEvents().filter((e) => e.type === 'matchEnd')).toHaveLength(1);
    const time = sim.match.time;
    const stage = structuredClone(sim.storm!.state);
    run(sim, 2 * SIM_HZ);
    expect(sim.match.time).toBe(time);
    expect(sim.storm!.state).toEqual(stage);
    expect(sim.takeEvents()).toEqual([]);
  });

  it('always resolves, even when the survivors just hide', () => {
    const sim = makeSim({ map: island, storm: true, mode: 'solo', count: 2, seed: 3 });
    standAt(sim, sim.actor(0), -190, 0);
    standAt(sim, sim.actor(1), 190, 0);
    for (let i = 0; i < STALL_LIMIT * SIM_HZ && sim.match.phase !== 'ended'; i++) sim.step([]);
    expect(sim.match.phase).toBe('ended');
    expect(sim.match.stalled).toBe(false);
    expect(sim.match.time).toBeLessThan(stormDuration() + 60);
  }, 60_000);
});

describe('drop ship', () => {
  const dropSim = (seed: number, count = 4) =>
    new Sim({
      map: island,
      ruleset: 'build',
      seed,
      mode: 'practice',
      players: Array.from({ length: count }, (_, i) => ({ name: `P${i}`, isBot: i > 0, variant: i })),
      storm: false,
      drop: true,
      loot: false,
    });

  it('flies a seeded straight line across the island', () => {
    const headings = new Set<number>();
    for (let seed = 1; seed <= 30; seed++) {
      const sim = dropSim(seed);
      const f = sim.flight!;
      const length = Math.hypot(f.to.x - f.from.x, f.to.z - f.from.z);
      expect(length).toBeCloseTo(FLIGHT.length, 6);
      expect(f.duration).toBeCloseTo(FLIGHT.length / FLIGHT.speed, 9);
      expect([f.from.y, f.to.y]).toEqual([FLIGHT.altitude, FLIGHT.altitude]);
      const closest = Math.abs(f.from.x * (f.to.z - f.from.z) - f.from.z * (f.to.x - f.from.x)) / length;
      expect(closest).toBeLessThanOrEqual(FLIGHT.maxCentreOffset + 1e-6);
      for (const a of sim.actors) expect(a).toMatchObject({ move: 'transport', pos: f.from });
      headings.add(Math.round(Math.atan2(f.to.z - f.from.z, f.to.x - f.from.x)));
    }
    expect(headings.size).toBeGreaterThan(3);
    expect(dropSim(8).flight).toEqual(dropSim(8).flight);
  });

  it('opens the door once over the island and lets riders leave', () => {
    const sim = dropSim(2);
    const rider = sim.actor(0);
    expect(canExitFlight(sim)).toBe(false);
    exitFlight(sim, rider);
    expect(rider.move).toBe('transport');

    for (let i = 0; i < 60 * SIM_HZ && !canExitFlight(sim); i++) sim.step([]);
    const f = sim.flight!;
    const ship = flightPosition(f);
    expect(f.t * FLIGHT.speed).toBeGreaterThanOrEqual(FLIGHT.exitOpenDistance);
    expect(f.t).toBeLessThan(f.duration / 2);
    expect(Math.max(Math.abs(ship.x), Math.abs(ship.z))).toBeLessThanOrEqual(HALF);
    expect(rider.pos).toEqual(ship);

    exitFlight(sim, rider);
    expect(rider.move).toBe('freefall');
    expect(rider.pos.y).toBeCloseTo(FLIGHT.altitude - FLIGHT.exitDrop);
    expect(Math.hypot(rider.pos.x - ship.x, rider.pos.z - ship.z)).toBeLessThanOrEqual(FLIGHT.exitSpread);
    const v = flightVelocity(f);
    expect(rider.vel.x).toBeCloseTo(v.x * FLIGHT.exitMomentum);
    expect(rider.vel.z).toBeCloseTo(v.z * FLIGHT.exitMomentum);
    expect(sim.actor(1).move).toBe('transport');
  });

  it('puts every straggler off over the last dry land, spread apart', () => {
    const sim = dropSim(4, 16);
    const f = sim.flight!;
    const putOff = f.putOffAt!;
    expect(putOff).toBeGreaterThan(f.duration / 2);
    expect(putOff).toBeLessThanOrEqual(f.duration);
    const over = flightPosition(f, putOff);
    expect(sim.world.terrain.heightAt(over.x, over.z)).toBeGreaterThan(sim.world.waterLevel);
    run(sim, Math.ceil(putOff * SIM_HZ) - 2);
    expect(sim.actors.every((a) => a.move === 'transport')).toBe(true);
    run(sim, 3);
    for (const a of sim.actors) {
      expect(a.move).toBe('freefall');
      expect(a.pos.y).toBeLessThan(FLIGHT.altitude);
      expect(Math.hypot(a.pos.x - over.x, a.pos.z - over.z)).toBeLessThan(FLIGHT.exitSpread + 2);
      for (const b of sim.actors) {
        if (b.id > a.id) expect(Math.hypot(a.pos.x - b.pos.x, a.pos.z - b.pos.z)).toBeGreaterThan(0.8);
      }
    }
    run(sim, Math.ceil((f.duration - f.t) * SIM_HZ) + 1);
    expect(f.active).toBe(false);
    expect(canExitFlight(sim)).toBe(false);
  });
});

// Runs against the authored island once the map subsystem provides it.
const ISLAND_FILE = '../src/map/island.ts';
const islandModules = import.meta.glob<Record<string, unknown>>('../src/map/island.ts');

/** Accepts either an exported map or a no-argument function that builds one. */
async function loadRealIsland(): Promise<MapData> {
  const module = await islandModules[ISLAND_FILE]!();
  for (const value of Object.values(module)) {
    const map = (typeof value === 'function' && value.length === 0 ? value() : value) as Partial<MapData> | null | undefined;
    if (map?.terrain && map.colliders) return map as MapData;
  }
  throw new Error('src/map/island.ts exports no MapData');
}

describe.skipIf(!(ISLAND_FILE in islandModules))('the real island', () => {
  it('has walkable zone transitions and reachable landmarks for twenty seeds', async () => {
    const map = await loadRealIsland();
    for (let seed = 1; seed <= 20; seed++) {
      const sim = makeSim({ map, seed, storm: true, drop: true });
      const storm = sim.storm!;
      expectNested(storm.circles);
      const last = storm.circles.at(-1)!;
      expect(isDryGround(sim, last.x, last.z), `seed ${seed}: final spot`).toBe(true);

      const rng = new Rng(`transitions-${seed}`);
      for (const phase of storm.schedule.slice(0, STORM.cycles.length)) {
        const field = storm.plan.usedNav ? sim.nav.distanceField(phase.to, { permanentOnly: true }) : null;
        const budget = travelBudget(phase.warn, phase.close);
        let tried = 0;
        let arrived = 0;
        for (let k = 0; k < 4000 && tried < 60; k++) {
          const angle = rng.float(0, Math.PI * 2);
          const r = phase.from.radius * Math.sqrt(rng.next());
          const x = phase.from.x + Math.cos(angle) * r;
          const z = phase.from.z + Math.sin(angle) * r;
          if (!isDryGround(sim, x, z)) continue;
          tried++;
          const d = field ? field(x, z) : Math.max(0, Math.hypot(x - phase.to.x, z - phase.to.z) - phase.to.radius);
          if (d !== null && d <= budget) arrived++;
        }
        expect(arrived / tried, `seed ${seed}: cycle ${phase.cycle}`).toBeGreaterThanOrEqual(0.9);
      }

      // A rider who jumps at the best moment and glides can choose between several landmarks.
      const f = sim.flight!;
      const inReach = map.landmarks.filter((mark) => {
        const dx = f.to.x - f.from.x;
        const dz = f.to.z - f.from.z;
        const k = Math.max(0, Math.min(1, ((mark.x - f.from.x) * dx + (mark.z - f.from.z) * dz) / (dx * dx + dz * dz)));
        const gap = Math.hypot(f.from.x + dx * k - mark.x, f.from.z + dz * k - mark.z);
        const height = FLIGHT.altitude - FLIGHT.exitDrop - sim.world.terrain.heightAt(mark.x, mark.z);
        return gap < (height / MOVEMENT.glideSink) * MOVEMENT.glideSpeed;
      });
      expect(inReach.length, `seed ${seed}: landmarks in glide range`).toBeGreaterThanOrEqual(Math.min(3, map.landmarks.length));
    }
  }, 600_000);
});
