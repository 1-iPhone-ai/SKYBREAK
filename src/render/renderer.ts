/**
 * The Three.js renderer: builds the static world from the map, mirrors the
 * simulation each frame and owns the camera, lights and atmosphere.
 */
import {
  DirectionalLight,
  Fog,
  Frustum,
  HemisphereLight,
  Matrix4,
  NeutralToneMapping,
  PCFShadowMap,
  Scene,
  Vector3,
  WebGLRenderer,
  type DataTexture,
} from 'three';
import type { Settings } from '../app/settings';
import type { MapData } from '../map/types';
import type { Vec3 } from '../shared/math';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import { AirshipView } from './airship';
import { CameraRig } from './camera';
import { CharacterView } from './characters/characters';
import { Effects, type EffectHooks } from './effects/effects';
import { LootView } from './loot';
import { OverlayView } from './overlays';
import { PALETTE } from './palette';
import { PieceView } from './pieces';
import { QUALITY, type QualityPreset } from './quality';
import { StormView } from './storm';
import type { GameRenderer, RenderStats, ViewState } from './types';
import { SUN_DIR, shared } from './uniforms';
import { SkyView } from './world/sky';
import { windFromMap, StaticWorld } from './world/statics';
import { StructureView } from './world/structures';
import { TerrainView } from './world/terrain';
import { TowerView } from './world/towers';
import { Vegetation } from './world/vegetation';
import { heightTexture, WaterView } from './world/water';

const SUN_INTENSITY = 2.3;
const SKY_INTENSITY = 1.45;

/** Everything built from one map at one quality level. */
interface World {
  map: MapData;
  terrain: TerrainView;
  heights: DataTexture;
  water: WaterView;
  sky: SkyView;
  statics: StaticWorld;
  vegetation: Vegetation;
  towers: TowerView;
  structures: StructureView;
  pieces: PieceView;
  characters: CharacterView;
  loot: LootView;
  storm: StormView;
  airship: AirshipView;
  effects: Effects;
  overlays: OverlayView;
}

export function createRenderer(canvas: HTMLCanvasElement, settings: Settings): GameRenderer {
  return new Renderer(canvas, settings);
}

