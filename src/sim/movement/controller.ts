/**
 * The single shared movement controller (humans and bots): walk/run/sprint,
 * crouch, slide, jump, vault/mantle, water, wingsuit and updraft.
 *
 * OWNER: movement subsystem.
 */
import type { Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import type { Actor, ActorCommand } from '../types';
import type { World } from '../world/world';

export function stepMovement(_sim: Sim, _actor: Actor, _cmd: ActorCommand, _dt: number): void {
  // TODO
}

/** Whether a capsule of `height` fits with its feet at `pos`. */
export function fitsAt(_world: World, _pos: Vec3, _height: number): boolean {
  return true; // TODO
}
