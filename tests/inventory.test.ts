import { describe, expect, it } from 'vitest';
import type { MapData } from '../src/map/types';
import { dist, v3 } from '../src/shared/math';
import { giveContent, pickupPreview, weaponStack } from '../src/sim/combat/inventory';
import { isBuried } from '../src/sim/combat/placement';
import type { GameEvent } from '../src/sim/events';
import { describePrompt, findInteraction } from '../src/sim/loot/loot';
import type { Sim } from '../src/sim/sim';
import { INVENTORY, LOOT, SALVAGE } from '../src/sim/tuning';
import type { Actor, ActorCommand, ItemStack, LootContent, LootItem, Ruleset } from '../src/sim/types';
import type { ColliderDef } from '../src/sim/world/collider';
import { cmd, flatMap, makeSim } from './helpers';

/** One tick with the given commands (by actor id), returning the events. */
function step(sim: Sim, inputs: Record<number, Partial<ActorCommand>> = {}): GameEvent[] {
  sim.step(sim.actors.map((a) => (inputs[a.id] ? cmd(sim, a.id, inputs[a.id]!) : null)));
  return sim.takeEvents();
}

const interact = (sim: Sim, id = 0) => step(sim, { [id]: { interactPressed: true } });

const drop = (sim: Sim, x: number, z: number, content: LootContent): LootItem => sim.loot.add(v3(x, 0, z), content, 'spawn');

const items = (sim: Sim) => [...sim.loot.items.values()];

const bar = (a: Actor) =>
  a.inventory.slots.map((s: ItemStack | null) => (!s ? null : s.kind === 'weapon' ? s.id : `${s.id}x${s.count}`));

const gel = (count: number): LootContent => ({ kind: 'consumable', id: 'mend', count });

/** A player at the origin facing north. */
function solo(opts: { ruleset?: Ruleset; map?: MapData } = {}) {
  const sim = makeSim(opts);
  const me = sim.actor(0);
  return { sim, me };
}

/** Fills all five slots. */
function fullBar(sim: Sim, me: Actor, mends = 4): void {
  const load: LootContent[] = [
    gel(mends),
    weaponStack('carbine'),
    weaponStack('scattergun', 0, 4),
    weaponStack('longrifle'),
    { kind: 'consumable', id: 'cell', count: 1 },
  ];
  for (const c of load) expect(giveContent(sim, me, c)).toBeNull();
}

