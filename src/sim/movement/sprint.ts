/** Sprint intent (hold, toggle or automatic) and stamina. */
import { MOVEMENT } from '../tuning';
import type { Actor, ActorCommand } from '../types';
import type { Wish } from './context';

/** Stick deflection toward the front needed to sprint. */
const SPRINT_FORWARD = 0.5;

/** Aiming or firing ends a sprint. In Build and Edit those buttons place and select, so running continues. */
const handsBusy = (actor: Actor, cmd: ActorCommand) => actor.mode === 'combat' && (cmd.aim || cmd.fire);

function updateLatch(actor: Actor, cmd: ActorCommand, wish: Wish): void {
  if (!cmd.sprintToggle || handsBusy(actor, cmd) || cmd.walk) actor.sprintLatched = false;
  else if (cmd.sprintPressed) actor.sprintLatched = !actor.sprintLatched;
  // Coming to a stop or backing off ends a toggled sprint.
  else if (wish.amount === 0 || wish.forward < 0) actor.sprintLatched = false;
}

export function updateSprint(actor: Actor, cmd: ActorCommand, wish: Wish): void {
  updateLatch(actor, cmd, wish);
  const asked = cmd.autoSprint || (cmd.sprintToggle ? actor.sprintLatched : cmd.sprintHeld);
  actor.sprinting =
    asked &&
    // A heal or armor cell is only dropped for a fresh sprint press, not for a sprint already held.
    (!actor.use || cmd.sprintPressed) &&
    actor.move === 'ground' &&
    !actor.crouched &&
    !actor.exhausted &&
    actor.stamina > 0 &&
    !handsBusy(actor, cmd) &&
    !cmd.walk &&
    wish.forward > SPRINT_FORWARD;
}

/** Drains while sprinting; recovers after a short delay. Running dry locks sprint until recovered. */
export function updateStamina(actor: Actor, dt: number): void {
  if (actor.sprinting) {
    actor.stamina = Math.max(0, actor.stamina - MOVEMENT.sprintDrain * dt);
    actor.staminaDelay = MOVEMENT.staminaRegenDelay;
    if (actor.stamina <= 0) {
      actor.exhausted = true;
      actor.sprinting = false;
    }
  } else if (actor.staminaDelay > 0) {
    actor.staminaDelay = Math.max(0, actor.staminaDelay - dt);
  } else {
    actor.stamina = Math.min(MOVEMENT.staminaMax, actor.stamina + MOVEMENT.staminaRegen * dt);
  }
  if (actor.exhausted && actor.stamina >= MOVEMENT.sprintResumeAt) actor.exhausted = false;
}
