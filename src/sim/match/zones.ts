/**
 * Safe-zone selection. The final circle is picked first, on open dry ground, and
 * each earlier circle is then placed around the one after it, so they nest.
 * Every transition is checked for walking time over permanent routes, with a
 * geometry-only check when navigation cannot answer.
 *
 * OWNER: match subsystem.
 */
import type { Rng } from '../../shared/rng';
import type { NavGrid } from '../nav/nav';
import type { Sim } from '../sim';
import { MOVEMENT, STORM } from '../tuning';

export interface ZoneCircle {
  x: number;
  z: number;
  radius: number;
}

export interface ZonePlan {
  /** [0] is the opening circle, [i] is where cycle i closes to, and the last is the final point (radius 0). */
  circles: ZoneCircle[];
  /** Per cycle: share of sampled positions in the previous circle that can reach this one in time. */
  reachable: number[];
  /** False when navigation gave no answers and only geometry was checked. */
  usedNav: boolean;
}

type Point = { x: number; z: number };
/** Walking distance from a point to some circle, or null when it cannot be walked. */
type Reach = (x: number, z: number) => number | null;

/** Search effort. More tries only matter on maps where transitions often fail. */
const PLAN_TRIES = 4;
const CIRCLE_TRIES = 12;
const FINAL_TRIES = 300;
const ISLAND_SAMPLES = 128;
const CIRCLE_SAMPLES = 48;
/** Each island-wide check costs a distance field, so only a few first circles get one. */
const ISLAND_CHECKS = 3;
/** Keeps rounding from ever letting a circle poke out of the one before it. */
const NEST_MARGIN = 0.97;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const MIN_GROUND_NORMAL_Y = Math.cos((MOVEMENT.maxWalkSlopeDeg * Math.PI) / 180);

/** How far a fighter can be expected to walk during one warning and closing cycle. */
export function travelBudget(warn: number, close: number): number {
  return (warn + close) * MOVEMENT.runSpeed * STORM.routeSpeedFactor;
}

/** Whether a fighter could stand at (x, z): on the map, above water, walkable and unobstructed. */
export function isDryGround(sim: Sim, x: number, z: number): boolean {
  const { terrain, waterLevel } = sim.world;
  if (Math.abs(x) > terrain.half || Math.abs(z) > terrain.half) return false;
  const ground = terrain.heightAt(x, z);
  if (ground < waterLevel + STORM.dryMargin || terrain.normalAt(x, z).y < MIN_GROUND_NORMAL_Y) return false;
  const blocker = sim.world.overlapCylinder(x, z, ground + MOVEMENT.stepHeight, ground + MOVEMENT.standHeight, MOVEMENT.radius);
  return blocker === null;
}

/** Evenly spread, repeatable positions inside a circle (a sunflower spiral). */
export function spiralPoints(c: ZoneCircle, count: number): Point[] {
  const points: Point[] = [];
  for (let k = 0; k < count; k++) {
    const r = c.radius * Math.sqrt((k + 0.5) / count);
    points.push({ x: c.x + Math.cos(k * GOLDEN_ANGLE) * r, z: c.z + Math.sin(k * GOLDEN_ANGLE) * r });
  }
  return points;
}

/** Chooses every circle of the match, keeping the best of a bounded number of attempts. */
export function planZones(sim: Sim, rng: Rng = sim.rng.storm): ZonePlan {
  const planner = new Planner(sim, rng);
  let best = planner.attempt();
  for (let k = 1; k < PLAN_TRIES && Math.min(...best.reachable) < STORM.feasibleShare; k++) {
    const next = planner.attempt();
    if (Math.min(...next.reachable) > Math.min(...best.reachable)) best = next;
  }
  return best;
}

interface Candidate {
  circle: ZoneCircle;
  /** Share able to walk from this circle into the next. */
  out: number;
  /** Share of the island able to reach this circle (only measured for the first one). */
  into: number;
  /** Feasibility (capped once it passes), then how much usable land the circle holds. */
  feasibility: number;
  land: number;
}

