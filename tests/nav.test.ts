import { describe, expect, it } from 'vitest';
import type { MapData } from '../src/map/types';
import { v3, type Vec3 } from '../src/shared/math';
import { Rng } from '../src/shared/rng';
import { NavGrid, type NavStep } from '../src/sim/nav/nav';
import type { Sim } from '../src/sim/sim';
import { MOVEMENT } from '../src/sim/tuning';
import type { ColliderDef, ColliderOwner } from '../src/sim/world/collider';
import { flatMap, makeSim, run, type FlatMapOptions } from './helpers';

const box = (x: number, z: number, y0: number, y1: number, hx: number, hz: number, extra: Partial<ColliderDef> = {}): ColliderDef => ({
  shape: 'box',
  x,
  z,
  y0,
  y1,
  hx,
  hz,
  surface: 'stone',
  visual: 'stone',
  ...extra,
});

/** A wall along x at depth z from x0 to x1. */
const wall = (x0: number, x1: number, z: number, height = 3): ColliderDef => box((x0 + x1) / 2, z, 0, height, (x1 - x0) / 2, 0.15);

const simOn = (opts: FlatMapOptions = {}): Sim => makeSim({ map: flatMap(opts) });

const route = (sim: Sim, from: Vec3, to: Vec3, opts = {}): NavStep[] => {
  const path = sim.nav.findPath(from, to, opts);
  expect(path, `path ${JSON.stringify(from)} -> ${JSON.stringify(to)}`).not.toBeNull();
  return path!;
};

const length = (from: Vec3, path: NavStep[]): number =>
  path.reduce((acc, s, i) => acc + Math.hypot(s.x - (path[i - 1] ?? from).x, s.z - (path[i - 1] ?? from).z), 0);

/**
 * Drives the real movement controller along a route the way a simple bot would:
 * head for each step, tapping jump on climbs. Fails unless the body arrives.
 */
function expectFollowable(sim: Sim, from: Vec3, path: NavStep[]): void {
  const body = sim.actors[0]!;
  sim.placeActor(body, from, 0);
  let i = 0;
  let climbed = false;
  for (let t = 0; t < 60 * 60 && i < path.length; t++) {
    const s = path[i]!;
    const dx = s.x - body.pos.x;
    const dz = s.z - body.pos.z;
    const d = Math.hypot(dx, dz);
    climbed ||= body.move === 'mantle';
    if (d < 0.2 && (body.move === 'swim' || (body.grounded && Math.abs(body.pos.y - s.y) < 0.6))) {
      i++;
      climbed = false;
      continue;
    }
    run(sim, 1, () => [
      {
        yaw: Math.atan2(-dx, -dz),
        moveY: Math.min(1, Math.max(0.35, d)),
        jumpPressed: s.link === 'mantle' && !climbed && t % 8 === 0,
        crouchHeld: s.crouch === true,
      },
    ]);
  }
  const stuck = `stuck at ${JSON.stringify(body.pos)} heading for step ${i}: ${JSON.stringify(path[i])}`;
  expect(i, stuck).toBe(path.length);
}

/** Where a straight segment of the path crosses the plane z = `z`, or null. */
function crossingAt(from: Vec3, path: NavStep[], z: number): number | null {
  let prev: Vec3 = from;
  for (const s of path) {
    if ((prev.z - z) * (s.z - z) <= 0 && prev.z !== s.z) return prev.x + ((s.x - prev.x) * (z - prev.z)) / (s.z - prev.z);
    prev = s;
  }
  return null;
}

/**
 * Independent check of walk steps against the collision world itself, in the
 * controller's order: nothing more than a step above the current footing may
 * touch the body, and footing then follows the ground.
 */
function expectClearWalk(sim: Sim, from: Vec3, path: NavStep[]): void {
  let prev: Vec3 = from;
  for (const s of path) {
    if (s.link === 'walk') {
      const n = Math.ceil(Math.hypot(s.x - prev.x, s.z - prev.z) / 0.1);
      let y = prev.y;
      for (let k = 1; k <= n; k++) {
        const x = prev.x + ((s.x - prev.x) * k) / n;
        const z = prev.z + ((s.z - prev.z) * k) / n;
        const hit = sim.world.overlapCylinder(x, z, y + MOVEMENT.stepHeight, y + MOVEMENT.crouchHeight, MOVEMENT.radius);
        expect(hit, `walk blocked at ${x.toFixed(2)},${z.toFixed(2)}`).toBeNull();
        y = sim.world.groundAt(x, z, y + MOVEMENT.stepHeight, MOVEMENT.radius).y;
      }
    }
    prev = s;
  }
}

