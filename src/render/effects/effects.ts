/**
 * Turns simulation events into pooled visual effects, and adds the continuous
 * ones (slide dust, wingsuit trails, wind motes, storm grit).
 */
import { Color, Group, Vector3 } from 'three';
import type { MapData } from '../../map/types';
import { dist, lerp3, type Vec3 } from '../../shared/math';
import type { GameEvent } from '../../sim/events';
import type { Sim } from '../../sim/sim';
import type { Surface } from '../../sim/types';
import { FABRIC, LOCAL_ACCENT, col } from '../palette';
import type { QualityPreset } from '../quality';
import { WIND } from '../uniforms';
import { Debris } from './debris';
import { ParticlePool, SHAPE } from './particles';
import { TracerPool } from './tracers';

export interface EffectHooks {
  muzzle(actorId: number): Vector3 | null;
  /** Adds camera trauma; `pos` (if given) attenuates it by distance. */
  shake(amount: number, pos?: Vec3): void;
  pieceHit(id: number): void;
  structureHit(id: number): void;
  braceHit(tower: number, brace: 0 | 1): void;
}

const C = {
  white: col('#ffffff'),
  dust: col('#d8ceb6'),
  stone: col('#cfc5ae'),
  sand: col('#e9d39c'),
  grass: col('#8da352'),
  dirt: col('#8f6c48'),
  wood: col('#c69058'),
  metal: col('#ffd8a0'),
  water: col('#e6fbff'),
  foam: col('#bfeff2'),
  flash: col('#ffdc8a'),
  tracer: col('#ffd27a'),
  tracerScatter: col('#ffb35c'),
  tracerLong: col('#bff6ff'),
  overshield: col('#48e6ff'),
  armor: col('#8fb2ff'),
  health: col('#ff9446'),
  head: col('#ffd93a'),
  blocked: col('#ff4a3d'),
  heal: col('#35e06c'),
  cell: col('#6fe6ff'),
  gold: col('#ffc95a'),
  composite: col('#b9cdc9'),
  copper: col('#c8763e'),
  limestone: col('#ddd2b6'),
  terracotta: col('#b85c43'),
  teal: col('#7fa9a7'),
  steel: col('#8d9a9e'),
  storm: col('#7b6aa8'),
  elim: col('#fff0c8'),
};

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** Surface hits are drawn this far out at normal zoom; aimed, that covers each gun's full range. */
const IMPACT_RANGE = 160;

/** Where the segment from `from` to `to` dives under water standing at `level`, if it does. */
function waterEntry(from: Vec3, to: Vec3, level: number): Vec3 | null {
  if (from.y < level || to.y >= level) return null;
  return lerp3(from, to, (from.y - level) / (from.y - to.y));
}

export class Effects {
  readonly group = new Group();
  private readonly glow: ParticlePool;
  private readonly solid: ParticlePool;
  private readonly tracers: TracerPool;
  private readonly debris: Debris;
  private map: MapData | null = null;
  private sim: Sim | null = null;
  private readonly camera = new Vector3();
  private clock = 0;
  private windClock = 0;
  private trailClock = 0;
  private stormClock = 0;
  private reducedMotion = false;
  /** How much the camera magnifies; distant hits are drawn that much further out. */
  private zoom = 1;

  constructor(preset: QualityPreset) {
    this.glow = new ParticlePool(preset.particles, true);
    this.solid = new ParticlePool(preset.particles, false);
    this.tracers = new TracerPool(preset.tracers);
    this.debris = new Debris(preset.debris);
    this.group.add(this.solid.mesh, this.glow.mesh, this.tracers.mesh, this.debris.mesh);
  }

  setMap(map: MapData): void {
    this.map = map;
    this.debris.setTerrain(map.terrain);
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.glow.clear();
    this.solid.clear();
    this.tracers.clear();
    this.debris.clear();
  }

  setReducedMotion(on: boolean): void {
    this.reducedMotion = on;
  }

  // ------------------------------------------------------------ primitives

