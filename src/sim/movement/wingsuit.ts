/** Skydive, wingsuit glide and the wind towers' updrafts. */
import { forwardXZ, lerp, saturate } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { Actor, ActorCommand, MoveState } from '../types';
import { applyVertical, fly } from './air';
import type { Tick } from './context';
import { approachHorizontal, heightAboveGround } from './physics';
import { requestHeight } from './stance';
import { enterAir, enterGlide } from './transitions';

/** 0..1: pushing forward while looking down. */
function diveAmount(actor: Actor, cmd: ActorCommand): number {
  return saturate(cmd.moveY) * saturate(-actor.pitch / MOVEMENT.divePitch);
}

/** Lifts anyone inside a tower's updraft and keeps their redeploy window open. */
export function updateUpdraft(tick: Tick): void {
  const { sim, actor, dt } = tick;
  actor.inUpdraft = actor.move !== 'mantle' && sim.env.updraftAt(actor.pos);
  if (!actor.inUpdraft) {
    actor.deployWindow = Math.max(0, actor.deployWindow - dt);
    // A tower's grace ends with its window, however the rider spent it.
    if (actor.deployWindow === 0) actor.autoDeploy = false;
    return;
  }
  actor.deployWindow = Math.max(actor.deployWindow, MOVEMENT.updraftDeployWindow);
  if (actor.move === 'ground' || actor.move === 'slide' || actor.move === 'swim') enterAir(actor, true);
}

export function stepFreefall(tick: Tick): MoveState | null {
  const { world, actor, cmd, wish, dt } = tick;
  actor.airTime += dt;
  requestHeight(world, actor, MOVEMENT.standHeight);
  const clearance = heightAboveGround(world, actor.pos);
  if (clearance <= MOVEMENT.autoDeployAgl || (cmd.jumpPressed && clearance >= MOVEMENT.minDeployAgl)) {
    enterGlide(tick);
    return 'glide';
  }
  const dive = diveAmount(actor, cmd);
  const speed = lerp(MOVEMENT.freefallSpeed, MOVEMENT.freefallDiveSpeed, dive) * wish.amount;
  approachHorizontal(actor.vel, wish.x * speed, wish.z * speed, MOVEMENT.freefallAccel * dt);
  const fall = lerp(MOVEMENT.freefallFallSpeed, MOVEMENT.freefallDiveFallSpeed, dive);
  applyVertical(actor, -fall, MOVEMENT.gravity, dt);
  fly(tick, true);
  return null;
}

export function stepGlide(tick: Tick): MoveState | null {
  const { actor, cmd, dt } = tick;
  actor.airTime += dt;
  const forward = forwardXZ(actor.yaw);
  const dive = diveAmount(actor, cmd);
  const speed =
    cmd.moveY < -0.1 ? MOVEMENT.glideSpeed * MOVEMENT.glideBrakeScale : lerp(MOVEMENT.glideSpeed, MOVEMENT.glideDiveSpeed, dive);
  approachHorizontal(actor.vel, forward.x * speed, forward.z * speed, MOVEMENT.glideTurnAccel * dt);
  applyVertical(actor, -lerp(MOVEMENT.glideSink, MOVEMENT.glideDiveSink, dive), MOVEMENT.glideSinkAccel, dt);
  fly(tick, true);
  if (actor.move === 'ground') {
    // Touching down sheds the glide speed to a run.
    const ground = Math.hypot(actor.vel.x, actor.vel.z);
    if (ground > MOVEMENT.runSpeed) {
      actor.vel.x *= MOVEMENT.runSpeed / ground;
      actor.vel.z *= MOVEMENT.runSpeed / ground;
    }
  }
  return null;
}
