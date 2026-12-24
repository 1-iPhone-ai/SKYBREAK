/**
 * Every collidable thing is a convex solid with a rotated rectangular footprint:
 * a box, a (possibly thin) ramp slab, or a peaked-roof pyramid. One shape family
 * keeps raycasts, standing checks and push-out consistent.
 */
import type { Surface } from '../types';

export type ColliderShape = 'box' | 'ramp' | 'pyramid';

/** Rendering hint; the simulation ignores it. */
export type VisualKind =
  | 'limestone'
  | 'stone'
  | 'rock'
  | 'copper'
  | 'metal'
  | 'wood'
  | 'deck'
  | 'rail'
  | 'beam'
  | 'turbine'
  | 'dam'
  | 'panel'
  | 'crate'
  | 'roof'
  | 'warehouse'
  | 'rubble'
  | 'mast'
  | 'brace'
  | 'walkway'
  | 'channel'
  | 'tank'
  | 'solar'
  | 'bunker'
  | 'sandbag'
  | 'piece'
  | 'invisible';

export interface ColliderDef {
  shape: ColliderShape;
  /** Footprint centre. */
  x: number;
  z: number;
  /** Box: bottom/top. Ramp: top height at the low (-z local) and high (+z local) ends. Pyramid: base and apex. */
  y0: number;
  y1: number;
  /** Footprint half extents in local space. */
  hx: number;
  hz: number;
  /** Rotation about +Y (radians); local +z is the ramp's uphill direction. */
  yaw?: number;
  /** Ramp slab thickness; omitted means solid down to y0. */
  thickness?: number;
  /** Pyramid only: apex geometry when this footprint is a clipped part of a larger roof (local offsets). */
  apex?: { x: number; z: number; hx: number; hz: number };
  surface: Surface;
  visual: VisualKind;
  solid?: boolean;
  shots?: boolean;
  sight?: boolean;
  /** May be vaulted or mantled (default true). */
  climbable?: boolean;
}

export type ColliderOwnerKind = 'static' | 'piece' | 'destructible' | 'tower' | 'node';

export interface ColliderOwner {
  kind: ColliderOwnerKind;
  id: number;
  /** Sub-part, e.g. brace index or door. */
  part?: number;
}

export interface Collider {
  id: number;
  owner: ColliderOwner;
  def: ColliderDef;
  cos: number;
  sin: number;
  solid: boolean;
  shots: boolean;
  sight: boolean;
  climbable: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  minY: number;
  maxY: number;
  /** Half-space planes in local space, packed [nx, ny, nz, d] with n·p <= d inside. */
  planes: Float64Array;
}

export function makeCollider(id: number, def: ColliderDef, owner: ColliderOwner): Collider {
  const yaw = def.yaw ?? 0;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const ex = Math.abs(def.hx * cos) + Math.abs(def.hz * sin);
  const ez = Math.abs(def.hx * sin) + Math.abs(def.hz * cos);
  const minY =
    def.shape === 'ramp' && def.thickness !== undefined ? Math.min(def.y0, def.y1) - def.thickness : def.y0;
  const maxY = Math.max(def.y0, def.y1);

  const planes: number[] = [];
  const add = (nx: number, ny: number, nz: number, d: number) => planes.push(nx, ny, nz, d);
  add(1, 0, 0, def.hx);
  add(-1, 0, 0, def.hx);
  add(0, 0, 1, def.hz);
  add(0, 0, -1, def.hz);
  if (def.shape === 'box') {
    add(0, 1, 0, def.y1);
    add(0, -1, 0, -def.y0);
  } else if (def.shape === 'ramp') {
    const k = (def.y1 - def.y0) / (2 * def.hz);
    const mid = def.y0 + k * def.hz;
    add(0, 1, -k, mid);
    if (def.thickness !== undefined) add(0, -1, k, -(mid - def.thickness));
    else add(0, -1, 0, -def.y0);
  } else {
    const a = def.apex ?? { x: 0, z: 0, hx: def.hx, hz: def.hz };
    const rise = def.y1 - def.y0;
    const kx = rise / a.hx;
    const kz = rise / a.hz;
    add(kx, 1, 0, def.y1 + kx * a.x);
    add(-kx, 1, 0, def.y1 - kx * a.x);
    add(0, 1, kz, def.y1 + kz * a.z);
    add(0, 1, -kz, def.y1 - kz * a.z);
    add(0, -1, 0, -def.y0);
  }

  return {
    id,
    owner,
    def,
    cos,
    sin,
    solid: def.solid ?? true,
    shots: def.shots ?? true,
    sight: def.sight ?? true,
    climbable: def.climbable ?? true,
    minX: def.x - ex,
    maxX: def.x + ex,
    minZ: def.z - ez,
    maxZ: def.z + ez,
    minY,
    maxY,
    planes: new Float64Array(planes),
  };
}

export function toLocalX(c: Collider, x: number, z: number): number {
  return (x - c.def.x) * c.cos - (z - c.def.z) * c.sin;
}
export function toLocalZ(c: Collider, x: number, z: number): number {
  return (x - c.def.x) * c.sin + (z - c.def.z) * c.cos;
}
export function toWorld(c: Collider, lx: number, lz: number): { x: number; z: number } {
  return { x: c.def.x + lx * c.cos + lz * c.sin, z: c.def.z - lx * c.sin + lz * c.cos };
}

/** Top surface height at a local footprint point (clamped to the footprint). */
export function topAtLocal(c: Collider, lx: number, lz: number): number {
  const d = c.def;
  if (d.shape === 'box') return d.y1;
  if (d.shape === 'ramp') {
    const t = Math.min(1, Math.max(0, (lz + d.hz) / (2 * d.hz)));
    return d.y0 + (d.y1 - d.y0) * t;
  }
  const a = d.apex ?? { x: 0, z: 0, hx: d.hx, hz: d.hz };
  const q = Math.max(Math.abs(lx - a.x) / a.hx, Math.abs(lz - a.z) / a.hz);
  return d.y0 + (d.y1 - d.y0) * (1 - Math.min(1, q));
}

/** Bottom surface height at a local footprint point. */
export function bottomAtLocal(c: Collider, lx: number, lz: number): number {
  const d = c.def;
  if (d.shape === 'ramp' && d.thickness !== undefined) return topAtLocal(c, lx, lz) - d.thickness;
  return d.y0;
}
