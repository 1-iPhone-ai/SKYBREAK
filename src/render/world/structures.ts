/**
 * Breakable map structures (discrete damage states and rubble), salvage node
 * scrap piles, and the practice course's ruleset switches and build area.
 */
import {
  CanvasTexture,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  Quaternion,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector3,
} from 'three';
import type { MapData } from '../../map/types';
import { damageStage } from '../../sim/env/environment';
import type { Sim } from '../../sim/sim';
import { SALVAGE } from '../../sim/tuning';
import { GeoBuilder } from '../geo/builder';
import { PATTERN } from '../geo/styles';
import { glowMaterial, surfaceMaterial } from '../materials';
import { PALETTE, col } from '../palette';
import { ShapePools, beam } from '../shapes';

const DAMAGE = [0, 0.55, 1, 1] as const;

const m = new Matrix4();
const q = new Quaternion();
const up = new Vector3(0, 1, 0);
const p = new Vector3();
const s = new Vector3();

export class StructureView {
  readonly group = new Group();
  private readonly pools = new ShapePools();
  private sim: Sim | null = null;
  private envVersion = -1;
  private dirty = true;
  private readonly flashes = new Map<number, number>();
  private readonly nodes: InstancedMesh | null = null;
  private readonly markers: InstancedMesh | null = null;
  private readonly switches = new Group();
  private readonly area = new Group();
  private time = 0;

  constructor(private readonly map: MapData) {
    this.group.add(this.pools.group, this.switches, this.area);
    if (map.salvageNodes.length) {
      const material = surfaceMaterial();
      this.nodes = new InstancedMesh(scrapPile(), material, map.salvageNodes.length);
      this.nodes.castShadow = true;
      this.nodes.receiveShadow = true;
      this.nodes.count = 0;
      this.nodes.frustumCulled = false;
      const marker = new OctahedronGeometry(0.16, 0);
      marker.scale(1, 1.5, 1);
      this.markers = new InstancedMesh(marker, new MeshBasicMaterial({ color: PALETTE.gold, toneMapped: false }), map.salvageNodes.length);
      this.markers.count = 0;
      this.markers.frustumCulled = false;
      this.group.add(this.nodes, this.markers);
    }
    this.rebuild();
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.envVersion = -1;
    this.dirty = true;
    this.flashes.clear();
    this.buildSwitches();
    this.markBuildArea();
    this.update(0);
  }

  /** Brief highlight when a structure takes a hit. */
  hit(id: number): void {
    this.flashes.set(id, 0.14);
    this.dirty = true;
  }

  update(dt: number): void {
    this.time += dt;
    const env = this.sim?.env;
    if (env && env.version !== this.envVersion) {
      this.envVersion = env.version;
      this.dirty = true;
    }
    if (this.flashes.size) {
      for (const [id, t] of this.flashes) {
        if (t - dt <= 0) this.flashes.delete(id);
        else this.flashes.set(id, t - dt);
      }
      this.dirty = true;
    }
    if (this.dirty) this.rebuild();
    this.animateMarkers();
  }

  private rebuild(): void {
    this.dirty = false;
    const env = this.sim?.env;
    this.pools.begin();
    for (const def of this.map.destructibles) {
      const state = env?.destructibles.get(def.id);
      if (state?.destroyed) {
        for (const r of def.rubble ?? []) this.pools.add(r);
        continue;
      }
      const damage = state ? DAMAGE[damageStage(state.hp, def.hp)] : 0;
      const flash = Math.min(1, (this.flashes.get(def.id) ?? 0) * 6) * 0.45;
      for (const c of def.colliders) this.pools.add(c, { damage, flash });
    }
    this.pools.end();
    this.rebuildNodes();
  }

  private rebuildNodes(): void {
    if (!this.nodes || !this.markers) return;
    const env = this.sim?.env;
    let n = 0;
    for (const def of this.map.salvageNodes) {
      const state = env?.nodes.get(def.id);
      if (!state || state.destroyed) continue;
      const left = 1 - state.hits / SALVAGE.nodeHits;
      q.setFromAxisAngle(up, def.yaw);
      m.compose(p.set(def.x, def.y, def.z), q, s.set(0.75 + 0.25 * left, 0.35 + 0.65 * left, 0.75 + 0.25 * left));
      this.nodes.setMatrixAt(n++, m);
    }
    this.nodes.count = n;
    this.nodes.instanceMatrix.needsUpdate = true;
  }

