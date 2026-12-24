/**
 * Authoring helpers: collider primitives in world coordinates and a builder that
 * collects everything placed on the island.
 */
import type { Vec3 } from '../shared/math';
import { v3 } from '../shared/math';
import type { Surface } from '../sim/types';
import type { ColliderDef, VisualKind } from '../sim/world/collider';
import type { Terrain } from '../sim/world/terrain';
import type { CacheSpot, DecorDef, DecorKind, DestructibleDef, LootSpot, SalvageNodeDef } from './types';

export interface Material {
  visual: VisualKind;
  surface: Surface;
}

const mat = (visual: VisualKind, surface: Surface): Material => ({ visual, surface });

export const MAT = {
  limestone: mat('limestone', 'stone'),
  stone: mat('stone', 'stone'),
  rock: mat('rock', 'stone'),
  dam: mat('dam', 'stone'),
  walkway: mat('walkway', 'metal'),
  metal: mat('metal', 'metal'),
  copper: mat('copper', 'metal'),
  turbine: mat('turbine', 'metal'),
  mast: mat('mast', 'metal'),
  brace: mat('brace', 'metal'),
  rail: mat('rail', 'metal'),
  beam: mat('beam', 'metal'),
  deck: mat('deck', 'wood'),
  wood: mat('wood', 'wood'),
  crate: mat('crate', 'wood'),
  warehouse: mat('warehouse', 'stone'),
  panel: mat('panel', 'wood'),
  roof: mat('roof', 'metal'),
  rubble: mat('rubble', 'gravel'),
  channel: mat('channel', 'gravel'),
  tank: mat('tank', 'metal'),
  solar: mat('solar', 'metal'),
  bunker: mat('bunker', 'stone'),
  sandbag: mat('sandbag', 'sand'),
  /** Blocks like a tree trunk; the renderer draws the tree from its decor entry. */
  trunk: mat('invisible', 'wood'),
  /** Likewise for a moored boat's hull and cabin. */
  hull: mat('invisible', 'wood'),
} as const;

export type Extra = Partial<Pick<ColliderDef, 'thickness' | 'climbable' | 'solid' | 'shots' | 'sight'>>;

/** Axis-aligned box from its min/max corners. */
export function box(
  x0: number,
  x1: number,
  y0: number,
  y1: number,
  z0: number,
  z1: number,
  m: Material,
  extra: Extra = {},
): ColliderDef {
  return {
    shape: 'box',
    x: (x0 + x1) / 2,
    z: (z0 + z1) / 2,
    y0,
    y1,
    hx: (x1 - x0) / 2,
    hz: (z1 - z0) / 2,
    surface: m.surface,
    visual: m.visual,
    ...extra,
  };
}

/** Box centred at (x, z) with half extents, rotated by `yaw`. */
export function block(
  x: number,
  z: number,
  hx: number,
  hz: number,
  y0: number,
  y1: number,
  yaw: number,
  m: Material,
  extra: Extra = {},
): ColliderDef {
  return { shape: 'box', x, z, y0, y1, hx, hz, yaw, surface: m.surface, visual: m.visual, ...extra };
}

/** Beam or wall of `thickness` running along the ground line from (ax, az) to (bx, bz). */
export function strut(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  y0: number,
  y1: number,
  thickness: number,
  m: Material,
  extra: Extra = {},
): ColliderDef {
  const dx = bx - ax;
  const dz = bz - az;
  return block((ax + bx) / 2, (az + bz) / 2, thickness / 2, Math.hypot(dx, dz) / 2, y0, y1, Math.atan2(dx, dz), m, extra);
}

/**
 * Ramp whose top surface runs from `from` to `to`. Solid ramps (no thickness)
 * must be given low end first, since their underside is flat at `from.y`.
 */
export function slope(from: Vec3, to: Vec3, width: number, m: Material, extra: Extra = {}): ColliderDef {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return {
    shape: 'ramp',
    x: (from.x + to.x) / 2,
    z: (from.z + to.z) / 2,
    y0: from.y,
    y1: to.y,
    hx: width / 2,
    hz: Math.hypot(dx, dz) / 2,
    yaw: Math.atan2(dx, dz),
    surface: m.surface,
    visual: m.visual,
    ...extra,
  };
}

export interface DestructibleOptions {
  requires?: DestructibleDef['requires'];
  rubble?: ColliderDef[];
  label?: string;
}

interface Disc {
  x: number;
  z: number;
  r: number;
}

