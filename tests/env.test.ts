import { describe, expect, it, vi } from 'vitest';
import type { DestructibleDef, SalvageNodeDef, TowerDef } from '../src/map/types';
import { dist, pitchFromDir, sub, v3, yawFromDir, type Vec3 } from '../src/shared/math';
import { cameraPose } from '../src/sim/combat/aim';
import { damageStage } from '../src/sim/env/environment';
import type { GameEvent } from '../src/sim/events';
import type { Sim } from '../src/sim/sim';
import { INVENTORY, MOVEMENT, SALVAGE, SIM_DT, TOWER } from '../src/sim/tuning';
import type { Actor, Ruleset } from '../src/sim/types';
import type { Collider, ColliderDef } from '../src/sim/world/collider';
import { flatMap, makeSim, run } from './helpers';

// ---------------------------------------------------------------------------
// Fixture: a tower on the south bank of a flooded gorge (z -8.5 to -19.5) that
// falls either north across it or east along the bank, plus a warehouse bay.
// ---------------------------------------------------------------------------

const box = (x: number, z: number, hx: number, hz: number, y0: number, y1: number, visual: ColliderDef['visual'] = 'metal'): ColliderDef => ({
  shape: 'box',
  x,
  z,
  hx,
  hz,
  y0,
  y1,
  surface: 'metal',
  visual,
});

interface TowerOptions {
  /** Top of the landed deck (its bottom stays on the banks). */
  deckTop?: number;
  deckBottom?: number;
}

function tower(opts: TowerOptions = {}): TowerDef {
  const top = opts.deckTop ?? 0.4;
  const bottom = opts.deckBottom ?? 0;
  const deck = (x: number, z: number, hx: number, hz: number) => box(x, z, hx, hz, bottom, top, 'walkway');
  return {
    id: 0,
    name: 'Gorge Tower',
    base: v3(0, 0, -4),
    height: 20,
    width: 1,
    updraft: { x: 3.5, z: -4, y0: 0, y1: 22, radius: TOWER.updraftRadius },
    standing: [box(0, -4, 0.5, 0.5, 0, 18, 'mast'), box(0, -4, 1.8, 1.8, 18, 18.4, 'deck')],
    braces: [
      { symbol: '▲', label: 'North brace', collider: box(-1.1, -4, 0.2, 0.3, 0.8, 1.8, 'brace') },
      { symbol: '●', label: 'East brace', collider: box(0, -2.9, 0.3, 0.2, 0.8, 1.8, 'brace') },
    ],
    falls: [
      {
        azimuth: 0,
        angle: Math.PI / 2,
        colliders: [deck(0, -15, 1.3, 11.5), box(-1.2, -15, 0.1, 11.5, top, top + 0.3), box(1.2, -15, 0.1, 11.5, top, top + 0.3)],
        footprint: [{ x: -1.6, z: -3 }, { x: 1.6, z: -3 }, { x: 1.6, z: -27 }, { x: -1.6, z: -27 }],
        path: [v3(0, top, -4), v3(0, top, -26)],
        hint: 'Spans the gorge but gives up the perch',
        name: 'North bridge',
      },
      {
        azimuth: -Math.PI / 2,
        angle: Math.PI / 2,
        colliders: [deck(11, -4, 11, 1.3)],
        footprint: [{ x: -1, z: -5.6 }, { x: 23, z: -5.6 }, { x: 23, z: -2.4 }, { x: -1, z: -2.4 }],
        path: [v3(0, top, -4), v3(22, top, -4)],
        hint: 'A covered run along the south bank',
        name: 'East walkway',
      },
    ],
  };
}

/** Supports 10 and 11 hold roof 12, which in turn holds the front wall 13. */
function warehouse(): DestructibleDef[] {
  return [
    { id: 10, kind: 'support', hp: 100, colliders: [box(20, 10, 0.3, 0.3, 0, 4)] },
    { id: 11, kind: 'support', hp: 100, colliders: [box(26, 10, 0.3, 0.3, 0, 4)] },
    {
      id: 12,
      kind: 'roof',
      hp: 300,
      colliders: [box(23, 10, 4, 3, 4, 4.3, 'roof')],
      requires: { ids: [10, 11], min: 2 },
      rubble: [box(23, 10, 1.5, 1, 0, 1, 'rubble')],
    },
    { id: 13, kind: 'wall', hp: 150, colliders: [box(23, 13, 3, 0.15, 0, 4, 'warehouse')], requires: { ids: [12], min: 1 } },
  ];
}

