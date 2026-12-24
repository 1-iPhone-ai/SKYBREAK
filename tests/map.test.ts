import { beforeAll, describe, expect, it } from 'vitest';
import { PRACTICE_COURSE, buildIsland } from '../src/map/island';
import type { DestructibleDef, MapData, TowerDef, Zone } from '../src/map/types';
import { v3, type Vec3 } from '../src/shared/math';
import { BUILD, FLIGHT, MOVEMENT, SALVAGE, TOWER } from '../src/sim/tuning';
import type { ColliderDef } from '../src/sim/world/collider';
import { World } from '../src/sim/world/world';

const R = MOVEMENT.radius;
const STEP_UP = MOVEMENT.stepHeight;
const SWIM_FEET = -MOVEMENT.swimFloatDepth;
const TAN_MAX_WALK = Math.tan((MOVEMENT.maxWalkSlopeDeg * Math.PI) / 180);

const map = buildIsland();

interface Scene {
  /** Which way each tower has fallen; omitted towers are still standing. */
  fallen?: Partial<Record<number, 0 | 1>>;
  /** Destructibles that have collapsed into their rubble. */
  collapsed?: ReadonlySet<number>;
}

function buildWorld(scene: Scene = {}): World {
  const world = new World(map.terrain, map.waterLevel);
  for (const def of map.colliders) world.add(def);
  for (const d of map.destructibles) {
    const defs = scene.collapsed?.has(d.id) ? (d.rubble ?? []) : d.colliders;
    for (const def of defs) world.add(def, { kind: 'destructible', id: d.id });
  }
  for (const t of map.towers) {
    const way = scene.fallen?.[t.id];
    const defs = way === undefined ? [...t.standing, ...t.braces.map((b) => b.collider)] : t.falls[way].colliders;
    for (const def of defs) world.add(def, { kind: 'tower', id: t.id });
  }
  for (const n of map.salvageNodes) {
    const size = SALVAGE.nodeSize;
    world.add({
      shape: 'box', x: n.x, z: n.z, y0: n.y, y1: n.y + size.y, hx: size.x / 2, hz: size.z / 2, yaw: n.yaw,
      surface: 'metal', visual: 'invisible',
    });
  }
  return world;
}

/** Destructibles that fall once `broken` are destroyed, following `requires` chains. */
function collapseAfter(broken: readonly number[]): Set<number> {
  const down = new Set(broken);
  let changed = true;
  while (changed) {
    changed = false;
    for (const d of map.destructibles) {
      if (down.has(d.id) || !d.requires) continue;
      if (d.requires.ids.filter((id) => !down.has(id)).length < d.requires.min) {
        down.add(d.id);
        changed = true;
      }
    }
  }
  return down;
}

// ---------------------------------------------------------------------------
// A conservative walker: walking, stepping, mantling and dropping on a 1 m grid.
// ---------------------------------------------------------------------------

/** Rise per metre of the terrain right at (x, z). */
function steepness(world: World, x: number, z: number): number {
  const t = world.terrain;
  const e = 0.02;
  return Math.hypot(t.heightAt(x + e, z) - t.heightAt(x - e, z), t.heightAt(x, z + e) - t.heightAt(x, z - e)) / (2 * e);
}

/** Feet height after a horizontal move of `run` metres ending at (x, z), or null if blocked. */
function substep(world: World, x: number, z: number, y: number, run: number, swim: boolean): number | null {
  const ground = world.groundAt(x, z, y + STEP_UP, R);
  let next = ground.y;
  if (next < world.waterLevel - MOVEMENT.swimDepth) {
    if (!swim) return null;
    next = Math.max(next, SWIM_FEET);
  }
  const rise = next - y;
  if (rise > STEP_UP + 0.02) return null;
  // Terrain too steep to walk up, as the movement code judges it.
  if (!ground.collider && rise > TAN_MAX_WALK * run + 1e-3 && steepness(world, x, z) > TAN_MAX_WALK) return null;
  const feet = Math.max(next, y);
  if (world.overlapCylinder(x, z, feet + STEP_UP, feet + MOVEMENT.crouchHeight, R) !== null) return null;
  return next;
}

function walk(world: World, ax: number, az: number, y: number, bx: number, bz: number, swim: boolean): number | null {
  const length = Math.hypot(bx - ax, bz - az);
  const pieces = Math.max(1, Math.ceil(length / 0.34));
  let feet: number = y;
  for (let i = 1; i <= pieces; i++) {
    const t = i / pieces;
    const next = substep(world, ax + (bx - ax) * t, az + (bz - az) * t, feet, length / pieces, swim);
    if (next === null) return null;
    feet = next;
  }
  return feet;
}