describe('walking routes', () => {
  it('goes around a wall', () => {
    const sim = simOn({ colliders: [wall(-10, 10, 0)] });
    const from = v3(0, 0, 5);
    const path = route(sim, from, v3(0, 0, -5));
    expect(Math.abs(crossingAt(from, path, 0)!)).toBeGreaterThan(10.3);
    expect(path.every((s) => s.link === 'walk')).toBe(true);
    expect(length(from, path)).toBeGreaterThan(22);
    expect(length(from, path)).toBeLessThan(27);
    expect(path.at(-1)).toMatchObject({ x: 0, z: -5 });
    expectClearWalk(sim, from, path);
    expectFollowable(sim, from, path);
  });

  it.each([0, 0.4, 1.0, 1.3, 1.7, 2.0, 2.6])('finds a doorway centred at x = %s wherever the grid falls', (gap) => {
    const sim = simOn({ colliders: [wall(-20, gap - 0.6, 0), wall(gap + 0.6, 20, 0)] });
    const from = v3(-1, 0, 5);
    const path = route(sim, from, v3(-1, 0, -5));
    const x = crossingAt(from, path, 0)!;
    expect(Math.abs(x - gap)).toBeLessThan(0.6 - MOVEMENT.radius + 0.03);
    expectClearWalk(sim, from, path);
    expectFollowable(sim, from, path);
  });

  it('smooths open ground into a straight line', () => {
    const sim = simOn();
    const path = route(sim, v3(-30, 0, -20), v3(31, 0, 25));
    expect(path).toHaveLength(1);
    expect(path[0]).toMatchObject({ x: 31, z: 25, link: 'walk' });
  });

  it('climbs a ramp onto a raised platform', () => {
    const sim = simOn({
      colliders: [
        box(0, -10, 0, 3, 3, 3),
        { shape: 'ramp', x: 0, z: -3, y0: 0, y1: 3, hx: 1.5, hz: 4, yaw: Math.PI, thickness: 0.3, surface: 'wood', visual: 'wood' },
      ],
    });
    const from = v3(8, 0, -4);
    const path = route(sim, from, v3(0, 3, -10));
    expect(path.every((s) => s.link === 'walk')).toBe(true);
    expect(path.at(-1)!.y).toBeCloseTo(3, 1);
    expectClearWalk(sim, from, path);
    // The platform is 3 m up: only the ramp gets a walking body there.
    expectFollowable(sim, from, path);
    expect(sim.actors[0]!.pos.y).toBeCloseTo(3, 1);
  });

  it('walks through a low passage crouched', () => {
    // A corridor between long walls with a ceiling that only fits a crouched body.
    const sim = simOn({
      colliders: [box(-9.8, 0, 0, 3, 9, 1.5), box(9.8, 0, 0, 3, 9, 1.5), box(0, 0, 1.4, 1.7, 0.8, 1.5)],
    });
    const path = route(sim, v3(0, 0, 6), v3(0, 0, -6));
    expect(path.some((s) => s.crouch)).toBe(true);
    expect(length(v3(0, 0, 6), path)).toBeLessThan(13);
    expectFollowable(sim, v3(0, 0, 6), path);
  });

  it('avoids areas the caller makes expensive', () => {
    const sim = simOn();
    const from = v3(-20, 0, 0);
    const to = v3(20, 0, 0);
    const cost = (x: number, z: number) => (Math.hypot(x, z) < 8 ? 100 : 0);
    const path = route(sim, from, to, { cost });
    let prev: Vec3 = from;
    for (const s of path) {
      for (let k = 0; k <= 20; k++) {
        const x = prev.x + ((s.x - prev.x) * k) / 20;
        const z = prev.z + ((s.z - prev.z) * k) / 20;
        expect(Math.hypot(x, z)).toBeGreaterThan(7);
      }
      prev = s;
    }
    expect(length(from, path)).toBeLessThan(55);
  });
});