describe('pickups', () => {
  it('puts weapons into free slots while keeping the held one', () => {
    const { sim, me } = solo();
    drop(sim, 0, -1, weaponStack('carbine', 0, 12));
    const events = interact(sim);
    expect(bar(me)).toEqual(['carbine', null, null, null, null]);
    expect(me.inventory.active).toBe(0);
    expect(events.filter((e) => e.type === 'pickup')).toMatchObject([{ auto: false, content: { kind: 'weapon', mag: 12 } }]);
    expect(me.stats.firstWeaponTime).toBeCloseTo(sim.match.time);
    drop(sim, 0, -1, weaponStack('longrifle'));
    interact(sim);
    expect(bar(me)).toEqual(['carbine', 'longrifle', null, null, null]);
    expect(me.inventory.active).toBe(0);
    expect(items(sim)).toHaveLength(0);
  });

  it('says what it will replace when the bar is full, then does exactly that', () => {
    const { sim, me } = solo();
    fullBar(sim, me);
    step(sim, { 0: { selectSlot: 2 } });
    const found = drop(sim, 0, -1.2, weaponStack('longrifle', 2));
    expect(pickupPreview(sim, me, found.id)).toEqual({ action: 'replace', slot: 2 });
    expect(describePrompt(sim, me)).toMatchObject({
      action: 'replace',
      name: 'Longwatch Rifle',
      rarity: 2,
      slot: 2,
      replacing: 'Breaker Scattergun',
    });
    const events = interact(sim);
    expect(me.inventory.slots[2]).toMatchObject({ id: 'longrifle', rarity: 2 });
    expect(events.some((e) => e.type === 'drop')).toBe(true);
    const [dropped] = items(sim);
    expect(dropped!.content).toMatchObject({ kind: 'weapon', id: 'scattergun', mag: 4 });
    expect(dist(dropped!.pos, me.pos)).toBeLessThan(1);
  });

  it('tops up stacks first and leaves what does not fit', () => {
    const { sim, me } = solo();
    giveContent(sim, me, gel(3));
    drop(sim, 0, -1, gel(3));
    interact(sim);
    expect(bar(me)).toEqual(['mendx4', 'mendx2', null, null, null]);

    const full = solo();
    fullBar(full.sim, full.me, 3);
    const pile = drop(full.sim, 0, -1, gel(3));
    expect(pickupPreview(full.sim, full.me, pile.id)).toEqual({ action: 'stack', slot: 0 });
    interact(full.sim);
    expect(full.me.inventory.slots[0]).toMatchObject({ id: 'mend', count: 4 });
    expect(items(full.sim)[0]!.content).toMatchObject({ count: 2 });
    // Holding a full stack of the same item: nothing would be gained by swapping.
    expect(pickupPreview(full.sim, full.me, pile.id)).toEqual({ action: 'full', slot: 0 });
    const events = interact(full.sim);
    expect(events.some((e) => e.type === 'notice')).toBe(true);
    expect(items(full.sim)[0]!.content).toMatchObject({ count: 2 });
    // Holding something else, the gels replace it.
    step(full.sim, { 0: { selectSlot: 1 } });
    interact(full.sim);
    expect(bar(full.me)).toEqual(['mendx4', 'mendx2', 'scattergun', 'longrifle', 'cellx1']);
    expect(items(full.sim).map((i) => i.content.kind)).toEqual(['weapon']);
  });

  it('gives a contested item to exactly one actor', () => {
    const winners = new Set<number>();
    for (const wait of [0, 1]) {
      const sim = makeSim({ count: 2 });
      sim.placeActor(sim.actor(0), v3(-0.8, 0, 0), -0.6);
      sim.placeActor(sim.actor(1), v3(0.8, 0, 0), 0.6);
      for (let i = 0; i < wait; i++) step(sim);
      drop(sim, 0, -1, weaponStack('carbine'));
      step(sim, { 0: { interactPressed: true }, 1: { interactPressed: true } });
      const holders = sim.actors.filter((a) => a.inventory.slots.some((s) => s !== null));
      expect(holders).toHaveLength(1);
      expect(items(sim)).toHaveLength(0);
      winners.add(holders[0]!.id);
    }
    // Processing order rotates, so neither actor always wins.
    expect(winners.size).toBe(2);
  });

  it('auto-collects ammo up to the cap and leaves the remainder', () => {
    const { sim, me } = solo();
    me.inventory.ammo.light = 170;
    drop(sim, 0.5, 0, { kind: 'ammo', ammo: 'light', count: 45 });
    drop(sim, -0.5, 0, { kind: 'ammo', ammo: 'shells', count: 9 });
    const events = step(sim);
    expect(me.inventory.ammo).toEqual({ light: INVENTORY.ammoMax.light, shells: 9, rifle: 0 });
    expect(events.filter((e) => e.type === 'pickup')).toMatchObject([
      { auto: true, content: { ammo: 'light', count: 10 } },
      { auto: true, content: { ammo: 'shells', count: 9 } },
    ]);
    expect(items(sim).map((i) => i.content)).toEqual([{ kind: 'ammo', ammo: 'light', count: 35 }]);
    expect(findInteraction(sim, me)).toBeNull();
  });

  it('collects salvage only under the build ruleset, and never through walls', () => {
    const wall: ColliderDef = { shape: 'box', x: 0, z: -0.6, y0: 0, y1: 3, hx: 2, hz: 0.1, surface: 'wood', visual: 'wood' };
    for (const ruleset of ['build', 'zero'] as const) {
      const { sim, me } = solo({ ruleset, map: flatMap({ colliders: [wall] }) });
      drop(sim, 0, 0.5, { kind: 'salvage', count: 30 });
      drop(sim, 0, -1, { kind: 'ammo', ammo: 'rifle', count: 8 });
      step(sim);
      expect(me.inventory.salvage).toBe(ruleset === 'build' ? 30 : 0);
      expect(me.inventory.ammo.rifle).toBe(0);
    }
  });

  it('gives loadouts without replacing items and returns what did not fit', () => {
    const { sim, me } = solo();
    fullBar(sim, me);
    expect(giveContent(sim, me, weaponStack('carbine'))).toMatchObject({ kind: 'weapon', id: 'carbine' });
    expect(giveContent(sim, me, { kind: 'ammo', ammo: 'rifle', count: 40 })).toEqual({ kind: 'ammo', ammo: 'rifle', count: 10 });
    expect(giveContent(sim, me, { kind: 'consumable', id: 'cell', count: 3 })).toBeNull();
    expect(bar(me)[4]).toBe('cellx4');
  });
});

