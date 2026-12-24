import { describe, expect, it } from 'vitest';
import { sub, v3, yawFromDir, type Vec3 } from '../src/shared/math';
import {
  BUILD_REASONS,
  DOOR_PART,
  EDIT_REASONS,
  isAllowedPattern,
  isDoorPattern,
  tileQuad,
  tilesFor,
  type Placement,
} from '../src/sim/build/build';
import { cameraPose } from '../src/sim/combat/aim';
import type { GameEvent } from '../src/sim/events';
import type { Sim, SimOptions } from '../src/sim/sim';
import { BUILD, SALVAGE, SIM_DT } from '../src/sim/tuning';
import type { ActorCommand, Piece, PieceType } from '../src/sim/types';
import { cmd, flatMap, makeSim } from './helpers';

// Fixtures ----------------------------------------------------------------

const START_SALVAGE = 300;

/** Bit mask of edit tiles. */
const bits = (...tiles: number[]) => tiles.reduce((m, t) => m | (1 << t), 0);

/**
 * Actors with salvage. Actor 0 stands in the middle of cell (0,0) facing north,
 * so its wall goes on the z=0 edge and its ramp/floor/roof into cell (0,-1).
 */
function arena(opts: Partial<SimOptions> & { count?: number } = {}): Sim {
  const sim = makeSim(opts);
  sim.actors.forEach((a, i) => {
    a.inventory.salvage = START_SALVAGE;
    sim.placeActor(a, v3(2 + i * 12, 0, 2), 0);
  });
  return sim;
}

type Commands = Partial<ActorCommand> | null | undefined;

/** Advances one tick with the given command overrides per actor. */
function tick(sim: Sim, ...parts: Commands[]): GameEvent[] {
  sim.step(sim.actors.map((a, i) => (parts[i] ? cmd(sim, a.id, parts[i]!) : null)));
  return sim.takeEvents();
}

/** A command for one actor only. */
const only = (id: number, part: Partial<ActorCommand>): Commands[] => Object.assign([], { [id]: part });

const idle = (sim: Sim, seconds: number): GameEvent[] => {
  const events: GameEvent[] = [];
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) events.push(...tick(sim));
  return events;
};

function enterBuild(sim: Sim, id = 0): void {
  tick(sim, ...only(id, { buildTogglePressed: true }));
  expect(sim.actor(id).mode).toBe('build');
}

/** Preview-first press and release. */
function tap(sim: Sim, type: PieceType, id = 0): GameEvent[] {
  const pressed = tick(sim, ...only(id, { buildHold: type }));
  return [...pressed, ...tick(sim, ...only(id, {}))];
}

/** Points the crosshair of actor `id` at a world point. */
function lookAt(sim: Sim, id: number, point: Vec3): void {
  const a = sim.actor(id);
  for (let i = 0; i < 24; i++) {
    const d = sub(point, cameraPose(sim.world, a).origin);
    a.yaw = yawFromDir(d.x, d.z);
    a.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
  }
}

const tileCentre = (piece: Piece, tile: number): Vec3 => {
  const q = tileQuad(piece, tile, piece.removed);
  return v3((q[0]!.x + q[2]!.x) / 2, (q[0]!.y + q[2]!.y) / 2, (q[0]!.z + q[2]!.z) / 2);
};

const pieces = (sim: Sim): Piece[] => [...sim.build.pieces.values()];
const ofType = <T extends GameEvent['type']>(events: GameEvent[], type: T) =>
  events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);
const notices = (events: GameEvent[]) => ofType(events, 'notice').map((e) => e.text);
const rejects = (events: GameEvent[]) => ofType(events, 'buildReject').map((e) => e.reason);

/** Places a slot through the bot API, asserting that it succeeds. */
function put(sim: Sim, id: number, type: PieceType, gx: number, gz: number, y = 0, axis: 'x' | 'z' = 'x'): Piece {
  const a = sim.actor(id);
  const placement = sim.build.placementAt(a, type, gx, gz, axis, 0, y);
  expect(placement.reason).toBe('');
  expect(placement.y).toBe(y);
  const piece = sim.build.placeAt(a, placement);
  expect(piece).not.toBeNull();
  sim.takeEvents();
  return piece!;
}

/** Enters edit mode on whatever the actor is looking at (tile `tile` of `piece`). */
function beginEdit(sim: Sim, piece: Piece, tile = 4, id = 0): void {
  lookAt(sim, id, tileCentre(piece, tile));
  tick(sim, ...only(id, { editPressed: true }));
  expect(sim.actor(id).mode).toBe('edit');
  expect(sim.actor(id).edit?.pieceId).toBe(piece.id);
}

/** Aims at a tile and presses select once. */
function toggleTile(sim: Sim, piece: Piece, tile: number, id = 0): void {
  lookAt(sim, id, tileCentre(piece, tile));
  tick(sim, ...only(id, { editSelectPressed: true, editSelectHeld: true }));
  tick(sim, ...only(id, {}));
}

// Placement ----------------------------------------------------------------