describe('climbing, vaulting and dropping', () => {
  it('mantles onto a 1.5 m deck', () => {
    const sim = simOn({ colliders: [box(0, -9, 0, 1.5, 3, 3)] });
    const path = route(sim, v3(0, 0, 0), v3(0, 1.5, -9));
    const up = path.find((s) => s.link === 'mantle')!;
    expect(up).toBeDefined();
    expect(up.vault).toBeUndefined();
    expect(up.y).toBeCloseTo(1.5);
    expect(path.at(-1)).toMatchObject({ x: 0, z: -9 });
    // The approach to the ledge is kept right before the climb.
    const approach = path[path.indexOf(up) - 1]!;
    expect(approach.y).toBeCloseTo(0);
    expect(Math.hypot(approach.x - up.x, approach.z - up.z)).toBeLessThan(2.5);
    expectFollowable(sim, v3(0, 0, 0), path);
    expect(sim.actors[0]!.pos.y).toBeCloseTo(1.5);
  });

  it('cannot mantle a ledge that is too high', () => {
    const sim = simOn({ colliders: [box(0, -9, 0, 2.8, 3, 3)] });
    expect(sim.nav.findPath(v3(0, 0, 0), v3(0, 2.8, -9))).toBeNull();
  });

  it('drops off a roof but cannot climb back up', () => {
    const sim = simOn({ colliders: [box(0, 0, 0, 3.5, 4, 4)] });
    const roof = v3(0, 3.5, 0);
    const down = route(sim, roof, v3(12, 0, 0));
    const drop = down.filter((s) => s.link === 'drop');
    expect(drop).toHaveLength(1);
    expect(drop[0]!.y).toBeCloseTo(0);
    expect(down.at(-1)).toMatchObject({ x: 12, z: 0, y: 0 });
    expect(sim.nav.findPath(v3(12, 0, 0), roof)).toBeNull();
    expectFollowable(sim, roof, down);
  });

  it('vaults a low rail instead of walking around it', () => {
    const sim = simOn({ colliders: [wall(-30, 30, 0, 1.0)] });
    const from = v3(0.3, 0, 4);
    const path = route(sim, from, v3(0.3, 0, -4));
    expect(path.some((s) => s.link === 'mantle' && s.vault)).toBe(true);
    expect(length(from, path)).toBeLessThan(10);
    expectFollowable(sim, from, path);
  });

  it('does not plan to stand on a low narrow block the controller would vault', () => {
    const sim = simOn({ colliders: [box(0, -6, 0, 1.0, 3, 0.45)] });
    expect(sim.nav.findPath(v3(0, 0, 0), v3(0, 1, -6))).toBeNull();
    // Deeper than a vault can clear, the same height is a ledge to climb onto.
    const deck = simOn({ colliders: [box(0, -6, 0, 1.0, 3, 1.2)] });
    const from = v3(0, 0, 0);
    const path = route(deck, from, v3(0, 1, -6));
    expectFollowable(deck, from, path);
    expect(deck.actors[0]!.pos.y).toBeCloseTo(1);
  });

  it('does not climb through a ceiling onto the roof above', () => {
    // A crate under a roof: the roof top is within mantle height of the crate top.
    const sim = simOn({ colliders: [box(0, -8, 0, 1.4, 2, 2), box(0, -8, 3.2, 3.5, 4, 4)] });
    expect(sim.nav.findPath(v3(0, 0, 0), v3(0, 3.5, -8))).toBeNull();
  });

  it('walks around a rail too tall to vault and too thin to stand on', () => {
    const sim = simOn({ colliders: [wall(-20, 20, 0, 1.6)] });
    const path = route(sim, v3(0, 0, 4), v3(0, 0, -4));
    expect(path.every((s) => s.link === 'walk')).toBe(true);
    expect(length(v3(0, 0, 4), path)).toBeGreaterThan(40);
  });
});

