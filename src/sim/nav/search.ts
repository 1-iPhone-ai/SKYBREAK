/** Searches over a navigation layer: A*, a sealed-goal test and lazy distance fields. */
import { MOVEMENT, NAV } from '../tuning';
import {
  DIR_COL,
  DIR_ROW,
  EDGE_CROUCH,
  edgeLevel,
  edgeLink,
  LEVELS,
  LINK_MANTLE,
  LINK_SWIM,
  NODE_SWIM,
  NODE_WADE,
  OFFSET_SCALE,
  type NavLayer,
} from './layer';

export type CostFn = (x: number, z: number) => number;

const SWIM_FACTOR = MOVEMENT.runSpeed / MOVEMENT.swimSpeed;
const WADE_FACTOR = 1 / MOVEMENT.wadeSpeedScale;
const CROUCH_FACTOR = MOVEMENT.runSpeed / MOVEMENT.crouchSpeed;
const MANTLE_COST = MOVEMENT.runSpeed * MOVEMENT.mantleDuration;
const VAULT_COST = MOVEMENT.runSpeed * MOVEMENT.vaultDuration;
/** Stands in for the edge byte of a drop. */
const DROP = 0x100;

function fallDamage(height: number): number {
  const speed = Math.sqrt(2 * MOVEMENT.gravity * Math.max(0, height));
  return Math.max(0, speed - MOVEMENT.fallSafeSpeed) * MOVEMENT.fallDamagePerSpeed;
}

/**
 * Cost of moving from u into v (direction `d`), in metres of running: distance,
 * slow ground, climbing and fall damage.
 */
function moveCost(layer: NavLayer, u: number, v: number, d: number, edge: number): number {
  // v is in the neighbouring cell, so only the standing points' offsets vary.
  const dx = DIR_COL[d]! * NAV.cellSize + (layer.offX[v]! - layer.offX[u]!) / OFFSET_SCALE;
  const dz = DIR_ROW[d]! * NAV.cellSize + (layer.offZ[v]! - layer.offZ[u]!) / OFFSET_SCALE;
  let cost = Math.sqrt(dx * dx + dz * dz);
  if (edge === DROP) {
    cost += NAV.dropCost;
    if (!(layer.flags[v]! & NODE_SWIM)) cost += fallDamage(layer.y[u]! - layer.y[v]!) * NAV.fallDamageCost;
    return cost;
  }
  const link = edgeLink(edge);
  if (link === LINK_SWIM) cost *= SWIM_FACTOR;
  else if (layer.flags[v]! & NODE_WADE) cost *= WADE_FACTOR;
  if (edge & EDGE_CROUCH) cost *= CROUCH_FACTOR;
  if (link === LINK_MANTLE) cost += layer.y[v]! - layer.y[u]! > MOVEMENT.stepHeight ? MANTLE_COST : VAULT_COST;
  return cost;
}

/** Caller-provided cost for entering a node: never negative (NaN is ignored). */
function extraCost(layer: NavLayer, node: number, cost: CostFn | undefined): number {
  if (!cost) return 0;
  const c = cost(layer.nodeX(node), layer.nodeZ(node));
  return c > 0 ? c : 0;
}

const predNodes = new Int32Array(8 * LEVELS * 2);
const predEdges = new Uint16Array(8 * LEVELS * 2);
const predDirs = new Uint8Array(8 * LEVELS * 2);

/** Fills the scratch buffers with every node that has an edge into `v`; returns the count. */
function predecessors(layer: NavLayer, v: number): number {
  const n = layer.size;
  const cell = (v / LEVELS) | 0;
  const level = v - cell * LEVELS;
  const col = cell % n;
  const row = (cell / n) | 0;
  let count = 0;
  for (let d = 0; d < 8; d++) {
    const pc = col - DIR_COL[d]!;
    const pr = row - DIR_ROW[d]!;
    if (pc < 0 || pr < 0 || pc >= n || pr >= n) continue;
    const from = pr * n + pc;
    for (let l = 0; l < layer.count[from]!; l++) {
      const u = from * LEVELS + l;
      const e = layer.edges[u * 8 + d]!;
      if (e !== 0 && edgeLevel(e) === level) {
        predNodes[count] = u;
        predDirs[count] = d;
        predEdges[count++] = e;
      }
      if (d < 4 && layer.drops[u * 4 + d] === level + 1) {
        predNodes[count] = u;
        predDirs[count] = d;
        predEdges[count++] = DROP;
      }
    }
  }
  return count;
}