  private puff(p: Vec3, color: Color, count: number, speed: number, size: number, life = 0.7, alpha = 0.7, gravity = 0): void {
    for (let i = 0; i < count; i++) {
      this.solid.spawn({
        x: p.x + rand(-0.1, 0.1),
        y: p.y + rand(0, 0.12),
        z: p.z + rand(-0.1, 0.1),
        vx: rand(-speed, speed),
        vy: rand(0.1, speed),
        vz: rand(-speed, speed),
        life: life * rand(0.7, 1.3),
        size: size * 0.5,
        end: size * rand(1.2, 1.9),
        color,
        alpha,
        shape: SHAPE.puff,
        gravity,
        drag: 3,
      });
    }
  }

  private chips(p: Vec3, color: Color, count: number, speed: number, size: number, n: Vec3 = { x: 0, y: 1, z: 0 }): void {
    for (let i = 0; i < count; i++) {
      this.solid.spawn({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: n.x * speed * rand(0.4, 1) + rand(-speed, speed) * 0.6,
        vy: n.y * speed * rand(0.4, 1) + rand(-0.2, speed) * 0.6,
        vz: n.z * speed * rand(0.4, 1) + rand(-speed, speed) * 0.6,
        life: rand(0.3, 0.6),
        size: size * rand(0.6, 1.3),
        color,
        shape: Math.random() < 0.5 ? SHAPE.chip : SHAPE.shard,
        gravity: 12,
        drag: 0.6,
      });
    }
  }

  private sparks(p: Vec3, color: Color, count: number, speed: number, n: Vec3 = { x: 0, y: 1, z: 0 }, size = 0.07): void {
    for (let i = 0; i < count; i++) {
      this.glow.spawn({
        x: p.x,
        y: p.y,
        z: p.z,
        vx: n.x * speed * rand(0.3, 1) + rand(-speed, speed) * 0.7,
        vy: n.y * speed * rand(0.3, 1) + rand(-speed, speed) * 0.7,
        vz: n.z * speed * rand(0.3, 1) + rand(-speed, speed) * 0.7,
        life: rand(0.12, 0.35),
        size,
        color,
        shape: SHAPE.streak,
        gravity: 9,
        drag: 2,
      });
    }
  }

  private flash(p: Vec3, color: Color, size: number, shape: number = SHAPE.soft, life = 0.09, alpha = 1): void {
    this.glow.spawn({ x: p.x, y: p.y, z: p.z, life, size, end: size * 1.25, color, shape, alpha });
  }

  /** A crisp symbol drawn opaque, so its colour survives against bright sky and sand. */
  private mark(p: Vec3, color: Color, size: number, shape: number, life: number, end = size * 1.25): void {
    this.solid.spawn({ x: p.x, y: p.y, z: p.z, life, size, end, color, shape });
  }

  private ring(p: Vec3, color: Color, from: number, to: number, life: number, flat = true, alpha = 0.9): void {
    this.solid.spawn({ x: p.x, y: p.y, z: p.z, life, size: from, end: to, color, shape: flat ? SHAPE.groundRing : SHAPE.ring, alpha });
  }

  private splash(p: Vec3, scale: number): void {
    const surface = { x: p.x, y: this.map ? this.map.waterLevel + 0.05 : p.y, z: p.z };
    for (let i = 0; i < 16 * scale; i++) {
      const a = rand(0, Math.PI * 2);
      const v = rand(0.5, 2.6) * scale;
      this.solid.spawn({ x: surface.x, y: surface.y, z: surface.z, vx: Math.cos(a) * v, vy: rand(1.5, 4.5) * scale, vz: Math.sin(a) * v, life: rand(0.4, 0.8), size: rand(0.04, 0.1), color: C.water, shape: SHAPE.soft, gravity: 12 });
    }
    this.ring(surface, C.foam, 0.3, 1.8 * scale, 0.9, true, 0.8);
  }

