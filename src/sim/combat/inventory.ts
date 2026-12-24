/**
 * Quick bar, ammo/salvage counters, pickups, drops and interaction.
 *
 * Pickup rules: consumables top up existing stacks, then use a free slot;
 * weapons take a free slot (the held one if empty). With a full bar the held
 * item is replaced and dropped behind the player. Ammo and salvage are
 * collected automatically up to their caps.
 *
 * OWNER: combat/inventory subsystem.
 */
import { clamp, clone, type Vec3 } from '../../shared/math';
import { findInteraction, openCache } from '../loot/loot';
import type { Sim } from '../sim';
import { CONSUMABLES, INVENTORY, LOOT, SALVAGE, WEAPONS, type AmmoType } from '../tuning';
import type {
  Actor,
  ActorCommand,
  ConsumableId,
  ConsumableStack,
  Inventory,
  InventoryOp,
  ItemStack,
  LootContent,
  LootItem,
  Rarity,
  WeaponId,
  WeaponStack,
} from '../types';
import { restingHeight, scatterSpot } from './placement';

export const AMMO_TYPES: readonly AmmoType[] = ['light', 'shells', 'rifle'];
export const AMMO_NAMES: Record<AmmoType, string> = { light: 'Light rounds', shells: 'Shells', rifle: 'Rifle rounds' };

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

export function createInventory(): Inventory {
  return {
    slots: new Array(INVENTORY.slots).fill(null),
    active: 0,
    ammo: { light: 0, shells: 0, rifle: 0 },
    salvage: 0,
  };
}

/** Empties the quick bar and counters (resets and eliminations). */
export function clearInventory(actor: Actor): void {
  const inv = actor.inventory;
  inv.slots.fill(null);
  inv.active = 0;
  for (const ammo of AMMO_TYPES) inv.ammo[ammo] = 0;
  inv.salvage = 0;
}

/** A weapon item, with a full magazine unless stated otherwise. */
export function weaponStack(id: WeaponId, rarity: Rarity = 0, mag = WEAPONS[id].magazine): WeaponStack {
  return { kind: 'weapon', id, rarity, mag };
}

export function itemName(content: LootContent): string {
  switch (content.kind) {
    case 'weapon':
      return WEAPONS[content.id].name;
    case 'consumable':
      return CONSUMABLES[content.id].name;
    case 'ammo':
      return AMMO_NAMES[content.ammo];
    case 'salvage':
      return 'Salvage';
  }
}

/** Slot selection, inventory operations, interaction and auto-collection. */
export function stepInventory(sim: Sim, actor: Actor, cmd: ActorCommand, _dt: number): void {
  sim.loot.settle(sim.world, sim.tick);
  if (!actor.alive) return;
  selectSlots(actor.inventory, cmd);
  for (const op of cmd.inventoryOps) applyOp(sim, actor, op);
  // Nothing can be picked up while deploying from the drop ship.
  if (actor.move === 'transport' || actor.move === 'freefall' || actor.move === 'glide') return;
  if (cmd.interactPressed && actor.mode !== 'edit') interact(sim, actor);
  autoCollect(sim, actor);
}

function validSlot(i: number): boolean {
  return Number.isInteger(i) && i >= 0 && i < INVENTORY.slots;
}

function selectSlots(inv: Inventory, cmd: ActorCommand): void {
  if (cmd.selectSlot !== null) {
    if (validSlot(cmd.selectSlot)) inv.active = cmd.selectSlot;
  } else if (cmd.cycleSlot !== 0) inv.active = cycleTarget(inv, cmd.cycleSlot);
}

/** The next filled slot in `dir`; any neighbouring slot when the bar is empty. */
function cycleTarget(inv: Inventory, dir: -1 | 1): number {
  const n = inv.slots.length;
  const step = (k: number) => (((inv.active + dir * k) % n) + n) % n;
  for (let k = 1; k < n; k++) if (inv.slots[step(k)]) return step(k);
  return inv.slots[inv.active] ? inv.active : step(1);
}

// ---------------------------------------------------------------------------
// Inventory screen operations
// ---------------------------------------------------------------------------

