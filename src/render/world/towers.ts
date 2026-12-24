/**
 * The two wind towers: copper mast with perch, symbol-marked braces, the lift
 * column, the creaking fall around the hinge and the landed bridge.
 */
import {
  BufferAttribute,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Quaternion,
  ShaderMaterial,
  Sprite,
  SpriteMaterial,
  UniformsLib,
  UniformsUtils,
  Vector3,
  type CanvasTexture,
  type Material,
} from 'three';
import type { MapData, TowerDef } from '../../map/types';
import { forwardXZ } from '../../shared/math';
import { damageStage } from '../../sim/env/environment';
import type { Sim } from '../../sim/sim';
import { TOWER } from '../../sim/tuning';
import type { ColliderDef } from '../../sim/world/collider';
import { GeoBuilder, hash3 } from '../geo/builder';
import { colliderMatrix } from '../geo/solids';
import { PATTERN, addStyled } from '../geo/styles';
import { surfaceMaterial } from '../materials';
import { FABRIC, PALETTE, col } from '../palette';
import { beam } from '../shapes';
import { symbolAtlas, symbolUv } from '../textures';
import { WIND, shared } from '../uniforms';
import { ClothBuilder } from './cloth';

const DAMAGE = [0, 0.55, 1, 1] as const;

interface TowerVis {
  def: TowerDef;
  mast: Group;
  braces: Group;
  braceMesh: Mesh;
  /** Vertex ranges of each brace inside braceMesh. */
  ranges: [number, number][];
  stages: [number, number];
  flash: [number, number];
  fallen: (Mesh | null)[];
  stump: Mesh;
  lift: Group;
  liftFade: number;
  liftUniform: { value: number };
}

export class TowerView {
  readonly group = new Group();
  private readonly towers: TowerVis[] = [];
  private readonly materials: Material[] = [];
  private readonly atlas: CanvasTexture;
  private readonly surface = surfaceMaterial();
  private sim: Sim | null = null;

  constructor(map: MapData) {
    this.atlas = symbolAtlas();
    this.materials.push(this.surface);
    const plateMaterial = new MeshBasicMaterial({ map: this.atlas, toneMapped: false });
    this.materials.push(plateMaterial);
    for (const def of map.towers) this.towers.push(this.buildTower(def, plateMaterial));
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    for (const t of this.towers) {
      t.stages = [0, 0];
      t.flash = [0, 0];
      t.liftFade = 1;
      this.paintBraces(t);
    }
    this.update(0);
  }

  /** Highlights a brace that was just hit. */
  hit(tower: number, brace: 0 | 1): void {
    const t = this.towers.find((v) => v.def.id === tower);
    if (t) t.flash[brace] = 0.16;
  }

