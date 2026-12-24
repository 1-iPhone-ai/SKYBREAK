/**
 * The collision world: terrain plus convex colliders in a uniform XZ hash grid.
 * Authoritative for movement, bullets, sight lines and placement checks.
 */
import type { Vec3 } from '../../shared/math';
import type { Surface } from '../types';
import {
  bottomAtLocal,
  makeCollider,
  toLocalX,
  toLocalZ,
  topAtLocal,
  type Collider,
  type ColliderDef,
  type ColliderOwner,
} from './collider';
import type { Terrain } from './terrain';

export type { Collider, ColliderDef, ColliderOwner } from './collider';

export type RayFilter = 'shots' | 'sight' | 'solid';

export interface RayHit {
  t: number;
  point: Vec3;
  normal: Vec3;
  /** null means terrain. */
  collider: Collider | null;
  surface: Surface;
}

export interface GroundHit {
  y: number;
  collider: Collider | null;
  surface: Surface;
}

export interface Box2 {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

const CELL = 8;
const key = (cx: number, cz: number) => (cx + 1024) * 4096 + (cz + 1024);

type Entry = Collider & { stamp: number };

export class World {
  readonly terrain: Terrain;
  readonly waterLevel: number;
  private readonly byId = new Map<number, Entry>();
  private readonly grid = new Map<number, Entry[]>();
  private nextId = 1;
  private stamp = 0;
  /** Incremented on every add/remove. */
  version = 0;
  private readonly changeLog: (Box2 & { seq: number })[] = [];

  constructor(terrain: Terrain, waterLevel = 0) {
    this.terrain = terrain;
    this.waterLevel = waterLevel;
  }

  add(def: ColliderDef, owner: ColliderOwner = { kind: 'static', id: 0 }): Collider {
    const c = makeCollider(this.nextId++, def, owner) as Entry;
    c.stamp = 0;
    this.byId.set(c.id, c);
    this.forCells(c.minX, c.minZ, c.maxX, c.maxZ, (k) => {
      let list = this.grid.get(k);
      if (!list) this.grid.set(k, (list = []));
      list.push(c);
    });
    this.logChange(c);
    return c;
  }

  remove(id: number): boolean {
    const c = this.byId.get(id);
    if (!c) return false;
    this.byId.delete(id);
    this.forCells(c.minX, c.minZ, c.maxX, c.maxZ, (k) => {
      const list = this.grid.get(k);
      if (!list) return;
      const i = list.indexOf(c);
      if (i >= 0) list.splice(i, 1);
      if (list.length === 0) this.grid.delete(k);
    });
    this.logChange(c);
    return true;
  }

  get(id: number): Collider | undefined {
    return this.byId.get(id);
  }

  all(): IterableIterator<Collider> {
    return this.byId.values();
  }

  get count(): number {
    return this.byId.size;
  }

  /** Id of the most recently added collider. Ids only grow and are never reused. */
  get lastId(): number {
    return this.nextId - 1;
  }

  /** Changed XZ regions since `seq`; consumers (navigation, renderer) keep their own cursor. */
  changesSince(seq: number): { regions: Box2[]; seq: number } {
    const regions: Box2[] = [];
    for (let i = this.changeLog.length - 1; i >= 0; i--) {
      const e = this.changeLog[i]!;
      if (e.seq <= seq) break;
      regions.push(e);
    }
    return { regions, seq: this.version };
  }

  private logChange(c: Collider): void {
    this.version++;
    this.changeLog.push({ seq: this.version, minX: c.minX, minZ: c.minZ, maxX: c.maxX, maxZ: c.maxZ });
    if (this.changeLog.length > 4096) this.changeLog.splice(0, 2048);
  }

  private forCells(minX: number, minZ: number, maxX: number, maxZ: number, fn: (k: number) => void): void {
    const x0 = Math.floor(minX / CELL);
    const x1 = Math.floor(maxX / CELL);
    const z0 = Math.floor(minZ / CELL);
    const z1 = Math.floor(maxZ / CELL);
    for (let cz = z0; cz <= z1; cz++) for (let cx = x0; cx <= x1; cx++) fn(key(cx, cz));
  }