describe('placement', () => {
  it('pays for a wall and a ramp from one salvage node, charging once each', () => {
    const sim = arena();
    const a = sim.actor(0);
    a.inventory.salvage = SALVAGE.nodeHits * SALVAGE.perHit;
    enterBuild(sim);
    const events = [...tap(sim, 'wall'), ...tap(sim, 'ramp')];
    expect(ofType(events, 'build').map((e) => e.piece)).toEqual(['wall', 'ramp']);
    expect(a.inventory.salvage).toBe(SALVAGE.nodeHits * SALVAGE.perHit - BUILD.cost.wall - BUILD.cost.ramp);
    const [wall, ramp] = pieces(sim);
    expect(wall).toMatchObject({ type: 'wall', gx: 0, gz: 0, axis: 'x', y: 0, owner: 0, hp: BUILD.hp.wall });
    expect(ramp).toMatchObject({ type: 'ramp', gx: 0, gz: -1, y: 0, rot: 0 });
    // The ramp climbs away from the builder, one level over the cell.
    expect(sim.world.groundAt(2, -3.8, 10, 0.1).y).toBeCloseTo(2.85, 1);
    expect(sim.world.groundAt(2, -0.4, 10, 0.1).y).toBeCloseTo(0.3, 1);
  });

  it('never charges for a preview, a duplicate or a rejected placement', () => {
    const sim = arena();
    const a = sim.actor(0);
    enterBuild(sim);
    tap(sim, 'wall');
    const after = START_SALVAGE - BUILD.cost.wall;

    // A preview cancelled by leaving build mode places nothing.
    tick(sim, { buildHold: 'floor' });
    tick(sim, { buildHold: 'floor' });
    tick(sim, { buildHold: 'floor', buildTogglePressed: true });
    tick(sim);
    expect(a.mode).toBe('combat');
    expect(pieces(sim)).toHaveLength(1);

    enterBuild(sim);
    expect(sim.build.target(a, 'wall')).toMatchObject({ valid: false, reason: BUILD_REASONS.duplicate });
    expect(rejects(tap(sim, 'wall'))).toEqual([BUILD_REASONS.duplicate]);
    expect(a.inventory.salvage).toBe(after);

    a.inventory.salvage = BUILD.cost.floor - 1;
    expect(rejects(tap(sim, 'floor'))).toEqual([BUILD_REASONS.salvage]);
    expect(a.inventory.salvage).toBe(BUILD.cost.floor - 1);
    expect(pieces(sim)).toHaveLength(1);
  });

  it('gives a cell claimed by two players on the same tick to one of them, charging only the winner', () => {
    const outcome = () => {
      const sim = arena({ count: 2 });
      sim.placeActor(sim.actor(1), v3(2, 0, -2), Math.PI);
      tick(sim, { buildTogglePressed: true }, { buildTogglePressed: true });
      const events = tick(sim, { buildHold: 'wall', quickBuild: true }, { buildHold: 'wall', quickBuild: true });
      expect(ofType(events, 'build')).toHaveLength(1);
      expect(rejects(events)).toEqual([BUILD_REASONS.duplicate]);
      expect(pieces(sim)).toHaveLength(1);
      const spent = sim.actors.map((a) => START_SALVAGE - a.inventory.salvage);
      // The one who paid is the one who owns it.
      expect(spent[pieces(sim)[0]!.owner]).toBe(BUILD.cost.wall);
      expect(spent.sort()).toEqual([0, BUILD.cost.wall]);
      return pieces(sim)[0]!.owner;
    };
    expect(outcome()).toBe(outcome());
  });

  it('rejects building inside a player', () => {
    const sim = arena({ count: 2 });
    sim.placeActor(sim.actor(1), v3(2.5, 0, 0.1), 0);
    enterBuild(sim);
    expect(rejects(tap(sim, 'wall'))).toEqual([BUILD_REASONS.occupied]);
    expect(sim.actor(0).inventory.salvage).toBe(START_SALVAGE);
  });

  it('rejects building through terrain', () => {
    const sim = arena({ map: flatMap({ height: (_x, z) => (z <= -3.5 ? 6 : 0) }) });
    sim.placeActor(sim.actor(0), v3(2, 0, -2), 0);
    enterBuild(sim);
    expect(rejects(tap(sim, 'wall'))).toEqual([BUILD_REASONS.terrain]);
    expect(pieces(sim)).toHaveLength(0);
  });

  it('anchors on uneven ground without leaving a gap under a wall', () => {
    const sim = arena({ map: flatMap({ height: (x) => x * 0.2 }) });
    const a = sim.actor(0);
    sim.placeActor(a, v3(2, 0.4, 2), 0);
    enterBuild(sim);
    tap(sim, 'wall');
    const wall = pieces(sim)[0]!;
    expect(wall.y).toBe(0);
    expect(wall.collapseTimer).toBeNull();
  });

  it('keeps tower hinges clear', () => {
    const sim = arena({ map: flatMap({ extra: { protectedZones: [{ x: 2, z: -2, radius: 1.5 }] } }) });
    enterBuild(sim);
    expect(rejects(tap(sim, 'ramp'))).toEqual([BUILD_REASONS.protected]);
    expect(ofType(tap(sim, 'wall'), 'build')).toHaveLength(1);
  });

  it('rejects unsupported, too high, too distant and embedded pieces', () => {
    const sim = arena({
      map: flatMap({ colliders: [{ shape: 'box', x: 10, z: -2, y0: 0, y1: 3, hx: 2, hz: 2, surface: 'stone', visual: 'stone' }] }),
    });
    const a = sim.actor(0);
    const floor: Placement = { type: 'floor', gx: 0, gz: -1, axis: 'x', y: 3, rot: 0, valid: true, reason: '' };
    expect(sim.build.validate(a, floor).reason).toBe(BUILD_REASONS.support);
    expect(sim.build.placeAt(a, floor)).toBeNull();

    expect(sim.build.placementAt(a, 'floor', 0, -4, 'x', 0).reason).toBe(BUILD_REASONS.far);
    sim.placeActor(a, v3(6, 0, 2), 0);
    expect(sim.build.validate(a, { ...floor, gx: 2, y: 0.5 }).reason).toBe(BUILD_REASONS.blocked);

    sim.placeActor(a, v3(2, BUILD.maxHeight + 2, 2), 0);
    expect(sim.build.validate(a, { ...floor, y: BUILD.maxHeight + 3 }).reason).toBe(BUILD_REASONS.high);
    expect(a.inventory.salvage).toBe(START_SALVAGE);
  });

  it('fits a floor beneath a jumping player only when there is room', () => {
    const sim = arena();
    const a = sim.actor(0);
    sim.placeActor(a, v3(2, 1.2, 2), 0);
    a.pitch = -1.4;
    expect(sim.build.target(a, 'floor')).toMatchObject({ gz: 0, y: 0, valid: true });
    // A ledge-height floor would run through their body.
    expect(sim.build.validate(a, { type: 'floor', gx: 0, gz: 0, axis: 'x', y: 2, rot: 0, valid: true, reason: '' }).reason).toBe(
      BUILD_REASONS.occupied,
    );
  });

  it('turns ramps and moves walls around the cell ahead with rotation', () => {
    const sim = arena();
    const a = sim.actor(0);
    enterBuild(sim);
    tick(sim, { selectPiece: 'wall', rotatePressed: true });
    expect(sim.build.target(a, 'wall')).toMatchObject({ gx: 1, gz: -1, axis: 'z' });
    tick(sim, { rotatePressed: true });
    expect(sim.build.target(a, 'wall')).toMatchObject({ gx: 0, gz: -1, axis: 'x' });
    tick(sim, { selectPiece: 'ramp', rotatePressed: true });
    tap(sim, 'ramp');
    expect(pieces(sim)[0]).toMatchObject({ type: 'ramp', rot: 1 });
    expect(sim.world.groundAt(3.8, -2, 10, 0.1).y).toBeGreaterThan(2.7);
    expect(sim.world.groundAt(0.2, -2, 10, 0.1).y).toBeLessThan(0.3);
  });

  it('puts a ramp one cell on rather than around the builder', () => {
    const sim = arena();
    const a = sim.actor(0);
    sim.placeActor(a, v3(2, 0, 3), 0);
    for (const pitch of [0, -1.3]) {
      a.pitch = pitch;
      expect(sim.build.target(a, 'ramp')).toMatchObject({ gx: 0, gz: -1, valid: true });
    }
  });

  it('snaps to neighbouring pieces: ramps from ramp tops, walls stacked when looking up', () => {
    const sim = arena();
    const a = sim.actor(0);
    enterBuild(sim);
    tap(sim, 'ramp');
    // Near the top of that ramp, the next ramp and floor continue at the upper level.
    sim.placeActor(a, v3(2, 2.4, -3.2), 0);
    expect(sim.build.target(a, 'ramp')).toMatchObject({ gx: 0, gz: -2, y: 3, valid: true });
    expect(sim.build.target(a, 'floor')).toMatchObject({ gx: 0, gz: -2, y: 3, valid: true });

    sim.placeActor(a, v3(14, 0, 2), 0);
    tap(sim, 'wall');
    expect(sim.build.target(a, 'wall').reason).toBe(BUILD_REASONS.duplicate);
    a.pitch = 0.7;
    expect(sim.build.target(a, 'wall')).toMatchObject({ y: 3, valid: true });
    a.pitch = 1.3;
    sim.placeActor(a, v3(14, 0, 2), 0);
    a.pitch = 1.3;
    expect(sim.build.target(a, 'roof')).toMatchObject({ gx: 3, gz: 0, y: 3, valid: true });
  });

  it('never floats or buries a piece on open ground, however far up or down the look', () => {
    const sim = arena();
    const a = sim.actor(0);
    for (const pitch of [-1.4, -0.8, 0.8, 1.4]) {
      a.pitch = pitch;
      for (const type of ['wall', 'floor', 'ramp'] as const) {
        expect([pitch, type, sim.build.target(a, type).y]).toEqual([pitch, type, 0]);
      }
    }
  });

  it('carries a floor on level from a rooftop edge', () => {
    const tower = { shape: 'box' as const, x: 2, z: 6, y0: 0, y1: 9, hx: 6, hz: 6, surface: 'stone' as const, visual: 'stone' as const };
    const sim = arena({ map: flatMap({ colliders: [tower] }) });
    const a = sim.actor(0);
    sim.placeActor(a, v3(2, 9, 1), 0);
    for (const pitch of [0, -0.6]) {
      a.pitch = pitch;
      expect(sim.build.target(a, 'floor')).toMatchObject({ gz: -1, y: 9, valid: true });
    }
    enterBuild(sim);
    tap(sim, 'floor');
    sim.placeActor(a, v3(2, 9, -2.5), 0);
    expect(sim.build.target(a, 'floor')).toMatchObject({ gz: -2, y: 9, valid: true });
  });

  it('does not stack a second ramp overhead for a slight upward look while climbing', () => {
    const sim = arena();
    const a = sim.actor(0);
    put(sim, 0, 'ramp', 0, -1);
    sim.placeActor(a, v3(2, 0.83, -1.1), 0);
    a.pitch = 0.35;
    expect(sim.build.target(a, 'ramp')).toMatchObject({ gz: -1, y: 0, reason: BUILD_REASONS.duplicate });
    a.pitch = 0.8;
    expect(sim.build.target(a, 'ramp')).toMatchObject({ gz: -1, y: 3 });
  });

  it('never refuses a ramp or floor on a slope because of the builder themselves', () => {
    const sim = arena({ map: flatMap({ height: (x, z) => x * 0.25 + z * 0.15 }) });
    const a = sim.actor(0);
    a.inventory.salvage = 500;
    let buried = 0;
    for (let i = 0; i < 200; i++) {
      // A spread of positions across cells and every compass direction.
      const x = -8 + ((i * 7) % 160) / 10;
      const z = -8 + ((i * 11) % 160) / 10;
      sim.placeActor(a, v3(x, sim.world.groundAt(x, z, 50, 0.3).y, z), (i * 0.61) % 6.28);
      expect([i, sim.build.target(a, 'ramp').reason]).toEqual([i, '']);
      const floor = sim.build.target(a, 'floor').reason;
      expect(floor).not.toBe(BUILD_REASONS.occupied);
      if (floor === BUILD_REASONS.terrain) buried++;
      else expect([i, floor]).toEqual([i, '']);
    }
    // Only the low corner of an uphill cell leaves nowhere for a floor.
    expect(buried).toBeLessThan(5);
  });

  it('gives bots the same checks, costs and placement rate', () => {
    const sim = arena({ count: 2 });
    const bot = sim.actor(1);
    const wall = sim.build.placementAt(bot, 'wall', 3, 0, 'x', 0);
    expect(wall.valid).toBe(true);
    expect(sim.build.placeAt(bot, wall)).not.toBeNull();
    expect(sim.build.placeAt(bot, wall)).toBeNull();
    const floor = sim.build.placementAt(bot, 'floor', 3, 0, 'x', 0);
    expect(floor.valid).toBe(true);
    expect(sim.build.placeAt(bot, floor)).toBeNull();
    idle(sim, BUILD.repeatInterval + 2 * SIM_DT);
    expect(sim.build.placeAt(bot, floor)).not.toBeNull();
    expect(bot.inventory.salvage).toBe(START_SALVAGE - 2 * BUILD.cost.wall);
  });

  it('never consumes salvage in unlimited practice', () => {
    const sim = arena({ unlimitedSalvage: true });
    sim.actor(0).inventory.salvage = 0;
    enterBuild(sim);
    expect(ofType(tap(sim, 'wall'), 'build')).toHaveLength(1);
    expect(sim.actor(0).inventory.salvage).toBe(0);
  });
});

