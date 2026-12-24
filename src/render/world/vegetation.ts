/**
 * Wind-bent grass around the camera (generated per cell on demand), plus
 * authored shrubs and leaning coastal pines with distance-based detail.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
  type Material,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { DecorDef, MapData } from '../../map/types';
import type { Sim } from '../../sim/sim';
import { BUILD } from '../../sim/tuning';
import type { ColliderDef } from '../../sim/world/collider';
import { GeoBuilder, hash3 } from '../geo/builder';
import { col } from '../palette';
import { WIND, shared } from '../uniforms';
import type { QualityPreset } from '../quality';

const CELL = 16;

interface Footprint {
  c: ColliderDef;
  cos: number;
  sin: number;
}

export class Vegetation {
  readonly group = new Group();
  private readonly materials: Material[] = [];
  private readonly grass: Mesh;
  private readonly grassGeometry: InstancedBufferGeometry;
  private readonly grassOffsets: InstancedBufferAttribute;
  private readonly grassRot: InstancedBufferAttribute;
  private readonly uRadius = { value: 40 };
  private readonly cells = new Map<number, Float32Array>();
  /** Build cells under a player floor or ramp, with the lowest piece base there. */
  private readonly built = new Map<number, number>();
  private builtSignature = '';
  private builtVersion = -1;
  private readonly authored = new Map<number, number[]>();
  private readonly footprints = new Map<number, Footprint[]>();
  private readonly grassCenter = new Vector3(Infinity, 0, Infinity);
  private readonly pines: DecorDef[];
  private readonly shrubs: DecorDef[];
  private readonly pineNear: InstancedMesh | null = null;
  private readonly pineFar: InstancedMesh | null = null;
  private readonly shrubMesh: InstancedMesh | null = null;
  private readonly propCenter = new Vector3(Infinity, 0, Infinity);
  private readonly density: number;
  private readonly radius: number;
  private readonly decorDistance: number;
  private readonly capacity: number;

  constructor(private readonly map: MapData, preset: QualityPreset) {
    const explicit = map.decor.filter((d) => d.kind === 'grass');
    // Authored clumps count toward the density budget.
    this.density = explicit.length > 4000 ? preset.grassDensity * 0.5 : preset.grassDensity;
    this.radius = preset.grassRadius;
    this.decorDistance = preset.decorDistance;
    this.uRadius.value = this.radius;
    this.indexColliders();
    for (const d of explicit) {
      const key = cellKey(Math.floor(d.x / CELL), Math.floor(d.z / CELL));
      let list = this.authored.get(key);
      if (!list) this.authored.set(key, (list = []));
      for (let i = 0; i < 3; i++) {
        const a = hash3(d.x, d.z, i) * 6.283;
        const r = i === 0 ? 0 : 0.35 * d.scale;
        list.push(d.x + Math.cos(a) * r, d.y, d.z + Math.sin(a) * r, d.scale * (0.85 + 0.3 * hash3(i, d.x, 3)), a, hash3(d.z, i, 5));
      }
    }

    const clump = grassClump();
    this.capacity = Math.min(16000, Math.ceil((Math.PI * (this.radius + 8) ** 2 * this.density) / 1.4) + explicit.length * 3 + 64);
    this.grassGeometry = new InstancedBufferGeometry();
    this.grassGeometry.setAttribute('position', clump.getAttribute('position'));
    this.grassGeometry.setAttribute('normal', clump.getAttribute('normal'));
    this.grassGeometry.setAttribute('color', clump.getAttribute('color'));
    this.grassOffsets = new InstancedBufferAttribute(new Float32Array(this.capacity * 4), 4);
    this.grassRot = new InstancedBufferAttribute(new Float32Array(this.capacity * 2), 2);
    this.grassOffsets.setUsage(DynamicDrawUsage);
    this.grassRot.setUsage(DynamicDrawUsage);
    this.grassGeometry.setAttribute('aOffset', this.grassOffsets);
    this.grassGeometry.setAttribute('aRot', this.grassRot);
    this.grassGeometry.instanceCount = 0;
    const grassMat = grassMaterial(this.uRadius);
    this.materials.push(grassMat);
    this.grass = new Mesh(this.grassGeometry, grassMat);
    this.grass.frustumCulled = false;
    this.grass.receiveShadow = true;
    this.group.add(this.grass);

    this.pines = map.decor.filter((d) => d.kind === 'pine');
    this.shrubs = map.decor.filter((d) => d.kind === 'shrub');
    if (this.pines.length || this.shrubs.length) {
      const sway = swayMaterial();
      this.materials.push(sway);
      if (this.pines.length) {
        this.pineNear = new InstancedMesh(pineGeometry(true), sway, this.pines.length);
        this.pineFar = new InstancedMesh(pineGeometry(false), sway, this.pines.length);
        this.pineNear.castShadow = true;
        for (const m of [this.pineNear, this.pineFar]) {
          m.count = 0;
          m.frustumCulled = false;
          this.group.add(m);
        }
      }
      if (this.shrubs.length) {
        this.shrubMesh = new InstancedMesh(shrubGeometry(), sway, this.shrubs.length);
        this.shrubMesh.count = 0;
        this.shrubMesh.frustumCulled = false;
        this.shrubMesh.receiveShadow = true;
        this.group.add(this.shrubMesh);
      }
    }
  }

  private indexColliders(): void {
    const all: ColliderDef[] = [...this.map.colliders, ...this.map.destructibles.flatMap((d) => d.colliders)];
    for (const c of all) {
      const yaw = c.yaw ?? 0;
      const cos = Math.cos(yaw);
      const sin = Math.sin(yaw);
      const ex = Math.abs(c.hx * cos) + Math.abs(c.hz * sin) + 0.3;
      const ez = Math.abs(c.hx * sin) + Math.abs(c.hz * cos) + 0.3;
      for (let cz = Math.floor((c.z - ez) / CELL); cz <= Math.floor((c.z + ez) / CELL); cz++) {
        for (let cx = Math.floor((c.x - ex) / CELL); cx <= Math.floor((c.x + ex) / CELL); cx++) {
          const key = cellKey(cx, cz);
          let list = this.footprints.get(key);
          if (!list) this.footprints.set(key, (list = []));
          list.push({ c, cos, sin });
        }
      }
    }
  }

  private covered(x: number, z: number, ground: number): boolean {
    const list = this.footprints.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
    if (!list) return false;
    for (const { c, cos, sin } of list) {
      const bottom = c.shape === 'ramp' && c.thickness !== undefined ? Math.min(c.y0, c.y1) - c.thickness : c.y0;
      if (bottom > ground + 0.4 || Math.max(c.y0, c.y1) < ground - 0.3) continue;
      const lx = (x - c.x) * cos - (z - c.z) * sin;
      const lz = (x - c.x) * sin + (z - c.z) * cos;
      if (Math.abs(lx) <= c.hx + 0.15 && Math.abs(lz) <= c.hz + 0.15) return true;
    }
    return false;
  }

  private cellData(cx: number, cz: number): Float32Array {
    const key = cellKey(cx, cz);
    let data = this.cells.get(key);
    if (data) return data;
    const out: number[] = [...(this.authored.get(key) ?? [])];
    const spacing = 1.12 / Math.sqrt(Math.max(0.05, this.density));
    const t = this.map.terrain;
    const n = Math.ceil(CELL / spacing);
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const h1 = hash3(cx * 31 + i, cz * 57 + j, 1);
        const h2 = hash3(cx * 13 + i, cz * 91 + j, 2);
        const x = (cx + (i + h1) / n) * CELL;
        const z = (cz + (j + h2) / n) * CELL;
        if (Math.abs(x) > t.half || Math.abs(z) > t.half) continue;
        if (t.surfaceAt(x, z) !== 'grass') continue;
        // Patchy growth: thin out in low-noise areas.
        const patch = hash3(Math.floor(x / 5), Math.floor(z / 5), 7) * 0.6 + hash3(Math.floor(x / 13), Math.floor(z / 13), 9) * 0.6;
        if (patch < 0.38 && h1 < 0.75) continue;
        const y = t.heightAt(x, z);
        if (y < this.map.waterLevel + 0.45) continue;
        if (t.normalAt(x, z).y < 0.82) continue;
        if (this.covered(x, z, y)) continue;
        const tall = hash3(i, j, cx + cz * 7);
        out.push(x, y - 0.02, z, 0.6 + 0.55 * tall * tall + (patch > 0.75 ? 0.2 : 0), h2 * 6.283, h1);
      }
    }
    data = new Float32Array(out);
    this.cells.set(key, data);
    // Bound the cache on large maps.
    if (this.cells.size > 900) this.cells.delete(this.cells.keys().next().value!);
    return data;
  }

  private rebuildGrass(camera: Vector3): void {
    this.grassCenter.copy(camera);
    const r = this.radius + 4;
    const offsets = this.grassOffsets.array as Float32Array;
    const rots = this.grassRot.array as Float32Array;
    let n = 0;
    const x0 = Math.floor((camera.x - r) / CELL);
    const x1 = Math.floor((camera.x + r) / CELL);
    const z0 = Math.floor((camera.z - r) / CELL);
    const z1 = Math.floor((camera.z + r) / CELL);
    for (let cz = z0; cz <= z1; cz++) {
      for (let cx = x0; cx <= x1; cx++) {
        const dx = Math.max(cx * CELL - camera.x, 0, camera.x - (cx + 1) * CELL);
        const dz = Math.max(cz * CELL - camera.z, 0, camera.z - (cz + 1) * CELL);
        if (dx * dx + dz * dz > r * r) continue;
        const data = this.cellData(cx, cz);
        for (let i = 0; i < data.length && n < this.capacity; i += 6) {
          const ex = data[i]! - camera.x;
          const ez = data[i + 2]! - camera.z;
          if (ex * ex + ez * ez > r * r) continue;
          if (this.built.size) {
            const base = this.built.get(cellKey(Math.floor(data[i]! / BUILD.cell), Math.floor(data[i + 2]! / BUILD.cell)));
            if (base !== undefined && base < data[i + 1]! + 0.8) continue;
          }
          offsets[n * 4] = data[i]!;
          offsets[n * 4 + 1] = data[i + 1]!;
          offsets[n * 4 + 2] = data[i + 2]!;
          offsets[n * 4 + 3] = data[i + 3]!;
          rots[n * 2] = data[i + 4]!;
          rots[n * 2 + 1] = data[i + 5]!;
          n++;
        }
      }
    }
    this.grassGeometry.instanceCount = n;
    this.grassOffsets.clearUpdateRanges();
    this.grassOffsets.addUpdateRange(0, n * 4);
    this.grassRot.clearUpdateRanges();
    this.grassRot.addUpdateRange(0, n * 2);
    this.grassOffsets.needsUpdate = true;
    this.grassRot.needsUpdate = true;
  }

  private rebuildProps(camera: Vector3): void {
    this.propCenter.copy(camera);
    const m = new Matrix4();
    const q = new Quaternion();
    const up = new Vector3(0, 1, 0);
    const p = new Vector3();
    const s = new Vector3();
    const heading = Math.atan2(-WIND.y, WIND.x);
    if (this.pineNear && this.pineFar) {
      let near = 0;
      let far = 0;
      for (const d of this.pines) {
        const dist = Math.hypot(d.x - camera.x, d.z - camera.z);
        // Local +x of the tree geometry leans downwind.
        q.setFromAxisAngle(up, heading + (hash3(d.x, d.z, 4) - 0.5) * 0.7);
        m.compose(p.set(d.x, d.y, d.z), q, s.setScalar(d.scale));
        if (dist < this.decorDistance * 0.55) this.pineNear.setMatrixAt(near++, m);
        else this.pineFar.setMatrixAt(far++, m);
      }
      this.pineNear.count = near;
      this.pineFar.count = far;
      this.pineNear.instanceMatrix.needsUpdate = true;
      this.pineFar.instanceMatrix.needsUpdate = true;
    }
    if (this.shrubMesh) {
      let n = 0;
      for (const d of this.shrubs) {
        if (Math.hypot(d.x - camera.x, d.z - camera.z) > this.decorDistance) continue;
        q.setFromAxisAngle(up, d.yaw + hash3(d.x, d.z, 2) * 6.28);
        m.compose(p.set(d.x, d.y, d.z), q, s.setScalar(d.scale));
        this.shrubMesh.setMatrixAt(n++, m);
      }
      this.shrubMesh.count = n;
      this.shrubMesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Stops grass poking through floors and ramps the players have built. */
  setPieces(sim: Sim | null): void {
    if (sim && sim.build.version === this.builtVersion) return;
    this.builtVersion = sim ? sim.build.version : -1;
    this.built.clear();
    let signature = '';
    for (const piece of sim?.build.pieces.values() ?? []) {
      if (piece.type !== 'floor' && piece.type !== 'ramp') continue;
      const key = cellKey(piece.gx, piece.gz);
      this.built.set(key, Math.min(piece.y, this.built.get(key) ?? Infinity));
      signature += `${key}:${piece.y};`;
    }
    if (signature !== this.builtSignature) {
      this.builtSignature = signature;
      this.grassCenter.set(Infinity, 0, Infinity);
    }
  }

  update(camera: Vector3): void {
    const high = camera.y - this.map.terrain.heightAt(camera.x, camera.z) > 70;
    this.grass.visible = !high;
    if (!high && Math.hypot(camera.x - this.grassCenter.x, camera.z - this.grassCenter.z) > 3.5) this.rebuildGrass(camera);
    if (Math.hypot(camera.x - this.propCenter.x, camera.z - this.propCenter.z) > 8) this.rebuildProps(camera);
  }

  dispose(): void {
    this.grassGeometry.dispose();
    for (const m of [this.pineNear, this.pineFar, this.shrubMesh]) {
      m?.geometry.dispose();
      m?.dispose();
    }
    for (const m of this.materials) m.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }
}

const cellKey = (cx: number, cz: number) => (cx + 512) * 1024 + (cz + 512);

/** Five curved blades; vertex colour goes from shaded root to sunlit tip. */
function grassClump(): BufferGeometry {
  const pos: number[] = [];
  const colr: number[] = [];
  const nor: number[] = [];
  const root = col('#738d47');
  const tip = col('#cbcb78');
  const mid = root.clone().lerp(tip, 0.45);
  for (let b = 0; b < 5; b++) {
    const a = (b / 5) * Math.PI * 2 + b * 0.7;
    const r = b === 0 ? 0 : 0.11 + 0.05 * (b % 2);
    const bx = Math.cos(a) * r;
    const bz = Math.sin(a) * r;
    const h = 0.28 + 0.14 * ((b * 37) % 5) / 4;
    const w = 0.032;
    const lean = 0.09;
    const px = -Math.sin(a) * w;
    const pz = Math.cos(a) * w;
    const tx = bx + Math.cos(a) * lean;
    const tz = bz + Math.sin(a) * lean;
    const mx = bx + Math.cos(a) * lean * 0.3;
    const mz = bz + Math.sin(a) * lean * 0.3;
    const p0 = [bx - px, 0, bz - pz];
    const p1 = [bx + px, 0, bz + pz];
    const p2 = [mx + px * 0.7, h * 0.58, mz + pz * 0.7];
    const p3 = [mx - px * 0.7, h * 0.58, mz - pz * 0.7];
    const p4 = [tx, h, tz];
    const tris: [number[], Color][] = [
      [p0, root], [p1, root], [p2, mid],
      [p0, root], [p2, mid], [p3, mid],
      [p3, mid], [p2, mid], [p4, tip],
    ];
    for (const [p, c] of tris) {
      pos.push(p[0]!, p[1]!, p[2]!);
      colr.push(c.r, c.g, c.b);
      nor.push(Math.cos(a) * 0.25, 0.94, Math.sin(a) * 0.25);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(colr), 3));
  return g;
}

function grassMaterial(uRadius: { value: number }): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uWind = shared.uWind;
    shader.uniforms.uGrassRadius = uRadius;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
uniform vec2 uWind;
uniform float uGrassRadius;
attribute vec4 aOffset;
attribute vec2 aRot;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  float a = aRot.x;
  transformed.xz = mat2(cos(a), sin(a), -sin(a), cos(a)) * transformed.xz;
  float h = clamp(transformed.y / 0.42, 0.0, 1.0);
  float d = distance(aOffset.xz, cameraPosition.xz);
  float fade = 1.0 - smoothstep(uGrassRadius * 0.7, uGrassRadius, d);
  transformed *= aOffset.w;
  transformed.y *= fade;
  float gust = sin(dot(aOffset.xz, uWind) * 0.22 - uTime * 2.1) * 0.55 + sin(uTime * 3.3 + aOffset.x * 0.9 + aOffset.z * 0.6) * 0.2;
  float bend = h * h * (0.13 + 0.12 * gust) * aOffset.w;
  transformed.xz += uWind * bend;
  transformed.y -= bend * h * 0.45;
  transformed += aOffset.xyz;
}`,
      )
      .replace('#include <color_vertex>', '#include <color_vertex>\nvColor.rgb *= 0.86 + 0.28 * aRot.y;');
    // Blades are lit from above on both sides; flipping back faces would blacken them.
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
  };
  material.customProgramCacheKey = () => 'sb-grass';
  return material;
}

/** Shrubs and pine canopies sway with the wind; aPat holds the sway weight. */
function swayMaterial(): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uWind = shared.uWind;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform vec2 uWind;\nattribute float aPat;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
{
  vec3 lw = vec3(uWind.x, 0.0, uWind.y) * mat3(instanceMatrix);
  lw = normalize(lw + vec3(1e-4, 0.0, 0.0));
  float ph = instanceMatrix[3].x * 0.3 + instanceMatrix[3].z * 0.2;
  float s = sin(uTime * 1.7 + ph) * 0.6 + sin(uTime * 3.1 + ph * 2.3 + position.y * 2.0) * 0.4;
  transformed += lw * aPat * (0.05 + 0.07 * s);
}
#endif`,
      );
  };
  material.customProgramCacheKey = () => 'sb-sway';
  return material;
}