  private buildTower(def: TowerDef, plateMaterial: Material): TowerVis {
    const base = def.base;
    const rel = (c: ColliderDef): ColliderDef => ({ ...c, x: c.x - base.x, z: c.z - base.z, y0: c.y0 - base.y, y1: c.y1 - base.y });

    const mast = new Group();
    mast.position.set(base.x, base.y, base.z);
    const b = new GeoBuilder();
    const cloth = new ClothBuilder();
    const trunk = def.standing.find((c) => c.visual === 'mast');
    const h = trunk ? trunk.y1 - base.y : def.height;
    const w = trunk ? trunk.hx : def.width / 2;
    this.buildShaft(b, w, h);
    for (const c of def.standing) {
      if (c === trunk) continue;
      const local = rel(c);
      b.with(colliderMatrix(local), () => addStyled(b, local));
      // Struts under the perch deck.
      if (c.visual === 'deck') {
        const sx = Math.sign(local.x) || 1;
        for (const dz of [-local.hz + 0.2, local.hz - 0.2]) {
          beam(b, sx * w, local.y0 - 2.4, dz * 0.4, local.x + sx * local.hx * 0.6, local.y0, dz, 0.09, { color: PALETTE.copperDark });
        }
      }
    }
    // Crown: cap, vent ring, antenna and fabric streamers that show the wind.
    b.box(0, h + 0.2, 0, w + 0.35, 0.2, w + 0.35, { color: PALETTE.copperDark, pattern: PATTERN.plate });
    b.cylinder(0, h + 0.4, 0, w * 0.75, w * 0.55, 1.1, 8, { color: PALETTE.verdigris, pattern: PATTERN.copper });
    b.cylinder(0, h + 1.5, 0, 0.09, 0.05, 3.2, 6, { color: PALETTE.white });
    b.ellipsoid(0, h + 4.8, 0, 0.18, 0.18, 0.18, 1, { color: PALETTE.coral });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
      beam(b, Math.cos(a) * w * 1.2, h + 0.4, Math.sin(a) * w * 1.2, 0, h + 3.4, 0, 0.022, { color: PALETTE.metalDark });
    }
    const main = FABRIC[def.id === 0 ? 0 : 2]!;
    const band = col('#fff1d0');
    cloth.strip(0, h + 3.4, 0, 6.5, 0.95, 0.35, 16, 2, (s, r) => ((s % 4 < 2) !== (r === 0) ? main : band), def.id * 2, 0.55, 0.9);
    cloth.strip(0, h + 2.2, 0, 4.8, 0.55, 0.2, 14, 1, (s) => (s % 4 < 3 ? main : band), def.id * 2 + 1.3, 0.45, 1.2);
    // Mid-height banners.
    for (let i = 0; i < 2; i++) {
      const y = h * (0.45 + 0.22 * i);
      const side = i === 0 ? 1 : -1;
      const nx = -WIND.y * side * (w + 0.1);
      const nz = WIND.x * side * (w + 0.1);
      cloth.strip(nx, y, nz, 3.2, 0.45, 0.16, 10, 1, () => main, i * 3 + def.id, 0.3, 1.0);
    }
    const mastMesh = new Mesh(b.build({ pattern: true }), this.surface);
    mastMesh.castShadow = true;
    mastMesh.receiveShadow = true;
    mast.add(mastMesh);
    if (!cloth.empty) {
      const clothMesh = cloth.build();
      this.materials.push(clothMesh.material as Material);
      clothMesh.castShadow = false;
      mast.add(clothMesh);
    }
    this.group.add(mast);

    // Braces: bodies (with cracks as they weaken), symbol plates and a beacon each.
    const braces = new Group();
    braces.position.copy(mast.position);
    const bb = new GeoBuilder();
    const plates = new GeoBuilder();
    const ranges: [number, number][] = [];
    for (const brace of def.braces) {
      const c = rel(brace.collider);
      const start = bb.vertexCount;
      const hb = c.y1 - c.y0;
      bb.box(c.x, c.y0 + hb / 2, c.z, c.hx, hb / 2, c.hz, { color: col('#e8892f'), pattern: PATTERN.plate });
      for (const yy of [0.35, 0.62, 2.55]) bb.box(c.x, c.y0 + yy, c.z, c.hx + 0.02, 0.07, c.hz + 0.02, { color: PALETTE.black });
      bb.box(c.x, c.y0 + 0.09, c.z, c.hx + 0.14, 0.11, c.hz + 0.14, { color: PALETTE.concrete, pattern: PATTERN.concrete });
      bb.box(c.x, c.y1 + 0.06, c.z, c.hx + 0.06, 0.07, c.hz + 0.06, { color: PALETTE.copperDark });
      // Guy cable up to the mast.
      beam(bb, c.x, c.y1, c.z, Math.sign(c.x) * w * 0.9, c.y1 + 4.5, Math.sign(c.z) * w * 0.9, 0.035, { color: PALETTE.metalDark });
      ranges.push([start, bb.vertexCount]);
      // Symbol plates on all four faces.
      const size = c.hx * 0.94;
      const cy = c.y0 + 1.55;
      const [u0, v0, u1, v1] = symbolUv(brace.symbol);
      const white = { color: col('#ffffff') };
      for (let f = 0; f < 4; f++) {
        const rot = new Matrix4().makeRotationY((f * Math.PI) / 2);
        rot.setPosition(c.x, cy, c.z);
        plates.with(rot, () => {
          const z = c.hz + 0.012;
          plates.quad([-size, -size, z], [size, -size, z], [size, size, z], [-size, size, z], white, undefined, [u0, v0, u1, v0, u1, v1, u0, v1]);
        });
      }
      const tex = this.atlas.clone();
      tex.offset.set(u0, v0);
      tex.repeat.set(u1 - u0, v1 - v0);
      tex.needsUpdate = true;
      const sprite = new Sprite(new SpriteMaterial({ map: tex, toneMapped: false, transparent: true, opacity: 0.95 }));
      sprite.position.set(c.x * 1.25, c.y1 + 0.75, c.z * 1.25);
      sprite.scale.set(0.72, 0.72, 1);
      braces.add(sprite);
    }
    const braceGeometry = bb.build({ pattern: true });
    const inst = new BufferAttribute(new Float32Array(braceGeometry.getAttribute('position').count * 3), 3);
    inst.setUsage(DynamicDrawUsage);
    braceGeometry.setAttribute('aInst', inst);
    const damaged = surfaceMaterial({ damage: true });
    this.materials.push(damaged);
    const braceMesh = new Mesh(braceGeometry, damaged);
    braceMesh.receiveShadow = true;
    braces.add(braceMesh, new Mesh(plates.build({ uv: true }), plateMaterial));
    this.group.add(braces);

