/**
 * Heals and armor cells. A fresh press with one selected starts a timed use; the
 * item is spent only when it completes and actually has an effect.
 */
import { clone } from '../../shared/math';
import type { Sim } from '../sim';
import { CONSUMABLES, HEALTH } from '../tuning';
import type { Actor, ActorCommand, ConsumableId } from '../types';
import { canUseHands, equippedStack, tickDown } from './handling';

export type UseCancelReason = 'sprint' | 'switched' | 'melee' | 'movement' | 'full';

/** Whether using `id` would change anything right now. */
export function wouldApply(actor: Actor, id: ConsumableId): boolean {
  return id === 'mend' ? actor.health < HEALTH.max : actor.armor < HEALTH.armorMax;
}

export function cancelUse(sim: Sim, actor: Actor, reason: UseCancelReason): void {
  const use = actor.use;
  if (!use) return;
  actor.use = null;
  sim.emit({ type: 'useCancel', actor: actor.id, pos: clone(actor.pos), item: use.item, reason });
}

/**
 * Cancels, progresses or starts a use. `use.timer` counts down from
 * `use.duration` (the remaining time).
 */
export function stepUse(sim: Sim, actor: Actor, cmd: ActorCommand, dt: number): void {
  if (actor.use) {
    if (actor.sprinting) cancelUse(sim, actor, 'sprint');
    else if (actor.mode !== 'combat') cancelUse(sim, actor, 'switched');
    else if (!canUseHands(actor)) cancelUse(sim, actor, 'movement');
    else {
      actor.use.timer = tickDown(actor.use.timer, dt);
      if (actor.use.timer === 0) completeUse(sim, actor);
    }
    return;
  }
  if (cmd.firePressed && actor.fireArmed) startUse(sim, actor);
}

function startUse(sim: Sim, actor: Actor): void {
  const stack = equippedStack(actor);
  if (stack?.kind !== 'consumable') return;
  if (actor.mode !== 'combat' || !canUseHands(actor) || actor.weapon.equipTimer > 0 || actor.melee.cooldown > 0) return;
  if (!wouldApply(actor, stack.id)) {
    const text = stack.id === 'mend' ? 'Health already full' : 'Armor already full';
    sim.emit({ type: 'notice', actor: actor.id, text });
    return;
  }
  // Starting to heal drops out of a toggled or automatic sprint.
  actor.sprinting = false;
  actor.sprintLatched = false;
  const duration = CONSUMABLES[stack.id].useTime;
  actor.use = { slot: actor.inventory.active, item: stack.id, timer: duration, duration };
  sim.emit({ type: 'useStart', actor: actor.id, pos: clone(actor.pos), item: stack.id });
}

function completeUse(sim: Sim, actor: Actor): void {
  const use = actor.use!;
  const slots = actor.inventory.slots;
  const stack = slots[use.slot];
  if (stack?.kind !== 'consumable' || stack.id !== use.item || !wouldApply(actor, use.item)) {
    cancelUse(sim, actor, 'full');
    return;
  }
  const amount = CONSUMABLES[use.item].amount;
  if (use.item === 'mend') actor.health = Math.min(HEALTH.max, actor.health + amount);
  else actor.armor = Math.min(HEALTH.armorMax, actor.armor + amount);
  stack.count--;
  if (stack.count <= 0) slots[use.slot] = null;
  actor.use = null;
  // Another use needs a fresh press.
  actor.fireArmed = false;
  sim.emit({ type: 'useDone', actor: actor.id, pos: clone(actor.pos), item: use.item });
}
