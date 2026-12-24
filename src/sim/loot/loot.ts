/**
 * World loot, caches, interaction targeting and map loot seeding.
 *
 * OWNER: combat/inventory subsystem.
 */
import { clone, dist, forwardXZ, normalize, sub, type Vec3 } from '../../shared/math';
import type { Rng } from '../../shared/rng';
import { chestPoint } from '../combat/hitbox';
import { itemName, pickupPreview, weaponStack } from '../combat/inventory';
import { isBuried, openSpot, restingHeight, scatterSpot } from '../combat/placement';
import type { LootSpot } from '../../map/types';
import { doorCenter } from '../build/geometry';
import { isDoorPattern } from '../build/patterns';
import type { Sim } from '../sim';
import { INVENTORY, LOOT, WEAPONS } from '../tuning';
import type { Actor, AmmoType, Cache, LootContent, LootItem, Rarity, WeaponId } from '../types';
import type { World } from '../world/world';

export class LootStore {
  readonly items = new Map<number, LootItem>();
  readonly caches: Cache[] = [];
  private nextId = 1;
  /** Bumped on every change so views can refresh cheaply. */
  version = 0;
  private worldSeq: number | null = null;
  private settledTick = -1;

  add(pos: Vec3, content: LootContent, source: LootItem['source']): LootItem {
    const item: LootItem = { id: this.nextId++, pos: clone(pos), content, source };
    this.items.set(item.id, item);
    this.version++;
    return item;
  }

  remove(id: number): boolean {
    this.version++;
    return this.items.delete(id);
  }

  near(pos: Vec3, radius: number): LootItem[] {
    const out: LootItem[] = [];
    const r2 = radius * radius;
    for (const it of this.items.values()) {
      const dx = it.pos.x - pos.x;
      const dz = it.pos.z - pos.z;
      if (dx * dx + dz * dz <= r2 && Math.abs(it.pos.y - pos.y) < 2.5) out.push(it);
    }
    return out;
  }

  /**
   * Once per tick: items whose support changed (a floor destroyed or built, a
   * tower fallen) drop or lift to the new surface. Practice rack items stay put.
   */
  settle(world: World, tick: number): void {
    if (tick === this.settledTick) return;
    this.settledTick = tick;
    if (this.worldSeq === null) {
      this.worldSeq = world.version;
      return;
    }
    if (world.version === this.worldSeq) return;
    const { regions, seq } = world.changesSince(this.worldSeq);
    this.worldSeq = seq;
    for (const item of this.items.values()) {
      if (item.source === 'practice') continue;
      const { x, y, z } = item.pos;
      if (!regions.some((r) => x >= r.minX - 0.2 && x <= r.maxX + 0.2 && z >= r.minZ - 0.2 && z <= r.maxZ + 0.2)) continue;
      const rest = restingHeight(world, x, z, y + 0.6);
      if (Math.abs(rest - y) < 0.05) continue;
      item.pos.y = rest;
      this.version++;
    }
  }
}

export type Interaction =
  | { kind: 'loot'; id: number }
  | { kind: 'cache'; index: number }
  | { kind: 'door'; pieceId: number }
  | { kind: 'switch'; index: number };

/** Whether `point` can be seen from `eye` (with `slack` for its own container). */
function visibleFrom(world: World, eye: Vec3, point: Vec3, slack: number): boolean {
  const target = { x: point.x, y: point.y + 0.35, z: point.z };
  const gap = sub(target, eye);
  const d = Math.hypot(gap.x, gap.y, gap.z);
  if (d < 1e-3) return true;
  const hit = world.raycast(eye, normalize(gap), d, 'solid');
  return !hit || hit.t >= d - slack;
}

/** A door is usable when nothing but its own wall is in the way. */
function doorVisible(world: World, eye: Vec3, centre: Vec3, pieceId: number): boolean {
  const gap = sub(centre, eye);
  const d = Math.hypot(gap.x, gap.y, gap.z);
  if (d < 1e-3) return true;
  const hit = world.raycast(eye, normalize(gap), d, 'solid');
  const owner = hit?.collider?.owner;
  return !hit || (owner?.kind === 'piece' && owner.id === pieceId);
}

/**
 * The thing the actor would interact with right now (drives the prompt and the
 * interact button). Ammo and salvage are collected automatically, so only
 * items, unopened caches, player doors and practice switches qualify.
 */
