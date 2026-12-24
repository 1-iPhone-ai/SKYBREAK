/**
 * The island's ground, as pure functions of position: coastline and beaches,
 * grassy plateau and hills, Mossbank's terraces, levelled building sites, the
 * harbour, trenches, the ravine and the flooded gorge.
 */
import { clamp, lerp, smoothstep } from '../shared/math';
import type { Surface } from '../sim/types';
import { SEABED } from '../sim/world/terrain';
import {
  CHANNELS,
  GORGE_BED,
  GORGE_EXITS,
  GORGE_PATH,
  GORGE_WALL_RUN,
  HARBOR,
  HARBOR_DEPTH,
  HILLS,
  PADS,
  PATHS,
  PLATEAU,
  QUAY,
  RAVINE,
  WATER_LEVEL,
} from './layout';

const BEACH_WIDTH = 16;
const BEACH_TOP = 1.8;

/** Deterministic value noise in [-1, 1]. */
export function noise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * (3 - 2 * fx);
  const v = fz * fz * (3 - 2 * fz);
  const a = lattice(ix, iz);
  const b = lattice(ix + 1, iz);
  const c = lattice(ix, iz + 1);
  const d = lattice(ix + 1, iz + 1);
  return lerp(lerp(a, b, u), lerp(c, d, u), v) * 2 - 1;
}