    // Broken stump left at the hinge once the mast goes.
    const sb = new GeoBuilder();
    const stumpStyle = { color: PALETTE.copper, pattern: PATTERN.copper };
    sb.box(0, -0.2, 0, w + 0.02, 0.75, w + 0.02, stumpStyle);
    for (let i = 0; i < 9; i++) {
      const x = (hash3(i, def.id, 1) - 0.5) * w * 1.7;
      const z = (hash3(i, def.id, 2) - 0.5) * w * 1.7;
      const tall = 0.25 + hash3(i, def.id, 3) * 0.7;
      sb.cylinder(x, 0.5, z, 0.16, 0.02, tall, 4, { color: PALETTE.copperDark }, { top: false, bottom: false }, i);
    }
    const stump = new Mesh(sb.build({ pattern: true }), this.surface);
    stump.position.copy(mast.position);
    stump.castShadow = true;
    stump.visible = false;
    this.group.add(stump);

    // Lift pad on the ground and the rising air column.
    const u = def.updraft;
    const pad = new GeoBuilder();
    pad.cylinder(u.x, u.y0 - 0.06, u.z, u.radius + 0.25, u.radius + 0.2, 0.09, 24, { color: PALETTE.copperDark, pattern: PATTERN.copper });
    pad.cylinder(u.x, u.y0 + 0.03, u.z, u.radius - 0.15, u.radius - 0.15, 0.02, 24, { color: PALETTE.slate, pattern: PATTERN.plate });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI;
      pad.with(new Matrix4().makeRotationY(a).setPosition(u.x, u.y0 + 0.06, u.z), () => pad.box(0, 0, 0, u.radius - 0.15, 0.015, 0.05, { color: PALETTE.copperLight }));
    }
    const padMesh = new Mesh(pad.build({ pattern: true }), this.surface);
    padMesh.receiveShadow = true;
    this.group.add(padMesh);
    const liftUniform = { value: 1 };
    const lift = new Group();
    const streaks = liftStreaks(def, liftUniform);
    const rings = liftRings(def, liftUniform);
    this.materials.push(streaks.material as Material, rings.material as Material);
    lift.add(streaks, rings);
    this.group.add(lift);

    return {
      def,
      mast,
      braces,
      braceMesh,
      ranges,
      stages: [0, 0],
      flash: [0, 0],
      fallen: [null, null],
      stump,
      lift,
      liftFade: 1,
      liftUniform,
    };
  }

  /** The square copper shaft (its faces match the trunk collider). */
  private buildShaft(b: GeoBuilder, w: number, h: number): void {
    const shaft = { color: PALETTE.copper, pattern: PATTERN.copper };
    b.box(0, (h - 1) / 2, 0, w, (h + 1) / 2, w, shaft, { color: PALETTE.copperDark });
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * w, h / 2, sz * w, 0.09, h / 2 + 0.05, 0.09, { color: PALETTE.copperDark });
    for (let y = 3; y < h - 1; y += 3.4) {
      b.box(0, y, 0, w + 0.07, 0.11, w + 0.07, { color: PALETTE.copperLight });
      // Vent panels between bands.
      for (let f = 0; f < 4; f++) {
        const rot = new Matrix4().makeRotationY((f * Math.PI) / 2);
        b.with(rot, () => {
          if ((Math.floor(y / 3.4) + f) % 3 !== 0) return;
          b.box(0, y + 1.6, w + 0.02, w * 0.5, 0.75, 0.03, { color: PALETTE.verdigris, pattern: PATTERN.corrugated });
        });
      }
    }
    // Ladder rungs up one face (decorative).
    for (let y = 1.2; y < h - 0.6; y += 0.45) b.box(0, y, -w - 0.06, 0.28, 0.025, 0.025, { color: PALETTE.metalDark });
    for (const sx of [-0.3, 0.3]) b.box(sx, h / 2, -w - 0.07, 0.03, h / 2 - 0.6, 0.03, { color: PALETTE.metalDark });
    // Collar at the hinge.
    b.box(0, 0.25, 0, w + 0.28, 0.3, w + 0.28, { color: PALETTE.slate, pattern: PATTERN.plate });
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      b.cylinder(Math.cos(a) * (w + 0.18), 0.52, Math.sin(a) * (w + 0.18), 0.07, 0.06, 0.1, 6, { color: PALETTE.metal });
    }
  }

  private paintBraces(t: TowerVis): void {
    const attr = t.braceMesh.geometry.getAttribute('aInst') as BufferAttribute;
    for (let i = 0; i < 2; i++) {
      const [from, to] = t.ranges[i]!;
      const damage = DAMAGE[t.stages[i]!]!;
      const flash = Math.min(1, t.flash[i]! * 6) * 0.5;
      for (let v = from; v < to; v++) attr.setXYZ(v, damage, flash, 0);
    }
    attr.needsUpdate = true;
  }

  private fallMesh(t: TowerVis, direction: 0 | 1): Mesh {
    let mesh = t.fallen[direction];
    if (mesh) return mesh;
    const b = new GeoBuilder();
    for (const c of t.def.falls[direction].colliders) b.with(colliderMatrix(c), () => addStyled(b, c));
    mesh = new Mesh(b.build({ pattern: true }), this.surface);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    t.fallen[direction] = mesh;
    return mesh;
  }

  update(dt: number): void {
    for (const t of this.towers) {
      const state = this.sim?.env.towers.find((s) => s.id === t.def.id);
      const phase = state?.phase ?? 'standing';
      const standing = phase === 'standing';
      t.mast.visible = phase !== 'fallen';
      t.braces.visible = standing;
      t.stump.visible = !standing;
      for (let d = 0; d < 2; d++) {
        const mesh = t.fallen[d];
        if (mesh) mesh.visible = false;
      }
      if (state && state.direction !== null) {
        const fall = t.def.falls[state.direction];
        if (phase === 'fallen') {
          this.fallMesh(t, state.direction).visible = true;
        } else {
          const dir = forwardXZ(fall.azimuth);
          // Tip about the horizontal axis at the hinge, toward the fall azimuth.
          const axis = new Vector3(dir.z, 0, -dir.x).normalize();
          const shake = state.fallClock < TOWER.warnTime ? Math.sin(state.fallClock * 37) * 0.004 : 0;
          t.mast.quaternion.setFromAxisAngle(axis, state.angle + shake);
        }
      } else {
        t.mast.quaternion.identity();
      }
      let repaint = false;
      for (let i = 0; i < 2; i++) {
        const stage = state ? damageStage(state.braceHp[i]!, TOWER.braceHp) : 0;
        if (stage !== t.stages[i]) {
          t.stages[i] = stage;
          repaint = true;
        }
        if (t.flash[i]! > 0) {
          t.flash[i] = Math.max(0, t.flash[i]! - dt);
          repaint = true;
        }
      }
      if (repaint) this.paintBraces(t);
      t.liftFade = Math.max(0, Math.min(1, t.liftFade + (standing ? dt : -dt) * 2));
      t.liftUniform.value = t.liftFade;
      t.lift.visible = t.liftFade > 0.01;
    }
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof Mesh) o.geometry.dispose();
      else if (o instanceof Sprite) {
        o.material.map?.dispose();
        o.material.dispose();
      }
    });
    for (const m of this.materials) m.dispose();
    this.atlas.dispose();
    this.group.removeFromParent();
    this.group.clear();
  }
}

