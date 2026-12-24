/** Turning a goal's intent into an ActorCommand: looking, moving, shooting. */
import { dist, forwardXZ, rightXZ, v3, yawFromDir, type Vec3 } from '../shared/math';
import { muzzlePoint } from '../sim/combat/aim';
import { equippedWeapon } from '../sim/combat/handling';
import { spreadRadians } from '../sim/combat/weapons';
import { MELEE, MOVEMENT, WEAPONS } from '../sim/tuning';
import { idleCommand, type Actor, type ActorCommand } from '../sim/types';
import { bestSlot, MAX_RANGE, rounds, weapons } from './arms';
import type { Bot } from './bot';
import type { Frame, Intent } from './frame';
import type { Contact } from './perception';
import { angleBetween, anglesTo, type Angles } from './view';

/** Where to put the crosshair on a remembered body, carried forward by its motion. */
export function aimPoint(c: Contact, time: number): Vec3 {
  const t = c.visible ? time - c.seenAt : 0;
  return v3(c.pos.x + c.vel.x * t, c.pos.y + c.vel.y * t + c.height * 0.62, c.pos.z + c.vel.z * t);
}

export function drive(bot: Bot, frame: Frame, intent: Intent): ActorCommand {
  const actor = bot.actor;
  const { time } = frame;
  const cmd = idleCommand(actor.yaw, actor.pitch);
  const moving = Math.hypot(intent.moveX, intent.moveZ) > 0.05;
  const moveYaw = moving ? yawFromDir(intent.moveX, intent.moveZ) : actor.yaw;

  // What the eyes are on: an enemy, a structure to shoot, a point, or the way ahead.
  const foe = bot.engaged(frame, intent.engage);
  const point = foe ? aimPoint(foe, time) : intent.shoot;
  bot.aimAt = point;
  let want: Angles;
  let aimed: Angles | null = null;
  if (intent.view) want = intent.view;
  else if (intent.faceMove && moving) want = { yaw: moveYaw, pitch: 0 };
  else if (point) {
    const solution = anglesTo(actor, point);
    const error = bot.view.wobble(bot.rng, foe ? foe.id : -2, foe ? sigma(bot, actor, foe, time) : bot.skill.aimError * 0.3);
    want = aimed = { yaw: solution.yaw + error.yaw, pitch: solution.pitch + error.pitch };
  } else if (intent.look) want = anglesTo(actor, intent.look);
  else want = { yaw: moving ? moveYaw : actor.yaw, pitch: 0 };
  const turned = bot.view.turn(actor, want, bot.personality.turnRate, bot.personality.recoilControl);
  cmd.yaw = turned.yaw;
  cmd.pitch = turned.pitch;

  // Movement is wanted in world space; the command is relative to the view.
  const forward = forwardXZ(cmd.yaw);
  const right = rightXZ(cmd.yaw);
  cmd.moveY = intent.moveX * forward.x + intent.moveZ * forward.z;
  cmd.moveX = intent.moveX * right.x + intent.moveZ * right.z;
  cmd.crouchHeld = intent.crouch || intent.slide;
  cmd.crouchPressed = intent.slide;
  cmd.jumpPressed = intent.jump;
  cmd.jumpHeld = intent.jump;
  // Reflex: falling fast enough to get hurt while the wingsuit is still on offer.
  if (actor.move === 'air' && actor.deployWindow > 0 && actor.vel.y < -MOVEMENT.fallSafeSpeed) cmd.jumpPressed = frame.tick % 4 === 0;

  hands(bot, frame, intent, cmd, foe, point, aimed);
  cmd.sprintHeld = intent.sprint && !cmd.fire && !cmd.aim && cmd.moveY > 0.55;
  Object.assign(cmd, intent.buttons);
  return cmd;
}