function lattice(ix: number, iz: number): number {
  let h = Math.imul(ix, 374761393) + Math.imul(iz, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function distToPolyline(x: number, z: number, points: readonly (readonly [number, number])[]): number {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const [ax, az] = points[i]!;
    const [bx, bz] = points[i + 1]!;
    const dx = bx - ax;
    const dz = bz - az;
    const len2 = dx * dx + dz * dz;
    const t = len2 > 0 ? clamp(((x - ax) * dx + (z - az) * dz) / len2, 0, 1) : 0;
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

/** Polylines with a padded bounding box, so most samples skip the distance maths. */
function bounded<T extends { points: readonly (readonly [number, number])[] }>(items: readonly T[], pad: number) {
  return items.map((item) => {
    const xs = item.points.map((p) => p[0]);
    const zs = item.points.map((p) => p[1]);
    return {
      ...item,
      minX: Math.min(...xs) - pad,
      maxX: Math.max(...xs) + pad,
      minZ: Math.min(...zs) - pad,
      maxZ: Math.max(...zs) + pad,
    };
  });
}

const channels = bounded(CHANNELS, 3);
const paths = bounded(PATHS.map((points) => ({ points })), 3);

/** Gorge centre line and half width at `z`, eased between the authored points. */
export function gorgeAt(z: number): { x: number; half: number } {
  const first = GORGE_PATH[0]!;
  if (z <= first.z) return { x: first.x, half: first.half };
  for (let i = 1; i < GORGE_PATH.length; i++) {
    const b = GORGE_PATH[i]!;
    if (z > b.z) continue;
    const a = GORGE_PATH[i - 1]!;
    const t = smoothstep(a.z, b.z, z);
    return { x: lerp(a.x, b.x, t), half: lerp(a.half, b.half, t) };
  }
  const last = GORGE_PATH[GORGE_PATH.length - 1]!;
  return { x: last.x, half: last.half };
}

function ravineCentre(x: number): number {
  return RAVINE.z + 2 * Math.sin(x / 17);
}

/** Terraces step down westward along this wobbling coordinate. */
function terraceU(x: number, z: number): number {
  return x + 5 * Math.sin(z / 21) + 3 * Math.sin(z / 9.5);
}

export const TERRACE_STEPS = [-122, -142, -162, -182] as const;
const TERRACE_LEVELS = [12, 10.4, 8.8, 7.2, 5.6] as const;
/** Rows (by z) where every terrace step is replaced by a walkable earth ramp. */
const TERRACE_RAMPS = [-34, -6, 46, 66] as const;

function terraceLevel(x: number, z: number): number {
  const u = terraceU(x, z);
  const onRamp = TERRACE_RAMPS.some((r) => Math.abs(z - r) <= 3.5);
  let level: number = TERRACE_LEVELS[0];
  for (let i = 0; i < TERRACE_STEPS.length; i++) {
    const edge = TERRACE_STEPS[i]!;
    const below = onRamp ? clamp((edge + 4 - u) / 8, 0, 1) : u < edge ? 1 : 0;
    level -= (TERRACE_LEVELS[i]! - TERRACE_LEVELS[i + 1]!) * below;
  }
  return level;
}

/** Broad lobes of the island outline; the climb to the plateau follows these. */
function landRadius(theta: number): number {
  return 283 + 9 * Math.sin(2 * theta + 0.6) + 7 * Math.sin(5 * theta + 2.1);
}

/** Small coves and headlands on top of the lobes; only the shore itself follows them. */
function coastDetail(theta: number): number {
  // Sampling noise on a circle keeps the coast continuous where the angle wraps.
  const cx = Math.cos(theta);
  const cz = Math.sin(theta);
  return 4 * Math.sin(9 * theta + 0.7) + 7 * noise(9 * cx + 40, 9 * cz - 17) + 3 * noise(23 * cx, 23 * cz);
}

/** 1 where the shore is a limestone cliff instead of a long slope. */
function cliffness(theta: number): number {
  const off = (c: number) => Math.abs(Math.atan2(Math.sin(theta - c), Math.cos(theta - c)));
  return Math.max(1 - smoothstep(0.25, 0.5, off(-2.45)), 1 - smoothstep(0.2, 0.4, off(0.15)));
}

/** Coast, beach, plateau and hills, before anything man-made. */
function naturalHeight(x: number, z: number): number {
  const theta = Math.atan2(z, x);
  const landward = landRadius(theta) - Math.hypot(x, z);
  const inland = landward + coastDetail(theta);
  if (inland < 0) return Math.max(SEABED, inland * 0.22);
  const rise = lerp(52, 9, cliffness(theta));
  const climb = smoothstep(BEACH_WIDTH, BEACH_WIDTH + rise, landward);
  const beach = Math.min(BEACH_TOP, (BEACH_TOP * inland) / BEACH_WIDTH);
  if (climb === 0) return beach;
  let top = PLATEAU + 1.1 * noise(x / 55, z / 55) + 0.35 * noise(x / 16 + 31.7, z / 16 - 12.3);
  for (const hill of HILLS) {
    const d = Math.hypot(x - hill.x, z - hill.z);
    if (d < hill.radius) top += hill.height * smoothstep(hill.radius, 0, d);
  }
  return lerp(beach, top, climb);
}

function terraced(x: number, z: number, h: number): number {
  if (x > -100 || x < -245 || z < -44 || z > 84) return h;
  const mask = smoothstep(-44, -30, z) * (1 - smoothstep(70, 84, z)) * (1 - smoothstep(-108, -100, x));
  let target = terraceLevel(x, z);
  if (x < -196) target = Math.min(target, h);
  return lerp(h, target, mask);
}

const padHeights = PADS.map((p) => (p.height === 'local' ? naturalHeight((p.x0 + p.x1) / 2, (p.z0 + p.z1) / 2) : p.height));

function levelled(x: number, z: number, h: number): number {
  for (let i = 0; i < PADS.length; i++) {
    const p = PADS[i]!;
    const reach = p.blend + (p.radius ?? 0);
    if (x <= p.x0 - reach || x >= p.x1 + reach || z <= p.z0 - reach || z >= p.z1 + reach) continue;
    const dx = Math.max(p.x0 - x, 0, x - p.x1);
    const dz = Math.max(p.z0 - z, 0, z - p.z1);
    const d = Math.max(0, Math.hypot(dx, dz) - (p.radius ?? 0));
    if (d < p.blend) h = lerp(h, padHeights[i]!, 1 - smoothstep(0, p.blend, d));
  }
  return h;
}

/** The raised start pad of the practice course, with a gentle run-up slope to the east. */
function practiceMound(x: number, z: number, h: number): number {
  if (x > -62 || x < -92) return h;
  const along = clamp((-62 - x) / 10, 0, 1) * clamp((x + 92) / 6, 0, 1);
  const across = clamp((14 - Math.abs(z + 9)) / 4, 0, 1);
  return h + 1.5 * along * across;
}

/**
 * Deep water below the quay's south and east walls: a sheltered basin with a
 * mouth to the open sea in the south-east.
 */
function harbour(x: number, z: number, h: number): number {
  if (x < 80 || z < 100 || (x <= QUAY.x1 && z <= QUAY.z1)) return h;
  const ragged = 3 * noise(x / 13, z / 13);
  let amount = 0;
  for (const basin of HARBOR) {
    const d = distToPolyline(x, z, basin.line) + ragged;
    amount = Math.max(amount, smoothstep(basin.radius + 4, basin.radius - 4, d));
  }
  return amount > 0 ? lerp(h, Math.min(h, HARBOR_DEPTH), amount) : h;
}

function trenched(x: number, z: number, h: number): number {
  let depth = 0;
  for (const c of channels) {
    if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
    const d = distToPolyline(x, z, c.points);
    depth = Math.max(depth, c.depth * clamp((1.8 - d) / 0.6, 0, 1));
  }
  return h - depth;
}

function ravine(x: number, z: number, h: number): number {
  if (x < RAVINE.x0 || x > RAVINE.x1 + 4 || Math.abs(z - RAVINE.z) > RAVINE.half + 3) return h;
  const d = Math.abs(z - ravineCentre(x));
  if (d >= RAVINE.half) return h;
  const fill = clamp((x - RAVINE.rampStart) / (RAVINE.x1 - RAVINE.rampStart), 0, 1);
  const bed = lerp(RAVINE.bed + 0.25 * noise(x / 6, z / 6), h, fill);
  const wall = clamp((d - (RAVINE.half - RAVINE.wallRun)) / RAVINE.wallRun, 0, 1);
  return Math.min(h, lerp(bed, h, wall));
}

function gorge(x: number, z: number, h: number): number {
  const g = gorgeAt(z);
  const d = Math.abs(x - g.x);
  if (d >= g.half) return h;
  const bed = GORGE_BED + 0.5 * noise(x / 7, z / 7);
  const wall = clamp((d - (g.half - GORGE_WALL_RUN)) / GORGE_WALL_RUN, 0, 1);
  return Math.min(h, lerp(bed, h, wall));
}

function gorgeExits(x: number, z: number, h: number): number {
  for (const exit of GORGE_EXITS) {
    const off = Math.abs(z - exit.z);
    if (off >= 9) continue;
    const out = (x - gorgeAt(z).x) * exit.side;
    if (out <= 2) continue;
    const slope = -5 + (out - 4) * 0.45;
    if (slope < h) h = lerp(h, slope, 1 - smoothstep(6, 9, off));
  }
  return h;
}

export function terrainHeight(x: number, z: number): number {
  let h = naturalHeight(x, z);
  h = terraced(x, z, h);
  h = levelled(x, z, h);
  h = practiceMound(x, z, h);
  h = harbour(x, z, h);
  h = trenched(x, z, h);
  h = ravine(x, z, h);
  h = gorge(x, z, h);
  return gorgeExits(x, z, h);
}

export function terrainSurface(x: number, z: number, h: number, slope: number): Surface {
  const g = gorgeAt(z);
  const inGorge = Math.abs(x - g.x) < g.half + 0.5;
  if (h < WATER_LEVEL - 0.3) return inGorge ? 'gravel' : 'sand';
  if (slope > 0.72) return 'stone';
  if (x >= QUAY.x0 && x <= QUAY.x1 && z >= QUAY.z0 && z <= QUAY.z1) return 'stone';
  for (const c of channels) {
    if (x < c.minX || x > c.maxX || z < c.minZ || z > c.maxZ) continue;
    if (distToPolyline(x, z, c.points) < 1.5) return 'gravel';
  }
  if (x >= RAVINE.x0 && x <= RAVINE.x1 && Math.abs(z - ravineCentre(x)) < RAVINE.half - 1) return 'gravel';
  if (inGorge) return 'stone';
  if (h < 2.2) return 'sand';
  for (const p of paths) {
    if (x < p.minX || x > p.maxX || z < p.minZ || z > p.maxZ) continue;
    if (distToPolyline(x, z, p.points) < 1.8) return 'gravel';
  }
  return 'grass';
}
