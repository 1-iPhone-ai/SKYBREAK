/**
 * One navigation grid: the floors in every cell and the ways to move from each
 * floor into the neighbouring cells, kept in step with the collision world.
 *
 * A node is `cell * LEVELS + level`, levels sorted by height. Each node has a
 * standing point near its cell centre and up to eight edges (walk, swim,
 * mantle/vault), plus one-way drops in the four cardinal directions.
 */
import type { Sim } from '../sim';
import { MOVEMENT, NAV } from '../tuning';
import { toLocalX, toLocalZ, toWorld, topAtLocal, type Collider, type ColliderDef } from '../world/collider';
import type { Terrain } from '../world/terrain';
import type { World } from '../world/world';
import type { Box2 } from '../world/world';
import { takeoff } from './climb';
import { BODY_RADIUS, LEDGE_GRAB_DEPTH, MAX_SLOPE, overlaps, Probe, type ProbeSpace } from './probe';

export const LEVELS: number = NAV.maxLevels;
/** Neighbour directions: E, S, W, N, then SE, SW, NW, NE. */
export const DIR_COL = [1, 0, -1, 0, 1, -1, -1, 1] as const;
export const DIR_ROW = [0, 1, 0, -1, 1, 1, -1, -1] as const;

/** Edge byte: target level + 1 in the low nibble, link kind in bits 4-5, then flags. */
export const EDGE_CROUCH = 0x40;
/** The walk sidesteps to pass a gap; the offset is in `lanes`. */
export const EDGE_LANE = 0x80;
export const LINK_WALK = 0;
export const LINK_MANTLE = 1;
export const LINK_SWIM = 2;
export const edgeLevel = (e: number): number => (e & 0x0f) - 1;
export const edgeLink = (e: number): number => (e >> 4) & 3;
const encode = (level: number, link: number, flags: number): number => (level + 1) | (link << 4) | flags;
const isPlain = (e: number): boolean => e !== 0 && (e & EDGE_LANE) === 0 && edgeLink(e) !== LINK_MANTLE;

export const NODE_SWIM = 1;
export const NODE_WADE = 2;
export const NODE_CROUCH = 4;

/** Standing points are stored as offsets from the cell centre in 1/64 m. */
export const OFFSET_SCALE = 64;
/** Cell collider lists include everything a body inside the cell could touch. */
const LIST_PAD = MOVEMENT.radius + 0.05;
const GROUND_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0], [0.6, 0], [-0.6, 0], [0, 0.6], [0, -0.6], [0.9, 0], [-0.9, 0], [0, 0.9], [0, -0.9],
  [0.6, 0.6], [-0.6, 0.6], [0.6, -0.6], [-0.6, -0.6],
];
const LANES = [0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 0.95, -0.95];
const LANE_MAX_RISE = 1.5;
/** Largest height difference a straight walk between neighbouring nodes could cover. */
const WALK_REACH = 2 * NAV.cellSize * MAX_SLOPE;

interface Floor {
  x: number;
  y: number;
  z: number;
  flags: number;
}

const shapeKey = (d: ColliderDef): string => `${d.x},${d.z},${d.y0},${d.y1},${d.hx},${d.hz}`;

function clampInset(v: number, half: number, inset: number): number {
  const lim = Math.max(0, half - inset);
  return Math.max(-lim, Math.min(lim, v));
}

const toOffset = (v: number): number => Math.max(-127, Math.min(127, Math.round(v * OFFSET_SCALE)));

export class NavLayer implements ProbeSpace {
  readonly world: World;
  readonly terrain: Terrain;
  readonly waterLevel: number;
  readonly half: number;
  /** Cells per side. */
  readonly size: number;
  readonly cells: number;
  readonly count: Uint8Array;
  readonly y: Float32Array;
  readonly offX: Int8Array;
  readonly offZ: Int8Array;
  readonly flags: Uint8Array;
  /** Per cell: 0 unknown, 1 gentle, 2 has a face too steep to walk on. */
  private readonly steepness: Uint8Array;
  /** Edge bytes, indexed `node * 8 + direction`. */
  readonly edges: Uint8Array;
  /** Drop target level + 1, indexed `node * 4 + cardinal direction`. */
  readonly drops: Uint8Array;
  /** Sideways offsets of EDGE_LANE edges, keyed `node * 4 + direction`. */
  readonly lanes = new Map<number, number>();
  /** World version this layer reflects; -1 before the first build. */
  seq = -1;
  /** Bumped every time the grid changes. */
  revision = 0;
  readonly probe: Probe;
  private lists: (Collider[] | undefined)[] = [];
  private readonly marks: Uint32Array;
  private markGen = 0;
  private readonly standingTowers: Set<string>;

