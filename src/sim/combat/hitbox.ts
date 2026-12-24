/** Ray tests against actor hitboxes: a body capsule plus a head sphere. */
import type { Vec3 } from '../../shared/math';
import type { Actor } from '../types';

export const HEAD_RADIUS = 0.2;
const BODY_RADIUS = 0.36;

export function headCenter(a: Actor, pos: Vec3 = a.pos): Vec3 {
  return { x: pos.x, y: pos.y + a.height - 0.18, z: pos.z };
}

export function chestPoint(a: Actor, pos: Vec3 = a.pos): Vec3 {
  return { x: pos.x, y: pos.y + a.height * 0.62, z: pos.z };
}

function raySphere(o: Vec3, d: Vec3, c: Vec3, r: number): number | null {
  const ox = o.x - c.x;
  const oy = o.y - c.y;
  const oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const cc = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t = -b - s;
  if (t >= 0) return t;
  return -b + s >= 0 ? 0 : null;
}

/** Ray against a vertical capsule whose segment spans y0..y1. */
function rayVerticalCapsule(o: Vec3, d: Vec3, x: number, z: number, y0: number, y1: number, r: number): number | null {
  let best: number | null = null;
  const ox = o.x - x;
  const oz = o.z - z;
  const a = d.x * d.x + d.z * d.z;
  if (a > 1e-9) {
    const b = ox * d.x + oz * d.z;
    const c = ox * ox + oz * oz - r * r;
    const disc = b * b - a * c;
    if (disc >= 0) {
      let t = (-b - Math.sqrt(disc)) / a;
      if (t < 0 && c <= 0) t = 0;
      if (t >= 0) {
        const y = o.y + d.y * t;
        if (y >= y0 && y <= y1) best = t;
      }
    }
  }
  for (const cy of [y0, y1]) {
    const t = raySphere(o, d, { x, y: cy, z }, r);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

/** Distance along a normalized ray to the actor, and whether it is a headshot. */
export function rayActor(o: Vec3, d: Vec3, maxDist: number, a: Actor, pos: Vec3 = a.pos): { t: number; head: boolean } | null {
  // Cheap reject: distance from the ray to the actor's vertical axis.
  const mx = pos.x - o.x;
  const my = pos.y + a.height / 2 - o.y;
  const mz = pos.z - o.z;
  const along = mx * d.x + my * d.y + mz * d.z;
  if (along < -2 || along > maxDist + 2) return null;
  const px = mx - d.x * along;
  const py = my - d.y * along;
  const pz = mz - d.z * along;
  if (px * px + py * py + pz * pz > (a.height / 2 + 0.6) ** 2) return null;

  const headT = raySphere(o, d, headCenter(a, pos), HEAD_RADIUS);
  const top = a.height - 0.36;
  const bodyT = rayVerticalCapsule(o, d, pos.x, pos.z, pos.y + BODY_RADIUS * 0.8, pos.y + Math.max(BODY_RADIUS, top - BODY_RADIUS), BODY_RADIUS);
  let t: number | null = bodyT;
  let head = false;
  if (headT !== null && (t === null || headT <= t + 0.05)) {
    t = headT;
    head = true;
  }
  if (t === null || t > maxDist) return null;
  return { t, head };
}
