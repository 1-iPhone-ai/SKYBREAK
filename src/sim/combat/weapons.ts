/**
 * Per-actor combat tick: equipping, aiming, firing, reloading and recoil, plus
 * melee, consumables and the zero-build overshield recharge.
 *
 * Fire control: `actor.fireArmed` is set only while the trigger is released, and
 * cleared by every context change, so a held button never carries over into a
 * new weapon, item or mode.
 *
 * OWNER: combat subsystem.
 */
import { approach, clamp, clone, lerp } from '../../shared/math';
import type { Sim } from '../sim';
import { CAMERA, COMBAT, HEALTH, MOVEMENT, WEAPONS, type WeaponTuning } from '../tuning';
import type { Actor, ActorCommand, ItemStack, WeaponStack } from '../types';
import { reloadDuration } from './ballistics';
import { cancelUse, stepUse } from './consumables';
import { canUseHands, DEG, equippedStack, equippedWeapon, isTravelling, tickDown, TIME_EPS } from './handling';
import { stepMelee } from './melee';
import { fireShot, solveAim, type AimSolution } from './shot';

export { wouldApply } from './consumables';
export { canUseHands, equippedStack, equippedWeapon } from './handling';

/** The item each actor held on their last combat tick, to detect switches. */
const held = new WeakMap<Actor, ItemStack | null>();

export function stepCombat(sim: Sim, actor: Actor, cmd: ActorCommand, dt: number): void {
  if (!actor.alive) return;
  const carry = tickTimers(actor, dt);
  trackEquipped(sim, actor);
  // Arm on release only; deployment and swimming disarm a held trigger.
  if (!cmd.fire) actor.fireArmed = true;
  else if (isTravelling(actor)) actor.fireArmed = false;

  recoverHandling(actor, dt);
  rechargeOvershield(sim, actor, dt);
  if (cmd.shoulderPressed) {
    actor.shoulder = actor.shoulder === 1 ? -1 : 1;
    actor.shoulderSwap = 1 - actor.shoulderSwap;
  }
  // The camera crosses over in the sim, so shots and the screen agree on the way.
  actor.shoulderSwap = actor.shoulderSwap < 0.01 ? 0 : actor.shoulderSwap * Math.exp(-CAMERA.swapRate * dt);

  if (stepMelee(sim, actor, cmd)) {
    cancelUse(sim, actor, 'melee');
    cancelReload(actor);
  }
  stepUse(sim, actor, cmd, dt);
  stepReload(sim, actor, cmd, dt);
  stepAim(actor, cmd, dt);
  stepTrigger(sim, actor, cmd, carry);
}

/**
 * Advances weapon and melee timers. Returns how far the fire cooldown overshot
 * zero this tick, so sustained fire keeps the exact tuned cadence.
 */
function tickTimers(actor: Actor, dt: number): number {
  const w = actor.weapon;
  const carry = w.cooldown > 0 ? Math.min(0, w.cooldown - dt) : 0;
  w.cooldown = tickDown(w.cooldown, dt);
  w.equipTimer = tickDown(w.equipTimer, dt);
  w.sinceShot += dt;
  actor.melee.cooldown = tickDown(actor.melee.cooldown, dt);
  actor.melee.swing += dt;
  return carry;
}

/** Starts the equip delay when the held item changes; cancels reloads and item use. */
function trackEquipped(sim: Sim, actor: Actor): void {
  const current = equippedStack(actor);
  if (current === (held.get(actor) ?? null)) return;
  held.set(actor, current);
  const w = actor.weapon;
  cancelReload(actor);
  w.bloom = 0;
  w.equipTimer = equipTime(current);
  actor.fireArmed = false;
  cancelUse(sim, actor, 'switched');
  if (current) sim.emit({ type: 'equip', actor: actor.id, pos: clone(actor.pos) });
}

function equipTime(stack: ItemStack | null): number {
  if (!stack) return 0;
  return stack.kind === 'weapon' ? WEAPONS[stack.id].equip : COMBAT.consumableEquip;
}

/** Recoil and bloom settle back, slowly while an automatic keeps firing. */
function recoverHandling(actor: Actor, dt: number): void {
  const w = actor.weapon;
  const stack = equippedWeapon(actor);
  const tune: WeaponTuning | null = stack ? WEAPONS[stack.id] : null;
  const firing = tune !== null && tune.auto && w.sinceShot < tune.fireInterval + COMBAT.sustainedGrace;
  const scale = firing ? COMBAT.sustainedRecoveryScale : 1;
  const recoil = (tune ? tune.recoilRecoverDeg : COMBAT.unarmedRecoverDeg) * DEG * scale * dt;
  w.recoilPitch = approach(w.recoilPitch, 0, recoil);
  w.recoilYaw = approach(w.recoilYaw, 0, recoil);
  if (tune) w.bloom = approach(w.bloom, 0, tune.bloomRecoverDeg * DEG * scale * dt);
}

function rechargeOvershield(sim: Sim, actor: Actor, dt: number): void {
  if (sim.ruleset !== 'zero' || actor.sinceDamage < HEALTH.overshieldDelay) return;
  actor.overshield = Math.min(HEALTH.overshieldMax, actor.overshield + HEALTH.overshieldRate * dt);
}

