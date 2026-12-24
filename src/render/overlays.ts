/**
 * Player-facing guides: build placement ghost, edit tiles, targeted piece
 * outline, collapse direction and landing footprint, waypoint beam and the
 * developer path lines.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  EdgesGeometry,
  Group,
  Line,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  MeshBasicMaterial,
  OctahedronGeometry,
  Points,
  PointsMaterial,
  ShapeUtils,
  Sprite,
  SpriteMaterial,
  SRGBColorSpace,
  Vector2,
  Vector3,
} from 'three';
import type { MapData } from '../map/types';
import type { Vec3 } from '../shared/math';
import { tileQuad, tilesFor, type Placement } from '../sim/build/build';
import type { Sim } from '../sim/sim';
import { BUILD } from '../sim/tuning';
import type { Actor, Piece } from '../sim/types';
import type { ColliderDef } from '../sim/world/collider';
import { col } from './palette';
import { shapeGeometry } from './shapes';
import { crossTexture, drawSymbol, type BraceSymbol } from './textures';
import type { ViewState } from './types';

type P3 = readonly [number, number, number];

const BLUE = col('#43b4ff');
const RED = col('#ff4b40');
const SELECT = col('#ffb347');
const PANEL = col('#7fd6ff');
const HOVER = col('#ffffff');
const TARGET = col('#d6f6ff');
const BRACE = col('#ffb42e');
const WARNING = col('#ff3b2f');

/** A preallocated, rebuilt-every-frame triangle soup with RGBA vertex colours. */
class DynamicMesh {
  readonly mesh: Mesh;
  private readonly geometry = new BufferGeometry();
  private readonly position: BufferAttribute;
  private readonly color: BufferAttribute;
  private readonly material: MeshBasicMaterial;
  private count = 0;