  private surfaceHit(p: Vec3, n: Vec3, surface: Surface): void {
    switch (surface) {
      case 'metal':
        this.sparks(p, C.metal, 8, 6, n);
        this.flash(p, C.metal, 0.22);
        break;
      case 'wood':
        this.chips(p, C.wood, 6, 3.5, 0.06, n);
        this.puff(p, C.dirt, 2, 0.7, 0.22, 0.45, 0.5);
        break;
      case 'water':
        this.splash(p, 0.45);
        break;
      case 'sand':
        this.puff(p, C.sand, 4, 1.3, 0.34, 0.7, 0.8, 2);
        this.chips(p, C.sand, 4, 3, 0.035, n);
        break;
      case 'grass':
        this.chips(p, C.grass, 5, 3, 0.055, n);
        this.puff(p, C.dirt, 2, 0.8, 0.24, 0.5, 0.6);
        break;
      default:
        this.puff(p, C.stone, 3, 1.1, 0.3, 0.6, 0.75);
        this.chips(p, C.stone, 4, 3.2, 0.045, n);
        this.sparks(p, C.flash, 2, 4, n, 0.05);
    }
  }

  private burst(p: Vec3, color: Color, accent: Color, count: number, spread: number, size: number): void {
    const floor = this.floorAt(p.x, p.z, p.y);
    for (let i = 0; i < count; i++) {
      const c = i % 3 === 0 ? accent : color;
      this.debris.spawn(
        p.x + rand(-spread, spread),
        p.y + rand(-spread * 0.5, spread * 0.6),
        p.z + rand(-spread, spread),
        rand(-3, 3),
        rand(1, 5),
        rand(-3, 3),
        size * rand(0.6, 1.6),
        size * rand(0.15, 0.6),
        size * rand(0.5, 1.2),
        c,
        1.7,
        floor,
      );
    }
  }

  private floorAt(x: number, z: number, y: number): number {
    return this.sim ? this.sim.world.groundAt(x, z, y + 0.1, 0.2).y : -Infinity;
  }

  // ------------------------------------------------------------ events