  constructor(
    readonly sim: Sim,
    readonly permanent: boolean,
  ) {
    this.world = sim.world;
    this.terrain = sim.world.terrain;
    this.waterLevel = sim.world.waterLevel;
    this.half = this.terrain.half;
    this.size = Math.max(1, Math.ceil((2 * this.half) / NAV.cellSize));
    this.cells = this.size * this.size;
    const nodes = this.cells * LEVELS;
    this.count = new Uint8Array(this.cells);
    this.y = new Float32Array(nodes);
    this.offX = new Int8Array(nodes);
    this.offZ = new Int8Array(nodes);
    this.flags = new Uint8Array(nodes);
    this.steepness = new Uint8Array(this.cells);
    this.edges = new Uint8Array(nodes * 8);
    this.drops = new Uint8Array(nodes * 4);
    this.marks = new Uint32Array(this.cells);
    this.probe = new Probe(this);
    this.standingTowers = new Set(
      sim.map.towers.flatMap((t) => [...t.standing, ...t.braces.map((b) => b.collider)]).map(shapeKey),
    );
  }

  /** Centre coordinate of a column (or row). */
  center(i: number): number {
    return -this.half + (i + 0.5) * NAV.cellSize;
  }

  /** Column (or row) containing a coordinate, clamped to the grid. */
  lineOf(v: number): number {
    return Math.max(0, Math.min(this.size - 1, Math.floor((v + this.half) / NAV.cellSize)));
  }

  /** Cell containing (x, z), or -1 off the map. */
  cellAt(x: number, z: number): number {
    if (!(Math.abs(x) <= this.half && Math.abs(z) <= this.half)) return -1;
    return this.lineOf(z) * this.size + this.lineOf(x);
  }

  listAt(x: number, z: number): readonly Collider[] | undefined {
    const cell = this.cellAt(x, z);
    return cell < 0 ? undefined : this.lists[cell];
  }

  /** Cached per cell (terrain never changes). */
  rough(x: number, z: number): boolean {
    const cell = this.cellAt(x, z);
    if (cell < 0) return false;
    let known = this.steepness[cell]!;
    if (known === 0) {
      known = this.hasSteepSample(this.center(cell % this.size), this.center((cell / this.size) | 0)) ? 2 : 1;
      this.steepness[cell] = known;
    }
    return known === 2;
  }

  /** Looks at the heightfield squares of the cell centred at (cx, cz) and a margin around it. */
  private hasSteepSample(cx: number, cz: number): boolean {
    const { heights, n, res, half } = this.terrain;
    // Generous, since slopes in x and z may come from different squares.
    const limit = (0.7 * res * MAX_SLOPE) ** 2;
    const span = Math.ceil((2 * NAV.cellSize) / res);
    const i0 = Math.max(0, Math.floor((cx - NAV.cellSize + half) / res));
    const j0 = Math.max(0, Math.floor((cz - NAV.cellSize + half) / res));
    for (let j = j0; j < Math.min(n - 1, j0 + span); j++) {
      for (let i = i0; i < Math.min(n - 1, i0 + span); i++) {
        const k = j * n + i;
        const gx = heights[k + 1]! - heights[k]!;
        const gz = heights[k + n]! - heights[k]!;
        if (gx * gx + gz * gz > limit) return true;
      }
    }
    return false;
  }

  nodeX(node: number): number {
    return this.center(((node / LEVELS) | 0) % this.size) + this.offX[node]! / OFFSET_SCALE;
  }

  nodeZ(node: number): number {
    return this.center((((node / LEVELS) | 0) / this.size) | 0) + this.offZ[node]! / OFFSET_SCALE;
  }

  /** Where a body's feet are at a node (floating when swimming). */
  feet(node: number): number {
    return this.flags[node]! & NODE_SWIM ? this.waterLevel - MOVEMENT.swimFloatDepth : this.y[node]!;
  }