export function findInteraction(sim: Sim, actor: Actor): Interaction | null {
  if (!actor.alive || actor.mode === 'edit') return null;
  if (actor.move === 'transport' || actor.move === 'freefall' || actor.move === 'glide') return null;
  const reach = INVENTORY.interactReach;
  const forward = forwardXZ(actor.yaw);
  const eye = { x: actor.pos.x, y: actor.pos.y + actor.viewHeight, z: actor.pos.z };
  let best: Interaction | null = null;
  let bestScore = Infinity;

  /** Lower is better: close and in front. Sight is only checked for a new best. */
  const consider = (target: Interaction, point: Vec3, seen: () => boolean, penalty = 0): void => {
    const dx = point.x - actor.pos.x;
    const dz = point.z - actor.pos.z;
    const d = Math.hypot(dx, dz);
    if (d > reach || point.y < actor.pos.y - 1.2 || point.y > actor.pos.y + 2.2) return;
    const facing = d > 0.3 ? (dx * forward.x + dz * forward.z) / d : 0;
    if (d > 1 && facing < 0) return;
    const score = d + (1 - facing) * 1.2 + penalty;
    if (score >= bestScore || !seen()) return;
    best = target;
    bestScore = score;
  };

  for (const item of sim.loot.items.values()) {
    const kind = item.content.kind;
    if (kind === 'ammo' || kind === 'salvage') continue;
    if (Math.abs(item.pos.x - actor.pos.x) > reach || Math.abs(item.pos.z - actor.pos.z) > reach) continue;
    // Items that would do nothing lose to anything usable.
    const penalty = pickupPreview(sim, actor, item.id)?.action === 'full' ? 1.5 : 0;
    consider({ kind: 'loot', id: item.id }, item.pos, () => visibleFrom(sim.world, eye, item.pos, 0.1), penalty);
  }
  sim.loot.caches.forEach((c, index) => {
    if (!c.opened) consider({ kind: 'cache', index }, c.pos, () => visibleFrom(sim.world, eye, c.pos, 0.7));
  });
  const chest = chestPoint(actor);
  for (const piece of sim.build.pieces.values()) {
    if (piece.type !== 'wall' || !isDoorPattern(piece.removed)) continue;
    const centre = doorCenter(piece, piece.removed);
    // The same chest-height reach `toggleDoor` enforces, so the prompt never offers a dead button.
    if (dist(chest, centre) > reach + 0.5) continue;
    consider({ kind: 'door', pieceId: piece.id }, centre, () => doorVisible(sim.world, eye, centre, piece.id));
  }
  if (sim.options.mode === 'practice') {
    sim.map.practice.switches.forEach((s, index) =>
      consider({ kind: 'switch', index }, s.pos, () => visibleFrom(sim.world, eye, s.pos, 0.7)),
    );
  }
  return best;
}

export interface InteractionPrompt {
  target: Interaction;
  action: 'take' | 'stack' | 'replace' | 'full' | 'open' | 'door' | 'switch';
  /** What is being interacted with, e.g. "Longwatch Rifle" or "Supply cache". */
  name: string;
  /** Weapons only. */
  rarity: Rarity | null;
  /** Rounds in a weapon, or the number of items. */
  count: number | null;
  /** Slot that receives the item or gets replaced; -1 when no slot is involved. */
  slot: number;
  /** Name of the held item that would be dropped to make room. */
  replacing: string | null;
  pos: Vec3;
}

/** Everything the HUD needs to describe the current interaction, or null. */
export function describePrompt(sim: Sim, actor: Actor, target = findInteraction(sim, actor)): InteractionPrompt | null {
  if (!target) return null;
  const base = { target, rarity: null, count: null, slot: -1, replacing: null };
  if (target.kind === 'cache') {
    const cache = sim.loot.caches[target.index];
    return cache ? { ...base, action: 'open', name: 'Supply cache', pos: clone(cache.pos) } : null;
  }
  if (target.kind === 'door') {
    const piece = sim.build.pieces.get(target.pieceId);
    if (!piece) return null;
    const name = piece.doorOpen ? 'Close door' : 'Open door';
    return { ...base, action: 'door', name, pos: doorCenter(piece, piece.removed) };
  }
  if (target.kind === 'switch') {
    const s = sim.map.practice.switches[target.index];
    if (!s) return null;
    const name = s.ruleset === 'zero' ? 'Switch to Zero Build' : 'Switch to Build';
    return { ...base, action: 'switch', name, pos: clone(s.pos) };
  }
  const item = sim.loot.items.get(target.id);
  const preview = pickupPreview(sim, actor, target.id);
  if (!item || !preview) return null;
  const c = item.content;
  const held = preview.action === 'replace' ? actor.inventory.slots[preview.slot] : null;
  return {
    ...base,
    action: preview.action,
    name: itemName(c),
    rarity: c.kind === 'weapon' ? c.rarity : null,
    count: c.kind === 'weapon' ? c.mag : c.count,
    slot: preview.slot,
    replacing: held ? itemName(held) : null,
    pos: clone(item.pos),
  };
}