// Input behaviour -------------------------------------------------------------

describe('place controls', () => {
  it('places nothing for a button already held when entering build', () => {
    for (const quickBuild of [false, true]) {
      const sim = arena();
      const a = sim.actor(0);
      tick(sim, { buildTogglePressed: true, buildHold: 'wall', fire: true, quickBuild });
      for (let i = 0; i < 40; i++) tick(sim, { buildHold: 'wall', fire: true, quickBuild });
      expect(a.fireArmed).toBe(false);
      tick(sim, { quickBuild });
      expect(pieces(sim)).toHaveLength(0);
      expect(a.inventory.salvage).toBe(START_SALVAGE);
      tick(sim, { buildHold: 'wall', quickBuild });
      tick(sim, { quickBuild });
      expect(pieces(sim)).toHaveLength(1);
    }
  });

  it('previews on press and places exactly once on release', () => {
    const sim = arena();
    enterBuild(sim);
    for (let i = 0; i < 12; i++) expect(tick(sim, { buildHold: 'wall' })).toEqual([]);
    expect(pieces(sim)).toHaveLength(0);
    expect(ofType(tick(sim), 'build')).toHaveLength(1);
    expect(ofType(idle(sim, 0.5), 'build')).toHaveLength(0);
    expect(pieces(sim)).toHaveLength(1);
  });

  it('places once for a tap held a quarter of a second while moving', () => {
    for (const quickBuild of [false, true]) {
      const sim = arena();
      const a = sim.actor(0);
      enterBuild(sim);
      const events: GameEvent[] = [];
      for (let i = 0; i < 15; i++) {
        // Running forward, so the targeted cell changes under the press.
        sim.placeActor(a, v3(2, 0, 2 - i * 0.6), 0);
        events.push(...tick(sim, { buildHold: 'floor', quickBuild }));
      }
      events.push(...tick(sim, { quickBuild }));
      expect(ofType(events, 'build'), `quick ${quickBuild}`).toHaveLength(1);
      expect(a.inventory.salvage).toBe(START_SALVAGE - BUILD.cost.floor);
    }
  });

  it('quick build places on press and never again on release', () => {
    const sim = arena();
    enterBuild(sim);
    expect(ofType(tick(sim, { buildHold: 'wall', quickBuild: true }), 'build')).toHaveLength(1);
    expect(tick(sim, { quickBuild: true })).toEqual([]);
    expect(pieces(sim)).toHaveLength(1);
  });

  it('repeats along new cells while held, without duplicates, rejects or an extra on release', () => {
    for (const quickBuild of [false, true]) {
      const sim = arena();
      const a = sim.actor(0);
      enterBuild(sim);
      const events: GameEvent[] = [];
      for (let cell = 0; cell < 3; cell++) {
        sim.placeActor(a, v3(2, 0, 2 - cell * 4), 0);
        for (let i = 0; i < 30; i++) events.push(...tick(sim, { buildHold: 'floor', quickBuild }));
      }
      events.push(...tick(sim, { quickBuild }));
      expect(ofType(events, 'build')).toHaveLength(3);
      expect(rejects(events)).toEqual([]);
      expect(pieces(sim).map((p) => p.gz)).toEqual([-1, -2, -3]);
      expect(a.inventory.salvage).toBe(START_SALVAGE - 3 * BUILD.cost.floor);
    }
  });

  it('limits held placement to the repeat rate', () => {
    const sim = arena();
    const a = sim.actor(0);
    a.inventory.salvage = 500;
    enterBuild(sim);
    const times: number[] = [];
    for (let i = 0; i < 120; i++) {
      // A fresh cell every tick.
      sim.placeActor(a, v3(2 + (i % 8) * 4, 0, 2 - Math.floor(i / 8) * 4), 0);
      for (const _ of ofType(tick(sim, { buildHold: 'floor' }), 'build')) times.push(sim.match.time);
    }
    const expected = Math.floor((2 - BUILD.repeatDelay) / BUILD.repeatInterval) + 1;
    expect(times.length).toBeGreaterThanOrEqual(expected - 2);
    expect(times.length).toBeLessThanOrEqual(expected);
    for (let i = 1; i < times.length; i++) expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(BUILD.repeatInterval - 1e-9);
    expect(a.inventory.salvage).toBe(500 - times.length * BUILD.cost.floor);
  });

  it('drops a previewed placement that is cancelled or abandoned for edit', () => {
    for (const interruption of [{ buildCancel: true }, { editPressed: true }]) {
      const sim = arena();
      enterBuild(sim);
      tick(sim, { buildHold: 'wall' });
      tick(sim, interruption);
      tick(sim);
      expect(sim.actor(0).mode).toBe('build');
      expect(pieces(sim)).toHaveLength(0);
      expect(sim.actor(0).inventory.salvage).toBe(START_SALVAGE);
      // The next full press works as usual.
      tap(sim, 'wall');
      expect(pieces(sim)).toHaveLength(1);
    }
  });

  it('decides what a release does from how the button was pressed', () => {
    const sim = arena();
    enterBuild(sim);
    tick(sim, { buildHold: 'wall' });
    // The release reports another device's preference.
    expect(ofType(tick(sim, { quickBuild: true }), 'build')).toHaveLength(1);
    tick(sim, { buildHold: 'ramp', quickBuild: true });
    expect(tick(sim, { quickBuild: false })).toEqual([]);
    expect(pieces(sim).map((p) => p.type)).toEqual(['wall', 'ramp']);
  });

  it('returns to combat when a weapon is picked', () => {
    const sim = arena();
    enterBuild(sim);
    tick(sim, { selectSlot: 1, fire: true });
    expect(sim.actor(0).mode).toBe('combat');
    expect(sim.actor(0).fireArmed).toBe(false);
  });
});

