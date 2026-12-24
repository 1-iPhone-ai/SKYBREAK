/**
 * World pickups with recognisable silhouettes, rarity rings (a different shape
 * per tier) and light beams, plus searchable caches that swing open.
 */
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector3,
  type Material,
} from 'three';
import type { Sim } from '../sim/sim';
import { RARITY } from '../sim/tuning';
import type { LootContent, LootItem } from '../sim/types';
import { buildParts, type PartSet } from './characters/models';
import { GeoBuilder, hash3 } from './geo/builder';
import { PATTERN } from './geo/styles';
import { glowMaterial, lootMaterial, surfaceMaterial } from './materials';
import { PALETTE, col } from './palette';
import { shared } from './uniforms';

type ModelKey = 'carbine' | 'scattergun' | 'longrifle' | 'light' | 'shells' | 'rifle' | 'mend' | 'cell' | 'salvage';

const RING_TINT = RARITY.map((r) => new Color(r.color));
const NEUTRAL = col('#eef6f4');

/** A grow-on-demand instanced mesh with an optional per-instance attribute. */
class Instances {
  mesh!: InstancedMesh;
  private extra: InstancedBufferAttribute | null = null;
  private count = 0;

  constructor(
    private readonly parent: Group,
    private readonly geometry: BufferGeometry,
    private readonly material: Material,
    private capacity: number,
    private readonly extraName: string | null = null,
    private readonly colored = false,
    private readonly shadows = false,
  ) {
    this.allocate();
  }

  private allocate(): void {
    if (this.extraName) {
      this.extra = new InstancedBufferAttribute(new Float32Array(this.capacity * 3), 3);
      this.extra.setUsage(DynamicDrawUsage);
      this.geometry.setAttribute(this.extraName, this.extra);
    }
    this.mesh = new InstancedMesh(this.geometry, this.material, this.capacity);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    if (this.colored) this.mesh.setColorAt(0, NEUTRAL);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = this.shadows;
    this.parent.add(this.mesh);
  }

  begin(): void {
    this.count = 0;
  }

  add(matrix: Matrix4, color?: Color, ex = 0, ey = 0, ez = 0): void {
    if (this.count >= this.capacity) this.grow();
    const i = this.count++;
    this.mesh.setMatrixAt(i, matrix);
    if (color) this.mesh.setColorAt(i, color);
    this.extra?.setXYZ(i, ex, ey, ez);
  }

  private grow(): void {
    const old = this.mesh;
    const oldExtra = this.extra;
    this.capacity *= 2;
    this.parent.remove(old);
    this.allocate();
    (this.mesh.instanceMatrix.array as Float32Array).set(old.instanceMatrix.array as Float32Array);
    if (old.instanceColor) (this.mesh.instanceColor!.array as Float32Array).set(old.instanceColor.array as Float32Array);
    if (oldExtra) (this.extra!.array as Float32Array).set(oldExtra.array as Float32Array);
    old.dispose();
  }

  end(): void {
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    if (this.extra) this.extra.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.mesh.dispose();
  }
}

export class LootView {
  readonly group = new Group();
  private readonly models: Record<ModelKey, Instances>;
  private readonly rings: Instances[];
  private readonly beams: Instances;
  private readonly cacheBody: Instances;
  private readonly cacheLid: Instances;
  private readonly cacheSeam: Instances;
  private readonly materials: Material[];
  private sim: Sim | null = null;
  private version = -1;
  private readonly openness: number[] = [];
  private readonly parts: PartSet = buildParts();
  private animating = false;

