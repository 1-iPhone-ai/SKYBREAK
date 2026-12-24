/** Turning grid search results into routes: waypoints, string-pulling and re-validation. */
import type { Vec3 } from '../../shared/math';
import { MOVEMENT, NAV } from '../tuning';
import { takeoff } from './climb';
import { DIR_ROW, EDGE_CROUCH, EDGE_LANE, edgeLink, LEVELS, LINK_MANTLE, LINK_SWIM, NODE_SWIM, type NavLayer } from './layer';
import type { NavStep } from './nav';
import type { AStar, CostFn } from './search';

/** A route point; `water` marks a swimming spot, where `y` is the water surface. */
export interface Spot extends NavStep {
  water: boolean;
}

/** The floor (or water surface) under a position. */
export function spotAt(layer: NavLayer, x: number, z: number, y: number): Spot {
  const wl = layer.waterLevel;
  const floor = layer.probe.support(x, z, y + MOVEMENT.stepHeight);
  const water = floor < wl - MOVEMENT.swimDepth && y < wl + 0.5;
  return { x, y: water ? wl : floor, z, link: water ? 'swim' : 'walk', water };
}

export function nodeSpot(layer: NavLayer, node: number): Spot {
  const water = (layer.flags[node]! & NODE_SWIM) !== 0;
  return { x: layer.nodeX(node), y: layer.y[node]!, z: layer.nodeZ(node), link: water ? 'swim' : 'walk', water };
}

/** Where a swimmer's feet are at a water spot; the floor elsewhere. */
export function feet(layer: NavLayer, s: Spot): number {
  return s.water ? layer.waterLevel - MOVEMENT.swimFloatDepth : s.y;
}

/** Whether a body can walk or swim straight from a to b (sets probe.crouch and probe.endY). */
export function connects(layer: NavLayer, a: Spot, b: Spot): boolean {
  if (a.water || b.water) return layer.probe.swim(a.x, feet(layer, a), a.z, b.x, feet(layer, b), b.z);
  return layer.probe.walk(a.x, a.y, a.z, b.x, b.y, b.z);
}

/** The straight step from a to b, if clear. */
export function straightStep(layer: NavLayer, a: Spot, b: Spot): Spot | null {
  if (!connects(layer, a, b)) return null;
  const step: Spot = { ...b, y: b.water ? b.y : layer.probe.endY, link: a.water || b.water ? 'swim' : 'walk' };
  if (layer.probe.crouch) step.crouch = true;
  return step;
}

/**
 * The node a body at `pos` stands on, or heads for when `arriving`: the closest
 * one in reach that connects directly, else simply the closest. -1 if none.
 */
export function locate(layer: NavLayer, pos: Vec3, arriving: boolean): number {
  const here = spotAt(layer, pos.x, pos.z, pos.y);
  const refY = here.water ? layer.waterLevel : pos.y;
  const col = layer.lineOf(pos.x);
  const row = layer.lineOf(pos.z);
  const found: { node: number; d: number; dy: number }[] = [];
  for (let r = Math.max(0, row - 2); r <= Math.min(layer.size - 1, row + 2); r++) {
    for (let c = Math.max(0, col - 2); c <= Math.min(layer.size - 1, col + 2); c++) {
      const cell = r * layer.size + c;
      for (let l = 0; l < layer.count[cell]!; l++) {
        const node = cell * LEVELS + l;
        const d = Math.hypot(layer.nodeX(node) - pos.x, layer.nodeZ(node) - pos.z);
        found.push({ node, d, dy: Math.abs(layer.y[node]! - refY) });
      }
    }
  }
  // Height matters more than distance: the floor above is rarely the one meant.
  found.sort((a, b) => a.d + 2 * a.dy - (b.d + 2 * b.dy) || a.node - b.node);
  let tried = 0;
  for (const f of found) {
    if (tried >= 12 || f.dy > 2.5) continue;
    tried++;
    const node = nodeSpot(layer, f.node);
    if (arriving ? connects(layer, node, here) : connects(layer, here, node)) return f.node;
  }
  const close = found.find((f) => f.d <= 2.5 && f.dy <= 2.5) ?? found.find((f) => f.d <= 4);
  return close ? close.node : -1;
}

const LINKS: Record<number, NavStep['link']> = { [LINK_MANTLE]: 'mantle', [LINK_SWIM]: 'swim' };

