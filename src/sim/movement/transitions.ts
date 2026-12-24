/**
 * Changes of locomotion state (slides and mantles keep theirs beside their
 * physics in slide.ts and mantle.ts):
 *
 *   ground    -> air (jump, edge, lift) | slide (crouch at speed) | mantle (jump at a ledge) | swim
 *   slide     -> ground (slow, timed out, aim) | air (slide-jump, edge, lift)
 *   air       -> ground (landing) | mantle (ledge catch) | glide (deploy window) | swim
 *   mantle    -> ground (finished) | air (over a drop, or the ledge broke)
 *   swim      -> ground (shallows) | mantle (climbing out) | air (lift)
 *   freefall  -> glide (deploy) | ground | swim
 *   glide     -> ground (safe landing) | swim
 *   transport -> freefall (the match module's exit)
 */
import { clone } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { Actor } from '../types';
import type { GroundHit } from '../world/world';
import type { Tick } from './context';
import { footing } from './footsteps';
import { headroom } from './physics';
import { requestHeight } from './stance';

/** Stands on a floor. */
export function enterGround(actor: Actor, ground: GroundHit): void {
  // Touching down spends an updraft's redeploy window; a falling tower's grace (autoDeploy) stays.
  if (actor.move !== 'ground' && !actor.autoDeploy) actor.deployWindow = 0;
  actor.pos.y = ground.y;
  actor.vel.y = 0;
  actor.move = 'ground';
  actor.grounded = true;
  actor.airTime = 0;
  actor.coyote = MOVEMENT.coyoteTime;
  actor.jumpUsed = false;
  actor.groundSurface = ground.surface;
}

/** Leaves the ground: by jumping, or by losing it (which still allows a coyote jump). */
export function enterAir(actor: Actor, jumped: boolean): void {
  if (actor.move === 'slide') actor.slideCooldown = MOVEMENT.slideCooldown;
  actor.move = 'air';
  actor.grounded = false;
  actor.airTime = 0;
  actor.sprinting = false;
  actor.slideTime = 0;
  actor.jumpUsed = jumped;
  actor.coyote = jumped ? 0 : MOVEMENT.coyoteTime;
}

/** Jumps from the floor or within coyote time, if posture and headroom allow. */
export function tryJump(tick: Tick): boolean {
  const { sim, world, actor, cmd } = tick;
  if (actor.jumpUsed || !(actor.grounded || actor.coyote > 0)) return false;
  // Jumping needs a standing body, or a crouch the player is deliberately holding.
  if (actor.crouched && !(cmd.crouchHeld && !cmd.crouchToggle)) return false;
  if (headroom(world, actor) < MOVEMENT.jumpMinHeadroom) return false;
  actor.vel.y = MOVEMENT.jumpVelocity;
  enterAir(actor, true);
  actor.jumpBuffer = 0;
  sim.emit({ type: 'jump', actor: actor.id, pos: clone(actor.pos) });
  return true;
}

/** Touches down. `impact` is the downward speed; wingsuit landings are `safe`. */
export function land(tick: Tick, ground: GroundHit, impact: number, safe: boolean): void {
  const { sim, world, actor, memory } = tick;
  // A rider dropped too low for the wingsuit to open is still covered by the tower's grace.
  const graced = actor.autoDeploy && actor.deployWindow > 0;
  enterGround(actor, ground);
  actor.autoDeploy = false;
  memory.stride = 0;
  if (impact > MOVEMENT.landEventSpeed) {
    sim.emit({ type: 'land', actor: actor.id, pos: clone(actor.pos), surface: footing(world, actor), speed: impact });
  }
  if (safe || graced || impact <= MOVEMENT.fallSafeSpeed) return;
  sim.queueDamage({
    target: actor.id,
    amount: (impact - MOVEMENT.fallSafeSpeed) * MOVEMENT.fallDamagePerSpeed,
    source: null,
    cause: 'fall',
    weapon: null,
    headshot: false,
    pos: clone(actor.pos),
    sourcePos: clone(actor.pos),
  });
  actor.vel.x *= MOVEMENT.hardLandingSpeedScale;
  actor.vel.z *= MOVEMENT.hardLandingSpeedScale;
}

/** Floats at the surface of deep water. Arriving from the air splashes instead of hurting. */
export function enterSwim(tick: Tick, splash: boolean): void {
  const { sim, world, actor, memory } = tick;
  if (actor.move === 'slide') actor.slideCooldown = MOVEMENT.slideCooldown;
  actor.move = 'swim';
  actor.grounded = false;
  actor.autoDeploy = false;
  actor.sprinting = false;
  actor.crouchLatched = false;
  actor.slideTime = 0;
  actor.airTime = 0;
  actor.coyote = 0;
  actor.jumpUsed = false;
  actor.vel.y = 0;
  const speed = Math.hypot(actor.vel.x, actor.vel.z);
  if (speed > MOVEMENT.swimSpeed) {
    actor.vel.x *= MOVEMENT.swimSpeed / speed;
    actor.vel.z *= MOVEMENT.swimSpeed / speed;
  }
  requestHeight(world, actor, MOVEMENT.standHeight);
  memory.strokeClock = 0;
  if (splash) sim.emit({ type: 'splash', actor: actor.id, pos: clone(actor.pos) });
}

/** Opens the wingsuit. */
export function enterGlide(tick: Tick): void {
  const { sim, world, actor } = tick;
  actor.move = 'glide';
  actor.grounded = false;
  actor.sprinting = false;
  actor.crouchLatched = false;
  actor.jumpBuffer = 0;
  actor.coyote = 0;
  actor.jumpUsed = true;
  requestHeight(world, actor, MOVEMENT.standHeight);
  sim.emit({ type: 'deploy', actor: actor.id, pos: clone(actor.pos) });
}