  constructor() {
    const loot = lootMaterial();
    const surface = surfaceMaterial();
    const glow = glowMaterial();
    const ringMaterial = glowMaterial();
    ringMaterial.side = DoubleSide;
    ringMaterial.transparent = true;
    ringMaterial.opacity = 0.9;
    ringMaterial.depthWrite = false;
    const beam = beamMaterial();
    this.materials = [loot, surface, glow, ringMaterial, beam];
    const w = this.parts.weapons;
    const make = (g: BufferGeometry) => new Instances(this.group, g, loot, 32, 'aAnim');
    // The character weapon models carry a tint channel the loot shader ignores.
    this.models = {
      carbine: make(w.carbine),
      scattergun: make(w.scattergun),
      longrifle: make(w.longrifle),
      mend: make(w.mend),
      cell: make(w.cell),
      light: make(ammoBox('light')),
      shells: make(ammoBox('shells')),
      rifle: make(ammoBox('rifle')),
      salvage: make(salvageHeap()),
    };
    this.rings = [ringGeometry(32), ringGeometry(4), ringGeometry(6, 8)].map((g) => new Instances(this.group, g, ringMaterial, 64, null, true));
    this.beams = new Instances(this.group, beamGeometry(), beam, 64, null, true);
    this.cacheBody = new Instances(this.group, cacheBodyGeometry(), surface, 16, null, false, true);
    this.cacheLid = new Instances(this.group, cacheLidGeometry(), surface, 16, null, false, true);
    this.cacheSeam = new Instances(this.group, cacheSeamGeometry(), glow, 16);
    for (const g of [this.parts.pelvis, this.parts.torso, this.parts.head, this.parts.upperArm, this.parts.forearm, this.parts.thigh, this.parts.shin, this.parts.boot, this.parts.wing, this.parts.impostor, ...this.parts.helmets, ...this.parts.packs, w.pick, w.tool]) g.dispose();
    this.clear();
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.version = -1;
    this.openness.length = 0;
    if (sim) for (const c of sim.loot.caches) this.openness.push(c.opened ? 1 : 0);
    this.clear();
  }

  private all(): Instances[] {
    return [...Object.values(this.models), ...this.rings, this.beams, this.cacheBody, this.cacheLid, this.cacheSeam];
  }

  private clear(): void {
    for (const i of this.all()) {
      i.begin();
      i.end();
    }
  }

  update(dt: number): void {
    const sim = this.sim;
    if (!sim) return;
    let animating = false;
    sim.loot.caches.forEach((c, i) => {
      const target = c.opened ? 1 : 0;
      const current = this.openness[i] ?? target;
      if (current !== target) {
        this.openness[i] = current < target ? Math.min(target, current + dt * 2.6) : Math.max(target, current - dt * 6);
        animating = true;
      } else this.openness[i] = target;
    });
    if (sim.loot.version === this.version && !animating && !this.animating) return;
    this.animating = animating;
    this.version = sim.loot.version;
    this.rebuild(sim);
  }

  private rebuild(sim: Sim): void {
    for (const i of this.all()) i.begin();
    for (const item of sim.loot.items.values()) this.addItem(item);
    sim.loot.caches.forEach((cache, index) => {
      const open = this.openness[index] ?? 0;
      q.setFromAxisAngle(up, cache.yaw);
      base.compose(p.set(cache.pos.x, cache.pos.y, cache.pos.z), q, one);
      this.cacheBody.add(base);
      // The lid hinges along the back edge (+Z) and swings up and over.
      lid.makeTranslation(0, 0.55, 0.34);
      lid.multiply(tmp.makeRotationX(smooth(open) * 1.9));
      lid.multiply(tmp.makeTranslation(0, -0.55, -0.34));
      this.cacheLid.add(tmp.multiplyMatrices(base, lid));
      if (open < 0.05) {
        this.cacheSeam.add(base);
        lid.compose(p.set(cache.pos.x, cache.pos.y + 0.55, cache.pos.z), q, s.set(0.6, 1.6, 0.6));
        this.beams.add(lid, AMBER);
      }
    });
    for (const i of this.all()) i.end();
  }

  private addItem(item: LootItem): void {
    const key = modelKey(item.content);
    const { x, y, z } = item.pos;
    const phase = hash3(item.id, 3, 5);
    const yaw = phase * Math.PI * 2;
    let tint = NEUTRAL;
    let ring = 0;
    let beamHeight = 0.9;
    let spin = 0;
    let bob = 0;
    if (item.content.kind === 'weapon') {
      const rarity = item.content.rarity;
      tint = RING_TINT[rarity]!;
      ring = rarity;
      beamHeight = 1.4 + rarity * 1.3;
      // Lying on its side.
      euler.set(0, yaw, Math.PI / 2, 'YXZ');
      q.setFromEuler(euler);
      const offset = s.set(0, 0, item.content.id === 'longrifle' ? 0.3 : 0.15).applyQuaternion(q);
      base.compose(p.set(x + offset.x, y + 0.09, z + offset.z), q, s.setScalar(1.35));
    } else {
      q.setFromAxisAngle(up, yaw);
      let lift = 0.02;
      let size = 1.25;
      if (key === 'mend' || key === 'cell') {
        spin = 1.4;
        bob = 0.05;
        lift = key === 'mend' ? 0.24 : 0.28;
        size = 1.7;
        tint = key === 'mend' ? MEND : CELL;
      } else if (item.content.kind === 'ammo') {
        beamHeight = 0;
      } else if (item.content.kind === 'salvage') {
        tint = GOLD;
        beamHeight = 0;
      }
      base.compose(p.set(x, y + lift, z), q, s.setScalar(size));
    }
    this.models[key].add(base, undefined, phase, spin, bob);
    lid.compose(p.set(x, y + 0.03, z), q.setFromAxisAngle(up, yaw), s.setScalar(item.content.kind === 'weapon' ? 1 : 0.62));
    this.rings[ring]!.add(lid, tint);
    if (beamHeight > 0) {
      lid.compose(p.set(x, y, z), q.identity(), s.set(item.content.kind === 'weapon' ? 1 : 0.6, beamHeight, item.content.kind === 'weapon' ? 1 : 0.6));
      this.beams.add(lid, tint);
    }
  }