function liftMaterial(vertex: string, uniforms: Record<string, { value: unknown }>): ShaderMaterial {
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: true,
    uniforms: UniformsUtils.merge([UniformsLib.fog, {}]),
    vertexShader: `
#include <common>
#include <fog_pars_vertex>
uniform float uTime;
uniform vec3 uBase;
uniform float uHeight;
uniform float uRadius;
uniform float uFade;
attribute vec4 aSeed;
varying float vAlpha;
void main() {
${vertex}
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
#include <common>
#include <fog_pars_fragment>
uniform vec3 uColor;
varying float vAlpha;
void main() {
  gl_FragColor = vec4(uColor, vAlpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`,
  });
  Object.assign(material.uniforms, uniforms, { uTime: shared.uTime });
  return material;
}

function seeded(count: number, id: number): Float32Array {
  const out = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    out[i * 4] = hash3(i, id, 1) * Math.PI * 2;
    out[i * 4 + 1] = 0.25 + 0.75 * Math.sqrt(hash3(i, id, 2));
    out[i * 4 + 2] = hash3(i, id, 3);
    out[i * 4 + 3] = 7 + hash3(i, id, 4) * 6;
  }
  return out;
}

function columnUniforms(def: TowerDef, fade: { value: number }, color: Color) {
  const u = def.updraft;
  return {
    uBase: { value: new Vector3(u.x, u.y0, u.z) },
    uHeight: { value: u.y1 - u.y0 },
    uRadius: { value: u.radius },
    uFade: fade,
    uColor: { value: color },
  };
}