const NODES: SalvageNodeDef[] = [
  { id: 0, x: 10, y: 0, z: 6, yaw: 0 },
  { id: 1, x: -10, y: 0, z: 6, yaw: Math.PI / 2 },
];

interface Scenario {
  ruleset?: Ruleset;
  count?: number;
  towers?: TowerDef[];
  destructibles?: DestructibleDef[];
  nodes?: SalvageNodeDef[];
  colliders?: ColliderDef[];
}

function scenario(s: Scenario = {}): Sim {
  const map = flatMap({
    height: (_x, z) => (z < -8 && z > -20 ? -10 : 0),
    colliders: s.colliders,
    extra: { towers: s.towers ?? [tower()], destructibles: s.destructibles ?? warehouse(), salvageNodes: s.nodes ?? NODES },
  });
  return makeSim({ map, ruleset: s.ruleset ?? 'build', count: s.count ?? 1 });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const colliders = (sim: Sim, kind: Collider['owner']['kind'], id?: number): Collider[] =>
  [...sim.world.all()].filter((c) => c.owner.kind === kind && (id === undefined || c.owner.id === id));

const part = (sim: Sim, p: number): Collider => {
  const c = colliders(sim, 'tower', 0).find((x) => x.owner.part === p);
  if (!c) throw new Error(`no tower part ${p}`);
  return c;
};

/** Shoots a brace with `amount` damage (enough to break it by default). */
function shootBrace(sim: Sim, brace: 0 | 1, amount: number = TOWER.braceHp, by = 0): void {
  sim.damageCollider(part(sim, brace), amount, by, v3(0, 1.3, -4));
}

function destroy(sim: Sim, id: number, by = 0): void {
  const c = colliders(sim, 'destructible', id)[0]!;
  sim.damageCollider(c, 10_000, by, v3(c.def.x, 1, c.def.z));
}

/** Runs only the environment, so these tests do not depend on movement or combat. */
function advanceTicks(sim: Sim, ticks: number): void {
  for (let i = 0; i < ticks; i++) sim.env.step(SIM_DT);
}
const advance = (sim: Sim, seconds: number) => advanceTicks(sim, Math.round(seconds / SIM_DT));
const FALL_TICKS = Math.round((TOWER.warnTime + TOWER.fallTime) / SIM_DT);

function dropTower(sim: Sim, brace: 0 | 1 = 0): void {
  shootBrace(sim, brace);
  advanceTicks(sim, FALL_TICKS);
  expect(sim.env.towers[0]!.phase).toBe('fallen');
}

const ofType = <T extends GameEvent['type']>(events: GameEvent[], type: T) =>
  events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);

function airborne(sim: Sim, a: Actor, pos: Vec3): void {
  sim.placeActor(a, pos, 0);
  a.move = 'air';
  a.grounded = false;
}

/** Nothing solid intersects the actor's capsule. */
function isClear(sim: Sim, a: Actor): boolean {
  return sim.world.overlapCylinder(a.pos.x, a.pos.z, a.pos.y, a.pos.y + a.height, MOVEMENT.radius) === null;
}

/** Turns the actor until the crosshair (over-the-shoulder camera) rests on `target`. */
function aimAt(sim: Sim, a: Actor, target: Vec3): void {
  for (let i = 0; i < 12; i++) {
    const d = sub(target, cameraPose(sim.world, a).origin);
    a.yaw = yawFromDir(d.x, d.z);
    a.pitch = pitchFromDir(d);
  }
}

// ---------------------------------------------------------------------------