function applyOp(sim: Sim, actor: Actor, op: InventoryOp): void {
  const inv = actor.inventory;
  const used = actor.use ? inv.slots[actor.use.slot] : null;
  if (op.op === 'drop') dropSlot(sim, actor, op.slot, op.count);
  else if (op.op === 'swap') swapSlots(inv, op.a, op.b);
  else splitStack(sim, actor, op.slot, op.count);
  // An item in use may have moved.
  if (actor.use && used) {
    const at = inv.slots.indexOf(used);
    if (at >= 0) actor.use.slot = at;
  }
}

function dropSlot(sim: Sim, actor: Actor, slot: number, count?: number): void {
  if (!validSlot(slot)) return;
  const inv = actor.inventory;
  const stack = inv.slots[slot];
  if (!stack) return;
  let dropped: ItemStack;
  if (stack.kind === 'consumable') {
    const n = Math.min(Math.floor(count ?? stack.count), stack.count);
    if (!(n >= 1)) return;
    dropped = { kind: 'consumable', id: stack.id, count: n };
    stack.count -= n;
    if (stack.count === 0) inv.slots[slot] = null;
  } else {
    dropped = { ...stack };
    inv.slots[slot] = null;
  }
  spill(sim, actor, dropped, scatterSpot(sim.world, actor.pos, actor.yaw, 0.9));
}

/**
 * Swaps two slots (or merges matching consumable stacks from `a` into `b`).
 * The selection follows the item being held.
 */
function swapSlots(inv: Inventory, a: number, b: number): void {
  if (!validSlot(a) || !validSlot(b) || a === b) return;
  const sa = inv.slots[a] ?? null;
  const sb = inv.slots[b] ?? null;
  if (sa?.kind === 'consumable' && sb?.kind === 'consumable' && sa.id === sb.id && sb.count < CONSUMABLES[sb.id].maxStack) {
    const n = Math.min(sa.count, CONSUMABLES[sb.id].maxStack - sb.count);
    sb.count += n;
    sa.count -= n;
    if (sa.count === 0) {
      inv.slots[a] = null;
      if (inv.active === a) inv.active = b;
    }
    return;
  }
  inv.slots[a] = sb;
  inv.slots[b] = sa;
  if (inv.active === a && sa) inv.active = b;
  else if (inv.active === b && sb) inv.active = a;
}

function splitStack(sim: Sim, actor: Actor, slot: number, count: number): void {
  if (!validSlot(slot)) return;
  const inv = actor.inventory;
  const stack = inv.slots[slot];
  const n = Math.floor(count);
  if (stack?.kind !== 'consumable' || !(n >= 1 && n < stack.count)) return;
  const free = inv.slots.indexOf(null);
  if (free < 0) {
    sim.emit({ type: 'notice', actor: actor.id, text: 'No empty slot' });
    return;
  }
  inv.slots[free] = { kind: 'consumable', id: stack.id, count: n };
  stack.count -= n;
}

/** Puts an item on the ground (the caller has removed it from the inventory). */
function spill(sim: Sim, actor: Actor, content: ItemStack, pos: Vec3): void {
  sim.loot.add(pos, content, 'drop');
  sim.emit({ type: 'drop', actor: actor.id, pos: clone(pos) });
}

/** Drops a replaced item behind the player, so it does not take over the next prompt. */
function dropReplaced(sim: Sim, actor: Actor, stack: ItemStack): void {
  spill(sim, actor, { ...stack }, scatterSpot(sim.world, actor.pos, actor.yaw + Math.PI, 0.5));
}

// ---------------------------------------------------------------------------
// Pickups
// ---------------------------------------------------------------------------

/** The held slot if empty, else the first empty slot, else -1. */
function freeSlot(inv: Inventory): number {
  return inv.slots[inv.active] === null ? inv.active : inv.slots.indexOf(null);
}

/** Merges into existing stacks, then fills free slots. Returns how many were taken. */
function addConsumables(inv: Inventory, id: ConsumableId, count: number): number {
  const max = CONSUMABLES[id].maxStack;
  let left = count;
  for (const s of inv.slots) {
    if (s?.kind !== 'consumable' || s.id !== id) continue;
    const n = clamp(max - s.count, 0, left);
    s.count += n;
    left -= n;
  }
  while (left > 0) {
    const slot = freeSlot(inv);
    if (slot < 0) break;
    const n = Math.min(max, left);
    inv.slots[slot] = { kind: 'consumable', id, count: n };
    left -= n;
  }
  return count - left;
}