/**
 * Whether only a handful of nodes can reach `goal`, `start` not among them (a
 * sealed room, a pit): saves A* from flooding the map to learn the same.
 */
export function sealedOff(layer: NavLayer, goal: number, start: number, limit = 256): boolean {
  const seen = new Set([goal]);
  const queue = [goal];
  for (let i = 0; i < queue.length; i++) {
    const count = predecessors(layer, queue[i]!);
    for (let k = 0; k < count; k++) {
      const u = predNodes[k]!;
      if (seen.has(u)) continue;
      if (u === start) return false;
      seen.add(u);
      queue.push(u);
      if (queue.length >= limit) return false;
    }
  }
  return true;
}

class MinHeap {
  private ids = new Int32Array(1024);
  private keys = new Float64Array(1024);
  size = 0;

  clear(): void {
    this.size = 0;
  }

  push(id: number, key: number): void {
    if (this.size === this.ids.length) {
      const ids = new Int32Array(this.size * 2);
      const keys = new Float64Array(this.size * 2);
      ids.set(this.ids);
      keys.set(this.keys);
      this.ids = ids;
      this.keys = keys;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p]! <= key) break;
      this.ids[i] = this.ids[p]!;
      this.keys[i] = this.keys[p]!;
      i = p;
    }
    this.ids[i] = id;
    this.keys[i] = key;
  }

  pop(): number {
    const top = this.ids[0]!;
    const n = --this.size;
    const id = this.ids[n]!;
    const key = this.keys[n]!;
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && this.keys[c + 1]! < this.keys[c]!) c++;
      if (this.keys[c]! >= key) break;
      this.ids[i] = this.ids[c]!;
      this.keys[i] = this.keys[c]!;
      i = c;
    }
    this.ids[i] = id;
    this.keys[i] = key;
    return top;
  }
}

/** Reusable A* storage; generation stamps avoid clearing it between queries. */
export class AStar {
  private readonly g: Float32Array;
  readonly parent: Int32Array;
  /** Direction taken into each node (0-7), plus 8 for a drop. */
  readonly via: Uint8Array;
  private readonly extra: Float32Array;
  private readonly seen: Uint32Array;
  private readonly closed: Uint32Array;
  private gen = 0;
  private readonly heap = new MinHeap();
  private goalX = 0;
  private goalZ = 0;
  /** Nodes expanded by the last search. */
  expanded = 0;
  /** The expanded node nearest the goal (for partial routes). */
  closest = -1;

  constructor(nodes: number) {
    this.g = new Float32Array(nodes);
    this.parent = new Int32Array(nodes);
    this.via = new Uint8Array(nodes);
    this.extra = new Float32Array(nodes);
    this.seen = new Uint32Array(nodes);
    this.closed = new Uint32Array(nodes);
  }

  /** Searches from start to goal; true if the goal was reached within the budget. */
  run(layer: NavLayer, start: number, goal: number, maxNodes: number, cost?: CostFn): boolean {
    const gen = ++this.gen;
    const n = layer.size;
    this.goalX = layer.nodeX(goal);
    this.goalZ = layer.nodeZ(goal);
    this.heap.clear();
    this.expanded = 0;
    this.closest = start;
    let closestH = Infinity;
    this.seen[start] = gen;
    this.g[start] = 0;
    this.extra[start] = 0;
    this.parent[start] = -1;
    this.heap.push(start, this.heuristic(layer, start));
    while (this.heap.size > 0) {
      const u = this.heap.pop();
      if (this.closed[u] === gen) continue;
      this.closed[u] = gen;
      if (u === goal) return true;
      if (this.expanded >= maxNodes) return false;
      this.expanded++;
      const h = this.heuristic(layer, u);
      if (h < closestH) {
        closestH = h;
        this.closest = u;
      }
      const cell = (u / LEVELS) | 0;
      const col = cell % n;
      const row = (cell / n) | 0;
      for (let d = 0; d < 8; d++) {
        const nc = col + DIR_COL[d]!;
        const nr = row + DIR_ROW[d]!;
        if (nc < 0 || nr < 0 || nc >= n || nr >= n) continue;
        const base = (nr * n + nc) * LEVELS;
        const e = layer.edges[u * 8 + d]!;
        if (e !== 0) this.relax(layer, u, base + edgeLevel(e), d, e, cost);
        if (d < 4) {
          const drop = layer.drops[u * 4 + d]!;
          if (drop !== 0) this.relax(layer, u, base + drop - 1, d, DROP, cost);
        }
      }
    }
    return false;
  }