  private animateMarkers(): void {
    const env = this.sim?.env;
    const markers = this.markers;
    if (!markers) return;
    let n = 0;
    for (const def of this.map.salvageNodes) {
      const state = env?.nodes.get(def.id);
      if (!state || state.destroyed) continue;
      q.setFromAxisAngle(up, this.time * 1.6);
      const y = def.y + SALVAGE.nodeSize.y + 0.55 + Math.sin(this.time * 2.2 + def.id) * 0.08;
      m.compose(p.set(def.x, y, def.z), q, s.setScalar(1));
      markers.setMatrixAt(n++, m);
    }
    markers.count = n;
    markers.instanceMatrix.needsUpdate = true;
  }

  private buildSwitches(): void {
    for (const child of [...this.switches.children]) {
      this.switches.remove(child);
      if (child instanceof Mesh) {
        child.geometry.dispose();
        (child.material as MeshBasicMaterial).dispose();
      } else if (child instanceof Sprite) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    }
    const sim = this.sim;
    if (!sim || sim.options.mode !== 'practice') return;
    for (const sw of sim.map.practice.switches) {
      const build = sw.ruleset === 'build';
      const tone = build ? PALETTE.cyan : PALETTE.amber;
      const b = new GeoBuilder();
      b.cylinder(0, 0, 0, 0.38, 0.3, 0.18, 8, { color: PALETTE.concrete, pattern: PATTERN.concrete });
      b.cylinder(0, 0.18, 0, 0.14, 0.11, 0.72, 8, { color: PALETTE.copperDark, pattern: PATTERN.copper });
      b.box(0, 1.02, 0, 0.3, 0.16, 0.16, { color: PALETTE.slate, pattern: PATTERN.plate });
      beam(b, -0.28, 1.2, 0, -0.36, 1.55, 0, 0.025, { color: PALETTE.copper });
      beam(b, 0.28, 1.2, 0, 0.36, 1.55, 0, 0.025, { color: PALETTE.copper });
      const pedestal = new Mesh(b.build({ pattern: true }), surfaceMaterial());
      pedestal.position.set(sw.pos.x, sw.pos.y, sw.pos.z);
      pedestal.castShadow = true;
      const g = new GeoBuilder();
      for (const z of [-0.165, 0.165]) g.box(0, 1.02, z, 0.24, 0.11, 0.006, { color: tone });
      const screen = new Mesh(g.build(), glowMaterial());
      screen.position.copy(pedestal.position);
      const label = textSprite(build ? 'BUILD RULES' : 'ZERO BUILD', tone);
      label.position.set(sw.pos.x, sw.pos.y + 1.75, sw.pos.z);
      this.switches.add(pedestal, screen, label);
    }
  }

  /** Painted corners and a label on the deck, in Build practice only. */
  private markBuildArea(): void {
    for (const child of [...this.area.children]) {
      this.area.remove(child);
      if (child instanceof Mesh) {
        child.geometry.dispose();
        (child.material as MeshBasicMaterial).dispose();
      } else if (child instanceof Sprite) {
        child.material.map?.dispose();
        child.material.dispose();
      }
    }
    const sim = this.sim;
    if (!sim || sim.options.mode !== 'practice' || sim.ruleset !== 'build') return;
    const z = sim.map.practice.zones.buildArea;
    // The zone starts a little under the deck it covers.
    const y = z.minY + 0.11;
    const arm = 0.9;
    const half = 0.07;
    const g = new GeoBuilder();
    for (const [x, sx] of [[z.minX, 1], [z.maxX, -1]] as const) {
      for (const [w, sz] of [[z.minZ, 1], [z.maxZ, -1]] as const) {
        g.box(x + (sx * arm) / 2, y, w + sz * half, arm / 2, 0.008, half, { color: PALETTE.gold });
        g.box(x + sx * half, y, w + (sz * arm) / 2, half, 0.008, arm / 2, { color: PALETTE.gold });
      }
    }
    const label = textSprite('BUILD AREA', PALETTE.gold);
    label.position.set((z.minX + z.maxX) / 2, y + 2.6, z.minZ);
    this.area.add(new Mesh(g.build(), glowMaterial()), label);
  }

