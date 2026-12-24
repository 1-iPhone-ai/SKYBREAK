/** Walking, running, sprinting and wading, plus the jumps that start from the floor. */
import { MOVEMENT } from '../tuning';
import type { Actor, ActorCommand, MoveState } from '../types';
import type { Tick, Wish } from './context';
import { LEDGE_FORWARD, tryLedge } from './mantle';
import {
  approachHorizontal,
  clipVelocity,
  groundAt,
  MAX_SUBSTEP,
  moveStep,
  refuseCramped,
  supportSlope,
  TAN_MAX_WALK,
  type Slope,
} from './physics';
import { enterAir, enterGround, enterSwim, tryJump } from './transitions';

export function groundSpeed(actor: Actor, cmd: ActorCommand, wish: Wish): number {
  let speed: number;
  if (actor.sprinting) speed = MOVEMENT.sprintSpeed;
  else if (actor.crouched) speed = MOVEMENT.crouchSpeed * wish.amount;
  else if (cmd.walk) speed = Math.min(MOVEMENT.walkSpeed, MOVEMENT.runSpeed * wish.amount);
  else speed = MOVEMENT.runSpeed * wish.amount;
  speed *= wish.scale;
  if (cmd.aim && actor.mode === 'combat') speed *= MOVEMENT.adsSpeedScale;
  if (actor.use && !actor.sprinting) speed *= MOVEMENT.consumableSpeedScale;
  if (actor.wading > MOVEMENT.wadeDepth) speed *= MOVEMENT.wadeSpeedScale;
  if (actor.mode === 'build') speed *= MOVEMENT.buildSpeedScale;
  return speed;
}

/**
 * Moves along the floor in substeps: climbs steps, snaps down slopes and walks
 * off edges. Also used by slides.
 */
export function followGround(tick: Tick, dx: number, dz: number): void {
  const { world, actor } = tick;
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / MAX_SUBSTEP));
  let supported = true;
  for (let i = 0; i < steps; i++) {
    const { x, z } = actor.pos;
    const contact = moveStep(world, actor, dx / steps, dz / steps, MOVEMENT.stepHeight);
    if (contact) clipVelocity(actor.vel, contact);
    if (!supported) continue;
    const ground = groundAt(world, actor.pos.x, actor.pos.z, actor.pos.y + MOVEMENT.stepHeight);
    if (ground.y < actor.pos.y - MOVEMENT.groundSnap) {
      enterAir(actor, false);
      supported = false;
      continue;
    }
    if (refuseCramped(world, actor, ground.y, x, z)) return;
    actor.pos.y = ground.y;
    actor.groundSurface = ground.surface;
  }
}

function walk(tick: Tick, slope: Slope): void {
  const { actor, cmd, wish, dt } = tick;
  const speed = groundSpeed(actor, cmd, wish);
  let tx = wish.x * speed;
  let tz = wish.z * speed;
  if (slope.tan > TAN_MAX_WALK) {
    // No climbing: drop the uphill part of the input and slide down the face.
    const uphill = Math.max(0, tx * slope.ux + tz * slope.uz);
    const drag = (MOVEMENT.steepSlideSpeed * slope.tan) / Math.hypot(1, slope.tan);
    tx -= slope.ux * (uphill + drag);
    tz -= slope.uz * (uphill + drag);
  }
  const speeding = Math.hypot(tx, tz) >= Math.hypot(actor.vel.x, actor.vel.z);
  approachHorizontal(actor.vel, tx, tz, (speeding ? MOVEMENT.groundAccel : MOVEMENT.groundDecel) * dt);
  followGround(tick, actor.vel.x * dt, actor.vel.z * dt);
}

export function stepGround(tick: Tick): MoveState | null {
  const { world, actor, wish } = tick;
  const support = groundAt(world, actor.pos.x, actor.pos.z, actor.pos.y + MOVEMENT.stepHeight);
  if (support.y < actor.pos.y - MOVEMENT.groundSnap) {
    // The floor went away: a piece broke, or something moved us above it.
    enterAir(actor, false);
    return 'air';
  }
  enterGround(actor, support);
  const slope = supportSlope(world, support, actor.pos.x, actor.pos.z);
  const steep = slope.tan > TAN_MAX_WALK;
  if (steep) actor.coyote = 0;
  else if (actor.jumpBuffer > 0) {
    if (wish.forward > LEDGE_FORWARD && tryLedge(tick, 'ground')) return 'mantle';
    if (tryJump(tick)) return 'air';
  }

  walk(tick, slope);
  // Sliding off the bottom of a cliff grants no coyote jump.
  if (steep) actor.coyote = 0;
  if (actor.move === 'ground' && world.waterLevel - actor.pos.y > MOVEMENT.swimDepth) enterSwim(tick, false);
  return null;
}