class Renderer implements GameRenderer {
  private readonly gl: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly rig = new CameraRig();
  private readonly sun = new DirectionalLight(PALETTE.sun, SUN_INTENSITY);
  private readonly hemisphere = new HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, SKY_INTENSITY);
  private readonly fog = new Fog(PALETTE.haze.clone(), 200, 1000);
  private readonly frustum = new Frustum();
  private readonly viewProjection = new Matrix4();
  private preset: QualityPreset;
  private world: World | null = null;
  /** The map given to `setMap`, shown whenever no match is running. */
  private homeMap: MapData | null = null;
  private sim: Sim | null = null;
  private lost = false;
  private restored = false;
  private time = 0;
  private readonly hooks: EffectHooks;

  private readonly onLost = (e: Event): void => {
    e.preventDefault();
    this.lost = true;
    // Release now, while deletes are silently ignored; everything is rebuilt on restore.
    this.destroyWorld();
    this.dropShadowMap();
  };

  private readonly onRestored = (): void => {
    this.lost = false;
    this.restored = true;
  };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private settings: Settings,
  ) {
    this.preset = QUALITY[settings.quality];
    const context = canvas.getContext('webgl2', {
      alpha: false,
      antialias: this.preset.antialias,
      depth: true,
      stencil: false,
      powerPreference: 'high-performance',
    });
    if (!context) throw new Error('WebGL 2 is not available in this browser.');
    this.gl = new WebGLRenderer({ canvas, context, antialias: this.preset.antialias, powerPreference: 'high-performance' });
    this.gl.toneMapping = NeutralToneMapping;
    this.gl.setClearColor(PALETTE.haze);
    this.scene.fog = this.fog;
    this.scene.add(this.hemisphere, this.sun, this.sun.target);
    this.scene.matrixWorldAutoUpdate = true;
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
    this.applyShadowQuality();
    this.resize();
    this.hooks = {
      muzzle: (id) => this.world?.characters.muzzle(id) ?? null,
      shake: (amount, pos) => this.rig.addShake(amount, pos),
      pieceHit: (id) => this.world?.pieces.hit(id),
      structureHit: (id) => this.world?.structures.hit(id),
      braceHit: (tower, brace) => this.world?.towers.hit(tower, brace),
    };
  }

  // ---------------------------------------------------------------- world

  setMap(map: MapData): void {
    this.homeMap = map;
    this.show(map);
  }

  private show(map: MapData): void {
    if (this.world?.map === map) return;
    this.destroyWorld();
    this.world = this.build(map);
    this.attachSim();
  }

  private build(map: MapData): World {
    const preset = this.preset;
    // Wind direction drives cloth, grass, water and the storm; set it first.
    windFromMap(map);
    const terrain = new TerrainView(map.terrain, map.waterLevel);
    terrain.detail = preset.terrainDetail;
    const heights = heightTexture(map.terrain);
    const world: World = {
      map,
      terrain,
      heights,
      water: new WaterView(map.terrain, map.waterLevel, heights),
      sky: new SkyView(),
      statics: new StaticWorld(map),
      vegetation: new Vegetation(map, preset),
      towers: new TowerView(map),
      structures: new StructureView(map),
      pieces: new PieceView(),
      characters: new CharacterView(),
      loot: new LootView(),
      storm: new StormView(map.terrain, map.waterLevel, heights),
      airship: new AirshipView(),
      effects: new Effects(preset),
      overlays: new OverlayView(map),
    };
    world.effects.setMap(map);
    world.effects.setReducedMotion(this.settings.reducedMotion);
    this.scene.add(
      world.sky.mesh,
      world.terrain.group,
      world.water.mesh,
      world.statics.group,
      world.vegetation.group,
      world.towers.group,
      world.structures.group,
      world.pieces.group,
      world.characters.group,
      world.loot.group,
      world.storm.group,
      world.airship.group,
      world.effects.group,
      world.overlays.group,
    );
    return world;
  }

  private attachSim(): void {
    const w = this.world;
    if (!w) return;
    const sim = this.sim;
    w.towers.setSim(sim);
    w.structures.setSim(sim);
    w.pieces.setSim(sim);
    w.characters.setSim(sim);
    w.loot.setSim(sim);
    w.storm.setSim(sim);
    w.airship.setSim(sim);
    w.effects.setSim(sim);
    w.overlays.setSim(sim);
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.rig.reset();
    const map = sim?.map ?? this.homeMap;
    if (map && this.world?.map !== map) this.show(map);
    else this.attachSim();
    this.precompile();
  }

  /**
   * Compiles what a match can show now, behind the loading screen or a menu, rather
   * than at the first tracer or storm wall.
   */
  private precompile(): void {
    if (this.sim && !this.lost) this.gl.compile(this.scene, this.rig.camera);
  }

  private destroyWorld(): void {
    const w = this.world;
    if (!w) return;
    this.world = null;
    w.overlays.dispose();
    w.effects.dispose();
    w.airship.dispose();
    w.storm.dispose();
    w.loot.dispose();
    w.characters.dispose();
    w.pieces.dispose();
    w.structures.dispose();
    w.towers.dispose();
    w.vegetation.dispose();
    w.statics.dispose();
    w.sky.dispose();
    w.water.dispose();
    w.terrain.dispose();
    w.heights.dispose();
    for (const child of [...this.scene.children]) {
      if (child !== this.sun && child !== this.sun.target && child !== this.hemisphere) this.scene.remove(child);
    }
  }

  private rebuild(): void {
    const map = this.world?.map;
    if (!map) return;
    this.destroyWorld();
    this.world = this.build(map);
    this.attachSim();
    this.precompile();
  }

  // ---------------------------------------------------------------- frames

  handleEvents(events: GameEvent[]): void {
    if (this.lost) return;
    this.world?.effects.handle(events, this.hooks);
  }

  render(view: ViewState): void {
    if (this.lost) return;
    if (this.restored) {
      this.restored = false;
      const map = this.sim?.map ?? this.homeMap;
      if (map) this.show(map);
      this.precompile();
    }
    const w = this.world;
    if (!w) return;
    const dt = Math.min(0.1, Math.max(0, view.dt));
    this.time += dt;
    shared.uTime.value = this.time;

    this.rig.update(view, this.sim, w.map, this.settings);
    const camera = this.rig.camera;
    const eye = camera.position;

    w.storm.update();
    const outside = w.storm.outside(eye.x, eye.z);
    const stormDepth = Math.max(0, Math.min(1, outside / 14)) * Math.max(0, Math.min(1, (150 - eye.y) / 40));
    this.atmosphere(view.camera.mode, eye, w.map.waterLevel, stormDepth, w.sky);
    this.placeSun(view.camera.mode, eye);

    w.terrain.update(eye);
    w.water.update(eye);
    w.sky.update(eye);
    w.vegetation.setPieces(this.sim);
    w.vegetation.update(eye);
    w.statics.update(dt);
    w.towers.update(dt);
    w.structures.update(dt);
    w.pieces.update(dt);
    w.loot.update(dt);
    w.airship.update(dt, view.alpha);

    const follow = view.camera.mode === 'follow' ? view.camera : null;
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.viewProjection);
    // Zooming in makes distant things larger, so keep them detailed further out.
    const zoom = Math.max(1, 70 / camera.fov);
    w.characters.update({
      dt,
      time: this.time,
      alpha: view.alpha,
      camera: eye,
      frustum: this.frustum,
      viewedId: follow?.actorId ?? null,
      viewYaw: follow?.yaw ?? 0,
      viewPitch: follow?.pitch ?? 0,
      detail: this.preset.characterDetail * zoom,
      hideViewed: this.rig.scoped,
    });
    w.effects.update(dt, eye, zoom, stormDepth);
    w.overlays.update(dt, view, follow ? (this.sim?.actors[follow.actorId] ?? null) : null, eye);
    this.gl.render(this.scene, camera);
  }

  private atmosphere(mode: ViewState['camera']['mode'], eye: Vector3, waterLevel: number, storm: number, sky: SkyView): void {
    const fog = this.fog;
    let near = this.preset.fogNear;
    let far = this.preset.fogFar;
    if (mode === 'follow') {
      // Climbing opens the view so the whole island reads from the air.
      const high = Math.max(0, Math.min(1, (eye.y - 35) / 90));
      near *= 1 + high * 1.4;
      far *= 1 + high * 1.2;
    } else {
      near = 520;
      far = 2400;
    }
    fog.color.copy(PALETTE.haze);
    if (storm > 0) {
      fog.color.lerp(PALETTE.stormFog, storm);
      near += (4 - near) * storm;
      far += (150 - far) * storm;
    }
    if (eye.y < waterLevel) {
      fog.color.copy(PALETTE.waterDeep);
      near = 0;
      far = 30;
    }
    fog.near = near;
    fog.far = far;
    sky.storm = storm;
    this.sun.intensity = SUN_INTENSITY * (1 - 0.65 * storm);
    this.hemisphere.intensity = SKY_INTENSITY * (1 - 0.25 * storm);
  }

  /** Keeps the shadow box around the view, snapped to whole texels to stop shimmer. */
  private placeSun(mode: ViewState['camera']['mode'], eye: Vector3): void {
    const focus = this.rig.focus;
    const shadow = this.sun.shadow;
    let extent = this.preset.shadowExtent;
    if (mode === 'orbit') extent = 330;
    else {
      const high = Math.max(0, Math.min(1, (eye.y - focus.y - 8) / 60));
      extent += high * 90;
    }
    const cam = shadow.camera;
    if (cam.right !== extent) {
      cam.left = cam.bottom = -extent;
      cam.right = cam.top = extent;
      cam.near = 10;
      cam.far = 800;
      cam.updateProjectionMatrix();
    }
    right.crossVectors(SUN_DIR, UP).normalize();
    up.crossVectors(right, SUN_DIR).normalize();
    const texel = (extent * 2) / Math.max(1, shadow.mapSize.x);
    const a = Math.round(focus.dot(right) / texel) * texel;
    const b = Math.round(focus.dot(up) / texel) * texel;
    const c = focus.dot(SUN_DIR);
    this.sun.target.position.set(0, 0, 0).addScaledVector(right, a).addScaledVector(up, b).addScaledVector(SUN_DIR, c);
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN_DIR, 300);
  }

  // ---------------------------------------------------------------- settings

  private applyShadowQuality(): void {
    const size = this.preset.shadowSize;
    this.gl.shadowMap.enabled = size > 0;
    this.gl.shadowMap.type = PCFShadowMap;
    this.sun.castShadow = size > 0;
    const shadow = this.sun.shadow;
    shadow.mapSize.set(Math.max(1, size), Math.max(1, size));
    shadow.bias = -0.0004;
    shadow.normalBias = 0.06;
    this.dropShadowMap();
  }

  /** The shadow target is recreated at the current size on the next frame. */
  private dropShadowMap(): void {
    this.sun.shadow.map?.dispose();
    this.sun.shadow.map = null;
  }

  applySettings(s: Settings): void {
    this.settings = s;
    const preset = QUALITY[s.quality];
    if (preset !== this.preset) {
      this.preset = preset;
      this.applyShadowQuality();
      this.resize();
      this.rebuild();
    }
    this.world?.effects.setReducedMotion(s.reducedMotion);
  }

  resize(): void {
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.gl.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.preset.pixelRatioCap));
    this.gl.setSize(width, height, false);
    this.rig.camera.aspect = width / Math.max(1, height);
    this.rig.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- queries

  stats(): RenderStats {
    const info = this.gl.info;
    return { drawCalls: info.render.calls, triangles: info.render.triangles, geometries: info.memory.geometries };
  }

  project(p: Vec3): { x: number; y: number } | null {
    const camera = this.rig.camera;
    projected.set(p.x, p.y, p.z).applyMatrix4(camera.matrixWorldInverse);
    if (projected.z > -camera.near) return null;
    projected.applyMatrix4(camera.projectionMatrix);
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    return { x: ((projected.x + 1) / 2) * width, y: ((1 - projected.y) / 2) * height };
  }

  contextLost(): boolean {
    return this.lost;
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.destroyWorld();
    this.sun.shadow.map?.dispose();
    this.gl.dispose();
  }
}

const UP = new Vector3(0, 1, 0);
const right = new Vector3();
const up = new Vector3();
const projected = new Vector3();
