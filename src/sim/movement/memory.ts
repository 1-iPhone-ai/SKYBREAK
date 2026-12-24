/** Controller-private per-actor state that no other system reads. */
import type { Actor } from '../types';

export interface MotionMemory {
  /** Ground distance covered since the last footstep. */
  stride: number;
  /** Time since the last swim stroke sound. */
  strokeClock: number;
  /** A held crouch key was used up by cancelling a slide; ignore it until released. */
  crouchHoldSpent: boolean;
}

const memories = new WeakMap<Actor, MotionMemory>();

export function memoryOf(actor: Actor): MotionMemory {
  let memory = memories.get(actor);
  if (!memory) memories.set(actor, (memory = { stride: 0, strokeClock: 0, crouchHoldSpent: false }));
  return memory;
}
