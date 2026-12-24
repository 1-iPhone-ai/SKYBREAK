/**
 * Placement and edit validity: the player-facing reasons and the geometric
 * checks behind them.
 */
import type { Vec3 } from '../../shared/math';
import { clamp, dist } from '../../shared/math';
import { chestPoint } from '../combat/hitbox';
import { BUILD, MOVEMENT } from '../tuning';
import type { Actor } from '../types';
import { bottomAtLocal, toLocalX, toLocalZ, topAtLocal, type Collider } from '../world/collider';
import type { World } from '../world/world';
import { containsPoint, probe } from './convex';
import { footprint, slotCenter, surfaceHeight, wallPoint, type PiecePart, type PieceShape } from './geometry';

export const BUILD_REASONS = {
  disabled: 'Building is disabled',
  busy: "Can't build right now",
  salvage: 'Not enough salvage',
  duplicate: 'Already built',
  far: 'Too far',
  high: 'Too high',
  protected: 'Protected tower base',
  terrain: 'Blocked by terrain',
  blocked: 'Blocked',
  occupied: 'Someone is there',
  support: 'Needs support',
} as const;

export const EDIT_REASONS = {
  nothing: 'Nothing to edit',
  owner: 'Not your piece',
  collapsing: 'Piece is collapsing',
  far: 'Too far',
  pattern: 'Unsupported pattern',
  gone: 'Piece is gone',
  stale: 'Piece changed',
  terrain: BUILD_REASONS.terrain,
  blocked: BUILD_REASONS.blocked,
  occupied: BUILD_REASONS.occupied,
  support: BUILD_REASONS.support,
} as const;

/** Whether an actor's capsule reaches into any shape. Standing or stepping onto one does not count. */
export function insideShapes(a: Actor, shapes: readonly Collider[]): boolean {
  const r = MOVEMENT.radius - 0.02;
  return shapes.some((c) => {
    const lx = toLocalX(c, a.pos.x, a.pos.z);
    const lz = toLocalZ(c, a.pos.x, a.pos.z);
    const cx = clamp(lx, -c.def.hx, c.def.hx);
    const cz = clamp(lz, -c.def.hz, c.def.hz);
    if ((lx - cx) ** 2 + (lz - cz) ** 2 >= r * r) return false;
    return topAtLocal(c, cx, cz) > a.pos.y + BUILD.footTolerance && bottomAtLocal(c, cx, cz) < a.pos.y + a.height - 0.02;
  });
}

export function anyoneInside(actors: readonly Actor[], parts: readonly PiecePart[]): boolean {
  const shapes = parts.map((p) => probe(p.def));
  return actors.some((a) => a.alive && insideShapes(a, shapes));
}

const INNER = [0.1, 0.3, 0.5, 0.7, 0.9] as const;
const WALL_ROWS = [1, 3, 5, 7, 9, 11].map((n) => n / 12);
/** How far above a floor, ramp or roof surface must be clear. */
const SURFACE_CLEARANCE = 0.15;

/** Points that are in open air for a well placed piece. */
function airSamples(p: PieceShape, removed: number): Vec3[] {
  if (p.type === 'wall') {
    return INNER.flatMap((t) => WALL_ROWS.map((f) => wallPoint(p, t * BUILD.cell, p.y + f * BUILD.level)));
  }
  return INNER.flatMap((u) =>
    INNER.map((v) => {
      const x = (p.gx + u) * BUILD.cell;
      const z = (p.gz + v) * BUILD.cell;
      return { x, y: surfaceHeight(p, x, z, removed) + SURFACE_CLEARANCE, z };
    }),
  );
}

/** Share of the piece that is under the terrain. */
export function buriedShare(world: World, p: PieceShape, removed = 0): number {
  const samples = airSamples(p, removed);
  return samples.filter((s) => world.terrain.heightAt(s.x, s.z) > s.y).length / samples.length;
}

/** Share of the piece that is inside solid static geometry. */
export function staticOverlapShare(world: World, p: PieceShape, removed = 0): number {
  const f = footprint(p);
  const statics = world.query(f.minX, f.minZ, f.maxX, f.maxZ, []).filter((c) => c.solid && c.owner.kind !== 'piece');
  if (statics.length === 0) return 0;
  const samples = airSamples(p, removed);
  return samples.filter((s) => statics.some((c) => containsPoint(c, s.x, s.y, s.z))).length / samples.length;
}

export function inProtectedZone(zones: readonly { x: number; z: number; radius: number }[], p: PieceShape): boolean {
  const f = footprint(p);
  return zones.some((z) => Math.hypot(Math.max(f.minX - z.x, 0, z.x - f.maxX), Math.max(f.minZ - z.z, 0, z.z - f.maxZ)) < z.radius);
}

/** Base height above the highest terrain under the piece exceeds the limit. */
export function tooHigh(world: World, p: PieceShape): boolean {
  const ground = Math.max(...airSamples(p, 0).map((s) => world.terrain.heightAt(s.x, s.z)));
  return p.y - ground > BUILD.maxHeight;
}

export function outOfReach(a: Actor, p: PieceShape): boolean {
  return dist(chestPoint(a), slotCenter(p)) > BUILD.reach;
}