describe('registration', () => {
  it('adds tower, destructible and node colliders with their owners', () => {
    const sim = scenario();
    expect(colliders(sim, 'tower', 0).map((c) => c.owner.part).sort((a, b) => a! - b!)).toEqual([0, 1, 10, 11]);
    expect(colliders(sim, 'destructible')).toHaveLength(4);
    expect(sim.env.destructibles.get(12)).toMatchObject({ hp: 300, destroyed: false });
    const node = colliders(sim, 'node', 1)[0]!;
    expect(node.def.visual).toBe('invisible');
    // A 1.6 x 1.1 x 1.2 box, turned a quarter.
    expect([node.def.hx * 2, node.def.y1 - node.def.y0, node.def.hz * 2]).toEqual([SALVAGE.nodeSize.x, SALVAGE.nodeSize.y, SALVAGE.nodeSize.z]);
    expect(node.maxX - node.minX).toBeCloseTo(SALVAGE.nodeSize.z, 5);
    expect(sim.env.towers).toMatchObject([{ id: 0, phase: 'standing', braceHp: [TOWER.braceHp, TOWER.braceHp], direction: null, angle: 0 }]);
  });

  it('leaves out salvage nodes under zero build but keeps towers and destructibles', () => {
    const sim = scenario({ ruleset: 'zero' });
    expect(sim.env.nodes.size).toBe(0);
    expect(colliders(sim, 'node')).toHaveLength(0);
    expect(colliders(sim, 'destructible')).toHaveLength(4);
    destroy(sim, 10);
    advance(sim, 1.1);
    expect(sim.env.destructibles.get(12)!.destroyed).toBe(true);
    dropTower(sim);
    expect(sim.env.fallenPaths()).toHaveLength(1);
  });
});

