/**
 * Turns collision shapes (box, ramp slab, clipped pyramid) into triangles that
 * match the collision exactly. Coordinates are relative to the shape's
 * footprint centre with yaw applied by the caller's transform.
 */
import { Matrix4 } from 'three';
import type { ColliderDef } from '../../sim/world/collider';
import { GeoBuilder, type FaceStyle } from './builder';

export interface SolidStyles {
  side: FaceStyle;
  top: FaceStyle;
  bottom?: FaceStyle;
}

/** World transform of a collider: footprint centre + yaw (heights stay absolute). */
export function colliderMatrix(def: ColliderDef, out = new Matrix4()): Matrix4 {
  return out.makeRotationY(def.yaw ?? 0).setPosition(def.x, 0, def.z);
}

/** Adds the exact surface of `def` in local footprint coordinates (no yaw/x/z). */
export function addSolidLocal(b: GeoBuilder, def: ColliderDef, styles: SolidStyles, y0 = def.y0, y1 = def.y1): void {
  const { hx, hz } = def;
  if (def.shape === 'box') {
    b.box(0, (y0 + y1) / 2, 0, hx, (y1 - y0) / 2, hz, styles.side, styles.top);
  } else if (def.shape === 'ramp') {
    addRamp(b, hx, hz, y0, y1, def.thickness, styles);
  } else {
    addPyramid(b, hx, hz, y0, y1, def.apex, styles);
  }
}

export function addRamp(
  b: GeoBuilder,
  hx: number,
  hz: number,
  y0: number,
  y1: number,
  thickness: number | undefined,
  styles: SolidStyles,
): void {
  // Without a thickness the wedge is solid down to y0 (matching the collision planes).
  const b0 = thickness !== undefined ? y0 - thickness : y0;
  const b1 = thickness !== undefined ? y1 - thickness : y0;
  const sh = b.faceShade;
  b.quad([-hx, y0, -hz], [-hx, y1, hz], [hx, y1, hz], [hx, y0, -hz], styles.top, [sh.top, sh.top, sh.top, sh.top]);
  b.quad([-hx, b0, -hz], [hx, b0, -hz], [hx, b1, hz], [-hx, b1, hz], styles.bottom ?? styles.side, [sh.bottom, sh.bottom, sh.bottom, sh.bottom]);
  b.quad([hx, b1, hz], [hx, b0, -hz], [hx, y0, -hz], [hx, y1, hz], styles.side, [sh.side, sh.side, sh.side, sh.side]);
  b.quad([-hx, b0, -hz], [-hx, b1, hz], [-hx, y1, hz], [-hx, y0, -hz], styles.side, [sh.sideB, sh.sideB, sh.sideB, sh.sideB]);
  b.quad([-hx, b1, hz], [hx, b1, hz], [hx, y1, hz], [-hx, y1, hz], styles.side, [sh.side, sh.side, sh.side, sh.side]);
  b.quad([hx, b0, -hz], [-hx, b0, -hz], [-hx, y0, -hz], [hx, y0, -hz], styles.side, [sh.sideB, sh.sideB, sh.sideB, sh.sideB]);
}

type P2 = [number, number];

/** Sutherland-Hodgman clip of a convex polygon by a*x + b*z + c >= 0. */
function clip(poly: P2[], a: number, b: number, c: number): P2[] {
  const out: P2[] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]!;
    const q = poly[(i + 1) % poly.length]!;
    const fp = a * p[0] + b * p[1] + c;
    const fq = a * q[0] + b * q[1] + c;
    if (fp >= -1e-9) out.push(p);
    if (fp * fq < -1e-12) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/** Height function planes of a (possibly clipped) peaked roof: y = c + ax*x + az*z. */
export function pyramidPlanes(
  hx: number,
  hz: number,
  y0: number,
  y1: number,
  apex?: { x: number; z: number; hx: number; hz: number },
): { c: number; ax: number; az: number }[] {
  const a = apex ?? { x: 0, z: 0, hx, hz };
  const rise = y1 - y0;
  const kx = rise / a.hx;
  const kz = rise / a.hz;
  return [
    { c: y1 + kx * a.x, ax: -kx, az: 0 },
    { c: y1 - kx * a.x, ax: kx, az: 0 },
    { c: y1 + kz * a.z, ax: 0, az: -kz },
    { c: y1 - kz * a.z, ax: 0, az: kz },
  ];
}

export function addPyramid(
  b: GeoBuilder,
  hx: number,
  hz: number,
  y0: number,
  y1: number,
  apex: { x: number; z: number; hx: number; hz: number } | undefined,
  styles: SolidStyles,
): void {
  const planes = pyramidPlanes(hx, hz, y0, y1, apex);
  const sh = b.faceShade;
  const shades = [sh.side, sh.sideB, sh.side, sh.sideB];
  for (let i = 0; i < 4; i++) {
    const pi = planes[i]!;
    let poly: P2[] = [
      [-hx, -hz],
      [-hx, hz],
      [hx, hz],
      [hx, -hz],
    ];
    for (let j = 0; j < 4 && poly.length >= 3; j++) {
      if (j === i) continue;
      const pj = planes[j]!;
      poly = clip(poly, pj.ax - pi.ax, pj.az - pi.az, pj.c - pi.c);
    }
    if (poly.length < 3) continue;
    // Clip to where the slope is above the base.
    poly = clip(poly, pi.ax, pi.az, pi.c - y0);
    if (poly.length < 3) continue;
    const h = (p: P2) => pi.c + pi.ax * p[0] + pi.az * p[1];
    const s = shades[i]! * 1.04;
    for (let k = 1; k + 1 < poly.length; k++) {
      const p0 = poly[0]!;
      const p1 = poly[k]!;
      const p2 = poly[k + 1]!;
      // The clip keeps the rectangle's winding (counter-clockwise seen from above).
      b.tri(p0[0], h(p0), p0[1], p1[0], h(p1), p1[1], p2[0], h(p2), p2[1], styles.top, s, s, s);
    }
    // Vertical skirts where this slope meets the footprint edge above the base.
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k]!;
      const q = poly[(k + 1) % poly.length]!;
      const onEdge =
        (Math.abs(p[0] - hx) < 1e-6 && Math.abs(q[0] - hx) < 1e-6) ||
        (Math.abs(p[0] + hx) < 1e-6 && Math.abs(q[0] + hx) < 1e-6) ||
        (Math.abs(p[1] - hz) < 1e-6 && Math.abs(q[1] - hz) < 1e-6) ||
        (Math.abs(p[1] + hz) < 1e-6 && Math.abs(q[1] + hz) < 1e-6);
      if (!onEdge) continue;
      const hp = h(p);
      const hq = h(q);
      if (hp - y0 < 1e-4 && hq - y0 < 1e-4) continue;
      b.quad([p[0], y0, p[1]], [q[0], y0, q[1]], [q[0], hq, q[1]], [p[0], hp, p[1]], styles.side, [sh.sideB, sh.sideB, sh.side, sh.side]);
    }
  }
  b.quad([-hx, y0, -hz], [hx, y0, -hz], [hx, y0, hz], [-hx, y0, hz], styles.bottom ?? styles.side, [sh.bottom, sh.bottom, sh.bottom, sh.bottom]);
}