/** Tracking error: worse on fast targets and while moving, hurt or rattled. */
function sigma(bot: Bot, actor: Actor, foe: Contact, time: number): number {
  const target = Math.min(9, Math.hypot(foe.vel.x, foe.vel.z));
  const own = Math.hypot(actor.vel.x, actor.vel.z);
  const rattled = time - bot.senses.hurtAt < 0.8 ? 1.2 : 1;
  return bot.skill.aimError * bot.personality.aimSpread * (1 + target * 0.09) * (1 + own * 0.04) * rattled;
}

/** Weapon choice, trigger, reload and consumables. */
function hands(
  bot: Bot,
  frame: Frame,
  intent: Intent,
  cmd: ActorCommand,
  foe: Contact | null,
  point: Vec3 | null,
  aimed: Angles | null,
): void {
  const actor = bot.actor;
  const { time, sim } = frame;
  if (intent.use !== null) {
    const buttons = bot.trigger.consume(actor, intent.use);
    cmd.selectSlot = buttons.selectSlot;
    cmd.fire = buttons.fire;
    cmd.firePressed = buttons.firePressed;
    return;
  }
  const stack = equippedWeapon(actor);
  const distance = point ? dist(v3(actor.pos.x, actor.pos.y + actor.viewHeight, actor.pos.z), point) : 25;
  if (actor.use) {
    bot.trigger.pull(actor, false, distance, time, bot.rng);
    return;
  }

  // Hold the weapon that suits the distance; swap away from an empty one.
  const slot = bestSlot(actor, distance);
  const busy = actor.weapon.reloading && (stack?.mag ?? 0) > 0;
  if (slot !== null && slot !== actor.inventory.active && !busy && (point || !stack)) cmd.selectSlot = slot;

  if (!foe && !intent.shoot) {
    bot.trigger.pull(actor, false, distance, time, bot.rng);
    reload(bot, frame, cmd);
    return;
  }
  if (!point) return;
  const loaded = stack !== null && rounds(actor, stack) > 0;
  if (!loaded) {
    // Nothing to shoot with: swing if close enough.
    if (distance < MELEE.range && aimed && frame.tick % 20 === 0) cmd.meleePressed = true;
    return;
  }
  cmd.aim = !intent.sprint && distance > (stack.id === 'longrifle' ? 8 : stack.id === 'carbine' ? 14 : Infinity);
  let onTarget = false;
  if (aimed && distance <= MAX_RANGE[stack.id] && (stack.id !== 'longrifle' || actor.aimBlend > 0.85)) {
    const look = { yaw: cmd.yaw + actor.weapon.recoilYaw, pitch: cmd.pitch + actor.weapon.recoilPitch };
    const tolerance = Math.atan2(0.45, distance) + spreadRadians(actor) * 0.5 + 0.008;
    onTarget = angleBetween(look, aimed) < tolerance && (!foe || sim.world.segmentClear(muzzlePoint(actor), point, 'shots'));
  }
  const buttons = bot.trigger.pull(actor, onTarget, distance, time, bot.rng);
  cmd.fire = buttons.fire;
  cmd.firePressed = buttons.firePressed;
}

/** Tops up while nothing is going on. */
function reload(bot: Bot, frame: Frame, cmd: ActorCommand): void {
  const actor = bot.actor;
  if (frame.tick % 20 !== 0 || actor.weapon.reloading || frame.time - bot.senses.hurtAt < 3) return;
  const stack = equippedWeapon(actor);
  if (!stack) return;
  const reserve = actor.inventory.ammo[WEAPONS[stack.id].ammo];
  if (stack.mag < WEAPONS[stack.id].magazine * 0.6 && reserve > 0) {
    cmd.reloadPressed = true;
    return;
  }
  // Another weapon run dry: hold it long enough to fill it.
  const dry = weapons(actor).find((w) => w.stack.mag === 0 && actor.inventory.ammo[WEAPONS[w.stack.id].ammo] > 0);
  if (dry && stack.mag > 0) cmd.selectSlot = dry.slot;
}