  /**
   * Brings the grid up to date with the world; `other` is a layer to copy from
   * on the first build. Returns true if anything changed.
   */
  sync(other: NavLayer | null = null): boolean {
    const world = this.sim.world;
    if (this.seq === world.version) return false;
    if (this.seq < 0) {
      if (other && other.seq === world.version) this.cloneFrom(other);
      else this.build();
    } else {
      const { regions } = world.changesSince(this.seq);
      // The world keeps a bounded change log; if entries were lost, start over.
      if (regions.length < world.version - this.seq) this.build();
      else this.update(regions);
    }
    this.seq = world.version;
    this.revision++;
    return true;
  }

  private isObstacle(c: Collider): boolean {
    if (!c.solid) return false;
    if (!this.permanent) return true;
    if (c.owner.kind === 'piece') return false;
    // Of the towers only the standing structure is permanent, not a fallen mast.
    return c.owner.kind !== 'tower' || this.standingTowers.has(shapeKey(c.def));
  }

  private build(): void {
    this.lists = new Array<Collider[] | undefined>(this.cells);
    this.lanes.clear();
    for (const c of this.sim.world.all()) {
      if (this.isObstacle(c)) this.forCells(c, (cell) => (this.lists[cell] ??= []).push(c));
    }
    for (let cell = 0; cell < this.cells; cell++) this.computeLevels(cell);
    for (let cell = 0; cell < this.cells; cell++) this.computeCardinals(cell);
    for (let cell = 0; cell < this.cells; cell++) this.computeDiagonals(cell);
  }

  private cloneFrom(other: NavLayer): void {
    this.count.set(other.count);
    this.y.set(other.y);
    this.offX.set(other.offX);
    this.offZ.set(other.offZ);
    this.flags.set(other.flags);
    this.edges.set(other.edges);
    this.drops.set(other.drops);
    this.lanes.clear();
    for (const [k, v] of other.lanes) this.lanes.set(k, v);
    this.lists = other.lists.slice();
    // The two filters only differ around geometry that can change.
    const differs: Collider[] = [];
    for (const c of this.sim.world.all()) if (c.owner.kind !== 'static') differs.push(c);
    this.update(differs);
  }

  private update(regions: readonly Box2[]): void {
    const dirty: number[] = [];
    const gen = ++this.markGen;
    for (const r of regions) {
      this.forCells(r, (cell) => {
        if (this.marks[cell] === gen) return;
        this.marks[cell] = gen;
        dirty.push(cell);
      });
    }
    for (const cell of dirty) this.relist(cell);
    for (const cell of dirty) this.computeLevels(cell);
    // Edges look one cell away, and diagonals also depend on the neighbours' edges.
    for (const cell of this.around(dirty, 1)) this.computeCardinals(cell);
    for (const cell of this.around(dirty, 2)) this.computeDiagonals(cell);
  }

  /** Calls `fn` for every cell a body in which could touch the box. */
  private forCells(box: Box2, fn: (cell: number) => void): void {
    const cs = NAV.cellSize;
    const x0 = Math.max(0, Math.floor((box.minX - LIST_PAD + this.half) / cs));
    const x1 = Math.min(this.size - 1, Math.floor((box.maxX + LIST_PAD + this.half) / cs));
    const z0 = Math.max(0, Math.floor((box.minZ - LIST_PAD + this.half) / cs));
    const z1 = Math.min(this.size - 1, Math.floor((box.maxZ + LIST_PAD + this.half) / cs));
    for (let row = z0; row <= z1; row++) for (let col = x0; col <= x1; col++) fn(row * this.size + col);
  }

  /** The cells within `r` cells of any of `cells`. */
  private around(cells: readonly number[], r: number): number[] {
    const gen = ++this.markGen;
    const out: number[] = [];
    const n = this.size;
    for (const cell of cells) {
      const col = cell % n;
      const row = (cell / n) | 0;
      for (let rr = Math.max(0, row - r); rr <= Math.min(n - 1, row + r); rr++) {
        for (let cc = Math.max(0, col - r); cc <= Math.min(n - 1, col + r); cc++) {
          const k = rr * n + cc;
          if (this.marks[k] === gen) continue;
          this.marks[k] = gen;
          out.push(k);
        }
      }
    }
    return out;
  }