function isConsumable(s: ItemStack | null | undefined, id: ConsumableId): s is ConsumableStack {
  return s?.kind === 'consumable' && s.id === id;
}

/** How much more of an ammo type or salvage the actor can carry. */
function counterRoom(sim: Sim, actor: Actor, content: LootContent): number {
  const inv = actor.inventory;
  if (content.kind === 'ammo') return Math.max(0, INVENTORY.ammoMax[content.ammo] - inv.ammo[content.ammo]);
  if (content.kind === 'salvage' && sim.ruleset === 'build') return Math.max(0, INVENTORY.salvageMax - inv.salvage);
  return 0;
}

export interface PickupPreview {
  action: 'take' | 'stack' | 'replace' | 'full';
  /** Slot receiving the item (or being replaced); -1 for ammo and salvage. */
  slot: number;
}

/** What picking up a world item would do right now. Null if it is gone. */
export function pickupPreview(sim: Sim, actor: Actor, lootId: number): PickupPreview | null {
  const item = sim.loot.items.get(lootId);
  if (!item) return null;
  const c = item.content;
  const inv = actor.inventory;
  if (c.kind === 'ammo' || c.kind === 'salvage') return { action: counterRoom(sim, actor, c) > 0 ? 'take' : 'full', slot: -1 };
  if (c.kind === 'consumable') {
    const max = CONSUMABLES[c.id].maxStack;
    const stack = inv.slots.findIndex((s) => isConsumable(s, c.id) && s.count < max);
    if (stack >= 0) return { action: 'stack', slot: stack };
  }
  const free = freeSlot(inv);
  if (free >= 0) return { action: 'take', slot: free };
  // Swapping a full stack for more of the same would gain nothing.
  if (c.kind === 'consumable' && isConsumable(inv.slots[inv.active], c.id)) return { action: 'full', slot: inv.active };
  return { action: 'replace', slot: inv.active };
}

function noteWeapon(sim: Sim, actor: Actor): void {
  if (actor.stats.firstWeaponTime < 0) actor.stats.firstWeaponTime = sim.match.time;
}

function emitPickup(sim: Sim, actor: Actor, pos: Vec3, content: LootContent, auto: boolean): void {
  sim.emit({ type: 'pickup', actor: actor.id, pos: clone(pos), content, auto });
}

function takeItem(sim: Sim, actor: Actor, item: LootItem): void {
  const c = item.content;
  const inv = actor.inventory;
  if (c.kind === 'ammo' || c.kind === 'salvage') {
    collectCounter(sim, actor, item, false);
    return;
  }
  if (c.kind === 'weapon') {
    let slot = freeSlot(inv);
    if (slot < 0) {
      slot = inv.active;
      dropReplaced(sim, actor, inv.slots[slot]!);
    }
    inv.slots[slot] = { ...c };
    sim.loot.remove(item.id);
    noteWeapon(sim, actor);
    emitPickup(sim, actor, item.pos, { ...c }, false);
    return;
  }

  let taken = addConsumables(inv, c.id, c.count);
  if (taken === 0) {
    const held = inv.slots[inv.active]!;
    if (isConsumable(held, c.id)) {
      sim.emit({ type: 'notice', actor: actor.id, text: `${CONSUMABLES[c.id].name} stacks full` });
      return;
    }
    dropReplaced(sim, actor, held);
    taken = Math.min(c.count, CONSUMABLES[c.id].maxStack);
    inv.slots[inv.active] = { kind: 'consumable', id: c.id, count: taken };
  }
  if (taken < c.count) {
    item.content = { ...c, count: c.count - taken };
    sim.loot.version++;
  } else sim.loot.remove(item.id);
  emitPickup(sim, actor, item.pos, { ...c, count: taken }, false);
}