  /** Unique colliders whose footprint AABB overlaps the box. Order is deterministic. */
  query(minX: number, minZ: number, maxX: number, maxZ: number, out: Collider[] = []): Collider[] {
    const stamp = ++this.stamp;
    out.length = 0;
    const x0 = Math.floor(minX / CELL);
    const x1 = Math.floor(maxX / CELL);
    const z0 = Math.floor(minZ / CELL);
    const z1 = Math.floor(maxZ / CELL);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const list = this.grid.get(key(cx, cz));
        if (!list) continue;
        for (const c of list) {
          if (c.stamp === stamp) continue;
          c.stamp = stamp;
          if (c.maxX < minX || c.minX > maxX || c.maxZ < minZ || c.minZ > maxZ) continue;
          out.push(c);
        }
      }
    }
    return out;
  }

  private readonly scratch: Collider[] = [];

  /**
   * Highest walkable surface for a cylinder of `radius` at (x, z) with top at or
   * below `maxY`. Terrain always counts: nothing may sink below it.
   */
  groundAt(x: number, z: number, maxY: number, radius: number, ignore?: (c: Collider) => boolean): GroundHit {
    let y = this.terrain.heightAt(x, z);
    let hit: Collider | null = null;
    const reach = radius * 0.8;
    for (const c of this.query(x - reach, z - reach, x + reach, z + reach, this.scratch)) {
      if (!c.solid || (ignore && ignore(c))) continue;
      const lx = toLocalX(c, x, z);
      const lz = toLocalZ(c, x, z);
      const clx = Math.max(-c.def.hx, Math.min(c.def.hx, lx));
      const clz = Math.max(-c.def.hz, Math.min(c.def.hz, lz));
      const dx = lx - clx;
      const dz = lz - clz;
      if (dx * dx + dz * dz > reach * reach) continue;
      const top = topAtLocal(c, clx, clz);
      if (top <= maxY + 1e-4 && top > y) {
        y = top;
        hit = c;
      }
    }
    const surface = hit ? hit.def.surface : this.terrain.surfaceAt(x, z);
    return { y, collider: hit, surface };
  }

  /** Lowest underside at or above `fromY` within the cylinder footprint (Infinity if open). */
  ceilingAt(x: number, z: number, fromY: number, radius: number, ignore?: (c: Collider) => boolean): number {
    let best = Infinity;
    const reach = radius * 0.9;
    for (const c of this.query(x - reach, z - reach, x + reach, z + reach, this.scratch)) {
      if (!c.solid || (ignore && ignore(c))) continue;
      const lx = toLocalX(c, x, z);
      const lz = toLocalZ(c, x, z);
      const clx = Math.max(-c.def.hx, Math.min(c.def.hx, lx));
      const clz = Math.max(-c.def.hz, Math.min(c.def.hz, lz));
      const dx = lx - clx;
      const dz = lz - clz;
      if (dx * dx + dz * dz > reach * reach) continue;
      const bottom = bottomAtLocal(c, clx, clz);
      if (bottom >= fromY - 0.05 && bottom < best) best = bottom;
    }
    return best;
  }

  /**
   * First solid thing overlapping a vertical cylinder spanning [y0, y1].
   * Returns 'terrain' if the ground rises into it.
   */
  overlapCylinder(
    x: number,
    z: number,
    y0: number,
    y1: number,
    radius: number,
    ignore?: (c: Collider) => boolean,
  ): Collider | 'terrain' | null {
    const r = radius - 0.02;
    for (const c of this.query(x - radius, z - radius, x + radius, z + radius, this.scratch)) {
      if (!c.solid || (ignore && ignore(c))) continue;
      const lx = toLocalX(c, x, z);
      const lz = toLocalZ(c, x, z);
      const clx = Math.max(-c.def.hx, Math.min(c.def.hx, lx));
      const clz = Math.max(-c.def.hz, Math.min(c.def.hz, lz));
      const dx = lx - clx;
      const dz = lz - clz;
      if (dx * dx + dz * dz >= r * r) continue;
      if (topAtLocal(c, clx, clz) > y0 + 0.02 && bottomAtLocal(c, clx, clz) < y1 - 0.02) return c;
    }
    const o = radius * 0.6;
    const t = this.terrain;
    const h = Math.max(t.heightAt(x, z), t.heightAt(x + o, z), t.heightAt(x - o, z), t.heightAt(x, z + o), t.heightAt(x, z - o));
    return h > y0 + 0.02 ? 'terrain' : null;
  }

  /**
   * Pushes a cylinder horizontally out of solids that rise above the step height
   * and hang below the head. Returns the corrected position and contact normal.
   */
  pushOut(
    x: number,
    z: number,
    feet: number,
    head: number,
    radius: number,
    stepHeight: number,
    ignore?: (c: Collider) => boolean,
  ): { x: number; z: number; nx: number; nz: number; contact: Collider | null } {
    let nx = 0;
    let nz = 0;
    let contact: Collider | null = null;
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      for (const c of this.query(x - radius, z - radius, x + radius, z + radius, this.scratch)) {
        if (!c.solid || (ignore && ignore(c))) continue;
        const lx = toLocalX(c, x, z);
        const lz = toLocalZ(c, x, z);
        const hx = c.def.hx;
        const hz = c.def.hz;
        const clx = Math.max(-hx, Math.min(hx, lx));
        const clz = Math.max(-hz, Math.min(hz, lz));
        let dx = lx - clx;
        let dz = lz - clz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;
        const top = topAtLocal(c, clx, clz);
        const bottom = bottomAtLocal(c, clx, clz);
        if (top <= feet + stepHeight || bottom >= head) continue;
        let px: number;
        let pz: number;
        if (d2 > 1e-10) {
          const d = Math.sqrt(d2);
          const push = radius - d + 1e-4;
          px = (dx / d) * push;
          pz = (dz / d) * push;
        } else {
          const penX = hx - Math.abs(lx);
          const penZ = hz - Math.abs(lz);
          if (penX < penZ) {
            dx = lx >= 0 ? 1 : -1;
            px = dx * (penX + radius + 1e-4);
            pz = 0;
          } else {
            dz = lz >= 0 ? 1 : -1;
            pz = dz * (penZ + radius + 1e-4);
            px = 0;
          }
        }
        // Local push back to world space.
        const wx = px * c.cos + pz * c.sin;
        const wz = -px * c.sin + pz * c.cos;
        x += wx;
        z += wz;
        const l = Math.hypot(wx, wz);
        if (l > 1e-9) {
          nx = wx / l;
          nz = wz / l;
        }
        contact = c;
        moved = true;
      }
      if (!moved) break;
    }
    return { x, z, nx, nz, contact };
  }

  /** Nearest hit along a normalized direction, or null. */
  raycast(o: Vec3, d: Vec3, maxDist: number, filter: RayFilter = 'shots', skip?: (c: Collider) => boolean): RayHit | null {
    let best = maxDist;
    let bestC: Collider | null = null;
    let bnx = 0;
    let bny = 0;
    let bnz = 0;

    const stamp = ++this.stamp;
    let cx = Math.floor(o.x / CELL);
    let cz = Math.floor(o.z / CELL);
    const stepX = d.x > 0 ? 1 : -1;
    const stepZ = d.z > 0 ? 1 : -1;
    const tDeltaX = d.x !== 0 ? CELL / Math.abs(d.x) : Infinity;
    const tDeltaZ = d.z !== 0 ? CELL / Math.abs(d.z) : Infinity;
    let tMaxX = d.x !== 0 ? (d.x > 0 ? (cx + 1) * CELL - o.x : o.x - cx * CELL) / Math.abs(d.x) : Infinity;
    let tMaxZ = d.z !== 0 ? (d.z > 0 ? (cz + 1) * CELL - o.z : o.z - cz * CELL) / Math.abs(d.z) : Infinity;
    let tCell = 0;
    while (tCell <= best) {
      const list = this.grid.get(key(cx, cz));
      if (list) {
        for (const c of list) {
          if (c.stamp === stamp) continue;
          c.stamp = stamp;
          if (filter === 'shots' ? !c.shots : filter === 'sight' ? !c.sight : !c.solid) continue;
          if (skip && skip(c)) continue;
          const lx = toLocalX(c, o.x, o.z);
          const lz = toLocalZ(c, o.x, o.z);
          const dlx = d.x * c.cos - d.z * c.sin;
          const dlz = d.x * c.sin + d.z * c.cos;
          let t0 = 0;
          let t1 = best;
          let hnx = 0;
          let hny = 0;
          let hnz = 0;
          let ok = true;
          const p = c.planes;
          for (let i = 0; i < p.length; i += 4) {
            const px = p[i]!;
            const py = p[i + 1]!;
            const pz = p[i + 2]!;
            const num = p[i + 3]! - (px * lx + py * o.y + pz * lz);
            const den = px * dlx + py * d.y + pz * dlz;
            if (Math.abs(den) < 1e-12) {
              if (num < 0) {
                ok = false;
                break;
              }
              continue;
            }
            const t = num / den;
            if (den < 0) {
              if (t > t0) {
                t0 = t;
                hnx = px;
                hny = py;
                hnz = pz;
              }
            } else if (t < t1) t1 = t;
            if (t0 > t1) {
              ok = false;
              break;
            }
          }
          if (ok && t0 < best) {
            best = t0;
            bestC = c;
            bnx = hnx;
            bny = hny;
            bnz = hnz;
          }
        }
      }
      if (tMaxX < tMaxZ) {
        tCell = tMaxX;
        cx += stepX;
        tMaxX += tDeltaX;
      } else {
        tCell = tMaxZ;
        cz += stepZ;
        tMaxZ += tDeltaZ;
      }
      if (!Number.isFinite(tCell)) break;
    }

    const tt = this.terrain.raycast(o, d, best);
    if (tt !== null && tt <= best) {
      const point = { x: o.x + d.x * tt, y: o.y + d.y * tt, z: o.z + d.z * tt };
      return { t: tt, point, normal: this.terrain.normalAt(point.x, point.z), collider: null, surface: this.terrain.surfaceAt(point.x, point.z) };
    }
    if (!bestC) return null;
    const l = Math.hypot(bnx, bny, bnz) || 1;
    const normal = {
      x: (bnx * bestC.cos + bnz * bestC.sin) / l,
      y: bny / l,
      z: (-bnx * bestC.sin + bnz * bestC.cos) / l,
    };
    return {
      t: best,
      point: { x: o.x + d.x * best, y: o.y + d.y * best, z: o.z + d.z * best },
      normal,
      collider: bestC,
      surface: bestC.def.surface,
    };
  }

  segmentClear(a: Vec3, b: Vec3, filter: RayFilter = 'sight', skip?: (c: Collider) => boolean): boolean {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return true;
    return this.raycast(a, { x: dx / len, y: dy / len, z: dz / len }, len - 0.01, filter, skip) === null;
  }
}