  private relist(cell: number): void {
    const cs = NAV.cellSize;
    const x0 = -this.half + (cell % this.size) * cs - LIST_PAD;
    const z0 = -this.half + ((cell / this.size) | 0) * cs - LIST_PAD;
    const list = this.sim.world.query(x0, z0, x0 + cs + 2 * LIST_PAD, z0 + cs + 2 * LIST_PAD).filter((c) => this.isObstacle(c));
    this.lists[cell] = list.length > 0 ? list : undefined;
  }

  private isWading(y: number): boolean {
    return y < this.waterLevel - MOVEMENT.wadeDepth;
  }

  private computeLevels(cell: number): void {
    const cx = this.center(cell % this.size);
    const cz = this.center((cell / this.size) | 0);
    const base = cell * LEVELS;
    const list = this.lists[cell];
    if (!list) {
      const h = this.terrain.heightAt(cx, cz);
      const swim = h < this.waterLevel - MOVEMENT.swimDepth;
      // At a cliff edge or on a face, the node goes off-centre (below).
      if (swim || !this.probe.unfooted(cx, cz)) {
        this.count[cell] = 1;
        this.y[base] = swim ? this.waterLevel : h;
        this.offX[base] = 0;
        this.offZ[base] = 0;
        this.flags[base] = swim ? NODE_SWIM : this.isWading(h) ? NODE_WADE : 0;
        return;
      }
    }
    const found: Floor[] = [];
    this.groundFloor(found, list ?? [], cx, cz);
    for (const c of list ?? []) this.surfaceFloor(found, c, list!, cx, cz);
    found.sort((p, q) => p.y - q.y);
    let k = 0;
    for (const f of found) {
      // Floors within a step of each other are one floor: keep the higher.
      if (k > 0 && f.y - this.y[base + k - 1]! < MOVEMENT.stepHeight) k--;
      else if (k === LEVELS) break;
      this.y[base + k] = f.y;
      this.offX[base + k] = toOffset(f.x - cx);
      this.offZ[base + k] = toOffset(f.z - cz);
      this.flags[base + k] = f.flags;
      k++;
    }
    this.count[cell] = k;
  }

  /** The terrain (or water surface) floor, off-centre if something stands on the centre. */
  private groundFloor(out: Floor[], list: readonly Collider[], cx: number, cz: number): void {
    const deep = this.waterLevel - MOVEMENT.swimDepth;
    const floating = this.waterLevel - MOVEMENT.swimFloatDepth;
    for (const [ox, oz] of GROUND_OFFSETS) {
      const x = cx + ox;
      const z = cz + oz;
      const h = this.terrain.heightAt(x, z);
      if (h >= deep) {
        const y = this.probe.support(x, z, h + MOVEMENT.stepHeight, list);
        if ((y === h && this.probe.unfooted(x, z)) || !this.probe.fits(x, z, y, MOVEMENT.crouchHeight, list)) continue;
        out.push(this.floor(x, y, z, list));
      } else {
        const head = floating + MOVEMENT.standHeight;
        if (overlaps(list, x, z, floating + MOVEMENT.stepHeight, head, BODY_RADIUS)) continue;
        out.push({ x, y: this.waterLevel, z, flags: NODE_SWIM });
      }
      return;
    }
  }

  /** A floor on top of a collider: deck, roof, ramp, bridge or rubble. */
  private surfaceFloor(out: Floor[], c: Collider, list: readonly Collider[], cx: number, cz: number): void {
    const { hx, hz } = c.def;
    if (Math.min(hx, hz) < NAV.minSurfaceHalf || (this.permanent && c.owner.kind !== 'static')) return;
    const lx = toLocalX(c, cx, cz);
    const lz = toLocalZ(c, cx, cz);
    const reach = NAV.cellSize / 2 + 1e-3;
    // As near the cell centre as the surface allows, then further in from its
    // edges, then along its middle (for narrow decks with rails).
    for (let attempt = 0; attempt < 3; attempt++) {
      const inset = attempt === 0 ? MOVEMENT.radius * 0.8 : MOVEMENT.radius + 0.25;
      let px = clampInset(lx, hx, inset);
      let pz = clampInset(lz, hz, inset);
      if (attempt === 2) {
        if (hx < hz) px = 0;
        else pz = 0;
      }
      const w = toWorld(c, px, pz);
      if (Math.abs(w.x - cx) > reach || Math.abs(w.z - cz) > reach) continue;
      const y = topAtLocal(c, px, pz);
      if (y < this.waterLevel - MOVEMENT.swimDepth || y < this.terrain.heightAt(w.x, w.z) - 0.05) continue;
      if (!this.probe.fits(w.x, w.z, y, MOVEMENT.crouchHeight, list)) continue;
      out.push(this.floor(w.x, y, w.z, list));
      return;
    }
  }

