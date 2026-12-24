/** Vaulting and mantling: planned at the jump, then played out as a scripted move. */
import { clone, copy, forwardXZ, set } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { MantleState, MoveState } from '../types';
import type { World } from '../world/world';
import type { Tick } from './context';
import { climbHeight, mantlePoint, pathClear, planLedge, type LedgeLimits, type LedgePlan } from './ledge';
import { groundAt } from './physics';
import { requestHeight, setHeight, settleStance } from './stance';
import { enterAir, enterGround } from './transitions';

export type LedgeContext = 'ground' | 'air' | 'swim';

/** Forward input needed for a jump press to reach for a ledge instead. */
export const LEDGE_FORWARD = 0.3;

/** Input further than this (cosine) from the view direction is not an approach. */
const APPROACH_COS = 0.5;

function limitsFor(tick: Tick, context: LedgeContext): LedgeLimits {
  const { world, actor } = tick;
  const maxRise = MOVEMENT.mantleMaxHeight;
  if (context === 'ground') return { minRise: MOVEMENT.stepHeight, maxRise };
  if (context === 'air') {
    // Anything within a step of the floor below is walked up after landing, not climbed.
    const floor = groundAt(world, actor.pos.x, actor.pos.z, actor.pos.y).y;
    return { minRise: Math.max(MOVEMENT.airStepHeight, floor + MOVEMENT.stepHeight - actor.pos.y), maxRise };
  }
  // Climbing out is measured from the water line, not from the floating feet.
  const surface = world.waterLevel - actor.pos.y;
  return { minRise: Math.max(MOVEMENT.airStepHeight, surface - 0.2), maxRise: surface + maxRise };
}

/** Starts a vault or mantle if there is a usable ledge ahead. */
export function tryLedge(tick: Tick, context: LedgeContext): boolean {
  const { world, actor, wish } = tick;
  const forward = forwardXZ(actor.yaw);
  let { x, z } = forward;
  if (wish.amount > 0) {
    if (wish.x * forward.x + wish.z * forward.z < APPROACH_COS) return false;
    ({ x, z } = wish);
  }
  const plan = planLedge(world, actor.pos, x, z, limitsFor(tick, context));
  if (!plan) return false;
  enterMantle(tick, plan);
  return true;
}

function enterMantle(tick: Tick, plan: LedgePlan): void {
  const { sim, actor } = tick;
  actor.mantle = {
    ...plan,
    from: clone(plan.from),
    t: 0,
    duration: plan.kind === 'vault' ? MOVEMENT.vaultDuration : MOVEMENT.mantleDuration,
    checkedId: sim.world.lastId,
  };
  actor.move = 'mantle';
  actor.grounded = false;
  actor.sprinting = false;
  actor.slideTime = 0;
  actor.jumpBuffer = 0;
  actor.coyote = 0;
  actor.jumpUsed = true;
  set(actor.vel, 0, 0, 0);
  setHeight(actor, climbHeight(plan.kind));
  sim.emit({ type: 'mantle', actor: actor.id, pos: clone(actor.pos), kind: plan.kind });
}

/** Whether something added since the last look now stands across the rest of the climb. */
function builtAcross(world: World, mantle: MantleState): boolean {
  const { checkedId } = mantle;
  if (world.lastId === checkedId) return false;
  mantle.checkedId = world.lastId;
  return !pathClear(world, mantle, (c) => c.id <= checkedId, mantle.t / mantle.duration);
}

export function stepMantle(tick: Tick): MoveState | null {
  const { sim, actor, dt } = tick;
  const mantle = actor.mantle;
  // A broken or edited ledge drops the climber, and so does anything built across the way.
  if (!mantle || (mantle.ledgeId !== null && !sim.world.get(mantle.ledgeId)) || builtAcross(sim.world, mantle)) {
    actor.mantle = null;
    set(actor.vel, 0, 0, 0);
    enterAir(actor, true);
    return null;
  }
  mantle.t = Math.min(mantle.duration, mantle.t + dt);
  const next = mantlePoint(mantle, mantle.t / mantle.duration);
  set(actor.vel, (next.x - actor.pos.x) / dt, (next.y - actor.pos.y) / dt, (next.z - actor.pos.z) / dt);
  copy(actor.pos, next);
  if (mantle.t >= mantle.duration) finishMantle(tick, mantle);
  return null;
}

function finishMantle(tick: Tick, mantle: MantleState): void {
  const { world, actor, cmd, memory } = tick;
  const { from, to } = mantle;
  const length = Math.hypot(to.x - from.x, to.z - from.z) || 1;
  const exit = mantle.kind === 'vault' ? MOVEMENT.vaultExitSpeed / length : 0;
  set(actor.vel, (to.x - from.x) * exit, 0, (to.z - from.z) * exit);
  copy(actor.pos, to);
  actor.mantle = null;
  memory.stride = 0;
  const ground = groundAt(world, to.x, to.z, to.y + MOVEMENT.stepHeight);
  if (ground.y >= to.y - MOVEMENT.groundSnap) enterGround(actor, ground);
  else enterAir(actor, true);
  if (mantle.endCrouched) requestHeight(world, actor, MOVEMENT.crouchHeight);
  else settleStance(world, actor, cmd, memory);
}