describe('quick bar', () => {
  it('splits, drops, reorders and merges stacks', () => {
    const { sim, me } = solo();
    giveContent(sim, me, gel(4));
    giveContent(sim, me, weaponStack('carbine'));
    step(sim, { 0: { inventoryOps: [{ op: 'split', slot: 0, count: 1 }] } });
    expect(bar(me)).toEqual(['mendx3', 'carbine', 'mendx1', null, null]);
    step(sim, { 0: { inventoryOps: [{ op: 'drop', slot: 0, count: 2 }] } });
    expect(bar(me)).toEqual(['mendx1', 'carbine', 'mendx1', null, null]);
    expect(items(sim).map((i) => i.content)).toEqual([{ kind: 'consumable', id: 'mend', count: 2 }]);

    // Reordering keeps the held item in hand.
    step(sim, { 0: { selectSlot: 1 } });
    step(sim, { 0: { inventoryOps: [{ op: 'swap', a: 1, b: 3 }] } });
    expect(bar(me)).toEqual(['mendx1', null, 'mendx1', 'carbine', null]);
    expect(me.inventory.active).toBe(3);
    step(sim, { 0: { inventoryOps: [{ op: 'swap', a: 0, b: 2 }] } });
    expect(bar(me)).toEqual([null, null, 'mendx2', 'carbine', null]);
    step(sim, { 0: { inventoryOps: [{ op: 'drop', slot: 3 }] } });
    expect(bar(me)).toEqual([null, null, 'mendx2', null, null]);
    expect(items(sim).some((i) => i.content.kind === 'weapon')).toBe(true);
    // Invalid operations change nothing.
    step(sim, { 0: { inventoryOps: [{ op: 'split', slot: 2, count: 2 }, { op: 'swap', a: 0, b: 7 }, { op: 'drop', slot: 1 }] } });
    expect(bar(me)).toEqual([null, null, 'mendx2', null, null]);
  });

  it('cycles through filled slots only, or all of them when empty', () => {
    const { sim, me } = solo();
    const cycle = (dir: 1 | -1) => {
      step(sim, { 0: { cycleSlot: dir } });
      return me.inventory.active;
    };
    expect([cycle(1), cycle(1), cycle(-1)]).toEqual([1, 2, 1]);
    giveContent(sim, me, weaponStack('carbine')); // into the held slot 1
    step(sim, { 0: { selectSlot: 4 } });
    giveContent(sim, me, weaponStack('longrifle')); // into slot 4
    expect([cycle(1), cycle(1), cycle(-1)]).toEqual([1, 4, 1]);
  });
});

describe('eliminations', () => {
  it.each(['build', 'zero'] as const)('spills everything carried (%s ruleset)', (ruleset) => {
    const wall: ColliderDef = { shape: 'box', x: 3.6, z: 0, y0: 0, y1: 3, hx: 0.2, hz: 2, surface: 'stone', visual: 'stone' };
    const sim = makeSim({ count: 2, ruleset, map: flatMap({ colliders: [wall] }) });
    const victim = sim.actor(1);
    giveContent(sim, victim, weaponStack('carbine', 1, 7));
    giveContent(sim, victim, gel(2));
    victim.inventory.ammo.light = 60;
    victim.inventory.salvage = ruleset === 'build' ? 100 : 0;
    sim.queueDamage({ target: 1, amount: 500, source: 0, cause: 'weapon', weapon: 'carbine', headshot: false, pos: v3(), sourcePos: v3() });
    step(sim);
    expect(victim.alive).toBe(false);
    const spilled = items(sim).filter((i) => i.source === 'elimination');
    const salvage = ruleset === 'build' ? [{ kind: 'salvage', count: 100 + SALVAGE.eliminationBonus }] : [];
    expect(spilled.map((i) => i.content)).toEqual([
      { kind: 'weapon', id: 'carbine', rarity: 1, mag: 7 },
      { kind: 'consumable', id: 'mend', count: 2 },
      { kind: 'ammo', ammo: 'light', count: 60 },
      ...salvage,
    ]);
    for (const item of spilled) {
      expect(isBuried(sim.world, item.pos)).toBe(false);
      expect(item.pos.x).toBeLessThan(3.4);
      expect(dist(item.pos, victim.pos)).toBeLessThan(2);
    }
    expect(victim.inventory.slots.every((s) => s === null)).toBe(true);
    expect(victim.inventory.ammo.light).toBe(0);
  });
});