describe('water', () => {
  const channel = (bank: number, extra: Partial<MapData> = {}): Sim =>
    simOn({ height: (_x, z) => (Math.abs(z) < 8 ? -3 : bank), waterLevel: 0, extra });

  it('swims across a channel between low banks', () => {
    const sim = channel(0.4);
    const path = route(sim, v3(0, 0.4, 20), v3(0, 0.4, -20));
    expect(path.some((s) => s.link === 'swim')).toBe(true);
    expect(path.at(-1)!.z).toBe(-20);
    expect(length(v3(0, 0.4, 20), path)).toBeLessThan(45);
    // Swim steps give the height of the feet below the surface.
    expect(path.find((s) => s.link === 'swim' && s.z > -6 && s.z < 6)?.y ?? -MOVEMENT.swimFloatDepth).toBeCloseTo(
      -MOVEMENT.swimFloatDepth,
    );
    expectFollowable(sim, v3(0, 0.4, 20), path);
  });

  it('climbs out onto a bank up to 2 m above the water', () => {
    const sim = channel(1.6);
    const path = route(sim, v3(0, 1.6, 20), v3(0, 1.6, -20));
    const links = path.map((s) => s.link);
    expect(links).toContain('swim');
    expect(links).toContain('mantle');
    // Entering the water from a high bank is a drop or a swim, never a climb.
    expect(links.indexOf('mantle')).toBeGreaterThan(links.indexOf('swim'));
    expectFollowable(sim, v3(0, 1.6, 20), path);
  });

  it('cannot get out where the far bank is too high', () => {
    const sim = simOn({ height: (_x, z) => (z > 8 ? 1 : z > -8 ? -3 : 3), waterLevel: 0 });
    expect(sim.nav.findPath(v3(0, 1, 20), v3(0, 3, -20))).toBeNull();
    // Down into the water is still possible.
    expect(sim.nav.findPath(v3(0, 3, -20), v3(0, 1, 20))).not.toBeNull();
  });

  it('prefers a bridge to swimming, unless only permanent routes count and the bridge can go', () => {
    const sim = channel(0.6);
    const bridge = box(14, 0, 0.3, 0.6, 1.5, 9, { surface: 'wood', visual: 'walkway' });
    sim.world.add(bridge, { kind: 'tower', id: 0, part: 20 });
    const from = v3(14, 0.6, 14);
    const to = v3(14, 0.6, -14);
    const over = route(sim, from, to);
    expect(over.every((s) => s.link === 'walk')).toBe(true);
    const permanent = route(sim, from, to, { permanentOnly: true });
    expect(permanent.some((s) => s.link === 'swim')).toBe(true);
    // The same bridge as static geometry is a permanent crossing.
    const fixed = channel(0.6);
    fixed.world.add(bridge);
    expect(route(fixed, from, to, { permanentOnly: true }).every((s) => s.link === 'walk')).toBe(true);
  });
});

describe('cliffs', () => {
  it('keeps a running body on a ragged cliff top', () => {
    const edge = (z: number) => Math.abs((((z % 8) + 8) % 8) - 4);
    const sim = simOn({ height: (x, z) => (x > edge(z) ? 10 : -3), waterLevel: 0 });
    const rng = new Rng(5);
    const spot = () => {
      const z = rng.float(-25, 25);
      return sim.nav.nearest(v3(edge(z) + rng.float(0.5, 4), 10, z))!;
    };
    for (let k = 0; k < 12; k++) {
      const from = spot();
      const path = route(sim, from, spot());
      expectFollowable(sim, from, path);
      expect(sim.actors[0]!.pos.y).toBeCloseTo(10, 1);
    }
  });

  /** A 6 m drop from the north onto a shelf of the given width, with water beyond. */
  const shelf = (width: number): Sim =>
    simOn({ height: (_x, z) => (z >= 0 ? 10 : z >= -width ? 4 : -3), waterLevel: 0 });

  it('drops onto a shelf wide enough to land a running jump-off', () => {
    const sim = shelf(12);
    const path = route(sim, v3(0, 10, 10), v3(0, 4, -5));
    expect(path.some((s) => s.link === 'drop')).toBe(true);
    expectFollowable(sim, v3(0, 10, 10), path);
  });

  it('does not drop onto a shelf a runner would fly past', () => {
    expect(shelf(3).nav.findPath(v3(0, 10, 10), v3(0, 4, -2))).toBeNull();
  });
});