  dispose(): void {
    for (const i of this.all()) i.dispose();
    for (const m of this.materials) m.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }
}

function modelKey(content: LootContent): ModelKey {
  if (content.kind === 'weapon') return content.id;
  if (content.kind === 'consumable') return content.id;
  if (content.kind === 'ammo') return content.ammo;
  return 'salvage';
}

const up = new Vector3(0, 1, 0);
const q = new Quaternion();
const p = new Vector3();
const s = new Vector3();
const one = new Vector3(1, 1, 1);
const base = new Matrix4();
const lid = new Matrix4();
const tmp = new Matrix4();
const euler = new Euler();
const AMBER = col('#ffc24a');
const MEND = col('#63e58f');
const CELL = col('#6fe0ff');
const GOLD = col('#e8a95a');
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Ammo boxes: distinct shapes and colours per calibre, with rounds on top. */
function ammoBox(kind: 'light' | 'shells' | 'rifle') {
  const b = new GeoBuilder();
  const brass = { color: col('#e3b85a') };
  const dark = { color: col('#26323a') };
  if (kind === 'light') {
    b.box(0, 0.11, 0, 0.18, 0.11, 0.12, { color: col('#3b7c86'), pattern: PATTERN.plate });
    b.box(0, 0.15, 0, 0.185, 0.035, 0.125, { color: col('#f3eddc') });
    for (let i = 0; i < 4; i++) b.cylinder(-0.11 + i * 0.075, 0.22, 0, 0.022, 0.022, 0.08, 6, brass);
  } else if (kind === 'shells') {
    b.box(0, 0.09, 0, 0.19, 0.09, 0.13, { color: col('#a63a2c'), pattern: PATTERN.plate });
    for (let i = 0; i < 6; i++) {
      const x = -0.11 + (i % 3) * 0.11;
      const z = i < 3 ? -0.05 : 0.05;
      b.cylinder(x, 0.18, z, 0.038, 0.038, 0.09, 7, { color: col('#e8564a') });
      b.cylinder(x, 0.18, z, 0.042, 0.042, 0.022, 7, brass);
    }
  } else {
    b.box(0, 0.08, 0, 0.27, 0.08, 0.1, { color: col('#6c7a45'), pattern: PATTERN.plate });
    b.box(0, 0.08, 0, 0.05, 0.085, 0.105, dark);
    for (let i = 0; i < 4; i++) {
      const x = -0.18 + i * 0.12;
      b.cylinder(x, 0.16, 0, 0.022, 0.022, 0.1, 6, brass);
      b.cylinder(x, 0.26, 0, 0.022, 0.004, 0.06, 6, { color: col('#b8763e') });
    }
  }
  return b.build({ tint: true, pattern: true });
}

function salvageHeap() {
  const b = new GeoBuilder();
  const copper = { color: col('#c8763e'), pattern: PATTERN.copper };
  const steel = { color: col('#93a2a6'), pattern: PATTERN.plate };
  b.with(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0.02, 0.07, -0.05), () => b.cylinder(0, -0.22, 0, 0.055, 0.055, 0.44, 7, copper));
  b.with(new Matrix4().makeRotationY(0.7).setPosition(-0.04, 0.12, 0.07), () => b.box(0, 0, 0, 0.17, 0.025, 0.09, steel));
  b.cylinder(0.1, 0.1, 0.06, 0.09, 0.09, 0.05, 8, { color: col('#e8a95a') });
  b.box(-0.1, 0.05, -0.08, 0.07, 0.05, 0.07, { color: col('#4f8f7a') });
  return b.build({ tint: true, pattern: true });
}

