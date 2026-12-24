/**
 * Geometric checks for whether a body can get from one spot to another. They
 * follow the shared movement rules: ledges up to the step height are walked
 * over, higher ones are climbed or vaulted, and the capsule must fit.
 */
import { MOVEMENT } from '../tuning';
import { bottomAtLocal, toLocalX, toLocalZ, topAtLocal, type Collider } from '../world/collider';
import type { Terrain } from '../world/terrain';

/** The colliders near a point plus the world facts the checks need. */
export interface ProbeSpace {
  readonly terrain: Terrain;
  readonly waterLevel: number;
  /** Permanent routes only stand on terrain and static geometry. */
  readonly permanent: boolean;
  listAt(x: number, z: number): readonly Collider[] | undefined;
  /** Whether the terrain around (x, z) has a face too steep to walk on anywhere. */
  rough(x: number, z: number): boolean;
}

/** The movement controller pushes bodies out to their full radius. */
export const BODY_RADIUS = MOVEMENT.radius - 0.005;
/** How close to a footprint a point must be to stand on it. */
const STAND_REACH = 0.12;
/**
 * How far out walking finds footing. A little short of the controller's ground
 * query (radius * 0.8), so that routes keep a margin from edges and corner gaps.
 */
const FOOT_REACH = MOVEMENT.radius * 0.65;
/** Footprint tolerance for "directly above or below this point". */
const CONTAIN = 0.02;
/** Float32 terrain samples and collider tops this close are the same height. */
const LEVEL_WITH = 1e-3;
const HEIGHT_TOLERANCE = 0.35;
export const MAX_SLOPE = Math.tan((MOVEMENT.maxWalkSlopeDeg * Math.PI) / 180);
/** Sample spacing along a segment; thin walls and stair risers cannot slip between samples. */
const WALK_STEP = 0.2;
const CLIMB_STEP = 0.25;
const UNEVEN_MARGIN = 0.025;
/** How closely (cosine) a walk must follow the fall line to cross steep ground. */
const ALIGNED = 0.9;
/** A slide matters when the ground this far downhill is at least this much lower. */
const SLIDE_LOOK = 0.5;
const SLIDE_FALL = 0.4;
/** How far to either side of a walked line the ground must also be safe. */
const SLIDE_MARGIN = 0.25;
/** How far below its target height a walk may end (uneven ground). */
const END_SHORTFALL = 0.2;
/** Resolution and footprint tolerance for finding the face and depth of a ledge. */
const FACE_STEP = 0.08;
const FACE_REACH = 0.06;
/** Sample distance of the terrain gradient, as the movement controller measures it. */
const SLOPE_EPS = 0.02;
/** Kept below the reach limit so a climb does not fail on a few centimetres. */
const CLIMB_MARGIN = 0.04;
const VAULT_STEP = 0.2;
/** The controller only grabs ledges from a swim if they rise above this depth. */
export const LEDGE_GRAB_DEPTH = 0.2;

/** Closest footprint point (local space) found by the last `footprintDistSq`. */
const near = { x: 0, z: 0 };

function footprintDistSq(c: Collider, x: number, z: number): number {
  const lx = toLocalX(c, x, z);
  const lz = toLocalZ(c, x, z);
  near.x = Math.max(-c.def.hx, Math.min(c.def.hx, lx));
  near.z = Math.max(-c.def.hz, Math.min(c.def.hz, lz));
  const dx = lx - near.x;
  const dz = lz - near.z;
  return dx * dx + dz * dz;
}

function outsideBox(c: Collider, x: number, z: number, r: number): boolean {
  return x < c.minX - r || x > c.maxX + r || z < c.minZ - r || z > c.maxZ + r;
}

/** Whether any solid within `radius` of (x, z) occupies part of the height range (lo, hi). */
export function overlaps(
  list: readonly Collider[] | undefined,
  x: number,
  z: number,
  lo: number,
  hi: number,
  radius: number,
  ignore: Collider | null = null,
): boolean {
  if (!list) return false;
  const r2 = radius * radius;
  for (let i = 0; i < list.length; i++) {
    const c = list[i]!;
    if (c === ignore || c.minY >= hi || c.maxY <= lo || outsideBox(c, x, z, radius)) continue;
    if (footprintDistSq(c, x, z) > r2) continue;
    if (topAtLocal(c, near.x, near.z) > lo + 1e-4 && bottomAtLocal(c, near.x, near.z) < hi - 1e-4) return true;
  }
  return false;
}