describe('unreachable places', () => {
  const sealed = [wall(-3, 3, -12), wall(-3, 3, -18), box(-3, -15, 0, 3, 0.15, 3), box(3, -15, 0, 3, 0.15, 3)];

  it('finds no path into a closed box', () => {
    const sim = simOn({ colliders: sealed });
    expect(sim.nav.findPath(v3(0, 0, 0), v3(0, 0, -15))).toBeNull();
    expect(sim.nav.findPath(v3(0, 0, -15), v3(0, 0, 0))).toBeNull();
    // Inside is fine.
    expect(sim.nav.findPath(v3(-1, 0, -14), v3(1, 0, -16))).not.toBeNull();
  });

  it('returns a partial route toward it when asked', () => {
    const sim = simOn({ colliders: sealed });
    const path = route(sim, v3(0, 0, 10), v3(0, 0, -15), { allowPartial: true });
    const end = path.at(-1)!;
    expect(Math.hypot(end.x, end.z + 15)).toBeLessThan(5.5);
  });

  it('gives up when the search budget is spent', () => {
    const sim = simOn({ colliders: [wall(-40, 40, 0)] });
    expect(sim.nav.findPath(v3(0, 0, 5), v3(0, 0, -5), { maxNodes: 50 })).toBeNull();
    expect(sim.nav.findPath(v3(0, 0, 5), v3(0, 0, -5))).not.toBeNull();
  });
});

describe('world changes', () => {
  const piece: ColliderOwner = { kind: 'piece', id: 1 };

  it('gets shorter when a wall is removed and longer when it returns', () => {
    const sim = simOn();
    const c = sim.world.add(wall(-12, 12, 0), piece);
    const from = v3(0, 0, 6);
    const to = v3(0, 0, -6);
    const blocked = length(from, route(sim, from, to));
    expect(blocked).toBeGreaterThan(25);
    sim.world.remove(c.id);
    expect(length(from, route(sim, from, to))).toBeCloseTo(12, 1);
    sim.world.add(wall(-12, 12, 0), piece);
    expect(length(from, route(sim, from, to))).toBeCloseTo(blocked, 3);
  });

  it('keeps an updated grid identical to a freshly built one', () => {
    const rng = new Rng(5);
    const sim = simOn({ colliders: [box(10, 10, 0, 1.4, 3, 3), wall(-15, -5, 4)] });
    sim.nav.refresh();
    const added: number[] = [];
    for (let i = 0; i < 60; i++) {
      if (added.length > 0 && rng.chance(0.3)) sim.world.remove(added.splice(rng.int(0, added.length - 1), 1)[0]!);
      else {
        const x = rng.float(-30, 30);
        const z = rng.float(-30, 30);
        const def = box(x, z, 0, rng.float(0.3, 3), rng.float(0.1, 3), rng.float(0.1, 3), { yaw: rng.float(0, 3) });
        added.push(sim.world.add(def, piece).id);
      }
      if (i % 7 === 0) sim.nav.refresh();
    }
    const fresh = new NavGrid(sim);
    const goal = { x: 3, z: -3, radius: 3 };
    const a = sim.nav.distanceField(goal);
    const b = fresh.distanceField(goal);
    let reached = 0;
    for (let x = -40; x <= 40; x += 1.3) {
      for (let z = -40; z <= 40; z += 1.7) {
        const d = a(x, z);
        expect(b(x, z)).toEqual(d);
        if (d !== null) reached++;
      }
    }
    expect(reached).toBeGreaterThan(1000);
  });

  it('reports when a planned route stops being possible', () => {
    const sim = simOn({ colliders: [box(0, -9, 0, 1.5, 3, 3)] });
    const from = v3(0, 0, 0);
    const path = route(sim, from, v3(0, 1.5, -9));
    expect(sim.nav.pathValid(from, path)).toBe(true);
    const c = sim.world.add(wall(-6, 6, -3), piece);
    expect(sim.nav.pathValid(from, path)).toBe(false);
    sim.world.remove(c.id);
    expect(sim.nav.pathValid(from, path)).toBe(true);
    // The deck itself disappearing is noticed as well.
    for (const k of [...sim.world.all()]) sim.world.remove(k.id);
    expect(sim.nav.pathValid(from, path)).toBe(false);
  });

  it('ignores player pieces for permanent routes', () => {
    const sim = simOn();
    sim.world.add(wall(-12, 12, 0), piece);
    const from = v3(0, 0, 6);
    const to = v3(0, 0, -6);
    expect(length(from, route(sim, from, to))).toBeGreaterThan(25);
    expect(length(from, route(sim, from, to, { permanentOnly: true }))).toBeCloseTo(12, 1);
    // A later static change reaches the permanent grid too.
    sim.world.add(wall(-12, 12, -3));
    expect(length(from, route(sim, from, to, { permanentOnly: true }))).toBeGreaterThan(25);
  });

  it('keeps the permanent grid in step with the world, so no backlog builds up', () => {
    const sim = simOn();
    const from = v3(0, 0, 6);
    const to = v3(0, 0, -6);
    route(sim, from, to);
    route(sim, from, to, { permanentOnly: true });
    sim.world.add(wall(-12, 12, 0));
    const before = sim.nav.stats.builds;
    // Asking for an ordinary route brings both grids up to date.
    route(sim, from, to);
    expect(sim.nav.stats.builds).toBe(before + 2);
    expect(length(from, route(sim, from, to, { permanentOnly: true }))).toBeGreaterThan(25);
    expect(sim.nav.stats.builds).toBe(before + 2);
  });
});

