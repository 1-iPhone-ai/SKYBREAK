/** Weapons in hand: which to hold, trigger discipline and consumables. */
import type { Rng } from '../shared/rng';
import { equippedWeapon } from '../sim/combat/handling';
import { SIM_DT, WEAPONS } from '../sim/tuning';
import type { Actor, ActorCommand, ConsumableId, WeaponId, WeaponStack } from '../sim/types';

/** The farthest a bot bothers shooting with each weapon (metres). */
export const MAX_RANGE: Readonly<Record<WeaponId, number>> = { carbine: 110, scattergun: 18, longrifle: 250 };
/** The distance each weapon is fought from. */
export const PREFERRED_RANGE: Readonly<Record<WeaponId, number>> = { carbine: 22, scattergun: 6, longrifle: 55 };

export interface Held {
  slot: number;
  stack: WeaponStack;
}

export function weapons(actor: Actor): Held[] {
  const out: Held[] = [];
  actor.inventory.slots.forEach((stack, slot) => {
    if (stack?.kind === 'weapon') out.push({ slot, stack });
  });
  return out;
}

/** Rounds in the magazine plus reserve. */
export const rounds = (actor: Actor, stack: WeaponStack): number => stack.mag + actor.inventory.ammo[WEAPONS[stack.id].ammo];

export const armed = (actor: Actor): boolean => weapons(actor).some((w) => rounds(actor, w.stack) > 0);

export const totalRounds = (actor: Actor): number => weapons(actor).reduce((n, w) => n + rounds(actor, w.stack), 0);

export function slotOf(actor: Actor, id: ConsumableId): number {
  return actor.inventory.slots.findIndex((s) => s?.kind === 'consumable' && s.id === id);
}

/** How well a weapon suits a fight at `d` metres (0..1). */
function suits(id: WeaponId, d: number): number {
  if (id === 'scattergun') return d < 7 ? 1 : d < 12 ? 0.75 : d < 18 ? 0.3 : 0;
  if (id === 'carbine') return d < 7 ? 0.65 : d < 45 ? 0.9 : d < MAX_RANGE.carbine ? 0.6 : 0.1;
  return d < 10 ? 0.15 : d < 30 ? 0.45 : d < 55 ? 0.8 : 1;
}

/** The slot to fight with at `d` metres, or null without a loaded or loadable weapon. */
export function bestSlot(actor: Actor, d: number): number | null {
  let best: number | null = null;
  let bestScore = -Infinity;
  for (const { slot, stack } of weapons(actor)) {
    if (rounds(actor, stack) <= 0) continue;
    let score = suits(stack.id, d) + stack.rarity * 0.04;
    // An empty magazine costs a reload; the weapon in hand costs no swap.
    if (stack.mag === 0) score -= 0.35;
    if (slot === actor.inventory.active) score += 0.15;
    if (score > bestScore) {
      best = slot;
      bestScore = score;
    }
  }
  return best;
}

type FireButtons = Pick<ActorCommand, 'fire' | 'firePressed'>;

export class Trigger {
  /** Whether fire was up on the previous tick. */
  private released = true;
  private burst = 5;
  private pauseUntil = 0;
  private shots = 0;

  /** Fire buttons for this tick. `want`: the crosshair is on something worth shooting. */
  pull(actor: Actor, want: boolean, distance: number, time: number, rng: Rng): FireButtons {
    if (actor.stats.shotsFired !== this.shots) {
      this.shots = actor.stats.shotsFired;
      this.burst--;
    }
    const stack = equippedWeapon(actor);
    if (!want || !stack || !actor.fireArmed || time < this.pauseUntil) return this.release();
    if (WEAPONS[stack.id].auto) {
      // Far off, short bursts keep the spread down.
      if (distance > 25 && this.burst <= 0) {
        this.burst = rng.int(3, 6);
        this.pauseUntil = time + rng.float(0.12, 0.28);
        return this.release();
      }
      return this.press();
    }
    if (!this.released || actor.weapon.cooldown > SIM_DT || actor.weapon.equipTimer > 0) return this.release();
    return this.press();
  }

  /** Starts the consumable in `slot`: select it, then one fresh press. */
  consume(actor: Actor, slot: number): FireButtons & { selectSlot: number | null } {
    const selected = actor.inventory.active === slot;
    // A press that started nothing is let go of, so that the next tick can press again.
    const ready = this.released && selected && !actor.use && actor.fireArmed && actor.weapon.equipTimer <= 0;
    return { selectSlot: selected ? null : slot, ...(ready ? this.press() : this.release()) };
  }

  private press(): FireButtons {
    const firePressed = this.released;
    this.released = false;
    return { fire: true, firePressed };
  }

  private release(): FireButtons {
    this.released = true;
    return { fire: false, firePressed: false };
  }
}
