/**
 * Instanced collision shapes (player pieces, breakable structures, rubble and
 * braces): one InstancedMesh per unique shape, with per-instance damage cracks,
 * hit flash and collapse warning in `aInst`.
 */
import {
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
  type BufferGeometry,
} from 'three';
import type { ColliderDef } from '../sim/world/collider';
import { GeoBuilder, type FaceStyle } from './geo/builder';
import { pyramidPlanes } from './geo/solids';
import { addStyled } from './geo/styles';
import { surfaceMaterial } from './materials';
import { PALETTE } from './palette';

const m = new Matrix4();
const q = new Quaternion();
const up = new Vector3(0, 1, 0);
const p = new Vector3();
const s = new Vector3();

interface Pool {
  geometry: BufferGeometry;
  mesh: InstancedMesh;
  inst: InstancedBufferAttribute;
  count: number;
  capacity: number;
}

export interface ShapeState {
  damage?: number;
  flash?: number;
  warn?: number;
  scaleY?: number;
}

export class ShapePools {
  readonly group = new Group();
  private readonly pools = new Map<string, Pool>();
  private readonly material = surfaceMaterial({ damage: true });

  constructor(private readonly initial = 16) {}

  begin(): void {
    for (const pool of this.pools.values()) pool.count = 0;
  }

  add(def: ColliderDef, state: ShapeState = {}): void {
    const pool = this.pool(def);
    if (pool.count >= pool.capacity) this.grow(pool);
    const i = pool.count++;
    q.setFromAxisAngle(up, def.yaw ?? 0);
    m.compose(p.set(def.x, def.y0, def.z), q, s.set(1, state.scaleY ?? 1, 1));
    pool.mesh.setMatrixAt(i, m);
    pool.inst.setXYZ(i, state.damage ?? 0, state.flash ?? 0, state.warn ?? 0);
  }

  end(): void {
    for (const pool of this.pools.values()) {
      pool.mesh.count = pool.count;
      pool.mesh.visible = pool.count > 0;
      if (!pool.count) continue;
      pool.mesh.instanceMatrix.clearUpdateRanges();
      pool.mesh.instanceMatrix.addUpdateRange(0, pool.count * 16);
      pool.mesh.instanceMatrix.needsUpdate = true;
      pool.inst.clearUpdateRanges();
      pool.inst.addUpdateRange(0, pool.count * 3);
      pool.inst.needsUpdate = true;
      pool.mesh.computeBoundingSphere();
    }
  }

  private pool(def: ColliderDef): Pool {
    const rise = def.y1 - def.y0;
    const a = def.apex;
    const key = [
      def.visual,
      def.shape,
      def.hx.toFixed(3),
      def.hz.toFixed(3),
      rise.toFixed(3),
      def.thickness ?? '',
      a ? `${a.x.toFixed(2)},${a.z.toFixed(2)},${a.hx.toFixed(2)}` : '',
      def.shots === false ? 'open' : '',
    ].join('|');
    let pool = this.pools.get(key);
    if (pool) return pool;
    const geometry = shapeGeometry(def);
    pool = this.makeMesh(geometry, this.initial);
    this.pools.set(key, pool);
    return pool;
  }

  private makeMesh(geometry: BufferGeometry, capacity: number): Pool {
    const inst = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    inst.setUsage(DynamicDrawUsage);
    geometry.setAttribute('aInst', inst);
    const mesh = new InstancedMesh(geometry, this.material, capacity);
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.count = 0;
    this.group.add(mesh);
    return { geometry, mesh, inst, count: 0, capacity };
  }

  private grow(pool: Pool): void {
    const capacity = pool.capacity * 2;
    const old = pool.mesh;
    const oldInst = pool.inst;
    this.group.remove(old);
    const next = this.makeMesh(pool.geometry, capacity);
    (next.mesh.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    (next.inst.array as Float32Array).set(oldInst.array as Float32Array);
    old.dispose();
    pool.mesh = next.mesh;
    pool.inst = next.inst;
    pool.capacity = capacity;
  }

  dispose(): void {
    for (const pool of this.pools.values()) {
      pool.geometry.dispose();
      pool.mesh.dispose();
    }
    this.pools.clear();
    this.material.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }
}

/** Geometry of one shape around its footprint centre, base at y = 0. */
export function shapeGeometry(def: ColliderDef): BufferGeometry {
  const b = new GeoBuilder();
  const rise = def.y1 - def.y0;
  const local: ColliderDef = { ...def, x: 0, z: 0, y0: 0, y1: rise, yaw: 0 };
  addStyled(b, local);
  if (def.visual === 'piece') addPieceTrim(b, local);
  return b.build({ pattern: true });
}

/** Copper framing along the slopes of player-built ramps and roofs. */
function addPieceTrim(b: GeoBuilder, def: ColliderDef): void {
  const trim = { color: PALETTE.copper };
  const { hx, hz } = def;
  if (def.shape === 'ramp') {
    const rise = def.y1;
    const len = Math.hypot(rise, hz * 2);
    const tilt = new Matrix4().makeRotationX(-Math.atan2(rise, hz * 2));
    for (const sx of [-1, 1]) {
      const at = new Matrix4().makeTranslation(sx * (hx - 0.07), rise / 2 + 0.02, 0).multiply(tilt);
      b.with(at, () => b.box(0, 0, 0, 0.075, 0.05, len / 2, trim));
    }
    b.box(0, 0.02, -hz + 0.06, hx, 0.05, 0.07, trim);
    b.box(0, rise + 0.02, hz - 0.06, hx, 0.05, 0.07, trim);
  } else if (def.shape === 'pyramid') {
    const planes = pyramidPlanes(hx, hz, 0, def.y1, def.apex);
    const height = (x: number, z: number) => Math.max(0, Math.min(...planes.map((pl) => pl.c + pl.ax * x + pl.az * z)));
    const corners: [number, number][] = [
      [-hx, -hz],
      [hx, -hz],
      [hx, hz],
      [-hx, hz],
    ];
    for (let i = 0; i < 4; i++) {
      const [ax, az] = corners[i]!;
      const [cx, cz] = corners[(i + 1) % 4]!;
      // Follow each footprint edge in halves so the frame hugs the slope.
      const mx = (ax + cx) / 2;
      const mz = (az + cz) / 2;
      beam(b, ax, height(ax, az), az, mx, height(mx, mz), mz, 0.06, trim);
      beam(b, mx, height(mx, mz), mz, cx, height(cx, cz), cz, 0.06, trim);
    }
    const apex = def.apex ?? { x: 0, z: 0, hx, hz };
    if (Math.abs(apex.x) <= hx + 1e-3 && Math.abs(apex.z) <= hz + 1e-3) {
      for (const [ax, az] of corners) beam(b, ax, height(ax, az), az, apex.x, def.y1, apex.z, 0.05, trim);
    }
  }
}

/** A square beam between two points. */
export function beam(
  b: GeoBuilder,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  t: number,
  style: FaceStyle,
): void {
  const d = new Vector3(bx - ax, by - ay, bz - az);
  const len = d.length();
  if (len < 1e-4) return;
  const rot = new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.divideScalar(len)));
  rot.setPosition((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
  b.with(rot, () => b.box(0, 0, 0, t, len / 2, t, style));
}
