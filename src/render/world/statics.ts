/**
 * The authored island: static colliders and decor merged into a few chunked
 * meshes, plus small animated meshes (cloth, floating props, turbine rotors)
 * and canvas-text signs.
 */
import {
  Euler,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Quaternion,
  Vector3,
  type Material,
  type Texture,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import type { DecorDef, MapData } from '../../map/types';
import { World } from '../../sim/world/world';
import { GeoBuilder } from '../geo/builder';
import { colliderMatrix } from '../geo/solids';
import { PATTERN, addStyled } from '../geo/styles';
import { glowMaterial, surfaceMaterial } from '../materials';
import { FABRIC, PALETTE, col } from '../palette';
import { signAtlas } from '../textures';
import { WIND, shared } from '../uniforms';
import { ClothBuilder } from './cloth';

const CHUNK = 160;

interface Rotor {
  pos: Vector3;
  yaw: number;
  scale: number;
  angle: number;
  speed: number;
}

/** Wind direction from the downwind decor (flags and windsocks point downwind). */
export function windFromMap(map: MapData): void {
  const d = map.decor.find((e) => e.kind === 'windsock') ?? map.decor.find((e) => e.kind === 'flag') ?? map.decor.find((e) => e.kind === 'ribbon');
  if (d) WIND.set(-Math.sin(d.yaw), -Math.cos(d.yaw)).normalize();
}

export class StaticWorld {
  readonly group = new Group();
  private readonly materials: Material[] = [];
  private readonly textures: Texture[] = [];
  private rotorMesh: InstancedMesh | null = null;
  private readonly rotors: Rotor[] = [];
  private time = 0;

  constructor(map: MapData) {
    const surface = surfaceMaterial();
    const glow = glowMaterial();
    this.materials.push(surface, glow);
    const chunks = new Map<string, GeoBuilder>();
    const chunk = (x: number, z: number): GeoBuilder => {
      const key = `${Math.floor(x / CHUNK)},${Math.floor(z / CHUNK)}`;
      let b = chunks.get(key);
      if (!b) chunks.set(key, (b = new GeoBuilder()));
      return b;
    };

    const m = new Matrix4();
    for (const def of map.colliders) {
      if (def.visual === 'invisible') continue;
      const b = chunk(def.x, def.z);
      b.with(colliderMatrix(def, m), () => addStyled(b, def));
    }

    // Surface lookup so poles reach whatever they stand on.
    const world = new World(map.terrain, map.waterLevel);
    for (const def of map.colliders) world.add(def);
    const surfaceBelow = (x: number, z: number, y: number) => world.groundAt(x, z, y + 0.05, 0.1).y;

    const cloth = new ClothBuilder();
    const glowB = new GeoBuilder();
    const floating = new GeoBuilder();
    const signTexts = map.decor.filter((d) => d.kind === 'sign').map((d) => d.text ?? '');
    const atlas = signTexts.length ? signAtlas(signTexts) : null;
    const signB = new GeoBuilder();
    let signIndex = 0;
    let phase = 0;

    for (const d of map.decor) {
      phase += 1.71;
      const b = chunk(d.x, d.z);
      const at = new Matrix4().makeRotationY(d.yaw).setPosition(d.x, d.y, d.z);
      switch (d.kind) {
        case 'ribbon': {
          const ground = surfaceBelow(d.x, d.z, d.y);
          if (d.y - ground > 0.2) {
            b.box(d.x, (ground + d.y + 0.15) / 2, d.z, 0.04, (d.y + 0.15 - ground) / 2, 0.04, { color: PALETTE.copperDark });
            b.ellipsoid(d.x, d.y + 0.2, d.z, 0.08, 0.08, 0.08, 0, { color: PALETTE.copperLight });
          }
          for (let i = 0; i < 3; i++) {
            const c = FABRIC[(Math.floor(phase) + i) % FABRIC.length]!;
            const dim = c.clone().multiplyScalar(0.8);
            cloth.strip(d.x, d.y + 0.08 - i * 0.16, d.z, (2.2 + i * 0.35) * d.scale, 0.15 * d.scale, 0.08 * d.scale, 12, 1, (s) => (s % 4 < 3 ? c : dim), phase + i * 2.1, 0.2 * d.scale, 0.55);
          }
          break;
        }
        case 'flag': {
          const h = 3.3 * d.scale;
          b.box(d.x, d.y + h / 2, d.z, 0.05, h / 2, 0.05, { color: PALETTE.white });
          b.ellipsoid(d.x, d.y + h + 0.06, d.z, 0.09, 0.09, 0.09, 0, { color: PALETTE.gold });
          const main = FABRIC[Math.floor(phase) % FABRIC.length]!;
          const band = FABRIC[(Math.floor(phase) + 3) % FABRIC.length]!;
          const fh = 0.95 * d.scale;
          cloth.strip(d.x, d.y + h - fh / 2 - 0.05, d.z, 1.7 * d.scale, fh, fh * 0.82, 10, 3, (_s, r) => (r === 1 ? band : main), phase, 0.17 * d.scale, 0.3);
          break;
        }
        case 'windsock': {
          const h = 4.4 * d.scale;
          b.box(d.x, d.y + h / 2, d.z, 0.07, h / 2, 0.07, { color: PALETTE.white });
          b.box(d.x, d.y + h, d.z, 0.1, 0.06, 0.1, { color: PALETTE.copperDark });
          cloth.sock(d.x + WIND.x * 0.1, d.y + h, d.z + WIND.y * 0.1, 1.8 * d.scale, 0.36 * d.scale, 0.14 * d.scale, phase);
          break;
        }
        case 'lamp': {
          const h = 3.1 * d.scale;
          b.box(d.x, d.y + 0.12, d.z, 0.16, 0.12, 0.16, { color: PALETTE.slate, pattern: PATTERN.plate });
          b.cylinder(d.x, d.y + 0.2, d.z, 0.075, 0.055, h - 0.2, 6, { color: PALETTE.metalDark });
          b.box(d.x, d.y + h + 0.36, d.z, 0.24, 0.05, 0.24, { color: PALETTE.copper });
          b.cylinder(d.x, d.y + h + 0.4, d.z, 0.16, 0.02, 0.14, 6, { color: PALETTE.copperDark });
          glowB.box(d.x, d.y + h + 0.15, d.z, 0.14, 0.15, 0.14, { color: col('#ffdfa0') });
          for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
            b.box(d.x + sx * 0.16, d.y + h + 0.15, d.z + sz * 0.16, 0.022, 0.18, 0.022, { color: PALETTE.copperDark });
          }
          break;
        }
        case 'sign': {
          const w = 2.3 * d.scale;
          const h = 0.72 * d.scale;
          const cy = 1.55 * d.scale;
          b.with(at, () => {
            for (const sx of [-1, 1]) b.box(sx * (w / 2 - 0.1), (cy + h / 2) / 2, 0, 0.06, (cy + h / 2) / 2, 0.06, { color: PALETTE.woodDark, pattern: PATTERN.planks });
            b.box(0, cy, 0, w / 2 + 0.05, h / 2 + 0.05, 0.05, { color: PALETTE.copper, pattern: PATTERN.plate });
            b.box(0, cy + h / 2 + 0.1, 0, w / 2 + 0.12, 0.035, 0.11, { color: PALETTE.copperDark });
          });
          const rect = atlas?.rects[signIndex++];
          if (rect) {
            const [u0, v0, u1, v1] = rect;
            signB.with(at, () => {
              const x = w / 2;
              const y0 = cy - h / 2;
              const y1 = cy + h / 2;
              const white = { color: col('#ffffff') };
              // Both faces read correctly: front toward local -Z (the yaw heading).
              signB.quad([x, y0, -0.06], [-x, y0, -0.06], [-x, y1, -0.06], [x, y1, -0.06], white, undefined, [u0, v0, u1, v0, u1, v1, u0, v1]);
              signB.quad([-x, y0, 0.06], [x, y0, 0.06], [x, y1, 0.06], [-x, y1, 0.06], white, undefined, [u0, v0, u1, v0, u1, v1, u0, v1]);
            });
          }
          break;
        }
        case 'pipe': {
          const r = 0.22 * d.scale;
          const len = 7.6 * d.scale;
          b.with(at, () => {
            b.with(new Matrix4().makeRotationX(Math.PI / 2), () => {
              b.cylinder(0, -len / 2, 0, r, r, len, 8, { color: PALETTE.copper, pattern: PATTERN.copper });
              for (let s = -len / 2 + 0.3; s < len / 2; s += 1.9) b.cylinder(0, s, 0, r * 1.3, r * 1.3, 0.14, 8, { color: PALETTE.copperDark });
            });
          });
          break;
        }
        case 'buoy': {
          const s = d.scale;
          const st = (c: typeof PALETTE.coral) => ({ color: c, tint: phase % 6.28 });
          floating.ellipsoid(d.x, d.y + 0.1 * s, d.z, 0.48 * s, 0.46 * s, 0.48 * s, 1, st(PALETTE.coral));
          floating.cylinder(d.x, d.y + 0.2 * s, d.z, 0.42 * s, 0.36 * s, 0.16 * s, 10, st(PALETTE.white), { top: false, bottom: false });
          floating.cylinder(d.x, d.y + 0.45 * s, d.z, 0.05, 0.05, 0.55 * s, 6, st(PALETTE.metalDark));
          floating.ellipsoid(d.x, d.y + 1.05 * s, d.z, 0.11, 0.11, 0.11, 0, st(PALETTE.amber));
          break;
        }
        case 'boat':
          floating.with(at, () => addBoat(floating, d, phase));
          break;
        case 'mirror': {
          const w = 1.45 * d.scale;
          b.with(at, () => {
            b.cylinder(0, -0.05, 0, 0.06, 0.06, 0.2, 6, { color: PALETTE.metalDark });
            const tilt = new Matrix4().makeRotationX(-0.55);
            tilt.setPosition(0, 0.3, 0);
            b.with(tilt, () => {
              b.box(0, 0, 0, w, 0.035, 0.34 * d.scale, { color: PALETTE.white, pattern: PATTERN.plain }, { color: col('#31589a'), pattern: PATTERN.solar });
              b.box(0, 0.04, 0, 0.03, 0.012, 0.34 * d.scale, { color: PALETTE.white });
            });
          });
          break;
        }
        case 'crane':
          b.with(at, () => addCrane(b, d.scale));
          glowB.with(at, () => glowB.box(0, 14.6 * d.scale, 0, 0.18, 0.12, 0.18, { color: col('#ff5a3c') }));
          break;
        case 'rotor': {
          b.with(at, () => {
            b.box(0, 0, 0.18, 0.34, 0.34, 0.62, { color: PALETTE.white, pattern: PATTERN.plate }, { color: PALETTE.white });
            b.box(0, 0.36, 0.35, 0.05, 0.05, 0.3, { color: PALETTE.coral });
          });
          const forward = new Vector3(-Math.sin(d.yaw), 0, -Math.cos(d.yaw));
          this.rotors.push({
            pos: new Vector3(d.x, d.y, d.z).addScaledVector(forward, 0.62),
            yaw: d.yaw,
            scale: d.scale,
            angle: phase,
            speed: 1.3 + (phase % 1) * 0.5,
          });
          break;
        }
        default:
          break; // grass, shrubs and pines are handled by the vegetation system
      }
    }

    for (const b of chunks.values()) {
      if (b.empty) continue;
      const mesh = new Mesh(b.build({ pattern: true }), surface);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
    }
    if (!cloth.empty) {
      const mesh = cloth.build();
      this.materials.push(mesh.material as Material);
      this.group.add(mesh);
    }
    if (!glowB.empty) this.group.add(new Mesh(glowB.build(), glow));
    if (!floating.empty) {
      const material = floatingMaterial();
      this.materials.push(material);
      const mesh = new Mesh(floating.build({ tint: true }), material);
      mesh.castShadow = true;
      this.group.add(mesh);
    }
    if (atlas && !signB.empty) {
      this.textures.push(atlas.texture);
      const material = new MeshLambertMaterial({ map: atlas.texture, vertexColors: true });
      material.emissive.set('#ffffff');
      material.emissiveMap = atlas.texture;
      material.emissiveIntensity = 0.25;
      this.materials.push(material);
      this.group.add(new Mesh(signB.build({ uv: true }), material));
    }
    if (this.rotors.length) this.buildRotors(surface);
    this.update(0);
  }

  private buildRotors(material: Material): void {
    const b = new GeoBuilder();
    b.ellipsoid(0, 0, 0, 0.3, 0.3, 0.42, 1, { color: PALETTE.white });
    for (let i = 0; i < 3; i++) {
      const rot = new Matrix4().makeRotationZ((i / 3) * Math.PI * 2);
      b.with(rot, () => {
        // A tapered, slightly twisted blade with a coral tip.
        const sections = 5;
        for (let s = 0; s < sections; s++) {
          const t0 = s / sections;
          const t1 = (s + 1) / sections;
          const y0 = 0.25 + t0 * 5;
          const y1 = 0.25 + t1 * 5;
          const w0 = 0.34 - t0 * 0.24;
          const w1 = 0.34 - t1 * 0.24;
          const z0 = -0.02 - (1 - t0) * 0.06;
          const z1 = -0.02 - (1 - t1) * 0.06;
          const color = { color: s === sections - 1 ? PALETTE.coral : PALETTE.white, pattern: PATTERN.plain };
          b.quad([-w0, y0, z0], [w0 * 0.3, y0, z0 - 0.05], [w1 * 0.3, y1, z1 - 0.05], [-w1, y1, z1], color);
          b.quad([w0 * 0.3, y0, z0 - 0.05], [-w0, y0, z0], [-w1, y1, z1], [w1 * 0.3, y1, z1 - 0.05], color);
        }
      });
    }
    const geometry = b.build({ pattern: true });
    const mesh = new InstancedMesh(geometry, material, this.rotors.length);
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    this.rotorMesh = mesh;
    this.group.add(mesh);
  }

  update(dt: number): void {
    this.time += dt;
    const mesh = this.rotorMesh;
    if (!mesh) return;
    const q = new Quaternion();
    const e = new Euler(0, 0, 0, 'YXZ');
    const s = new Vector3();
    const m = new Matrix4();
    for (let i = 0; i < this.rotors.length; i++) {
      const r = this.rotors[i]!;
      r.angle += dt * r.speed;
      q.setFromEuler(e.set(0, r.yaw, r.angle));
      m.compose(r.pos, q, s.setScalar(r.scale));
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof Mesh) o.geometry.dispose();
    });
    this.rotorMesh?.dispose();
    for (const m of this.materials) m.dispose();
    for (const t of this.textures) t.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }
}