/** Current spread cone half-angle (radians), for the shot and the crosshair. */
export function spreadRadians(actor: Actor): number {
  const stack = equippedWeapon(actor);
  if (!stack) return 0;
  const tune = WEAPONS[stack.id];
  const base = lerp(tune.hipSpreadDeg, tune.adsSpreadDeg, actor.aimBlend);
  const speed = Math.hypot(actor.vel.x, actor.vel.z);
  const moving = actor.grounded ? Math.min(COMBAT.maxMoveSpreadFactor, speed / MOVEMENT.runSpeed) : COMBAT.airSpreadFactor;
  return (base + tune.moveSpreadDeg * moving) * DEG + actor.weapon.bloom;
}

/**
 * Where the held weapon would shoot right now, including whether nearby cover
 * blocks the muzzle. Null when no weapon is ready to aim.
 */
export function aimPreview(sim: Sim, actor: Actor): AimSolution | null {
  const stack = equippedWeapon(actor);
  if (!stack || !actor.alive || actor.mode !== 'combat' || !canUseHands(actor)) return null;
  return solveAim(sim, actor, WEAPONS[stack.id].range);
}

function stepAim(actor: Actor, cmd: ActorCommand, dt: number): void {
  const wants =
    cmd.aim && equippedWeapon(actor) !== null && actor.mode === 'combat' && canUseHands(actor) && actor.move !== 'slide';
  actor.aimBlend = approach(actor.aimBlend, wants ? 1 : 0, dt / CAMERA.adsTime);
  actor.aiming = wants || actor.aimBlend > 0.5;
}

/** Whether the held weapon's mechanism and the actor's hands are free. */
function ready(actor: Actor): boolean {
  return actor.mode === 'combat' && canUseHands(actor) && actor.weapon.equipTimer <= 0 && actor.melee.cooldown <= 0;
}

function startReload(sim: Sim, actor: Actor, stack: WeaponStack): boolean {
  const tune = WEAPONS[stack.id];
  if (stack.mag >= tune.magazine || actor.inventory.ammo[tune.ammo] <= 0) return false;
  actor.weapon.reloading = true;
  actor.weapon.reloadTimer = reloadDuration(stack.id, stack.rarity);
  sim.emit({ type: 'reload', actor: actor.id, pos: clone(actor.pos), weapon: stack.id, done: false });
  return true;
}

function cancelReload(actor: Actor): void {
  actor.weapon.reloading = false;
  actor.weapon.reloadTimer = 0;
}

function stepReload(sim: Sim, actor: Actor, cmd: ActorCommand, dt: number): void {
  const w = actor.weapon;
  const stack = equippedWeapon(actor);
  if (!w.reloading) {
    if (cmd.reloadPressed && stack && ready(actor)) startReload(sim, actor, stack);
    return;
  }
  if (!stack || actor.mode !== 'combat' || isTravelling(actor)) {
    cancelReload(actor);
    return;
  }
  w.reloadTimer = tickDown(w.reloadTimer, dt);
  if (w.reloadTimer > 0) return;
  // The only place ammunition moves: once, on completion.
  const tune = WEAPONS[stack.id];
  const reserve = actor.inventory.ammo[tune.ammo];
  const moved = clamp(tune.magazine - stack.mag, 0, reserve);
  stack.mag += moved;
  actor.inventory.ammo[tune.ammo] = reserve - moved;
  cancelReload(actor);
  sim.emit({ type: 'reload', actor: actor.id, pos: clone(actor.pos), weapon: stack.id, done: true });
}

function stepTrigger(sim: Sim, actor: Actor, cmd: ActorCommand, carry: number): void {
  const stack = equippedWeapon(actor);
  if (!stack) return;
  const tune = WEAPONS[stack.id];
  // Only automatics repeat while held.
  const pulled = tune.auto ? cmd.fire || cmd.firePressed : cmd.firePressed;
  if (!pulled || !actor.fireArmed || !ready(actor)) return;
  const w = actor.weapon;
  if (w.cooldown > TIME_EPS || w.reloading) return;
  if (stack.mag <= 0) {
    if (!startReload(sim, actor, stack) && cmd.firePressed) {
      sim.emit({ type: 'dryfire', actor: actor.id, pos: clone(actor.pos) });
    }
    return;
  }

  const spread = spreadRadians(actor);
  stack.mag--;
  w.cooldown = tune.fireInterval + carry;
  w.sinceShot = 0;
  fireShot(sim, actor, stack, spread);
  kick(sim, actor, tune);
  // Running dry starts the reload straight away.
  if (stack.mag === 0) startReload(sim, actor, stack);
}

/** Recoil and bloom from one shot. */
function kick(sim: Sim, actor: Actor, tune: WeaponTuning): void {
  const w = actor.weapon;
  w.bloom = Math.min(tune.bloomMaxDeg * DEG, w.bloom + tune.bloomPerShotDeg * DEG);
  w.recoilPitch = Math.min(COMBAT.maxRecoilPitchDeg * DEG, w.recoilPitch + tune.recoilPitchDeg * DEG);
  const cap = COMBAT.maxRecoilYawDeg * DEG;
  const yaw = tune.recoilYawDeg * DEG * sim.rng.combat.float(-1, 1);
  w.recoilYaw = clamp(w.recoilYaw + yaw, -cap, cap);
}

/** Clears timers, item use and handling state (practice and drill resets). */
export function resetCombatState(actor: Actor): void {
  Object.assign(actor.weapon, {
    equipTimer: 0,
    cooldown: 0,
    reloading: false,
    reloadTimer: 0,
    bloom: 0,
    recoilPitch: 0,
    recoilYaw: 0,
    sinceShot: 1000,
  });
  actor.use = null;
  actor.melee = { cooldown: 0, swing: Infinity, hitApplied: true };
  actor.fireArmed = false;
  actor.aimBlend = 0;
  actor.aiming = false;
  held.delete(actor);
}