describe('towerfall', () => {
  it('damages a brace, then commits on the breaking hit and falls after warning plus drop', () => {
    const sim = scenario();
    const state = sim.env.towers[0]!;
    shootBrace(sim, 0, TOWER.braceHp - 1);
    expect(state.phase).toBe('standing');
    expect(state.braceHp).toEqual([1, TOWER.braceHp]);
    expect(ofType(sim.takeEvents(), 'braceHit')).toMatchObject([{ tower: 0, brace: 0, by: 0 }]);

    shootBrace(sim, 0, 19);
    expect(state).toMatchObject({ phase: 'falling', direction: 0, brokenBy: 0, fallClock: 0 });
    expect(ofType(sim.takeEvents(), 'towerWarning')).toMatchObject([{ tower: 0, direction: 0, by: 0 }]);
    // The braces go at once; mast and perch hold during the warning.
    expect(colliders(sim, 'tower', 0).map((c) => c.owner.part).sort((a, b) => a! - b!)).toEqual([10, 11]);

    advance(sim, TOWER.warnTime - 0.1);
    expect(state.phase).toBe('falling');
    expect(state.angle).toBeGreaterThan(0);
    expect(state.angle).toBeLessThanOrEqual(TOWER.leanAngle);
    const creak = state.angle;
    advanceTicks(sim, FALL_TICKS - Math.round((TOWER.warnTime - 0.1) / SIM_DT) - 1);
    expect(state.phase).toBe('falling');
    expect(state.angle).toBeGreaterThan(creak * 5);
    expect(state.angle).toBeLessThan(Math.PI / 2);
    expect(ofType(sim.takeEvents(), 'towerFallen')).toHaveLength(0);

    advanceTicks(sim, 1);
    expect(state.phase).toBe('fallen');
    expect(state.angle).toBe(Math.PI / 2);
    expect(state.fallClock).toBeCloseTo(TOWER.warnTime + TOWER.fallTime, 5);
    advance(sim, 2);
    expect(ofType(sim.takeEvents(), 'towerFallen')).toMatchObject([{ tower: 0, direction: 0 }]);
  });

  it('commits exactly once when both braces are broken on the same tick, by processing order', () => {
    for (const [first, second] of [
      [0, 1],
      [1, 0],
    ] as const) {
      const sim = scenario({ count: 2 });
      shootBrace(sim, 0, TOWER.braceHp - 1);
      shootBrace(sim, 1, TOWER.braceHp - 1);
      // Both finishing shots were traced before either was applied.
      const targets = [part(sim, first), part(sim, second)];
      sim.takeEvents();
      sim.damageCollider(targets[0]!, 50, 0, v3());
      sim.damageCollider(targets[1]!, 50, 1, v3());
      const events = sim.takeEvents();
      expect(ofType(events, 'towerWarning')).toMatchObject([{ direction: first, by: 0 }]);
      expect(ofType(events, 'braceHit')).toHaveLength(1);
      expect(sim.env.towers[0]).toMatchObject({ phase: 'falling', direction: first, brokenBy: 0 });
      expect(sim.env.towers[0]!.braceHp[second]).toBe(1);
      advanceTicks(sim, FALL_TICKS);
      expect(sim.env.fallenPaths()[0]!.name).toBe(first === 0 ? 'North bridge' : 'East walkway');
    }
  });

  it('stops the lift at once and gives everyone it could drop a glide window', () => {
    const sim = scenario({ count: 4 });
    const [rider, sniper, glider, bystander] = sim.actors as [Actor, Actor, Actor, Actor];
    airborne(sim, rider, v3(3.5, 6, -4));
    sim.placeActor(sniper, v3(1.2, 18.4, -3), 0);
    airborne(sim, glider, v3(9, 7, -4));
    sim.placeActor(bystander, v3(6, 0, 0), 0);
    expect(sim.env.updraftAt(v3(3.5, 6, -4))).toBe(true);
    expect(sim.env.updraftAt(v3(3.5, 23, -4))).toBe(false);
    expect(sim.env.updraftAt(v3(8, 6, -4))).toBe(false);

    shootBrace(sim, 0);
    expect(sim.env.updraftAt(v3(3.5, 6, -4))).toBe(false);
    for (const a of [rider, sniper, glider]) expect(a.deployWindow).toBeGreaterThanOrEqual(TOWER.riderGrace);
    for (const a of [rider, sniper, glider]) expect(a.autoDeploy).toBe(true);
    expect(bystander.deployWindow).toBe(0);

    // The perch holds through the warning, then gives way with a fresh window.
    advance(sim, TOWER.warnTime - 0.5);
    expect(sim.world.groundAt(1.2, -3, 19, MOVEMENT.radius).y).toBeCloseTo(18.4);
    expect(sniper.grounded).toBe(true);
    sniper.deployWindow = 0;
    advance(sim, 0.5);
    expect(sim.world.groundAt(1.2, -3, 19, MOVEMENT.radius).y).toBe(0);
    expect(sniper).toMatchObject({ move: 'air', grounded: false, deployWindow: TOWER.riderGrace });
    expect(sniper.health).toBe(100);
  });

  it('warns players standing in the landing footprint for the whole fall', () => {
    const sim = scenario({ count: 2 });
    const [inside, outside] = sim.actors as [Actor, Actor];
    sim.placeActor(inside, v3(0, 0, -23), 0);
    sim.placeActor(outside, v3(6, 0, -23), 0);
    expect(sim.env.fallWarning(inside.pos)).toBeNull();
    shootBrace(sim, 0);
    expect(ofType(sim.takeEvents(), 'notice').map((e) => e.actor)).toEqual([inside.id]);
    expect(sim.env.fallWarning(inside.pos)).toMatchObject({ tower: 0, direction: 0 });
    expect(sim.env.fallWarning(inside.pos)!.timeLeft).toBeCloseTo(TOWER.warnTime + TOWER.fallTime, 5);
    expect(sim.env.fallWarning(outside.pos)).toBeNull();
    advance(sim, 3);
    expect(sim.env.fallWarning(inside.pos)!.timeLeft).toBeCloseTo(TOWER.fallTime, 5);
    advance(sim, TOWER.fallTime);
    expect(sim.env.fallWarning(inside.pos)).toBeNull();
  });

  it('settles into a walkable bridge that blocks sight and bullets and never breaks', () => {
    const sim = scenario();
    const through = (filter: 'sight' | 'shots') => sim.world.segmentClear(v3(0, 5, -14), v3(0, -4, -14), filter);
    expect(sim.world.groundAt(0, -14, 5, MOVEMENT.radius).y).toBe(-10);
    expect(through('sight')).toBe(true);
    expect(sim.env.fallenPaths()).toEqual([]);

    dropTower(sim, 0);
    expect(colliders(sim, 'tower', 0).map((c) => c.owner.part)).toEqual([20, 21, 22]);
    expect(through('sight')).toBe(false);
    expect(through('shots')).toBe(false);
    const [bridge] = sim.env.fallenPaths();
    expect(bridge).toMatchObject({ tower: 0, name: 'North bridge' });
    for (let z = -4; z >= -26; z -= 0.5) {
      const ground = sim.world.groundAt(0, z, 0.4 + MOVEMENT.stepHeight, MOVEMENT.radius);
      expect(ground.y).toBeCloseTo(0.4);
      expect(sim.world.overlapCylinder(0, z, ground.y, ground.y + MOVEMENT.standHeight, MOVEMENT.radius)).toBeNull();
    }

    const deck = part(sim, 20);
    sim.damageCollider(deck, 1e6, 0, v3(0, 0.4, -14));
    expect(sim.world.get(deck.id)).toBeDefined();
  });

  it('lifts someone caught in the landing spot onto the mast without harming them', () => {
    const sim = scenario({ count: 3, towers: [tower({ deckTop: 1.6 })] });
    const [under, beside, below] = sim.actors as [Actor, Actor, Actor];
    sim.placeActor(under, v3(0.2, 0, -23), 0);
    under.vel = v3(3, 0, 0);
    sim.placeActor(beside, v3(1.55, 0, -22), 0); // only grazed by the edge
    sim.placeActor(below, v3(0, -6.3, -14), 0); // swimming in the gorge under the span
    below.move = 'swim';
    below.grounded = false;
    const buried = sim.loot.add(v3(-0.5, 0, -24), { kind: 'salvage', count: 10 }, 'spawn');
    const sunk = sim.loot.add(v3(0, -10, -14), { kind: 'salvage', count: 10 }, 'spawn');
    sim.takeEvents();

    dropTower(sim, 0);
    // Loot under the mast comes up with it; loot far below the span stays put.
    expect(buried.pos).toEqual(v3(-0.5, 1.6, -24));
    expect(sunk.pos.y).toBe(-10);
    expect(under.pos.y).toBeCloseTo(1.6);
    expect(under.pos.x).toBeCloseTo(0.2);
    expect(under).toMatchObject({ move: 'ground', grounded: true, vel: v3(), health: 100 });
    expect(under.prevPos).toEqual(under.pos);
    // Barely touching: nudged clear rather than teleported on top.
    expect(beside.pos.y).toBe(0);
    expect(beside.pos.x).toBeGreaterThanOrEqual(1.3 + MOVEMENT.radius - 0.03);
    expect(dist(beside.pos, v3(1.55, 0, -22))).toBeLessThan(0.3);
    for (const a of [under, beside]) expect(isClear(sim, a)).toBe(true);
    expect(below.pos).toEqual(v3(0, -6.3, -14));
    expect(below.move).toBe('swim');
    expect(ofType(sim.takeEvents(), 'hit')).toHaveLength(0);
  });

  it('moves them beside the mast when there is no room on top, never through a wall', () => {
    const sim = scenario({
      towers: [tower({ deckTop: 1.6 })],
      // A canopy too low to stand on the mast under, and a wall east of the landing spot.
      colliders: [box(0, -23, 4, 2.5, 2.1, 2.3), box(2, -23, 0.1, 4, 0, 4)],
    });
    const a = sim.actor(0);
    sim.placeActor(a, v3(0.9, 0, -23), 0);
    dropTower(sim, 0);
    expect(a.pos.y).toBe(0);
    expect(a.pos.x).toBeLessThan(-1.3 - MOVEMENT.radius + 0.03);
    expect(isClear(sim, a)).toBe(true);
    expect(a).toMatchObject({ health: 100, grounded: true });
  });

  it('catches a glider flying into the landing mast and sets them down on it', () => {
    const sim = scenario({ towers: [tower({ deckTop: 1.6 })] });
    const a = sim.actor(0);
    airborne(sim, a, v3(0, 0.9, -23));
    a.move = 'glide';
    a.vel = v3(0, -6, -17);
    dropTower(sim, 0);
    expect(a.pos.y).toBeCloseTo(1.6);
    expect(a).toMatchObject({ move: 'ground', grounded: true, vel: v3(), health: 100 });
    expect(isClear(sim, a)).toBe(true);
  });

  it('asks the build system to clear player pieces in the path', () => {
    const sim = scenario();
    const def = sim.map.towers[0]!;
    const clear = vi.spyOn(sim.build, 'destroyOverlapping');
    shootBrace(sim, 1, TOWER.braceHp, 0);
    advanceTicks(sim, FALL_TICKS - 1);
    expect(clear).not.toHaveBeenCalled();
    advanceTicks(sim, 1);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledWith(def.falls[1].colliders, 0);
  });

  it('clears the real player pieces the mast lands on and leaves the others', () => {
    const sim = scenario();
    const a = sim.actor(0);
    sim.placeActor(a, v3(2, 0, -25), 0);
    a.inventory.salvage = 200;
    // Two walls along z = -24: one across the landing line (x 0..4), one beside it (x 4..8).
    const wall = (gx: number) => sim.build.placeAt(a, sim.build.placementAt(a, 'wall', gx, -6, 'x', 0));
    const inPath = wall(0);
    const aside = wall(1);
    expect(inPath).not.toBeNull();
    expect(aside).not.toBeNull();
    sim.takeEvents();
    dropTower(sim, 0);
    expect([...sim.build.pieces.keys()]).toEqual([aside!.id]);
    expect(ofType(sim.takeEvents(), 'pieceDestroyed')).toMatchObject([{ pieceId: inPath!.id, by: 0 }]);
  });

  it('smashes map structures and nodes that would block the walkway, and only those', () => {
    const crate = (id: number, x: number, z: number, height: number, rubble?: number): DestructibleDef => ({
      id,
      kind: 'crate',
      hp: 50,
      colliders: [box(x, z, 0.5, 0.5, 0, height, 'crate')],
      rubble: rubble === undefined ? [] : [box(x, z, 0.4, 0.4, 0, rubble, 'rubble')],
    });
    const sim = scenario({
      destructibles: [crate(1, 0, -6, 1.2, 0.3), crate(2, 0, -23, 1.2, 1), crate(3, 0.5, -21, 0.35), crate(4, 3, -6, 1.2)],
      nodes: [{ id: 7, x: 0, y: 0, z: -25, yaw: 0 }, NODES[0]!],
    });
    dropTower(sim, 0);
    const destroyed = [1, 2, 3, 4].map((id) => sim.env.destructibles.get(id)!.destroyed);
    expect(destroyed).toEqual([true, true, false, false]);
    expect(sim.env.nodes.get(7)!.destroyed).toBe(true);
    expect(sim.env.nodes.get(0)!.destroyed).toBe(false);
    expect(colliders(sim, 'node', 7)).toHaveLength(0);
    // Low rubble stays as scenery; rubble that would clutter the deck is left out.
    const rubble = [...sim.world.all()].filter((c) => c.def.visual === 'rubble');
    expect(rubble.map((c) => c.def.y1)).toEqual([0.3]);
  });

  it('rests a sloped bridge against a rooftop without smashing the roof it leads to', () => {
    const def = tower();
    // A ramp that climbs from the hinge to a 3 m roof across the gorge.
    def.falls[0].colliders = [
      { shape: 'ramp', x: 0, z: -14.5, hx: 1.3, hz: 10.5, yaw: Math.PI, y0: 0.2, y1: 3.1, thickness: 0.3, surface: 'metal', visual: 'walkway' },
    ];
    def.falls[0].path = [v3(0, 0.2, -4), v3(0, 3.1, -25)];
    const sim = scenario({
      towers: [def],
      destructibles: [
        { id: 1, kind: 'roof', hp: 100, colliders: [box(0, -27, 3, 3, 2.8, 3.1, 'roof')] },
        { id: 2, kind: 'wall', hp: 100, colliders: [box(0, -24.5, 3, 0.15, 3.1, 4.3, 'warehouse')] }, // parapet in the way
      ],
    });
    dropTower(sim, 0);
    expect(sim.env.destructibles.get(1)!.destroyed).toBe(false);
    expect(sim.env.destructibles.get(2)!.destroyed).toBe(true);
    // Walk from the hinge over the water onto the roof: always climbing, always room to stand.
    let height = 0.2;
    for (let z = -4; z >= -28; z -= 0.25) {
      const ground = sim.world.groundAt(0, z, height + MOVEMENT.stepHeight, MOVEMENT.radius);
      expect(ground.y).toBeGreaterThanOrEqual(height - 0.01);
      height = ground.y;
      expect(sim.world.overlapCylinder(0, z, height + MOVEMENT.stepHeight, height + MOVEMENT.standHeight, MOVEMENT.radius)).toBeNull();
    }
    expect(height).toBeCloseTo(3.1);
  });

  it('is driven by the sim step', () => {
    const sim = scenario();
    shootBrace(sim, 0);
    run(sim, FALL_TICKS);
    expect(sim.env.towers[0]!.phase).toBe('fallen');
    expect(sim.world.groundAt(0, -14, 1, MOVEMENT.radius).y).toBeCloseTo(0.4);
  });
});