  private floor(x: number, y: number, z: number, list: readonly Collider[]): Floor {
    let flags = this.isWading(y) ? NODE_WADE : 0;
    if (!this.probe.fits(x, z, y, MOVEMENT.standHeight, list)) flags |= NODE_CROUCH;
    return { x, y, z, flags };
  }

  private computeCardinals(cell: number): void {
    const n = this.size;
    const col = cell % n;
    const row = (cell / n) | 0;
    for (let level = 0; level < this.count[cell]!; level++) {
      const a = cell * LEVELS + level;
      for (let d = 0; d < 4; d++) {
        this.edges[a * 8 + d] = 0;
        this.drops[a * 4 + d] = 0;
        if (this.lanes.size > 0) this.lanes.delete(a * 4 + d);
        const nc = col + DIR_COL[d]!;
        const nr = row + DIR_ROW[d]!;
        if (nc < 0 || nr < 0 || nc >= n || nr >= n) continue;
        const other = nr * n + nc;
        if (this.isOpen(cell, other, a, other * LEVELS)) this.linkOpen(a, other, d);
        else this.link(a, other, d);
      }
    }
  }

  /**
   * Whether the straight edge from node `a` to node `b` crosses bare ground
   * only: one centred floor at each end and no collider a body could touch.
   */
  private isOpen(cell: number, other: number, a: number, b: number): boolean {
    const lists = this.lists;
    if (!lists[cell] && !lists[other]) return this.count[cell] === 1 && this.count[other] === 1;
    if (this.count[cell] !== 1 || this.count[other] !== 1 || this.offX[a] || this.offZ[a] || this.offX[b] || this.offZ[b]) return false;
    return this.clearBetween(lists[cell], a, b) && this.clearBetween(lists[other], a, b);
  }

  /** Whether none of `list` comes within a body's width of the box spanned by two nodes. */
  private clearBetween(list: readonly Collider[] | undefined, a: number, b: number): boolean {
    if (!list) return true;
    const ax = this.nodeX(a);
    const az = this.nodeZ(a);
    const bx = this.nodeX(b);
    const bz = this.nodeZ(b);
    const r = MOVEMENT.radius;
    const minX = Math.min(ax, bx) - r;
    const maxX = Math.max(ax, bx) + r;
    const minZ = Math.min(az, bz) - r;
    const maxZ = Math.max(az, bz) + r;
    for (let i = 0; i < list.length; i++) {
      const c = list[i]!;
      if (c.minX <= maxX && c.maxX >= minX && c.minZ <= maxZ && c.maxZ >= minZ) return false;
    }
    return true;
  }

  /** Fast path for an edge over bare ground. */
  private linkOpen(a: number, other: number, d: number): void {
    const b = other * LEVELS;
    const swim = (this.flags[a]! & NODE_SWIM) !== 0;
    if (swim !== ((this.flags[b]! & NODE_SWIM) !== 0)) {
      this.link(a, other, d); // a shore
      return;
    }
    if (!swim && (this.rough(this.nodeX(a), this.nodeZ(a)) || this.rough(this.nodeX(b), this.nodeZ(b)))) {
      this.link(a, other, d); // walking across a steep face needs the full check
      return;
    }
    const half = NAV.cellSize / 2;
    const mid = this.terrain.heightAt(this.nodeX(a) + DIR_COL[d]! * half, this.nodeZ(a) + DIR_ROW[d]! * half);
    if (swim) {
      if (mid > this.waterLevel) this.link(a, other, d);
      else this.edges[a * 8 + d] = encode(0, LINK_SWIM, 0);
      return;
    }
    const limit = half * MAX_SLOPE;
    const ya = this.y[a]!;
    const yb = this.y[b]!;
    if (Math.abs(mid - ya) > limit || Math.abs(yb - mid) > limit || mid < this.waterLevel - MOVEMENT.swimDepth) {
      this.link(a, other, d);
      return;
    }
    this.edges[a * 8 + d] = encode(0, LINK_WALK, 0);
  }