function mantle(world: World, ax: number, az: number, y: number, bx: number, bz: number): number | null {
  const top = world.groundAt(bx, bz, y + MOVEMENT.mantleMaxHeight, R);
  const ledge = top.collider;
  if (!ledge || !ledge.climbable || top.y <= y + STEP_UP) return null;
  const clear = (x: number, z: number) =>
    world.overlapCylinder(x, z, top.y + 0.05, top.y + MOVEMENT.crouchHeight, R) === null;
  if (!clear(bx, bz) || !clear((ax + bx) / 2, (az + bz) / 2)) return null;
  const headroom = world.overlapCylinder(ax, az, y + STEP_UP, top.y + 0.9, R, (c) => c.id === ledge.id);
  return headroom === null ? top.y : null;
}

interface Reach {
  /** Whether some spot within `r` of (x, z) at about height y can be walked to and back. */
  has(x: number, y: number, z: number, r?: number, dy?: number): boolean;
}

function explore(
  world: World,
  start: Vec3,
  options: { swim?: boolean; allow?: (x: number, z: number) => boolean } = {},
): Reach {
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const preds: number[][] = [];
  const cells = new Map<number, number[]>();
  const key = (x: number, z: number) => (x + 512) * 1024 + (z + 512);
  const visit = (x: number, z: number, y: number): { id: number; fresh: boolean } => {
    let list = cells.get(key(x, z));
    if (!list) cells.set(key(x, z), (list = []));
    for (const id of list) if (Math.abs(ys[id]! - y) < 0.3) return { id, fresh: false };
    const id = ys.length;
    xs.push(x);
    ys.push(y);
    zs.push(z);
    preds.push([]);
    list.push(id);
    return { id, fresh: true };
  };

  const queue = [visit(Math.round(start.x), Math.round(start.z), start.y).id];
  for (let head = 0; head < queue.length; head++) {
    const from = queue[head]!;
    const x = xs[from]!;
    const y = ys[from]!;
    const z = zs[from]!;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nx = x + dx;
      const nz = z + dz;
      if (Math.abs(nx) > 300 || Math.abs(nz) > 300 || (options.allow && !options.allow(nx, nz))) continue;
      const feet = walk(world, x, z, y, nx, nz, options.swim ?? false) ?? mantle(world, x, z, y, nx, nz);
      if (feet === null) continue;
      const node = visit(nx, nz, feet);
      preds[node.id]!.push(from);
      if (node.fresh) queue.push(node.id);
    }
  }

  // Spots that can also walk back to the start.
  const returns = new Uint8Array(ys.length);
  returns[0] = 1;
  const back = [0];
  for (let head = 0; head < back.length; head++) {
    for (const p of preds[back[head]!]!) {
      if (returns[p]) continue;
      returns[p] = 1;
      back.push(p);
    }
  }

  return {
    has(x, y, z, r = 1.5, dy = 0.6) {
      for (let cx = Math.ceil(x - r); cx <= Math.floor(x + r); cx++) {
        for (let cz = Math.ceil(z - r); cz <= Math.floor(z + r); cz++) {
          if (Math.hypot(cx - x, cz - z) > r) continue;
          if (cells.get(key(cx, cz))?.some((id) => returns[id] && Math.abs(ys[id]! - y) <= dy)) return true;
        }
      }
      return false;
    },
  };
}

interface Place {
  name: string;
  x: number;
  y: number;
  z: number;
  /** How close counts as reached (solid objects need more room). */
  reach: number;
  dy: number;
}

function importantPlaces(data: MapData): Place[] {
  const at = (name: string, p: { x: number; y: number; z: number }, reach = 1.5, dy = 0.6): Place => ({
    name, x: p.x, y: p.y, z: p.z, reach, dy,
  });
  const p = data.practice;
  return [
    ...data.lootSpots.map((s, i) => at(`loot ${i} ${s.landmark ?? 'wild'} ${s.role}`, s)),
    ...data.caches.map((c, i) => at(`cache ${i}`, c)),
    ...data.salvageNodes.map((n) => at(`node ${n.id}`, n, 2, 1.2)),
    ...p.rack.map((r, i) => at(`rack ${i}`, r.pos)),
    ...p.switches.map((s) => at(`switch ${s.ruleset}`, s.pos)),
    at('practice spawn', p.spawn),
    at('rival spawn', p.rival.spawn),
    ...p.targets.flatMap((t, i) => [at(`target ${i} a`, t.a), at(`target ${i} b`, t.b)]),
    at('drill player', data.drill.playerSpawn),
    at('drill bot', data.drill.botSpawn),
  ];
}

const describePlace = (p: Place) => `${p.name} (${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)})`;

/** Problems with standing at an authored position: floating, buried or under water. */
function placementFaults(world: World, x: number, y: number, z: number, radius: number, height: number): string[] {
  const faults: string[] = [];
  const ground = world.groundAt(x, z, y + 0.3, 0.2).y;
  if (Math.abs(ground - y) > 0.12) faults.push(`floor is at ${ground.toFixed(2)}`);
  if (y < world.waterLevel + 0.5) faults.push('under water');
  const hit = world.overlapCylinder(x, z, y + STEP_UP, y + height, radius);
  if (hit !== null) faults.push(hit === 'terrain' ? 'inside terrain' : `inside ${hit.def.visual}`);
  return faults;
}