// Support ----------------------------------------------------------------

describe('support and collapse', () => {
  it('collapses everything that lost its support after a warning', () => {
    const sim = arena();
    const bottom = put(sim, 0, 'wall', 0, 0);
    const upper = put(sim, 0, 'wall', 0, 0, 3);
    const roofFloor = put(sim, 0, 'floor', 0, -1, 6);
    sim.build.damage(bottom.id, bottom.hp, null);
    const first = sim.takeEvents();
    expect(ofType(first, 'pieceDestroyed')).toMatchObject([{ pieceId: bottom.id, collapse: false }]);
    expect(ofType(first, 'collapseWarning').map((e) => e.pieceId)).toEqual([upper.id, roofFloor.id]);

    expect(ofType(idle(sim, BUILD.collapseWarning - 0.1), 'pieceDestroyed')).toHaveLength(0);
    expect(pieces(sim)).toHaveLength(2);
    const fallen = ofType(idle(sim, 0.2), 'pieceDestroyed');
    expect(fallen.map((e) => [e.pieceId, e.collapse])).toEqual([
      [upper.id, true],
      [roofFloor.id, true],
    ]);
    expect(pieces(sim)).toHaveLength(0);
    expect(sim.world.count).toBe(0);
  });

  it('stands while any support remains and is saved by a new one', () => {
    const sim = arena();
    const near = put(sim, 0, 'wall', 0, 0);
    const far = put(sim, 0, 'wall', 0, -1);
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    sim.build.damage(near.id, near.hp, null);
    idle(sim, 1);
    expect(sim.build.pieces.has(floor.id)).toBe(true);

    sim.build.damage(far.id, far.hp, null);
    expect(floor.collapseTimer).not.toBeNull();
    idle(sim, 0.3);
    put(sim, 0, 'wall', 0, 0);
    expect(floor.collapseTimer).toBeNull();
    idle(sim, 1);
    expect(sim.build.pieces.has(floor.id)).toBe(true);
  });

  it('drops pieces when the static geometry holding them is destroyed', () => {
    const sim = arena();
    const platform = sim.world.add(
      { shape: 'box', x: 2, z: -2, y0: 2, y1: 3, hx: 2, hz: 2, surface: 'stone', visual: 'stone' },
      { kind: 'destructible', id: 1 },
    );
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    idle(sim, 0.2);
    expect(floor.collapseTimer).toBeNull();
    sim.world.remove(platform.id);
    expect(ofType(tick(sim), 'collapseWarning')).toMatchObject([{ pieceId: floor.id }]);
    idle(sim, BUILD.collapseWarning + 0.05);
    expect(pieces(sim)).toHaveLength(0);
  });

  it('removes only the pieces a falling structure passes through', () => {
    const sim = arena();
    const hit = put(sim, 0, 'wall', 0, 0);
    const spared = put(sim, 0, 'wall', 0, -1);
    const beam = { shape: 'box' as const, x: 2, z: 0.5, y0: 1, y1: 2, hx: 0.3, hz: 0.7, yaw: 0.4, surface: 'metal' as const, visual: 'metal' as const };
    const flush = { ...beam, z: -3.38, hz: 0.5, yaw: 0 };
    expect(sim.build.destroyOverlapping([beam, flush], 0)).toBe(1);
    expect(sim.build.pieces.has(hit.id)).toBe(false);
    expect(sim.build.pieces.has(spared.id)).toBe(true);
  });
});

