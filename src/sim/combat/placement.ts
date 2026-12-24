/** Where a loot item can rest: on support, out of walls, on top of deep water. */
import { forwardXZ, type Vec3 } from '../../shared/math';
import type { World } from '../world/world';

const ITEM_RADIUS = 0.2;
/** Water deeper than this floats items at the surface so they stay reachable. */
const FLOAT_DEPTH = 0.3;

/** Height an item comes to rest at (x, z) when released from `fromY`. */
export function restingHeight(world: World, x: number, z: number, fromY: number): number {
  const ground = world.groundAt(x, z, fromY, ITEM_RADIUS).y;
  return ground < world.waterLevel - FLOAT_DEPTH ? world.waterLevel : ground;
}

/** Whether a small item resting at `p` would be inside a solid. */
export function isBuried(world: World, p: Vec3): boolean {
  const hit = world.overlapCylinder(p.x, p.z, p.y + 0.15, p.y + 0.45, ITEM_RADIUS);
  return hit !== null && hit !== 'terrain';
}

/**
 * A resting spot at (x, z) reachable from `origin` (feet level): null if it is
 * inside geometry, behind a wall, or over a drop of more than `maxDrop`.
 */
export function itemSpot(world: World, origin: Vec3, x: number, z: number, maxDrop = 1.2): Vec3 | null {
  const y = restingHeight(world, x, z, origin.y + 0.8);
  if (y < origin.y - maxDrop) return null;
  const spot = { x, y, z };
  if (isBuried(world, spot)) return null;
  const from = { x: origin.x, y: origin.y + 1, z: origin.z };
  if (!world.segmentClear(from, { x, y: y + 0.3, z }, 'solid')) return null;
  return spot;
}

/**
 * A spot about `radius` from `origin` toward `yaw`, trying other directions and a
 * shorter distance before falling back to the origin itself.
 */
export function scatterSpot(world: World, origin: Vec3, yaw: number, radius: number): Vec3 {
  for (const r of [radius, radius * 0.55]) {
    for (const turn of [0, 0.8, -0.8, 1.6, -1.6, 2.4, -2.4, Math.PI]) {
      const f = forwardXZ(yaw + turn);
      const spot = itemSpot(world, origin, origin.x + f.x * r, origin.z + f.z * r);
      if (spot) return spot;
    }
  }
  return { x: origin.x, y: restingHeight(world, origin.x, origin.z, origin.y + 0.8), z: origin.z };
}

/**
 * The free resting spot closest to (x, z), spiralling outwards. Used for
 * authored positions that may overlap geometry.
 */
export function openSpot(world: World, x: number, z: number, fromY: number): Vec3 {
  for (const r of [0, 0.6, 1.2, 2, 3, 4.5, 6]) {
    const steps = r === 0 ? 1 : 8;
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const px = x + Math.cos(a) * r;
      const pz = z + Math.sin(a) * r;
      const spot = { x: px, y: restingHeight(world, px, pz, fromY), z: pz };
      if (!isBuried(world, spot)) return spot;
    }
  }
  return { x, y: restingHeight(world, x, z, fromY), z };
}