  /** Finds the ways from node `a` into the neighbouring cell `other`. */
  private link(a: number, other: number, d: number): void {
    const base = other * LEVELS;
    const count = this.count[other]!;
    const ay = this.y[a]!;
    const swimming = (this.flags[a]! & NODE_SWIM) !== 0;
    let edge = 0;
    // Walk or swim straight across to the level closest in height.
    let bestRise = Infinity;
    for (let level = 0; level < count; level++) {
      const b = base + level;
      const rise = Math.abs(this.y[b]! - ay);
      if (rise >= bestRise || rise > WALK_REACH) continue;
      const link = this.travel(a, b);
      if (link < 0) continue;
      bestRise = rise;
      edge = encode(level, link, this.probe.crouch || (this.flags[a]! | this.flags[b]!) & NODE_CROUCH ? EDGE_CROUCH : 0);
    }
    const built = this.lists[(a / LEVELS) | 0] !== undefined || this.lists[other] !== undefined;
    if (edge === 0 && !swimming && built) edge = this.sidestep(a, other, d);
    if (edge === 0) edge = this.climb(a, other);
    this.edges[a * 8 + d] = edge;
    if (!swimming) this.findDrop(a, other, d, edge);
  }

  /** Walking or swimming straight from a to b: the link kind, or -1. */
  private travel(a: number, b: number): number {
    const ax = this.nodeX(a);
    const az = this.nodeZ(a);
    const bx = this.nodeX(b);
    const bz = this.nodeZ(b);
    if ((this.flags[a]! | this.flags[b]!) & NODE_SWIM) {
      return this.probe.swim(ax, this.feet(a), az, bx, this.feet(b), bz) ? LINK_SWIM : -1;
    }
    return this.probe.walk(ax, this.y[a]!, az, bx, this.y[b]!, bz) ? LINK_WALK : -1;
  }

  /** A walk that shifts sideways to pass through a doorway or past a post. */
  private sidestep(a: number, other: number, d: number): number {
    const probe = this.probe;
    const eastWest = DIR_ROW[d] === 0;
    const ax = this.nodeX(a);
    const az = this.nodeZ(a);
    const ay = this.y[a]!;
    for (let level = 0; level < this.count[other]!; level++) {
      const b = other * LEVELS + level;
      const by = this.y[b]!;
      if (this.flags[b]! & NODE_SWIM || Math.abs(by - ay) > LANE_MAX_RISE) continue;
      const bx = this.nodeX(b);
      const bz = this.nodeZ(b);
      for (const lane of LANES) {
        const sx = eastWest ? 0 : lane;
        const sz = eastWest ? lane : 0;
        // Cheap reject: the crossing itself must be open.
        if (!probe.fits((ax + bx) / 2 + sx, (az + bz) / 2 + sz, (ay + by) / 2)) continue;
        if (!probe.walk(ax, ay, az, ax + sx, NaN, az + sz)) continue;
        let crouch = probe.crouch;
        if (!probe.walk(ax + sx, probe.endY, az + sz, bx + sx, NaN, bz + sz)) continue;
        crouch ||= probe.crouch;
        if (!probe.walk(bx + sx, probe.endY, bz + sz, bx, by, bz)) continue;
        crouch ||= probe.crouch || ((this.flags[a]! | this.flags[b]!) & NODE_CROUCH) !== 0;
        this.lanes.set(a * 4 + d, lane);
        return encode(level, LINK_WALK, EDGE_LANE | (crouch ? EDGE_CROUCH : 0));
      }
    }
    return 0;
  }

