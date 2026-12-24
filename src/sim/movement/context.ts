/** What a locomotion state needs for one tick, and how the stick is read. */
import { forwardXZ, rightXZ } from '../../shared/math';
import type { Sim } from '../sim';
import { MOVEMENT } from '../tuning';
import type { Actor, ActorCommand } from '../types';
import type { World } from '../world/world';
import type { MotionMemory } from './memory';

export interface Wish {
  /** World-space unit direction of the input (zero without input). */
  x: number;
  z: number;
  /** Stick deflection, 0..1. */
  amount: number;
  /** Speed factor for strafing and backpedalling in this direction. */
  scale: number;
  /** Forward part of the deflection, -1..1. */
  forward: number;
}

export interface Tick {
  sim: Sim;
  world: World;
  actor: Actor;
  cmd: ActorCommand;
  memory: MotionMemory;
  wish: Wish;
  dt: number;
}

const NO_WISH: Readonly<Wish> = { x: 0, z: 0, amount: 0, scale: 0, forward: 0 };

/** Turns the local stick into a world direction. Diagonals are no faster than straight lines. */
export function readWish(yaw: number, cmd: ActorCommand): Wish {
  const length = Math.hypot(cmd.moveX, cmd.moveY);
  if (!(length > MOVEMENT.moveDeadzone)) return NO_WISH;
  const side = cmd.moveX / length;
  const ahead = cmd.moveY / length;
  const amount = Math.min(1, length);
  const forward = forwardXZ(yaw);
  const right = rightXZ(yaw);
  return {
    x: forward.x * ahead + right.x * side,
    z: forward.z * ahead + right.z * side,
    amount,
    scale: Math.hypot(side * MOVEMENT.strafeScale, ahead * (ahead < 0 ? MOVEMENT.backpedalScale : 1)),
    forward: ahead * amount,
  };
}
