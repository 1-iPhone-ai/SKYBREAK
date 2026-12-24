/**
 * The single shared movement controller (humans and bots): walk/run/sprint,
 * crouch, slide, jump, vault/mantle, water, wingsuit and updraft.
 *
 * Each tick reads intent, hands the actor to the step function of its
 * MoveState (see transitions.ts for how states change) and then updates the
 * values that camera, hitbox, HUD and audio read.
 *
 * OWNER: movement subsystem.
 */
import { clamp } from '../../shared/math';
import { canExitFlight, exitFlight } from '../match/flight';
import type { Sim } from '../sim';
import { CAMERA, MOVEMENT } from '../tuning';
import type { Actor, ActorCommand, MoveState } from '../types';
import { stepAir } from './air';
import { readWish, type Tick } from './context';
import { updateFootsteps } from './footsteps';
import { stepGround } from './ground';
import { stepMantle } from './mantle';
import { memoryOf } from './memory';
import { canStartSlide, startSlide, stepSlide } from './slide';
import { updateSprint, updateStamina } from './sprint';
import { readCrouch, releaseLatch, setHeight, settleStance, updateViewHeight } from './stance';
import { stepSwim } from './swim';
import { stepFreefall, stepGlide, updateUpdraft } from './wingsuit';

export { fitsAt } from './physics';

function updateTimers(actor: Actor, cmd: ActorCommand, dt: number): void {
  actor.jumpBuffer = cmd.jumpPressed ? MOVEMENT.jumpBuffer : Math.max(0, actor.jumpBuffer - dt);
  if (!actor.grounded) actor.coyote = Math.max(0, actor.coyote - dt);
  if (actor.move !== 'slide') actor.slideCooldown = Math.max(0, actor.slideCooldown - dt);
}

/** Kerbs and stair steps move the body at once; the eye catches up over a few ticks. */
function updateStepLag(actor: Actor, rise: number, run: number, dt: number): void {
  if (actor.grounded && Math.abs(rise) > run * 1.25 + 0.04 && Math.abs(rise) < 1.5) actor.stepLag -= rise;
  actor.stepLag = Math.abs(actor.stepLag) < 1e-3 ? 0 : clamp(actor.stepLag * Math.exp(-CAMERA.stepRate * dt), -1, 1);
}

/** Crouch, slide and sprint intent, applied before the body moves. */
function applyIntent(tick: Tick): void {
  const { world, actor, cmd, memory, wish } = tick;
  const slides = canStartSlide(actor, cmd);
  if (actor.move === 'ground' || actor.move === 'air' || actor.move === 'slide' || actor.move === 'mantle') {
    readCrouch(actor, cmd, memory, slides);
    if (cmd.crouchPressed && !slides) actor.sprintLatched = false;
  }
  if (slides) {
    startSlide(tick);
  } else if (actor.move === 'ground') {
    releaseLatch(world, actor, cmd);
    settleStance(world, actor, cmd, memory);
  } else if (actor.move === 'air') {
    settleStance(world, actor, cmd, memory);
  }
  updateSprint(actor, cmd, wish);
}

/** Runs one state; returns a state that should continue this same tick, if any. */
function runState(state: MoveState, tick: Tick): MoveState | null {
  switch (state) {
    case 'ground':
      return stepGround(tick);
    case 'air':
      return stepAir(tick);
    case 'slide':
      return stepSlide(tick);
    case 'mantle':
      return stepMantle(tick);
    case 'swim':
      return stepSwim(tick);
    case 'freefall':
      return stepFreefall(tick);
    case 'glide':
      return stepGlide(tick);
    case 'transport':
      return null;
  }
}

export function stepMovement(sim: Sim, actor: Actor, cmd: ActorCommand, dt: number): void {
  if (actor.move === 'transport') {
    // The match module positions riders; all that happens here is leaving.
    if (cmd.jumpPressed && canExitFlight(sim)) {
      exitFlight(sim, actor);
      setHeight(actor, MOVEMENT.standHeight);
    }
    return;
  }
  if (actor.move !== 'mantle') actor.mantle = null;
  updateTimers(actor, cmd, dt);
  const tick: Tick = { sim, world: sim.world, actor, cmd, memory: memoryOf(actor), wish: readWish(actor.yaw, cmd), dt };
  const startX = actor.pos.x;
  const startY = actor.pos.y;
  const startZ = actor.pos.z;

  updateUpdraft(tick);
  applyIntent(tick);
  // A transition can hand over the rest of the tick, so a jump or climb starts at once.
  let state: MoveState | null = actor.move;
  for (let hop = 0; state !== null && hop < 3; hop++) state = runState(state, tick);

  const inWater = actor.move === 'ground' || actor.move === 'slide' || actor.move === 'swim';
  actor.wading = inWater ? Math.max(0, sim.world.waterLevel - actor.pos.y) : 0;
  updateStamina(actor, dt);
  updateViewHeight(actor, dt);
  const run = Math.hypot(actor.pos.x - startX, actor.pos.z - startZ);
  updateStepLag(actor, actor.pos.y - startY, run, dt);
  updateFootsteps(tick, run);
}