/** Buoys and boats bob on the swell; the tint channel carries the phase. */
function floatingMaterial(): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTime = shared.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nattribute float aTint;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y += sin(uTime * 1.4 + aTint) * 0.09 + sin(uTime * 2.3 + aTint * 1.7) * 0.035;');
  };
  material.customProgramCacheKey = () => 'sb-floating';
  return material;
}

/** A small wooden fishing skiff; bow toward local -Z. */
function addBoat(b: GeoBuilder, d: DecorDef, phase: number): void {
  const s = d.scale;
  const tint = phase % 6.28;
  const hull = { color: PALETTE.white, tint };
  const stripe = { color: PALETTE.coral, tint };
  const deck = { color: PALETTE.deck, tint };
  const L = 2.6 * s;
  const W = 0.95 * s;
  const outline: [number, number][] = [
    [0, -L],
    [W * 0.75, -L * 0.55],
    [W, 0],
    [W * 0.85, L * 0.85],
    [-W * 0.85, L * 0.85],
    [-W, 0],
    [-W * 0.75, -L * 0.55],
  ];
  const ring = (y: number, k: number) => outline.map(([x, z]) => [x * k, y, z * (0.4 + k * 0.6)] as [number, number, number]);
  const keel = ring(-0.3 * s, 0.55);
  const mid = ring(0.22 * s, 0.95);
  const top = ring(0.48 * s, 1.0);
  const n = outline.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    // The outline runs clockwise seen from above, so this order faces outward.
    b.quad(keel[i]!, mid[i]!, mid[j]!, keel[j]!, hull);
    b.quad(mid[i]!, top[i]!, top[j]!, mid[j]!, stripe);
    b.tri(0, 0.42 * s, 0, top[j]![0], 0.44 * s, top[j]![2], top[i]![0], 0.44 * s, top[i]![2], deck);
  }
  b.box(0, 0.75 * s, L * 0.35, W * 0.45, 0.3 * s, L * 0.18, { color: PALETTE.white, tint });
  b.box(0, 1.1 * s, L * 0.35, W * 0.55, 0.06 * s, L * 0.23, { color: PALETTE.copper, tint });
  b.box(0, 1.6 * s, -L * 0.15, 0.04, 1.2 * s, 0.04, { color: PALETTE.woodDark, tint });
  b.tri(0, 2.75 * s, -L * 0.15, 0, 1.0 * s, -L * 0.15, 0, 1.15 * s, L * 0.15, { color: FABRIC[1]!, tint });
  b.tri(0, 2.75 * s, -L * 0.15, 0, 1.15 * s, L * 0.15, 0, 1.0 * s, -L * 0.15, { color: FABRIC[1]!, tint });
}

