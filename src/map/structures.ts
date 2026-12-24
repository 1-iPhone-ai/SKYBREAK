/** Reusable island structures: huts, crates, containers, rocks, walls, mesas and wind turbines. */
import { v3, yawFromDir } from '../shared/math';
import { STRUCTURE_HP } from '../sim/tuning';
import type { ColliderDef } from '../sim/world/collider';
import { MAT, block, box, slope, type MapBuilder } from './builder';
import { WIND, type HutSite, type MesaSite, type Side } from './layout';

/** Decor yaw facing into the wind (rotors). */
const UPWIND_YAW = yawFromDir(-WIND.x, -WIND.z);
/** Decor yaw pointing where the wind blows (ribbons, flags, windsocks, grass). */
export const DOWNWIND_YAW = yawFromDir(WIND.x, WIND.z);

/** A breakable wooden crate that leaves a low splintered base. */
export function crate(b: MapBuilder, x: number, z: number, floor: number, size = 1.2): number {
  const h = size / 2;
  return b.destructible('crate', STRUCTURE_HP.crate, [box(x - h, x + h, floor, floor + size, z - h, z + h, MAT.crate)], {
    rubble: [box(x - h, x + h, floor, floor + 0.35, z - h, z + h, MAT.rubble)],
  });
}

/** A shipping container: long static cover, low enough to mantle onto. */
export function container(b: MapBuilder, x: number, z: number, floor: number, alongX: boolean): void {
  const hx = alongX ? 3 : 1.2;
  const hz = alongX ? 1.2 : 3;
  b.add(box(x - hx, x + hx, floor, floor + 2.4, z - hz, z + hz, MAT.copper));
}

const HUT_SIZE = { hx: 3, hz: 2.5, wall: 0.25, height: 2.9 } as const;

/**
 * A one-room hut with a doorway. Breakable huts have destructible walls whose
 * loss (two or more) brings the roof down.
 */
export function hut(b: MapBuilder, site: HutSite, floor = b.ground(site.x, site.z)): void {
  const { x, z, door, breakable } = site;
  const { hx, hz, wall: t, height } = HUT_SIZE;
  const top = floor + height;
  const base = floor - 0.4;
  const x0 = x - hx;
  const x1 = x + hx;
  const z0 = z - hz;
  const z1 = z + hz;
  const m = breakable ? MAT.panel : MAT.limestone;

  const sides: Record<Side, { along: 'x' | 'z'; a: number; b: number; lo: number; hi: number }> = {
    n: { along: 'x', a: x0, b: x1, lo: z0, hi: z0 + t },
    s: { along: 'x', a: x0, b: x1, lo: z1 - t, hi: z1 },
    w: { along: 'z', a: z0 + t, b: z1 - t, lo: x0, hi: x0 + t },
    e: { along: 'z', a: z0 + t, b: z1 - t, lo: x1 - t, hi: x1 },
  };
  const piece = (s: Side, from: number, to: number, y0: number, y1: number, material = m): ColliderDef => {
    const side = sides[s];
    return side.along === 'x' ? box(from, to, y0, y1, side.lo, side.hi, material) : box(side.lo, side.hi, y0, y1, from, to, material);
  };

  const walls: number[] = [];
  for (const s of ['n', 's', 'w', 'e'] as const) {
    const { a, b: end } = sides[s];
    const mid = (a + end) / 2;
    const parts =
      s === door
        ? [piece(s, a, mid - 1.1, base, top), piece(s, mid + 1.1, end, base, top), piece(s, mid - 1.1, mid + 1.1, floor + 2.35, top)]
        : [piece(s, a, end, base, top)];
    if (breakable) {
      const rubble = piece(s, a + 0.2, mid - (s === door ? 1.2 : -0.6), base, floor + 0.7, MAT.rubble);
      walls.push(b.destructible('panel', STRUCTURE_HP.panel, parts, { rubble: [rubble] }));
    } else {
      b.add(...parts);
    }
  }

  const roof = box(x0 - 0.2, x1 + 0.2, top, top + 0.25, z0 - 0.2, z1 + 0.2, MAT.roof);
  if (breakable) b.destructible('roof', STRUCTURE_HP.roof, [roof], { requires: { ids: walls, min: 3 } });
  else b.add(roof);
  b.reserve(x, z, 4.5);
}

/** A boulder sunk into the ground, `height` above the ground at its centre. */
export function rock(b: MapBuilder, x: number, z: number, hx: number, hz: number, height: number, yaw: number): void {
  const reach = Math.max(hx, hz);
  const low = b.lowGround(x, z, reach, reach);
  b.add(block(x, z, hx, hz, low - 0.4, b.ground(x, z) + height, yaw, MAT.rock));
}

/** A broken limestone wall in short lengths that follow the ground. */
export function lowWall(b: MapBuilder, x: number, z: number, length: number, yaw: number, height = 1.1): void {
  const pieces = Math.max(1, Math.round(length / 3));
  const step = length / pieces;
  const dx = Math.sin(yaw);
  const dz = Math.cos(yaw);
  for (let i = 0; i < pieces; i++) {
    const s = -length / 2 + step * (i + 0.5);
    const px = x + dx * s;
    const pz = z + dz * s;
    const low = b.lowGround(px, pz, step / 2, step / 2);
    b.add(block(px, pz, 0.25, step / 2 - 0.02, low - 0.3, b.ground(px, pz) + height, yaw, MAT.limestone));
  }
}

const RAMP_DIR: Record<Side, readonly [number, number]> = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };

/** A flat-topped limestone outcrop with a permanent ramp and a little cover on top. */
export function mesa(b: MapBuilder, site: MesaSite): void {
  const { x, z, hx, hz, height, ramp } = site;
  const floor = b.ground(x, z);
  const top = floor + height;
  b.add(box(x - hx, x + hx, floor - 0.8, top, z - hz, z + hz, MAT.limestone));
  const [dx, dz] = RAMP_DIR[ramp];
  const edge = dx !== 0 ? hx : hz;
  const run = height * 1.8;
  const from = v3(x + dx * (edge + run), floor, z + dz * (edge + run));
  const to = v3(x + dx * edge, top, z + dz * edge);
  b.add(slope(from, to, 2.6, MAT.stone));
  // Cover on the side away from the ramp.
  b.add(block(x - dx * (edge - 0.9), z - dz * (edge - 0.9), 0.8, 0.8, top, top + 1.1, 0.4, MAT.rock));
  b.reserve(from.x, from.z, 2);
  b.reserve(x, z, Math.max(hx, hz) + 1);
}

/** A small wind turbine: a climb-proof pole, a chest-high nacelle housing and a rotor. */
export function windTurbine(b: MapBuilder, x: number, z: number, height = 11): void {
  const floor = b.ground(x, z);
  b.add(box(x - 0.3, x + 0.3, floor - 0.5, floor + height, z - 0.3, z + 0.3, MAT.turbine, { climbable: false }));
  b.add(box(x + 0.3, x + 2.3, floor - 0.3, floor + 1.3, z - 0.7, z + 0.7, MAT.turbine));
  b.decorate('rotor', x, floor + height, z, UPWIND_YAW, height / 11);
  b.decorate('ribbon', x, floor + 2.4, z, DOWNWIND_YAW, 1);
  b.reserve(x, z, 3);
}
