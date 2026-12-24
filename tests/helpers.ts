/** Shared fixtures for headless simulation tests. */
import type { DrillLayout, MapData, PracticeLayout, Zone } from '../src/map/types';
import { v3, type Vec3 } from '../src/shared/math';
import { Sim, type SimOptions } from '../src/sim/sim';
import { idleCommand, type ActorCommand, type Ruleset } from '../src/sim/types';
import type { ColliderDef } from '../src/sim/world/collider';
import { Terrain } from '../src/sim/world/terrain';

const zone = (): Zone => ({ minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 });

export interface FlatMapOptions {
  height?: (x: number, z: number) => number;
  waterLevel?: number;
  colliders?: ColliderDef[];
  half?: number;
  extra?: Partial<MapData>;
}

/** A minimal map: flat ground at y = 0 with water far below, unless overridden. */
export function flatMap(opts: FlatMapOptions = {}): MapData {
  const practice: PracticeLayout = {
    spawn: v3(),
    spawnYaw: 0,
    zones: {
      start: zone(), beam: zone(), beyondBeam: zone(), deck: zone(), buildArea: zone(), rail: zone(),
      beyondRail: zone(), turbine: zone(), lift: zone(), span: zone(), cover: zone(),
    },
    salvageNodeId: 0,
    targets: [],
    rack: [],
    switches: [],
    rival: { spawn: v3(), spawnYaw: 0 },
    breakTower: 0,
    liftTower: 0,
  };
  const drill: DrillLayout = { playerSpawn: v3(0, 0, 10), playerYaw: 0, botSpawn: v3(0, 0, -10), botYaw: Math.PI, radius: 30 };
  return {
    terrain: new Terrain(opts.half ?? 64, 1, opts.height ?? (() => 0), () => 'grass'),
    waterLevel: opts.waterLevel ?? -5,
    colliders: opts.colliders ?? [],
    destructibles: [],
    towers: [],
    salvageNodes: [],
    caches: [],
    lootSpots: [],
    landmarks: [],
    decor: [],
    protectedZones: [],
    practice,
    drill,
    ...opts.extra,
  };
}

export function makeSim(opts: Partial<SimOptions> & { ruleset?: Ruleset; map?: MapData; count?: number } = {}): Sim {
  const count = opts.count ?? 1;
  const sim = new Sim({
    map: opts.map ?? flatMap(),
    ruleset: opts.ruleset ?? 'build',
    seed: opts.seed ?? 1,
    mode: opts.mode ?? 'practice',
    players: opts.players ?? Array.from({ length: count }, (_, i) => ({ name: `P${i}`, isBot: i > 0, variant: i })),
    storm: opts.storm ?? false,
    drop: opts.drop ?? false,
    loot: opts.loot ?? false,
    unlimitedSalvage: opts.unlimitedSalvage,
  });
  sim.actors.forEach((a, i) => sim.placeActor(a, v3(i * 3, sim.world.groundAt(i * 3, 0, 100, 0.4).y, 0), 0));
  return sim;
}

/** Command for an actor that keeps its current view unless overridden. */
export function cmd(sim: Sim, actorId: number, overrides: Partial<ActorCommand> = {}): ActorCommand {
  const a = sim.actor(actorId);
  return { ...idleCommand(a.yaw, a.pitch), ...overrides };
}

/** Steps the sim `ticks` times, calling `fn` to build commands each tick. */
export function run(sim: Sim, ticks: number, fn: (tick: number) => (Partial<ActorCommand> | null)[] = () => []): void {
  for (let t = 0; t < ticks; t++) {
    const parts = fn(t);
    const commands = sim.actors.map((a, i) => (parts[i] ? cmd(sim, a.id, parts[i]!) : null));
    sim.step(commands);
  }
}

export const at = (x: number, y: number, z: number): Vec3 => v3(x, y, z);
