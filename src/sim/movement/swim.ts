/** Surface swimming: float, wade out into the shallows or climb onto a bank. */
import { approach, clone } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { MoveState } from '../types';
import type { Tick } from './context';
import { tryLedge } from './mantle';
import { approachHorizontal, clipVelocity, groundAt, headroom, moveStep, refuseCramped } from './physics';
import { requestHeight } from './stance';
import { enterGround } from './transitions';

/** The water must be this much shallower than swimming depth before standing up again. */
const SHALLOW_MARGIN = 0.08;

function stroke(tick: Tick): void {
  const { sim, actor, memory, wish, dt } = tick;
  memory.strokeClock += dt;
  const interval = wish.amount > 0 ? MOVEMENT.swimStrokeInterval : MOVEMENT.swimStrokeInterval * 2;
  if (memory.strokeClock < interval) return;
  memory.strokeClock = 0;
  sim.emit({ type: 'swim', actor: actor.id, pos: clone(actor.pos) });
}

export function stepSwim(tick: Tick): MoveState | null {
  const { world, actor, wish, dt } = tick;
  if (actor.jumpBuffer > 0 && tryLedge(tick, 'swim')) return 'mantle';

  requestHeight(world, actor, MOVEMENT.standHeight);
  const slow = actor.use ? MOVEMENT.consumableSpeedScale : 1;
  const speed = MOVEMENT.swimSpeed * wish.amount * wish.scale * slow;
  approachHorizontal(actor.vel, wish.x * speed, wish.z * speed, MOVEMENT.swimAccel * dt);
  const { x, z } = actor.pos;
  const contact = moveStep(world, actor, actor.vel.x * dt, actor.vel.z * dt, MOVEMENT.stepHeight);
  if (contact) clipVelocity(actor.vel, contact);

  let ground = groundAt(world, actor.pos.x, actor.pos.z, actor.pos.y + MOVEMENT.stepHeight);
  if (refuseCramped(world, actor, ground.y, x, z)) ground = groundAt(world, x, z, actor.pos.y + MOVEMENT.stepHeight);
  if (world.waterLevel - ground.y <= MOVEMENT.swimDepth - SHALLOW_MARGIN) {
    enterGround(actor, ground);
    return null;
  }
  const floating = Math.max(world.waterLevel - MOVEMENT.swimFloatDepth, ground.y);
  let y = approach(actor.pos.y, floating, MOVEMENT.swimRiseSpeed * dt);
  // Surfacing stops under docks and slipways.
  if (y > actor.pos.y) y = Math.max(ground.y, Math.min(y, actor.pos.y + Math.max(0, headroom(world, actor))));
  actor.vel.y = (y - actor.pos.y) / dt;
  actor.pos.y = y;
  stroke(tick);
  return null;
}