describe('destructible structures', () => {
  it('advances discrete damage states and bumps the version only when they change', () => {
    const sim = scenario();
    const roof = colliders(sim, 'destructible', 12)[0]!;
    const hit = () => sim.damageCollider(roof, 60, 0, v3(23, 4, 10));
    const versions: number[] = [];
    const stages: number[] = [];
    const before = sim.env.version;
    for (let i = 0; i < 4; i++) {
      hit();
      versions.push(sim.env.version - before);
      stages.push(damageStage(sim.env.destructibles.get(12)!.hp, 300));
    }
    expect(stages).toEqual([0, 1, 1, 2]); // 240, 180, 120, 60 of 300
    expect(versions).toEqual([0, 1, 1, 2]);
    expect(ofType(sim.takeEvents(), 'destructibleDamage')).toHaveLength(4);
    hit();
    expect(sim.env.destructibles.get(12)).toMatchObject({ hp: 0, destroyed: true, colliderIds: [] });
    hit(); // a late pellet on the removed collider changes nothing
    expect(ofType(sim.takeEvents(), 'destructibleDestroyed')).toMatchObject([{ id: 12, by: 0, collapse: false }]);
  });

  it('collapses the bay when a support goes, opening a sight line and leaving cover', () => {
    const sim = scenario();
    const intoBay = () => sim.world.segmentClear(v3(23, 2, 20), v3(23, 2, 11), 'sight');
    const lowLine = () => sim.world.segmentClear(v3(23, 0.5, 20), v3(23, 0.5, 5), 'shots');
    const state = (id: number) => sim.env.destructibles.get(id)!;
    expect(intoBay()).toBe(false);
    expect(lowLine()).toBe(false);

    destroy(sim, 10);
    expect(state(12).destroyed).toBe(false);
    advance(sim, 0.45);
    expect(state(12).destroyed).toBe(false);
    advance(sim, 0.1);
    expect(state(12).destroyed).toBe(true);
    expect(state(13).destroyed).toBe(false);
    advance(sim, 0.5);
    expect(state(13).destroyed).toBe(true);
    expect(state(11).destroyed).toBe(false);

    const broken = ofType(sim.takeEvents(), 'destructibleDestroyed');
    expect(broken.map((e) => [e.id, e.collapse, e.by])).toEqual([
      [10, false, 0],
      [12, true, 0],
      [13, true, 0],
    ]);
    expect(intoBay()).toBe(true);
    // The roof left a chest-high heap that stops bullets and can be hidden behind.
    expect(lowLine()).toBe(false);
    const heap = [...sim.world.all()].find((c) => c.def.visual === 'rubble')!;
    expect(heap.owner).toEqual({ kind: 'static', id: 0 });
  });

  it('keeps a structure up while enough supports survive', () => {
    const sim = scenario({
      destructibles: [
        { id: 1, kind: 'support', hp: 10, colliders: [box(0, 20, 0.3, 0.3, 0, 3)] },
        { id: 2, kind: 'support', hp: 10, colliders: [box(4, 20, 0.3, 0.3, 0, 3)] },
        { id: 3, kind: 'roof', hp: 10, colliders: [box(2, 20, 3, 2, 3, 3.3)], requires: { ids: [1, 2], min: 1 } },
      ],
    });
    destroy(sim, 1);
    advance(sim, 2);
    expect(sim.env.destructibles.get(3)!.destroyed).toBe(false);
    destroy(sim, 2);
    advance(sim, 1);
    expect(sim.env.destructibles.get(3)!.destroyed).toBe(true);
  });

  it('moves anyone caught in the falling rubble without harming them', () => {
    const sim = scenario({ count: 2 });
    const [under, onRoof] = sim.actors as [Actor, Actor];
    sim.placeActor(under, v3(23.5, 0, 10.5), 0);
    sim.placeActor(onRoof, v3(21, 4.3, 9), 0);
    destroy(sim, 11);
    advance(sim, 0.6);
    expect(isClear(sim, under)).toBe(true);
    expect(under.health).toBe(100);
    expect(dist(under.pos, v3(23.5, 0, 10.5))).toBeLessThan(3);
    // Whoever was on the roof is left to movement, which drops them.
    expect(onRoof.pos).toEqual(v3(21, 4.3, 9));
  });
});

