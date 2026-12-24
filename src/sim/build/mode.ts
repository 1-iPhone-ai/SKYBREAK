/** Switching an actor between combat, build and edit. */
import type { Actor, ActorMode, BuildRuntime } from '../types';

export function cancelHold(b: BuildRuntime): void {
  b.holdPiece = null;
  b.holdTime = 0;
  b.repeatTimer = 0;
  b.placedThisHold = false;
  b.lastPlacedKey = null;
}

/** Every context change disarms fire and place, so a button held across it does nothing. */
export function setMode(a: Actor, mode: ActorMode): void {
  if (a.mode === 'combat' && mode === 'build') a.build.rotation = 0;
  a.mode = mode;
  a.fireArmed = false;
  a.build.armed = false;
  cancelHold(a.build);
  if (mode !== 'edit') a.edit = null;
}

/** Building needs hands free: not aboard the ship or in the wingsuit. */
export function canBuild(a: Actor): boolean {
  return a.alive && a.move !== 'transport' && a.move !== 'freefall' && a.move !== 'glide';
}