/** A copper harbour crane; jib toward local -Z. */
function addCrane(b: GeoBuilder, s: number): void {
  const frame = { color: PALETTE.copper, pattern: PATTERN.copper };
  const dark = { color: PALETTE.copperDark };
  const H = 13 * s;
  const r = 0.9 * s;
  b.box(0, 0.25 * s, 0, r + 0.4, 0.25 * s, r + 0.4, { color: PALETTE.concrete, pattern: PATTERN.concrete });
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) b.box(sx * r, H / 2, sz * r, 0.11, H / 2, 0.11, frame);
  const bays = 6;
  for (let i = 0; i < bays; i++) {
    const y0 = 0.5 * s + (i / bays) * (H - 0.5 * s);
    const y1 = 0.5 * s + ((i + 1) / bays) * (H - 0.5 * s);
    for (let face = 0; face < 4; face++) {
      const rot = new Matrix4().makeRotationY((face * Math.PI) / 2);
      b.with(rot, () => {
        const len = Math.hypot(2 * r, y1 - y0);
        const ang = Math.atan2(2 * r, y1 - y0) * (i % 2 ? 1 : -1);
        const m = new Matrix4().makeRotationZ(ang);
        m.setPosition(0, (y0 + y1) / 2, r);
        b.with(m, () => b.box(0, 0, 0, 0.05, len / 2, 0.05, dark));
        b.box(0, y1, r, r, 0.05, 0.05, dark);
      });
    }
  }
  b.box(0, H + 0.2, 0, r + 0.15, 0.2, r + 0.15, frame);
  b.box(0.25 * s, H + 1.0 * s, 0, 0.6 * s, 0.6 * s, 0.7 * s, { color: PALETTE.white, pattern: PATTERN.plate });
  // Jib and counter-jib.
  b.box(0, H + 0.6 * s, -5.5 * s, 0.22 * s, 0.2 * s, 6 * s, frame);
  b.box(0, H + 0.6 * s, 3 * s, 0.22 * s, 0.18 * s, 2.4 * s, frame);
  b.box(0, H + 0.45 * s, 5.2 * s, 0.6 * s, 0.55 * s, 0.6 * s, { color: PALETTE.slate, pattern: PATTERN.concrete });
  b.box(0, H + 2.3 * s, 0, 0.1, 1.4 * s, 0.1, frame);
  for (const [z, len] of [[-9, 9.3], [4, 4.6]] as const) {
    const dz = z * s;
    const top = H + 3.6 * s;
    const jy = H + 0.8 * s;
    const m = new Matrix4().makeRotationX(Math.atan2(dz, -(top - jy)) + Math.PI);
    m.setPosition(0, (top + jy) / 2, dz / 2);
    b.with(m, () => b.box(0, 0, 0, 0.025, (len * s) / 2, 0.025, dark));
  }
  // Cable and hook.
  b.box(0, H - 2.4 * s, -9.5 * s, 0.025, 3 * s, 0.025, { color: PALETTE.black });
  b.box(0, H - 5.6 * s, -9.5 * s, 0.22 * s, 0.25 * s, 0.14 * s, { color: PALETTE.amber });
  b.box(0, H - 6.4 * s, -9.5 * s, 0.8 * s, 0.55 * s, 0.55 * s, { color: PALETTE.verdigris, pattern: PATTERN.plate });
}