/** Upward streaks of air spiralling in the lift column. */
function liftStreaks(def: TowerDef, fade: { value: number }): Mesh {
  const count = 90;
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array([-0.045, -1, 0, 0.045, -1, 0, 0.045, 1, 0, -0.045, 1, 0]), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.setAttribute('aSeed', new InstancedBufferAttribute(seeded(count, def.id + 1), 4));
  geometry.instanceCount = count;
  const material = liftMaterial(
    `  float t = fract(aSeed.z + uTime * aSeed.w / uHeight);
  float ang = aSeed.x + uTime * 0.8 + t * 5.0;
  float r = uRadius * aSeed.y;
  vec3 c = uBase + vec3(cos(ang) * r, t * uHeight, sin(ang) * r);
  vec3 toCam = cameraPosition - c;
  vec3 side = normalize(vec3(-toCam.z, 0.0, toCam.x) + vec3(1e-4, 0.0, 0.0));
  vec3 p = c + side * position.x + vec3(0.0, position.y * 0.85, 0.0);
  // Bright head, faint tail.
  vAlpha = uFade * 0.55 * smoothstep(0.0, 0.07, t) * (1.0 - smoothstep(0.75, 1.0, t)) * (position.y > 0.0 ? 1.0 : 0.12);`,
    columnUniforms(def, fade, col('#e9fbff')),
  );
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}

/** Flat rings drifting upward, so the lift reads from a distance. */
function liftRings(def: TowerDef, fade: { value: number }): Mesh {
  const count = 7;
  const segments = 40;
  const pos: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pos.push(Math.cos(a), 0, Math.sin(a), Math.cos(a), 1, Math.sin(a));
    if (i < segments) {
      const k = i * 2;
      index.push(k, k + 1, k + 3, k, k + 3, k + 2);
    }
  }
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  geometry.setIndex(index);
  geometry.setAttribute('aSeed', new InstancedBufferAttribute(seeded(count, def.id + 7), 4));
  geometry.instanceCount = count;
  const material = liftMaterial(
    `  float t = fract(float(gl_InstanceID) / 7.0 + uTime * 5.0 / uHeight);
  float r = uRadius * (0.92 + 0.1 * sin(uTime * 2.0 + aSeed.x));
  vec3 p = uBase + vec3(position.x * r, t * uHeight + position.y * 0.16, position.z * r);
  vAlpha = uFade * 0.6 * smoothstep(0.0, 0.05, t) * (1.0 - smoothstep(0.7, 1.0, t));`,
    columnUniforms(def, fade, col('#bff4ff')),
  );
  const mesh = new Mesh(geometry, material);
  mesh.frustumCulled = false;
  return mesh;
}