/** A flat ring with `sides` sides (32 = circle, 4 = diamond, 6 = hexagon). */
function ringGeometry(sides: number, spikes = 0) {
  const b = new GeoBuilder();
  const white = { color: new Color(1, 1, 1) };
  const ring = (r0: number, r1: number, rot: number) => {
    for (let i = 0; i < sides; i++) {
      const a = rot + (i / sides) * Math.PI * 2;
      const c = rot + ((i + 1) / sides) * Math.PI * 2;
      b.quad(
        [Math.cos(a) * r0, 0, Math.sin(a) * r0],
        [Math.cos(c) * r0, 0, Math.sin(c) * r0],
        [Math.cos(c) * r1, 0, Math.sin(c) * r1],
        [Math.cos(a) * r1, 0, Math.sin(a) * r1],
        white,
      );
    }
  };
  ring(0.42, 0.5, 0);
  // Prime adds outer spikes so the three tiers differ in silhouette.
  for (let i = 0; i < spikes; i++) {
    const a = (i / spikes) * Math.PI * 2;
    b.tri(
      Math.cos(a - 0.13) * 0.53, 0, Math.sin(a - 0.13) * 0.53,
      Math.cos(a) * 0.7, 0, Math.sin(a) * 0.7,
      Math.cos(a + 0.13) * 0.53, 0, Math.sin(a + 0.13) * 0.53,
      white,
    );
  }
  return b.build();
}

/** Two crossed quads; the shader fades them upward. */
function beamGeometry(): BufferGeometry {
  const pos: number[] = [];
  for (const [ax, az] of [
    [1, 0],
    [0, 1],
  ] as const) {
    const w = 0.09;
    pos.push(-ax * w, 0, -az * w, ax * w, 0, az * w, ax * w, 1, az * w, -ax * w, 0, -az * w, ax * w, 1, az * w, -ax * w, 1, -az * w);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  return g;
}

function beamMaterial(): ShaderMaterial {
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    side: DoubleSide,
    fog: true,
    uniforms: UniformsUtils.merge([UniformsLib.fog]),
    vertexShader: `
#include <common>
#include <fog_pars_vertex>
varying float vH;
varying vec3 vColor2;
void main() {
  vH = position.y;
  vColor2 = instanceColor;
  vec4 mvPosition = viewMatrix * modelMatrix * instanceMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
#include <common>
#include <fog_pars_fragment>
uniform float uTime;
varying float vH;
varying vec3 vColor2;
void main() {
  float a = (1.0 - vH) * (1.0 - vH) * 0.55 * (0.85 + 0.15 * sin(uTime * 3.0 - vH * 9.0));
  gl_FragColor = vec4(vColor2 * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #ifdef USE_FOG
    gl_FragColor.rgb *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
  #endif
}`,
  });
  material.uniforms.uTime = shared.uTime;
  return material;
}

function cacheBodyGeometry() {
  const b = new GeoBuilder();
  const shell = { color: col('#2f6f77'), pattern: PATTERN.plate };
  const band = { color: PALETTE.copper, pattern: PATTERN.copper };
  b.box(0, 0.3, 0, 0.55, 0.25, 0.34, shell);
  for (const x of [-0.38, 0.38]) b.box(x, 0.3, 0, 0.06, 0.262, 0.352, band);
  b.box(0, 0.06, 0, 0.58, 0.06, 0.37, { color: PALETTE.slate, pattern: PATTERN.plate });
  b.box(0, 0.4, -0.352, 0.09, 0.1, 0.02, { color: col('#ffd36b') });
  for (const x of [-0.57, 0.57]) b.box(x, 0.36, 0, 0.025, 0.05, 0.14, band);
  return b.build({ pattern: true });
}

function cacheLidGeometry() {
  const b = new GeoBuilder();
  const shell = { color: col('#3b8a90'), pattern: PATTERN.plate };
  const band = { color: PALETTE.copper, pattern: PATTERN.copper };
  b.box(0, 0.66, 0, 0.56, 0.09, 0.35, shell);
  b.box(0, 0.77, 0, 0.46, 0.03, 0.24, shell);
  for (const x of [-0.38, 0.38]) b.box(x, 0.668, 0, 0.06, 0.102, 0.362, band);
  return b.build({ pattern: true });
}

function cacheSeamGeometry() {
  const b = new GeoBuilder();
  const glow = { color: col('#ffdf7a') };
  b.box(0, 0.555, -0.352, 0.52, 0.014, 0.006, glow);
  b.box(0, 0.555, 0.352, 0.52, 0.014, 0.006, glow);
  for (const x of [-0.562, 0.562]) b.box(x, 0.555, 0, 0.006, 0.014, 0.32, glow);
  return b.build();
}