describe('interaction', () => {
  it('prefers what is in front and ignores what is out of reach', () => {
    const { sim, me } = solo();
    const behind = drop(sim, 0, 0.8, weaponStack('scattergun'));
    const ahead = drop(sim, 0, -1.5, weaponStack('carbine'));
    drop(sim, 0, -4, weaponStack('longrifle'));
    expect(findInteraction(sim, me)).toEqual({ kind: 'loot', id: ahead.id });
    me.yaw = Math.PI;
    expect(findInteraction(sim, me)).toEqual({ kind: 'loot', id: behind.id });
  });

  it('opens a cache once, spilling two to four items', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const map = flatMap({ extra: { caches: [{ x: 0, y: 0, z: -1.5, yaw: Math.PI }] } });
      const sim = makeSim({ map, seed, loot: true });
      const me = sim.actor(0);
      expect(describePrompt(sim, me)).toMatchObject({ action: 'open', name: 'Supply cache' });
      const events = interact(sim);
      expect(events.some((e) => e.type === 'cacheOpen')).toBe(true);
      const onGround = items(sim).filter((i) => i.source === 'cache').map((i) => i.content);
      // Ammo within reach is collected in the same tick.
      const collected = events.flatMap((e) => (e.type === 'pickup' && e.auto ? [e.content] : []));
      const contents = [...onGround, ...collected];
      expect(contents.length).toBeGreaterThanOrEqual(2);
      expect(contents.length).toBeLessThanOrEqual(4);
      const weapon = contents.find((c) => c.kind === 'weapon');
      expect(weapon).toBeDefined();
      expect(contents.some((c) => c.kind === 'ammo')).toBe(true);
      for (const i of items(sim)) expect(dist(i.pos, sim.loot.caches[0]!.pos)).toBeLessThan(1.6);
      expect(sim.loot.caches[0]!.opened).toBe(true);
      expect(findInteraction(sim, me)).not.toEqual({ kind: 'cache', index: 0 });
      expect(interact(sim).some((e) => e.type === 'cacheOpen')).toBe(false);
    }
  });

  it('offers player doors and, only in practice, ruleset switches', () => {
    const map = flatMap();
    map.practice.switches = [{ pos: v3(-3, 1.2, -0.5), ruleset: 'zero' }];
    const { sim, me } = solo({ map });
    me.inventory.salvage = 100;
    sim.placeActor(me, v3(2, 0, -2.8), 0);
    const wall = sim.build.placeAt(me, sim.build.placementAt(me, 'wall', 0, -1, 'x', 0, 0))!;
    expect(sim.build.tryEdit(me, wall.id, (1 << 4) | (1 << 7))).toBeNull();
    expect(describePrompt(sim, me)).toMatchObject({ action: 'door', name: 'Open door', target: { pieceId: wall.id } });
    // Not through something else standing in the way.
    const screen = sim.world.add({ shape: 'box', x: 2, z: -3.4, y0: 0, y1: 3, hx: 1.5, hz: 0.1, surface: 'stone', visual: 'stone' });
    expect(findInteraction(sim, me)).toBeNull();
    sim.world.remove(screen.id);
    interact(sim);
    expect(wall.doorOpen).toBe(true);
    expect(describePrompt(sim, me)).toMatchObject({ name: 'Close door' });
    sim.placeActor(me, v3(-3, 0, 0.8), 0);
    expect(findInteraction(sim, me)).toEqual({ kind: 'switch', index: 0 });
    expect(interact(sim).filter((e) => e.type === 'switch')).toMatchObject([{ actor: 0, index: 0 }]);

    const match = makeSim({ map, mode: 'solo', count: 2 });
    match.placeActor(match.actor(0), v3(-3, 0, 0.8), 0);
    expect(findInteraction(match, match.actor(0))).toBeNull();
  });

  it('lets loot fall when its support is destroyed', () => {
    const { sim } = solo();
    const platform = sim.world.add({ shape: 'box', x: 10, z: 0, y0: 2, y1: 2.3, hx: 2, hz: 2, surface: 'wood', visual: 'wood' });
    const item = sim.loot.add(v3(10, 2.3, 0), weaponStack('carbine'), 'drop');
    step(sim);
    expect(item.pos.y).toBeCloseTo(2.3);
    sim.world.remove(platform.id);
    step(sim);
    expect(item.pos.y).toBeCloseTo(0);
  });
});

