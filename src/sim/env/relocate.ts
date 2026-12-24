/**
 * Moves actors (and loose loot) out of geometry that appears around them: a
 * landed mast or fresh rubble. Nobody takes damage and nobody is left inside.
 */
import { copy, v3, type Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import { MOVEMENT } from '../tuning';
import type { Actor } from '../types';
import type { Collider } from '../world/collider';
import type { World } from '../world/world';
import { closestOnPath, overlapsCylinder, samplePath, topAt } from './geometry';

interface Spot {
  pos: Vec3;
  /** Capsule height that fits there. */
  height: number;
}

const MAX_CLIMB = 4;
const MAX_DROP = 3;
const MAX_NUDGE = 1.2;
/** Furthest horizontal distance to step up onto the walkway before searching sideways. */
const WALKWAY_REACH = 6;
const RINGS = [0.8, 1.2, 1.6, 2.2, 3, 4, 5, 6.5, 8];
const DIRECTIONS = 16;

/**
 * Moves every actor whose capsule overlaps `added` to a nearby free spot.
 * `walkway` is the preferred place to put them when `added` is a bridge.
 */
export function evacuate(sim: Sim, added: readonly Collider[], walkway: readonly Vec3[] = []): void {
  if (added.length === 0) return;
  for (const a of sim.actors) {
    if (!a.alive || a.move === 'transport') continue;
    if (!overlapsCylinder(added, a.pos.x, a.pos.z, a.pos.y, a.pos.y + a.height, MOVEMENT.radius)) continue;
    const spot = findSpot(sim.world, a, added, walkway);
    if (spot) settleAt(sim.world, a, spot);
  }
}

/**
 * Raises loot that new geometry buried so it can still be collected. The loot
 * store only re-seats items onto surfaces just above them, not through a mast.
 */
export function liftBuriedLoot(sim: Sim, added: readonly Collider[]): void {
  let moved = false;
  for (const item of sim.loot.items.values()) {
    const { x, y, z } = item.pos;
    if (item.source === 'practice' || !overlapsCylinder(added, x, z, y, y + 0.3, 0.1)) continue;
    const top = topAt(added, x, z);
    if (top === null) continue;
    item.pos.y = top;
    moved = true;
  }
  if (moved) sim.loot.version++;
}

function onFoot(a: Actor): boolean {
  return a.grounded && a.move !== 'swim' && a.move !== 'freefall' && a.move !== 'glide';
}

function isFree(world: World, x: number, y: number, z: number, height: number): boolean {
  const r = MOVEMENT.radius;
  const hit = world.overlapCylinder(x, z, y, y + height, r);
  if (hit === null) return true;
  if (hit !== 'terrain') return false;
  // The terrain test samples around the footprint; a walkable slope is not an obstruction.
  const t = world.terrain;
  const o = r * 0.6;
  const around = Math.max(t.heightAt(x + o, z), t.heightAt(x - o, z), t.heightAt(x, z + o), t.heightAt(x, z - o));
  return t.heightAt(x, z) <= y + 0.02 && around <= y + MOVEMENT.stepHeight;
}

function findSpot(world: World, a: Actor, added: readonly Collider[], walkway: readonly Vec3[]): Spot | null {
  const { x, y, z } = a.pos;
  const addedIds = new Set(added.map((c) => c.id));
  const heights = a.height > MOVEMENT.crouchHeight ? [a.height, MOVEMENT.crouchHeight] : [a.height];
  const fit = (px: number, py: number, pz: number): Spot | null => {
    const height = heights.find((h) => isFree(world, px, py, pz, h));
    return height === undefined ? null : { pos: v3(px, py, pz), height };
  };
  const onTop = (px: number, pz: number, maxRise: number): Spot | null => {
    const top = topAt(added, px, pz);
    return top === null || top - y > maxRise || y - top > MAX_DROP ? null : fit(px, top, pz);
  };
  const stepUp = (): Spot | null => {
    const ground = world.groundAt(x, z, y + MOVEMENT.stepHeight, MOVEMENT.radius);
    return ground.collider && addedIds.has(ground.collider.id) ? fit(x, ground.y, z) : null;
  };
  const nudge = (): Spot | null => {
    const p = world.pushOut(x, z, y, y + a.height, MOVEMENT.radius + 0.02, MOVEMENT.stepHeight);
    if (Math.hypot(p.x - x, p.z - z) > MAX_NUDGE) return null;
    const py = onFoot(a) ? world.groundAt(p.x, p.z, y + MOVEMENT.stepHeight, MOVEMENT.radius).y : y;
    return y - py > MAX_DROP || overlapsCylinder(added, p.x, p.z, py, py + a.height, MOVEMENT.radius) ? null : fit(p.x, py, p.z);
  };
  const nearest = closestOnPath(walkway, x, z);
  const ontoWalkway = (): Spot | null => {
    if (!nearest || Math.hypot(nearest.point.x - x, nearest.point.z - z) > WALKWAY_REACH) return null;
    return onTop(nearest.point.x, nearest.point.z, MAX_CLIMB);
  };

  // Ring search, starting square to the walkway on the side the actor is already on.
  let heading = 0;
  if (nearest) {
    const side = -nearest.dirZ * (x - nearest.point.x) + nearest.dirX * (z - nearest.point.z) >= 0 ? 1 : -1;
    heading = Math.atan2(nearest.dirX * side, -nearest.dirZ * side);
  }
  const chest = v3(x, y + a.height * 0.6, z);
  // Never hop through a wall or floor to get out of the way.
  const reachable = (spot: Spot | null): Spot | null => {
    if (!spot) return null;
    const to = v3(spot.pos.x, spot.pos.y + a.height * 0.6, spot.pos.z);
    return world.segmentClear(chest, to, 'solid', (c) => addedIds.has(c.id)) ? spot : null;
  };
  /** `climb` limits how high a standing surface may be; null keeps the actor's height. */
  const beside = (climb: number | null): Spot | null => {
    for (const radius of RINGS) {
      for (let k = 0; k < DIRECTIONS; k++) {
        const turn = (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * ((Math.PI * 2) / DIRECTIONS);
        const cx = x + Math.cos(heading + turn) * radius;
        const cz = z + Math.sin(heading + turn) * radius;
        const cy = climb === null ? y : world.groundAt(cx, cz, y + climb, MOVEMENT.radius).y;
        if (y - cy > MAX_DROP) continue;
        const spot = reachable(fit(cx, cy, cz));
        if (spot) return spot;
      }
    }
    return null;
  };
  // Standing actors stay on their own floor if they can, rather than landing on a roof.
  const around = (): Spot | null => (onFoot(a) ? (beside(MOVEMENT.stepHeight) ?? beside(MAX_CLIMB)) : beside(null));

  const found = reachable(onTop(x, z, MAX_CLIMB)) ?? stepUp() ?? reachable(nudge()) ?? reachable(ontoWalkway()) ?? around();
  if (found) return found;
  for (const p of samplePath(walkway, 1)) {
    const spot = onTop(p.x, p.z, Infinity);
    if (spot) return spot;
  }
  for (let rise = 0.5; rise <= 60; rise += 0.5) {
    const spot = fit(x, y + rise, z);
    if (spot) return spot;
  }
  return null;
}

/** Puts the actor at rest at `spot`, so the move itself can never cause damage. */
function settleAt(world: World, a: Actor, spot: Spot): void {
  const ground = world.groundAt(spot.pos.x, spot.pos.z, spot.pos.y + 0.05, MOVEMENT.radius);
  const supported = spot.pos.y - ground.y <= 0.1;
  copy(a.pos, spot.pos);
  copy(a.prevPos, spot.pos);
  a.vel = v3();
  a.mantle = null;
  a.airTime = 0;
  a.slideTime = 0;
  if (spot.height < a.height) {
    a.height = spot.height;
    a.crouched = true;
    a.viewHeight = Math.min(a.viewHeight, MOVEMENT.crouchView);
  }
  if (a.move === 'swim' && !supported) return;
  if (supported) {
    a.move = 'ground';
    a.grounded = true;
    a.groundSurface = ground.surface;
  } else {
    if (a.move !== 'freefall' && a.move !== 'glide') a.move = 'air';
    a.grounded = false;
  }
}
