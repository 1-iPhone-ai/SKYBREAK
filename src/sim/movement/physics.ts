/**
 * Kinematics shared by every movement state: capsule fit, substepped motion
 * against walls and unclimbable terrain, slopes and headroom.
 */
import { clamp, v3, type Vec3 } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { Actor } from '../types';
import type { GroundHit, World } from '../world/world';

/** Longest move between collision checks, well under the capsule radius. */
export const MAX_SUBSTEP = 0.15;
export const TAN_MAX_WALK = Math.tan((MOVEMENT.maxWalkSlopeDeg * Math.PI) / 180);
/** A push-out that moves this much further than the step itself is a teleport, not a slide. */
const PUSH_SLACK = 0.1;
/** Actors stay this far inside the terrain edge. */
export const MAP_MARGIN = 1;
/** Sample distance for the local terrain gradient: exact within a heightfield cell. */
const GRADIENT_EPS = 0.02;
/** Overhead contact this shallow is ignored, as World.overlapCylinder does. */
const SKIN = 0.02;

export function groundAt(world: World, x: number, z: number, maxY: number): GroundHit {
  return world.groundAt(x, z, maxY, MOVEMENT.radius);
}

/** Whether something solid other than terrain occupies the capsule between y0 and y1. */
function overlapping(world: World, x: number, z: number, y0: number, y1: number): boolean {
  const hit = world.overlapCylinder(x, z, y0, y1, MOVEMENT.radius);
  return hit !== null && hit !== 'terrain';
}

/**
 * Whether a capsule of `height` fits with its feet at `pos`. Anything no higher
 * than a step counts as floor, not as an obstruction.
 */
export function fitsAt(world: World, pos: Vec3, height: number): boolean {
  const floor = pos.y + MOVEMENT.stepHeight;
  return world.terrain.heightAt(pos.x, pos.z) <= floor && !overlapping(world, pos.x, pos.z, floor, pos.y + height);
}

function terrainGradient(world: World, x: number, z: number): { x: number; z: number } {
  const t = world.terrain;
  return {
    x: (t.heightAt(x + GRADIENT_EPS, z) - t.heightAt(x - GRADIENT_EPS, z)) / (2 * GRADIENT_EPS),
    z: (t.heightAt(x, z + GRADIENT_EPS) - t.heightAt(x, z - GRADIENT_EPS)) / (2 * GRADIENT_EPS),
  };
}

export interface Slope {
  /** Rise per metre along the uphill direction. */
  tan: number;
  ux: number;
  uz: number;
}

const FLAT: Readonly<Slope> = { tan: 0, ux: 0, uz: 0 };

/** Steepness of whatever holds the actor up: terrain or a ramp. */
export function supportSlope(world: World, ground: GroundHit, x: number, z: number): Slope {
  const collider = ground.collider;
  if (!collider) {
    const g = terrainGradient(world, x, z);
    const tan = Math.hypot(g.x, g.z);
    return tan > 1e-6 ? { tan, ux: g.x / tan, uz: g.z / tan } : FLAT;
  }
  const d = collider.def;
  if (d.shape !== 'ramp' || d.y0 === d.y1) return FLAT;
  const sign = Math.sign(d.y1 - d.y0);
  return { tan: Math.abs(d.y1 - d.y0) / (2 * d.hz), ux: collider.sin * sign, uz: collider.cos * sign };
}

/** Free space above the actor's head. */
export function headroom(world: World, actor: Actor): number {
  const head = actor.pos.y + actor.height;
  return world.ceilingAt(actor.pos.x, actor.pos.z, head - 0.1, MOVEMENT.radius) - head;
}

/** Height above whatever would catch a fall: floor, roof or water. */
export function heightAboveGround(world: World, pos: Vec3): number {
  return pos.y - Math.max(groundAt(world, pos.x, pos.z, pos.y).y, world.waterLevel);
}

export interface Normal {
  x: number;
  z: number;
}

/** The uphill direction if moving to (x, z) would climb terrain that cannot be climbed. */
function terrainWall(world: World, from: Vec3, x: number, z: number, stepUp: number): { ux: number; uz: number } | null {
  const rise = world.terrain.heightAt(x, z) - from.y;
  if (rise <= 1e-3) return null;
  const g = terrainGradient(world, x, z);
  const tan = Math.hypot(g.x, g.z);
  if (tan <= TAN_MAX_WALK && rise <= MOVEMENT.stepHeight) return null;
  const run = Math.hypot(x - from.x, z - from.z);
  if (rise <= stepUp && rise <= TAN_MAX_WALK * run + 1e-3) return null;
  if (tan > 1e-6) return { ux: g.x / tan, uz: g.z / tan };
  return run > 0 ? { ux: (x - from.x) / run, uz: (z - from.z) / run } : null;
}