describe('salvage nodes', () => {
  it('pays out per pick hit and is used up after six', () => {
    const sim = scenario();
    const a = sim.actor(0);
    const node = colliders(sim, 'node', 0)[0]!;
    sim.damageCollider(node, 500, 0, v3(10, 0.5, 6)); // bullets do not harvest
    expect(sim.env.nodes.get(0)).toMatchObject({ hits: 0, destroyed: false });
    expect(a.inventory.salvage).toBe(0);

    for (let i = 1; i <= SALVAGE.nodeHits; i++) {
      sim.env.meleeHit(node, a);
      expect(a.inventory.salvage).toBe(i * SALVAGE.perHit);
    }
    expect(SALVAGE.nodeHits).toBe(6);
    expect(sim.env.nodes.get(0)).toMatchObject({ hits: 6, destroyed: true });
    expect(sim.world.get(node.id)).toBeUndefined();
    const harvests = ofType(sim.takeEvents(), 'harvest');
    expect(harvests).toHaveLength(6);
    expect(harvests[0]).toMatchObject({ actor: 0, amount: SALVAGE.perHit });
    sim.env.meleeHit(node, a);
    expect(a.inventory.salvage).toBe(6 * SALVAGE.perHit);
  });

  it('caps what the pockets hold and ignores other colliders', () => {
    const sim = scenario();
    const a = sim.actor(0);
    a.inventory.salvage = INVENTORY.salvageMax - 5;
    sim.env.meleeHit(colliders(sim, 'node', 0)[0]!, a);
    expect(a.inventory.salvage).toBe(INVENTORY.salvageMax);
    expect(ofType(sim.takeEvents(), 'harvest')[0]!.amount).toBe(5);
    a.inventory.salvage = 0;
    sim.env.meleeHit(colliders(sim, 'destructible', 10)[0]!, a);
    expect(a.inventory.salvage).toBe(0);
    expect(sim.env.destructibles.get(10)!.hp).toBe(100);
  });
});

