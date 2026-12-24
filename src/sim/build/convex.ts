/**
 * Geometry tests against collider shapes that need not be in the world: rays
 * against a piece's outline, point containment, and exact convex overlap
 * (separating axis test) for falling structures.
 */
import { cross, dot, length, normalize, scale, sub, type Vec3 } from '../../shared/math';
import { makeCollider, toLocalX, toLocalZ, type Collider, type ColliderDef } from '../world/collider';

/** A throwaway collider, never added to the world, for tests against a definition. */
export function probe(def: ColliderDef): Collider {
  return makeCollider(0, def, { kind: 'piece', id: 0 });
}

export function containsPoint(c: Collider, x: number, y: number, z: number): boolean {
  const lx = toLocalX(c, x, z);
  const lz = toLocalZ(c, x, z);
  const p = c.planes;
  for (let i = 0; i < p.length; i += 4) {
    if (p[i]! * lx + p[i + 1]! * y + p[i + 2]! * lz > p[i + 3]! - 1e-6) return false;
  }
  return true;
}

/** Entry distance of a normalized ray into a shape (0 when it starts inside), or null. */
export function rayShape(o: Vec3, d: Vec3, maxDist: number, c: Collider): number | null {
  const lx = toLocalX(c, o.x, o.z);
  const lz = toLocalZ(c, o.x, o.z);
  const dlx = d.x * c.cos - d.z * c.sin;
  const dlz = d.x * c.sin + d.z * c.cos;
  let t0 = 0;
  let t1 = maxDist;
  const p = c.planes;
  for (let i = 0; i < p.length; i += 4) {
    const num = p[i + 3]! - (p[i]! * lx + p[i + 1]! * o.y + p[i + 2]! * lz);
    const den = p[i]! * dlx + p[i + 1]! * d.y + p[i + 2]! * dlz;
    if (Math.abs(den) < 1e-12) {
      if (num < 0) return null;
      continue;
    }
    if (den < 0) t0 = Math.max(t0, num / den);
    else t1 = Math.min(t1, num / den);
    if (t0 > t1) return null;
  }
  return t0;
}

interface Plane {
  n: Vec3;
  d: number;
}

export interface Hull {
  verts: Vec3[];
  normals: Vec3[];
  edges: Vec3[];
}

function worldPlanes(c: Collider): Plane[] {
  const out: Plane[] = [];
  const p = c.planes;
  for (let i = 0; i < p.length; i += 4) {
    const nx = p[i]!;
    const ny = p[i + 1]!;
    const nz = p[i + 2]!;
    const len = Math.hypot(nx, ny, nz);
    const n = { x: (nx * c.cos + nz * c.sin) / len, y: ny / len, z: (-nx * c.sin + nz * c.cos) / len };
    out.push({ n, d: p[i + 3]! / len + n.x * c.def.x + n.z * c.def.z });
  }
  return out;
}

function meet(a: Plane, b: Plane, c: Plane): Vec3 | null {
  const bc = cross(b.n, c.n);
  const det = dot(a.n, bc);
  if (Math.abs(det) < 1e-9) return null;
  const ca = cross(c.n, a.n);
  const ab = cross(a.n, b.n);
  return {
    x: (a.d * bc.x + b.d * ca.x + c.d * ab.x) / det,
    y: (a.d * bc.y + b.d * ca.y + c.d * ab.y) / det,
    z: (a.d * bc.z + b.d * ca.z + c.d * ab.z) / det,
  };
}

/** Vertices, face normals and edge directions of a convex collider shape. */
export function hullOf(def: ColliderDef): Hull {
  const planes = worldPlanes(probe(def));
  const verts: Vec3[] = [];
  for (let i = 0; i < planes.length; i++) {
    for (let j = i + 1; j < planes.length; j++) {
      for (let k = j + 1; k < planes.length; k++) {
        const v = meet(planes[i]!, planes[j]!, planes[k]!);
        if (!v || planes.some((p) => dot(p.n, v) > p.d + 1e-6)) continue;
        if (!verts.some((q) => length(sub(q, v)) < 1e-5)) verts.push(v);
      }
    }
  }
  const faces = planes.map((p) => verts.filter((v) => Math.abs(dot(p.n, v) - p.d) < 1e-5));
  const normals = planes.filter((_, i) => faces[i]!.length >= 3).map((p) => p.n);
  const edges: Vec3[] = [];
  for (let i = 0; i < faces.length; i++) {
    for (let j = i + 1; j < faces.length; j++) {
      const shared = faces[i]!.filter((v) => faces[j]!.includes(v));
      if (shared.length < 2) continue;
      const dir = normalize(sub(shared[1]!, shared[0]!));
      if (!edges.some((e) => Math.abs(dot(e, dir)) > 0.9999)) edges.push(dir);
    }
  }
  return { verts, normals, edges };
}

function extent(verts: Vec3[], axis: Vec3): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of verts) {
    const s = dot(v, axis);
    if (s < lo) lo = s;
    if (s > hi) hi = s;
  }
  return [lo, hi];
}

/** Whether two convex shapes interpenetrate by more than `depth` metres (touching does not count). */
export function hullsOverlap(a: Hull, b: Hull, depth = 0.02): boolean {
  const axes = [...a.normals, ...b.normals];
  for (const ea of a.edges) {
    for (const eb of b.edges) {
      const n = cross(ea, eb);
      const len = length(n);
      if (len > 1e-6) axes.push(scale(n, 1 / len));
    }
  }
  return axes.every((axis) => {
    const [a0, a1] = extent(a.verts, axis);
    const [b0, b1] = extent(b.verts, axis);
    return Math.min(a1, b1) - Math.max(a0, b0) > depth;
  });
}
