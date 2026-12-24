/** Capsule height, crouch input and eye height. */
import { approach } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { Actor, ActorCommand } from '../types';
import type { World } from '../world/world';
import type { MotionMemory } from './memory';
import { fitsAt } from './physics';

export function setHeight(actor: Actor, height: number): void {
  actor.height = height;
  actor.crouched = height <= MOVEMENT.crouchHeight;
}

/**
 * Changes the capsule height. Shrinking always succeeds; growing needs room,
 * settling for a crouch when only that fits.
 */
export function requestHeight(world: World, actor: Actor, height: number): void {
  if (height <= actor.height || fitsAt(world, actor.pos, height)) {
    setHeight(actor, height);
    return;
  }
  const { crouchHeight } = MOVEMENT;
  if (actor.height < crouchHeight && height > crouchHeight && fitsAt(world, actor.pos, crouchHeight)) {
    setHeight(actor, crouchHeight);
  }
}

export function wantsCrouch(actor: Actor, cmd: ActorCommand, memory: MotionMemory): boolean {
  return cmd.crouchToggle ? actor.crouchLatched : cmd.crouchHeld && !memory.crouchHoldSpent;
}

/** Updates the toggle latch. A press that started a slide must not latch. */
export function readCrouch(actor: Actor, cmd: ActorCommand, memory: MotionMemory, usedBySlide: boolean): void {
  if (!cmd.crouchHeld) memory.crouchHoldSpent = false;
  if (!cmd.crouchToggle) actor.crouchLatched = false;
  else if (cmd.crouchPressed && !usedBySlide) actor.crouchLatched = !actor.crouchLatched;
}

/** Sprint or jump stands a latched crouch up if there is room; that jump press is used up. */
export function releaseLatch(world: World, actor: Actor, cmd: ActorCommand): void {
  if (!actor.crouchLatched || !(cmd.sprintPressed || cmd.jumpPressed)) return;
  if (!fitsAt(world, actor.pos, MOVEMENT.standHeight)) return;
  actor.crouchLatched = false;
  if (cmd.jumpPressed) actor.jumpBuffer = 0;
}

/** Crouches or stands according to intent, never growing into geometry. */
export function settleStance(world: World, actor: Actor, cmd: ActorCommand, memory: MotionMemory): void {
  requestHeight(world, actor, wantsCrouch(actor, cmd, memory) ? MOVEMENT.crouchHeight : MOVEMENT.standHeight);
}

/** Eases the eye toward the stance height; the camera, muzzle and HUD read it. */
export function updateViewHeight(actor: Actor, dt: number): void {
  const target =
    actor.height >= MOVEMENT.standHeight
      ? MOVEMENT.standView
      : actor.height >= MOVEMENT.crouchHeight
        ? MOVEMENT.crouchView
        : MOVEMENT.slideView;
  actor.viewHeight = approach(actor.viewHeight, target, MOVEMENT.viewSpeed * dt);
}