/** Moves as much ammo or salvage as fits; leftovers stay on the ground. */
function collectCounter(sim: Sim, actor: Actor, item: LootItem, auto: boolean): void {
  const c = item.content;
  if (c.kind !== 'ammo' && c.kind !== 'salvage') return;
  const n = Math.min(counterRoom(sim, actor, c), c.count);
  if (n <= 0) return;
  if (c.kind === 'ammo') actor.inventory.ammo[c.ammo] += n;
  else actor.inventory.salvage += n;
  if (n < c.count) {
    item.content = { ...c, count: c.count - n };
    sim.loot.version++;
  } else sim.loot.remove(item.id);
  emitPickup(sim, actor, item.pos, { ...c, count: n }, auto);
}

function autoCollect(sim: Sim, actor: Actor): void {
  const reach = INVENTORY.autoCollectReach;
  const p = actor.pos;
  // Map iteration tolerates removing the current entry.
  for (const item of sim.loot.items.values()) {
    const kind = item.content.kind;
    if (kind !== 'ammo' && kind !== 'salvage') continue;
    const dx = item.pos.x - p.x;
    const dz = item.pos.z - p.z;
    const dy = item.pos.y - p.y;
    if (dx * dx + dz * dz > reach * reach || dy < -1 || dy > 1.4) continue;
    if (counterRoom(sim, actor, item.content) <= 0) continue;
    const chest = { x: p.x, y: p.y + actor.height * 0.6, z: p.z };
    if (!sim.world.segmentClear(chest, { x: item.pos.x, y: item.pos.y + 0.25, z: item.pos.z }, 'solid')) continue;
    collectCounter(sim, actor, item, true);
  }
}

function interact(sim: Sim, actor: Actor): void {
  const target = findInteraction(sim, actor);
  if (!target) return;
  switch (target.kind) {
    case 'loot': {
      const item = sim.loot.items.get(target.id);
      if (item) takeItem(sim, actor, item);
      break;
    }
    case 'cache':
      openCache(sim, actor, target.index);
      break;
    case 'door':
      sim.build.toggleDoor(actor, target.pieceId);
      break;
    case 'switch': {
      const pos = sim.map.practice.switches[target.index]!.pos;
      sim.emit({ type: 'switch', actor: actor.id, index: target.index, pos: clone(pos) });
      break;
    }
  }
}

// ---------------------------------------------------------------------------
// Loadouts and eliminations
// ---------------------------------------------------------------------------

/**
 * Gives content to an actor without a world pickup (drills, practice rack).
 * Returns what did not fit; never replaces items.
 */
export function giveContent(sim: Sim, actor: Actor, content: LootContent): LootContent | null {
  const inv = actor.inventory;
  switch (content.kind) {
    case 'weapon': {
      const slot = freeSlot(inv);
      if (slot < 0) return content;
      inv.slots[slot] = { ...content, mag: clamp(content.mag, 0, WEAPONS[content.id].magazine) };
      noteWeapon(sim, actor);
      return null;
    }
    case 'consumable': {
      const left = content.count - addConsumables(inv, content.id, content.count);
      return left > 0 ? { ...content, count: left } : null;
    }
    case 'ammo':
    case 'salvage': {
      const n = Math.min(counterRoom(sim, actor, content), content.count);
      if (content.kind === 'ammo') inv.ammo[content.ammo] += n;
      else inv.salvage += n;
      return n < content.count ? { ...content, count: content.count - n } : null;
    }
  }
}

/** Spills an eliminated actor's items (and salvage) around their position. */
export function dropOnElimination(sim: Sim, actor: Actor): void {
  const inv = actor.inventory;
  const drops: LootContent[] = [];
  for (const s of inv.slots) if (s) drops.push({ ...s });
  for (const ammo of AMMO_TYPES) {
    if (inv.ammo[ammo] > 0) drops.push({ kind: 'ammo', ammo, count: inv.ammo[ammo] });
  }
  if (sim.ruleset === 'build') drops.push({ kind: 'salvage', count: inv.salvage + SALVAGE.eliminationBonus });
  clearInventory(actor);
  if (drops.length === 0) return;

  const { x, z } = actor.pos;
  // Someone eliminated mid-air spills their items on the ground below.
  const base = { x, y: restingHeight(sim.world, x, z, actor.pos.y + 0.8), z };
  drops.forEach((content, i) => {
    const radius = LOOT.spillRadius + (i % 2) * 0.35;
    sim.loot.add(scatterSpot(sim.world, base, actor.yaw + i * GOLDEN_ANGLE, radius), content, 'elimination');
  });
}