  private relax(layer: NavLayer, u: number, v: number, d: number, edge: number, cost: CostFn | undefined): void {
    const gen = this.gen;
    if (this.closed[v] === gen) return;
    if (this.seen[v] !== gen) {
      this.seen[v] = gen;
      this.g[v] = Infinity;
      this.extra[v] = extraCost(layer, v, cost);
    }
    const next = this.g[u]! + moveCost(layer, u, v, d, edge) + this.extra[v]!;
    if (!(next < this.g[v]!)) return;
    this.g[v] = next;
    this.parent[v] = u;
    this.via[v] = edge === DROP ? d | 8 : d;
    // Slightly favouring nodes near the goal breaks ties between equal routes.
    this.heap.push(v, next + this.heuristic(layer, v) * 1.001);
  }

  /** Octile distance to the goal. */
  private heuristic(layer: NavLayer, node: number): number {
    const dx = Math.abs(layer.nodeX(node) - this.goalX);
    const dz = Math.abs(layer.nodeZ(node) - this.goalZ);
    return dx > dz ? dx + (Math.SQRT2 - 1) * dz : dz + (Math.SQRT2 - 1) * dx;
  }
}

const BUCKET = 1.5;

/**
 * Distance to the nearest goal node from anywhere (Dijkstra over reversed
 * edges, so one-way drops and climbs count the right way). Expands only as far
 * as the queries need, using a bucket queue.
 */
export class DistanceField {
  /** One array per level, allocated when first used. */
  private readonly dist: (Float32Array | undefined)[] = new Array<Float32Array | undefined>(LEVELS);
  private readonly buckets: (number[] | undefined)[] = [];
  private cursor = 0;

  /** `inner` marks goal nodes surrounded by other goals, which never need expanding. */
  constructor(
    private readonly layer: NavLayer,
    goals: readonly number[],
    inner: (node: number) => boolean,
    private readonly cost?: CostFn,
  ) {
    for (const node of goals) {
      this.set(node, 0);
      if (!inner(node)) this.push(node, 0);
    }
  }

  /** Cost of the cheapest route from `node` to a goal, or Infinity. */
  distanceTo(node: number): number {
    while (this.cursor < this.buckets.length && this.get(node) >= this.cursor * BUCKET) this.expand(this.cursor++);
    return this.get(node);
  }

  private expand(b: number): void {
    const bucket = this.buckets[b];
    if (!bucket) return;
    while (bucket.length > 0) {
      const v = bucket.pop()!;
      const dv = this.get(v);
      if (dv < b * BUCKET) continue; // improved and settled earlier
      const enter = extraCost(this.layer, v, this.cost);
      const count = predecessors(this.layer, v);
      for (let k = 0; k < count; k++) {
        const u = predNodes[k]!;
        const d = Math.fround(dv + moveCost(this.layer, u, v, predDirs[k]!, predEdges[k]!) + enter);
        if (d < this.get(u)) {
          this.set(u, d);
          this.push(u, d);
        }
      }
    }
    this.buckets[b] = undefined;
  }

  private push(node: number, d: number): void {
    (this.buckets[Math.floor(d / BUCKET)] ??= []).push(node);
  }

  private get(node: number): number {
    const level = this.dist[node % LEVELS];
    return level ? level[(node / LEVELS) | 0]! : Infinity;
  }

  private set(node: number, d: number): void {
    const l = node % LEVELS;
    let level = this.dist[l];
    if (!level) level = this.dist[l] = new Float32Array(this.layer.cells).fill(Infinity);
    level[(node / LEVELS) | 0] = d;
  }
}