/** Waypoints along the parents of a finished search, from start to end. */
export function trace(layer: NavLayer, search: AStar, start: number, end: number): Spot[] {
  const nodes = [end];
  for (let v = end; v !== start; v = search.parent[v]!) nodes.push(search.parent[v]!);
  nodes.reverse();
  const out = [nodeSpot(layer, start)];
  for (let i = 1; i < nodes.length; i++) {
    const u = nodes[i - 1]!;
    const v = nodes[i]!;
    const via = search.via[v]!;
    const d = via & 7;
    const to = nodeSpot(layer, v);
    if (via & 8) {
      to.link = 'drop';
      out.push(to);
      continue;
    }
    const e = layer.edges[u * 8 + d]!;
    to.link = LINKS[edgeLink(e)] ?? 'walk';
    const fromWater = (layer.flags[u]! & NODE_SWIM) !== 0;
    if (edgeLink(e) === LINK_MANTLE && !fromWater && to.y - layer.y[u]! <= MOVEMENT.stepHeight) to.vault = true;
    if (e & EDGE_CROUCH) to.crouch = true;
    if (e & EDGE_LANE) {
      // Sidestep, pass the gap, step back. Heights are what a body reaches there.
      const lane = layer.lanes.get(u * 4 + d) ?? 0;
      const sx = DIR_ROW[d] === 0 ? 0 : lane;
      const sz = DIR_ROW[d] === 0 ? lane : 0;
      const { probe } = layer;
      const from = nodeSpot(layer, u);
      probe.walk(from.x, from.y, from.z, from.x + sx, NaN, from.z + sz);
      const beside = { ...to, x: from.x + sx, y: probe.endY, z: from.z + sz };
      probe.walk(beside.x, beside.y, beside.z, to.x + sx, NaN, to.z + sz);
      out.push(beside, { ...to, x: to.x + sx, y: probe.endY, z: to.z + sz });
    }
    if (edgeLink(e) === LINK_MANTLE) pushTakeoff(layer, out, nodeSpot(layer, u), to);
    out.push(to);
  }
  return out;
}

/** The spot between `from` and a climb to jump from, when it is some way off. */
function pushTakeoff(layer: NavLayer, out: Spot[], from: Spot, to: Spot): void {
  const t = takeoff(layer, from.x, from.y, from.z, to.x, to.y, to.z, to.vault === true, from.water);
  if (t <= 0.1) return;
  const k = t / Math.hypot(to.x - from.x, to.z - from.z);
  const spot: Spot = { ...from, x: from.x + (to.x - from.x) * k, z: from.z + (to.z - from.z) * k };
  spot.link = from.water ? 'swim' : 'walk';
  out.push(spot);
}

/** Whether any point between a and b costs more than `peak`. */
function exceeds(cost: CostFn, a: Spot, b: Spot, peak: number): boolean {
  const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / NAV.cellSize);
  for (let k = 1; k < n; k++) {
    if (cost(a.x + ((b.x - a.x) * k) / n, a.z + ((b.z - a.z) * k) / n) > peak + 1e-6) return true;
  }
  return false;
}

/** The farthest index in (i, end] of the run that `clear` accepts, or i. */
function farthest(i: number, end: number, clear: (j: number) => boolean): number {
  if (end === i || clear(end)) return end;
  let lo = i;
  let hi = end - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (clear(mid)) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * String-pulls a route starting from `from`: runs of walking (or swimming)
 * points are replaced by straight lines where those are clear and no costlier.
 * Climbs, vaults and drops stay, as do the points they start from.
 */
export function smooth(layer: NavLayer, from: Spot, points: readonly Spot[], cost?: CostFn): NavStep[] {
  const out: NavStep[] = [];
  let anchor = from;
  let i = 0;
  while (i < points.length) {
    const first = points[i]!;
    let best = i;
    let crouch = first.crouch === true;
    if (first.link === 'walk' || first.link === 'swim') {
      let end = i;
      while (end + 1 < points.length && points[end + 1]!.link === first.link) end++;
      // A shortcut may not cost more than the worst point of what it replaces.
      const peaks: number[] = [];
      if (cost) for (let j = i; j <= end; j++) peaks.push(Math.max(peaks.at(-1) ?? 0, cost(points[j]!.x, points[j]!.z)));
      best = farthest(i, end, (j) => {
        const q = points[j]!;
        if (Math.hypot(q.x - anchor.x, q.z - anchor.z) > NAV.maxShortcut) return false;
        if (cost && exceeds(cost, anchor, q, peaks[j - i]!)) return false;
        return connects(layer, anchor, q);
      });
      if (best > i && connects(layer, anchor, points[best]!)) crouch = layer.probe.crouch;
    }
    const p = points[best]!;
    const step: NavStep = { x: p.x, y: feet(layer, p), z: p.z, link: p.link };
    if (crouch) step.crouch = true;
    if (p.vault) step.vault = true;
    out.push(step);
    anchor = p;
    i = best + 1;
  }
  return out;
}

/** A spot for an existing route step, keeping the step's own height. */
export function stepSpot(layer: NavLayer, s: NavStep): Spot {
  const deep = layer.waterLevel - MOVEMENT.swimDepth;
  const water = s.y <= deep + 0.01 && layer.terrain.heightAt(s.x, s.z) < deep;
  return { ...s, y: water ? layer.waterLevel : s.y, water };
}

/** Whether the move from `prev` to `step` is still possible in the current world. */
export function stepValid(layer: NavLayer, prev: Spot, step: NavStep): boolean {
  const probe = layer.probe;
  const next = stepSpot(layer, step);
  switch (step.link) {
    case 'walk':
    case 'swim':
      return connects(layer, prev, next);
    case 'drop':
      // The landing floor must still be there, too.
      return (
        probe.drop(prev.x, prev.y, prev.z, next.x, next.y, next.z) &&
        (next.water || probe.support(next.x, next.z, next.y + MOVEMENT.stepHeight) >= next.y - MOVEMENT.stepHeight)
      );
    case 'mantle':
      return takeoff(layer, prev.x, prev.y, prev.z, next.x, next.y, next.z, step.vault === true, prev.water) >= 0;
  }
}