/** Highest top of an obstacle at (x, z) in the height range; Infinity if it cannot be climbed. */
function obstacleTop(list: readonly Collider[] | undefined, x: number, z: number, lo: number, hi: number): number {
  let top = -Infinity;
  if (!list) return top;
  const r = VAULT_STEP / 2;
  for (let i = 0; i < list.length; i++) {
    const c = list[i]!;
    if (c.minY >= hi || c.maxY <= lo || outsideBox(c, x, z, r)) continue;
    if (footprintDistSq(c, x, z) > r * r) continue;
    const t = topAtLocal(c, near.x, near.z);
    if (t > lo && bottomAtLocal(c, near.x, near.z) < hi) top = Math.max(top, c.climbable ? t : Infinity);
  }
  return top;
}

export class Probe {
  /** Set by the last walk or swim: somewhere along it only a crouched body fits. */
  crouch = false;
  /** Feet height where the last walk or swim ended. */
  endY = 0;
  /** Distance from the start to the face of the last ledge or obstacle accepted. */
  faceAt = 0;
  /** Collider the last `support` query stands on (null for terrain). */
  private ground: Collider | null = null;

  constructor(readonly space: ProbeSpace) {}

  /** Highest standable surface at (x, z) no higher than `maxY`; terrain always counts. */
  support(x: number, z: number, maxY: number, list = this.space.listAt(x, z), reach = STAND_REACH): number {
    let y = this.space.terrain.heightAt(x, z);
    this.ground = null;
    if (!list) return y;
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      if (c.maxY < y - LEVEL_WITH || (this.space.permanent && c.owner.kind !== 'static')) continue;
      if (outsideBox(c, x, z, reach) || footprintDistSq(c, x, z) > reach * reach) continue;
      const top = topAtLocal(c, near.x, near.z);
      // A deck level with the ground counts as the footing: it cannot be slid off.
      if (top <= maxY + 1e-4 && top >= y - LEVEL_WITH) {
        y = Math.max(y, top);
        this.ground = c;
      }
    }
    return y;
  }

  /**
   * Whether the terrain here is too steep to stand on: a body slides off. On a
   * crease (heightfield samples are) the gentler side of each axis counts.
   */
  steep(x: number, z: number): boolean {
    const t = this.space.terrain;
    const e = SLOPE_EPS;
    const h = t.heightAt(x, z);
    const gx = Math.min(Math.abs(t.heightAt(x + e, z) - h), Math.abs(h - t.heightAt(x - e, z)));
    const gz = Math.min(Math.abs(t.heightAt(x, z + e) - h), Math.abs(h - t.heightAt(x, z - e)));
    return gx * gx + gz * gz > (e * MAX_SLOPE) ** 2;
  }

  /** Whether bare terrain here is no place to stand: too steep, or the edge of a fall. */
  unfooted(x: number, z: number): boolean {
    return this.space.rough(x, z) && (this.steep(x, z) || this.deflects(x, z, 0, 0));
  }

  /** `deflects` here or a little to either side: walkers never track a line exactly. */
  private slips(x: number, z: number, ux: number, uz: number): boolean {
    const sx = -uz * SLIDE_MARGIN;
    const sz = ux * SLIDE_MARGIN;
    return this.deflects(x, z, ux, uz) || this.deflects(x + sx, z + sz, ux, uz) || this.deflects(x - sx, z - sz, ux, uz);
  }

  /**
   * Whether the slope here would push a walker heading along (ux, uz) off line
   * and downhill: too steep to hold, not straight down the way it is going, and
   * with a fall beside it. On a crease the steeper side counts.
   */
  private deflects(x: number, z: number, ux: number, uz: number): boolean {
    const t = this.space.terrain;
    const e = SLOPE_EPS;
    const h = t.heightAt(x, z);
    const steeper = (a: number, b: number) => (Math.abs(a) > Math.abs(b) ? a : b) / e;
    const gx = steeper(t.heightAt(x + e, z) - h, h - t.heightAt(x - e, z));
    const gz = steeper(t.heightAt(x, z + e) - h, h - t.heightAt(x, z - e));
    const tan = Math.hypot(gx, gz);
    if (tan <= MAX_SLOPE || -(gx * ux + gz * uz) / tan >= ALIGNED) return false;
    return h - t.heightAt(x - (gx / tan) * SLIDE_LOOK, z - (gz / tan) * SLIDE_LOOK) > SLIDE_FALL;
  }

  private uneven(x: number, z: number): boolean {
    const t = this.space.terrain;
    const h = t.heightAt(x, z);
    return Math.abs(t.heightAt(x + 0.2, z) - h) + Math.abs(t.heightAt(x, z + 0.2) - h) > UNEVEN_MARGIN / 2;
  }

  /** Whether a body of `height` with feet at `y` is clear of solids (step-high ledges ignored). */
  fits(x: number, z: number, y: number, height: number = MOVEMENT.crouchHeight, list = this.space.listAt(x, z)): boolean {
    return !overlaps(list, x, z, y + MOVEMENT.stepHeight, y + height, BODY_RADIUS);
  }

  /**
   * Whether feet can walk in a straight line from a to b, following the ground
   * over slopes, stairs and small ledges. Pass NaN as `by` to accept any end height.
   */
  walk(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    return this.follow(ax, ay, az, bx, by, bz, -Infinity);
  }

  /** The same for swimming: feet never sink below floating depth. */
  swim(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const float = this.space.waterLevel - MOVEMENT.swimFloatDepth;
    return this.follow(ax, Math.max(ay, float), az, bx, Math.max(by, float), bz, float);
  }

  /**
   * Replays the controller's order of events: the body is pushed out by whatever
   * rises more than a step above its current footing, and only then looks for
   * footing, which it finds on ledges closer than its radius.
   */
  private follow(ax: number, ay: number, az: number, bx: number, by: number, bz: number, floatFeet: number): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    const n = Math.max(1, Math.ceil(len / WALK_STEP));
    const swimming = floatFeet > -Infinity;
    const deep = this.space.waterLevel - MOVEMENT.swimDepth;
    const floatingHead = swimming ? this.space.waterLevel + MOVEMENT.standHeight - MOVEMENT.swimFloatDepth : -Infinity;
    const rise = (len / n) * MAX_SLOPE + 0.02;
    let y = ay;
    // Whether the last footing was bare terrain.
    let bare = Math.abs(ay - this.space.terrain.heightAt(ax, az)) < 0.01;
    this.crouch = false;
    for (let k = 1; k <= n; k++) {
      const x = ax + (dx * k) / n;
      const z = az + (dz * k) / n;
      const list = this.space.listAt(x, z);
      const knee = y + MOVEMENT.stepHeight;
      // One look up to standing height settles most samples.
      const near =
        list !== undefined &&
        overlaps(list, x, z, knee - UNEVEN_MARGIN, Math.max(y + MOVEMENT.standHeight, floatingHead), BODY_RADIUS);
      if (near) {
        const head = Math.max(y + MOVEMENT.crouchHeight, floatingHead);
        const last = (k - 1) / n;
        // A ledge right at the step limit is a coin toss from uneven ground.
        if (
          overlaps(list, x, z, knee - UNEVEN_MARGIN, head, BODY_RADIUS) &&
          (overlaps(list, x, z, knee, head, BODY_RADIUS) || (bare && this.uneven(ax + dx * last, az + dz * last)))
        ) {
          return false;
        }
      }
      const ground = this.support(x, z, y + MOVEMENT.stepHeight, list, FOOT_REACH);
      bare = this.ground === null;
      if (!swimming && ground < deep) return false;
      const next = Math.max(ground, floatFeet);
      // Terrain may rise continuously; flat tops only as high as a step.
      const sloped = this.ground === null || this.ground.def.shape !== 'box';
      if (next - y > (sloped ? rise : MOVEMENT.stepHeight + 1e-3)) return false;
      // Stepping off a low bank into water is harmless however steep it is underneath.
      const splash = swimming && y <= this.space.waterLevel + MOVEMENT.stepHeight;
      if (!splash && y - next > Math.max(rise, MOVEMENT.groundSnap)) return false;
      // A steep face cannot be climbed, and crossing one on foot slides the body off.
      if (bare && this.space.rough(x, z)) {
        if ((swimming ? next > y : next >= y) && this.steep(x, z)) return false;
        // A swimmer only meets a face when it lifts the body.
        if ((!swimming || next > y) && this.slips(x, z, dx / len, dz / len)) return false;
      }
      if (list && (near || Math.abs(next - y) > 1e-3)) {
        const clear = next + MOVEMENT.stepHeight;
        // A step up is refused if anything taller would then crowd the body.
        if (next > y + 1e-3 && overlaps(list, x, z, clear + 0.02, next + MOVEMENT.crouchHeight, BODY_RADIUS)) return false;
        if (!this.crouch && !swimming && overlaps(list, x, z, clear, next + MOVEMENT.standHeight, BODY_RADIUS)) this.crouch = true;
      }
      y = next;
    }
    this.endY = y;
    // Footing may rest on a ledge beside the end point, but falling short of it is a miss.
    return Number.isNaN(by) || (y - by <= MOVEMENT.stepHeight + 0.02 && by - y <= END_SHORTFALL);
  }

  /**
   * Whether the ledge at b can be climbed from a: a clear approach, nothing
   * overhead and room on top. `fromWater` climbs out of a swim, which also
   * works on terrain banks.
   */
  mantle(ax: number, ay: number, az: number, bx: number, by: number, bz: number, fromWater: boolean): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / CLIMB_STEP));
    const feet = fromWater ? this.space.waterLevel - MOVEMENT.swimFloatDepth : ay;

    // A surface overhead is a ceiling, not a ledge.
    if (overlaps(this.space.listAt(ax, az), ax, az, feet + MOVEMENT.crouchHeight, by + 0.1, CONTAIN)) return false;

    // Walk up to the face: no reaching across a gap, and no second ledge on the way.
    let floor = feet;
    let face = -1;
    // A swimmer can be held up by a steep submerged bank, and only reaches for
    // what stands out near the surface.
    let wall = -1;
    let riser = -1;
    for (let k = 0; k <= n && face < 0; k++) {
      const x = ax + (dx * k) / n;
      const z = az + (dz * k) / n;
      const ground = this.support(x, z, by + 0.2);
      if (fromWater) {
        if (wall < 0 && this.ground === null && ground > feet + MOVEMENT.stepHeight && this.steep(x, z)) wall = k;
        if (riser < 0 && ground > this.space.waterLevel - LEDGE_GRAB_DEPTH) riser = k;
      }
      if (ground >= by - HEIGHT_TOLERANCE) face = k;
      else if (!fromWater) {
        if (ground < floor - MOVEMENT.groundSnap || ground > floor + MOVEMENT.stepHeight) return false;
        floor = ground;
      }
    }
    if (face < 0) return false;
    if (wall >= 0 && riser >= 0 && ((riser - wall) * Math.hypot(dx, dz)) / n > MOVEMENT.mantleReach - 0.2) return false;
    const ledge = this.ground;
    if (ledge ? !ledge.climbable : !fromWater) return false;
    if (!fromWater) {
      // Reach is measured from the floor at the face, which a slope may have lowered.
      if (by - floor > MOVEMENT.mantleMaxHeight - CLIMB_MARGIN) return false;
      if (by - floor <= MOVEMENT.vaultMaxHeight && this.vaultsOver(ax, az, bx, by, bz, floor)) return false;
    }

    const knee = by + MOVEMENT.stepHeight;
    const head = by + MOVEMENT.crouchHeight;
    for (let k = 0; k <= n; k++) {
      const x = ax + (dx * k) / n;
      const z = az + (dz * k) / n;
      const list = this.space.listAt(x, z);
      if (overlaps(list, x, z, knee, head, BODY_RADIUS)) return false;
      if (k >= face) {
        if (this.support(x, z, by + 0.2, list) < by - HEIGHT_TOLERANCE) return false;
      } else if (
        // A door frame beside the approach, or a ceiling between the climber and the ledge.
        (!fromWater && overlaps(list, x, z, feet + MOVEMENT.stepHeight, feet + MOVEMENT.crouchHeight, BODY_RADIUS, ledge)) ||
        overlaps(list, x, z, feet + MOVEMENT.crouchHeight, by + 0.1, CONTAIN)
      ) {
        return false;
      }
    }
    this.faceAt = this.faceDistance(ax, az, bx, by, bz);
    return true;
  }

  /** How far along a -> b the ledge with its top at `top` begins. */
  private faceDistance(ax: number, az: number, bx: number, top: number, bz: number): number {
    const len = Math.hypot(bx - ax, bz - az);
    let s = 0;
    while (s < len && this.support(ax + ((bx - ax) / len) * s, az + ((bz - az) / len) * s, top + 0.2) < top - HEIGHT_TOLERANCE) {
      s += FACE_STEP;
    }
    return s;
  }

  /**
   * A low ledge that is also narrow, with a lower far side, gets vaulted by the
   * movement controller instead of climbed onto.
   */
  private vaultsOver(ax: number, az: number, bx: number, top: number, bz: number, floor: number): boolean {
    const len = Math.hypot(bx - ax, bz - az);
    const ux = (bx - ax) / len;
    const uz = (bz - az) / len;
    const face = this.faceDistance(ax, az, bx, top, bz);
    for (let s = face + FACE_STEP; s <= face + MOVEMENT.vaultMaxDepth + FACE_STEP; s += FACE_STEP) {
      const x = ax + ux * s;
      const z = az + uz * s;
      const list = this.space.listAt(x, z);
      if (overlaps(list, x, z, top + MOVEMENT.stepHeight, top + MOVEMENT.vaultClearHeight, FACE_REACH)) return false;
      if (this.space.terrain.heightAt(x, z) >= top - 0.25 || overlaps(list, x, z, top - 0.25, top - 0.05, FACE_REACH)) continue;
      // The far edge: is there room to come down beyond it?
      const land = s + MOVEMENT.radius + 0.1;
      const lx = ax + ux * land;
      const lz = az + uz * land;
      const ground = this.support(lx, lz, top - 0.25);
      const y = ground >= floor - MOVEMENT.vaultMaxDrop ? ground : floor;
      return ground <= top - 0.25 && this.fits(lx, lz, y);
    }
    return false;
  }

  /**
   * Whether walking from a toward b falls off an edge and lands at height `by`
   * without hitting anything. The floor at `by` must reach from the edge to
   * beyond b (unless it is water): a falling body cannot aim for a small perch.
   */
  drop(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    const n = Math.max(1, Math.ceil(len / CLIMB_STEP));
    const water = by <= this.space.waterLevel && this.space.terrain.heightAt(bx, bz) < by - MOVEMENT.swimDepth + 0.01;
    // How far a body running off the edge carries before it lands.
    const flight = MOVEMENT.runSpeed * Math.sqrt((2 * Math.max(0, ay - by)) / MOVEMENT.gravity);
    let last = n;
    let falling = false;
    for (let k = 1; k <= last; k++) {
      const x = ax + (dx * k) / n;
      const z = az + (dz * k) / n;
      const list = this.space.listAt(x, z);
      if (!falling) {
        if (k === n + 1) return false;
        if (this.support(x, z, ay + MOVEMENT.stepHeight, list, FOOT_REACH) < ay - MOVEMENT.groundSnap) {
          falling = true;
          // The floor must go on under the whole flight, not just at b.
          if (!water) last = Math.max(n, k + Math.ceil((flight * n) / len));
        } else if (!this.fits(x, z, ay, MOVEMENT.crouchHeight, list)) return false;
      }
      if (!falling) continue;
      if (k <= n && overlaps(list, x, z, by + MOVEMENT.stepHeight, ay + MOVEMENT.crouchHeight, CONTAIN)) return false;
      // Something solid past the landing stops the body short.
      if (k > n && overlaps(list, x, z, by + MOVEMENT.stepHeight, by + MOVEMENT.crouchHeight, BODY_RADIUS)) break;
      if (water) continue;
      if (this.support(x, z, by + MOVEMENT.stepHeight, list) < by - MOVEMENT.stepHeight) return false;
      // Brushing a face that slopes off sideways would carry the body elsewhere.
      const face = this.space.terrain.heightAt(x, z) > by + MOVEMENT.stepHeight;
      if (face && this.space.rough(x, z) && this.deflects(x, z, dx / len, dz / len)) return false;
    }
    return falling;
  }

  /** Whether exactly one low, thin, climbable obstacle between a and b can be vaulted. */
  vault(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    const n = Math.max(1, Math.ceil(len / VAULT_STEP));
    const spacing = len / n;
    let first = -1;
    let last = -1;
    let top = ay;
    for (let k = 0; k <= n; k++) {
      const x = ax + (dx * k) / n;
      const z = az + (dz * k) / n;
      const h = obstacleTop(this.space.listAt(x, z), x, z, ay + MOVEMENT.stepHeight, ay + 1);
      if (h === -Infinity) continue;
      if (first >= 0 && last !== k - 1) return false;
      if (first < 0) first = k;
      last = k;
      top = Math.max(top, h);
    }
    if (first <= 0 || last >= n || top - ay > MOVEMENT.vaultMaxHeight) return false;
    if ((last - first) * spacing > MOVEMENT.vaultMaxDepth + 0.1) return false;
    const from = first * spacing - MOVEMENT.radius;
    const to = last * spacing + MOVEMENT.radius;
    for (let k = 0; k <= n; k++) {
      const x = ax + (dx * k) / n;
      const z = az + (dz * k) / n;
      const d = k * spacing;
      const list = this.space.listAt(x, z);
      if (d >= from && d <= to) {
        if (overlaps(list, x, z, top + 0.05, top + MOVEMENT.vaultClearHeight, BODY_RADIUS)) return false;
      } else if (d < from) {
        if (!this.fits(x, z, ay, MOVEMENT.crouchHeight, list)) return false;
      } else if (!this.fits(x, z, by, MOVEMENT.crouchHeight, list) || this.support(x, z, by + MOVEMENT.stepHeight, list) < by - 0.5) {
        return false;
      }
    }
    this.faceAt = first * spacing;
    return true;
  }
}