describe('map loot', () => {
  const landmarks = [
    { id: 'alpha', name: 'Alpha', x: -30, z: -30, radius: 10, purpose: '' },
    { id: 'bravo', name: 'Bravo', x: 30, z: -30, radius: 10, purpose: '' },
    { id: 'charlie', name: 'Charlie', x: -30, z: 30, radius: 10, purpose: '' },
    { id: 'delta', name: 'Delta', x: 30, z: 30, radius: 10, purpose: '' },
  ];
  const spot = (landmark: string | null, x: number, z: number, role: 'weapon' | 'heal' | 'armor' | 'ammo' | 'any') => ({
    x, y: 0, z, landmark, role,
  });
  // Deliberately unbalanced data: no weapons at alpha, one spot at bravo (inside a crate), nothing at charlie.
  const lootSpots = [
    spot('alpha', -32, -30, 'ammo'),
    spot('alpha', -28, -30, 'ammo'),
    spot('alpha', -30, -33, 'armor'),
    spot('alpha', -30, -27, 'any'),
    spot('bravo', 30, -30, 'heal'),
    spot('delta', 27, 30, 'weapon'),
    spot('delta', 29, 30, 'weapon'),
    spot('delta', 31, 30, 'weapon'),
    spot('delta', 33, 30, 'weapon'),
    ...Array.from({ length: 12 }, (_, i) => spot(null, -10 + i * 2, 0, 'any')),
  ];
  const crate: ColliderDef = { shape: 'box', x: 30, z: -30, y0: 0, y1: 1.4, hx: 0.8, hz: 0.8, surface: 'wood', visual: 'crate' };
  const map = () => flatMap({ colliders: [crate], extra: { landmarks, lootSpots } });

  it.each(['build', 'zero'] as const)('guarantees two weapons with ammo and healing per landmark (%s)', (ruleset) => {
    for (let seed = 1; seed <= 20; seed++) {
      const sim = makeSim({ map: map(), seed, ruleset, loot: true });
      for (const l of landmarks) {
        const near = items(sim).filter((i) => Math.hypot(i.pos.x - l.x, i.pos.z - l.z) <= l.radius);
        const weapons = near.filter((i) => i.content.kind === 'weapon');
        const types = new Set(weapons.map((i) => (i.content.kind === 'weapon' ? i.content.id : '')));
        expect(types.size, `${l.id} seed ${seed}`).toBeGreaterThanOrEqual(2);
        for (const w of weapons) {
          if (w.content.kind !== 'weapon') continue;
          const ammo = { carbine: 'light', scattergun: 'shells', longrifle: 'rifle' }[w.content.id];
          const matching = near.some((i) => i.content.kind === 'ammo' && i.content.ammo === ammo && dist(i.pos, w.pos) < 1.5);
          expect(matching, `${l.id} seed ${seed}: ${ammo}`).toBe(true);
        }
        expect(near.some((i) => i.content.kind === 'consumable' && i.content.id === 'mend'), `${l.id} heal`).toBe(true);
      }
      for (const i of items(sim)) expect(isBuried(sim.world, i.pos)).toBe(false);
      if (ruleset === 'zero') expect(items(sim).some((i) => i.content.kind === 'salvage')).toBe(false);
    }
  });

  it('adds piles only for fields larger than the spots were laid out for', () => {
    const guns = (count: number) =>
      items(makeSim({ map: map(), seed: 5, count, loot: true })).filter((i) => i.content.kind === 'weapon').length;
    expect(guns(16)).toBe(guns(1));
    expect(guns(LOOT.authoredFor)).toBe(guns(1));
    expect(guns(100)).toBeGreaterThan(guns(1) * 2);
    const crowd = makeSim({ map: map(), seed: 5, count: 100, loot: true });
    for (const i of items(crowd)) expect(isBuried(crowd.world, i.pos)).toBe(false);
  });

  it('is deterministic for a seed and varies between seeds', () => {
    const snapshot = (seed: number) => JSON.stringify(items(makeSim({ map: map(), seed, loot: true })));
    expect(snapshot(3)).toBe(snapshot(3));
    expect(snapshot(3)).not.toBe(snapshot(4));
  });
});