class Planner {
  private readonly nav: NavGrid | null;
  /** Radius of the opening circle followed by each cycle's circle. */
  private readonly radii: number[] = [STORM.initialRadius, ...STORM.cycles.map((c) => c.radius)];
  private readonly island: Point[];
  /**
   * The first closing circle's centre stays this close to the island centre so
   * that the whole circle lies within the opening circle and the map.
   */
  private readonly homeRadius: number;

  constructor(
    private readonly sim: Sim,
    private readonly rng: Rng,
  ) {
    const half = sim.world.terrain.half;
    const first = STORM.cycles[0].radius;
    this.homeRadius = Math.max(0, Math.min(STORM.initialRadius - first, half - first));
    const reachOfMap = Math.min(STORM.initialRadius, half * Math.SQRT2);
    this.island = this.dryPoints({ x: 0, z: 0, radius: reachOfMap }, ISLAND_SAMPLES);
    this.nav = usableNav(sim, this.island);
  }

  attempt(): ZonePlan {
    const n: number = STORM.cycles.length;
    const centre = this.pickFinalCentre();
    const circles = new Array<ZoneCircle>(n + 2);
    const reachable = new Array<number>(n);
    circles[0] = { x: 0, z: 0, radius: this.radii[0]! };
    circles[n] = { ...centre, radius: this.radii[n]! };
    circles[n + 1] = { ...centre, radius: 0 };
    for (let i = n - 1; i >= 1; i--) {
      const chosen = this.placeCircle(i, circles[i + 1]!);
      circles[i] = chosen.circle;
      reachable[i] = chosen.out;
      if (i === 1) reachable[0] = chosen.into;
    }
    if (n === 1) reachable[0] = shareWithin(this.island, this.reachTo(circles[1]!), this.budget(1));
    return { circles, reachable, usedNav: this.nav !== null };
  }

  /** Picks circle `i` around circle `i + 1`. */
  private placeCircle(i: number, next: ZoneCircle): Candidate {
    const radius = this.radii[i]!;
    const maxOffset = (radius - next.radius) * NEST_MARGIN;
    // Circle i may sit no further out than the circles before it can still lead back from.
    const maxAway = (this.radii[1]! - radius) * NEST_MARGIN;
    const toNext = this.reachTo(next);
    let best: Candidate | null = null;
    let islandChecks = 0;
    for (let k = 0; k <= CIRCLE_TRIES && islandChecks < ISLAND_CHECKS; k++) {
      // The last try steps straight back toward the island centre, which is always legal.
      let centre = k < CIRCLE_TRIES ? this.randomAround(next, maxOffset) : this.towardHome(next, maxOffset);
      if (i === 1) centre = this.intoHome(centre);
      if (Math.hypot(centre.x - next.x, centre.z - next.z) > maxOffset + 1e-6) continue;
      if (this.distanceFromHome(centre) > maxAway + 1e-6) continue;

      const circle = { ...centre, radius };
      const points = this.dryPoints(circle, CIRCLE_SAMPLES);
      const out = shareWithin(points, toNext, this.budget(i + 1));
      if (best && Math.min(out, STORM.feasibleShare) < best.feasibility) continue;
      // Measuring the whole island needs its own distance field, so only do it for contenders.
      let into = 1;
      if (i === 1) {
        into = shareWithin(this.island, this.reachTo(circle), this.budget(1));
        islandChecks++;
      }
      const candidate: Candidate = {
        circle,
        out,
        into,
        feasibility: Math.min(out, into, STORM.feasibleShare),
        land: points.length / CIRCLE_SAMPLES + (isDryGround(this.sim, circle.x, circle.z) ? 1 : 0),
      };
      if (!best || candidate.feasibility > best.feasibility || (candidate.feasibility === best.feasibility && candidate.land > best.land)) {
        best = candidate;
      }
      if (best.feasibility >= STORM.feasibleShare && best.land >= 1 + STORM.zoneDryShare) break;
    }
    return best!;
  }