const inZone = (zone: Zone, x: number, y: number, z: number) =>
  x >= zone.minX && x <= zone.maxX && y >= zone.minY && y <= zone.maxY && z >= zone.minZ && z <= zone.maxZ;

const colliderIn = (zone: Zone, c: ColliderDef) =>
  c.x >= zone.minX && c.x <= zone.maxX && c.z >= zone.minZ && c.z <= zone.maxZ;

let standing: World;
beforeAll(() => {
  standing = buildWorld();
});

describe('island data', () => {
  it('is deterministic', () => {
    const again = buildIsland();
    const strip = ({ terrain: _terrain, ...rest }: MapData) => JSON.stringify(rest);
    expect(strip(again)).toBe(strip(map));
    for (let i = 0; i < 400; i++) {
      const x = ((i * 37) % 601) - 300;
      const z = ((i * 91) % 601) - 300;
      expect(again.terrain.heightAt(x, z)).toBe(map.terrain.heightAt(x, z));
    }
  });

  it('numbers destructibles, salvage nodes and towers from zero', () => {
    for (const list of [map.destructibles, map.salvageNodes, map.towers] as const) {
      expect(list.map((e) => e.id)).toEqual(list.map((_, i) => i));
    }
    for (const d of map.destructibles) {
      for (const id of d.requires?.ids ?? []) expect(map.destructibles[id]).toBeDefined();
      expect(d.colliders.length).toBeGreaterThan(0);
    }
  });

  it('is an island roughly 600 m across', () => {
    let minX = 0;
    let maxX = 0;
    let minZ = 0;
    let maxZ = 0;
    for (let a = -318; a <= 318; a += 2) {
      for (let b = -318; b <= 318; b += 2) {
        if (map.terrain.heightAt(a, b) <= map.waterLevel) continue;
        minX = Math.min(minX, a);
        maxX = Math.max(maxX, a);
        minZ = Math.min(minZ, b);
        maxZ = Math.max(maxZ, b);
      }
    }
    for (const span of [maxX - minX, maxZ - minZ]) {
      expect(span).toBeGreaterThan(540);
      expect(span).toBeLessThan(640);
    }
    // Sea all round, so nobody can walk to the edge of the world.
    for (let a = -320; a <= 320; a += 8) {
      for (const [x, z] of [[a, -318], [a, 318], [-318, a], [318, a]] as const) {
        expect(map.terrain.heightAt(x, z)).toBeLessThan(map.waterLevel);
      }
    }
  });
});

describe('placement', () => {
  it('rests every pickup, cache, rack item and switch on open floor', () => {
    const problems: string[] = [];
    const check = (name: string, p: { x: number; y: number; z: number }, radius: number, height: number) => {
      const faults = placementFaults(standing, p.x, p.y, p.z, radius, height);
      if (faults.length) problems.push(`${name} at (${p.x}, ${p.y.toFixed(2)}, ${p.z}): ${faults.join(', ')}`);
    };
    map.lootSpots.forEach((s, i) => check(`loot ${i} ${s.landmark}`, s, R, 1.4));
    map.caches.forEach((c, i) => check(`cache ${i}`, c, 0.6, 1.4));
    map.practice.rack.forEach((r, i) => check(`rack ${i}`, r.pos, 0.3, 1.4));
    map.practice.switches.forEach((s) => check(`switch ${s.ruleset}`, s.pos, R, MOVEMENT.standHeight));
    expect(problems).toEqual([]);
  });

  it('gives every spawn and target standing room', () => {
    const problems: string[] = [];
    const spawns: [string, Vec3][] = [
      ['practice', map.practice.spawn],
      ['rival', map.practice.rival.spawn],
      ['drill player', map.drill.playerSpawn],
      ['drill bot', map.drill.botSpawn],
      ...map.practice.targets.flatMap((t, i): [string, Vec3][] => [[`target ${i}a`, t.a], [`target ${i}b`, t.b]]),
    ];
    for (const [name, p] of spawns) {
      const faults = placementFaults(standing, p.x, p.y, p.z, R, MOVEMENT.standHeight);
      if (faults.length) problems.push(`${name}: ${faults.join(', ')}`);
    }
    // Targets sweep a clear line.
    for (const t of map.practice.targets) {
      for (let k = 0; k <= 10; k++) {
        const x = t.a.x + ((t.b.x - t.a.x) * k) / 10;
        const z = t.a.z + ((t.b.z - t.a.z) * k) / 10;
        expect(standing.overlapCylinder(x, z, t.a.y + STEP_UP, t.a.y + MOVEMENT.standHeight, R)).toBeNull();
      }
    }
    expect(problems).toEqual([]);
  });

  it('sits every salvage node on solid ground with nothing inside its box', () => {
    const bare = new World(map.terrain, map.waterLevel);
    for (const def of map.colliders) bare.add(def);
    for (const d of map.destructibles) for (const def of d.colliders) bare.add(def);
    for (const n of map.salvageNodes) {
      expect(Math.abs(bare.groundAt(n.x, n.z, n.y + 0.3, 0.2).y - n.y), `node ${n.id} floats`).toBeLessThan(0.15);
      expect(bare.overlapCylinder(n.x, n.z, n.y + 0.35, n.y + 1.1, 0.75), `node ${n.id} is buried`).toBeNull();
      expect(n.y).toBeGreaterThan(map.waterLevel + 0.5);
    }
  });

  it('keeps pickups, caches, nodes and spawns out of the protected tower hinges', () => {
    expect(map.protectedZones).toHaveLength(map.towers.length);
    for (const zone of map.protectedZones) {
      expect(zone.radius).toBe(TOWER.protectedRadius);
      for (const place of importantPlaces(map)) {
        expect(Math.hypot(place.x - zone.x, place.z - zone.z), describePlace(place)).toBeGreaterThan(zone.radius);
      }
    }
  });
});

