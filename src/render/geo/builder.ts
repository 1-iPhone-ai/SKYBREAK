/**
 * Accumulates flat-shaded triangles with vertex colours (plus a surface pattern
 * id and a tint channel) into a single BufferGeometry, so many props cost one
 * draw call. All coordinates are pushed through the current transform.
 */
import { BufferAttribute, BufferGeometry, Color, Matrix3, Matrix4, Vector3 } from 'three';

export interface FaceStyle {
  color: Color;
  /** Surface pattern drawn by the surface shader (0 = plain). */
  pattern?: number;
  /** 0 keeps the vertex colour; 1 multiplies by the instance tint, 2 by the second tint. */
  tint?: number;
}

const va = new Vector3();
const vb = new Vector3();
const vc = new Vector3();
const e1 = new Vector3();
const e2 = new Vector3();
const nn = new Vector3();

export class GeoBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private pat: number[] = [];
  private tnt: number[] = [];
  private uvs: number[] = [];
  private readonly m = new Matrix4();
  private readonly nm = new Matrix3();
  private stack: Matrix4[] = [];
  private flip = false;

  /** Per-face brightness multipliers (baked contact shading). */
  faceShade = { top: 1.06, side: 0.94, sideB: 0.86, bottom: 0.66 };
  /** Vertical gradient strength applied to side faces (darker at the bottom). */
  gradient = 0.16;
  /** UV given to faces without explicit coordinates (e.g. a white atlas texel). */
  defaultUv: [number, number] = [0.001, 0.001];

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  get empty(): boolean {
    return this.pos.length === 0;
  }

  /** Runs `fn` with `matrix` composed onto the current transform. */
  with(matrix: Matrix4, fn: () => void): void {
    this.stack.push(this.m.clone());
    this.m.multiply(matrix);
    this.update();
    fn();
    this.m.copy(this.stack.pop()!);
    this.update();
  }

  private update(): void {
    this.nm.getNormalMatrix(this.m);
    this.flip = this.m.determinant() < 0;
  }

  /** Adds a triangle given in local space (counter-clockwise from outside). */
  tri(
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx: number, cy: number, cz: number,
    style: FaceStyle,
    shadeA = 1, shadeB = 1, shadeC = 1,
    uv?: number[],
  ): void {
    va.set(ax, ay, az).applyMatrix4(this.m);
    vb.set(bx, by, bz).applyMatrix4(this.m);
    vc.set(cx, cy, cz).applyMatrix4(this.m);
    if (this.flip) {
      // Mirrored transforms reverse winding; swap two corners to keep faces outward.
      const t = va.clone();
      va.copy(vb);
      vb.copy(t);
      const s = shadeA;
      shadeA = shadeB;
      shadeB = s;
    }
    e1.subVectors(vb, va);
    e2.subVectors(vc, va);
    nn.crossVectors(e1, e2);
    const len = nn.length();
    if (len < 1e-10) return;
    nn.divideScalar(len);
    const color = style.color;
    const p = style.pattern ?? 0;
    const t = style.tint ?? 0;
    this.pos.push(va.x, va.y, va.z, vb.x, vb.y, vb.z, vc.x, vc.y, vc.z);
    this.nor.push(nn.x, nn.y, nn.z, nn.x, nn.y, nn.z, nn.x, nn.y, nn.z);
    this.col.push(
      color.r * shadeA, color.g * shadeA, color.b * shadeA,
      color.r * shadeB, color.g * shadeB, color.b * shadeB,
      color.r * shadeC, color.g * shadeC, color.b * shadeC,
    );
    this.pat.push(p, p, p);
    this.tnt.push(t, t, t);
    if (uv) this.uvs.push(...uv);
    else {
      const [u, v] = this.defaultUv;
      this.uvs.push(u, v, u, v, u, v);
    }
  }

  /** Quad a-b-c-d counter-clockwise from outside, with optional per-corner shade and uv. */
  quad(
    a: ArrayLike<number>,
    b: ArrayLike<number>,
    c: ArrayLike<number>,
    d: ArrayLike<number>,
    style: FaceStyle,
    shades?: [number, number, number, number],
    uv?: [number, number, number, number, number, number, number, number],
  ): void {
    const s = shades ?? [1, 1, 1, 1];
    this.tri(a[0]!, a[1]!, a[2]!, b[0]!, b[1]!, b[2]!, c[0]!, c[1]!, c[2]!, style, s[0], s[1], s[2], uv && [uv[0], uv[1], uv[2], uv[3], uv[4], uv[5]]);
    this.tri(a[0]!, a[1]!, a[2]!, c[0]!, c[1]!, c[2]!, d[0]!, d[1]!, d[2]!, style, s[0], s[2], s[3], uv && [uv[0], uv[1], uv[4], uv[5], uv[6], uv[7]]);
  }

  /**
   * Axis-aligned box centred at (cx, cy, cz) with half extents. `top` overrides
   * the style of the upper face. Sides receive a soft vertical gradient.
   */
  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number, style: FaceStyle, top: FaceStyle = style): void {
    const x0 = cx - hx;
    const x1 = cx + hx;
    const y0 = cy - hy;
    const y1 = cy + hy;
    const z0 = cz - hz;
    const z1 = cz + hz;
    const sh = this.faceShade;
    const g = 1 - Math.min(this.gradient, hy * 0.2);
    const side = (s: number): [number, number, number, number] => [s * g, s * g, s, s];
    this.quad([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], style, side(sh.side));
    this.quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], style, side(sh.sideB));
    this.quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], style, side(sh.side));
    this.quad([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], style, side(sh.sideB));
    this.quad([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], top, [sh.top, sh.top, sh.top, sh.top]);
    this.quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], style, [sh.bottom, sh.bottom, sh.bottom, sh.bottom]);
  }

  /**
   * Truncated cone along +Y from y0 to y1 (radius r0 at bottom, r1 at top),
   * centred on (cx, cz). `rot` offsets the first segment.
   */
  cylinder(
    cx: number, y0: number, cz: number,
    r0: number, r1: number, h: number,
    segments: number,
    style: FaceStyle,
    caps: { top?: boolean; bottom?: boolean; topStyle?: FaceStyle } = { top: true, bottom: true },
    rot = 0,
  ): void {
    const y1 = y0 + h;
    const sh = this.faceShade;
    for (let i = 0; i < segments; i++) {
      const a0 = rot + (i / segments) * Math.PI * 2;
      const a1 = rot + ((i + 1) / segments) * Math.PI * 2;
      const c0 = Math.cos(a0);
      const s0 = Math.sin(a0);
      const c1 = Math.cos(a1);
      const s1 = Math.sin(a1);
      const am = (a0 + a1) / 2;
      const lit = sh.sideB + (sh.side - sh.sideB) * (0.5 + 0.5 * Math.cos(am - 0.7));
      // Angles run clockwise seen from above with (cos, sin) on (x, z), so order accordingly.
      const b0: [number, number, number] = [cx + c0 * r0, y0, cz + s0 * r0];
      const b1: [number, number, number] = [cx + c1 * r0, y0, cz + s1 * r0];
      const t0: [number, number, number] = [cx + c0 * r1, y1, cz + s0 * r1];
      const t1: [number, number, number] = [cx + c1 * r1, y1, cz + s1 * r1];
      const g = lit * (1 - Math.min(this.gradient, h * 0.1));
      this.quad(b1, b0, t0, t1, style, [g, g, lit, lit]);
      if (caps.top !== false && r1 > 1e-4) {
        this.tri(cx, y1, cz, t1[0], t1[1], t1[2], t0[0], t0[1], t0[2], caps.topStyle ?? style, sh.top, sh.top, sh.top);
      }
      if (caps.bottom !== false && r0 > 1e-4) {
        this.tri(cx, y0, cz, b0[0], b0[1], b0[2], b1[0], b1[1], b1[2], style, sh.bottom, sh.bottom, sh.bottom);
      }
    }
  }

  /**
   * Faceted ellipsoid (icosahedron, `detail` subdivisions) with optional radial
   * jitter from `noise(i)` in [-1, 1] applied per unique vertex.
   */
  ellipsoid(
    cx: number, cy: number, cz: number,
    rx: number, ry: number, rz: number,
    detail: number,
    style: FaceStyle,
    jitter = 0,
    seed = 1,
    topStyle?: FaceStyle,
  ): void {
    const verts = icoVertices(detail);
    const cache = new Map<string, number>();
    const j = (x: number, y: number, z: number): number => {
      const k = `${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}`;
      let v = cache.get(k);
      if (v === undefined) {
        v = 1 + jitter * (hash3(x * 17.1 + seed, y * 31.7, z * 13.3) * 2 - 1);
        cache.set(k, v);
      }
      return v;
    };
    for (let i = 0; i < verts.length; i += 9) {
      const p: number[] = [];
      let ny = 0;
      for (let k = 0; k < 3; k++) {
        const x = verts[i + k * 3]!;
        const y = verts[i + k * 3 + 1]!;
        const z = verts[i + k * 3 + 2]!;
        const f = j(x, y, z);
        p.push(cx + x * rx * f, cy + y * ry * f, cz + z * rz * f);
        ny += y;
      }
      ny /= 3;
      const st = topStyle && ny > 0.45 ? topStyle : style;
      const shade = 0.78 + 0.28 * (ny * 0.5 + 0.5);
      this.tri(p[0]!, p[1]!, p[2]!, p[3]!, p[4]!, p[5]!, p[6]!, p[7]!, p[8]!, st, shade, shade, shade);
    }
  }

  build(attributes: { pattern?: boolean; tint?: boolean; uv?: boolean } = {}): BufferGeometry {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    if (attributes.pattern) g.setAttribute('aPat', new BufferAttribute(new Float32Array(this.pat), 1));
    if (attributes.tint) g.setAttribute('aTint', new BufferAttribute(new Float32Array(this.tnt), 1));
    if (attributes.uv) g.setAttribute('uv', new BufferAttribute(new Float32Array(this.uvs), 2));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** Deterministic pseudo-random value in [0, 1) from three coordinates. */
export function hash3(x: number, y: number, z: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return s - Math.floor(s);
}

const ICO_CACHE = new Map<number, number[]>();

/** Unit icosphere triangles, flattened xyz triples (outward winding). */
function icoVertices(detail: number): number[] {
  const cached = ICO_CACHE.get(detail);
  if (cached) return cached;
  const t = (1 + Math.sqrt(5)) / 2;
  const v = [
    [-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0],
    [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t],
    [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1],
  ].map((p) => new Vector3(p[0], p[1], p[2]).normalize());
  const f = [
    [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11],
    [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
    [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9],
    [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
  ];
  let tris: Vector3[][] = f.map((ix) => ix.map((i) => v[i!]!.clone()));
  for (let d = 0; d < detail; d++) {
    const next: Vector3[][] = [];
    for (const [a, b, c] of tris) {
      const ab = a!.clone().add(b!).normalize();
      const bc = b!.clone().add(c!).normalize();
      const ca = c!.clone().add(a!).normalize();
      next.push([a!, ab, ca], [b!, bc, ab], [c!, ca, bc], [ab, bc, ca]);
    }
    tris = next;
  }
  const out: number[] = [];
  for (const tri of tris) for (const p of tri) out.push(p.x, p.y, p.z);
  ICO_CACHE.set(detail, out);
  return out;
}

