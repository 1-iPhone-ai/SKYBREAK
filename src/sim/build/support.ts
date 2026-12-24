/**
 * Structural connectivity. Pieces connect where they share a grid edge (walls
 * also at shared end posts) and their height ranges meet. A piece is supported
 * when a chain of connections reaches one anchored on terrain or static
 * geometry.
 */
import { clamp, type Vec3 } from '../../shared/math';
import { BUILD } from '../tuning';
import type { PieceType } from '../types';
import { bottomAtLocal, toLocalX, toLocalZ, topAtLocal, type Collider } from '../world/collider';
import type { World } from '../world/world';
import {
  edgeOfCell,
  footprint,
  rampAscent,
  surfaceHeight,
  turn,
  wallBottom,
  wallPoint,
  wallTop,
  type Edge,
  type PieceShape,
} from './geometry';

export interface Contact {
  /** Grid edge ('x:gx:gz', 'z:gx:gz') or wall end post ('v:gx:gz'). */
  key: string;
  type: PieceType;
  lo: number;
  hi: number;
  /** Heights at which another piece can join this edge flush. */
  levels: readonly number[];
}

const edgeKey = (e: Edge): string => `${e.axis}:${e.gx}:${e.gz}`;
const postKey = (gx: number, gz: number): string => `v:${gx}:${gz}`;

/** Quadrants (bit = qz*2+qx) running along each side of a floor or roof. */
const SIDE_QUADRANTS = [0b0011, 0b1010, 0b1100, 0b0101] as const;
const SIDES = [0, 1, 2, 3] as const;

export function contactsOf(p: PieceShape, removed: number): Contact[] {
  const { type, gx, gz, y } = p;
  const contact = (key: string, lo: number, hi: number, levels: number[]): Contact => ({ key, type, lo, hi, levels });
  if (type === 'wall') {
    const top = y + wallTop(removed);
    const end = p.axis === 'x' ? postKey(gx + 1, gz) : postKey(gx, gz + 1);
    // An edit can cut away a wall's foot: each post reaches down only as far as the column beside it.
    const lows = [0, 1, 2].map((col) => y + wallBottom(removed, col));
    return [
      contact(edgeKey(p), Math.min(...lows), top, [y, top]),
      contact(postKey(gx, gz), lows[0]!, top, [y, top]),
      contact(end, lows[2]!, top, [y, top]),
    ];
  }
  if (type === 'ramp') {
    const up = rampAscent(p.rot, removed);
    const high = y + BUILD.level;
    return SIDES.map((side) => {
      const key = edgeKey(edgeOfCell(gx, gz, side));
      if (side === up) return contact(key, high - BUILD.rampThickness, high, [high]);
      if (side === turn(up, 2)) return contact(key, y - BUILD.rampThickness, y, [y]);
      return contact(key, y - BUILD.rampThickness, high, [y, high]);
    });
  }
  const depth = type === 'floor' ? BUILD.floorThickness : 0;
  return SIDES.filter((side) => (removed & SIDE_QUADRANTS[side]) !== SIDE_QUADRANTS[side]).map((side) =>
    contact(edgeKey(edgeOfCell(gx, gz, side)), y - depth, y, [y]),
  );
}

const heightsMeet = (a: Contact, b: Contact): boolean =>
  a.lo <= b.hi + BUILD.joinTolerance && b.lo <= a.hi + BUILD.joinTolerance;

/** Pretends one piece has different contacts, to validate an edit before applying it. */
export interface ContactOverride {
  id: number;
  contacts: Contact[];
}

export class SupportGraph {
  private readonly contacts = new Map<number, Contact[]>();
  private readonly byKey = new Map<string, Set<number>>();

  set(id: number, contacts: Contact[]): void {
    this.delete(id);
    this.contacts.set(id, contacts);
    for (const c of contacts) {
      let ids = this.byKey.get(c.key);
      if (!ids) this.byKey.set(c.key, (ids = new Set()));
      ids.add(id);
    }
  }

  delete(id: number): void {
    for (const c of this.contacts.get(id) ?? []) {
      const ids = this.byKey.get(c.key);
      ids?.delete(id);
      if (ids && ids.size === 0) this.byKey.delete(c.key);
    }
    this.contacts.delete(id);
  }