// Contest ----------------------------------------------------------------

describe('ownership', () => {
  it('lets anyone damage a piece but only its owner edit, repair or dismantle it', () => {
    const sim = arena({ count: 2 });
    const wall = put(sim, 0, 'wall', 0, 0);
    sim.placeActor(sim.actor(1), v3(2, 0, -2.5), Math.PI);
    sim.damageCollider(sim.world.get(wall.colliderIds[0]!)!, 50, 1, v3(2, 1, 0));
    expect(wall.hp).toBe(BUILD.hp.wall - 50);

    lookAt(sim, 1, v3(2, 1.5, 0));
    expect(sim.build.aimed(sim.actor(1), 10)?.id).toBe(wall.id);
    expect(notices(tick(sim, null, { editPressed: true }))).toEqual([EDIT_REASONS.owner]);
    expect(sim.actor(1).mode).toBe('combat');
    expect(notices(tick(sim, null, { repairPressed: true }))).toEqual([EDIT_REASONS.owner]);
    expect(notices(tick(sim, null, { dismantlePressed: true }))).toEqual([EDIT_REASONS.owner]);
    expect(sim.build.applyEdit(sim.actor(1), wall.id, bits(4))).toBe(false);
    expect(wall).toMatchObject({ hp: BUILD.hp.wall - 50, removed: 0 });
    expect(sim.actor(1).inventory.salvage).toBe(START_SALVAGE);
  });

  it('lets an opponent rebuild a destroyed slot by a normal placement', () => {
    const sim = arena({ count: 2 });
    const wall = put(sim, 0, 'wall', 0, 0);
    sim.placeActor(sim.actor(1), v3(2, 0, -2.5), Math.PI);
    enterBuild(sim, 1);
    expect(rejects(tap(sim, 'wall', 1))).toEqual([BUILD_REASONS.duplicate]);
    sim.build.damage(wall.id, wall.hp, 1);
    expect(ofType(tap(sim, 'wall', 1), 'build')).toHaveLength(1);
    expect(pieces(sim)).toMatchObject([{ owner: 1 }]);
  });

  it('repairs only missing durability, for salvage', () => {
    const sim = arena();
    const a = sim.actor(0);
    const wall = put(sim, 0, 'wall', 0, 0);
    lookAt(sim, 0, v3(2, 1.5, 0));
    a.inventory.salvage = 100;
    sim.build.damage(wall.id, 100, null);
    tick(sim, { repairPressed: true });
    expect(wall.hp).toBe(BUILD.hp.wall - 100 + BUILD.repairAmount);
    expect(a.inventory.salvage).toBe(100 - BUILD.repairAmount / BUILD.repairPerSalvage);
    tick(sim, { repairPressed: true });
    expect(wall.hp).toBe(BUILD.hp.wall);
    expect(a.inventory.salvage).toBe(100 - 100 / BUILD.repairPerSalvage);
    tick(sim, { repairPressed: true });
    expect(a.inventory.salvage).toBe(100 - 100 / BUILD.repairPerSalvage);

    sim.build.damage(wall.id, 60, null);
    a.inventory.salvage = 0;
    expect(notices(tick(sim, { repairPressed: true }))).toEqual([BUILD_REASONS.salvage]);
    expect(wall.hp).toBe(BUILD.hp.wall - 60);
    expect(a.inventory.salvage).toBe(0);
    a.inventory.salvage = 2;
    tick(sim, { repairPressed: true });
    expect(wall.hp).toBe(BUILD.hp.wall - 60 + 2 * BUILD.repairPerSalvage);
    expect(a.inventory.salvage).toBe(0);
  });

  it('dismantles without a refund and drops what it held up', () => {
    const sim = arena();
    const wall = put(sim, 0, 'wall', 0, 0);
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    lookAt(sim, 0, v3(2, 1.5, 0));
    tick(sim, { dismantlePressed: true });
    expect(sim.build.pieces.has(wall.id)).toBe(false);
    expect(sim.actor(0).inventory.salvage).toBe(START_SALVAGE - BUILD.cost.wall - BUILD.cost.floor);
    expect(floor.collapseTimer).not.toBeNull();
  });
});

