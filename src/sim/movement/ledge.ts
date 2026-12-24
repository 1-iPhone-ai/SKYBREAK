/**
 * Finding something to vault or mantle: walk forward from the feet to a face too
 * tall to step onto, measure its top and depth, then check the landing space and
 * the whole path of the climb.
 */
import { clamp, dist, lerp, lerp3, v3, type Vec3 } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { MantleState } from '../types';
import { bottomAtLocal, toLocalX, toLocalZ, topAtLocal, type Collider } from '../world/collider';
import type { World } from '../world/world';
import { fitsAt, groundAt, TAN_MAX_WALK } from './physics';

/** The geometry of one climb. */
export type ClimbPath = Pick<MantleState, 'kind' | 'from' | 'over' | 'to'>;

export interface LedgePlan extends ClimbPath {
  ledgeId: number | null;
  endCrouched: boolean;
}

/** Height range above the feet that counts as climbable. */
export interface LedgeLimits {
  minRise: number;
  maxRise: number;
}

/** A solid vertical interval at one point; `sloped` surfaces can be walked up. */
interface Span {
  lo: number;
  hi: number;
  collider: Collider | null;
  sloped: boolean;
}

interface Face {
  /** Distance along the approach to the face. */
  s: number;
  span: Span;
  column: Span[];
}

const PROBE = 0.06;
const SCAN = 0.08;
const PATH_STEP = 0.1;
/** Longest run of a steep terrain face before it must level off. */
const MAX_LIP_RUN = 1.5;
/** Feet clearance over a lip. */
const LIP = 0.05;
/** A surface this far below the top no longer counts as the same ledge. */
const EDGE_DROP = 0.25;

const found: Collider[] = [];

/** Height of the body while it is climbing or vaulting. */
export function climbHeight(kind: MantleState['kind']): number {
  return kind === 'vault' ? MOVEMENT.vaultClearHeight : MOVEMENT.crouchHeight;
}

/** Share of the climb spent rising to the lip. */
const riseShare = (kind: MantleState['kind']) => (kind === 'vault' ? 0.5 : 0.65);

/** Where a climb is at progress `k` (0..1): mostly up first, then across and down. */
export function mantlePoint(path: ClimbPath, k: number): Vec3 {
  const { from, over, to } = path;
  const split = riseShare(path.kind);
  if (k < split) {
    const u = k / split;
    const early = 1 - (1 - u) ** 2;
    const late = u * u;
    // An overhanging lip (the high point lies behind us) is cleared by leaning out first.
    const leaning = (over.x - from.x) * (to.x - from.x) + (over.z - from.z) * (to.z - from.z) < 0;
    const p = lerp3(from, over, leaning ? early : late);
    p.y = lerp(from.y, over.y, leaning ? late : early);
    return p;
  }
  const u = (k - split) / (1 - split);
  const p = lerp3(over, to, 1 - (1 - u) ** 2);
  p.y = lerp(over.y, to.y, u * u);
  return p;
}

/** Solid spans within `reach` of a point, terrain included, ordered by their underside. */
function columnAt(world: World, x: number, z: number, reach = PROBE): Span[] {
  const spans: Span[] = [{ lo: -Infinity, hi: world.terrain.heightAt(x, z), collider: null, sloped: true }];
  for (const c of world.query(x - reach, z - reach, x + reach, z + reach, found)) {
    if (!c.solid) continue;
    const lx = toLocalX(c, x, z);
    const lz = toLocalZ(c, x, z);
    const cx = clamp(lx, -c.def.hx, c.def.hx);
    const cz = clamp(lz, -c.def.hz, c.def.hz);
    if (Math.hypot(lx - cx, lz - cz) > reach) continue;
    spans.push({ lo: bottomAtLocal(c, cx, cz), hi: topAtLocal(c, cx, cz), collider: c, sloped: c.def.shape !== 'box' });
  }
  return spans.sort((a, b) => a.lo - b.lo);
}

/** The first thing ahead that walking could not get past. */
function findFace(world: World, from: Vec3, dx: number, dz: number, limits: LedgeLimits): Face | null {
  // Whatever hangs over the climber is a ceiling, never a ledge ahead.
  const overhead = columnAt(world, from.x, from.z, 0)
    .filter((span) => span.lo >= from.y + MOVEMENT.stepHeight)
    .map((span) => span.collider);
  let floor = from.y;
  for (let s = SCAN; s <= MOVEMENT.mantleReach; s += SCAN) {
    const column = columnAt(world, from.x + dx * s, from.z + dz * s).filter((span) => !overhead.includes(span.collider));
    let support = -Infinity;
    for (const span of column) {
      const walkRise = span.sloped ? TAN_MAX_WALK * SCAN + 0.02 : limits.minRise;
      const rises = span.hi > floor + walkRise && span.hi > from.y + limits.minRise;
      if (!rises) support = Math.max(support, span.hi);
      else if (span.lo < floor + limits.maxRise) return { s, span, column };
    }
    // Follow slopes and steps upward or down a little, but never into a gap.
    if (support >= floor - MOVEMENT.groundSnap) floor = support;
  }
  return null;
}

/** Follows a steep face (cliff or ramp side) to where it levels off. */
function findLip(world: World, from: Vec3, dx: number, dz: number, face: Face): { s: number; top: number } | null {
  let s = face.s;
  let top = face.span.hi;
  while (s - face.s < MAX_LIP_RUN) {
    const column = columnAt(world, from.x + dx * (s + SCAN), from.z + dz * (s + SCAN));
    const next = column.find((span) => span.collider === face.span.collider);
    if (!next || next.hi - top <= TAN_MAX_WALK * SCAN + 0.02) return { s, top };
    s += SCAN;
    top = next.hi;
  }
  return null;
}