  /** Climbing up (or out of water), or vaulting a low obstacle, to the lowest workable level. */
  private climb(a: number, other: number): number {
    const swimming = (this.flags[a]! & NODE_SWIM) !== 0;
    const ax = this.nodeX(a);
    const az = this.nodeZ(a);
    const ay = this.y[a]!;
    const from = swimming ? this.waterLevel : ay;
    for (let level = 0; level < this.count[other]!; level++) {
      const b = other * LEVELS + level;
      if (this.flags[b]! & NODE_SWIM) continue;
      const bx = this.nodeX(b);
      const bz = this.nodeZ(b);
      const by = this.y[b]!;
      const rise = by - from;
      if (rise > (swimming ? NAV.bankClimbMax : MOVEMENT.mantleMaxHeight)) break;
      // A swimmer cannot reach for ledges that are well below the surface; from
      // the floor, anything within a step is not climbed but perhaps vaulted toward.
      if (swimming ? rise <= -LEDGE_GRAB_DEPTH : rise < -NAV.vaultMaxFall) continue;
      const vault = !swimming && rise <= MOVEMENT.stepHeight;
      if (takeoff(this, ax, ay, az, bx, by, bz, vault, swimming) >= 0) {
        return encode(level, LINK_MANTLE, this.flags[b]! & NODE_CROUCH ? EDGE_CROUCH : 0);
      }
    }
    return 0;
  }

  /** A one-way descent off an edge to the highest floor below. */
  private findDrop(a: number, other: number, d: number, edge: number): void {
    const ay = this.y[a]!;
    const taken = edge === 0 ? -1 : edgeLevel(edge);
    for (let level = this.count[other]! - 1; level >= 0; level--) {
      if (level === taken) continue;
      const b = other * LEVELS + level;
      const landing = this.flags[b]! & NODE_SWIM ? this.waterLevel : this.y[b]!;
      const height = ay - landing;
      if (height <= MOVEMENT.stepHeight) continue;
      if (height > NAV.maxDrop) return;
      if (this.probe.drop(this.nodeX(a), ay, this.nodeZ(a), this.nodeX(b), landing, this.nodeZ(b))) {
        this.drops[a * 4 + d] = level + 1;
        return;
      }
    }
  }

  private computeDiagonals(cell: number): void {
    const n = this.size;
    const col = cell % n;
    const row = (cell / n) | 0;
    for (let level = 0; level < this.count[cell]!; level++) {
      const a = cell * LEVELS + level;
      for (let d = 4; d < 8; d++) {
        this.edges[a * 8 + d] = 0;
        const dc = DIR_COL[d]!;
        const dr = DIR_ROW[d]!;
        const nc = col + dc;
        const nr = row + dr;
        if (nc < 0 || nr < 0 || nc >= n || nr >= n) continue;
        // Both ways round the corner must be open and meet on one floor, so no corner is cut.
        const dirX = dc > 0 ? 0 : 2;
        const dirZ = dr > 0 ? 1 : 3;
        const viaX = this.edges[a * 8 + dirX]!;
        const viaZ = this.edges[a * 8 + dirZ]!;
        if (!isPlain(viaX) || !isPlain(viaZ)) continue;
        const sideX = row * n + nc;
        const sideZ = nr * n + col;
        const diag = nr * n + nc;
        const thenZ = this.edges[(sideX * LEVELS + edgeLevel(viaX)) * 8 + dirZ]!;
        const thenX = this.edges[(sideZ * LEVELS + edgeLevel(viaZ)) * 8 + dirX]!;
        if (!isPlain(thenZ) || !isPlain(thenX) || edgeLevel(thenZ) !== edgeLevel(thenX)) continue;
        const b = diag * LEVELS + edgeLevel(thenZ);
        const swim = (this.flags[a]! | this.flags[b]!) & NODE_SWIM;
        const bare =
          this.isOpen(cell, diag, a, b) &&
          this.clearBetween(this.lists[sideX], a, b) &&
          this.clearBetween(this.lists[sideZ], a, b) &&
          (swim || !(this.rough(this.nodeX(a), this.nodeZ(a)) || this.rough(this.nodeX(b), this.nodeZ(b))));
        if (bare) {
          this.edges[a * 8 + d] = encode(edgeLevel(thenZ), swim ? LINK_SWIM : LINK_WALK, 0);
        } else {
          const link = this.travel(a, b);
          if (link < 0) continue;
          const crouch = this.probe.crouch || (this.flags[a]! | this.flags[b]!) & NODE_CROUCH;
          this.edges[a * 8 + d] = encode(edgeLevel(thenZ), link, crouch ? EDGE_CROUCH : 0);
        }
      }
    }
  }
}