// Editing ----------------------------------------------------------------

describe('editing', () => {
  it('whitelists edit patterns', () => {
    for (const ok of [bits(4), bits(3, 4, 5), bits(3, 6), bits(4, 7), bits(5, 8), bits(3, 4, 6, 7), bits(0, 1, 2)]) {
      expect(isAllowedPattern('wall', ok)).toBe(true);
    }
    for (const bad of [bits(0), bits(1, 4), bits(4, 8), bits(6, 7, 8), 511]) expect(isAllowedPattern('wall', bad)).toBe(false);
    expect(isAllowedPattern('floor', bits(0, 1))).toBe(true);
    expect(isAllowedPattern('roof', bits(0, 3))).toBe(false);
    expect(isAllowedPattern('floor', 15)).toBe(false);
    expect(isAllowedPattern('ramp', 1)).toBe(true);
    expect([tilesFor('wall'), tilesFor('floor'), tilesFor('ramp'), tilesFor('roof')]).toEqual([9, 4, 1, 4]);
    expect(isDoorPattern(bits(4, 7))).toBe(true);
    expect(isDoorPattern(bits(4))).toBe(false);
  });

  it('drag-selects tiles, previews, confirms a door and updates collision on the same tick', () => {
    const sim = arena();
    const a = sim.actor(0);
    const wall = put(sim, 0, 'wall', 0, 0);
    enterBuild(sim);
    beginEdit(sim, wall);
    expect(a.edit).toMatchObject({ selection: 0, returnMode: 'build' });

    lookAt(sim, 0, tileCentre(wall, 4));
    tick(sim, { editSelectPressed: true, editSelectHeld: true });
    lookAt(sim, 0, tileCentre(wall, 7));
    tick(sim, { editSelectHeld: true });
    expect(a.edit).toMatchObject({ selection: bits(4, 7), hover: 7 });
    tick(sim);
    // The preview changes nothing until confirmed.
    expect(wall.removed).toBe(0);
    expect(sim.build.shapes(wall, a.edit!.selection, false).length).toBeGreaterThan(1);

    const events = tick(sim, { editConfirmPressed: true });
    expect(ofType(events, 'edit')).toMatchObject([{ pieceId: wall.id }]);
    expect(a.mode).toBe('build');
    expect(a.edit).toBeNull();
    expect(wall).toMatchObject({ removed: bits(4, 7), doorOpen: false, version: 2 });
    const parts = wall.colliderIds.map((id) => sim.world.get(id)!);
    expect(parts.filter((c) => c.owner.part === DOOR_PART)).toHaveLength(1);
    expect(sim.world.segmentClear(v3(2, 1, 1), v3(2, 1, -1), 'shots')).toBe(false);
  });

  it('opens and closes a door from either side', () => {
    const sim = arena({ count: 2 });
    const [a, b] = [sim.actor(0), sim.actor(1)];
    const wall = put(sim, 0, 'wall', 0, 0);
    expect(sim.build.applyEdit(a, wall.id, bits(4, 7))).toBe(true);
    sim.placeActor(b, v3(2, 0, -1.6), Math.PI);
    sim.takeEvents();
    const blocked = () => sim.world.overlapCylinder(2, 0, 0, 1.8, 0.38) !== null;
    expect(blocked()).toBe(true);

    expect(sim.build.doorTarget(b)?.id).toBe(wall.id);
    sim.build.toggleDoor(b, wall.id);
    expect(ofType(sim.takeEvents(), 'door')).toMatchObject([{ actor: 1, open: true }]);
    expect(blocked()).toBe(false);
    expect(sim.world.segmentClear(v3(2, 1, 1), v3(2, 1, -1), 'sight')).toBe(true);

    sim.placeActor(a, v3(2, 0, 1.6), 0);
    expect(sim.build.doorTarget(a)?.id).toBe(wall.id);
    sim.build.toggleDoor(a, wall.id);
    expect(wall.doorOpen).toBe(false);
    expect(blocked()).toBe(true);

    sim.placeActor(a, v3(2, 0, 9), 0);
    sim.build.toggleDoor(a, wall.id);
    expect(wall.doorOpen).toBe(false);
  });

  it('refuses to close, reset or edit a doorway someone is standing in', () => {
    const sim = arena({ count: 2 });
    const a = sim.actor(0);
    const wall = put(sim, 0, 'wall', 0, 0);
    sim.build.applyEdit(a, wall.id, bits(4, 7));
    sim.build.toggleDoor(a, wall.id);
    sim.placeActor(sim.actor(1), v3(2, 0, 0), 0);
    sim.takeEvents();

    sim.build.toggleDoor(a, wall.id);
    expect(wall.doorOpen).toBe(true);
    expect(notices(sim.takeEvents())).toEqual([BUILD_REASONS.occupied]);

    beginEdit(sim, wall, 3);
    expect(notices(tick(sim, { editResetPressed: true }))).toEqual([BUILD_REASONS.occupied]);
    expect(a.mode).toBe('edit');
    toggleTile(sim, wall, 4);
    toggleTile(sim, wall, 7);
    expect(a.edit?.selection).toBe(0);
    expect(notices(tick(sim, { editConfirmPressed: true }))).toEqual([BUILD_REASONS.occupied]);
    expect(wall).toMatchObject({ removed: bits(4, 7), doorOpen: true });
    // None of the refusals cost anything.
    expect(a.inventory.salvage).toBe(START_SALVAGE - BUILD.cost.wall);
  });

  it('keeps the old shape on cancel or rejection, and damage through edits and reset', () => {
    const sim = arena();
    const a = sim.actor(0);
    const wall = put(sim, 0, 'wall', 0, 0);
    sim.build.damage(wall.id, 50, null);

    beginEdit(sim, wall);
    toggleTile(sim, wall, 4);
    tick(sim, { editCancelPressed: true });
    expect(a.mode).toBe('combat');
    expect(wall.removed).toBe(0);

    // The next session starts from the piece, not the abandoned selection.
    beginEdit(sim, wall);
    expect(a.edit?.selection).toBe(0);
    toggleTile(sim, wall, 0);
    expect(notices(tick(sim, { editConfirmPressed: true }))).toEqual([EDIT_REASONS.pattern]);
    expect(a.mode).toBe('edit');
    toggleTile(sim, wall, 0);
    toggleTile(sim, wall, 3);
    toggleTile(sim, wall, 4);
    tick(sim, { editConfirmPressed: true });
    expect(wall).toMatchObject({ removed: bits(3, 4), hp: BUILD.hp.wall - 50 });
    expect(sim.world.segmentClear(v3(1, 1.5, 1), v3(1, 1.5, -1), 'sight')).toBe(true);
    expect(sim.world.segmentClear(v3(1, 0.5, 1), v3(1, 0.5, -1), 'sight')).toBe(false);

    beginEdit(sim, wall, 3);
    expect(a.edit?.selection).toBe(bits(3, 4));
    tick(sim, { editResetPressed: true });
    expect(a.mode).toBe('combat');
    expect(wall).toMatchObject({ removed: 0, hp: BUILD.hp.wall - 50 });
    expect(sim.world.segmentClear(v3(1, 1.5, 1), v3(1, 1.5, -1), 'sight')).toBe(false);
  });

  it('confirms on release when asked, and not otherwise', () => {
    const sim = arena();
    const a = sim.actor(0);
    const wall = put(sim, 0, 'wall', 0, 0);
    beginEdit(sim, wall);
    lookAt(sim, 0, tileCentre(wall, 4));
    tick(sim, { editSelectPressed: true, editSelectHeld: true, confirmOnRelease: true });
    expect(a.mode).toBe('edit');
    tick(sim, { confirmOnRelease: true });
    expect(a.mode).toBe('combat');
    expect(wall.removed).toBe(bits(4));
  });

  it('does not select, fire or place with buttons still held after confirming', () => {
    const sim = arena();
    const a = sim.actor(0);
    const wall = put(sim, 0, 'wall', 0, 0);
    enterBuild(sim);
    beginEdit(sim, wall);
    lookAt(sim, 0, tileCentre(wall, 4));
    const held = { editSelectHeld: true, fire: true, buildHold: 'floor' as const, quickBuild: true };
    tick(sim, { ...held, editSelectPressed: true });
    tick(sim, { ...held, editConfirmPressed: true });
    expect(wall.removed).toBe(bits(4));
    expect(a).toMatchObject({ mode: 'build', edit: null, fireArmed: false });
    lookAt(sim, 0, tileCentre(wall, 3));
    for (let i = 0; i < 30; i++) tick(sim, held);
    expect(a.edit).toBeNull();
    expect(wall.removed).toBe(bits(4));
    expect(pieces(sim)).toHaveLength(1);
    expect(a.fireArmed).toBe(false);
  });

  it('stops painting after a rejected confirm until select is pressed again', () => {
    const sim = arena();
    const wall = put(sim, 0, 'wall', 0, 0);
    beginEdit(sim, wall);
    lookAt(sim, 0, tileCentre(wall, 0));
    tick(sim, { editSelectPressed: true, editSelectHeld: true });
    tick(sim, { editConfirmPressed: true, editSelectHeld: true });
    lookAt(sim, 0, tileCentre(wall, 1));
    tick(sim, { editSelectHeld: true, confirmOnRelease: true });
    expect(sim.actor(0).edit?.selection).toBe(bits(0));
    tick(sim, { confirmOnRelease: true });
    expect(sim.actor(0).mode).toBe('edit');
  });

  it('highlights the tile under the crosshair on every piece type', () => {
    const sim = arena();
    const a = sim.actor(0);
    a.inventory.salvage = 500;
    const wall = put(sim, 0, 'wall', 0, 0);
    const floor = put(sim, 0, 'floor', 0, 0);
    const roof = put(sim, 0, 'roof', 0, 0, 3);
    for (const piece of [wall, floor, roof]) {
      for (let t = 0; t < tilesFor(piece.type); t++) {
        sim.placeActor(a, v3(2, 0, 2), 0);
        const centre = tileCentre(piece, t);
        // From inside, a roof shows its flat underside.
        lookAt(sim, 0, piece.type === 'roof' ? v3(centre.x, piece.y, centre.z) : centre);
        tick(sim, { editPressed: true });
        expect([piece.type, a.edit?.pieceId, a.edit?.hover]).toEqual([piece.type, piece.id, t]);
        tick(sim, { editCancelPressed: true });
      }
    }
  });

  it('cuts a floor out, opens a roof and reverses a ramp', () => {
    const sim = arena();
    const a = sim.actor(0);
    const wall = put(sim, 0, 'wall', 0, 0);
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    const covered = () => sim.world.groundAt(1, -3, 5, 0.1).y;
    expect(covered()).toBe(3);
    expect(sim.build.applyEdit(a, floor.id, bits(0))).toBe(true);
    expect(covered()).toBe(0);
    expect(sim.world.groundAt(3, -3, 5, 0.1).y).toBe(3);

    sim.build.damage(wall.id, wall.hp, null);
    idle(sim, 1);
    const ramp = put(sim, 0, 'ramp', 0, -1);
    expect(sim.world.groundAt(2, -3.5, 5, 0.1).y).toBeGreaterThan(2.4);
    expect(sim.build.applyEdit(a, ramp.id, 1)).toBe(true);
    expect(sim.world.groundAt(2, -3.5, 5, 0.1).y).toBeLessThan(0.6);
    expect(sim.world.groundAt(2, -0.5, 5, 0.1).y).toBeGreaterThan(2.4);

    sim.build.damage(ramp.id, ramp.hp, null);
    put(sim, 0, 'wall', 0, 0);
    const roof = put(sim, 0, 'roof', 0, -1, 3);
    expect(sim.world.segmentClear(v3(1, 3.2, -3), v3(1, 6, -3), 'shots')).toBe(false);
    expect(sim.build.applyEdit(a, roof.id, bits(0, 2))).toBe(true);
    expect(sim.world.segmentClear(v3(1, 3.2, -3), v3(1, 6, -3), 'shots')).toBe(true);
    expect(sim.world.segmentClear(v3(3, 3.2, -3), v3(3, 6, -3), 'shots')).toBe(false);
  });

  it('rejects an edit that would leave the piece itself unsupported', () => {
    const sim = arena();
    const a = sim.actor(0);
    put(sim, 0, 'wall', 0, 0);
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    // Removing the two quadrants along the wall cuts the floor loose.
    expect(sim.build.tryEdit(a, floor.id, bits(2, 3))).toBe(EDIT_REASONS.support);
    expect(floor.removed).toBe(0);
    expect(sim.build.tryEdit(a, floor.id, bits(0, 1))).toBeNull();
  });

  it('refuses to cut a wall loose as a strip in the air, unless a neighbour holds it', () => {
    const strip = bits(3, 4, 5, 6, 7, 8);
    for (const level of [0, 1]) {
      const sim = arena();
      let wall = put(sim, 0, 'wall', 0, 0);
      if (level === 1) wall = put(sim, 0, 'wall', 0, 0, 3);
      expect(wall.y).toBe(level * BUILD.level);
      expect(sim.build.tryEdit(sim.actor(0), wall.id, strip)).toBe(EDIT_REASONS.support);
      // One full column still reaches the floor.
      expect(sim.build.tryEdit(sim.actor(0), wall.id, bits(3, 4, 6, 7))).toBeNull();
    }
    const sim = arena();
    put(sim, 0, 'wall', 1, 0);
    const wall = put(sim, 0, 'wall', 0, 0);
    expect(sim.build.tryEdit(sim.actor(0), wall.id, strip)).toBeNull();
  });

  it('updates support on the same tick: a lowered wall no longer holds the floor above', () => {
    const sim = arena();
    const wall = put(sim, 0, 'wall', 0, 0);
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    expect(sim.build.applyEdit(sim.actor(0), wall.id, bits(0, 1, 2))).toBe(true);
    expect(floor.collapseTimer).not.toBeNull();
    expect(wall.collapseTimer).toBeNull();
  });

  it('keeps window sills unclimbable while low walls can be vaulted', () => {
    const sim = arena();
    const wall = put(sim, 0, 'wall', 0, 0);
    const climbable = (removed: number) => sim.build.shapes(wall, removed, false).map((d) => d.climbable ?? true);
    expect(climbable(bits(4))).not.toContain(true);
    expect(climbable(bits(0, 1, 2, 3, 4, 5))).toEqual([true]);
  });

  it('rejects edits on collapsing pieces', () => {
    const sim = arena();
    const a = sim.actor(0);
    // The supporting wall is on the far side, leaving the floor's underside in view.
    const wall = put(sim, 0, 'wall', 0, -1);
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    beginEdit(sim, floor, 0);
    toggleTile(sim, floor, 0);
    sim.build.damage(wall.id, wall.hp, null);
    expect(notices(tick(sim, { editConfirmPressed: true }))).toEqual([EDIT_REASONS.collapsing]);
    expect(floor.removed).toBe(0);
    tick(sim, { editCancelPressed: true });
    expect(notices(tick(sim, { editPressed: true }))).toEqual([EDIT_REASONS.collapsing]);
    expect(a.mode).toBe('combat');
    expect(sim.build.applyEdit(a, floor.id, bits(0))).toBe(false);
    expect(a.inventory.salvage).toBe(START_SALVAGE - BUILD.cost.wall - BUILD.cost.floor);
  });

  it('drops a stale edit when the piece changes or disappears', () => {
    const sim = arena();
    const a = sim.actor(0);
    const wall = put(sim, 0, 'wall', 0, 0);
    beginEdit(sim, wall);
    sim.build.applyEdit(a, wall.id, bits(4));
    expect(notices(tick(sim, { editConfirmPressed: true }))).toEqual([EDIT_REASONS.stale]);
    expect(a.mode).toBe('combat');
    expect(wall.removed).toBe(bits(4));

    beginEdit(sim, wall, 3);
    sim.build.damage(wall.id, wall.hp, null);
    expect(notices(tick(sim))).toEqual([EDIT_REASONS.gone]);
    expect(a).toMatchObject({ mode: 'combat', edit: null });
  });
});

// Zero build ----------------------------------------------------------------

describe('zero build', () => {
  it('rejects every build, repair and edit action', () => {
    const sim = arena({ ruleset: 'zero' });
    const a = sim.actor(0);
    const events: GameEvent[] = [];
    const commands: Partial<ActorCommand>[] = [
      { buildTogglePressed: true },
      {},
      { buildHold: 'wall', quickBuild: true },
      { buildHold: 'wall' },
      {},
      { editPressed: true },
      { repairPressed: true },
      { dismantlePressed: true },
    ];
    for (const c of commands) events.push(...tick(sim, c));
    expect(a.mode).toBe('combat');
    expect(a.edit).toBeNull();
    expect(sim.build.target(a, 'wall')).toMatchObject({ valid: false, reason: BUILD_REASONS.disabled });
    expect(sim.build.place(a, 'wall')).toBeNull();
    expect(sim.build.placeAt(a, sim.build.placementAt(a, 'floor', 0, -1, 'x', 0))).toBeNull();
    expect(pieces(sim)).toHaveLength(0);
    expect(a.inventory.salvage).toBe(START_SALVAGE);
    expect(events.filter((e) => e.type === 'build' || e.type === 'buildReject' || e.type === 'edit')).toEqual([]);
  });
});
