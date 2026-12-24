/**
 * Layered grid navigation shared by bots and storm-zone validation. Built from
 * the collision world and updated when structures change.
 *
 * OWNER: navigation subsystem.
 */
import type { Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import { MOVEMENT, NAV } from '../tuning';
import { toLocalX, toLocalZ, topAtLocal } from '../world/collider';
import { LEVELS, NavLayer, NODE_SWIM } from './layer';
import { connects, feet, locate, nodeSpot, smooth, spotAt, stepSpot, stepValid, straightStep, trace, type Spot } from './route';
import { AStar, DistanceField, sealedOff, type CostFn } from './search';

/** How a path step is traversed. */
export type NavLink = 'walk' | 'mantle' | 'drop' | 'swim';

/**
 * A waypoint of a route. To follow one: head for each in turn and pass close
 * (about 0.2 m); on a 'mantle' step keep tapping jump until the climb starts
 * (the step before it is where to jump from); do not sprint into a 'drop'.
 */
export interface NavStep {
  x: number;
  /** Height of the feet there (below the surface when swimming). */
  y: number;
  z: number;
  link: NavLink;
  /** Only a crouched body fits somewhere on the way. */
  crouch?: boolean;
  /** A 'mantle' that clears a low obstacle instead of climbing onto a ledge. */
  vault?: boolean;
}

export interface PathOptions {
  /** Search budget in expanded nodes. */
  maxNodes?: number;
  /** Extra cost per node, e.g. to avoid storm or danger (negative values are ignored; Infinity forbids). */
  cost?: (x: number, z: number) => number;
  /** Only use geometry that cannot be destroyed or built by players. */
  permanentOnly?: boolean;
  /** Return a route toward the goal when it cannot be reached. */
  allowPartial?: boolean;
}

export interface NavStats {
  /** Path queries, nodes expanded and milliseconds spent in total. */
  queries: number;
  expanded: number;
  ms: number;
  lastExpanded: number;
  lastMs: number;
  /** Grid builds and incremental updates, and their total time. */
  builds: number;
  buildMs: number;
}

/**
 * Running distance (metres; slow water, climbs and fall damage count extra) to
 * the nearest point of a goal circle, or null. Pass `y` to sample a floor other
 * than the ground, e.g. a roof.
 */
export type DistanceSampler = (x: number, z: number, y?: number) => number | null;

/** Rings of cells searched by `nearest` (about 7 m). */
const NEAREST_RINGS = 3;
/** How far outside the reachable area a point may be and still be pulled in. */
const EDGE_PULL = 4;

const wallClock = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? 0;

export class NavGrid {
  readonly stats: NavStats = { queries: 0, expanded: 0, ms: 0, lastExpanded: 0, lastMs: 0, builds: 0, buildMs: 0 };
  private main: NavLayer | null = null;
  private permanent: NavLayer | null = null;
  private astar: AStar | null = null;

  /** `clock` (milliseconds) only feeds `stats`; it never affects results. */
  constructor(
    readonly sim: Sim,
    private readonly clock: () => number = wallClock,
  ) {}

  /** Folds in world changes since the last call. */
  refresh(): void {
    this.layer(false);
    if (this.permanent) this.layer(true);
  }

  /** The up-to-date grid, built on first use. */
  private layer(permanent: boolean): NavLayer {
    let layer = permanent ? this.permanent : this.main;
    if (!layer) {
      layer = new NavLayer(this.sim, permanent);
      if (permanent) this.permanent = layer;
      else this.main = layer;
    }
    if (layer.seq !== this.sim.world.version) {
      const t0 = this.clock();
      layer.sync(permanent ? this.main : this.permanent);
      this.stats.builds++;
      this.stats.buildMs += this.clock() - t0;
      // The permanent grid is only asked for at storm time. Kept in step here, minutes of
      // changes cannot pile up and land in one tick (or outrun the change log and force a rebuild).
      if (!permanent && this.permanent) this.layer(true);
    }
    return layer;
  }

  /**
   * A route from `from` to `to`, or null. Steps are straight moves (walk, swim,
   * mantle/vault, drop); the first one starts at `from`.
   */
  findPath(from: Vec3, to: Vec3, opts: PathOptions = {}): NavStep[] | null {
    const layer = this.layer(opts.permanentOnly === true);
    const t0 = this.clock();
    if (this.astar) this.astar.expanded = 0;
    const path = this.solve(layer, from, to, opts);
    const s = this.stats;
    s.queries++;
    s.lastMs = this.clock() - t0;
    s.ms += s.lastMs;
    s.lastExpanded = this.astar?.expanded ?? 0;
    s.expanded += s.lastExpanded;
    return path;
  }

  private solve(layer: NavLayer, from: Vec3, goalPos: Vec3, opts: PathOptions): NavStep[] | null {
    const origin = spotAt(layer, from.x, from.z, from.y);
    const to = inside(layer, goalPos);
    // A short, clear line needs no search.
    const target = spotAt(layer, to.x, to.z, to.y);
    if (!opts.cost && origin.water === target.water && Math.hypot(to.x - from.x, to.z - from.z) <= NAV.maxShortcut) {
      const direct = straightStep(layer, origin, target);
      if (direct) return smooth(layer, origin, [direct]);
    }
    const start = locate(layer, from, false);
    const goal = locate(layer, to, true);
    if (start < 0 || goal < 0) return null;
    const astar = (this.astar ??= new AStar(layer.cells * LEVELS));
    let end = goal;
    if (start !== goal) {
      if (!opts.allowPartial && sealedOff(layer, goal, start)) return null;
      if (!astar.run(layer, start, goal, opts.maxNodes ?? NAV.maxNodes, opts.cost)) {
        if (!opts.allowPartial) return null;
        end = astar.closest;
      }
    }
    const points = start === end ? [nodeSpot(layer, start)] : trace(layer, astar, start, end);
    if (end === goal) this.arrive(layer, points, to);
    return smooth(layer, origin, points, opts.cost);
  }

  /** Finishes at the exact destination when it can be walked to from the last node. */
  private arrive(layer: NavLayer, points: Spot[], to: Vec3): void {
    const last = points[points.length - 1]!;
    if (Math.hypot(to.x - last.x, to.z - last.z) > 4) return;
    const step = straightStep(layer, last, spotAt(layer, to.x, to.z, to.y));
    if (step) points.push(step);
  }

  /** Walking distance, or null if unreachable. */
  pathLength(from: Vec3, to: Vec3, opts: PathOptions = {}): number | null {
    const p = this.findPath(from, to, opts);
    if (!p) return null;
    let d = 0;
    let prev = from;
    for (const s of p) {
      d += Math.hypot(s.x - prev.x, s.z - prev.z);
      prev = s;
    }
    return d;
  }

  /** Seconds to follow a route from `from` at running pace, with climbs, swims and falls. */
  pathTime(from: Vec3, steps: readonly NavStep[]): number {
    let t = 0;
    let prev: Vec3 = from;
    for (const s of steps) {
      const speed = s.link === 'swim' ? MOVEMENT.swimSpeed : s.crouch ? MOVEMENT.crouchSpeed : MOVEMENT.runSpeed;
      t += Math.hypot(s.x - prev.x, s.z - prev.z) / speed;
      if (s.link === 'mantle') t += s.vault ? MOVEMENT.vaultDuration : MOVEMENT.mantleDuration;
      else if (s.link === 'drop') t += Math.sqrt((2 * Math.max(0, prev.y - s.y)) / MOVEMENT.gravity);
      prev = s;
    }
    return t;
  }

  /** Seconds to get from `from` to `to`, or null if unreachable. */
  travelTime(from: Vec3, to: Vec3, opts: PathOptions = {}): number | null {
    const p = this.findPath(from, to, opts);
    return p ? this.pathTime(from, p) : null;
  }

  /**
   * Whether the rest of a route can still be followed from `from` (the body's
   * current position on the ground): false once a needed floor or gap is gone,
   * or something now stands in the way.
   */
  pathValid(from: Vec3, steps: readonly NavStep[], opts: PathOptions = {}): boolean {
    const layer = this.layer(opts.permanentOnly === true);
    let prev = spotAt(layer, from.x, from.z, from.y);
    for (const step of steps) {
      if (!stepValid(layer, prev, step)) return false;
      prev = stepSpot(layer, step);
    }
    return true;
  }

  /**
   * Walking distance from any point to the nearest goal inside the circle
   * (Dijkstra from the goal, respecting one-way drops). Returns a sampler that
   * gives null for unreachable or unwalkable points. The sampler follows later
   * world changes.
   */
  distanceField(goal: { x: number; z: number; radius: number }, opts: PathOptions = {}): DistanceSampler {
    const permanent = opts.permanentOnly === true;
    const target = { x: goal.x, z: goal.z, radius: goal.radius };
    let layer = this.layer(permanent);
    let revision = layer.revision;
    let field = makeField(layer, target, opts.cost);
    return (x, z, y) => {
      layer = this.layer(permanent);
      if (layer.revision !== revision) {
        revision = layer.revision;
        field = makeField(layer, target, opts.cost);
      }
      return sampleField(layer, field, target, x, z, y);
    };
  }

  /** Closest walkable point to `pos` within a few metres. */
  nearest(point: Vec3): Vec3 | null {
    const layer = this.layer(false);
    const pos = inside(layer, point);
    const here = spotAt(layer, pos.x, pos.z, pos.y);
    const level = here.water ? Math.max(pos.y, layer.waterLevel) : pos.y;
    if (layer.cellAt(pos.x, pos.z) >= 0 && Math.abs(here.y - level) <= 1.2 && standable(layer, here)) {
      return { x: pos.x, y: feet(layer, here), z: pos.z };
    }
    const col = layer.lineOf(pos.x);
    const row = layer.lineOf(pos.z);
    let best = -1;
    let bestScore = Infinity;
    for (let r = 0; r <= NEAREST_RINGS; r++) {
      for (let dr = -r; dr <= r; dr++) {
        for (let dc = -r; dc <= r; dc++) {
          if (Math.max(Math.abs(dr), Math.abs(dc)) !== r) continue;
          const c = col + dc;
          const rw = row + dr;
          if (c < 0 || rw < 0 || c >= layer.size || rw >= layer.size) continue;
          const cell = rw * layer.size + c;
          for (let l = 0; l < layer.count[cell]!; l++) {
            const node = cell * LEVELS + l;
            const dy = layer.y[node]! - level;
            const dx = layer.nodeX(node) - pos.x;
            const dz = layer.nodeZ(node) - pos.z;
            // Prefer dry land over water a little.
            const score = dx * dx + dz * dz + 4 * dy * dy + (layer.flags[node]! & NODE_SWIM ? 4 : 0);
            if (score < bestScore) {
              best = node;
              bestScore = score;
            }
          }
        }
      }
      // Nothing in a farther ring can be closer.
      if (best >= 0 && bestScore <= ((r + 0.5) * NAV.cellSize - 1) ** 2) break;
    }
    if (best < 0 || Math.hypot(layer.nodeX(best) - pos.x, layer.nodeZ(best) - pos.z) > (NEAREST_RINGS + 1) * NAV.cellSize) return null;
    return { x: layer.nodeX(best), y: layer.feet(best), z: layer.nodeZ(best) };
  }

  /** Whether someone could stand (not swim) at (x, z) on the ground or some floor. */
  isWalkable(x: number, z: number): boolean {
    const layer = this.layer(false);
    if (layer.cellAt(x, z) < 0) return false;
    const probe = layer.probe;
    const list = layer.listAt(x, z);
    const deep = layer.waterLevel - MOVEMENT.swimDepth;
    const ground = layer.terrain.heightAt(x, z);
    const stands = (y: number) =>
      y >= deep && probe.fits(x, z, y, MOVEMENT.crouchHeight, list) && !(y === ground && probe.unfooted(x, z));
    if (stands(probe.support(x, z, ground + MOVEMENT.stepHeight, list))) return true;
    return (list ?? []).some((c) => {
      const lx = toLocalX(c, x, z);
      const lz = toLocalZ(c, x, z);
      return Math.abs(lx) <= c.def.hx && Math.abs(lz) <= c.def.hz && stands(topAtLocal(c, lx, lz));
    });
  }
}

/**
 * The movement controller keeps bodies 1 m inside the map edge, so points just
 * beyond that are pulled in. Points far outside stay put (and find nothing).
 */
function inside(layer: NavLayer, p: Vec3): Vec3 {
  const limit = layer.half - 1;
  const x = Math.max(-limit, Math.min(limit, p.x));
  const z = Math.max(-limit, Math.min(limit, p.z));
  return Math.hypot(x - p.x, z - p.z) > EDGE_PULL ? p : { x, y: p.y, z };
}

/** Whether a body fits at a spot (swimming if it is a water spot). */
function standable(layer: NavLayer, s: Spot): boolean {
  if (!s.water && s.y === layer.terrain.heightAt(s.x, s.z) && layer.probe.unfooted(s.x, s.z)) return false;
  return layer.probe.fits(s.x, s.z, feet(layer, s), s.water ? MOVEMENT.standHeight : MOVEMENT.crouchHeight);
}

type Circle = { x: number; z: number; radius: number };

function makeField(layer: NavLayer, goal: Circle, cost: CostFn | undefined): DistanceField {
  const goals: number[] = [];
  const r2 = goal.radius * goal.radius;
  const reach = goal.radius + NAV.cellSize;
  for (let row = layer.lineOf(goal.z - reach); row <= layer.lineOf(goal.z + reach); row++) {
    for (let col = layer.lineOf(goal.x - reach); col <= layer.lineOf(goal.x + reach); col++) {
      const cell = row * layer.size + col;
      for (let l = 0; l < layer.count[cell]!; l++) {
        const node = cell * LEVELS + l;
        if ((layer.nodeX(node) - goal.x) ** 2 + (layer.nodeZ(node) - goal.z) ** 2 <= r2) goals.push(node);
      }
    }
  }
  if (goals.length === 0) {
    // A circle smaller than the grid spacing: aim for the spot at its centre.
    const node = locate(layer, { x: goal.x, y: layer.terrain.heightAt(goal.x, goal.z), z: goal.z }, true);
    if (node >= 0) goals.push(node);
  }
  // Goals this far inside the circle only border other goals.
  const inner = goal.radius - 3 * NAV.cellSize;
  return new DistanceField(layer, goals, (n) => Math.hypot(layer.nodeX(n) - goal.x, layer.nodeZ(n) - goal.z) < inner, cost);
}

function sampleField(layer: NavLayer, field: DistanceField, goal: Circle, x: number, z: number, y: number | undefined): number | null {
  const cell = layer.cellAt(x, z);
  if (cell < 0) return null;
  const spot = spotAt(layer, x, z, y ?? layer.terrain.heightAt(x, z));
  if (!standable(layer, spot)) return null;
  if (Math.hypot(x - goal.x, z - goal.z) <= goal.radius) return 0;
  // Join the grid through whichever nearby floor gives the shortest way there.
  const col = cell % layer.size;
  const row = (cell / layer.size) | 0;
  const joins: { node: number; d: number }[] = [];
  for (let r = Math.max(0, row - 1); r <= Math.min(layer.size - 1, row + 1); r++) {
    for (let c = Math.max(0, col - 1); c <= Math.min(layer.size - 1, col + 1); c++) {
      const other = r * layer.size + c;
      for (let l = 0; l < layer.count[other]!; l++) {
        const node = other * LEVELS + l;
        if (Math.abs(layer.y[node]! - spot.y) > 1) continue;
        const d = field.distanceTo(node) + Math.hypot(layer.nodeX(node) - x, layer.nodeZ(node) - z);
        if (d < Infinity) joins.push({ node, d });
      }
    }
  }
  joins.sort((a, b) => a.d - b.d || a.node - b.node);
  const join = joins.find((j) => connects(layer, spot, nodeSpot(layer, j.node)));
  return join ? join.d : null;
}
