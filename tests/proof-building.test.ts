/**
 * Building, editing, towers, destruction and Zero Build, played through the real
 * sim and mostly on the real island with real commands. build.test.ts,
 * env.test.ts and map.test.ts prove the same rules on small fixtures; this file
 * covers what they leave open.
 */
import { Color, Vector3, type Mesh } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings } from '../src/app/settings';
import { createBots } from '../src/bots';
import { drive } from '../src/bots/body';
import { Bot } from '../src/bots/bot';
import { newIntent, type Frame as BotFrame } from '../src/bots/frame';
import { SKILLS } from '../src/bots/profile';
import { createInputSystem } from '../src/input/input';
import { buildIsland } from '../src/map/island';
import type { MapData } from '../src/map/types';
import { Debris } from '../src/render/effects/debris';
import { OverlayView } from '../src/render/overlays';
import type { ViewState } from '../src/render/types';
import { distXZ, sub, v3, yawFromDir, type Vec3 } from '../src/shared/math';
import { Rng } from '../src/shared/rng';
import { BUILD_REASONS, EDIT_REASONS, isAllowedPattern, isDoorPattern, tileQuad } from '../src/sim/build/build';
import { contactsOf, isAnchored, SupportGraph } from '../src/sim/build/support';
import { inProtectedZone } from '../src/sim/build/validate';
import { cameraPose } from '../src/sim/combat/aim';
import { giveContent, weaponStack } from '../src/sim/combat/inventory';
import { pointInPolygon } from '../src/sim/env/geometry';
import type { GameEvent } from '../src/sim/events';
import { openCache } from '../src/sim/loot/loot';
import type { Sim } from '../src/sim/sim';
import { BUILD, INVENTORY, MELEE, MOVEMENT, SALVAGE, SIM_DT, TOWER } from '../src/sim/tuning';
import type { Actor, ActorCommand, Piece, PieceType } from '../src/sim/types';
import type { Collider } from '../src/sim/world/collider';
import { BuildHud } from '../src/ui/hud/build';
import type { Frame as HudFrame } from '../src/ui/hud/frame';
import { Prompts } from '../src/ui/hud/prompts';
import { paintDynamic } from '../src/ui/map/image';
import { cmd, flatMap, makeSim } from './helpers';
import { FakeDocument, FakeTarget } from './inputFakes';

const map = buildIsland();
const PIECES: PieceType[] = ['wall', 'floor', 'ramp', 'roof'];
const FALL_TICKS = Math.round((TOWER.warnTime + TOWER.fallTime) / SIM_DT);

/** Every fall of every tower, as the island defines them. */
const FALLS = map.towers.flatMap((def) => ([0, 1] as const).map((way) => [def.falls[way].name, def.id, way] as const));

// Helpers ---------------------------------------------------------------------

type Parts = (Partial<ActorCommand> | null | undefined)[];

/** One tick with command overrides per actor id. */
function step(sim: Sim, ...parts: Parts): GameEvent[] {
  sim.step(sim.actors.map((a, i) => (parts[i] ? cmd(sim, a.id, parts[i]!) : null)));
  return sim.takeEvents();
}

function wait(sim: Sim, seconds: number): GameEvent[] {
  const events: GameEvent[] = [];
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) events.push(...step(sim));
  return events;
}

const ofType = <T extends GameEvent['type']>(events: GameEvent[], type: T) =>
  events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);
const notices = (events: GameEvent[]) => ofType(events, 'notice').map((e) => e.text);
const rejects = (events: GameEvent[]) => ofType(events, 'buildReject').map((e) => e.reason);
const bits = (...tiles: number[]) => tiles.reduce((m, t) => m | (1 << t), 0);

