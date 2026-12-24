/**
 * The hand-authored SKYBREAK island: about 580 m of limestone plateau split by a
 * flooded gorge, with four named landmarks, two wind towers, a practice course
 * and a drill arena. `buildIsland` is deterministic and returns fresh data.
 */
import { Rng } from '../shared/rng';
import { TOWER } from '../sim/tuning';
import { Terrain } from '../sim/world/terrain';
import { MapBuilder } from './builder';
import { buildGorge } from './gorge';
import { terrainHeight, terrainSurface } from './heightfield';
import { HALF, LANDMARKS, RES, WATER_LEVEL } from './layout';
import { buildMossbank } from './mossbank';
import { buildDrill, buildPractice } from './practice';
import { buildQuay } from './quay';
import { buildSunspire } from './sunspire';
import { buildTowers } from './towers';
import type { MapData, TowerDef } from './types';
import { buildVegetation } from './vegetation';
import { buildWilds } from './wilds';

export { WIND } from './layout';
export { PRACTICE_COURSE } from './practice';

const MAP_SEED = 'skybreak-island';

/** Keeps scatter out of the hinges, lifts and landing zones. */
function reserveTowerGround(b: MapBuilder, towers: readonly TowerDef[]): void {
  for (const t of towers) {
    b.reserve(t.base.x, t.base.z, TOWER.protectedRadius + 1);
    b.reserve(t.updraft.x, t.updraft.z, t.updraft.radius + 1);
    for (const fall of t.falls) b.reservePath(fall.path.map((p) => [p.x, p.z] as const), 3);
  }
}

export function buildIsland(): MapData {
  const terrain = new Terrain(HALF, RES, terrainHeight, terrainSurface);
  const b = new MapBuilder(terrain);
  const towers = buildTowers();
  reserveTowerGround(b, towers);

  // Authored places first; seeded scatter fills in around what they reserve.
  const practice = buildPractice(b, towers);
  buildGorge(b);
  buildSunspire(b);
  buildQuay(b);
  buildMossbank(b);
  const drill = buildDrill(b);
  const rng = new Rng(MAP_SEED);
  buildWilds(b, rng.fork('wilds'));
  buildVegetation(b, rng.fork('vegetation'));

  return {
    terrain,
    waterLevel: WATER_LEVEL,
    colliders: b.colliders,
    destructibles: b.destructibles,
    towers,
    salvageNodes: b.nodes,
    caches: b.caches,
    lootSpots: b.lootSpots,
    landmarks: LANDMARKS.map((l) => ({ ...l })),
    decor: b.decor,
    protectedZones: towers.map((t) => ({ x: t.base.x, z: t.base.z, radius: TOWER.protectedRadius })),
    practice,
    drill,
  };
}