  dispose(): void {
    this.sim = null;
    this.buildSwitches();
    this.markBuildArea();
    this.pools.dispose();
    for (const mesh of [this.nodes, this.markers]) {
      if (!mesh) continue;
      mesh.geometry.dispose();
      (mesh.material as MeshBasicMaterial).dispose();
      mesh.dispose();
    }
    this.group.removeFromParent();
    this.group.clear();
  }
}

/** A heap of pipes, plates and a gear filling the node's collision box. */
function scrapPile() {
  const b = new GeoBuilder();
  const rust = { color: col('#a4623c'), pattern: PATTERN.copper };
  const copper = { color: PALETTE.copper, pattern: PATTERN.copper };
  const steel = { color: col('#8d9a9c'), pattern: PATTERN.plate };
  const green = { color: PALETTE.verdigris, pattern: PATTERN.plate };
  const at = (x: number, y: number, z: number, rx: number, ry: number, rz: number) => {
    const t = new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromAxisAngle(up, ry));
    t.multiply(new Matrix4().makeRotationX(rx)).multiply(new Matrix4().makeRotationZ(rz));
    t.setPosition(x, y, z);
    return t;
  };
  b.box(0, 0.16, 0, 0.72, 0.16, 0.52, rust);
  b.with(at(-0.25, 0.45, 0.05, 0.25, 0.4, -0.2), () => b.box(0, 0, 0, 0.42, 0.07, 0.34, steel));
  b.with(at(0.3, 0.55, -0.12, -0.3, -0.5, 0.35), () => b.box(0, 0, 0, 0.3, 0.05, 0.3, green));
  b.with(at(0.05, 0.62, 0.18, 0, 0.3, Math.PI / 2), () => b.cylinder(0, -0.6, 0, 0.11, 0.11, 1.2, 8, copper));
  b.with(at(-0.18, 0.78, -0.16, 0.2, -0.7, Math.PI / 2 - 0.3), () => b.cylinder(0, -0.45, 0, 0.08, 0.08, 0.95, 7, rust));
  b.with(at(0.46, 0.42, 0.26, 0, 0, 0), () => b.cylinder(0, -0.22, 0, 0.2, 0.2, 0.5, 9, green));
  // A toothed gear leaning against the heap.
  b.with(at(-0.52, 0.5, 0.3, Math.PI / 2 - 0.35, 0.6, 0), () => {
    b.cylinder(0, -0.045, 0, 0.3, 0.3, 0.09, 10, copper);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      b.box(Math.cos(a) * 0.34, 0, Math.sin(a) * 0.34, 0.055, 0.045, 0.055, copper);
    }
    b.cylinder(0, 0.045, 0, 0.09, 0.09, 0.05, 8, steel);
  });
  b.box(0.08, 0.96, -0.02, 0.17, 0.14, 0.14, { color: col('#d9a441'), pattern: PATTERN.plate });
  beam(b, -0.6, 0.25, -0.35, 0.55, 0.95, -0.25, 0.035, steel);
  beam(b, 0.62, 0.2, 0.38, 0.1, 1.05, 0.05, 0.03, rust);
  return b.build({ pattern: true });
}

function textSprite(text: string, tone: Color): Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 128;
  const g = canvas.getContext('2d')!;
  g.fillStyle = 'rgba(12, 30, 36, 0.86)';
  g.fillRect(16, 24, 480, 80);
  g.strokeStyle = `#${tone.getHexString()}`;
  g.lineWidth = 6;
  g.strokeRect(16, 24, 480, 80);
  g.fillStyle = '#fff6e2';
  g.font = 'bold 52px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, 66);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const sprite = new Sprite(new SpriteMaterial({ map: texture, toneMapped: false }));
  sprite.scale.set(1.6, 0.4, 1);
  return sprite;
}
