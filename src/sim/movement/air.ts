/** Ballistic movement: jumps, falls, ledge catches, lift rides and landings. */
import { approach } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { Actor, MoveState } from '../types';
import type { Tick } from './context';
import { LEDGE_FORWARD, tryLedge } from './mantle';
import {
  approachHorizontal,
  clipVelocity,
  groundAt,
  headroom,
  heightAboveGround,
  MAX_SUBSTEP,
  moveStep,
  refuseCramped,
} from './physics';
import { enterGlide, enterSwim, land, tryJump } from './transitions';

/** Eases vertical speed toward `target` (negative is down), or toward the lift inside an updraft. */
export function applyVertical(actor: Actor, target: number, rate: number, dt: number): void {
  if (actor.inUpdraft) actor.vel.y = approach(actor.vel.y, MOVEMENT.updraftLiftSpeed, MOVEMENT.updraftAccel * dt);
  else actor.vel.y = approach(actor.vel.y, target, rate * dt);
}

/** Moves up or down, stopping at ceilings. True once it has landed or splashed down. */
function moveVertically(tick: Tick, dy: number, safeLanding: boolean): boolean {
  const { world, actor } = tick;
  const pos = actor.pos;
  if (dy > 0) {
    const room = headroom(world, actor);
    if (dy <= room) {
      pos.y += dy;
    } else {
      pos.y += Math.max(0, room);
      actor.vel.y = 0;
    }
    // Rising into a hillside carries the jump up the slope rather than into it.
    pos.y = Math.max(pos.y, world.terrain.heightAt(pos.x, pos.z));
    return false;
  }
  const ground = groundAt(world, pos.x, pos.z, pos.y + MOVEMENT.airStepHeight);
  const next = pos.y + dy;
  if (next < world.waterLevel - MOVEMENT.splashDepth && world.waterLevel - ground.y > MOVEMENT.swimDepth) {
    pos.y = Math.max(next, ground.y);
    enterSwim(tick, true);
    return true;
  }
  if (next > ground.y) {
    pos.y = next;
    return false;
  }
  land(tick, ground, -actor.vel.y, safeLanding);
  return true;
}

/** Collides and moves an airborne actor, stopping at the first floor or deep water. */
export function fly(tick: Tick, safeLanding: boolean): void {
  const { world, actor, dt } = tick;
  const vel = actor.vel;
  const travel = Math.max(Math.hypot(vel.x, vel.z), Math.abs(vel.y)) * dt;
  const steps = Math.max(1, Math.ceil(travel / MAX_SUBSTEP));
  const slice = dt / steps;
  for (let i = 0; i < steps; i++) {
    const { x, z } = actor.pos;
    const contact = moveStep(world, actor, vel.x * slice, vel.z * slice, MOVEMENT.airStepHeight);
    if (contact) clipVelocity(vel, contact);
    const floor = groundAt(world, actor.pos.x, actor.pos.z, actor.pos.y + MOVEMENT.airStepHeight);
    refuseCramped(world, actor, floor.y, x, z);
    if (moveVertically(tick, vel.y * slice, safeLanding)) return;
  }
}

/**
 * Limited air control: bends momentum without building speed past the steering
 * cap. A rising column of air gives full control instead, settling into a hover
 * without input so that walking into a lift does not carry you out of it.
 */
function steerAir(tick: Tick): void {
  const { actor, cmd, wish, dt } = tick;
  const vel = actor.vel;
  const pace = actor.crouched ? MOVEMENT.crouchSpeed : cmd.walk ? MOVEMENT.walkSpeed : MOVEMENT.runSpeed;
  const desired = pace * wish.amount * wish.scale;
  if (actor.inUpdraft) {
    approachHorizontal(vel, wish.x * desired, wish.z * desired, MOVEMENT.updraftAirAccel * dt);
    return;
  }
  if (wish.amount === 0) return;
  const cap = Math.max(Math.hypot(vel.x, vel.z), Math.min(MOVEMENT.maxAirSpeed, desired));
  vel.x += wish.x * MOVEMENT.airAccel * dt;
  vel.z += wish.z * MOVEMENT.airAccel * dt;
  const speed = Math.hypot(vel.x, vel.z);
  if (speed <= cap) return;
  vel.x *= cap / speed;
  vel.z *= cap / speed;
}

function canDeploy(tick: Tick): boolean {
  const { world, actor } = tick;
  if (actor.deployWindow <= 0) return false;
  // Just above the floor a press is a buffered jump, not a wingsuit.
  return actor.inUpdraft || heightAboveGround(world, actor.pos) >= MOVEMENT.updraftMinDeployAgl;
}

export function stepAir(tick: Tick): MoveState | null {
  const { actor, cmd, wish, dt } = tick;
  actor.airTime += dt;
  // The press that started a jump has been consumed (no buffer), so it cannot also deploy.
  if (cmd.jumpPressed && actor.jumpBuffer > 0 && canDeploy(tick)) {
    enterGlide(tick);
    return 'glide';
  }
  // Safety net inside the grace window after a tower gives way.
  if (actor.autoDeploy && actor.vel.y <= -MOVEMENT.fallSafeSpeed && canDeploy(tick)) {
    enterGlide(tick);
    return 'glide';
  }
  const reaching = (cmd.jumpHeld || actor.jumpBuffer > 0) && wish.forward > LEDGE_FORWARD;
  if (reaching && actor.vel.y <= MOVEMENT.ledgeCatchMaxRise && tryLedge(tick, 'air')) return 'mantle';
  if (actor.jumpBuffer > 0) tryJump(tick); // coyote time
  steerAir(tick);
  applyVertical(actor, -MOVEMENT.terminalVelocity, MOVEMENT.gravity, dt);
  fly(tick, false);
  return null;
}
