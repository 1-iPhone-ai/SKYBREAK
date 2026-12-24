/**
 * Quick bar, ammo/salvage counters, pickups, drops and interaction.
 *
 * OWNER: combat/inventory subsystem.
 */
import type { Sim } from '../sim';
import { INVENTORY } from '../tuning';
import type { Actor, ActorCommand, Inventory, LootContent } from '../types';

export function createInventory(): Inventory {
  return {
    slots: new Array(INVENTORY.slots).fill(null),
    active: 0,
    ammo: { light: 0, shells: 0, rifle: 0 },
    salvage: 0,
  };
}

/** Slot selection, inventory operations, interaction and auto-collection. */
export function stepInventory(_sim: Sim, _actor: Actor, _cmd: ActorCommand, _dt: number): void {
  // TODO
}

/**
 * Gives content to an actor without a world pickup (drills, practice rack).
 * Returns what did not fit.
 */
export function giveContent(_sim: Sim, _actor: Actor, _content: LootContent): LootContent | null {
  return _content; // TODO
}

/** Spills an eliminated actor's items (and salvage) around their position. */
export function dropOnElimination(_sim: Sim, _actor: Actor): void {
  // TODO
}