  handle(events: GameEvent[], hooks: EffectHooks): void {
    const sim = this.sim;
    if (!sim) return;
    const near = (p: Vec3, d: number) => Math.hypot(p.x - this.camera.x, p.y - this.camera.y, p.z - this.camera.z) < d;
    const localId = sim.actors.find((a) => !a.isBot)?.id ?? -1;
    const waterLevel = this.map?.waterLevel ?? -Infinity;
    const impactRange = IMPACT_RANGE * this.zoom;
    for (const e of events) {
      switch (e.type) {
        case 'footstep':
          if (!near(e.pos, 30)) break;
          if (e.surface === 'water') this.splash(e.pos, 0.3);
          else if (e.kind !== 'crouch' && e.surface !== 'metal' && e.surface !== 'wood') {
            const c = e.surface === 'sand' ? C.sand : e.surface === 'grass' ? C.dirt : C.dust;
            this.puff(e.pos, c, e.kind === 'sprint' ? 2 : 1, 0.5, 0.2, 0.45, 0.45);
          }
          break;
        case 'jump':
          if (near(e.pos, 40)) this.puff(e.pos, C.dust, 3, 0.8, 0.22, 0.4, 0.45);
          break;
        case 'land':
          if (near(e.pos, 60) && e.speed > 6) {
            this.puff(e.pos, e.surface === 'sand' ? C.sand : C.dust, Math.min(10, Math.round(e.speed / 2)), 1.8, 0.36, 0.6, 0.6);
            if (e.speed > 14) this.ring(e.pos, C.dust, 0.3, 1.6, 0.4, true, 0.6);
          }
          if (e.actor === localId && e.speed > 11) hooks.shake(Math.min(0.5, (e.speed - 11) * 0.05));
          break;
        case 'slide':
        case 'mantle':
          if (near(e.pos, 45)) this.puff(e.pos, C.dust, 4, 1, 0.3, 0.55, 0.5);
          break;
        case 'splash':
          if (near(e.pos, 120)) this.splash(e.pos, 1.3);
          break;
        case 'swim':
          if (near(e.pos, 50)) this.ring({ x: e.pos.x, y: (this.map?.waterLevel ?? e.pos.y) + 0.06, z: e.pos.z }, C.foam, 0.2, 1.3, 1, true, 0.6);
          break;
        case 'deploy': {
          if (!near(e.pos, 220)) break;
          const fabric = e.actor === localId ? LOCAL_ACCENT : FABRIC[(sim.actor(e.actor)?.variant ?? e.actor) % FABRIC.length]!;
          this.ring({ x: e.pos.x, y: e.pos.y + 1, z: e.pos.z }, C.white, 0.4, 2.6, 0.45, false);
          this.sparks({ x: e.pos.x, y: e.pos.y + 1, z: e.pos.z }, fabric, 14, 7, { x: 0, y: 0, z: 0 }, 0.12);
          break;
        }
        case 'shot': {
          const visual = hooks.muzzle(e.actor);
          const from = visual && visual.distanceTo(tmp.set(e.pos.x, e.pos.y, e.pos.z)) < 2 ? { x: visual.x, y: visual.y, z: visual.z } : e.pos;
          const long = e.weapon === 'longrifle';
          const scatter = e.weapon === 'scattergun';
          if (near(from, 180)) {
            this.flash(from, C.flash, scatter ? 0.55 : long ? 0.5 : 0.3, SHAPE.star, 0.07);
            this.flash(from, C.tracerScatter, scatter ? 0.45 : 0.26, SHAPE.soft, 0.06, 0.8);
            if (scatter || long) this.puff(from, C.dust, 2, 0.5, 0.25, 0.5, 0.35);
          }
          const color = long ? C.tracerLong : scatter ? C.tracerScatter : C.tracer;
          for (const t of e.tracers) {
            this.tracers.add(from, t.to, color, long ? 22 : scatter ? 3.5 : 8, long ? 1.6 : scatter ? 0.6 : 1);
            // The sim's ray carries on to the bed; what shows is the splash where it goes in.
            const entry = waterEntry(from, t.to, waterLevel);
            if (entry && near(entry, impactRange)) this.splash(entry, 0.45);
          }
          if (e.blocked && e.tracers[0]) {
            // Cover in front of the muzzle: a red ring marks where the shot died.
            this.ring(e.tracers[0].to, C.blocked, 0.12, 0.5, 0.35, false, 1);
          }
          if (e.actor === localId) hooks.shake(long ? 0.32 : scatter ? 0.3 : 0.07);
          break;
        }
        case 'impact':
          if (e.surface !== 'flesh' && e.pos.y >= waterLevel && near(e.pos, impactRange)) this.surfaceHit(e.pos, e.normal, e.surface);
          break;
        case 'hit': {
          if (e.cause === 'storm') break;
          if (e.layer === 'overshield') {
            this.mark(e.pos, C.overshield, 0.4, SHAPE.hex, 0.2);
            this.sparks(e.pos, C.overshield, 5, 4);
          } else if (e.layer === 'armor') {
            this.mark(e.pos, C.armor, 0.18, SHAPE.chip, 0.14);
            this.chips(e.pos, C.armor, 7, 3.4, 0.05);
          } else {
            this.mark(e.pos, C.health, 0.3, SHAPE.puff, 0.18);
            this.sparks(e.pos, C.health, 7, 3.5);
          }
          if (e.headshot) {
            const above = { x: e.pos.x, y: e.pos.y + 0.16, z: e.pos.z };
            this.flash(above, C.head, 0.34, SHAPE.soft, 0.12);
            this.mark(above, C.head, 0.7, SHAPE.star, 0.32);
            this.ring(e.pos, C.head, 0.15, 0.7, 0.34, false, 1);
          }
          if (e.actor === localId) hooks.shake(0.22);
          break;
        }
        case 'armorBreak': {
          const c = e.layer === 'overshield' ? C.overshield : C.armor;
          this.ring(e.pos, c, 0.2, 1.4, 0.35, false);
          for (let i = 0; i < 16; i++) {
            const a = (i / 16) * Math.PI * 2;
            this.solid.spawn({ x: e.pos.x, y: e.pos.y, z: e.pos.z, vx: Math.cos(a) * rand(2, 4), vy: rand(-1, 3), vz: Math.sin(a) * rand(2, 4), life: rand(0.35, 0.6), size: rand(0.08, 0.14), color: c, shape: e.layer === 'overshield' ? SHAPE.hex : SHAPE.shard, gravity: 8, drag: 1.5 });
          }
          break;
        }
        case 'eliminated': {
          const base = { x: e.pos.x, y: e.pos.y + 0.08, z: e.pos.z };
          this.ring(base, C.elim, 0.4, 3.2, 0.9);
          this.ring(base, C.health, 0.2, 2, 0.6);
          for (let i = 0; i < 26; i++) {
            const a = rand(0, Math.PI * 2);
            const r = rand(0, 0.5);
            this.glow.spawn({ x: e.pos.x + Math.cos(a) * r, y: e.pos.y + rand(0, 1.6), z: e.pos.z + Math.sin(a) * r, vx: 0, vy: rand(2, 8), vz: 0, life: rand(0.5, 1.2), size: rand(0.06, 0.14), end: 0.02, color: i % 3 ? C.elim : C.health, shape: i % 4 ? SHAPE.streak : SHAPE.soft, drag: 1.2 });
          }
          this.flash({ x: e.pos.x, y: e.pos.y + 1, z: e.pos.z }, C.elim, 1.3, SHAPE.soft, 0.22, 0.75);
          break;
        }
        case 'melee':
          break;
        case 'meleeHit':
          if (e.surface === 'flesh') this.sparks(e.pos, C.health, 6, 3);
          else {
            this.surfaceHit(e.pos, { x: 0, y: 1, z: 0 }, e.surface);
            this.sparks(e.pos, C.flash, 4, 4);
          }
          break;
        case 'useDone': {
          const heal = e.item === 'mend';
          for (let i = 0; i < 14; i++) {
            const a = (i / 14) * Math.PI * 2;
            this.solid.spawn({ x: e.pos.x + Math.cos(a) * 0.45, y: e.pos.y + rand(0.1, 1.3), z: e.pos.z + Math.sin(a) * 0.45, vy: rand(0.6, 1.5), life: rand(0.6, 1.1), size: 0.07, color: heal ? C.heal : C.cell, shape: heal ? SHAPE.plus : SHAPE.hex });
          }
          break;
        }
        case 'pickup':
          if (near(e.pos, 30)) this.sparks({ x: e.pos.x, y: e.pos.y + 0.3, z: e.pos.z }, C.white, 5, 1.6, { x: 0, y: 1, z: 0 }, 0.05);
          break;
        case 'cacheOpen': {
          const top = { x: e.pos.x, y: e.pos.y + 0.6, z: e.pos.z };
          this.flash(top, C.gold, 1.1, SHAPE.soft, 0.3, 0.8);
          this.sparks(top, C.gold, 18, 4, { x: 0, y: 1, z: 0 }, 0.08);
          break;
        }
        case 'harvest':
          this.chips(e.pos, C.copper, 6, 3.5, 0.07);
          this.burst(e.pos, C.copper, C.steel, 3, 0.3, 0.12);
          for (let i = 0; i < 4; i++) this.solid.spawn({ x: e.pos.x + rand(-0.3, 0.3), y: e.pos.y + 0.4, z: e.pos.z + rand(-0.3, 0.3), vy: 1.6, life: 0.8, size: 0.08, color: C.gold, shape: SHAPE.plus });
          break;
        case 'build':
          this.puff({ x: e.pos.x, y: e.pos.y + 0.1, z: e.pos.z }, C.dust, 6, 1.6, 0.4, 0.5, 0.45);
          this.sparks(e.pos, C.cell, 8, 4, { x: 0, y: 0, z: 0 }, 0.06);
          break;
        case 'pieceDamage':
          hooks.pieceHit(e.pieceId);
          break;
        case 'pieceDestroyed': {
          const wall = e.piece === 'wall';
          const center = { x: e.pos.x, y: e.pos.y, z: e.pos.z };
          this.burst(center, C.composite, C.copper, 16, wall ? 1.3 : 1.7, 0.45);
          this.puff(center, C.dust, 8, 2.2, 0.8, 0.9, 0.55);
          if (near(e.pos, 25)) hooks.shake(0.16, e.pos);
          break;
        }
        case 'switch':
          this.ring(e.pos, C.cell, 0.3, 1.8, 0.5, false);
          this.sparks(e.pos, C.cell, 10, 3, { x: 0, y: 0, z: 0 }, 0.06);
          break;
        case 'edit':
          this.sparks(e.pos, C.cell, 10, 3, { x: 0, y: 0, z: 0 }, 0.06);
          break;
        case 'repair':
          for (let i = 0; i < 8; i++) this.solid.spawn({ x: e.pos.x + rand(-1.2, 1.2), y: e.pos.y + rand(-0.8, 0.8), z: e.pos.z + rand(-1.2, 1.2), vy: 0.8, life: 0.7, size: 0.09, color: C.heal, shape: SHAPE.plus });
          break;
        case 'destructibleDamage':
          hooks.structureHit(e.id);
          break;
        case 'destructibleDestroyed': {
          const def = this.map?.destructibles.find((d) => d.id === e.id);
          const kind = def?.kind ?? 'wall';
          const c = kind === 'crate' ? C.wood : kind === 'panel' ? C.teal : kind === 'roof' ? C.terracotta : kind === 'support' ? C.steel : C.limestone;
          const spread = kind === 'crate' ? 0.5 : kind === 'roof' ? 2 : 1.3;
          this.burst(e.pos, c, kind === 'crate' ? C.dirt : C.copper, kind === 'crate' ? 10 : 18, spread, kind === 'crate' ? 0.3 : 0.45);
          this.puff(e.pos, C.dust, 9, 2.2, 0.8, 1, 0.6);
          if (near(e.pos, 30)) hooks.shake(0.2, e.pos);
          break;
        }
        case 'braceHit':
          hooks.braceHit(e.tower, e.brace);
          this.sparks(e.pos, C.metal, 10, 6);
          this.flash(e.pos, C.metal, 0.35);
          break;
        case 'towerWarning': {
          const base = { x: e.pos.x, y: e.pos.y + 0.5, z: e.pos.z };
          this.puff(base, C.dust, 18, 3, 1.2, 1.4, 0.6);
          this.burst(base, C.copper, C.steel, 14, 1.2, 0.3);
          hooks.shake(0.5, e.pos);
          break;
        }
        case 'towerFallen': {
          const path = this.map?.towers.find((t) => t.id === e.tower)?.falls[e.direction].path ?? [];
          for (const p of path) {
            this.puff(p, C.dust, 9, 3.6, 1.8, 2, 0.65);
            this.chips(p, C.stone, 5, 6, 0.1);
          }
          const last = path[path.length - 1];
          if (last) this.burst({ x: last.x, y: last.y + 0.5, z: last.z }, C.copper, C.limestone, 24, 2, 0.4);
          hooks.shake(1, e.pos);
          break;
        }
        case 'matchEnd': {
          const winner = e.winner !== null ? sim.actors[e.winner] : null;
          if (!winner) break;
          for (let k = 0; k < 6; k++) {
            const p = { x: winner.pos.x + rand(-4, 4), y: winner.pos.y + rand(3, 7), z: winner.pos.z + rand(-4, 4) };
            this.sparks(p, FABRIC[k % FABRIC.length]!, 26, 6, { x: 0, y: 0, z: 0 }, 0.12);
          }
          break;
        }
        default:
          break;
      }
    }
  }

