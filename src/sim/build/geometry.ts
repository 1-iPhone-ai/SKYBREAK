/**
 * Grid conventions and piece geometry. Cell (gx, gz) spans
 * [gx*cell, (gx+1)*cell] in X and Z. A wall occupies the edge that runs from
 * grid vertex (gx, gz) along +X (axis 'x') or +Z (axis 'z').
 * Directions: 0 = -Z, 1 = +X, 2 = +Z, 3 = -X.
 */
import { clamp, type Vec3 } from '../../shared/math';
import { BUILD } from '../tuning';
import type { Piece } from '../types';
import type { ColliderDef } from '../world/collider';
import { doorColumn, isDoorPattern, isFiringPort, TILE_GRID } from './patterns';

/** The geometric part of a piece: enough to place, draw and test it. */
export type PieceShape = Pick<Piece, 'type' | 'gx' | 'gz' | 'axis' | 'y' | 'rot'>;

export type Dir = 0 | 1 | 2 | 3;

/** Collider sub-part id of a closed door panel (other parts are 0). */
export const DOOR_PART = 9;

export interface PiecePart {
  def: ColliderDef;
  part: number;
}

export interface Edge {
  gx: number;
  gz: number;
  axis: 'x' | 'z';
}

export interface Rect {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export const cellOf = (v: number): number => Math.floor(v / BUILD.cell);

/** `d` turned by `quarters` clockwise (seen from above). */
export const turn = (d: number, quarters: number): Dir => ((((d + quarters) % 4) + 4) % 4) as Dir;

/** The cardinal direction closest to a view yaw. */
export function facingDir(yaw: number): Dir {
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  if (Math.abs(fz) >= Math.abs(fx)) return fz < 0 ? 0 : 2;
  return fx > 0 ? 1 : 3;
}

/** The grid edge on side `side` of cell (gx, gz). */
export function edgeOfCell(gx: number, gz: number, side: Dir): Edge {
  switch (side) {
    case 0:
      return { gx, gz, axis: 'x' };
    case 1:
      return { gx: gx + 1, gz, axis: 'z' };
    case 2:
      return { gx, gz: gz + 1, axis: 'x' };
    default:
      return { gx, gz, axis: 'z' };
  }
}

/** The direction a ramp climbs, taking the reversal edit into account. */
export const rampAscent = (rot: number, removed: number): Dir => turn(rot, (removed & 1) * 2);

/** Ground-plan rectangle of the unedited piece. */
export function footprint(p: PieceShape): Rect {
  const c = BUILD.cell;
  const x = p.gx * c;
  const z = p.gz * c;
  if (p.type !== 'wall') return { minX: x, maxX: x + c, minZ: z, maxZ: z + c };
  const h = BUILD.wallThickness / 2;
  return p.axis === 'x'
    ? { minX: x, maxX: x + c, minZ: z - h, maxZ: z + h }
    : { minX: x - h, maxX: x + h, minZ: z, maxZ: z + c };
}

/** Lowest and highest points of the unedited piece. */
export function heightRange(p: PieceShape): { lo: number; hi: number } {
  switch (p.type) {
    case 'wall':
      return { lo: p.y, hi: p.y + BUILD.level };
    case 'floor':
      return { lo: p.y - BUILD.floorThickness, hi: p.y };
    case 'ramp':
      return { lo: p.y - BUILD.rampThickness, hi: p.y + BUILD.level };
    case 'roof':
      return { lo: p.y, hi: p.y + BUILD.roofRise };
  }
}

/** Centre of the slot, used for reach, events and targeting. */
export function slotCenter(p: PieceShape): Vec3 {
  const f = footprint(p);
  const lift = p.type === 'floor' ? 0 : (heightRange(p).hi - p.y) / 2;
  return { x: (f.minX + f.maxX) / 2, y: p.y + lift, z: (f.minZ + f.maxZ) / 2 };
}

/** Distance from a point to the bounding box of a piece. */
export function distanceToPiece(from: Vec3, p: PieceShape): number {
  const f = footprint(p);
  const r = heightRange(p);
  const dx = Math.max(f.minX - from.x, 0, from.x - f.maxX);
  const dy = Math.max(r.lo - from.y, 0, from.y - r.hi);
  const dz = Math.max(f.minZ - from.z, 0, from.z - f.maxZ);
  return Math.hypot(dx, dy, dz);
}

/** A point on a wall's centre plane, `along` metres from the edge's start. */
export function wallPoint(p: PieceShape, along: number, y: number): Vec3 {
  const c = BUILD.cell;
  return p.axis === 'x' ? { x: p.gx * c + along, y, z: p.gz * c } : { x: p.gx * c, y, z: p.gz * c + along };
}

/** Top surface of an unedited floor, ramp or roof at a point of its cell. */
export function surfaceHeight(p: PieceShape, x: number, z: number, removed = 0): number {
  const c = BUILD.cell;
  const u = clamp(x / c - p.gx, 0, 1);
  const v = clamp(z / c - p.gz, 0, 1);
  if (p.type === 'ramp') {
    const climb = [1 - v, u, v, 1 - u][rampAscent(p.rot, removed)]!;
    return p.y + BUILD.level * climb;
  }
  if (p.type === 'roof') return p.y + BUILD.roofRise * (1 - 2 * Math.max(Math.abs(u - 0.5), Math.abs(v - 0.5)));
  return p.y;
}

/** Height above a wall's base where column `col` (0..2) starts once edited; Infinity if it is gone. */
export function wallBottom(removed: number, col: number): number {
  const tile = BUILD.level / 3;
  for (let row = 2; row >= 0; row--) {
    if ((removed & (1 << (row * 3 + col))) === 0) return (2 - row) * tile;
  }
  return Infinity;
}

/** Height of a wall's remaining top above its base. */
export function wallTop(removed: number): number {
  const tile = BUILD.level / 3;
  for (let row = 0; row < 3; row++) {
    if (((removed >> (row * 3)) & 0b111) !== 0b111) return (3 - row) * tile;
  }
  return 0;
}

interface TileRect {
  c0: number;
  c1: number;
  r0: number;
  r1: number;
}

/** Greedy merge of the remaining tiles into rectangles: row runs, then equal runs stacked. */
function mergeTiles(removed: number, cols: number, rows: number): TileRect[] {
  const present = (r: number, c: number) => (removed & (1 << (r * cols + c))) === 0;
  const rects: TileRect[] = [];
  for (let r = 0; r < rows; r++) {
    let c = 0;
    while (c < cols) {
      if (!present(r, c)) {
        c++;
        continue;
      }
      let end = c;
      while (end + 1 < cols && present(r, end + 1)) end++;
      const above = rects.find((q) => q.r1 === r - 1 && q.c0 === c && q.c1 === end);
      if (above) above.r1 = r;
      else rects.push({ c0: c, c1: end, r0: r, r1: r });
      c = end + 1;
    }
  }
  return rects;
}

const LOOK = { surface: 'wood', visual: 'piece' } as const;

/** A box on a wall's plane spanning [a0, a1] along the edge and [y0, y1] in height. */
function wallBox(p: PieceShape, a0: number, a1: number, y0: number, y1: number, thickness: number): ColliderDef {
  const mid = wallPoint(p, (a0 + a1) / 2, 0);
  const half = (a1 - a0) / 2;
  const hx = p.axis === 'x' ? half : thickness / 2;
  const hz = p.axis === 'x' ? thickness / 2 : half;
  return { shape: 'box', x: mid.x, z: mid.z, y0, y1, hx, hz, ...LOOK };
}

function wallParts(p: PieceShape, removed: number, doorOpen: boolean): PiecePart[] {
  const tw = BUILD.cell / 3;
  const th = BUILD.level / 3;
  const parts: PiecePart[] = mergeTiles(removed, 3, 3).map((r) => {
    const def = wallBox(p, r.c0 * tw, (r.c1 + 1) * tw, p.y + (2 - r.r1) * th, p.y + (3 - r.r0) * th, BUILD.wallThickness);
    if (isFiringPort(removed)) def.climbable = false;
    return { def, part: 0 };
  });
  if (!doorOpen && isDoorPattern(removed)) {
    const col = doorColumn(removed);
    const def = wallBox(p, col * tw, (col + 1) * tw, p.y, p.y + BUILD.doorHeight, BUILD.doorThickness);
    parts.push({ def: { ...def, climbable: false }, part: DOOR_PART });
  }
  return parts;
}

/** The remaining quadrant rectangles of a floor or roof, in world coordinates. */
function quadrantRects(p: PieceShape, removed: number): Rect[] {
  const half = BUILD.cell / 2;
  const x = p.gx * BUILD.cell;
  const z = p.gz * BUILD.cell;
  return mergeTiles(removed, 2, 2).map((r) => ({
    minX: x + r.c0 * half,
    maxX: x + (r.c1 + 1) * half,
    minZ: z + r.r0 * half,
    maxZ: z + (r.r1 + 1) * half,
  }));
}

const boxOf = (r: Rect) => ({ x: (r.minX + r.maxX) / 2, z: (r.minZ + r.maxZ) / 2, hx: (r.maxX - r.minX) / 2, hz: (r.maxZ - r.minZ) / 2 });

function floorParts(p: PieceShape, removed: number): PiecePart[] {
  return quadrantRects(p, removed).map((r) => ({
    def: { shape: 'box', ...boxOf(r), y0: p.y - BUILD.floorThickness, y1: p.y, ...LOOK },
    part: 0,
  }));
}

function roofParts(p: PieceShape, removed: number): PiecePart[] {
  const centre = slotCenter(p);
  const half = BUILD.cell / 2;
  return quadrantRects(p, removed).map((r) => {
    const box = boxOf(r);
    return {
      def: {
        shape: 'pyramid',
        ...box,
        y0: p.y,
        y1: p.y + BUILD.roofRise,
        apex: { x: centre.x - box.x, z: centre.z - box.z, hx: half, hz: half },
        ...LOOK,
      },
      part: 0,
    };
  });
}

/** Yaw that points a ramp collider's local +z uphill, per direction. */
const RAMP_YAW = [Math.PI, Math.PI / 2, 0, -Math.PI / 2] as const;

function rampParts(p: PieceShape, removed: number): PiecePart[] {
  const centre = slotCenter(p);
  const half = BUILD.cell / 2;
  const def: ColliderDef = {
    shape: 'ramp',
    x: centre.x,
    z: centre.z,
    y0: p.y,
    y1: p.y + BUILD.level,
    hx: half,
    hz: half,
    yaw: RAMP_YAW[rampAscent(p.rot, removed)],
    thickness: BUILD.rampThickness,
    ...LOOK,
  };
  return [{ def, part: 0 }];
}

/** Collision shapes of a piece with a given removal pattern. */
export function pieceParts(p: PieceShape, removed: number, doorOpen: boolean): PiecePart[] {
  switch (p.type) {
    case 'wall':
      return wallParts(p, removed, doorOpen);
    case 'floor':
      return floorParts(p, removed);
    case 'ramp':
      return rampParts(p, removed);
    case 'roof':
      return roofParts(p, removed);
  }
}

/** The whole outline of a piece, ignoring openings (ramps keep their current direction). */
export function frameParts(p: PieceShape, removed: number): PiecePart[] {
  return pieceParts(p, p.type === 'ramp' ? removed : 0, false);
}

/** Centre of a door wall's opening. */
export function doorCenter(p: PieceShape, removed: number): Vec3 {
  const tw = BUILD.cell / 3;
  return wallPoint(p, (doorColumn(removed) + 0.5) * tw, p.y + BUILD.doorHeight / 2);
}

/**
 * Four corners of an edit tile in world space, for overlays. Triangulate as
 * (0,1,2) and (0,2,3): that follows the faces of ramps and roofs exactly.
 */
export function tileQuad(p: PieceShape, tile: number, removed = 0): Vec3[] {
  const { cols, rows } = TILE_GRID[p.type];
  const col = tile % cols;
  const row = Math.floor(tile / cols);
  if (p.type === 'wall') {
    const tw = BUILD.cell / cols;
    const th = BUILD.level / rows;
    const lo = p.y + (rows - 1 - row) * th;
    return [wallPoint(p, col * tw, lo + th), wallPoint(p, (col + 1) * tw, lo + th), wallPoint(p, (col + 1) * tw, lo), wallPoint(p, col * tw, lo)];
  }
  const w = BUILD.cell / cols;
  const d = BUILD.cell / rows;
  const x0 = p.gx * BUILD.cell + col * w;
  const z0 = p.gz * BUILD.cell + row * d;
  const at = (x: number, z: number): Vec3 => ({ x, y: surfaceHeight(p, x, z, removed), z });
  if (p.type !== 'roof') return [at(x0, z0), at(x0 + w, z0), at(x0 + w, z0 + d), at(x0, z0 + d)];
  // A roof quadrant folds along the line from its outer corner to the apex.
  const c = slotCenter(p);
  const outerX = col === 0 ? x0 : x0 + w;
  const outerZ = row === 0 ? z0 : z0 + d;
  return [at(outerX, outerZ), at(c.x, outerZ), at(c.x, c.z), at(outerX, c.z)];
}

/** The tile containing a point on (or near) a piece. */
export function tileAt(p: PieceShape, point: Vec3): number {
  const { cols, rows } = TILE_GRID[p.type];
  const pick = (v: number, n: number) => clamp(Math.floor(v), 0, n - 1);
  if (p.type === 'wall') {
    const along = p.axis === 'x' ? point.x - p.gx * BUILD.cell : point.z - p.gz * BUILD.cell;
    const col = pick((along / BUILD.cell) * cols, cols);
    const fromBottom = pick(((point.y - p.y) / BUILD.level) * rows, rows);
    return (rows - 1 - fromBottom) * cols + col;
  }
  const col = pick((point.x / BUILD.cell - p.gx) * cols, cols);
  const row = pick((point.z / BUILD.cell - p.gz) * rows, rows);
  return row * cols + col;
}