/** How far a ledge runs at its top height; Infinity if something taller is behind it. */
function ledgeDepth(world: World, from: Vec3, dx: number, dz: number, start: number, top: number): number {
  for (let s = start + SCAN; s <= start + MOVEMENT.vaultMaxDepth + SCAN; s += SCAN) {
    const column = columnAt(world, from.x + dx * s, from.z + dz * s);
    if (column.some((p) => p.hi > top + MOVEMENT.stepHeight && p.lo < top + MOVEMENT.vaultClearHeight)) return Infinity;
    if (!column.some((p) => p.hi > top - EDGE_DROP && p.lo < top - LIP)) return s - start;
  }
  return Infinity;
}

/**
 * Samples the climb exactly as it will be played, from progress `start` on.
 * `brushes` names colliders the body is allowed to brush past.
 */
export function pathClear(world: World, path: ClimbPath, brushes: (c: Collider) => boolean, start = 0): boolean {
  const { from, over, to } = path;
  const height = climbHeight(path.kind);
  const knee = from.y + MOVEMENT.stepHeight;
  // A wall segment alongside, rooted below the knee and no taller than the lip, is the same obstacle.
  const ignore = (c: Collider) => brushes(c) || (c.def.shape === 'box' && c.minY <= knee && c.maxY <= over.y);
  const settling = (1 + riseShare(path.kind)) / 2;
  const steps = Math.ceil((dist(from, over) + dist(over, to)) / PATH_STEP);
  for (let i = Math.ceil(start * steps); i <= steps; i++) {
    const p = mantlePoint(path, i / steps);
    // Near either end, things within a step of the floor there are not in the way.
    const floor = i / steps > settling ? to.y : from.y;
    const low = Math.max(p.y, floor + MOVEMENT.stepHeight);
    const hit = world.overlapCylinder(p.x, p.z, low, p.y + height, MOVEMENT.radius, ignore);
    if (hit !== null && hit !== 'terrain') return false;
    if (world.terrain.heightAt(p.x, p.z) > p.y + 0.1) return false;
  }
  return true;
}

/** Accepts a climb if the body fits at the end and all along the way. */
function checkClimb(world: World, path: ClimbPath, ledge: Collider | null, obstacle: ReadonlySet<Collider>): LedgePlan | null {
  const endCrouched = !fitsAt(world, path.to, MOVEMENT.standHeight);
  if (endCrouched && !fitsAt(world, path.to, MOVEMENT.crouchHeight)) return null;
  const clear = pathClear(world, path, (c) => obstacle.has(c));
  return clear ? { ...path, ledgeId: ledge ? ledge.id : null, endCrouched } : null;
}

export function planLedge(world: World, from: Vec3, dx: number, dz: number, limits: LedgeLimits): LedgePlan | null {
  const face = findFace(world, from, dx, dz, limits);
  if (!face) return null;

  let base = face.s;
  let top = face.span.hi;
  let ledge = face.span.collider;
  const stack: Collider[] = ledge ? [ledge] : [];
  if (face.span.sloped) {
    const lip = findLip(world, from, dx, dz, face);
    if (!lip) return null;
    base = lip.s;
    top = lip.top;
  } else {
    // Anything stacked too close to squeeze between (a window too small, say) is one obstacle.
    for (const span of face.column) {
      if (span.collider && span.hi > top && span.lo - top < MOVEMENT.vaultClearHeight) {
        top = span.hi;
        ledge = span.collider;
        stack.push(ledge);
      }
    }
  }
  const rise = top - from.y;
  if (rise <= limits.minRise || rise > limits.maxRise) return null;
  if (stack.some((c) => !c.climbable)) return null;

  const depth = face.span.sloped ? Infinity : ledgeDepth(world, from, dx, dz, base, top);
  const point = (s: number, y: number) => v3(from.x + dx * s, y, from.z + dz * s);
  // A lip jutting out above the climber must be gone around, not through.
  const jutting = face.span.lo >= from.y + MOVEMENT.stepHeight;
  const obstacle = new Set(jutting ? [] : stack);
  const overAt = (s: number, y: number) => point(jutting ? Math.min(0, base - SCAN - MOVEMENT.radius) : s, y);

  if (rise <= MOVEMENT.vaultMaxHeight && depth <= MOVEMENT.vaultMaxDepth) {
    const landing = point(base + depth + MOVEMENT.radius + 0.1, 0);
    const ground = groundAt(world, landing.x, landing.z, top - EDGE_DROP);
    if (ground.y <= top - EDGE_DROP) {
      // Over a deep far side, finish level with the take-off and fall from there.
      landing.y = ground.y >= from.y - MOVEMENT.vaultMaxDrop ? ground.y : from.y;
      const over = overAt(base + depth / 2, top + LIP);
      const vault = checkClimb(world, { kind: 'vault', from, over, to: landing }, ledge, obstacle);
      if (vault) return vault;
    }
  }

  // Climb on top: well inside a broad ledge, or balanced on a narrow one.
  const r = MOVEMENT.radius;
  const insets = depth >= 2 * r + 0.2 ? [r + 0.12, r + 0.02, r * 0.5] : [Math.max(0.05, depth / 2)];
  for (const inset of insets) {
    const to = point(base + inset, 0);
    to.y = groundAt(world, to.x, to.z, top + MOVEMENT.stepHeight).y;
    if (to.y < top - EDGE_DROP || to.y > top + MOVEMENT.stepHeight) continue;
    const over = overAt(base, Math.max(top, to.y) + LIP);
    const mantle = checkClimb(world, { kind: 'mantle', from, over, to }, ledge, obstacle);
    if (mantle) return mantle;
  }
  return null;
}
