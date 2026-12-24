/** Momentum slides: entry boost, slope physics, limited steering and their exits. */
import { clamp, clone, forwardXZ, lerp } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { Actor, ActorCommand, MoveState } from '../types';
import type { World } from '../world/world';
import type { Tick, Wish } from './context';
import { followGround } from './ground';
import { footing } from './footsteps';
import { fitsAt, groundAt } from './physics';
import { requestHeight, setHeight, settleStance } from './stance';
import { enterAir, tryJump } from './transitions';

/** Distance ahead and behind at which the slope is measured. */
const SLOPE_SAMPLE = 0.35;
/** A bigger height change within one sample is an edge, not a slope. */
const MAX_SAMPLE_RISE = 0.7;

export function canStartSlide(actor: Actor, cmd: ActorCommand): boolean {
  return (
    cmd.crouchPressed &&
    actor.move === 'ground' &&
    actor.slideCooldown <= 0 &&
    actor.wading <= MOVEMENT.wadeDepth &&
    Math.hypot(actor.vel.x, actor.vel.z) >= MOVEMENT.slideMinSpeed
  );
}

export function startSlide(tick: Tick): void {
  const { sim, world, actor } = tick;
  const speed = Math.hypot(actor.vel.x, actor.vel.z);
  // Momentum already beyond a sprint is carried, never topped up, so chains cannot stack speed.
  const boost = speed > MOVEMENT.sprintSpeed + 0.05 ? 0 : MOVEMENT.slideBoost;
  const scale = Math.min(speed + boost, MOVEMENT.slideMaxSpeed) / speed;
  actor.vel.x *= scale;
  actor.vel.z *= scale;
  actor.move = 'slide';
  actor.slideTime = 0;
  actor.sprinting = false;
  actor.crouchLatched = false;
  setHeight(actor, MOVEMENT.slideHeight);
  sim.emit({ type: 'slide', actor: actor.id, pos: clone(actor.pos), surface: footing(world, actor) });
}

function leaveSlide(actor: Actor): void {
  actor.move = 'ground';
  actor.slideTime = 0;
  actor.slideCooldown = MOVEMENT.slideCooldown;
}

/** Aiming ends a slide standing (if there is room); a still-held crouch key does not undo it. */
function cancelSlide(tick: Tick): void {
  const { world, actor, cmd, memory } = tick;
  leaveSlide(actor);
  actor.crouchLatched = false;
  memory.crouchHoldSpent = cmd.crouchHeld;
  requestHeight(world, actor, MOVEMENT.standHeight);
}

/** Jumps out of a slide with (capped) momentum, if there is room to stand. */
function slideJump(tick: Tick): boolean {
  const { world, actor, cmd, memory } = tick;
  if (!fitsAt(world, actor.pos, MOVEMENT.standHeight)) return false;
  const height = actor.height;
  setHeight(actor, MOVEMENT.standHeight);
  if (!tryJump(tick)) {
    setHeight(actor, height);
    return false;
  }
  actor.crouchLatched = false;
  memory.crouchHoldSpent = cmd.crouchHeld;
  const speed = Math.hypot(actor.vel.x, actor.vel.z);
  if (speed > MOVEMENT.slideJumpMaxSpeed) {
    actor.vel.x *= MOVEMENT.slideJumpMaxSpeed / speed;
    actor.vel.z *= MOVEMENT.slideJumpMaxSpeed / speed;
  }
  return true;
}

/** Rise per metre along the slide, on whatever it rides: terrain or ramps. */
function slopeAlong(world: World, actor: Actor, dx: number, dz: number): number {
  const { x, y, z } = actor.pos;
  const at = (s: number) => world.groundAt(x + dx * s, z + dz * s, y + MOVEMENT.stepHeight, 0.05).y;
  const ahead = at(SLOPE_SAMPLE) - y;
  const behind = y - at(-SLOPE_SAMPLE);
  let rise = 0;
  let run = 0;
  for (const change of [ahead, behind]) {
    if (Math.abs(change) > MAX_SAMPLE_RISE) continue;
    rise += change;
    run += SLOPE_SAMPLE;
  }
  return run > 0 ? rise / run : 0;
}

/** Turns the slide toward the input by at most `maxTurn`; pulling back never reverses it. */
function steer(x: number, z: number, wish: Wish, maxTurn: number): { x: number; z: number } {
  const dot = x * wish.x + z * wish.z;
  if (wish.amount === 0 || dot < -0.5) return { x, z };
  const turn = clamp(Math.atan2(x * wish.z - z * wish.x, dot), -maxTurn, maxTurn);
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  return { x: x * cos - z * sin, z: x * sin + z * cos };
}

export function stepSlide(tick: Tick): MoveState | null {
  const { world, actor, cmd, memory, wish, dt } = tick;
  if (cmd.aim && actor.mode === 'combat') {
    cancelSlide(tick);
    return 'ground';
  }
  const support = groundAt(world, actor.pos.x, actor.pos.z, actor.pos.y + MOVEMENT.stepHeight);
  if (support.y < actor.pos.y - MOVEMENT.groundSnap) {
    enterAir(actor, false);
    return 'air';
  }
  actor.pos.y = support.y;
  actor.groundSurface = support.surface;
  actor.grounded = true;
  if (actor.jumpBuffer > 0 && slideJump(tick)) return 'air';

  const speed = Math.hypot(actor.vel.x, actor.vel.z);
  const facing = forwardXZ(actor.yaw);
  const dirX = speed > 1e-6 ? actor.vel.x / speed : facing.x;
  const dirZ = speed > 1e-6 ? actor.vel.z / speed : facing.z;
  const grade = slopeAlong(world, actor, dirX, dirZ);
  // Gravity along the incline (negative grade is downhill) against friction, which eases off
  // downhill so that a gentle slope adds speed as well as a steep one.
  const pull = (MOVEMENT.gravity * MOVEMENT.slideSlopeFactor * grade) / Math.hypot(1, grade);
  const downhill = clamp(-grade / MOVEMENT.slideDownhillGrade, 0, 1);
  const friction = lerp(MOVEMENT.slideFriction, MOVEMENT.slideDownhillFriction, downhill);
  const next = clamp(speed - (pull + friction) * dt, 0, MOVEMENT.slideMaxSpeed);
  const dir = steer(dirX, dirZ, wish, MOVEMENT.slideSteerRate * dt);
  actor.vel.x = dir.x * next;
  actor.vel.z = dir.z * next;
  actor.vel.y = 0;
  followGround(tick, actor.vel.x * dt, actor.vel.z * dt);
  if (actor.move !== 'slide') return null; // slid off an edge

  actor.slideTime += dt;
  const spent = Math.hypot(actor.vel.x, actor.vel.z) < MOVEMENT.slideEndSpeed || actor.slideTime >= MOVEMENT.slideMaxTime;
  if (spent || world.waterLevel - actor.pos.y > MOVEMENT.wadeDepth) {
    // Stay low under cover, or if crouch is still wanted.
    leaveSlide(actor);
    settleStance(world, actor, cmd, memory);
  }
  return null;
}