/** Collects the island's contents; ids are assigned in insertion order. */
export class MapBuilder {
  readonly colliders: ColliderDef[] = [];
  readonly destructibles: DestructibleDef[] = [];
  readonly decor: DecorDef[] = [];
  readonly lootSpots: LootSpot[] = [];
  readonly caches: CacheSpot[] = [];
  readonly nodes: SalvageNodeDef[] = [];
  /** Spots scatter must leave open: pickups, spawns, paths, landing zones. */
  private readonly reserved: Disc[] = [];

  constructor(readonly terrain: Terrain) {}

  ground(x: number, z: number): number {
    return this.terrain.heightAt(x, z);
  }

  /** Lowest ground under a square footprint, for foundations that must not float. */
  lowGround(x: number, z: number, hx: number, hz: number): number {
    let low = this.ground(x, z);
    for (const dx of [-hx, 0, hx]) for (const dz of [-hz, 0, hz]) low = Math.min(low, this.ground(x + dx, z + dz));
    return low;
  }

  add(...defs: ColliderDef[]): void {
    this.colliders.push(...defs);
  }

  destructible(
    kind: DestructibleDef['kind'],
    hp: number,
    colliders: ColliderDef[],
    options: DestructibleOptions = {},
  ): number {
    const id = this.destructibles.length;
    this.destructibles.push({ id, kind, hp, colliders, ...options });
    return id;
  }

  loot(x: number, y: number, z: number, role: LootSpot['role'], landmark: string | null): void {
    this.lootSpots.push({ x, y, z, landmark, role });
    this.reserve(x, z, 0.8);
  }

  cache(x: number, y: number, z: number, yaw: number): void {
    this.caches.push({ x, y, z, yaw });
    this.reserve(x, z, 1.2);
  }

  node(x: number, y: number, z: number, yaw: number): number {
    const id = this.nodes.length;
    this.nodes.push({ id, x, y, z, yaw });
    this.reserve(x, z, 1.6);
    return id;
  }

  decorate(kind: DecorKind, x: number, y: number, z: number, yaw = 0, scale = 1, text?: string): void {
    this.decor.push(text === undefined ? { kind, x, y, z, yaw, scale } : { kind, x, y, z, yaw, scale, text });
  }

  reserve(x: number, z: number, r: number): void {
    this.reserved.push({ x, z, r });
  }

  reservePath(points: readonly (readonly [number, number])[], r: number): void {
    for (let i = 0; i + 1 < points.length; i++) {
      const [ax, az] = points[i]!;
      const [bx, bz] = points[i + 1]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / r));
      for (let s = 0; s <= steps; s++) this.reserve(ax + ((bx - ax) * s) / steps, az + ((bz - az) * s) / steps, r);
    }
  }

  /** Whether a disc is free of reserved spots. */
  unreserved(x: number, z: number, r: number): boolean {
    return this.reserved.every((d) => Math.hypot(x - d.x, z - d.z) >= d.r + r);
  }

  /** Whether no collider footprint (including destructibles) comes within `r` of (x, z). */
  unobstructed(x: number, z: number, r: number): boolean {
    const hits = (c: ColliderDef): boolean => {
      // Cheap rejection first: no footprint reaches further than hx + hz from its centre.
      const extent = c.hx + c.hz + r;
      if (Math.abs(x - c.x) > extent || Math.abs(z - c.z) > extent) return false;
      const cos = Math.cos(c.yaw ?? 0);
      const sin = Math.sin(c.yaw ?? 0);
      const lx = (x - c.x) * cos - (z - c.z) * sin;
      const lz = (x - c.x) * sin + (z - c.z) * cos;
      const dx = Math.max(0, Math.abs(lx) - c.hx);
      const dz = Math.max(0, Math.abs(lz) - c.hz);
      return dx * dx + dz * dz < r * r;
    };
    return !this.colliders.some(hits) && !this.destructibles.some((d) => d.colliders.some(hits));
  }

  /** The closest open, level, dry ground to (x, z), searching outward in rings. */
  openGround(x: number, z: number, r = 0.8): Vec3 {
    for (let ring = 0; ring <= 24; ring++) {
      const radius = ring * 0.75;
      const steps = ring === 0 ? 1 : 12;
      for (let k = 0; k < steps; k++) {
        const a = (k / steps) * Math.PI * 2;
        const px = x + Math.cos(a) * radius;
        const pz = z + Math.sin(a) * radius;
        const py = this.ground(px, pz);
        const tilt = Math.acos(Math.min(1, this.terrain.normalAt(px, pz).y));
        if (py > 0.8 && tilt < 0.5 && this.unreserved(px, pz, 0.2) && this.unobstructed(px, pz, r)) return v3(px, py, pz);
      }
    }
    throw new Error(`no open ground near ${x}, ${z}`);
  }
}