describe('distance fields', () => {
  it('measures open ground like a straight line, zero inside the goal', () => {
    const sim = simOn();
    const field = sim.nav.distanceField({ x: 0, z: 0, radius: 6 });
    expect(field(2, -3)).toBe(0);
    expect(field(30, 0)!).toBeGreaterThan(22);
    expect(field(30, 0)!).toBeLessThan(27);
    expect(field(-25, -25)!).toBeGreaterThan(Math.hypot(25, 25) - 7);
    expect(field(200, 0)).toBeNull();
  });

  it('respects one-way drops', () => {
    const sim = simOn({ colliders: [box(0, 0, 0, 4, 4, 4)] });
    // From the platform down to a goal on the ground.
    const ground = sim.nav.distanceField({ x: 15, z: 0, radius: 2 });
    expect(ground(0, 0, 4)!).toBeGreaterThan(10);
    // No way up to a goal on the platform.
    const top = sim.nav.distanceField({ x: 0, z: 0, radius: 3 });
    expect(top(0, 0, 4)).toBe(0);
    expect(top(15, 0)).toBeNull();
    // Inside the block there is nowhere to stand.
    expect(ground(0, 0)).toBeNull();
  });

  it('counts the detour around walls and unreachable rooms', () => {
    const sim = simOn({ colliders: [wall(-20, 20, 0), box(-30, 30, 0, 3, 3, 3)] });
    const field = sim.nav.distanceField({ x: 0, z: -10, radius: 2 });
    expect(field(0, 10)!).toBeGreaterThan(2 * Math.hypot(20, 10) - 5);
    expect(field(-30, 30)).toBeNull();
  });

  it('follows later world changes', () => {
    const sim = simOn();
    const field = sim.nav.distanceField({ x: 0, z: -10, radius: 2 });
    const open = field(0, 10)!;
    sim.world.add(wall(-20, 20, 0));
    expect(field(0, 10)!).toBeGreaterThan(open + 15);
  });
});

describe('spot queries', () => {
  const sim = simOn({ height: (x) => (x > 20 ? -4 : 0), waterLevel: -0.5, colliders: [box(0, 0, 0, 3, 3, 3)] });

  it('knows where someone can stand', () => {
    expect(sim.nav.isWalkable(8, 8)).toBe(true);
    expect(sim.nav.isWalkable(0, 0)).toBe(true); // on the roof
    expect(sim.nav.isWalkable(3.1, 0)).toBe(false); // against the wall
    expect(sim.nav.isWalkable(30, 0)).toBe(false); // open water
    expect(sim.nav.isWalkable(500, 0)).toBe(false); // off the map
  });

  it('finds the nearest walkable point', () => {
    expect(sim.nav.nearest(v3(8, 0, 8))).toMatchObject({ x: 8, y: 0, z: 8 });
    const beside = sim.nav.nearest(v3(2.9, 0, 0.5))!;
    expect(Math.abs(beside.x)).toBeGreaterThan(3.3);
    expect(beside.y).toBe(0);
    expect(sim.nav.nearest(v3(0, 3, 0))).toMatchObject({ y: 3 });
    expect(sim.nav.nearest(v3(21, -0.5, 0))).not.toBeNull();
    expect(sim.nav.nearest(v3(200, 0, 200))).toBeNull();
  });
});

