/** Pure footprint tests used by tower falls, rubble and relocation. */
import { clamp, lerp3, type Vec3 } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import { bottomAtLocal, toLocalX, toLocalZ, topAtLocal, toWorld, type Collider } from '../world/collider';

/** Even-odd test of a ground point against a polygon. */
export function pointInPolygon(x: number, z: number, polygon: readonly { x: number; z: number }[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.z > z !== b.z > z && x < ((b.x - a.x) * (z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

export interface PathPoint {
  point: Vec3;
  /** Unit ground direction of the path at that point. */
  dirX: number;
  dirZ: number;
}

/** Nearest point of a polyline to (x, z), measured on the ground plane. */
export function closestOnPath(path: readonly Vec3[], x: number, z: number): PathPoint | null {
  let best: PathPoint | null = null;
  let bestDistance = Infinity;
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i]!;
    const b = path[i + 1]!;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const length2 = dx * dx + dz * dz;
    const t = length2 > 1e-9 ? clamp(((x - a.x) * dx + (z - a.z) * dz) / length2, 0, 1) : 0;
    const point = lerp3(a, b, t);
    const distance = Math.hypot(x - point.x, z - point.z);
    if (distance < bestDistance) {
      const length = Math.sqrt(length2) || 1;
      bestDistance = distance;
      best = { point, dirX: dx / length, dirZ: dz / length };
    }
  }
  return best;
}

/** Points spaced at most `spacing` apart along a polyline, ends included. */
export function samplePath(path: readonly Vec3[], spacing: number): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i]!;
    const b = path[i + 1]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / spacing));
    for (let s = 0; s < steps; s++) out.push(lerp3(a, b, s / steps));
  }
  const last = path[path.length - 1];
  if (last) out.push({ ...last });
  return out;
}

export function containsXZ(c: Collider, x: number, z: number): boolean {
  return Math.abs(toLocalX(c, x, z)) <= c.def.hx && Math.abs(toLocalZ(c, x, z)) <= c.def.hz;
}

/** Highest top surface among `solids` whose footprint contains (x, z), or null. */
export function topAt(solids: readonly Collider[], x: number, z: number): number | null {
  let best: number | null = null;
  for (const c of solids) {
    if (!c.solid || !containsXZ(c, x, z)) continue;
    const top = topAtLocal(c, toLocalX(c, x, z), toLocalZ(c, x, z));
    if (best === null || top > best) best = top;
  }
  return best;
}

/** Whether a vertical cylinder spanning [y0, y1] intersects any of `solids`. */
export function overlapsCylinder(
  solids: readonly Collider[],
  x: number,
  z: number,
  y0: number,
  y1: number,
  radius: number,
): boolean {
  const reach = radius - 0.02;
  return solids.some((c) => {
    if (!c.solid) return false;
    const lx = toLocalX(c, x, z);
    const lz = toLocalZ(c, x, z);
    const clx = clamp(lx, -c.def.hx, c.def.hx);
    const clz = clamp(lz, -c.def.hz, c.def.hz);
    if ((lx - clx) ** 2 + (lz - clz) ** 2 >= reach * reach) return false;
    return topAtLocal(c, clx, clz) > y0 + 0.02 && bottomAtLocal(c, clx, clz) < y1 - 0.02;
  });
}

const SAMPLE_SPACING = 0.35;

/** Evenly spaced coordinates across [-half, half], pulled just inside the edges. */
function across(half: number): number[] {
  const inner = Math.max(0, half - 0.02);
  const n = Math.max(1, Math.ceil((inner * 2) / SAMPLE_SPACING));
  return Array.from({ length: n + 1 }, (_, i) => -inner + (inner * 2 * i) / n);
}

/**
 * Whether `obstacle` gets in the way of walking on `deck`: it sticks up more
 * than a step above the surface and hangs below head height. Anything lower,
 * such as the edge of a roof the mast comes to rest against, can be walked over.
 */
export function blocksWalkway(obstacle: Collider, deck: readonly Collider[]): boolean {
  if (!obstacle.solid) return false;
  const near = deck.filter(
    (d) => d.solid && d.minX < obstacle.maxX && d.maxX > obstacle.minX && d.minZ < obstacle.maxZ && d.maxZ > obstacle.minZ,
  );
  if (near.length === 0) return false;
  for (const lx of across(obstacle.def.hx)) {
    for (const lz of across(obstacle.def.hz)) {
      const p = toWorld(obstacle, lx, lz);
      const surface = topAt(near, p.x, p.z);
      if (surface === null) continue;
      const protrudes = topAtLocal(obstacle, lx, lz) > surface + MOVEMENT.stepHeight;
      if (protrudes && bottomAtLocal(obstacle, lx, lz) < surface + MOVEMENT.standHeight) return true;
    }
  }
  return false;
}