  // ------------------------------------------------------------ continuous

  update(dt: number, camera: Vector3, zoom: number, stormDepth: number): void {
    this.camera.copy(camera);
    this.zoom = zoom;
    this.clock += dt;
    this.windClock += dt;
    this.trailClock += dt;
    this.stormClock += dt;
    const sim = this.sim;
    // Wind motes: thin pale streaks drifting downwind around the viewer.
    const motes = this.reducedMotion ? 0.3 : 0.09;
    while (this.windClock > motes) {
      this.windClock -= motes;
      const x = camera.x + rand(-22, 22);
      const z = camera.z + rand(-22, 22);
      const ground = this.map ? Math.max(this.map.terrain.heightAt(x, z), this.map.waterLevel) : 0;
      const y = Math.max(ground + 0.6, camera.y + rand(-4, 5));
      const v = rand(5, 8.5);
      this.solid.spawn({ x, y, z, vx: WIND.x * v, vy: rand(-0.3, 0.3), vz: WIND.y * v, life: rand(1.6, 2.6), size: 0.035, color: C.white, alpha: 0.32, shape: SHAPE.streak });
    }
    if (sim) {
      if (this.trailClock > 0.033) {
        this.trailClock = 0;
        const localId = sim.actors.find((a) => !a.isBot)?.id ?? -1;
        for (const a of sim.actors) {
          if (!a.alive) continue;
          const d = dist(a.pos, camera);
          if (a.move === 'glide' && d < 220) {
            const fabric = a.id === localId ? LOCAL_ACCENT : FABRIC[Math.abs(a.variant) % FABRIC.length]!;
            const rx = Math.cos(a.yaw) * 0.85;
            const rz = -Math.sin(a.yaw) * 0.85;
            for (const s of [-1, 1]) {
              this.glow.spawn({ x: a.pos.x + rx * s, y: a.pos.y + 1.05, z: a.pos.z + rz * s, vx: WIND.x * 1.2, vy: 0.4, vz: WIND.y * 1.2, life: 0.75, size: 0.11, end: 0.02, color: fabric, alpha: 0.75, shape: SHAPE.soft });
            }
          } else if (a.move === 'freefall' && d < 120) {
            this.glow.spawn({ x: a.pos.x + rand(-0.6, 0.6), y: a.pos.y + rand(0.6, 1.6), z: a.pos.z + rand(-0.6, 0.6), vy: rand(6, 10), life: 0.3, size: 0.05, color: C.white, alpha: 0.6, shape: SHAPE.streak });
          } else if (a.move === 'slide' && a.grounded && d < 60) {
            this.puff(a.pos, a.groundSurface === 'sand' ? C.sand : a.groundSurface === 'water' ? C.water : C.dust, 1, 0.7, 0.3, 0.5, 0.5);
          } else if (a.move === 'swim' && d < 60 && Math.hypot(a.vel.x, a.vel.z) > 0.8 && this.map) {
            this.solid.spawn({ x: a.pos.x + rand(-0.3, 0.3), y: this.map.waterLevel + 0.08, z: a.pos.z + rand(-0.3, 0.3), vy: 0.6, life: 0.6, size: 0.09, end: 0.2, color: C.foam, alpha: 0.6, shape: SHAPE.soft, gravity: 2 });
          }
        }
      }
    }
    // Grit whipping past once the viewer is inside the storm.
    if (stormDepth > 0) {
      const every = this.reducedMotion ? 0.08 : 0.018;
      while (this.stormClock > every) {
        this.stormClock -= every;
        const v = rand(12, 19);
        this.solid.spawn({ x: camera.x + rand(-14, 14), y: camera.y + rand(-5, 7), z: camera.z + rand(-14, 14), vx: WIND.x * v, vy: rand(-2, 1), vz: WIND.y * v, life: rand(0.5, 1.1), size: 0.05, color: C.storm, alpha: 0.85, shape: SHAPE.streak });
      }
    } else this.stormClock = 0;
    this.glow.update(dt);
    this.solid.update(dt);
    this.tracers.update(dt);
    this.debris.update(dt);
  }

  dispose(): void {
    this.glow.dispose();
    this.solid.dispose();
    this.tracers.dispose();
    this.debris.dispose();
    this.group.removeFromParent();
  }
}

const tmp = new Vector3();