/** A leaning coastal pine: straight lower trunk (matches its collider) and a wind-swept canopy. */
function pineGeometry(detail: boolean): BufferGeometry {
  const b = new GeoBuilder();
  const bark = { color: col('#7b5a42') };
  const barkDark = { color: col('#5e4331') };
  const needle = col('#2f6650');
  const needleB = col('#3f7a4f');
  const needleC = col('#5b8c4c');
  if (detail) {
    b.cylinder(0, -0.3, 0, 0.3, 0.24, 2.1, 7, barkDark);
    const lean = new Matrix4().makeRotationZ(-0.28);
    lean.setPosition(0, 1.8, 0);
    b.with(lean, () => b.cylinder(0, -0.05, 0, 0.24, 0.17, 1.8, 7, bark));
    const upper = new Matrix4().makeRotationZ(-0.55);
    upper.setPosition(0.5, 3.5, 0);
    b.with(upper, () => b.cylinder(0, -0.1, 0, 0.17, 0.09, 1.3, 6, bark));
    const branch = new Matrix4().makeRotationZ(0.9);
    branch.setPosition(0.35, 2.9, 0.05);
    b.with(branch, () => b.cylinder(0, 0, 0, 0.09, 0.05, 1.0, 5, bark));
  } else {
    b.cylinder(0.3, -0.3, 0, 0.28, 0.14, 4.2, 4, bark);
  }
  const blobs: [number, number, number, number, number, number, Color][] = [
    [1.15, 4.75, 0, 1.75, 0.62, 1.45, needle],
    [2.35, 4.35, 0.35, 1.1, 0.45, 1.0, needleB],
    [0.35, 5.15, -0.3, 1.05, 0.5, 0.95, needleB],
    [-0.45, 3.85, 0.2, 0.75, 0.34, 0.7, needle],
    [1.55, 5.25, 0.45, 0.85, 0.36, 0.8, needleC],
  ];
  const swayStart = b.vertexCount;
  for (let i = 0; i < (detail ? blobs.length : 2); i++) {
    const [x, y, z, rx, ry, rz, c] = blobs[i]!;
    b.ellipsoid(x, y, z, rx, ry, rz, detail ? 1 : 0, { color: c }, detail ? 0.22 : 0.1, i + 3, { color: c.clone().lerp(needleC, 0.45) });
  }
  return withSway(b, swayStart);
}

