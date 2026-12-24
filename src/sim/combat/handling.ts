/** Small predicates shared by the weapon, melee, consumable and inventory code. */
import type { Actor, ItemStack, MoveState, WeaponStack } from '../types';

export const DEG = Math.PI / 180;

/** Tolerance for timers that count down in fixed ticks. */
export const TIME_EPS = 1e-9;

/** Deployment and swimming: the hands are busy and held buttons do not carry over. */
export function isTravelling(a: Actor): boolean {
  return a.move === 'transport' || a.move === 'freefall' || a.move === 'glide' || a.move === 'swim';
}

const BUSY_MOVES: ReadonlySet<MoveState> = new Set<MoveState>(['mantle', 'swim', 'freefall', 'glide', 'transport']);

/** Whether the actor can currently swing, shoot, reload or use an item at all. */
export function canUseHands(a: Actor): boolean {
  return a.mode !== 'edit' && !BUSY_MOVES.has(a.move);
}

export function equippedStack(a: Actor): ItemStack | null {
  return a.inventory.slots[a.inventory.active] ?? null;
}

export function equippedWeapon(a: Actor): WeaponStack | null {
  const s = equippedStack(a);
  return s?.kind === 'weapon' ? s : null;
}

/** Counts a timer down by `dt`, snapping to exactly zero when it expires. */
export function tickDown(t: number, dt: number): number {
  const rest = t - dt;
  return rest <= TIME_EPS ? 0 : rest;
}