  constructor(
    private readonly capacity: number,
    depthTest: boolean,
    order: number,
  ) {
    this.position = new BufferAttribute(new Float32Array(capacity * 3), 3);
    this.color = new BufferAttribute(new Float32Array(capacity * 4), 4);
    this.position.setUsage(DynamicDrawUsage);
    this.color.setUsage(DynamicDrawUsage);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('color', this.color);
    this.material = new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, depthTest, side: DoubleSide, fog: false, toneMapped: false });
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.visible = false;
  }

  begin(): void {
    this.count = 0;
  }

  vertex(p: P3, c: Color, a: number): void {
    if (this.count >= this.capacity) return;
    this.position.setXYZ(this.count, p[0], p[1], p[2]);
    this.color.setXYZW(this.count, c.r, c.g, c.b, a);
    this.count++;
  }

  tri(a: P3, b: P3, c: P3, color: Color, alpha: number): void {
    this.vertex(a, color, alpha);
    this.vertex(b, color, alpha);
    this.vertex(c, color, alpha);
  }

  quad(a: P3, b: P3, c: P3, d: P3, color: Color, alpha: number): void {
    this.tri(a, b, c, color, alpha);
    this.tri(a, c, d, color, alpha);
  }

  /** A band of width `w` along edge p0-p1, growing toward `inward`. */
  band(p0: P3, p1: P3, inward: P3, w: number, color: Color, alpha: number): void {
    const toward = (p: P3): P3 => {
      const dx = inward[0] - p[0];
      const dy = inward[1] - p[1];
      const dz = inward[2] - p[2];
      const k = Math.min(0.5, (w * 1.4) / Math.max(1e-4, Math.hypot(dx, dy, dz)));
      return [p[0] + dx * k, p[1] + dy * k, p[2] + dz * k];
    };
    this.quad(p0, p1, toward(p1), toward(p0), color, alpha);
  }

  end(): void {
    this.mesh.visible = this.count > 0;
    this.geometry.setDrawRange(0, this.count);
    this.position.needsUpdate = true;
    this.color.needsUpdate = true;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

export class OverlayView {
  readonly group = new Group();
  private sim: Sim | null = null;

  private readonly ghost = new Group();
  private readonly ghostFill = new MeshBasicMaterial({ transparent: true, opacity: 0.32, depthWrite: false, side: DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false });
  private readonly ghostLine = new LineBasicMaterial({ transparent: true, opacity: 0.95, toneMapped: false });
  private readonly cross: Sprite;
  private ghostKey = '';

  private readonly tiles = new DynamicMesh(9 * 14 * 6, true, 20);
  private readonly target = new DynamicMesh(9 * 4 * 6, true, 18);
  private readonly ground = new DynamicMesh(9000, true, 12);
  private readonly guide = new DynamicMesh(1200, false, 13);

  private readonly waypoint = new Group();
  private readonly beamGeometry = beamGeometry();
  private readonly beamMaterial = new MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, side: DoubleSide, fog: false, toneMapped: false });
  private readonly diamond: Mesh;

  private readonly pathGeometry = new BufferGeometry();
  private readonly pathLine: Line;
  private readonly pathPoints: Points;
  private pathRef: Vec3[] | null = null;
  private pathLength = 0;

  private readonly symbols = new Map<BraceSymbol, Sprite>();
  private readonly footprints = new Map<string, P3[]>();
  private editKey = '';
  private editBlocked = false;
  /** Stand-ins for the ghost and its outline: programs depend on a geometry's attributes, so these are built the same way. */
  private readonly standIn = shapeGeometry({ shape: 'box', x: 0, z: 0, y0: 0, y1: 1, hx: 0.5, hz: 0.5, surface: 'wood', visual: 'piece' });
  private readonly standInEdges = new EdgesGeometry(this.standIn, 30);
  /** Outline of the shape the edit would leave behind. */
  private readonly result = new Group();
  private readonly resultLine = new LineBasicMaterial({ color: HOVER, transparent: true, opacity: 0.95, toneMapped: false, depthTest: false });
  private time = 0;

  constructor(private readonly map: MapData) {
    this.cross = new Sprite(new SpriteMaterial({ map: crossTexture(), depthTest: false, transparent: true, toneMapped: false }));
    this.cross.scale.set(1.1, 1.1, 1);
    this.cross.renderOrder = 22;
    this.cross.visible = false;

    const beam = new Mesh(this.beamGeometry, this.beamMaterial);
    beam.frustumCulled = false;
    this.diamond = new Mesh(new OctahedronGeometry(0.5, 0), new MeshBasicMaterial({ color: '#ffc24a', fog: false, toneMapped: false, depthTest: false, transparent: true }));
    this.diamond.renderOrder = 21;
    this.waypoint.add(beam, this.diamond);
    this.waypoint.visible = false;

    this.pathLine = new Line(this.pathGeometry, new LineBasicMaterial({ color: '#ffe14a', depthTest: false, toneMapped: false }));
    this.pathPoints = new Points(this.pathGeometry, new PointsMaterial({ color: '#ff5df0', size: 6, sizeAttenuation: false, depthTest: false, toneMapped: false }));
    for (const o of [this.pathLine, this.pathPoints]) {
      o.frustumCulled = false;
      o.renderOrder = 23;
      o.visible = false;
    }
    // The build preview, edit outline and brace symbols only appear on demand. The symbols
    // are made now, and hidden stand-ins carry the other materials, so that all are compiled
    // with the rest of the match.
    const standIns = new Group();
    standIns.visible = false;
    standIns.add(new Mesh(this.standIn, this.ghostFill), new LineSegments(this.standInEdges, this.ghostLine), new LineSegments(this.standInEdges, this.resultLine));
    this.group.add(this.result, this.ghost, this.cross, this.tiles.mesh, this.target.mesh, this.ground.mesh, this.guide.mesh, this.waypoint, this.pathLine, this.pathPoints, standIns);
    for (const tower of map.towers) for (const brace of tower.braces) this.symbolSprite(brace.symbol);
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.clearGhost();
    this.editKey = '';
    this.clearResult();
    for (const m of [this.tiles, this.target, this.ground, this.guide]) {
      m.begin();
      m.end();
    }
    this.cross.visible = false;
    this.waypoint.visible = false;
    for (const s of this.symbols.values()) s.visible = false;
  }

  update(dt: number, view: ViewState, actor: Actor | null, camera: Vector3): void {
    this.time += dt;
    this.updateGhost(view.buildPreview);
    this.updateEdit(view.editOverlay, actor, camera);
    this.updateTarget(view.targetedPiece, view.editOverlay !== null, camera);
    this.updateCollapse(view.bracePreview);
    this.updateWaypoint(view.waypoint, camera);
    this.updatePath(view.debugPath);
  }

  // ------------------------------------------------------------- build ghost

  private clearGhost(): void {
    for (const child of this.ghost.children) (child as Mesh).geometry.dispose();
    this.ghost.clear();
    this.ghostKey = '';
    this.cross.visible = false;
  }

  private updateGhost(p: Placement | null): void {
    const sim = this.sim;
    if (!p || !sim) {
      if (this.ghostKey) this.clearGhost();
      return;
    }
    const key = `${p.type}|${p.gx}|${p.gz}|${p.axis}|${p.y}|${p.rot}`;
    if (key !== this.ghostKey) {
      this.clearGhost();
      this.ghostKey = key;
      const centre = new Vector3();
      const defs: ColliderDef[] = sim.build.shapes(p, 0, false);
      for (const def of defs) {
        const geometry = shapeGeometry(def);
        const mesh = new Mesh(geometry, this.ghostFill);
        const lines = new LineSegments(new EdgesGeometry(geometry, 30), this.ghostLine);
        for (const o of [mesh, lines]) {
          o.position.set(def.x, def.y0, def.z);
          o.rotation.y = def.yaw ?? 0;
          o.renderOrder = 10;
          this.ghost.add(o);
        }
        centre.add(tmp.set(def.x, (def.y0 + def.y1) / 2, def.z));
      }
      if (defs.length) this.cross.position.copy(centre.divideScalar(defs.length));
    }
    const color = p.valid ? BLUE : RED;
    this.ghostFill.color.copy(color);
    this.ghostLine.color.copy(color).lerp(HOVER, p.valid ? 0.35 : 0.15);
    this.ghostFill.opacity = 0.26 + Math.sin(this.time * 6) * 0.05;
    this.cross.visible = !p.valid;
  }

  // ------------------------------------------------------------- editing

  /** A tile's corners, lifted off the piece's surface toward the camera so it is not buried inside it. */
  private quadOf(piece: Piece, tile: number, removed: number, camera: Vector3): P3[] {
    const q = tileQuad(piece, tile, removed);
    const [a, b, , d] = q as [Vec3, Vec3, Vec3, Vec3];
    normal.set(b.x - a.x, b.y - a.y, b.z - a.z).cross(tmp.set(d.x - a.x, d.y - a.y, d.z - a.z));
    if (normal.lengthSq() < 1e-8) normal.set(0, 1, 0);
    normal.normalize();
    if (normal.dot(tmp.set(camera.x - a.x, camera.y - a.y, camera.z - a.z)) < 0) normal.negate();
    const lift = piece.type === 'wall' ? BUILD.wallThickness / 2 + 0.025 : 0.05;
    return q.map((v) => [v.x + normal.x * lift, v.y + normal.y * lift, v.z + normal.z * lift] as const);
  }

  private updateEdit(edit: ViewState['editOverlay'], actor: Actor | null, camera: Vector3): void {
    const tiles = this.tiles;
    tiles.begin();
    const piece = edit && this.sim ? this.sim.build.pieces.get(edit.pieceId) : undefined;
    if (edit && piece) {
      const key = `${edit.pieceId}|${edit.selection}|${this.sim!.build.version}`;
      if (key !== this.editKey) {
        this.editKey = key;
        this.editBlocked = !!actor && this.sim!.build.checkEdit(actor, piece, edit.selection) !== null;
        this.clearResult();
        if (edit.selection !== piece.removed) this.showResult(piece, edit.selection);
      }
      const invalid = !edit.valid || this.editBlocked;
      this.resultLine.color.copy(invalid ? RED : HOVER);
      for (let tile = 0; tile < tilesFor(piece.type); tile++) {
        const q = this.quadOf(piece, tile, piece.removed, camera);
        const c = centreOf(q);
        const inner = q.map((v) => mixPoint(v, c, 0.035)) as [P3, P3, P3, P3];
        const selected = (edit.selection & (1 << tile)) !== 0;
        const color = selected ? (invalid ? RED : SELECT) : PANEL;
        tiles.quad(inner[0], inner[1], inner[2], inner[3], color, selected ? 0.55 : 0.14);
        const width = selected ? 0.06 : 0.03;
        for (let i = 0; i < 4; i++) tiles.band(inner[i]!, inner[(i + 1) % 4]!, c, width, color, selected ? 1 : 0.75);
        // Selected tiles carry a diagonal slash so selection reads without colour.
        if (selected) {
          tiles.band(inner[0], inner[2], inner[1], 0.07, HOVER, 0.8);
          if (invalid) tiles.band(inner[1], inner[3], inner[2], 0.07, HOVER, 0.8);
        }
        if (edit.hover === tile) {
          for (let i = 0; i < 4; i++) tiles.band(inner[i]!, inner[(i + 1) % 4]!, c, 0.13, HOVER, 1);
        }
      }
    } else {
      this.editKey = '';
      this.clearResult();
    }
    tiles.end();
  }

  private showResult(piece: Piece, removed: number): void {
    for (const def of this.sim!.build.shapes(piece, removed, false)) {
      const geometry = shapeGeometry(def);
      const lines = new LineSegments(new EdgesGeometry(geometry, 30), this.resultLine);
      geometry.dispose();
      lines.position.set(def.x, def.y0, def.z);
      lines.rotation.y = def.yaw ?? 0;
      lines.renderOrder = 21;
      this.result.add(lines);
    }
  }

  private clearResult(): void {
    for (const child of this.result.children) (child as LineSegments).geometry.dispose();
    this.result.clear();
  }

  private updateTarget(id: number | null, editing: boolean, camera: Vector3): void {
    const out = this.target;
    out.begin();
    const piece = id !== null && !editing ? this.sim?.build.pieces.get(id) : undefined;
    if (piece) {
      // Outline the edges that belong to only one tile: the piece's silhouette.
      const edges = new Map<string, { a: P3; b: P3; c: P3; n: number }>();
      const name = (v: P3) => `${v[0].toFixed(2)},${v[1].toFixed(2)},${v[2].toFixed(2)}`;
      for (let tile = 0; tile < tilesFor(piece.type); tile++) {
        const q = this.quadOf(piece, tile, piece.removed, camera);
        const c = centreOf(q);
        for (let i = 0; i < 4; i++) {
          const a = q[i]!;
          const b = q[(i + 1) % 4]!;
          const ka = name(a);
          const kb = name(b);
          if (ka === kb) continue;
          const key = ka < kb ? `${ka}/${kb}` : `${kb}/${ka}`;
          const e = edges.get(key);
          if (e) e.n++;
          else edges.set(key, { a, b, c, n: 1 });
        }
      }
      for (const e of edges.values()) if (e.n === 1) out.band(e.a, e.b, e.c, 0.045, TARGET, 0.6);
    }
    out.end();
  }

  // ------------------------------------------------------------- towers

  private floor(x: number, z: number): number {
    return Math.max(this.map.terrain.heightAt(x, z), this.map.waterLevel);
  }

  /** Height of a guide on a landing footprint: the ground, or the landed mast where it bridges a drop. */
  private landing(x: number, z: number, path: readonly Vec3[]): number {
    let best = Infinity;
    let y = -Infinity;
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / Math.max(1e-6, dx * dx + dz * dz)));
      const d = Math.hypot(x - a.x - dx * t, z - a.z - dz * t);
      if (d < best) {
        best = d;
        y = a.y + (b.y - a.y) * t;
      }
    }
    return Math.max(this.floor(x, z), y - 0.4);
  }

  /** The footprint polygon tessellated and draped over the ground (cached). */
  private drape(key: string, polygon: readonly { x: number; z: number }[], path: readonly Vec3[]): P3[] {
    let out = this.footprints.get(key);
    if (out) return out;
    out = [];
    const contour = polygon.map((p) => new Vector2(p.x, p.z));
    const split = (a: Vector2, b: Vector2, c: Vector2, depth: number) => {
      const ab = a.distanceTo(b);
      const bc = b.distanceTo(c);
      const ca = c.distanceTo(a);
      const longest = Math.max(ab, bc, ca);
      if (longest <= 3 || depth > 7) {
        for (const v of [a, b, c]) out!.push([v.x, this.landing(v.x, v.y, path) + 0.22, v.y]);
        return;
      }
      const [p, q, r] = longest === ab ? [a, b, c] : longest === bc ? [b, c, a] : [c, a, b];
      const m = p.clone().add(q).multiplyScalar(0.5);
      split(p, m, r, depth + 1);
      split(m, q, r, depth + 1);
    };
    for (const [i, j, k] of ShapeUtils.triangulateShape(contour, [])) split(contour[i!]!, contour[j!]!, contour[k!]!, 0);
    this.footprints.set(key, out);
    return out;
  }

  private footprint(key: string, polygon: readonly { x: number; z: number }[], path: readonly Vec3[], color: Color, fill: number, edge: number): void {
    const soup = this.drape(key, polygon, path);
    for (let i = 0; i < soup.length; i += 3) {
      const a = soup[i]!;
      // Diagonal hazard stripes read without relying on colour.
      const stripe = Math.floor((a[0] + a[2] - this.time * 3) / 3) % 2 === 0;
      this.ground.tri(a, soup[i + 1]!, soup[i + 2]!, color, stripe ? fill : fill * 0.45);
    }
    let cx = 0;
    let cz = 0;
    for (const p of polygon) {
      cx += p.x / polygon.length;
      cz += p.z / polygon.length;
    }
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i]!;
      const b = polygon[(i + 1) % polygon.length]!;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 2.5));
      for (let s = 0; s < steps; s++) {
        const at = (t: number): P3 => {
          const x = a.x + (b.x - a.x) * t;
          const z = a.z + (b.z - a.z) * t;
          return [x, this.landing(x, z, path) + 0.34, z];
        };
        const p0 = at(s / steps);
        const p1 = at((s + 1) / steps);
        const inward: P3 = [cx, (p0[1] + p1[1]) / 2, cz];
        this.guide.band(p0, p1, inward, 0.32, color, edge);
      }
    }
  }

  private updateCollapse(preview: ViewState['bracePreview']): void {
    this.ground.begin();
    this.guide.begin();
    for (const s of this.symbols.values()) s.visible = false;
    const sim = this.sim;
    if (sim) {
      for (const tower of sim.env.towers) {
        if (tower.phase !== 'falling' || tower.direction === null) continue;
        const fall = this.map.towers.find((t) => t.id === tower.id)?.falls[tower.direction];
        if (!fall) continue;
        const pulse = 0.5 + 0.5 * Math.sin(this.time * 11);
        this.footprint(`${tower.id}:${tower.direction}`, fall.footprint, fall.path, WARNING, 0.2 + pulse * 0.28, 0.6 + pulse * 0.4);
      }
      if (preview) {
        const info = sim.env.braceInfo(preview.tower, preview.brace);
        if (info) {
          this.footprint(`${preview.tower}:${preview.brace}`, info.footprint, info.path, BRACE, 0.26, 0.95);
          this.chevrons(info.path);
          const end = info.path[info.path.length - 1];
          if (end) this.symbol(info.symbol, end, this.landing(end.x, end.z, info.path));
        }
      }
    }
    this.ground.end();
    this.guide.end();
  }

  /** Marching arrows from the hinge toward where the mast will land. */
  private chevrons(path: readonly Vec3[]): void {
    let total = 0;
    for (let i = 1; i < path.length; i++) total += Math.hypot(path[i]!.x - path[i - 1]!.x, path[i]!.z - path[i - 1]!.z);
    if (total < 1) return;
    const gap = 4.2;
    for (let d = 2 + ((this.time * 5) % gap); d < total; d += gap) {
      let walked = 0;
      for (let i = 1; i < path.length; i++) {
        const a = path[i - 1]!;
        const b = path[i]!;
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        if (walked + len < d || len < 1e-3) {
          walked += len;
          continue;
        }
        const t = (d - walked) / len;
        const fx = (b.x - a.x) / len;
        const fz = (b.z - a.z) / len;
        const x = a.x + (b.x - a.x) * t;
        const z = a.z + (b.z - a.z) * t;
        const at = (forward: number, side: number): P3 => {
          const px = x + fx * forward - fz * side;
          const pz = z + fz * forward + fx * side;
          return [px, this.landing(px, pz, path) + 0.55, pz];
        };
        this.guide.quad(at(1.3, 0), at(-0.2, 1.7), at(-1.1, 1.7), at(0.4, 0), HOVER, 0.9);
        this.guide.quad(at(0.4, 0), at(-1.1, -1.7), at(-0.2, -1.7), at(1.3, 0), HOVER, 0.9);
        break;
      }
    }
  }

  private symbol(symbol: BraceSymbol, at: Vec3, base: number): void {
    const sprite = this.symbolSprite(symbol);
    sprite.visible = true;
    sprite.position.set(at.x, base + 4, at.z);
  }

  private symbolSprite(symbol: BraceSymbol): Sprite {
    let sprite = this.symbols.get(symbol);
    if (!sprite) {
      const c = document.createElement('canvas');
      c.width = c.height = 128;
      const g = c.getContext('2d')!;
      g.fillStyle = 'rgba(16, 30, 38, 0.82)';
      g.beginPath();
      g.arc(64, 64, 60, 0, Math.PI * 2);
      g.fill();
      drawSymbol(g, symbol, 64, 66, 38);
      g.fillStyle = '#ffc24a';
      g.fill();
      g.lineWidth = 6;
      g.strokeStyle = '#fff6e0';
      g.stroke();
      const texture = new CanvasTexture(c);
      texture.colorSpace = SRGBColorSpace;
      sprite = new Sprite(new SpriteMaterial({ map: texture, depthTest: false, transparent: true, fog: false, toneMapped: false }));
      sprite.scale.set(3, 3, 1);
      sprite.renderOrder = 21;
      sprite.visible = false;
      this.symbols.set(symbol, sprite);
      this.group.add(sprite);
    }
    return sprite;
  }

  // ------------------------------------------------------------- waypoint, path

  private updateWaypoint(w: Vec3 | null, camera: Vector3): void {
    this.waypoint.visible = !!w;
    if (!w) return;
    const y = this.floor(w.x, w.z);
    this.waypoint.position.set(w.x, y, w.z);
    const d = Math.hypot(camera.x - w.x, camera.z - w.z);
    const width = Math.max(0.3, d * 0.006);
    const beam = this.waypoint.children[0] as Mesh;
    beam.scale.set(width, 160, width);
    this.beamMaterial.opacity = Math.min(1, 0.25 + d / 80);
    const size = Math.max(0.4, d * 0.026);
    this.diamond.scale.set(size, size * 1.5, size);
    this.diamond.position.y = Math.min(28, 3 + d * 0.09) + Math.sin(this.time * 2.4) * 0.3;
    this.diamond.rotation.y = this.time * 1.6;
  }

  private updatePath(path: Vec3[] | null): void {
    const visible = !!path && path.length > 0;
    this.pathLine.visible = this.pathPoints.visible = visible;
    if (!visible) {
      this.pathRef = null;
      return;
    }
    if (path === this.pathRef && path.length === this.pathLength) return;
    this.pathRef = path;
    this.pathLength = path.length;
    const data = new Float32Array(path.length * 3);
    path.forEach((p, i) => data.set([p.x, p.y + 0.3, p.z], i * 3));
    this.pathGeometry.dispose();
    this.pathGeometry.setAttribute('position', new BufferAttribute(data, 3));
  }

  dispose(): void {
    this.clearGhost();
    this.clearResult();
    this.ghostFill.dispose();
    this.ghostLine.dispose();
    (this.cross.material as SpriteMaterial).map?.dispose();
    this.cross.material.dispose();
    for (const m of [this.tiles, this.target, this.ground, this.guide]) m.dispose();
    this.beamGeometry.dispose();
    this.beamMaterial.dispose();
    this.diamond.geometry.dispose();
    (this.diamond.material as MeshBasicMaterial).dispose();
    this.standIn.dispose();
    this.standInEdges.dispose();
    this.resultLine.dispose();
    this.pathGeometry.dispose();
    (this.pathLine.material as LineBasicMaterial).dispose();
    (this.pathPoints.material as PointsMaterial).dispose();
    for (const s of this.symbols.values()) {
      s.material.map?.dispose();
      s.material.dispose();
    }
    this.group.removeFromParent();
    this.group.clear();
  }
}

const tmp = new Vector3();
const normal = new Vector3();

function centreOf(q: P3[]): P3 {
  return [(q[0]![0] + q[2]![0]) / 2, (q[0]![1] + q[2]![1]) / 2, (q[0]![2] + q[2]![2]) / 2];
}

function mixPoint(a: P3, b: P3, k: number): P3 {
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}

/** Unit-height crossed planes, opaque at the base and fading upward. */
function beamGeometry(): BufferGeometry {
  const pos: number[] = [];
  const color: number[] = [];
  const amber = col('#ffb01f');
  const push = (x: number, y: number, z: number, a: number) => {
    pos.push(x, y, z);
    color.push(amber.r, amber.g, amber.b, a);
  };
  for (const [ax, az] of [
    [0.5, 0],
    [0, 0.5],
  ] as const) {
    push(-ax, 0, -az, 0.9);
    push(ax, 0, az, 0.9);
    push(ax, 1, az, 0);
    push(-ax, 0, -az, 0.9);
    push(ax, 1, az, 0);
    push(-ax, 1, -az, 0);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(color), 4));
  return g;
}