/** Stops at the map edge without yanking back anyone who starts outside it. */
function keepInside(next: number, previous: number, limit: number): number {
  const bound = Math.max(limit, Math.abs(previous));
  return clamp(next, -bound, bound);
}

/**
 * Moves the actor horizontally by one substep. Obstacles no higher than
 * `stepUp` above the feet are passed over. Returns the contact normal if
 * something got in the way.
 */
export function moveStep(world: World, actor: Actor, dx: number, dz: number, stepUp: number): Normal | null {
  const pos = actor.pos;
  let contact: Normal | null = null;
  const wall = terrainWall(world, pos, pos.x + dx, pos.z + dz, stepUp);
  if (wall) {
    // Keep only the part of the motion that runs along the slope.
    const into = dx * wall.ux + dz * wall.uz;
    if (into > 0) {
      dx -= wall.ux * into;
      dz -= wall.uz * into;
    }
    if (terrainWall(world, pos, pos.x + dx, pos.z + dz, stepUp)) {
      dx = 0;
      dz = 0;
    }
    contact = { x: -wall.ux, z: -wall.uz };
  }

  let x = pos.x + dx;
  let z = pos.z + dz;
  const head = pos.y + actor.height;
  const pushed = world.pushOut(x, z, pos.y, head - SKIN, MOVEMENT.radius, stepUp);
  if (pushed.contact) {
    const length = Math.hypot(dx, dz);
    const far = Math.hypot(pushed.x - pos.x, pushed.z - pos.z) > length + PUSH_SLACK;
    // Only something already overlapping us (a piece built around us) may shove that far.
    const teleport = far && !overlapping(world, pos.x, pos.z, pos.y + stepUp, head);
    if (teleport || terrainWall(world, pos, pushed.x, pushed.z, stepUp)) {
      // Squeezed between an obstacle and a steep face: motion along the obstacle stays free.
      const into = dx * pushed.nx + dz * pushed.nz;
      const sx = pos.x + dx - pushed.nx * into;
      const sz = pos.z + dz - pushed.nz * into;
      if (!teleport && into < 0 && !terrainWall(world, pos, sx, sz, stepUp)) {
        contact = { x: pushed.nx, z: pushed.nz };
        x = sx;
        z = sz;
      } else {
        contact = length > 0 ? { x: -dx / length, z: -dz / length } : contact;
        x = pos.x;
        z = pos.z;
      }
    } else {
      x = pushed.x;
      z = pushed.z;
      contact = { x: pushed.nx, z: pushed.nz };
    }
  }
  // A sideways push cannot resolve a sloped ceiling, so never step a clear body into anything.
  const low = pos.y + stepUp;
  const moved = x !== pos.x || z !== pos.z;
  if (moved && overlapping(world, x, z, low, head) && !overlapping(world, pos.x, pos.z, low, head)) {
    const length = Math.hypot(x - pos.x, z - pos.z);
    contact = { x: (pos.x - x) / length, z: (pos.z - z) / length };
    x = pos.x;
    z = pos.z;
  }
  const limit = world.terrain.half - MAP_MARGIN;
  pos.x = keepInside(x, pos.x, limit);
  pos.z = keepInside(z, pos.z, limit);
  return contact;
}

/**
 * A floor that rises into a spot too low for the body acts as a wall: the step
 * from (x, z) is taken back. Returns whether it was.
 */
export function refuseCramped(world: World, actor: Actor, floorY: number, x: number, z: number): boolean {
  const pos = actor.pos;
  // No tolerance: creeping up a ramp a fraction at a time must not slip under a ceiling.
  if (floorY <= pos.y || fitsAt(world, v3(pos.x, floorY, pos.z), actor.height + SKIN)) return false;
  pos.x = x;
  pos.z = z;
  actor.vel.x = 0;
  actor.vel.z = 0;
  return true;
}

/** Removes the part of the velocity that points into a surface. */
export function clipVelocity(vel: Vec3, normal: Normal): void {
  const into = vel.x * normal.x + vel.z * normal.z;
  if (into >= 0) return;
  vel.x -= normal.x * into;
  vel.z -= normal.z * into;
}

/** Moves the horizontal velocity toward (tx, tz) by at most `maxDelta`. */
export function approachHorizontal(vel: Vec3, tx: number, tz: number, maxDelta: number): void {
  const dx = tx - vel.x;
  const dz = tz - vel.z;
  const gap = Math.hypot(dx, dz);
  if (gap <= maxDelta) {
    vel.x = tx;
    vel.z = tz;
    return;
  }
  vel.x += (dx / gap) * maxDelta;
  vel.z += (dz / gap) * maxDelta;
}