// ---------------------------------------------------------------------------
// Rolling loot
// ---------------------------------------------------------------------------

const WEAPON_IDS = Object.keys(WEAPONS) as WeaponId[];

function rollWeapon(rng: Rng, exclude?: WeaponId): WeaponId {
  return rng.weighted(
    WEAPON_IDS.filter((id) => id !== exclude).map((id) => ({ value: id, weight: LOOT.weaponWeights[id] })),
  );
}

function rollRarity(rng: Rng, weights: readonly number[]): Rarity {
  return rng.weighted(weights.map((weight, i) => ({ value: i as Rarity, weight })));
}

const rollCount = (rng: Rng, [min, max]: readonly number[]) => rng.int(min!, max!);

function ammoFor(type: AmmoType): LootContent {
  return { kind: 'ammo', ammo: type, count: INVENTORY.ammoPickup[type] };
}

function healing(rng: Rng): LootContent {
  return { kind: 'consumable', id: 'mend', count: rollCount(rng, LOOT.mendCount) };
}

function armorCells(rng: Rng): LootContent {
  return { kind: 'consumable', id: 'cell', count: rollCount(rng, LOOT.cellCount) };
}

// ---------------------------------------------------------------------------
// Caches
// ---------------------------------------------------------------------------

/** Opens a cache, spilling 2-4 items in front of it. False if it was already open. */
export function openCache(sim: Sim, actor: Actor, index: number): boolean {
  const cache = sim.loot.caches[index];
  if (!cache || cache.opened) return false;
  cache.opened = true;
  sim.loot.version++;
  const rng = sim.rng.loot;
  const total = rollCount(rng, LOOT.cacheItems);
  const weapon = weaponStack(rollWeapon(rng), rollRarity(rng, LOOT.cacheRarityWeights));
  const ammo = WEAPONS[weapon.id].ammo;
  const contents: LootContent[] = [weapon, ammoFor(ammo)];
  while (contents.length < total) {
    const extra = rng.pick(['heal', 'armor', 'ammo'] as const);
    contents.push(extra === 'heal' ? healing(rng) : extra === 'armor' ? armorCells(rng) : ammoFor(ammo));
  }
  contents.forEach((content, i) => {
    const yaw = cache.yaw + (i - (contents.length - 1) / 2) * 0.7;
    sim.loot.add(scatterSpot(sim.world, cache.pos, yaw, 1.1), content, 'cache');
  });
  sim.emit({ type: 'cacheOpen', actor: actor.id, pos: clone(cache.pos) });
  return true;
}

// ---------------------------------------------------------------------------
// Map loot
// ---------------------------------------------------------------------------

interface PlannedSpot {
  pos: Vec3;
  role: LootSpot['role'];
  weapon?: WeaponId;
}

/** Seeds map loot and caches, honouring the per-landmark guarantees. */
export function spawnMapLoot(sim: Sim): void {
  sim.map.caches.forEach((c, id) => {
    sim.loot.caches.push({ id, pos: { x: c.x, y: c.y, z: c.z }, yaw: c.yaw, opened: false });
  });
  const spots = planSpots(sim);
  for (const spot of spots) fillSpot(sim, spot);
  addCrowdLoot(sim, spots);
}

/** Extra piles beside the authored ones, in proportion to contestants past `LOOT.authoredFor`. */
function addCrowdLoot(sim: Sim, spots: readonly PlannedSpot[]): void {
  const extra = Math.round(spots.length * Math.max(0, sim.actors.length / LOOT.authoredFor - 1));
  const rng = sim.rng.loot;
  for (let i = 0; i < extra; i++) {
    const near = spots[i % spots.length]!.pos;
    let pos = scatterSpot(sim.world, near, rng.float(0, Math.PI * 2), 1.8);
    if (isBuried(sim.world, pos)) pos = near;
    // Guns first: going unarmed is what a crowd suffers from.
    fillSpot(sim, { pos, role: i % 2 === 0 ? 'weapon' : 'any' });
  }
}

/**
 * Authored spots grouped by landmark (upgraded so each offers two different
 * weapons and healing), followed by the scattered ones.
 */