  /** The contacts existing pieces have on a grid edge or post. */
  at(key: string): Contact[] {
    const out: Contact[] = [];
    for (const id of this.byKey.get(key) ?? []) {
      for (const c of this.contacts.get(id)!) if (c.key === key) out.push(c);
    }
    return out;
  }

  /** Pieces joined to any of `contacts`. */
  neighbours(contacts: readonly Contact[], self = -1, override?: ContactOverride): number[] {
    const out = new Set<number>();
    for (const c of contacts) {
      for (const id of this.byKey.get(c.key) ?? []) {
        if (id === self || out.has(id)) continue;
        const theirs = override && id === override.id ? override.contacts : this.contacts.get(id)!;
        if (theirs.some((o) => o.key === c.key && heightsMeet(c, o))) out.add(id);
      }
    }
    return [...out];
  }

  /** Every piece connected to one of the seeds, including the seeds. */
  reachable(seeds: Iterable<number>, override?: ContactOverride): Set<number> {
    const seen = new Set<number>(seeds);
    const queue = [...seen];
    while (queue.length > 0) {
      const id = queue.pop()!;
      const mine = override && id === override.id ? override.contacts : this.contacts.get(id)!;
      for (const n of this.neighbours(mine, id, override)) {
        if (seen.has(n)) continue;
        seen.add(n);
        queue.push(n);
      }
    }
    return seen;
  }
}

const GRID = [0, 0.25, 0.5, 0.75, 1] as const;

/** Whether a floor or roof still has a quadrant touching the point (u, v) of its cell. */
function quadrantAt(removed: number, u: number, v: number): boolean {
  const cols = u < 0.5 ? [0] : u > 0.5 ? [1] : [0, 1];
  const rows = v < 0.5 ? [0] : v > 0.5 ? [1] : [0, 1];
  return rows.some((r) => cols.some((c) => (removed & (1 << (r * 2 + c))) === 0));
}

/** Points on the underside (or surface, for ramps) that may rest on the ground. */
function anchorPoints(p: PieceShape, removed: number): Vec3[] {
  // A wall rests on the lowest tile left in each column, not on where its base used to be.
  if (p.type === 'wall') {
    return GRID.map((t) => wallPoint(p, t * BUILD.cell, p.y + wallBottom(removed, Math.min(2, Math.floor(t * 3)))));
  }
  const out: Vec3[] = [];
  for (const u of GRID) {
    for (const v of GRID) {
      if (p.type !== 'ramp' && !quadrantAt(removed, u, v)) continue;
      const x = (p.gx + u) * BUILD.cell;
      const z = (p.gz + v) * BUILD.cell;
      out.push({ x, y: p.type === 'ramp' ? surfaceHeight(p, x, z, removed) : p.y, z });
    }
  }
  return out;
}

/** Margin (m) by which a base point may sit beside a static solid and still touch it. */
const STATIC_MARGIN = 0.2;

function touches(c: Collider, pt: Vec3): boolean {
  const lx = toLocalX(c, pt.x, pt.z);
  const lz = toLocalZ(c, pt.x, pt.z);
  const cx = clamp(lx, -c.def.hx, c.def.hx);
  const cz = clamp(lz, -c.def.hz, c.def.hz);
  if ((lx - cx) ** 2 + (lz - cz) ** 2 > STATIC_MARGIN ** 2) return false;
  return bottomAtLocal(c, cx, cz) <= pt.y + BUILD.anchorBelow && topAtLocal(c, cx, cz) >= pt.y - BUILD.anchorBelow;
}

/** Whether the piece rests on terrain or on static (non-player) geometry. */
export function isAnchored(world: World, p: PieceShape, removed: number): boolean {
  const points = anchorPoints(p, removed);
  const onGround = points.some((pt) => {
    const above = world.terrain.heightAt(pt.x, pt.z) - pt.y;
    return above >= -BUILD.anchorBelow && above <= BUILD.anchorAbove;
  });
  if (onGround) return true;
  const f = footprint(p);
  const statics = world
    .query(f.minX - STATIC_MARGIN, f.minZ - STATIC_MARGIN, f.maxX + STATIC_MARGIN, f.maxZ + STATIC_MARGIN, [])
    .filter((c) => c.solid && c.owner.kind !== 'piece');
  return points.some((pt) => statics.some((c) => touches(c, pt)));
}
