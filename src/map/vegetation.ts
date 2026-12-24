/**
 * Seeded scatter of wind-bent grass, shrubs and pine groves. Grass and shrubs are
 * pure dressing; every pine also gets an unseen trunk collider so it gives cover.
 */
import type { Rng } from '../shared/rng';
import { block, MAT, type MapBuilder } from './builder';
import { LANDMARKS } from './layout';
import { DOWNWIND_YAW } from './structures';

const GRASS_TUFTS = 3200;
const SHRUBS = 360;
const PINE_GROVES = 42;

/** A uniformly random point on the island disc. */
function anywhere(rng: Rng): { x: number; z: number } {
  const r = Math.sqrt(rng.next()) * 285;
  const a = rng.float(0, Math.PI * 2);
  return { x: Math.cos(a) * r, z: Math.sin(a) * r };
}

function grassy(b: MapBuilder, x: number, z: number): boolean {
  return b.terrain.surfaceAt(x, z) === 'grass' && b.ground(x, z) > 2.2;
}

function scatter(b: MapBuilder, rng: Rng, kind: 'grass' | 'shrub', count: number, clearance: number): void {
  for (let placed = 0, tries = 0; placed < count && tries < count * 4; tries++) {
    const { x, z } = anywhere(rng);
    if (!grassy(b, x, z) || !b.unobstructed(x, z, clearance)) continue;
    const yaw = DOWNWIND_YAW + rng.float(-0.35, 0.35);
    b.decorate(kind, x, b.ground(x, z), z, yaw, rng.float(0.7, 1.35));
    placed++;
  }
}

function pines(b: MapBuilder, rng: Rng): void {
  // Groves keep away from the landmarks, where sight lines are designed.
  const wild = (x: number, z: number) => LANDMARKS.every((l) => Math.hypot(x - l.x, z - l.z) > l.radius * 0.7);
  for (let groves = 0, tries = 0; groves < PINE_GROVES && tries < 600; tries++) {
    const centre = anywhere(rng);
    if (!wild(centre.x, centre.z) || !grassy(b, centre.x, centre.z)) continue;
    let planted = 0;
    const size = rng.int(2, 5);
    for (let i = 0; i < size * 3 && planted < size; i++) {
      const x = centre.x + rng.float(-7, 7);
      const z = centre.z + rng.float(-7, 7);
      if (!grassy(b, x, z) || b.terrain.normalAt(x, z).y < 0.9) continue;
      if (!b.unreserved(x, z, 2) || !b.unobstructed(x, z, 1.6)) continue;
      const y = b.ground(x, z);
      const scale = rng.float(0.8, 1.3);
      b.add(block(x, z, 0.22, 0.22, y - 0.4, y + 3.2 * scale, 0, MAT.trunk, { climbable: false }));
      b.decorate('pine', x, y, z, DOWNWIND_YAW + rng.float(-0.2, 0.2), scale);
      planted++;
    }
    if (planted > 0) groves++;
  }
}

export function buildVegetation(b: MapBuilder, rng: Rng): void {
  pines(b, rng);
  scatter(b, rng, 'grass', GRASS_TUFTS, 0.3);
  scatter(b, rng, 'shrub', SHRUBS, 0.9);
}