function planSpots(sim: Sim): PlannedSpot[] {
  const byLandmark = new Map<string, PlannedSpot[]>(sim.map.landmarks.map((l) => [l.id, []]));
  const scattered: PlannedSpot[] = [];
  for (const s of sim.map.lootSpots) {
    const spot: PlannedSpot = { pos: openSpot(sim.world, s.x, s.z, s.y + 0.75), role: s.role };
    if (s.landmark === null) scattered.push(spot);
    else if (byLandmark.has(s.landmark)) byLandmark.get(s.landmark)!.push(spot);
    else byLandmark.set(s.landmark, [spot]);
  }
  for (const [id, spots] of byLandmark) guaranteeLandmark(sim, id, spots);
  return [...[...byLandmark.values()].flat(), ...scattered];
}

function guaranteeLandmark(sim: Sim, id: string, spots: PlannedSpot[]): void {
  // Two weapons and healing need at least three places.
  while (spots.length < 3) spots.push({ pos: extraSpot(sim, id, spots), role: 'any' });
  ensureRole(spots, 'weapon', 2);
  ensureRole(spots, 'heal', 1);
  const [first, second] = spots.filter((s) => s.role === 'weapon');
  first!.weapon = rollWeapon(sim.rng.loot);
  second!.weapon = rollWeapon(sim.rng.loot, first!.weapon);
}

/** Converts spare spots until at least `n` have `role`. */
function ensureRole(spots: PlannedSpot[], role: 'weapon' | 'heal', n: number): void {
  const count = (r: LootSpot['role']) => spots.filter((s) => s.role === r).length;
  const first = (r: LootSpot['role']) => spots.find((s) => s.role === r);
  while (count(role) < n) {
    const donor =
      first('any') ??
      first('ammo') ??
      first('armor') ??
      (role !== 'heal' && count('heal') > 1 ? first('heal') : undefined) ??
      (role !== 'weapon' && count('weapon') > 2 ? first('weapon') : undefined);
    if (!donor) return;
    donor.role = role;
  }
}

/** A new spot for a landmark with too few authored ones. */
function extraSpot(sim: Sim, id: string, spots: PlannedSpot[]): Vec3 {
  const world = sim.world;
  const angle = spots.length * 2.4;
  const near = spots[0]?.pos;
  if (near) return scatterSpot(world, near, angle, 1.6);
  const l = sim.map.landmarks.find((m) => m.id === id);
  const x = (l?.x ?? 0) + Math.cos(angle) * 3;
  const z = (l?.z ?? 0) + Math.sin(angle) * 3;
  return openSpot(world, x, z, world.terrain.heightAt(x, z) + 1.5);
}

function fillSpot(sim: Sim, spot: PlannedSpot): void {
  const rng = sim.rng.loot;
  let role = spot.role;
  if (role === 'any') {
    const w = LOOT.anyWeights;
    const roll = rng.weighted([
      { value: 'weapon' as const, weight: w.weapon },
      { value: 'ammo' as const, weight: w.ammo },
      { value: 'heal' as const, weight: w.heal },
      { value: 'armor' as const, weight: w.armor },
      { value: 'salvage' as const, weight: sim.ruleset === 'build' ? w.salvage : 0 },
    ]);
    if (roll === 'salvage') {
      sim.loot.add(spot.pos, { kind: 'salvage', count: rollCount(rng, LOOT.salvageCount) }, 'spawn');
      return;
    }
    role = roll;
  }
  switch (role) {
    case 'weapon':
      placeWeapon(sim, spot.pos, spot.weapon ?? rollWeapon(rng));
      break;
    case 'heal':
      sim.loot.add(spot.pos, healing(rng), 'spawn');
      break;
    case 'armor':
      sim.loot.add(spot.pos, armorCells(rng), 'spawn');
      break;
    case 'ammo':
      sim.loot.add(spot.pos, ammoFor(WEAPONS[rollWeapon(rng)].ammo), 'spawn');
      break;
  }
}

/** A weapon with a pile of its ammunition beside it. */
function placeWeapon(sim: Sim, pos: Vec3, id: WeaponId): void {
  const rng = sim.rng.loot;
  sim.loot.add(pos, weaponStack(id, rollRarity(rng, LOOT.rarityWeights)), 'spawn');
  let beside = scatterSpot(sim.world, pos, rng.float(0, Math.PI * 2), 0.7);
  if (isBuried(sim.world, beside)) beside = pos;
  sim.loot.add(beside, ammoFor(WEAPONS[id].ammo), 'spawn');
}
