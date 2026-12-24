/** Reading the ground around a bot: safe steps and cover, from world geometry alone. */
import { v3, type Vec3 } from '../shared/math';
import type { Sim } from '../sim/sim';
import { MOVEMENT } from '../sim/tuning';
import type { Arena } from './frame';

/** A dry floor at (x, z) a body fits on, near height `fromY`; null over water, drops or the map edge. */
export function footing(sim: Sim, x: number, z: number, fromY: number): Vec3 | null {
  const world = sim.world;
  const edge = world.terrain.half - 2;
  if (Math.abs(x) > edge || Math.abs(z) > edge) return null;
  const y = world.groundAt(x, z, fromY + MOVEMENT.mantleMaxHeight, MOVEMENT.radius).y;
  if (y < world.waterLevel - MOVEMENT.wadeDepth || y < fromY - 3) return null;
  if (world.ceilingAt(x, z, y + 0.1, MOVEMENT.radius) < y + MOVEMENT.crouchHeight) return null;
  return v3(x, y, z);
}

/** The floor at (x, z) seen from above: ground, deck or roof. */
const floorAt = (sim: Sim, x: number, z: number, maxY = 80): number => sim.world.groundAt(x, z, maxY, MOVEMENT.radius).y;

/** Heights above the feet at which the way ahead must be open. */
const BODY = [0.9, MOVEMENT.standHeight - 0.15] as const;

/** Whether heading that way for a moment keeps the feet on open, safe ground. */
export function canStep(sim: Sim, pos: Vec3, dx: number, dz: number, reach = 1.3): boolean {
  const length = Math.hypot(dx, dz);
  if (length < 1e-6) return true;
  const ux = dx / length;
  const uz = dz / length;
  const world = sim.world;
  const y = world.groundAt(pos.x + ux * reach, pos.z + uz * reach, pos.y + MOVEMENT.stepHeight, MOVEMENT.radius).y;
  if (y < pos.y - 2 || y < world.waterLevel - MOVEMENT.swimDepth) return false;
  // Chest and head: a ramp's slab can bar the head while leaving the chest a clear line.
  return BODY.every((h) => world.raycast(v3(pos.x, pos.y + h, pos.z), v3(ux, 0, uz), reach, 'solid') === null);
}

/** The wanted direction, bent around anything that makes it unsafe; null when boxed in. */
export function steer(sim: Sim, pos: Vec3, dx: number, dz: number): { x: number; z: number } | null {
  const length = Math.hypot(dx, dz);
  if (length < 1e-6) return null;
  const base = Math.atan2(dz, dx);
  for (const turn of [0, 0.7, -0.7, 1.4, -1.4]) {
    const x = Math.cos(base + turn);
    const z = Math.sin(base + turn);
    if (canStep(sim, pos, x, z)) return { x, z };
  }
  return null;
}

/** `point` pulled inside the arena, if there is one. */
export function inArena(arena: Arena | null, point: Vec3): Vec3 {
  if (!arena) return point;
  const dx = point.x - arena.x;
  const dz = point.z - arena.z;
  const d = Math.hypot(dx, dz);
  const limit = arena.radius - 1.5;
  return d <= limit ? point : v3(arena.x + (dx / d) * limit, point.y, arena.z + (dz / d) * limit);
}

/** Whether a straight walk between two floors has nothing in the way and no trench. */
function clearWalk(sim: Sim, from: Vec3, to: Vec3): boolean {
  if (!BODY.every((h) => sim.world.segmentClear(v3(from.x, from.y + h, from.z), v3(to.x, to.y + h, to.z), 'solid'))) return false;
  return noDrop(sim, from, to);
}

/** No ravine or cliff lies on the straight line between two spots. */
export function noDrop(sim: Sim, from: Vec3, to: Vec3): boolean {
  for (const t of [0.25, 0.5, 0.75]) {
    const level = from.y + (to.y - from.y) * t;
    const y = floorAt(sim, from.x + (to.x - from.x) * t, from.z + (to.z - from.z) * t, level + MOVEMENT.stepHeight);
    if (y < level - 1.5) return false;
  }
  return true;
}

/** Whether a bullet from `threatEye` could reach someone crouched at `spot`. */
export function exposed(sim: Sim, spot: Vec3, threatEye: Vec3): boolean {
  return (
    sim.world.segmentClear(threatEye, v3(spot.x, spot.y + MOVEMENT.crouchHeight - 0.18, spot.z), 'shots') ||
    sim.world.segmentClear(threatEye, v3(spot.x, spot.y + 0.7, spot.z), 'shots')
  );
}

/** Angles tried around the bot, away from the threat first. */
const TURNS = [Math.PI, 2.4, -2.4, 1.6, -1.6, 0.8, -0.8] as const;

/** A nearby spot hidden from `threatEye` that can be walked to in a straight line. */
export function findCover(sim: Sim, from: Vec3, threatEye: Vec3, arena: Arena | null = null): Vec3 | null {
  const toThreat = Math.atan2(threatEye.z - from.z, threatEye.x - from.x);
  for (const radius of [2, 4, 6.5, 9.5]) {
    for (const turn of TURNS) {
      const angle = toThreat + turn;
      const spot = footing(sim, from.x + Math.cos(angle) * radius, from.z + Math.sin(angle) * radius, from.y);
      if (spot && inArena(arena, spot) === spot && !exposed(sim, spot, threatEye) && clearWalk(sim, from, spot)) return spot;
    }
  }
  return null;
}