function shrubGeometry(): BufferGeometry {
  const b = new GeoBuilder();
  const leaf = col('#5f8547');
  const leafB = col('#7d9a4e');
  const blooms = [col('#ff7a5c'), col('#ffd45c')];
  b.ellipsoid(0, 0.26, 0, 0.62, 0.42, 0.55, 1, { color: leaf }, 0.25, 11, { color: leafB });
  b.ellipsoid(0.42, 0.2, 0.22, 0.38, 0.3, 0.36, 1, { color: leafB }, 0.25, 12);
  b.ellipsoid(-0.36, 0.18, -0.2, 0.4, 0.28, 0.42, 1, { color: leaf }, 0.25, 13);
  for (let i = 0; i < 7; i++) {
    const a = i * 2.39996;
    const r = 0.18 + 0.05 * i;
    b.ellipsoid(Math.cos(a) * r, 0.62 - i * 0.04, Math.sin(a) * r * 0.8, 0.045, 0.035, 0.045, 0, { color: blooms[i % 2]! });
  }
  return withSway(b, 0);
}

/** Uses the pattern channel as a sway weight that grows with height. */
function withSway(b: GeoBuilder, from: number): BufferGeometry {
  const g = b.build({ pattern: true });
  const pos = g.getAttribute('position') as BufferAttribute;
  const pat = g.getAttribute('aPat') as BufferAttribute;
  for (let i = 0; i < pos.count; i++) pat.setX(i, i >= from ? Math.max(0, Math.min(1, pos.getY(i) / 2.5)) : 0);
  return g;
}