  /** A random open, dry spot for the match to end on. */
  private pickFinalCentre(): Point {
    const half = this.sim.world.terrain.half;
    const radius = this.radii[this.radii.length - 1]!;
    const maxAway = (this.radii[1]! - radius) * NEST_MARGIN;
    let best: Point = { x: 0, z: 0 };
    let bestScore = -1;
    for (let k = 0; k < FINAL_TRIES; k++) {
      const p = { x: this.rng.float(-half, half), z: this.rng.float(-half, half) };
      if (this.distanceFromHome(p) > maxAway || !isDryGround(this.sim, p.x, p.z)) continue;
      const open = !this.nearBuilding(p.x, p.z);
      const dry = this.dryPoints({ ...p, radius }, CIRCLE_SAMPLES).length / CIRCLE_SAMPLES;
      if (open && dry >= STORM.zoneDryShare) return p;
      const score = dry + (open ? 1 : 0);
      if (score > bestScore) {
        best = p;
        bestScore = score;
      }
    }
    return best;
  }

  private nearBuilding(x: number, z: number): boolean {
    const r = STORM.finalClearance;
    const overhead = this.sim.world.terrain.heightAt(x, z) + MOVEMENT.standHeight;
    return this.sim.world.query(x - r, z - r, x + r, z + r).some((c) => c.solid && c.owner.kind !== 'node' && c.maxY > overhead);
  }

  private dryPoints(c: ZoneCircle, count: number): Point[] {
    return spiralPoints(c, count).filter((p) => isDryGround(this.sim, p.x, p.z));
  }

  private budget(cycle: number): number {
    const { warn, close } = STORM.cycles[cycle - 1]!;
    return travelBudget(warn, close);
  }

  private reachTo(target: ZoneCircle): Reach {
    const nav = this.nav;
    if (!nav) return (x, z) => Math.max(0, Math.hypot(x - target.x, z - target.z) - target.radius);
    const field = nav.distanceField(target, { permanentOnly: true });
    return (x, z) => {
      const d = field(x, z);
      if (d !== null) return d;
      // The sample may sit in a cell the grid calls blocked: try the nearest open one.
      const open = nav.nearest({ x, y: this.sim.world.terrain.heightAt(x, z), z });
      return open ? field(open.x, open.z) : null;
    };
  }

  private randomAround(c: Point, maxOffset: number): Point {
    const angle = this.rng.float(0, Math.PI * 2);
    const r = maxOffset * Math.sqrt(this.rng.next());
    return { x: c.x + Math.cos(angle) * r, z: c.z + Math.sin(angle) * r };
  }

  private distanceFromHome(p: Point): number {
    return Math.max(0, Math.hypot(p.x, p.z) - this.homeRadius);
  }

  private intoHome(p: Point): Point {
    const d = Math.hypot(p.x, p.z);
    if (d <= this.homeRadius) return p;
    const k = this.homeRadius / d;
    return { x: p.x * k, z: p.z * k };
  }

  private towardHome(from: Point, maxStep: number): Point {
    const d = Math.hypot(from.x, from.z);
    const step = Math.min(maxStep, this.distanceFromHome(from));
    const k = d > 0 ? (d - step) / d : 1;
    return { x: from.x * k, z: from.z * k };
  }
}

/** Navigation, if it can answer distance queries on this map at all. */
function usableNav(sim: Sim, land: Point[]): NavGrid | null {
  for (const p of land.slice(0, 3)) {
    const field = sim.nav.distanceField({ x: p.x, z: p.z, radius: 4 }, { permanentOnly: true });
    if (field(p.x, p.z) !== null) return sim.nav;
  }
  return null;
}

function shareWithin(points: Point[], reach: Reach, budget: number): number {
  if (points.length === 0) return 0;
  let ok = 0;
  for (const p of points) {
    const d = reach(p.x, p.z);
    if (d !== null && d <= budget) ok++;
  }
  return ok / points.length;
}