describe('determinism and cost', () => {
  /** A 640 m island: houses with doors and roofs, ramps to decks, walls, crates and a channel. */
  function island(): MapData {
    const rng = new Rng(7);
    const height = (x: number, z: number) =>
      1.5 + 2.5 * Math.sin(x / 37) * Math.cos(z / 41) + 1.2 * Math.sin((x + z) / 17) + (Math.abs(x - 90) < 8 ? -6 : 0);
    const colliders: ColliderDef[] = [];
    for (let i = 0; i < 700; i++) {
      const x = rng.float(-300, 300);
      const z = rng.float(-300, 300);
      const y = height(x, z);
      const kind = rng.int(0, 3);
      if (kind === 0) {
        const w = rng.float(3, 6);
        colliders.push(
          box(x, z - w, y - 1, y + 3, w, 0.15),
          box(x - w, z, y - 1, y + 3, 0.15, w),
          box(x + w, z, y - 1, y + 3, 0.15, w),
          box(x - w / 2 - 0.6, z + w, y - 1, y + 3, w / 2 - 0.6, 0.15),
          box(x + w / 2 + 0.6, z + w, y - 1, y + 3, w / 2 - 0.6, 0.15),
          box(x, z, y + 3, y + 3.25, w, w),
        );
      } else if (kind === 1) {
        colliders.push(box(x, z, y - 1, y + 2.6, 3, 3), {
          shape: 'ramp', x, z: z + 5.6, y0: y, y1: y + 2.6, hx: 1.5, hz: 2.6, yaw: Math.PI, surface: 'wood', visual: 'wood',
        });
      } else if (kind === 2) {
        colliders.push(box(x, z, y - 1, y + rng.float(1, 4), rng.float(3, 10), 0.2, { yaw: rng.float(0, Math.PI) }));
      } else {
        for (let k = 0; k < 4; k++) {
          const cx = x + rng.float(-5, 5);
          const cz = z + rng.float(-5, 5);
          colliders.push(box(cx, cz, y - 0.5, y + rng.float(0.6, 1.2), rng.float(0.3, 1.2), rng.float(0.3, 1.2), { yaw: rng.float(0, 3) }));
        }
      }
    }
    return flatMap({ half: 320, height, waterLevel: 0, colliders });
  }

  const map = island();

  it('gives identical routes in identical worlds', () => {
    const a = makeSim({ map });
    const b = makeSim({ map });
    const from = v3(-100, 0, -80);
    const to = v3(60, 0, 40);
    const pa = a.nav.findPath(from, to);
    expect(pa).not.toBeNull();
    expect(b.nav.findPath(from, to)).toEqual(pa);
  });

  it('builds the island and answers queries within budget', () => {
    const sim = makeSim({ map });
    expect(sim.world.count).toBeGreaterThan(2000);
    let t = performance.now();
    sim.nav.refresh();
    // About 0.8 s alone; the margin covers the other suites running beside it.
    expect(performance.now() - t).toBeLessThan(5000);

    const rng = new Rng(3);
    const times: number[] = [];
    let found = 0;
    for (let i = 0; i < 100; i++) {
      const x = rng.float(-150, 150);
      const z = rng.float(-150, 150);
      const angle = rng.float(0, Math.PI * 2);
      const from = sim.nav.nearest(v3(x, sim.world.terrain.heightAt(x, z), z));
      const tx = x + Math.cos(angle) * 150;
      const tz = z + Math.sin(angle) * 150;
      const to = sim.nav.nearest(v3(tx, sim.world.terrain.heightAt(tx, tz), tz));
      if (!from || !to) continue;
      t = performance.now();
      const path = sim.nav.findPath(from, to);
      times.push(performance.now() - t);
      if (path) found++;
    }
    times.sort((p, q) => p - q);
    expect(found).toBeGreaterThan(times.length * 0.9);
    // Generous bounds (CI machines vary): typically ~1-2 ms median.
    expect(times[times.length >> 1]!).toBeLessThan(15);
    expect(sim.nav.stats.queries).toBe(times.length);
    expect(sim.nav.stats.expanded).toBeGreaterThan(0);

    // Placing a wall only updates its surroundings.
    t = performance.now();
    for (let i = 0; i < 20; i++) {
      sim.world.add(box(rng.float(-100, 100), rng.float(-100, 100), 0, 3, 2, 0.12), { kind: 'piece', id: i });
      sim.nav.refresh();
    }
    expect((performance.now() - t) / 20).toBeLessThan(25);
  });
});