/** Stands an actor on whatever is under (x, z) looking down from `from`. */
function stand(sim: Sim, id: number, x: number, z: number, from = 100, yaw = 0): Actor {
  const a = sim.actor(id);
  sim.placeActor(a, v3(x, sim.world.groundAt(x, z, from, MOVEMENT.radius).y, z), yaw);
  return a;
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

function tileCentre(piece: Piece, tile: number): Vec3 {
  const q = tileQuad(piece, tile, piece.removed);
  return v3((q[0]!.x + q[2]!.x) / 2, (q[0]!.y + q[2]!.y) / 2, (q[0]!.z + q[2]!.z) / 2);
}

/** Places a slot for actor `id` through the placement the bots use. */
function put(sim: Sim, id: number, type: PieceType, gx: number, gz: number, y = 0): Piece {
  const a = sim.actor(id);
  const piece = sim.build.placeAt(a, sim.build.placementAt(a, type, gx, gz, 'x', 0, y));
  expect(piece, `${type} at ${gx},${gz},${y}`).not.toBeNull();
  sim.takeEvents();
  return piece!;
}

/** Centre of the build-grid cell in the middle of the practice build area. */
function yardCell(): { x: number; z: number } {
  const zone = map.practice.zones.buildArea;
  const centre = (lo: number, hi: number) => (Math.floor((lo + hi) / 2 / BUILD.cell) + 0.5) * BUILD.cell;
  return { x: centre(zone.minX, zone.maxX), z: centre(zone.minZ, zone.maxZ) };
}

/** Pieces that no chain of contacts ties to the ground or to the map. */
function floating(sim: Sim): number[] {
  const graph = new SupportGraph();
  const anchored = new Set<number>();
  for (const p of sim.build.pieces.values()) {
    graph.set(p.id, contactsOf(p, p.removed));
    if (isAnchored(sim.world, p, p.removed)) anchored.add(p.id);
  }
  const held = graph.reachable(anchored);
  return [...sim.build.pieces.keys()].filter((id) => !held.has(id));
}

/** Living actors whose body overlaps something solid, or who are under the ground. */
const embedded = (sim: Sim): number[] =>
  sim.actors
    .filter((a) => {
      if (!a.alive) return false;
      const hit = sim.world.overlapCylinder(a.pos.x, a.pos.z, a.pos.y + 0.05, a.pos.y + a.height - 0.05, MOVEMENT.radius - 0.03);
      return (hit !== null && hit !== 'terrain') || a.pos.y < sim.world.terrain.heightAt(a.pos.x, a.pos.z) - 0.3;
    })
    .map((a) => a.id);

/** How far an actor can get in the best of eight directions, jumping now and then. */
function escape(sim: Sim, id: number): number {
  const a = sim.actor(id);
  const from = { ...a.pos };
  let best = 0;
  for (let k = 0; k < 8 && best < 1.5; k++) {
    sim.placeActor(a, v3(from.x, from.y, from.z), (k * Math.PI) / 4);
    for (let i = 0; i < 60; i++) {
      step(sim, ...(Object.assign([], { [id]: { moveY: 1, jumpPressed: i % 25 === 10, jumpHeld: i % 25 >= 10 } }) as Parts));
    }
    best = Math.max(best, distXZ(a.pos, from));
  }
  return best;
}

function towerCollider(sim: Sim, tower: number, part: number): Collider {
  const found = [...sim.world.all()].find((c) => c.owner.kind === 'tower' && c.owner.id === tower && c.owner.part === part);
  expect(found, `tower ${tower} part ${part}`).toBeDefined();
  return found!;
}

function breakBrace(sim: Sim, tower: number, brace: 0 | 1, by: number | null = null): void {
  const c = towerCollider(sim, tower, brace);
  sim.damageCollider(c, TOWER.braceHp, by, v3(c.def.x, c.def.y0, c.def.z));
}

function collapse(sim: Sim, tower: number, way: 0 | 1): GameEvent[] {
  breakBrace(sim, tower, way);
  const events = sim.takeEvents();
  for (let i = 0; i <= FALL_TICKS; i++) events.push(...step(sim));
  expect(sim.env.towers.find((t) => t.id === tower)).toMatchObject({ phase: 'fallen', direction: way });
  return events;
}

/** Walks waypoints with ordinary movement commands. */
function walk(sim: Sim, id: number, points: Vec3[], limit = 40): { arrived: boolean; minY: number } {
  const a = sim.actor(id);
  let next = 0;
  let minY = a.pos.y;
  for (let i = 0; i < limit / SIM_DT && next < points.length; i++) {
    const p = points[next]!;
    if (distXZ(a.pos, p) < 0.6) {
      next++;
      continue;
    }
    step(sim, ...(Object.assign([], { [id]: { moveY: 1, yaw: yawFromDir(p.x - a.pos.x, p.z - a.pos.z) } }) as Parts));
    minY = Math.min(minY, a.pos.y);
  }
  return { arrived: next >= points.length, minY };
}

// DOM stand-ins for the HUD parts ----------------------------------------------

class FakeElement {
  children: FakeElement[] = [];
  className = '';
  textContent = '';
  innerHTML = '';
  offsetWidth = 0;
  dataset: Record<string, string> = {};
  style = { setProperty: () => {} };
  private readonly attrs = new Map<string, string>();
  classList = {
    contains: (c: string) => this.className.split(' ').includes(c),
    add: (c: string) => void this.classList.toggle(c, true),
    remove: (c: string) => void this.classList.toggle(c, false),
    toggle: (c: string, on = !this.classList.contains(c)) => {
      this.className = [...this.className.split(' ').filter((x) => x && x !== c), ...(on ? [c] : [])].join(' ');
      return on;
    },
  };
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
  }
  hasAttribute(k: string) {
    return this.attrs.has(k);
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  append(...nodes: (FakeElement | string)[]) {
    for (const n of nodes) {
      if (typeof n === 'string') this.textContent += n;
      else this.children.push(n);
    }
  }
  replaceChildren(...nodes: FakeElement[]) {
    this.children = [...nodes];
  }
  /** Text a player could read: hidden subtrees are left out. */
  visibleText(): string {
    if (this.hasAttribute('hidden')) return '';
    return [this.textContent, ...this.children.map((c) => c.visibleText())].filter(Boolean).join('|');
  }
}

const seen = (el: unknown) => (el as FakeElement).visibleText();

afterEach(() => void vi.unstubAllGlobals());

// Salvage ---------------------------------------------------------------------

describe('salvage', () => {
  it('harvests one full node by hand, which pays for a wall and a ramp, and says why when it runs out', () => {
    const sim = makeSim({ map });
    const a = sim.actor(0);
    const node = map.salvageNodes.find((n) => n.id === map.practice.salvageNodeId)!;
    const open = [0, 1, 2, 3, 4, 5, 6, 7]
      .map((k) => v3(node.x + Math.cos((k * Math.PI) / 4) * 1.4, node.y, node.z + Math.sin((k * Math.PI) / 4) * 1.4))
      .find((p) => sim.world.overlapCylinder(p.x, p.z, p.y + 0.05, p.y + 1.8, MOVEMENT.radius) === null)!;
    stand(sim, 0, open.x, open.z, node.y + 0.5);
    lookAt(sim, 0, v3(node.x, node.y + 0.6, node.z));
    expect(a.inventory.salvage).toBe(0);
    for (let i = 0; i < SALVAGE.nodeHits; i++) {
      step(sim, { meleePressed: true });
      wait(sim, MELEE.cooldown + 0.05);
    }
    expect(a.inventory.salvage).toBe(SALVAGE.nodeHits * SALVAGE.perHit);
    expect(sim.env.nodes.get(node.id)).toMatchObject({ destroyed: true });
    expect([...sim.world.all()].some((c) => c.owner.kind === 'node' && c.owner.id === node.id)).toBe(false);

    const cell = yardCell();
    stand(sim, 0, cell.x, cell.z, 100, 0);
    a.pitch = 0;
    step(sim, { buildTogglePressed: true });
    const events = [
      ...step(sim, { buildHold: 'wall', quickBuild: true }),
      ...step(sim),
      ...step(sim, { buildHold: 'ramp', quickBuild: true }),
      ...step(sim),
    ];
    expect(ofType(events, 'build').map((e) => e.piece)).toEqual(['wall', 'ramp']);
    expect(a.inventory.salvage).toBe(SALVAGE.nodeHits * SALVAGE.perHit - BUILD.cost.wall - BUILD.cost.ramp);
    expect([...sim.build.pieces.values()].map((p) => [p.type, p.owner])).toEqual([
      ['wall', 0],
      ['ramp', 0],
    ]);
    // The ramp climbs a level over the cell ahead.
    const ramp = [...sim.build.pieces.values()][1]!;
    const near = sim.world.groundAt(cell.x, (ramp.gz + 1) * BUILD.cell - 0.4, ramp.y + 5, 0.05).y;
    const far = sim.world.groundAt(cell.x, ramp.gz * BUILD.cell + 0.4, ramp.y + 5, 0.05).y;
    expect(far - near).toBeGreaterThan(2);

    expect(ofType([...step(sim, { buildHold: 'floor', quickBuild: true }), ...step(sim)], 'build')).toHaveLength(1);
    expect(a.inventory.salvage).toBe(0);
    expect(rejects(step(sim, { buildHold: 'roof', quickBuild: true }))).toEqual([BUILD_REASONS.salvage]);
    expect(sim.build.pieces.size).toBe(3);
  });

  it("spills a defeated rival's salvage plus the bonus, collected on contact up to the cap", () => {
    const sim = makeSim({ map, count: 2 });
    const cell = yardCell();
    const a = stand(sim, 0, cell.x, cell.z, 100, 0);
    const b = stand(sim, 1, cell.x, cell.z - 1.5, 100, Math.PI);
    a.inventory.salvage = INVENTORY.salvageMax - 50;
    b.inventory.salvage = 30;
    b.health = MELEE.damage;
    b.armor = 0;
    const events = [...step(sim, { meleePressed: true }), ...wait(sim, 0.4)];
    expect(ofType(events, 'eliminated')).toMatchObject([{ actor: 1, by: 0 }]);
    const pile = () => [...sim.loot.items.values()].filter((i) => i.content.kind === 'salvage');
    for (let i = 0; i < 180 && a.inventory.salvage < INVENTORY.salvageMax; i++) {
      const at = pile()[0]!.pos;
      step(sim, { moveY: 1, walk: true, yaw: yawFromDir(at.x - a.pos.x, at.z - a.pos.z) });
    }
    expect(a.inventory.salvage).toBe(INVENTORY.salvageMax);
    expect(pile().map((i) => i.content)).toEqual([{ kind: 'salvage', count: 30 + SALVAGE.eliminationBonus - 50 }]);
  });
});

// Placement limits and contests ------------------------------------------------

describe('building limits', () => {
  it('keeps both tower hinges clear on the island: every piece type is refused with a reason and no charge', () => {
    const sim = makeSim({ map });
    const a = sim.actor(0);
    a.inventory.salvage = 500;
    step(sim, { buildTogglePressed: true });
    for (const tower of map.towers) {
      const zone = map.protectedZones.find((z) => Math.hypot(z.x - tower.base.x, z.z - tower.base.z) < 1)!;
      expect(zone, tower.name).toBeDefined();
      const refused = new Set<PieceType>();
      for (const type of PIECES) {
        for (let k = 0; k < 16 && !refused.has(type); k++) {
          const angle = (k * Math.PI) / 8;
          const r = zone.radius + 1;
          const x = tower.base.x + Math.cos(angle) * r;
          const z = tower.base.z + Math.sin(angle) * r;
          stand(sim, 0, x, z, tower.base.y + 1, yawFromDir(-Math.cos(angle), -Math.sin(angle)));
          const target = sim.build.target(a, type);
          if (inProtectedZone(map.protectedZones, target)) expect(target.valid).toBe(false);
          if (target.reason !== BUILD_REASONS.protected) continue;
          expect(rejects(step(sim, { buildHold: type, quickBuild: true }))).toEqual([BUILD_REASONS.protected]);
          step(sim);
          refused.add(type);
        }
      }
      expect([...refused].sort(), tower.name).toEqual([...PIECES].sort());
    }
    expect(sim.build.pieces.size).toBe(0);
    expect(a.inventory.salvage).toBe(500);
  });

  it('range-checks edits: none starts out of reach, and walking away drops the one in progress', () => {
    const sim = makeSim({ count: 1 });
    const a = sim.actor(0);
    a.inventory.salvage = 100;
    sim.placeActor(a, v3(2, 0, 2), 0);
    const wall = put(sim, 0, 'wall', 0, 0);
    sim.placeActor(a, v3(2, 0, BUILD.editReach + 2), 0);
    lookAt(sim, 0, v3(2, 1.5, 0));
    expect(notices(step(sim, { editPressed: true }))).toEqual([EDIT_REASONS.far]);
    expect(a.mode).toBe('combat');

    sim.placeActor(a, v3(2, 0, 2.5), 0);
    lookAt(sim, 0, v3(2, 1.5, 0));
    step(sim, { editPressed: true });
    step(sim, { editSelectPressed: true, editSelectHeld: true });
    step(sim);
    expect(a.edit?.selection).not.toBe(0);
    const events: GameEvent[] = [];
    for (let i = 0; i < 300 && a.mode === 'edit'; i++) events.push(...step(sim, { moveY: -1 }));
    expect(notices(events)).toEqual([EDIT_REASONS.far]);
    expect(a.pos.z).toBeGreaterThan(BUILD.editReach);
    expect(a.mode).toBe('combat');
    step(sim, { editConfirmPressed: true });
    expect(wall).toMatchObject({ removed: 0, version: 1 });
  });

  it("refuses the owner's pending edit once a rival has shot the wall down and taken the slot", () => {
    const sim = makeSim({ count: 2 });
    const [a, b] = sim.actors as [Actor, Actor];
    a.inventory.salvage = b.inventory.salvage = 100;
    sim.placeActor(a, v3(2, 0, 2.5), 0);
    sim.placeActor(b, v3(2, 0, -3), Math.PI);
    const wall = put(sim, 0, 'wall', 0, 0);
    giveContent(sim, b, weaponStack('carbine'));
    lookAt(sim, 0, v3(2, 1.5, 0));
    step(sim, { editPressed: true });
    expect(a.edit?.pieceId).toBe(wall.id);
    step(sim, { editSelectPressed: true, editSelectHeld: true });
    step(sim);

    lookAt(sim, 1, v3(2, 1.5, 0));
    const events: GameEvent[] = [];
    for (let i = 0; i < 900 && sim.build.pieces.has(wall.id); i++) events.push(...step(sim, null, { fire: true, firePressed: i % 8 === 0 }));
    events.push(...step(sim));
    expect(ofType(events, 'pieceDestroyed')).toMatchObject([{ pieceId: wall.id, by: 1, collapse: false }]);
    expect(notices(events)).toEqual([EDIT_REASONS.gone]);
    expect(a).toMatchObject({ mode: 'combat', edit: null });

    step(sim, null, { buildTogglePressed: true });
    step(sim, null, { buildHold: 'wall', quickBuild: true });
    const [rebuilt] = [...sim.build.pieces.values()];
    expect(rebuilt).toMatchObject({ type: 'wall', gx: 0, gz: 0, axis: 'x', owner: 1, removed: 0 });
    step(sim, { editConfirmPressed: true });
    expect(sim.build.tryEdit(a, wall.id, bits(4))).toBe(EDIT_REASONS.gone);
    expect(sim.build.tryEdit(a, rebuilt!.id, bits(4))).toBe(EDIT_REASONS.owner);
    lookAt(sim, 0, v3(2, 1.5, 0));
    expect(notices(step(sim, { editPressed: true }))).toEqual([EDIT_REASONS.owner]);
    expect(rebuilt).toMatchObject({ removed: 0, version: 1 });
    expect([a.inventory.salvage, b.inventory.salvage]).toEqual([100 - BUILD.cost.wall, 100 - BUILD.cost.wall]);
  });
});

// Preview ----------------------------------------------------------------------

describe('placement preview', () => {
  it('places exactly the shape the preview showed, for every piece at every quarter turn', () => {
    const sim = makeSim({ count: 1 });
    const a = sim.actor(0);
    step(sim, { buildTogglePressed: true });
    for (const [row, type] of PIECES.entries()) {
      for (let turns = 0; turns < 4; turns++) {
        a.inventory.salvage = INVENTORY.salvageMax;
        sim.placeActor(a, v3(2 + 12 * turns, 0, 2 + 12 * row), 0);
        // A roof sits on top of a level, so give this one a wall to rest on.
        if (type === 'roof') put(sim, 0, 'wall', 3 * turns, 3 * row - 1);
        const [pieces, salvage] = [sim.build.pieces.size, a.inventory.salvage];
        step(sim, { buildHold: type });
        for (let k = 0; k < turns; k++) step(sim, { buildHold: type, rotatePressed: true });
        const preview = sim.build.target(a, type);
        expect([type, turns, preview.reason]).toEqual([type, turns, '']);
        // What the ghost draws. Looking at it costs nothing and builds nothing.
        const ghost = sim.build.shapes(preview, 0, false);
        expect([sim.build.pieces.size, a.inventory.salvage]).toEqual([pieces, salvage]);
        step(sim);
        expect([sim.build.pieces.size, a.inventory.salvage]).toEqual([pieces + 1, salvage - BUILD.cost[type]]);
        const piece = [...sim.build.pieces.values()].at(-1)!;
        expect(piece).toMatchObject({ type, gx: preview.gx, gz: preview.gz, axis: preview.axis, y: preview.y, rot: preview.rot });
        const solid = [...sim.world.all()].filter((c) => c.owner.kind === 'piece' && c.owner.id === piece.id).map((c) => c.def);
        expect(solid).toEqual(ghost);
      }
    }
  });
});

// Editing ----------------------------------------------------------------------

describe('edits', () => {
  it('opens bullets, sight, the body and the bot route on the very tick the edit is confirmed', () => {
    const long = { shape: 'box' as const, z: 0, y0: 0, y1: 12, hx: 15, hz: 0.15, surface: 'stone' as const, visual: 'stone' as const };
    const sim = makeSim({ map: flatMap({ colliders: [{ ...long, x: -15 }, { ...long, x: 19 }] }) });
    const a = sim.actor(0);
    a.inventory.salvage = 100;
    sim.placeActor(a, v3(2, 0, 2.5), 0);
    const wall = put(sim, 0, 'wall', 0, 0);
    const [from, to] = [v3(2, 0, 3), v3(2, 0, -3)];
    const low = (z: number) => v3(1.5, 1.2, z);
    expect(sim.nav.pathLength(from, to)!).toBeGreaterThan(40);
    expect(sim.world.segmentClear(low(2), low(-2), 'shots')).toBe(false);
    expect(sim.world.segmentClear(low(2), low(-2), 'sight')).toBe(false);

    lookAt(sim, 0, tileCentre(wall, 4));
    step(sim, { editPressed: true });
    lookAt(sim, 0, tileCentre(wall, 3));
    step(sim, { editSelectPressed: true, editSelectHeld: true });
    for (const tile of [4, 7, 6]) {
      lookAt(sim, 0, tileCentre(wall, tile));
      step(sim, { editSelectHeld: true });
    }
    step(sim);
    expect(a.edit?.selection).toBe(bits(3, 4, 6, 7));
    expect(sim.nav.pathLength(from, to)!).toBeGreaterThan(40);

    expect(ofType(step(sim, { editConfirmPressed: true }), 'edit')).toHaveLength(1);
    // No further tick has run.
    expect(sim.world.segmentClear(low(2), low(-2), 'shots')).toBe(true);
    expect(sim.world.segmentClear(low(2), low(-2), 'sight')).toBe(true);
    expect(sim.world.overlapCylinder(1.33, 0, 0.02, 1.8, MOVEMENT.radius)).toBeNull();
    expect(sim.nav.pathLength(from, to)!).toBeLessThan(10);
    sim.placeActor(a, v3(1.33, 0, 3), 0);
    expect(walk(sim, 0, [v3(1.33, 0, -3)], 3).arrived).toBe(true);
  });

  it('lets a body through only open doors, passages, wide windows and lowered walls', () => {
    /** For each column of the wall: walk through, get over with a jump from the foot of it, or neither. */
    const crossing = (mask: number, x: number): string => {
      for (const jump of [false, true]) {
        const sim = makeSim({ count: 1 });
        const a = sim.actor(0);
        a.inventory.salvage = 100;
        sim.placeActor(a, v3(2, 0, 2), 0);
        // Flanked, so that even a passage that takes both posts has something to hang from.
        put(sim, 0, 'wall', -1, 0);
        put(sim, 0, 'wall', 1, 0);
        const wall = put(sim, 0, 'wall', 0, 0);
        expect(sim.build.applyEdit(a, wall.id, mask)).toBe(true);
        if (isDoorPattern(mask)) sim.build.toggleDoor(a, wall.id);
        sim.placeActor(a, v3(x, 0, 3), 0);
        let jumped = false;
        for (let i = 0; i < 150; i++) {
          const leap: boolean = jump && !jumped && a.grounded && a.pos.z < 0.75;
          jumped ||= leap;
          step(sim, { moveY: 1, yaw: 0, jumpPressed: leap, jumpHeld: leap });
          if (a.pos.z < -0.5) return jump ? 'jump' : 'walk';
        }
      }
      return '-';
    };
    const got: Record<string, string> = {};
    for (let mask = 1; mask < 512; mask++) {
      if (!isAllowedPattern('wall', mask)) continue;
      const name = [0, 1, 2, 3, 4, 5, 6, 7, 8].filter((i) => mask & (1 << i)).join('');
      got[name] = [2 / 3, 2, 10 / 3].map((x) => crossing(mask, x)).join(' ');
    }
    expect(got).toEqual({
      // Lowered walls are climbed or vaulted anywhere along them.
      '012': 'jump jump jump',
      '012345': 'jump jump jump',
      // Firing ports: no way through.
      '3': '- - -',
      '4': '- - -',
      '5': '- - -',
      '35': '- - -',
      // Wide windows can be vaulted where they are open.
      '34': 'jump jump -',
      '45': '- jump jump',
      '345': 'jump jump jump',
      // Doors and passages are walked through where they are open.
      '36': 'walk - -',
      '47': '- walk -',
      '58': '- - walk',
      '3467': 'walk walk -',
      '4578': '- walk walk',
      '345678': 'walk walk walk',
    });
  });

  it('refuses a ramp reversal that would run through a player and keeps the old ramp', () => {
    const sim = makeSim({ count: 2 });
    const [a, b] = sim.actors as [Actor, Actor];
    a.inventory.salvage = 100;
    sim.placeActor(a, v3(2, 0, 2), 0);
    sim.placeActor(b, v3(10, 0, 10), 0);
    const ramp = put(sim, 0, 'ramp', 0, -1);
    sim.placeActor(b, v3(2, 0.6, -0.8), 0);
    wait(sim, 0.3);
    const height = (z: number) => sim.world.groundAt(2, z, 8, 0.05).y;
    expect(height(-0.4)).toBeLessThan(0.5);

    lookAt(sim, 0, v3(3.5, 1.5, -2));
    step(sim, { editPressed: true });
    expect(a.edit?.pieceId).toBe(ramp.id);
    step(sim, { editSelectPressed: true, editSelectHeld: true });
    step(sim);
    expect(a.edit?.selection).toBe(1);
    expect(notices(step(sim, { editConfirmPressed: true }))).toEqual([EDIT_REASONS.occupied]);
    expect(ramp).toMatchObject({ removed: 0, version: 1 });
    expect(height(-0.4)).toBeLessThan(0.5);

    sim.placeActor(b, v3(10, 0, 10), 0);
    step(sim, { editConfirmPressed: true });
    expect(ramp.removed).toBe(1);
    expect(height(-0.4)).toBeGreaterThan(2.4);
  });

  it('refuses a floor reset while a player stands up through the hole', () => {
    const block = { shape: 'box' as const, x: 1, z: -3, y0: 0, y1: 1.9, hx: 0.7, hz: 0.7, surface: 'stone' as const, visual: 'stone' as const };
    const sim = makeSim({ map: flatMap({ colliders: [block] }), count: 2 });
    const [a, b] = sim.actors as [Actor, Actor];
    a.inventory.salvage = 100;
    sim.placeActor(a, v3(2, 0, 2), 0);
    sim.placeActor(b, v3(10, 0, 10), 0);
    put(sim, 0, 'wall', 0, 0);
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    expect(sim.build.applyEdit(a, floor.id, bits(0))).toBe(true);
    sim.placeActor(b, v3(1, 1.9, -3), 0);
    sim.placeActor(a, v3(3, 0, -1), 0);
    wait(sim, 0.3);
    expect(b.pos.y).toBeCloseTo(1.9, 1);

    lookAt(sim, 0, v3(3, 3, -1));
    step(sim, { editPressed: true });
    expect(a.edit?.pieceId).toBe(floor.id);
    expect(notices(step(sim, { editResetPressed: true }))).toEqual([EDIT_REASONS.occupied]);
    expect(floor.removed).toBe(bits(0));

    sim.placeActor(b, v3(10, 0, 10), 0);
    step(sim, { editResetPressed: true });
    expect(floor.removed).toBe(0);
    expect(a.mode).toBe('combat');
  });

  it('builds roofs that rise to a peak', () => {
    const sim = makeSim({ count: 1 });
    const a = sim.actor(0);
    a.inventory.salvage = 100;
    sim.placeActor(a, v3(2, 0, 2), 0);
    put(sim, 0, 'wall', 0, 0);
    put(sim, 0, 'roof', 0, -1, 3);
    const height = (x: number, z: number) => sim.world.groundAt(x, z, 20, 0.05).y;
    const eaves = Math.max(height(0.2, -2), height(3.8, -2), height(2, -0.2), height(2, -3.8));
    expect(height(2, -2) - eaves).toBeGreaterThan(1);
  });
});

// Zero Build --------------------------------------------------------------------

describe('zero build on the island', () => {
  const salvageOnGround = (sim: Sim) => [...sim.loot.items.values()].filter((i) => i.content.kind === 'salvage').length;

  it('has no salvage anywhere: not on the ground, in caches, in nodes or on the fallen', () => {
    let inBuild = 0;
    for (const seed of [1, 2, 3, 4]) {
      for (const ruleset of ['build', 'zero'] as const) {
        const sim = makeSim({ map, ruleset, loot: true, seed, count: 2 });
        sim.loot.caches.forEach((_, i) => expect(openCache(sim, sim.actor(0), i)).toBe(true));
        if (ruleset === 'build') {
          inBuild += salvageOnGround(sim);
          expect(sim.env.nodes.size).toBe(map.salvageNodes.length);
          continue;
        }
        expect(salvageOnGround(sim)).toBe(0);
        expect(sim.env.nodes.size).toBe(0);
        const b = sim.actor(1);
        b.inventory.salvage = 100;
        sim.queueDamage({ target: 1, amount: 500, source: 0, cause: 'melee', weapon: null, headshot: false, pos: { ...b.pos }, sourcePos: { ...b.pos } });
        step(sim);
        expect(b.alive).toBe(false);
        expect(salvageOnGround(sim)).toBe(0);
      }
    }
    expect(inBuild).toBeGreaterThan(0);
  });

  it('ignores every build and edit command from players and bots alike, and keeps melee', () => {
    const sim = makeSim({ map, ruleset: 'zero', count: 2 });
    const cell = yardCell();
    stand(sim, 0, cell.x, cell.z, 100, 0);
    const bot = stand(sim, 1, cell.x, cell.z - 1.5, 100, Math.PI);
    expect(bot.isBot).toBe(true);
    for (const a of sim.actors) a.inventory.salvage = 300;
    const commands: Partial<ActorCommand>[] = [
      { buildTogglePressed: true },
      { selectPiece: 'wall' },
      { buildHold: 'wall', quickBuild: true },
      {},
      { buildHold: 'ramp' },
      {},
      { rotatePressed: true },
      { editPressed: true },
      { editSelectPressed: true, editSelectHeld: true },
      { editConfirmPressed: true },
      { editResetPressed: true },
      { repairPressed: true },
      { dismantlePressed: true },
    ];
    const events: GameEvent[] = [];
    for (const c of commands) events.push(...step(sim, c, c));
    expect(sim.build.pieces.size).toBe(0);
    for (const a of sim.actors) expect(a).toMatchObject({ mode: 'combat', edit: null, inventory: { salvage: 300 } });
    expect(events.filter((e) => ['build', 'buildReject', 'edit', 'repair', 'door'].includes(e.type))).toEqual([]);
    for (const type of PIECES) {
      expect(sim.build.target(bot, type).reason).toBe(BUILD_REASONS.disabled);
      expect(sim.build.place(bot, type)).toBeNull();
      expect(sim.build.placeAt(bot, sim.build.placementAt(bot, type, Math.floor(cell.x / 4), Math.floor(cell.z / 4) - 1, 'x', 0))).toBeNull();
    }
    expect(bot.inventory.salvage).toBe(300);

    const swing = [...step(sim, { meleePressed: true }), ...wait(sim, 0.4)];
    expect(ofType(swing, 'hit')).toMatchObject([{ actor: 1, attacker: 0, cause: 'melee', amount: MELEE.damage }]);
  });
});

// Wind towers ------------------------------------------------------------------

describe('wind towers on the island', () => {
  /** Standing room inside a landing footprint, on a grid. */
  function footprintSpots(sim: Sim, tower: number, way: 0 | 1): Vec3[] {
    const def = map.towers[tower]!;
    const outline = def.falls[way].footprint;
    const xs = outline.map((p) => p.x);
    const zs = outline.map((p) => p.z);
    const spots: Vec3[] = [];
    for (let x = Math.min(...xs) + 0.5; x < Math.max(...xs); x += 3) {
      for (let z = Math.min(...zs) + 0.5; z < Math.max(...zs); z += 2) {
        if (!pointInPolygon(x, z, outline)) continue;
        const y = sim.world.groundAt(x, z, def.base.y + 1, MOVEMENT.radius).y;
        if (sim.world.overlapCylinder(x, z, y + 0.05, y + MOVEMENT.standHeight, MOVEMENT.radius) !== null) continue;
        if (y > map.waterLevel) spots.push(v3(x, y, z));
      }
    }
    return spots;
  }

  /** Has actor `id` build whatever will stand in the footprint. */
  function clutter(sim: Sim, id: number, tower: number, way: 0 | 1): number {
    const def = map.towers[tower]!;
    const outline = def.falls[way].footprint;
    const a = sim.actor(id);
    const xs = outline.map((p) => p.x);
    const zs = outline.map((p) => p.z);
    const types: PieceType[] = ['floor', 'wall', 'ramp', 'wall'];
    let placed = 0;
    let n = 0;
    for (let gx = Math.floor(Math.min(...xs) / 4); gx <= Math.floor(Math.max(...xs) / 4); gx++) {
      for (let gz = Math.floor(Math.min(...zs) / 4); gz <= Math.floor(Math.max(...zs) / 4); gz++) {
        if (!pointInPolygon(gx * 4 + 2, gz * 4 + 2, outline)) continue;
        for (let k = 0; k < 4; k++) {
          a.inventory.salvage = 500;
          stand(sim, id, gx * 4 + 2, gz * 4 + 5.5);
          if (sim.build.placeAt(a, sim.build.placementAt(a, types[n % 4]!, gx, gz, n % 2 ? 'x' : 'z', 0))) placed++;
          n++;
        }
      }
    }
    sim.takeEvents();
    return placed;
  }

  it.each(FALLS)('%s: aiming at its brace previews it, and real shots there commit that fall', (name, tower, way) => {
    const def = map.towers[tower]!;
    const c = def.braces[way].collider;
    const sim = makeSim({ map });
    const a = stand(sim, 0, c.x - 8, c.z + Math.sign(c.z - def.base.z) * 3);
    expect(pointInPolygon(a.pos.x, a.pos.z, def.falls[way].footprint)).toBe(false);
    giveContent(sim, a, weaponStack('carbine'));
    lookAt(sim, 0, v3(c.x, c.y0 + 1.3, c.z));
    expect(sim.env.aimedBrace(a)).toEqual({ tower, brace: way });
    expect(sim.env.braceInfo(tower, way)).toMatchObject({ name, footprint: def.falls[way].footprint, path: def.falls[way].path });
    // Nothing fires until the freshly equipped weapon is up.
    wait(sim, 1);

    const events: GameEvent[] = [];
    for (let i = 0; i < 600 && sim.env.towers[tower]!.phase === 'standing'; i++) events.push(...step(sim, { aim: true, fire: true, firePressed: i % 8 === 0 }));
    expect(ofType(events, 'braceHit').length).toBeGreaterThan(1);
    expect(ofType(events, 'towerWarning')).toMatchObject([{ tower, direction: way, by: 0 }]);
  });

  it.each(FALLS)('%s: warns those below, then lands without hurting, burying or leaving anything floating', (_, tower, way) => {
    const def = map.towers[tower]!;
    const fall = def.falls[way];
    const spots = footprintSpots(makeSim({ map }), tower, way);
    expect(spots.length).toBeGreaterThan(8);
    // Actor 0 builds, the last one stays well clear, the rest wait underneath.
    const sim = makeSim({ map, count: spots.length + 2 });
    const bystander = spots.length + 1;
    stand(sim, bystander, def.base.x - 40, def.base.z + 3);
    spots.forEach((p, i) => sim.placeActor(sim.actor(i + 1), v3(p.x, p.y, p.z), 0));
    expect(clutter(sim, 0, tower, way)).toBeGreaterThan(4);
    stand(sim, 0, def.base.x - 40, def.base.z);
    wait(sim, 0.5);
    expect(embedded(sim)).toEqual([]);
    const health = sim.actors.map((a) => a.health);
    const under = sim.actors.filter((a) => pointInPolygon(a.pos.x, a.pos.z, fall.footprint)).map((a) => a.id);

    breakBrace(sim, tower, way);
    expect(ofType(sim.takeEvents(), 'notice').filter((e) => e.text.startsWith('Tower falling')).map((e) => e.actor).sort((x, y) => x - y)).toEqual(under);
    expect(sim.env.fallWarning(sim.actor(under[0]!).pos)!.timeLeft).toBeCloseTo(TOWER.warnTime + TOWER.fallTime, 1);
    expect(sim.env.fallWarning(sim.actor(bystander).pos)).toBeNull();
    expect(sim.env.liftInfo()[tower]).toMatchObject({ updraft: null, perch: null });
    expect(sim.env.updraftAt(v3(def.updraft.x, def.updraft.y0 + 3, def.updraft.z))).toBe(false);
    wait(sim, TOWER.warnTime + TOWER.fallTime + 1.5);

    expect(sim.env.towers[tower]).toMatchObject({ phase: 'fallen', direction: way });
    expect(sim.actors.map((a) => a.health)).toEqual(health);
    expect(embedded(sim)).toEqual([]);
    const left = [...sim.world.all()].filter((c) => c.owner.kind === 'tower' && c.owner.id === tower);
    expect(left).toHaveLength(fall.colliders.length);
    expect(left.every((c) => c.owner.part! >= 20)).toBe(true);
    expect(sim.build.destroyOverlapping(fall.colliders, null)).toBe(0);
    expect(floating(sim)).toEqual([]);
    expect([...sim.build.pieces.values()].filter((p) => p.collapseTimer !== null)).toEqual([]);
    expect(under.filter((id) => escape(sim, id) < 1.5)).toEqual([]);
  });

  it.each(FALLS)('%s: is walked from each bank, carries the bot route and leaves a longer way round', (_, tower, way) => {
    const fall = map.towers[tower]!.falls[way];
    const sim = makeSim({ map });
    const [first, last] = [fall.path[0]!, fall.path.at(-1)!];
    const standingWay = sim.nav.pathLength(first, last);
    collapse(sim, tower, way);
    const span = sim.nav.pathLength(first, last)!;
    const around = sim.nav.pathLength(first, last, { permanentOnly: true })!;
    const direct = distXZ(first, last);
    expect(span).toBeLessThan(direct * 1.3 + 4);
    expect(around).toBeGreaterThan(span * 1.3);
    if (standingWay !== null) expect(standingWay).toBeGreaterThan(span * 1.3);

    for (const points of [fall.path, [...fall.path].reverse()]) {
      sim.placeActor(sim.actor(0), v3(points[0]!.x, sim.world.groundAt(points[0]!.x, points[0]!.z, points[0]!.y + 0.6, 0.3).y, points[0]!.z), 0);
      const lowest = Math.min(first.y, last.y) - 0.8;
      const result = walk(sim, 0, points.slice(1));
      expect(result.arrived).toBe(true);
      expect(result.minY).toBeGreaterThan(lowest);
    }
    expect(sim.actor(0).health).toBe(100);

    // It stays for the rest of the match, whatever is thrown at it.
    const parts = [...sim.world.all()].filter((c) => c.owner.kind === 'tower' && c.owner.id === tower);
    for (const c of parts) sim.damageCollider(c, 1e6, 0, v3(c.def.x, c.def.y0, c.def.z));
    wait(sim, 0.2);
    expect(parts.every((c) => sim.world.get(c.id) !== undefined)).toBe(true);
    expect(sim.nav.pathLength(first, last)).toBeCloseTo(span, 5);
  });

  it.each(FALLS)('%s: a bot crosses the landed span both ways', (_, tower, way) => {
    const path = map.towers[tower]!.falls[way].path;
    for (const [start, end] of [
      [path[0]!, path.at(-1)!],
      [path.at(-1)!, path[0]!],
    ]) {
      const sim = makeSim({ map });
      collapse(sim, tower, way);
      const from = sim.nav.nearest(start!)!;
      const goal = sim.nav.nearest(end!)!;
      sim.placeActor(sim.actor(0), from, 0);
      const bot = new Bot(sim, 0, SKILLS.normal, new Rng(1), v3());
      const a = sim.actor(0);
      let state = 'moving';
      let onSpan = 0;
      for (let i = 0; i < 40 / SIM_DT && state !== 'arrived' && state !== 'failed'; i++) {
        const frame: BotFrame = { sim, tick: sim.tick, time: sim.match.time, arena: null, paths: 1 };
        const intent = newIntent();
        state = bot.travel.go(frame, a, intent, goal, { radius: 1, sprint: true });
        sim.step([drive(bot, frame, intent)]);
        const floor = sim.world.groundAt(a.pos.x, a.pos.z, a.pos.y + 0.1, MOVEMENT.radius).collider;
        if (a.grounded && floor?.owner.kind === 'tower') onSpan++;
      }
      expect(state).toBe('arrived');
      expect(onSpan * SIM_DT).toBeGreaterThan(2);
      expect(a.health).toBe(100);
    }
  });

  it('honours one of two opposing braces broken by gunfire on the same tick, the same one every run', () => {
    const run = () => {
      const def = map.towers[0]!;
      const sim = makeSim({ map, count: 2, seed: 7 });
      def.braces.forEach((brace, i) => {
        const c = brace.collider;
        const a = stand(sim, i, c.x - 8, c.z + Math.sign(c.z - def.base.z) * 3);
        giveContent(sim, a, weaponStack('carbine'));
      });
      wait(sim, 1);
      def.braces.forEach((brace, i) => {
        const c = brace.collider;
        lookAt(sim, i, v3(c.x, c.y0 + 1.3, c.z));
        sim.damageCollider(towerCollider(sim, 0, i), TOWER.braceHp - 1, null, v3(c.x, c.y0, c.z));
      });
      sim.takeEvents();
      const shot = { aim: true, fire: true, firePressed: true };
      const events = step(sim, shot, shot);
      expect(ofType(events, 'shot')).toHaveLength(2);
      expect(ofType(events, 'braceHit')).toHaveLength(1);
      expect(ofType(events, 'towerWarning')).toHaveLength(1);
      const state = sim.env.towers[0]!;
      expect(state.braceHp[(1 - state.direction!) as 0 | 1]).toBe(1);
      return [state.direction, state.brokenBy];
    };
    const first = run();
    expect(first[1]).toBe(first[0]);
    expect(run()).toEqual(first);
  });

  it.each([
    ['Splitwater Mast', 0],
    ['Sunspire Mast', 1],
  ])('%s: a rider high in the lift, or on the perch, glides down unhurt', (_, tower) => {
    const def = map.towers[tower]!;
    for (const height of [8, 16, 24]) {
      const sim = makeSim({ map });
      const a = stand(sim, 0, def.updraft.x, def.updraft.z, def.base.y + 1);
      for (let i = 0; i < 600 && a.pos.y < def.base.y + height; i++) step(sim, {});
      expect(a.pos.y).toBeGreaterThanOrEqual(def.base.y + height);
      breakBrace(sim, tower, 0);
      const events = sim.takeEvents();
      for (let i = 0; i < 900 && !(a.grounded || a.move === 'swim'); i++) events.push(...step(sim));
      expect(ofType(events, 'deploy')).toHaveLength(1);
      expect(a.health).toBe(100);
    }
    const sim = makeSim({ map });
    const perch = sim.env.liftInfo()[tower]!.perch!;
    const a = sim.actor(0);
    sim.placeActor(a, v3(perch.x, perch.y, perch.z), 0);
    wait(sim, 0.3);
    expect(a.grounded).toBe(true);
    breakBrace(sim, tower, 0);
    wait(sim, TOWER.warnTime - 0.1);
    expect(a.pos.y).toBeCloseTo(perch.y, 1);
    for (let i = 0; i < 900 && !(a.pos.y < perch.y - 5 && a.grounded); i++) step(sim);
    expect(a.grounded).toBe(true);
    expect(a.health).toBe(100);
  });

  it('drops loot left on a perch instead of leaving it hanging', () => {
    for (const def of map.towers) {
      const sim = makeSim({ map });
      const perch = sim.env.liftInfo()[def.id]!.perch!;
      const item = sim.loot.add(v3(perch.x, perch.y, perch.z), weaponStack('carbine'), 'spawn');
      collapse(sim, def.id, 0);
      wait(sim, 2);
      const now = sim.loot.items.get(item.id)!.pos;
      expect(now.y).toBeLessThan(perch.y - 15);
      expect(Math.abs(now.y - sim.world.groundAt(now.x, now.z, now.y + 0.5, 0.1).y)).toBeLessThan(0.6);
    }
  });

  it('takes the mast off the minimap and draws the landed span instead', () => {
    const paint = (sim: Sim) => {
      const circles: string[] = [];
      const boxes: string[] = [];
      let at = '';
      const ctx = new Proxy({} as Record<string, unknown>, {
        get: (_, key) => (...args: number[]) => {
          if (key === 'translate') at = `${args[0]!.toFixed(1)},${args[1]!.toFixed(1)}`;
          if (key === 'arc') circles.push(at);
          if (key === 'fillRect') boxes.push(at);
        },
        set: () => true,
      });
      paintDynamic(ctx as unknown as CanvasRenderingContext2D, sim);
      return { circles, boxes };
    };
    const key = (p: { x: number; z: number }) => `${p.x.toFixed(1)},${p.z.toFixed(1)}`;
    const sim = makeSim({ map });
    const def = map.towers[0]!;
    const version = sim.env.version;
    expect(paint(sim).circles).toContain(key(def.base));
    for (const c of def.falls[1].colliders) expect(paint(sim).boxes).not.toContain(key(c));
    collapse(sim, 0, 1);
    expect(sim.env.version).toBeGreaterThan(version);
    const after = paint(sim);
    expect(after.circles).not.toContain(key(def.base));
    for (const c of def.falls[1].colliders) expect(after.boxes).toContain(key(c));
  });

  it('changes what gives cover: the air where the mast stood opens and the span blocks from below', () => {
    const def = map.towers[0]!;
    const sim = makeSim({ map });
    const high = (dx: number) => v3(def.base.x + dx, def.base.y + 8, def.base.z);
    const fall = def.falls[0];
    const mid = fall.path[Math.floor(fall.path.length / 2)]!;
    const above = v3(mid.x, mid.y + 1, mid.z);
    const below = v3(mid.x, mid.y - 4, mid.z);
    for (const filter of ['sight', 'shots'] as const) {
      expect(sim.world.segmentClear(high(-5), high(5), filter)).toBe(false);
      expect(sim.world.segmentClear(above, below, filter)).toBe(true);
    }
    collapse(sim, 0, 0);
    for (const filter of ['sight', 'shots'] as const) {
      expect(sim.world.segmentClear(high(-5), high(5), filter)).toBe(true);
      expect(sim.world.segmentClear(above, below, filter)).toBe(false);
    }
  });
});

// Wider destruction ------------------------------------------------------------

describe('warehouse bay collapse', () => {
  it('drops the roof on actors and builds without trapping, floating or leaving stale routes', () => {
    const supports = map.destructibles.filter((d) => {
      const c = d.colliders[0]!;
      return d.kind === 'support' && Math.abs(c.x - 131.4) < 0.1 && (Math.abs(c.z - 146.6) < 0.1 || Math.abs(c.z - 161.4) < 0.1);
    });
    expect(supports).toHaveLength(2);
    // Under the bay, on its roof, and one to build with.
    const places: [number, number, number][] = [
      [126, 3, 150], [128, 3, 152], [128, 3, 156], [126, 3, 158], [130, 3, 154], [130, 3, 158], [131, 3, 156],
      [128, 7.8, 150], [128, 7.8, 154], [130, 7.8, 156], [126, 7.8, 158],
    ];
    const sim = makeSim({ map, count: places.length + 1 });
    const builder = places.length;
    // Not a bot, so the placement rate limit does not apply to the set-up.
    sim.actor(builder).isBot = false;
    places.forEach(([x, y, z], i) => stand(sim, i, x, z, y + 0.5));
    // A floor and a wall on the roof, a ramp up there too, and a floor inside.
    const slots: [number, number, number, PieceType][] = [[126, 7.8, 150, 'floor'], [126, 7.8, 150, 'wall'], [128, 7.8, 156, 'ramp'], [130, 3, 150, 'floor']];
    for (const [x, y, z, type] of slots) {
      const b = stand(sim, builder, x, z, y + 0.5);
      b.inventory.salvage = 200;
      const gz = Math.floor(z / 4);
      if (!sim.build.placeAt(b, sim.build.placementAt(b, type, Math.floor(x / 4), gz - 1, 'x', 0))) {
        sim.build.placeAt(b, sim.build.placementAt(b, type, Math.floor(x / 4), gz, 'x', 0));
      }
    }
    expect(sim.build.pieces.size).toBe(slots.length);
    stand(sim, builder, 140, 156, 4);
    wait(sim, 0.5);
    const inside = v3(128, 4.6, 156);
    const outside = v3(137, 4.6, 156);
    const exit = sim.nav.nearest(v3(140, 3, 156))!;
    expect(sim.world.segmentClear(inside, outside, 'sight')).toBe(false);
    const onRoof = [7, 8, 9, 10];
    for (const i of onRoof) expect(sim.actor(i).pos.y).toBeGreaterThan(7.5);
    const health = sim.actors.map((a) => a.health);
    sim.takeEvents();

    for (const d of supports) {
      const c = [...sim.world.all()].find((c) => c.owner.kind === 'destructible' && c.owner.id === d.id)!;
      sim.damageCollider(c, d.hp, null, v3(c.def.x, c.def.y0, c.def.z));
    }
    const events = [...sim.takeEvents(), ...wait(sim, 5)];
    const gone = ofType(events, 'destructibleDestroyed').map((e) => e.id);
    expect(ofType(events, 'destructibleDestroyed').some((e) => e.collapse)).toBe(true);
    expect(gone.some((id) => map.destructibles[id]!.kind === 'roof')).toBe(true);
    // Nothing of what fell still collides; only rubble was added, and it is cover.
    expect([...sim.world.all()].filter((c) => c.owner.kind === 'destructible' && gone.includes(c.owner.id))).toEqual([]);
    expect([...sim.world.all()].some((c) => c.def.visual === 'rubble')).toBe(true);
    expect(sim.world.segmentClear(inside, outside, 'sight')).toBe(true);
    // Those on the roof came down with it, unhurt.
    for (const i of onRoof) expect(sim.actor(i).pos.y).toBeLessThan(4.5);
    expect(sim.actors.map((a) => a.health)).toEqual(health);
    expect(embedded(sim).filter((id) => id !== builder)).toEqual([]);
    expect(floating(sim)).toEqual([]);
    expect([...sim.build.pieces.values()].filter((p) => p.collapseTimer !== null)).toEqual([]);
    // Fresh routes out are really walkable: follow each with movement commands.
    for (let i = 0; i < places.length; i++) {
      const route = sim.nav.findPath(sim.actor(i).pos, exit);
      expect(route, `route for ${i}`).not.toBeNull();
      expect(walk(sim, i, route!.map((s) => v3(s.x, s.y, s.z)), 20).arrived, `walk ${i}`).toBe(true);
    }
  });

  it('keeps debris within a fixed budget', () => {
    const debris = new Debris(64);
    const colour = new Color(1, 1, 1);
    for (let i = 0; i < 1000; i++) debris.spawn(0, 5, 0, 1, 1, 1, 0.2, 0.2, 0.2, colour, 2);
    debris.update(SIM_DT);
    const mesh = (debris as unknown as { mesh: { count: number; instanceMatrix: { count: number } } }).mesh;
    expect(mesh.count).toBeLessThanOrEqual(64);
    expect(mesh.instanceMatrix.count).toBe(64);
    for (let i = 0; i < 200; i++) debris.update(SIM_DT * 2);
    expect(mesh.count).toBe(0);
  });
});

// Bots and routes --------------------------------------------------------------

describe('bots and destroyed routes', () => {
  it('gives up a climb when the lift it was walking to is destroyed', () => {
    const def = map.towers[0]!;
    /** A bot near the lift with a sniping rifle; null if this one never fancies the climb. */
    const run = (seed: number, breakIt: boolean) => {
      const sim = makeSim({ map, count: 1, seed: 3 });
      const a = sim.actor(0);
      a.isBot = true;
      stand(sim, 0, def.updraft.x - 30, def.updraft.z - 6);
      giveContent(sim, a, weaponStack('longrifle'));
      giveContent(sim, a, { kind: 'ammo', ammo: 'rifle', count: 40 });
      const bots = createBots(sim, { difficulty: 'normal', seed, botIds: [0] });
      const tick = () => {
        const commands: (ActorCommand | null)[] = [null];
        bots.commands(commands);
        sim.step(commands);
        bots.observe(sim.takeEvents());
      };
      for (let i = 0; i < 90; i++) tick();
      if (bots.debug(0)!.goal !== 'tower') return null;
      if (breakIt) breakBrace(sim, 0, 0);
      let highest = a.pos.y;
      let stillClimbing = 0;
      for (let i = 0; i < 12 / SIM_DT; i++) {
        tick();
        highest = Math.max(highest, a.pos.y);
        if (i > 60 && bots.debug(0)!.goal === 'tower') stillClimbing++;
      }
      return { highest, stillClimbing };
    };
    // Which bots climb is a matter of temperament, so take the first that does.
    let seed = 0;
    let control: ReturnType<typeof run> = null;
    while (!control && seed < 40) control = run(++seed, false);
    expect(control!.highest).toBeGreaterThan(def.base.y + 15);
    const after = run(seed, true)!;
    expect(after.stillClimbing).toBe(0);
    expect(after.highest).toBeLessThan(def.base.y + 4);
  });

  it('replans when the bridge it is heading for is destroyed, instead of walking off', () => {
    const height = (_x: number, z: number) => (z < -8 && z > -16 ? -20 : 0);
    const spots = [{ x: 0, y: 0, z: -30, landmark: null, role: 'weapon' as const }];
    const pit: Partial<MapData> = { lootSpots: spots };
    const sim = makeSim({ map: flatMap({ height, waterLevel: -100, extra: pit }), count: 2 });
    const [me, builder] = sim.actors as [Actor, Actor];
    builder.inventory.salvage = 500;
    builder.isBot = false;
    const bridge = [-3, -4].map((gz) => {
      sim.placeActor(builder, v3(2, 0, gz === -3 ? -6 : -18), 0);
      return put(sim, 1, 'floor', 0, gz, 0);
    });
    sim.placeActor(builder, v3(50, 0, 50), 0);
    sim.placeActor(me, v3(2, 0, 2), 0);
    sim.loot.add(v3(2, 0, -30), weaponStack('carbine'), 'spawn');
    const bots = createBots(sim, { difficulty: 'normal', seed: 5, botIds: [0] });
    const tick = () => {
      const commands: (ActorCommand | null)[] = [null, null];
      bots.commands(commands);
      sim.step(commands);
      bots.observe(sim.takeEvents());
    };
    for (let i = 0; i < 200 && bots.debug(0)!.path.length === 0; i++) tick();
    expect(bots.debug(0)!.path.length).toBeGreaterThan(0);
    for (let i = 0; i < 30; i++) tick();
    for (const piece of bridge) sim.build.damage(piece.id, 1e6, null);
    let lowest = me.pos.y;
    for (let i = 0; i < 6 / SIM_DT; i++) {
      tick();
      lowest = Math.min(lowest, me.pos.y);
    }
    expect(lowest).toBeGreaterThan(-0.5);
    expect(me.health).toBe(100);
  });
});

// What the player is told --------------------------------------------------------

describe('building and tower feedback', () => {
  function screen(sim: Sim) {
    vi.stubGlobal('document', { createElement: () => new FakeElement(), createElementNS: () => new FakeElement() });
    const settings = defaultSettings();
    const storage = { getItem: () => null, setItem: () => {} };
    const input = createInputSystem(new FakeTarget(), settings, { getGamepads: () => [], document: new FakeDocument(), storage });
    return (id: number) => {
      const viewer = sim.actor(id);
      const ctx = { localId: id, input, settings, viewYaw: viewer.yaw, mode: { banner: null } };
      return { sim, viewer, local: viewer, self: true, overlay: null, time: sim.match.time, dt: SIM_DT, ctx } as unknown as HudFrame;
    };
  }

  it('shows the health and owner of the targeted piece, a collapse warning, and a symbol with every refusal', () => {
    const sim = makeSim({ count: 2 });
    const [a, b] = sim.actors as [Actor, Actor];
    a.name = 'Ada';
    a.inventory.salvage = 100;
    sim.placeActor(a, v3(2, 0, 2), 0);
    sim.placeActor(b, v3(20, 0, 20), 0);
    const frame = screen(sim);
    const hud = new BuildHud();
    const wall = put(sim, 0, 'wall', 0, 0);
    const floor = put(sim, 0, 'floor', 0, -1, 3);
    sim.build.damage(wall.id, 50, null);

    step(sim, { buildTogglePressed: true });
    lookAt(sim, 0, v3(2, 1.5, 0));
    hud.update(frame(0));
    expect(seen(hud.target)).toContain(`Yours|${BUILD.hp.wall - 50} / ${BUILD.hp.wall}`);
    expect(seen(hud.target)).not.toContain('Collapsing');

    sim.placeActor(b, v3(2, 0, -6), Math.PI);
    lookAt(sim, 1, v3(2, 1.5, 0));
    hud.update(frame(1));
    expect(seen(hud.target)).toMatch(/Ada.s\|150 \/ 200/);

    expect(sim.build.target(a, 'wall').reason).toBe(BUILD_REASONS.duplicate);
    hud.update(frame(0));
    expect(seen(hud.failure)).toContain(BUILD_REASONS.duplicate);
    expect((hud.failure as unknown as FakeElement).children[0]!.innerHTML).toContain('<svg');

    a.inventory.salvage = 0;
    const [reason] = rejects(step(sim, { selectPiece: 'roof' }).concat(step(sim, { buildHold: 'roof', quickBuild: true })));
    expect(reason).toBe(BUILD_REASONS.salvage);
    hud.reject(reason!, sim.match.time);
    hud.update(frame(0));
    expect(seen(hud.failure)).toContain(BUILD_REASONS.salvage);

    sim.build.damage(wall.id, wall.hp, null);
    expect(floor.collapseTimer).toBeCloseTo(BUILD.collapseWarning, 5);
    lookAt(sim, 0, v3(2, 3, -2));
    hud.update(frame(0));
    expect(seen(hud.target)).toContain('Collapsing');
  });

  it('draws the landing footprint and direction of the aimed brace, and keeps it up while the mast falls', () => {
    const paint: Record<string, unknown> = new Proxy({}, { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => paint), set: (t: Record<string, unknown>, k: string, v) => ((t[k] = v), true) });
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => paint }) });
    const sim = makeSim({ map });
    const overlay = new OverlayView(map);
    overlay.setSim(sim);
    const def = map.towers[0]!;
    /** Extent in plan of everything drawn flat on the ground. */
    const drawn = (bracePreview: { tower: number; brace: 0 | 1 } | null) => {
      const view = { buildPreview: null, editOverlay: null, bracePreview, targetedPiece: null, waypoint: null, debugPath: null };
      overlay.update(SIM_DT, view as unknown as ViewState, sim.actor(0), new Vector3());
      const { mesh } = (overlay as unknown as { ground: { mesh: Mesh } }).ground;
      if (!mesh.visible) return null;
      const position = mesh.geometry.getAttribute('position');
      const points = Array.from({ length: mesh.geometry.drawRange.count }, (_, i) => ({ x: position.getX(i), z: position.getZ(i) }));
      return bounds(points);
    };
    const bounds = (points: readonly { x: number; z: number }[]) => {
      const xs = points.map((p) => p.x);
      const zs = points.map((p) => p.z);
      return [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)].map((n) => Math.round(n * 10) / 10);
    };
    expect(drawn(null)).toBeNull();
    for (const way of [0, 1] as const) expect(drawn({ tower: 0, brace: way })).toEqual(bounds(def.falls[way].footprint));
    breakBrace(sim, 0, 1);
    expect(drawn(null)).toEqual(bounds(def.falls[1].footprint));
    wait(sim, TOWER.warnTime + TOWER.fallTime + 0.1);
    expect(drawn(null)).toBeNull();
  });

  it("names the brace under the crosshair, its symbol and the fall it would cause, before anything is shot", () => {
    const sim = makeSim({ map });
    const frame = screen(sim);
    const prompts = new Prompts();
    const panel = () => seen((prompts as unknown as { brace: FakeElement }).brace);
    for (const def of map.towers) {
      for (const way of [0, 1] as const) {
        const c = def.braces[way].collider;
        stand(sim, 0, c.x - 8, c.z + Math.sign(c.z - def.base.z) * 3);
        lookAt(sim, 0, v3(c.x, c.y0 + 1.3, c.z));
        prompts.update(frame(0));
        expect(panel()).toContain(def.braces[way].symbol);
        expect(panel()).toContain(def.braces[way].label);
        expect(panel()).toContain(`mast falls to form the ${def.falls[way].name}`);
        expect(panel()).toContain(def.falls[way].hint);
      }
    }
    sim.actor(0).pitch = 1.3;
    prompts.update(frame(0));
    expect(panel()).toBe('');
  });
});