describe('brace aiming', () => {
  it('identifies the brace under the crosshair and describes the collapse', () => {
    const sim = scenario();
    const a = sim.actor(0);
    sim.placeActor(a, v3(0, 0, 4), 0);
    aimAt(sim, a, v3(0, 1.3, -2.9));
    expect(sim.env.aimedBrace(a)).toEqual({ tower: 0, brace: 1 });
    sim.placeActor(a, v3(-9, 0, -4), 0);
    aimAt(sim, a, v3(-1.1, 1.3, -4));
    expect(sim.env.aimedBrace(a)).toEqual({ tower: 0, brace: 0 });

    const info = sim.env.braceInfo(0, 0)!;
    expect(info).toMatchObject({ symbol: '▲', label: 'North brace', name: 'North bridge' });
    expect(info.hint).toMatch(/gorge/);
    expect(info.footprint).toHaveLength(4);
    expect(info.pos).toEqual(v3(-1.1, 1.3, -4));
    expect(sim.env.braceInfo(9, 0)).toBeNull();

    aimAt(sim, a, v3(-1.1, 6, -4)); // above the brace
    expect(sim.env.aimedBrace(a)).toBeNull();
    aimAt(sim, a, v3(-1.1, 1.3, -4));
    sim.world.add(box(-4, -4, 0.2, 1.5, 0, 3));
    expect(sim.env.aimedBrace(a)).toBeNull();
  });

  it('reports the lift and perch only while the tower stands', () => {
    const sim = scenario();
    expect(sim.env.liftInfo()).toEqual([
      { tower: 0, name: 'Gorge Tower', phase: 'standing', updraft: sim.map.towers[0]!.updraft, perch: v3(0, 18.4, -4) },
    ]);
    const a = sim.actor(0);
    sim.placeActor(a, v3(0, 0, 4), 0);
    aimAt(sim, a, v3(0, 1.3, -2.9));
    shootBrace(sim, 0);
    expect(sim.env.aimedBrace(a)).toBeNull();
    expect(sim.env.liftInfo()).toMatchObject([{ phase: 'falling', updraft: null, perch: null }]);
  });
});

describe('determinism', () => {
  it('replays the same events and positions', () => {
    const play = () => {
      const sim = scenario({ count: 3 });
      sim.placeActor(sim.actor(1), v3(0.3, 0, -23), 0);
      airborne(sim, sim.actor(2), v3(3.5, 9, -4));
      shootBrace(sim, 0, TOWER.braceHp, 1);
      destroy(sim, 10, 2);
      advanceTicks(sim, FALL_TICKS);
      return { events: sim.takeEvents(), actors: sim.actors.map((a) => [a.pos, a.move, a.deployWindow]) };
    };
    expect(play()).toEqual(play());
  });
});