describe('landmarks', () => {
  it('names the four landmarks and signs each one', () => {
    expect(map.landmarks.map((l) => l.name).sort()).toEqual([
      'Copper Quay', 'Mossbank Terraces', 'Splitwater Gorge', 'Sunspire Array',
    ]);
    const signs = map.decor.filter((d) => d.kind === 'sign').map((d) => d.text);
    for (const l of map.landmarks) expect(signs).toContain(l.name.toUpperCase());
  });

  it.each(map.landmarks.map((l) => [l.id, l] as const))('%s has weapons, healing, armour and ammunition', (id, l) => {
    const spots = map.lootSpots.filter((s) => s.landmark === id);
    const count = (role: string) => spots.filter((s) => s.role === role).length;
    expect(count('weapon')).toBeGreaterThanOrEqual(4);
    expect(count('heal')).toBeGreaterThanOrEqual(2);
    expect(count('armor')).toBeGreaterThanOrEqual(1);
    expect(count('ammo') + count('any')).toBeGreaterThanOrEqual(2);
    for (const s of spots) expect(Math.hypot(s.x - l.x, s.z - l.z)).toBeLessThan(l.radius * 1.2);
    // Two distinct weapon pickups, not two on the same crate.
    const weapons = spots.filter((s) => s.role === 'weapon');
    for (const [i, a] of weapons.entries()) {
      for (const b of weapons.slice(i + 1)) expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeGreaterThan(5);
    }
  });

  it('scatters pickups, caches and salvage between the landmarks', () => {
    expect(map.lootSpots.filter((s) => s.landmark === null).length).toBeGreaterThan(30);
    expect(map.caches.length).toBeGreaterThan(20);
    expect(map.salvageNodes.filter((n) => n.x < -105).length).toBeGreaterThanOrEqual(8);
  });

  it('shows several landmarks from the drop flight', () => {
    for (const heading of [0, 1, 2, 3]) {
      const a = (heading * Math.PI) / 4;
      const eye = v3(Math.cos(a) * (FLIGHT.length / 2), FLIGHT.altitude, Math.sin(a) * (FLIGHT.length / 2));
      const seen = map.landmarks.filter((l) =>
        standing.segmentClear(eye, v3(l.x, map.terrain.heightAt(l.x, l.z) + 25, l.z), 'sight'),
      );
      expect(seen.length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('wind towers', () => {
  const [gorgeMast, sunMast] = map.towers as [TowerDef, TowerDef];

  /** Walks a fall's path at standing height and reports the first fault. */
  function walkFall(tower: TowerDef, way: 0 | 1): { faults: string[]; heights: number[] } {
    const world = buildWorld({ fallen: { [tower.id]: way } });
    const path = tower.falls[way].path;
    const faults: string[] = [];
    const heights: number[] = [];
    let feet = world.groundAt(path[0]!.x, path[0]!.z, path[0]!.y + 0.3, R).y;
    for (let i = 0; i + 1 < path.length; i++) {
      const a = path[i]!;
      const b = path[i + 1]!;
      const pieces = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.1);
      for (let k = 1; k <= pieces; k++) {
        const x = a.x + ((b.x - a.x) * k) / pieces;
        const z = a.z + ((b.z - a.z) * k) / pieces;
        const ground = world.groundAt(x, z, feet + STEP_UP, R).y;
        if (Math.abs(ground - feet) > STEP_UP) faults.push(`step of ${(ground - feet).toFixed(2)} at ${x.toFixed(1)}, ${z.toFixed(1)}`);
        const blocked = world.overlapCylinder(x, z, ground + STEP_UP, ground + MOVEMENT.standHeight, R);
        if (blocked !== null) faults.push(`blocked at ${x.toFixed(1)}, ${z.toFixed(1)}`);
        if (faults.length) return { faults, heights };
        feet = ground;
        heights.push(ground);
      }
    }
    return { faults, heights };
  }

  it('marks two braces with distinct symbols at chest height on two sides of the mast', () => {
    const symbols = map.towers.flatMap((t) => t.braces.map((b) => b.symbol));
    expect(new Set(symbols).size).toBe(4);
    for (const t of map.towers) {
      const [a, b] = t.braces;
      for (const brace of t.braces) {
        const c = brace.collider;
        expect(c.y0).toBeLessThanOrEqual(t.base.y + 0.5);
        expect(c.y1).toBeGreaterThan(t.base.y + 1.6);
        // Exposed: a shooter can see it from outside the mast.
        const out = v3(c.x - 8, t.base.y + 1.6, c.z + Math.sign(c.z - t.base.z) * 3);
        const target = v3(c.x - 0.2, t.base.y + 1.5, c.z);
        const hit = standing.raycast(out, unit(out, target), 30, 'shots');
        expect(hit?.collider?.def.visual).toBe('brace');
      }
      expect(Math.hypot(a.collider.x - b.collider.x, a.collider.z - b.collider.z)).toBeGreaterThan(2);
    }
  });

  it.each([0, 1] as const)('Splitwater Mast falls into a walkable bridge across the gorge (%i)', (way) => {
    const { faults } = walkFall(gorgeMast, way);
    expect(faults).toEqual([]);
    const path = gorgeMast.falls[way].path;
    const ground = path.map((p) => map.terrain.heightAt(p.x, p.z));
    expect(Math.min(...ground)).toBeLessThan(map.waterLevel);
    // Both ends rest on the banks, within a step of the ground.
    for (const end of [path[0]!, path[path.length - 1]!]) {
      expect(Math.abs(end.y - map.terrain.heightAt(end.x, end.z))).toBeLessThanOrEqual(STEP_UP);
    }
    // Land continues past the far end.
    const last = path[path.length - 1]!;
    const beyond = { x: last.x + (last.x - path[0]!.x) * 0.15, z: last.z + (last.z - path[0]!.z) * 0.15 };
    expect(map.terrain.heightAt(beyond.x, beyond.z)).toBeGreaterThan(11);
  });

  it('gives the two bridges different landing ground', () => {
    const cover = gorgeMast.falls.map((fall) => {
      const end = fall.path[fall.path.length - 1]!;
      return map.colliders.filter((c) => c.visual === 'rock' && Math.hypot(c.x - end.x, c.z - end.z) < 9).length;
    });
    expect(cover[0]!).toBeGreaterThanOrEqual(3);
    expect(cover[1]!).toBeLessThan(cover[0]!);
  });

  it('Sunspire Mast can ramp onto the bunker roof', () => {
    const { faults, heights } = walkFall(sunMast, 0);
    expect(faults).toEqual([]);
    const roof = sunMast.falls[0].path.at(-1)!;
    expect(roof.y).toBeGreaterThanOrEqual(sunMast.base.y + 6);
    expect(heights.at(-1)).toBeCloseTo(roof.y, 1);
    // A lean, not a flat fall: the deck rises gently enough to run up.
    const rise = 90 - (sunMast.falls[0].angle * 180) / Math.PI;
    expect(rise).toBeGreaterThan(8);
    expect(rise).toBeLessThan(30);
  });

  it('Sunspire Mast can instead bridge the ravine', () => {
    const { faults } = walkFall(sunMast, 1);
    expect(faults).toEqual([]);
    const ground = sunMast.falls[1].path.map((p) => map.terrain.heightAt(p.x, p.z));
    expect(Math.min(...ground)).toBeLessThan(sunMast.base.y - 4);
    expect(ground.at(-1)!).toBeGreaterThan(sunMast.base.y - 0.5);
  });

  it.each([0, 1] as const)('leaves torn plates at each hinge that stop a shot from either side but not along the way (%i)', (way) => {
    for (const tower of map.towers) {
      const world = buildWorld({ fallen: { [tower.id]: way } });
      const [from, to] = tower.falls[way].path as [Vec3, Vec3];
      const length = Math.hypot(to.x - from.x, to.z - from.z);
      const along = v3((to.x - from.x) / length, 0, (to.z - from.z) / length);
      /** A point beside the hinge: `s` metres along the fall, `side` to one edge, at a crouched chest. */
      const at = (s: number, side: number) =>
        v3(tower.base.x + along.x * s + along.z * side, tower.base.y + 1.2, tower.base.z + along.z * s - along.x * side);
      for (const side of [-4, 4]) expect(world.segmentClear(at(0.3, side), at(0.3, 0), 'shots'), `${tower.name} ${side}`).toBe(false);
      expect(world.segmentClear(at(-2, 0), at(2, 0), 'shots'), tower.name).toBe(true);
    }
  });

  it('never lands on a permanent wall', () => {
    const world = new World(map.terrain, map.waterLevel);
    for (const def of map.colliders) world.add(def);
    const hits: string[] = [];
    for (const t of map.towers) {
      for (const way of [0, 1] as const) {
        for (const p of t.falls[way].path) {
          const hit = world.overlapCylinder(p.x, p.z, p.y + 0.3, p.y + MOVEMENT.standHeight, 1.2);
          if (hit && hit !== 'terrain') hits.push(`${t.name} ${way}: ${hit.def.visual} at ${hit.def.x}, ${hit.def.z}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('keeps each fallen span visible from both banks', () => {
    for (const way of [0, 1] as const) {
      const world = buildWorld({ fallen: { 0: way } });
      const mid = gorgeMast.falls[way].path[Math.floor(gorgeMast.falls[way].path.length / 2)]!;
      const target = v3(mid.x, mid.y + 0.9, mid.z);
      for (const bank of [v3(-27, 12, way === 0 ? -2 : -18), v3(24, 12, way === 0 ? -6 : -12)]) {
        const eye = v3(bank.x, bank.y + MOVEMENT.standView, bank.z);
        expect(world.segmentClear(eye, target, 'sight'), `fall ${way} from ${bank.x}`).toBe(true);
      }
    }
  });

  it('lifts to a perch and can be glided from onto the fallen span', () => {
    for (const t of map.towers) {
      const u = t.updraft;
      expect(u.radius).toBe(TOWER.updraftRadius);
      expect(u.y1 - u.y0).toBeGreaterThan(28);
      for (let y = u.y0 + STEP_UP; y < u.y1 - MOVEMENT.standHeight; y += 1.5) {
        expect(standing.overlapCylinder(u.x, u.z, y, y + MOVEMENT.standHeight, 0.8)).toBeNull();
      }
    }
    // From the top of the second lift the wingsuit reaches the first tower's span.
    const top = sunMast.updraft.y1 - gorgeMast.base.y;
    const span = gorgeMast.falls[0].path[Math.floor(gorgeMast.falls[0].path.length / 2)]!;
    const distance = Math.hypot(span.x - sunMast.updraft.x, span.z - sunMast.updraft.z);
    expect(distance).toBeGreaterThan(50);
    expect(distance).toBeLessThan(top * (MOVEMENT.glideSpeed / MOVEMENT.glideSink));
  });
});

function unit(a: Vec3, b: Vec3): Vec3 {
  const l = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  return v3((b.x - a.x) / l, (b.y - a.y) / l, (b.z - a.z) / l);
}

describe('routes', () => {
  const places = importantPlaces(map);
  const unreachable = (reach: Reach) => places.filter((p) => !reach.has(p.x, p.y, p.z, p.reach, p.dy)).map(describePlace);

  it('reaches everything on foot and back with both towers standing', () => {
    const reach = explore(standing, map.practice.spawn);
    expect(unreachable(reach)).toEqual([]);
    for (const t of map.towers) expect(reach.has(t.updraft.x, t.base.y, t.updraft.z), `${t.name} lift`).toBe(true);
  }, 120_000);

  it.each([0, 1] as const)('still reaches everything after every collapse, towers fallen way %i', (way) => {
    const collapsed = new Set(map.destructibles.map((d) => d.id));
    const world = buildWorld({ fallen: { 0: way, 1: way }, collapsed });
    // Loot under fresh rubble is dug out by the game, so only check the fixed places.
    const fixed = places.filter((p) => !p.name.startsWith('loot'));
    const reach = explore(world, map.practice.spawn);
    expect(fixed.filter((p) => !reach.has(p.x, p.y, p.z, Math.max(p.reach, 2.5), 1.2)).map(describePlace)).toEqual([]);
  }, 120_000);

  it('crosses the gorge by the dam crest, the gallery beneath it and the north arch', () => {
    const follow = (points: readonly [number, number, number][]) => {
      let feet = points[0]![1];
      for (let i = 0; i + 1 < points.length; i++) {
        const [ax, , az] = points[i]!;
        const [bx, by, bz] = points[i + 1]!;
        const next = walk(standing, ax, az, feet, bx, bz, false);
        expect(next, `blocked between ${ax},${az} and ${bx},${bz}`).not.toBeNull();
        expect(next!).toBeCloseTo(by, 0);
        feet = next!;
      }
    };
    follow([[-16, 12, 81], [-6, 12, 81], [18, 12, 81], [28, 12, 81]]);
    follow([
      [-16, 12, 106], [-3.7, 12, 106], [-3.7, 12, 104], [-3.7, 1, 85], [-3.7, 1, 83], [15.7, 1, 83],
      [15.7, 1, 85], [15.7, 12, 104], [15.7, 12, 106], [28, 12, 106],
    ]);
    follow([[-28, 12, -150], [-8, 12, -150], [12, 12, -150]]);
  });

  it('has a permanent way up to the bunker roof', () => {
    const feet = walk(standing, 87, -33.7, 12, 101.5, -33.7, false);
    expect(feet).toBeCloseTo(19, 0);
    expect(walk(standing, 102.7, -33.7, 19, 102.7, -39, false)).toBeCloseTo(19, 0);
  });

  it('lets swimmers climb out of the gorge', () => {
    for (const [x, z] of [[1, 20], [0, -80], [-4, -130], [0, 140]] as const) {
      expect(map.terrain.heightAt(x, z)).toBeLessThan(-MOVEMENT.swimDepth);
      const reach = explore(standing, v3(x, SWIM_FEET, z), {
        swim: true,
        allow: (px, pz) => Math.abs(px) < 60 && pz > -200 && pz < 200,
      });
      expect(reach.has(-28, 12, z, 14, 1.5) || reach.has(28, 12, z, 14, 1.5) || reach.has(-28, 12, -36, 14, 1.5)).toBe(true);
    }
  }, 60_000);

  it('gives the drill cover between spawns and a flank on each side', () => {
    const { playerSpawn: a, botSpawn: b, radius } = map.drill;
    const eye = (p: Vec3) => v3(p.x, p.y + MOVEMENT.standView, p.z);
    expect(standing.segmentClear(eye(a), eye(b), 'sight')).toBe(false);
    const cx = (a.x + b.x) / 2;
    const cz = (a.z + b.z) / 2;
    const inArena = (x: number, z: number) => Math.hypot(x - cx, z - cz) <= radius;
    for (const side of [-1, 1]) {
      // Block the middle so the only way past is round this side.
      const reach = explore(standing, a, {
        allow: (x, z) => inArena(x, z) && (Math.abs(z - cz) > 4 || (x - cx) * side > 7),
      });
      expect(reach.has(b.x, b.y, b.z), `flank ${side}`).toBe(true);
    }
  });
});

describe('practice course', () => {
  const p = map.practice;
  const floor = map.terrain.heightAt(-56, -10);
  const beam = () => map.colliders.find((c) => c.visual === 'beam' && c.y0 > floor + 1 && colliderIn(p.zones.beam, c))!;

  it('has a beam that a slide or crouch passes but a standing body does not', () => {
    const b = beam();
    expect(b.y0 - floor).toBeCloseTo(PRACTICE_COURSE.beamGap, 5);
    const fits = (height: number) => standing.overlapCylinder(b.x, b.z, floor, floor + height, R) === null;
    expect(fits(MOVEMENT.slideHeight)).toBe(true);
    expect(fits(MOVEMENT.crouchHeight)).toBe(true);
    expect(fits(MOVEMENT.standHeight)).toBe(false);
    // Room to stand again beyond it.
    const beyond = p.zones.beyondBeam;
    const x = (beyond.minX + beyond.maxX) / 2;
    expect(standing.overlapCylinder(x, b.z, floor + 0.05, floor + MOVEMENT.standHeight, R)).toBeNull();
  });

  it('has a mantle-high deck, a vault-high rail and a turbine to hide behind', () => {
    const deckTop = standing.groundAt(-44, -10, 20, R).y;
    expect(deckTop - floor).toBeCloseTo(PRACTICE_COURSE.deckHeight, 5);
    expect(deckTop - floor).toBeGreaterThan(MOVEMENT.vaultMaxHeight);
    expect(deckTop - floor).toBeLessThanOrEqual(MOVEMENT.mantleMaxHeight);
    const rail = map.colliders.find((c) => c.visual === 'rail' && colliderIn(p.zones.rail, c))!;
    expect(rail.y1 - deckTop).toBeCloseTo(PRACTICE_COURSE.railHeight, 5);
    expect(rail.y1 - deckTop).toBeLessThanOrEqual(MOVEMENT.vaultMaxHeight);
    expect(rail.hx * 2).toBeLessThanOrEqual(MOVEMENT.vaultMaxDepth);
    const turbine = map.colliders.find((c) => c.visual === 'turbine' && Math.abs(c.x + 30) < 0.1)!;
    expect(turbine.y1 - floor).toBeGreaterThan(MOVEMENT.standHeight);
    // Peeking past its south side shows a brace of the first mast.
    const brace = map.towers[0]!.braces[1].collider;
    const eye = v3(turbine.x, floor + MOVEMENT.standView, turbine.z + turbine.hz + 0.5);
    const hit = standing.raycast(eye, unit(eye, v3(brace.x, brace.y0 + 1.5, brace.z)), 30, 'shots');
    expect(hit?.collider?.def.visual).toBe('brace');
  });

  it('has a flat, unobstructed build area aligned to the build grid', () => {
    const z = p.zones.buildArea;
    expect(Math.abs(z.minX % BUILD.cell)).toBe(0);
    expect(Math.abs(z.minZ % BUILD.cell)).toBe(0);
    const top = standing.groundAt((z.minX + z.maxX) / 2, (z.minZ + z.maxZ) / 2, 20, R).y;
    for (let x = z.minX + 0.5; x < z.maxX; x += 0.5) {
      for (let pz = z.minZ + 0.5; pz < z.maxZ; pz += 0.5) {
        expect(standing.groundAt(x, pz, top + 0.3, 0.1).y).toBeCloseTo(top, 5);
        expect(standing.overlapCylinder(x, pz, top + 0.05, top + BUILD.level, 0.3)).toBeNull();
      }
    }
  });

  it('bounds the course with zones that contain what they name', () => {
    const { zones } = p;
    expect(inZone(zones.start, p.spawn.x, p.spawn.y, p.spawn.z)).toBe(true);
    for (const item of p.rack) expect(inZone(zones.start, item.pos.x, item.pos.y, item.pos.z)).toBe(true);
    for (const s of p.switches) expect(inZone(zones.start, s.pos.x, s.pos.y, s.pos.z)).toBe(true);
    expect(beam()).toBeDefined();
    const node = map.salvageNodes[p.salvageNodeId]!;
    expect(inZone(zones.deck, node.x, node.y, node.z)).toBe(true);
    expect(zones.buildArea.minX).toBeGreaterThanOrEqual(zones.deck.minX);
    expect(zones.buildArea.maxX).toBeLessThanOrEqual(zones.deck.maxX);
    expect(zones.beyondRail.maxX).toBeGreaterThan(zones.rail.maxX);
    const lift = map.towers[p.liftTower]!.updraft;
    expect(inZone(zones.lift, lift.x, lift.y0, lift.z)).toBe(true);
    for (const fall of map.towers[p.breakTower]!.falls) {
      for (const point of fall.path) expect(inZone(zones.span, point.x, point.y, point.z)).toBe(true);
    }
    expect(map.colliders.filter((c) => c.visual === 'rock' && colliderIn(zones.cover, c)).length).toBeGreaterThanOrEqual(3);
  });

  it('stocks the rack for every weapon and runs west to east', () => {
    const weapons = p.rack.flatMap((r) => (r.content.kind === 'weapon' && r.content.mag > 0 ? [r.content.id] : []));
    expect(weapons.sort()).toEqual(['carbine', 'longrifle', 'scattergun']);
    const ammo = p.rack.flatMap((r) => (r.content.kind === 'ammo' ? [r.content.ammo] : []));
    expect(ammo.sort()).toEqual(['light', 'rifle', 'shells']);
    const items = p.rack.flatMap((r) => (r.content.kind === 'consumable' ? [r.content.id] : []));
    expect(items.sort()).toEqual(['cell', 'mend']);
    expect(p.switches.map((s) => s.ruleset).sort()).toEqual(['build', 'zero']);
    expect(p.targets.filter((t) => t.speed > 0).length).toBeGreaterThanOrEqual(2);
    expect(-Math.sin(p.spawnYaw)).toBeCloseTo(1);
  });
});

describe('breakable structures', () => {
  const supportAt = (x: number, z: number): DestructibleDef =>
    map.destructibles.find(
      (d) => d.kind === 'support' && d.colliders.some((c) => Math.hypot(c.x - x, c.z - z) < 0.5),
    )!;

  it('collapses a warehouse bay when it loses support, opening a sight line and leaving cover', () => {
    // East end of the north-west warehouse.
    const north = supportAt(131.4, 146.6);
    const south = supportAt(131.4, 161.4);
    const inside = v3(128, 4.6, 156);
    const outside = v3(137, 4.6, 156);
    expect(standing.segmentClear(inside, outside, 'sight')).toBe(false);

    const one = collapseAfter([south.id]);
    const fallen = [...one].map((id) => map.destructibles[id]!);
    expect(fallen.filter((d) => d.kind === 'panel').length).toBeGreaterThanOrEqual(3);
    expect(fallen.some((d) => d.kind === 'roof')).toBe(false);
    expect(buildWorld({ collapsed: one }).segmentClear(inside, outside, 'sight')).toBe(true);

    const both = collapseAfter([north.id, south.id]);
    const roof = [...both].map((id) => map.destructibles[id]!).filter((d) => d.kind === 'roof');
    expect(roof).toHaveLength(1);
    const cover = roof[0]!.rubble!;
    expect(cover.length).toBeGreaterThan(0);
    for (const chunk of cover) {
      expect(chunk.y1 - 3).toBeGreaterThan(0.6);
      expect(chunk.y1 - 3).toBeLessThan(MOVEMENT.crouchHeight);
    }
  });

  it('makes every roof depend on something that can be shot out', () => {
    const roofs = map.destructibles.filter((d) => d.kind === 'roof');
    expect(roofs.length).toBeGreaterThanOrEqual(8);
    for (const roof of roofs) {
      expect(roof.requires, `roof ${roof.id}`).toBeDefined();
      const down = collapseAfter(roof.requires!.ids);
      expect(down.has(roof.id)).toBe(true);
    }
    for (const kind of ['panel', 'support', 'crate'] as const) {
      expect(map.destructibles.filter((d) => d.kind === kind).length).toBeGreaterThan(5);
    }
  });
});
