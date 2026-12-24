/** Distance-paced footsteps, heard by the player and by bots. */
import { clone } from '../../shared/math';
import type { FootstepKind } from '../events';
import { MOVEMENT } from '../tuning';
import type { Actor, Surface } from '../types';
import type { World } from '../world/world';
import type { Tick } from './context';

const STRIDE: Record<FootstepKind, number> = {
  walk: MOVEMENT.strideWalk,
  run: MOVEMENT.strideRun,
  sprint: MOVEMENT.strideSprint,
  crouch: MOVEMENT.strideCrouch,
};

/** What the feet are touching, counting shallow water. */
export function footing(world: World, actor: Actor): Surface {
  return world.waterLevel - actor.pos.y > MOVEMENT.wadeDepth ? 'water' : actor.groundSurface;
}

export function updateFootsteps(tick: Tick, moved: number): void {
  const { sim, world, actor, memory, dt } = tick;
  if (actor.move !== 'ground' || moved < MOVEMENT.footstepMinSpeed * dt) return;
  // Walking pace (walk key, aiming, healing) is quieter than a run.
  let kind: FootstepKind = moved / dt > (MOVEMENT.walkSpeed + MOVEMENT.runSpeed) / 2 ? 'run' : 'walk';
  if (actor.crouched) kind = 'crouch';
  else if (actor.sprinting) kind = 'sprint';
  memory.stride += moved;
  if (memory.stride < STRIDE[kind]) return;
  memory.stride %= STRIDE[kind];
  sim.emit({ type: 'footstep', actor: actor.id, pos: clone(actor.pos), surface: footing(world, actor), kind });
}
