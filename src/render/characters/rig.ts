/**
 * Procedural character animation. Each actor gets a parameter set (body tilt,
 * pelvis, torso, hands, feet, weapon) from its sim state, blended across state
 * changes, then solved into part matrices with two-bone IK.
 */
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { clamp, smoothstep, wrapAngle } from '../../shared/math';
import { CONSUMABLES, MELEE, MOVEMENT, WEAPONS, type WeaponId } from '../../sim/tuning';
import type { Actor } from '../../sim/types';
import { SKELETON, WEAPON_POINTS } from './models';

export type HeldKind = WeaponId | 'pick' | 'mend' | 'cell' | 'tool' | null;

/** Blendable pose parameters in body space (feet at origin, facing -Z). */
export class Skel {
  bodyPitch = 0;
  bodyRoll = 0;
  pivotY = 0;
  offsetY = 0;
  pelvis = new Vector3(0, SKELETON.pelvis, 0);
  torsoPitch = 0;
  torsoYaw = 0;
  torsoRoll = 0;
  headPitch = 0;
  headYaw = 0;
  handL = new Vector3(-0.27, 0.78, 0);
  handR = new Vector3(0.27, 0.78, 0);
  footL = new Vector3(-0.11, 0.08, 0);
  footR = new Vector3(0.11, 0.08, 0);
  footPitchL = 0;
  footPitchR = 0;
  elbowOut = 0.6;
  /** Weapon (or item) placement in body space. */
  item = new Vector3(0.16, 1.2, -0.25);
  itemYaw = 0;
  itemPitch = 0;
  itemRoll = 0;
  /** Wing spread 0..1 (membranes are drawn above 0). */
  wings = 0;

  copy(o: Skel): this {
    this.bodyPitch = o.bodyPitch;
    this.bodyRoll = o.bodyRoll;
    this.pivotY = o.pivotY;
    this.offsetY = o.offsetY;
    this.pelvis.copy(o.pelvis);
    this.torsoPitch = o.torsoPitch;
    this.torsoYaw = o.torsoYaw;
    this.torsoRoll = o.torsoRoll;
    this.headPitch = o.headPitch;
    this.headYaw = o.headYaw;
    this.handL.copy(o.handL);
    this.handR.copy(o.handR);
    this.footL.copy(o.footL);
    this.footR.copy(o.footR);
    this.footPitchL = o.footPitchL;
    this.footPitchR = o.footPitchR;
    this.elbowOut = o.elbowOut;
    this.item.copy(o.item);
    this.itemYaw = o.itemYaw;
    this.itemPitch = o.itemPitch;
    this.itemRoll = o.itemRoll;
    this.wings = o.wings;
    return this;
  }

  /** this = lerp(from, this, t). */
  blendFrom(from: Skel, t: number): void {
    const k = (a: number, b: number) => a + (b - a) * t;
    const ang = (a: number, b: number) => a + wrapAngle(b - a) * t;
    this.bodyPitch = k(from.bodyPitch, this.bodyPitch);
    this.bodyRoll = k(from.bodyRoll, this.bodyRoll);
    this.pivotY = k(from.pivotY, this.pivotY);
    this.offsetY = k(from.offsetY, this.offsetY);
    this.pelvis.lerpVectors(from.pelvis, this.pelvis, t);
    this.torsoPitch = k(from.torsoPitch, this.torsoPitch);
    this.torsoYaw = ang(from.torsoYaw, this.torsoYaw);
    this.torsoRoll = k(from.torsoRoll, this.torsoRoll);
    this.headPitch = k(from.headPitch, this.headPitch);
    this.headYaw = ang(from.headYaw, this.headYaw);
    this.handL.lerpVectors(from.handL, this.handL, t);
    this.handR.lerpVectors(from.handR, this.handR, t);
    this.footL.lerpVectors(from.footL, this.footL, t);
    this.footR.lerpVectors(from.footR, this.footR, t);
    this.footPitchL = k(from.footPitchL, this.footPitchL);
    this.footPitchR = k(from.footPitchR, this.footPitchR);
    this.elbowOut = k(from.elbowOut, this.elbowOut);
    this.item.lerpVectors(from.item, this.item, t);
    this.itemYaw = ang(from.itemYaw, this.itemYaw);
    this.itemPitch = k(from.itemPitch, this.itemPitch);
    this.itemRoll = k(from.itemRoll, this.itemRoll);
    this.wings = k(from.wings, this.wings);
  }
}

export interface AnimState {
  phase: number;
  legsYaw: number;
  stateKey: string;
  blend: number;
  from: Skel;
  last: Skel;
  deadAt: number;
  lastYaw: number;
  yawRate: number;
  stroke: number;
  initialised: boolean;
  /** Hand holding the weapon grip: +1 right, -1 left. */
  hand: number;
}

export function createAnim(actor: Actor): AnimState {
  return {
    phase: (actor.id * 0.37) % 1,
    legsYaw: actor.yaw,
    stateKey: '',
    blend: 1,
    from: new Skel(),
    last: new Skel(),
    deadAt: -1,
    lastYaw: actor.yaw,
    yawRate: 0,
    stroke: 0,
    initialised: false,
    hand: actor.shoulder,
  };
}

export interface PoseInput {
  actor: Actor;
  time: number;
  dt: number;
  aimYaw: number;
  aimPitch: number;
  /** Ground height under a world point near the actor (for planting feet). */
  groundAt?: (x: number, z: number, maxY: number) => number;
  pos: { x: number; y: number; z: number };
}

export interface PoseResult {
  /** World yaw of the body and its root transform. */
  root: Matrix4;
  held: HeldKind;
  /** Weapon slung on the back, if any. */
  back: WeaponId | null;
  wings: number;
  visible: boolean;
  fade: number;
}

const TWO_PI = Math.PI * 2;

/** The item in the actor's hands right now. */
function heldItem(a: Actor): { held: HeldKind; back: WeaponId | null } {
  const inv = a.inventory;
  const item = inv.slots[inv.active];
  let back: WeaponId | null = null;
  for (let i = 0; i < inv.slots.length; i++) {
    const s = inv.slots[i];
    if (i !== inv.active && s && s.kind === 'weapon') {
      back = s.id;
      break;
    }
  }
  const sling = item?.kind === 'weapon' ? item.id : back;
  if (a.mode === 'build' || a.mode === 'edit') return { held: 'tool', back: sling };
  if (a.melee.swing < 0.45) return { held: 'pick', back: sling };
  if (a.use) return { held: a.use.item, back: sling };
  if (!item) return { held: null, back };
  if (item.kind === 'weapon') return { held: item.id, back };
  return { held: item.id, back: sling };
}

/** Computes the pose parameters for this frame into anim.last. */
export function poseActor(anim: AnimState, input: PoseInput, out: PoseResult): Skel {
  const { actor: a, dt, time, pos } = input;
  const skel = work.copy(rest);
  const { held, back } = heldItem(a);
  out.held = held;
  out.back = back;
  out.visible = true;
  out.fade = 1;

  const yawRate = dt > 0 ? wrapAngle(input.aimYaw - anim.lastYaw) / dt : 0;
  anim.lastYaw = input.aimYaw;
  anim.yawRate += (clamp(yawRate, -4, 4) - anim.yawRate) * Math.min(1, dt * 6);
  anim.hand += (a.shoulder - anim.hand) * Math.min(1, dt * 14);

  const vx = a.vel.x;
  const vz = a.vel.z;
  const speed = Math.hypot(vx, vz);
  const moving = speed > 0.35;

  // ---- which way the legs face ------------------------------------------
  let legsTarget = input.aimYaw;
  if (!a.alive) legsTarget = anim.legsYaw;
  else if (a.move === 'slide' || (moving && (a.move === 'ground' || a.move === 'air'))) {
    const moveYaw = Math.atan2(-vx, -vz);
    let rel = wrapAngle(moveYaw - input.aimYaw);
    if (a.move !== 'slide') {
      if (Math.abs(rel) > 1.75) rel = wrapAngle(rel + Math.PI); // backpedal
      rel = clamp(rel, -1.2, 1.2);
    }
    legsTarget = input.aimYaw + rel;
  } else if (a.move === 'ground' && a.alive) {
    // Standing: keep the feet planted until the torso twists too far.
    const twist = wrapAngle(input.aimYaw - anim.legsYaw);
    legsTarget = Math.abs(twist) > 0.85 ? input.aimYaw - Math.sign(twist) * 0.45 : anim.legsYaw;
  } else if (a.move === 'mantle' && a.mantle) {
    legsTarget = Math.atan2(-(a.mantle.to.x - a.mantle.from.x), -(a.mantle.to.z - a.mantle.from.z));
  }
  if (!anim.initialised) anim.legsYaw = legsTarget;
  anim.legsYaw = wrapAngle(anim.legsYaw + wrapAngle(legsTarget - anim.legsYaw) * Math.min(1, dt * 12));
  const legsYaw = anim.legsYaw;
  const twist = wrapAngle(input.aimYaw - legsYaw);
  const aimPitch = clamp(input.aimPitch, -1.2, 1.2);

  // Velocity in the body's frame (x = right, z = back).
  const cos = Math.cos(legsYaw);
  const sin = Math.sin(legsYaw);
  const localVx = vx * cos - vz * sin;
  const localVz = vx * sin + vz * cos;
  const groundAt = input.groundAt;
  const ground: GroundProbe | undefined =
    groundAt && ((x, z, reach) => groundAt(pos.x + x * cos + z * sin, pos.z - x * sin + z * cos, pos.y + reach) - pos.y);

  const crouch = clamp((MOVEMENT.standView - a.viewHeight) / (MOVEMENT.standView - MOVEMENT.crouchView), 0, 1);
  let key: string = a.move;

  skel.torsoYaw = twist;
  skel.headYaw = 0;
  skel.headPitch = aimPitch * 0.7;
  skel.torsoPitch = aimPitch * 0.35;

  const armed = held === 'carbine' || held === 'scattergun' || held === 'longrifle';
  const busy = a.aiming || a.weapon.sinceShot < 0.6 || a.weapon.reloading;
  const lowReady = a.sprinting && !busy;

  if (!a.alive) {
    key = 'dead';
    if (anim.deadAt < 0) anim.deadAt = time;
    const t = time - anim.deadAt;
    const fall = Math.min(1, t / 0.55);
    skel.bodyPitch = 1.45 * fall * fall;
    skel.offsetY = 0.13 * fall;
    skel.pelvis.set(0, 0.86, 0);
    skel.handL.set(-0.6, 1.0 + 0.3 * fall, -0.15);
    skel.handR.set(0.55, 0.85 + 0.25 * fall, -0.1);
    skel.footL.set(-0.22, 0.1, -0.12 * fall);
    skel.footR.set(0.18, 0.08, 0.05);
    skel.headPitch = -0.3 * fall;
    out.held = null;
    out.back = null;
    out.fade = t > 3.2 ? Math.max(0, 1 - (t - 3.2) / 1.2) : 1;
    out.visible = out.fade > 0;
  } else {
    anim.deadAt = -1;
    if (a.move === 'transport') {
      out.visible = false;
    } else if (a.move === 'freefall') {
      const dive = clamp(-input.aimPitch / MOVEMENT.divePitch, 0, 1);
      skel.pivotY = 1.0;
      skel.bodyPitch = -1.3 - 0.28 * dive;
      skel.torsoPitch = 0.1;
      skel.torsoYaw = 0;
      skel.headPitch = 1.05 - 0.25 * dive;
      const flutter = Math.sin(time * 17 + a.id) * 0.02;
      skel.handL.set(-0.68 + 0.3 * dive, 1.38 - 0.55 * dive + flutter, -0.12 + 0.2 * dive);
      skel.handR.set(0.68 - 0.3 * dive, 1.38 - 0.55 * dive - flutter, -0.12 + 0.2 * dive);
      skel.footL.set(-0.34 + 0.2 * dive, 0.14, 0.14);
      skel.footR.set(0.34 - 0.2 * dive, 0.14, 0.14);
      skel.elbowOut = 1;
      skel.wings = 0.55;
      out.held = null;
      out.back = back ?? (armed ? (held as WeaponId) : null);
    } else if (a.move === 'glide') {
      skel.pivotY = 1.0;
      skel.bodyPitch = -1.28 - clamp(-input.aimPitch, 0, 1) * 0.25 + clamp(input.aimPitch, 0, 0.6) * 0.3;
      skel.bodyRoll = clamp(anim.yawRate * 0.35, -0.6, 0.6);
      skel.torsoPitch = 0.08;
      skel.torsoYaw = 0;
      skel.headPitch = 1.05;
      const flutter = Math.sin(time * 9 + a.id * 2) * 0.012;
      skel.handL.set(-0.79, 1.27 + flutter, 0.08);
      skel.handR.set(0.79, 1.27 - flutter, 0.08);
      skel.footL.set(-0.2, 0.08, 0.08);
      skel.footR.set(0.2, 0.08, 0.08);
      skel.elbowOut = 1;
      skel.wings = 1;
      out.held = null;
      out.back = back ?? (armed ? (held as WeaponId) : null);
    } else if (a.move === 'swim') {
      const stroking = speed > 0.6;
      anim.stroke += dt * (stroking ? 1.15 : 0.7);
      const s = anim.stroke * TWO_PI;
      skel.pivotY = 1.25;
      skel.bodyPitch = stroking ? -1.18 : -0.15;
      skel.torsoYaw = stroking ? Math.sin(s) * 0.18 : 0;
      skel.torsoPitch = 0;
      skel.headPitch = stroking ? 0.95 : 0.1;
      if (stroking) {
        skel.handL.set(-0.2 - 0.12 * Math.max(0, Math.sin(s)), 1.38 + 0.52 * Math.cos(s), -0.1 - 0.3 * Math.sin(s));
        skel.handR.set(0.2 + 0.12 * Math.max(0, -Math.sin(s)), 1.38 - 0.52 * Math.cos(s), -0.1 + 0.3 * Math.sin(s));
        skel.footL.set(-0.12, 0.12, 0.2 * Math.sin(s * 3));
        skel.footR.set(0.12, 0.12, -0.2 * Math.sin(s * 3));
      } else {
        skel.handL.set(-0.55 + 0.1 * Math.cos(s), 1.1, -0.2 + 0.14 * Math.sin(s));
        skel.handR.set(0.55 - 0.1 * Math.cos(s), 1.1, -0.2 + 0.14 * Math.sin(s));
        skel.footL.set(-0.14, 0.2 + 0.12 * Math.sin(s * 2), 0.1 * Math.cos(s * 2));
        skel.footR.set(0.14, 0.2 - 0.12 * Math.sin(s * 2), -0.1 * Math.cos(s * 2));
      }
      skel.elbowOut = 0.9;
      skel.offsetY = Math.sin(time * 2 + a.id) * 0.03;
      out.held = null;
      out.back = back ?? (armed ? (held as WeaponId) : null);
    } else if (a.move === 'mantle' && a.mantle) {
      const t = clamp(a.mantle.t / Math.max(0.01, a.mantle.duration), 0, 1);
      skel.torsoYaw = 0;
      skel.headPitch = 0;
      out.held = null;
      out.back = back ?? (armed ? (held as WeaponId) : null);
      if (a.mantle.kind === 'vault') {
        const swing = Math.sin(t * Math.PI);
        skel.torsoPitch = -0.5 * swing;
        skel.torsoRoll = 0.45 * swing;
        skel.pelvis.set(0.12 * swing, SKELETON.pelvis - 0.1 * swing, 0);
        skel.handL.set(-0.3, 0.9, -0.3);
        skel.handR.set(0.55, 1.35, -0.1);
        skel.footL.set(0.1 + 0.45 * swing, 0.08 + 0.55 * swing, -0.25 * swing);
        skel.footR.set(0.3 + 0.45 * swing, 0.08 + 0.45 * swing, 0.1);
      } else {
        const reach = 1 - smoothstep(0.35, 0.75, t);
        const knee = Math.sin(smoothstep(0.3, 1, t) * Math.PI);
        skel.torsoPitch = -0.15 - 0.45 * (1 - reach) * (1 - t);
        skel.handL.set(-0.22, 0.95 + 1.0 * reach, -0.38);
        skel.handR.set(0.22, 0.95 + 1.0 * reach, -0.38);
        skel.footL.set(-0.12, 0.1 + 0.2 * reach + 0.1 * knee, 0.12 - 0.2 * knee);
        skel.footR.set(0.14, 0.08 + 0.62 * knee, -0.28 * knee);
        skel.pelvis.y = SKELETON.pelvis - 0.18 * knee;
      }
    } else {
      // ---- on foot: stand, run, crouch, slide, air ----------------------
      const air = !a.grounded && a.move === 'air' && a.airTime > 0.08;
      if (a.move === 'slide') {
        key = 'slide';
        skel.pelvis.set(0, 0.36, 0.12);
        skel.torsoPitch = 0.42 + aimPitch * 0.4;
        skel.torsoRoll = -0.1;
        skel.footR.set(0.14, 0.12, -0.7);
        skel.footL.set(-0.2, 0.1, -0.12);
        skel.footPitchR = 0.35;
        if (ground) layOnSlope(skel, ground);
      } else if (air) {
        key = 'air';
        const falling = clamp(-a.vel.y / 9, 0, 1);
        skel.pelvis.y = SKELETON.pelvis - 0.06;
        skel.footR.set(0.13, 0.38 - 0.22 * falling, -0.18);
        skel.footL.set(-0.13, 0.2 - 0.08 * falling, 0.2 - 0.1 * falling);
        skel.footPitchR = -0.3;
        skel.footPitchL = -0.45;
        skel.torsoPitch -= 0.08;
      } else {
        key = crouch > 0.5 ? 'crouch' : 'ground';
        const run = smoothstep(2.8, 5, speed);
        const sprint = smoothstep(5.6, 7.6, speed);
        const pelvis = SKELETON.pelvis - 0.37 * crouch;
        skel.pelvis.set(0, pelvis, 0.05 * crouch);
        skel.torsoPitch -= 0.3 * crouch + 0.1 * run + 0.16 * sprint;
        skel.headPitch += 0.2 * crouch + 0.12 * run + 0.15 * sprint;
        if (moving) {
          const cycle = 1.35 + 0.55 * run + 0.75 * sprint - 0.25 * crouch;
          const duty = 0.62 - 0.14 * run - 0.08 * sprint;
          anim.phase = (anim.phase + (speed * dt) / cycle) % 1;
          const stride = (cycle * duty) / 2;
          const lift = (0.09 + 0.12 * run + 0.09 * sprint) * (1 - 0.4 * crouch);
          const dirX = localVx / speed;
          const dirZ = localVz / speed;
          const leg = (offset: number, foot: Vector3, side: number): number => {
            const u = (anim.phase + offset) % 1;
            let along: number;
            let y = 0.08;
            let pitch = 0;
            if (u < duty) along = stride * (1 - (2 * u) / duty);
            else {
              const s = (u - duty) / (1 - duty);
              along = -stride + 2 * stride * smoothstep(0, 1, s);
              y += Math.sin(Math.PI * s) * lift;
              pitch = -Math.sin(Math.PI * s) * (0.5 + 0.5 * sprint);
            }
            foot.set(side * (0.11 + 0.03 * crouch) + dirX * along, y, dirZ * along);
            return pitch;
          };
          skel.footPitchR = leg(0, skel.footR, 1);
          skel.footPitchL = leg(0.5, skel.footL, -1);
          const bob = Math.cos(anim.phase * TWO_PI * 2);
          skel.pelvis.y -= (0.025 + 0.035 * run) * (0.5 + 0.5 * bob) * (1 - 0.5 * crouch) + 0.05 * sprint;
          skel.torsoYaw += Math.sin(anim.phase * TWO_PI) * 0.07 * (1 - crouch) * (armed ? 0.3 : 1);
          if (!armed) {
            const swing = Math.sin(anim.phase * TWO_PI) * (0.18 + 0.2 * run);
            skel.handR.set(0.29, 0.82 + 0.16 * run - 0.25 * crouch, swing);
            skel.handL.set(-0.29, 0.82 + 0.16 * run - 0.25 * crouch, -swing);
          }
        } else {
          const breathe = Math.sin(time * 1.7 + a.id) * 0.006;
          skel.pelvis.y += breathe;
          skel.footL.set(-0.13, 0.08, -0.07 - 0.16 * crouch);
          skel.footR.set(0.13, 0.08, 0.07 + 0.2 * crouch);
          if (!armed) {
            skel.handR.set(0.28, 0.8 - 0.3 * crouch + breathe, -0.02);
            skel.handL.set(-0.28, 0.8 - 0.3 * crouch + breathe, -0.02);
          }
        }
        // Keep the feet on slopes and steps.
        if (ground) {
          let lowest = 0;
          for (const foot of [skel.footL, skel.footR]) {
            const dy = clamp(ground(foot.x, foot.z, 0.5), -0.4, 0.4);
            foot.y += dy;
            lowest = Math.min(lowest, dy);
          }
          skel.pelvis.y += lowest * 0.75;
        }
      }
      // ---- upper body: what the hands are doing -------------------------
      holdItem(skel, anim, a, held, aimPitch, twist, lowReady, time);
    }
  }

  // Blend out of the previous pose when the state changes.
  if (!anim.initialised) {
    anim.initialised = true;
    anim.blend = 1;
    anim.stateKey = key;
  } else if (key !== anim.stateKey) {
    anim.from.copy(anim.last);
    anim.blend = 0;
    anim.stateKey = key;
  }
  if (anim.blend < 1) {
    anim.blend = Math.min(1, anim.blend + dt / (key === 'mantle' ? 0.07 : 0.14));
    skel.blendFrom(anim.from, smoothstep(0, 1, anim.blend));
  }
  anim.last.copy(skel);

  out.wings = skel.wings;
  // Root: position, body yaw, then whole-body tilt about a pivot.
  const root = out.root;
  root.makeRotationY(legsYaw).setPosition(pos.x, pos.y + skel.offsetY, pos.z);
  if (skel.bodyPitch !== 0 || skel.bodyRoll !== 0) {
    tilt.makeTranslation(0, skel.pivotY, 0);
    root.multiply(tilt);
    tilt.makeRotationFromEuler(euler.set(skel.bodyPitch, 0, skel.bodyRoll, 'XZY'));
    root.multiply(tilt);
    tilt.makeTranslation(0, -skel.pivotY, 0);
    root.multiply(tilt);
  }
  return anim.last;
}

/**
 * Height of the ground, relative to the actor's feet, under a body-space point,
 * ignoring anything more than `reach` above them.
 */
type GroundProbe = (x: number, z: number, reach: number) => number;

/** How far ahead of and behind the feet a slide's slope is measured. */
const SLOPE_SAMPLE = 0.35;

/**
 * Tips the slide's hips and legs onto the incline they ride. The torso keeps its
 * own lean, so the aim does not tip with the ground.
 */
function layOnSlope(skel: Skel, ground: GroundProbe): void {
  // A change of more than a step is an edge, not a slope.
  const step = MOVEMENT.stepHeight;
  let rise = 0;
  let run = 0;
  for (const z of [-SLOPE_SAMPLE, SLOPE_SAMPLE]) {
    const height = ground(0, z, step);
    if (Math.abs(height) > step) continue;
    rise -= Math.sign(z) * height;
    run += SLOPE_SAMPLE;
  }
  const pitch = run > 0 ? Math.atan(rise / run) : 0;
  // Turn about the ground under the hips, which keeps the leg lengths.
  const pivot = skel.pelvis.z;
  const hips = ground(0, pivot, step);
  const under = Math.abs(hips) > step ? 0 : hips;
  const cos = Math.cos(pitch);
  const sin = Math.sin(pitch);
  for (const point of [skel.pelvis, skel.footL, skel.footR]) {
    const up = point.y;
    const back = point.z - pivot;
    point.y = under + up * cos - back * sin;
    point.z = pivot + up * sin + back * cos;
  }
  skel.footPitchL += pitch;
  skel.footPitchR += pitch;
  // Cross slopes and crests, which one tilt cannot follow. Past an edge the leg stays as posed.
  let lowest = 0;
  for (const foot of [skel.footL, skel.footR]) {
    const plane = under - (foot.z - pivot) * Math.tan(pitch);
    const off = ground(foot.x, foot.z, plane + step) - plane;
    if (Math.abs(off) > step) continue;
    const dy = clamp(off, -0.25, 0.25);
    foot.y += dy;
    lowest = Math.min(lowest, dy);
  }
  skel.pelvis.y += lowest * 0.75;
}

/** Arm and weapon targets for whatever is held. */
function holdItem(
  skel: Skel,
  anim: AnimState,
  a: Actor,
  held: HeldKind,
  aimPitch: number,
  twist: number,
  lowReady: boolean,
  time: number,
): void {
  const side = anim.hand >= 0 ? 1 : -1;
  const chestY = skel.pelvis.y + 0.37;
  const chestZ = skel.pelvis.z - Math.sin(skel.torsoPitch) * 0.3;
  const yaw = skel.torsoYaw;
  const fx = -Math.sin(yaw);
  const fz = -Math.cos(yaw);
  const rx = Math.cos(yaw);
  const rz = -Math.sin(yaw);
  /** Places a point `right`, `up`, `ahead` of the chest, following aim yaw and pitch. */
  const place = (out: Vector3, right: number, up: number, ahead: number, pitch: number) => {
    const c = Math.cos(pitch);
    const s = Math.sin(pitch);
    const y = up * c + ahead * s;
    const f = ahead * c - up * s;
    return out.set(rx * right + fx * f, chestY + y, chestZ + rz * right + fz * f);
  };

  if (held === 'carbine' || held === 'scattergun' || held === 'longrifle') {
    const w = WEAPONS[held];
    const points = WEAPON_POINTS[held];
    // Carried wide at the hip so the weapon shows from the follow camera.
    let right = 0.27 * anim.hand;
    let up = -0.15;
    let ahead = 0.2;
    let pitch = aimPitch;
    let wyaw = 0;
    let roll = 0;
    const aim = a.aimBlend;
    // Muzzle angled a little outward at the hip, straight when aiming.
    wyaw = -0.16 * anim.hand * (1 - aim);
    right *= 1 - 0.55 * aim;
    up += 0.15 * aim;
    ahead += 0.07 * aim - (held === 'longrifle' ? 0.02 : 0);
    if (lowReady) {
      right = 0.1 * side;
      up = -0.24;
      ahead = 0.2;
      pitch = -0.55;
      wyaw = 0.85 * side;
      roll = -0.4 * side;
    }
    const recoil = Math.max(0, 1 - a.weapon.sinceShot / 0.13);
    if (recoil > 0) {
      const kick = held === 'carbine' ? 0.5 : 1;
      ahead -= 0.075 * recoil * kick;
      pitch += 0.16 * recoil * kick;
      skel.torsoPitch += 0.05 * recoil * kick;
    }
    let reload = -1;
    if (a.weapon.reloading) {
      reload = clamp(1 - a.weapon.reloadTimer / w.reload, 0, 1);
      const dip = smoothstep(0, 0.12, reload) * (1 - smoothstep(0.86, 1, reload));
      pitch = pitch * (1 - dip) + 0.3 * dip;
      roll += 0.6 * dip * side;
      up -= 0.05 * dip;
      ahead -= 0.04 * dip;
    }
    const equip = clamp(a.weapon.equipTimer / w.equip, 0, 1);
    up -= 0.3 * equip;
    pitch -= 0.9 * equip;
    place(skel.item, right, up, ahead, aimPitch * (lowReady ? 0.2 : 1));
    skel.itemYaw = yaw + wyaw;
    skel.itemPitch = pitch;
    skel.itemRoll = roll;
    // Hands: grip and foregrip in the weapon frame.
    itemEuler.set(pitch, yaw + wyaw, roll, 'YXZ');
    itemQuat.setFromEuler(itemEuler);
    const grip = side > 0 ? skel.handR : skel.handL;
    const support = side > 0 ? skel.handL : skel.handR;
    grip.set(0, -0.035, 0.015).applyQuaternion(itemQuat).add(skel.item);
    support.set(points.fore[0], points.fore[1] - 0.02, points.fore[2]).applyQuaternion(itemQuat).add(skel.item);
    if (reload >= 0 && reload < 0.9) {
      // Support hand drops the magazine, fetches a fresh one and seats it.
      temp.set(0, -0.14, -0.14).applyQuaternion(itemQuat).add(skel.item);
      const belt = temp2.set(-0.22 * side, skel.pelvis.y + 0.05, skel.pelvis.z - 0.08);
      if (reload < 0.3) support.lerp(temp, smoothstep(0.05, 0.25, reload));
      else if (reload < 0.55) support.lerpVectors(temp, belt, smoothstep(0.3, 0.5, reload));
      else if (reload < 0.75) support.lerpVectors(belt, temp, smoothstep(0.55, 0.72, reload));
      else support.lerpVectors(temp, support.clone(), smoothstep(0.75, 0.9, reload));
    }
    skel.elbowOut = 0.55;
  } else if (held === 'pick') {
    const t = clamp(a.melee.swing / MELEE.cooldown, 0, 1);
    const windup = smoothstep(0, 0.14, t);
    const slash = smoothstep(0.14, 0.42, t);
    const recover = smoothstep(0.55, 0.85, t);
    place(skel.handR, 0.24 - 0.3 * slash, 0.1 + 0.3 * windup - 0.6 * slash + 0.1 * recover, 0.1 + 0.34 * slash - 0.15 * recover, aimPitch * 0.6);
    skel.item.copy(skel.handR);
    skel.itemYaw = yaw + 0.5 * slash;
    skel.itemPitch = 0.55 * windup - 2.0 * slash + 0.9 * recover;
    skel.itemRoll = -0.35 * (1 - slash);
    place(skel.handL, -0.26, -0.18, 0.16, aimPitch * 0.3);
    skel.torsoYaw += 0.35 * windup - 0.75 * slash + 0.4 * recover;
    skel.elbowOut = 0.8;
  } else if (held === 'mend' || held === 'cell') {
    const use = a.use;
    const raise = use ? smoothstep(0, 0.12, 1 - use.timer / CONSUMABLES[use.item].useTime) : 0;
    const work01 = use ? Math.sin(time * 6) * 0.015 : 0;
    place(skel.handR, 0.2 - 0.12 * raise, -0.18 + 0.2 * raise + work01, 0.22 - 0.03 * raise, 0);
    place(skel.handL, -0.2 + 0.12 * raise, -0.22 + 0.2 * raise - work01, 0.18 + 0.03 * raise, 0);
    skel.item.copy(skel.handR);
    skel.item.y += 0.03;
    skel.itemYaw = yaw;
    skel.itemPitch = held === 'mend' ? 0.3 * raise : 0;
    skel.itemRoll = 0.5 * raise;
    if (use) skel.headPitch = -0.28 * raise;
  } else if (held === 'tool') {
    if (a.mode === 'edit') {
      const tap = Math.sin(time * 8) * 0.012;
      place(skel.handR, 0.19, 0.02 + tap, 0.34, aimPitch);
      place(skel.handL, -0.19, 0.02 - tap, 0.34, aimPitch);
    } else {
      place(skel.handR, 0.17, -0.07, 0.34, aimPitch);
      place(skel.handL, -0.24, -0.04, 0.22, aimPitch * 0.5);
    }
    skel.item.copy(skel.handR);
    skel.itemYaw = yaw;
    skel.itemPitch = aimPitch;
    skel.itemRoll = 0;
    skel.elbowOut = 0.7;
  } else {
    skel.item.copy(skel.handR);
    skel.itemYaw = twist;
    skel.itemPitch = 0;
  }
}

const rest = new Skel();
const work = new Skel();
const tilt = new Matrix4();
const euler = new Euler();
const itemEuler = new Euler();
const itemQuat = new Quaternion();
const temp = new Vector3();
const temp2 = new Vector3();

// ---------------------------------------------------------------------------
// Solving
// ---------------------------------------------------------------------------

/** Part matrices in body space, ready to be multiplied by the root. */
export class Solved {
  pelvis = new Matrix4();
  torso = new Matrix4();
  head = new Matrix4();
  upperArm = [new Matrix4(), new Matrix4()];
  forearm = [new Matrix4(), new Matrix4()];
  thigh = [new Matrix4(), new Matrix4()];
  shin = [new Matrix4(), new Matrix4()];
  boot = [new Matrix4(), new Matrix4()];
  item = new Matrix4();
  back = new Matrix4();
  wings = [new Matrix4(), new Matrix4(), new Matrix4()];
}

const q = new Quaternion();
const one = new Vector3(1, 1, 1);
const root = new Vector3();
const mid = new Vector3();
const end = new Vector3();
const pole = new Vector3();
const dir = new Vector3();
const bx = new Vector3();
const by = new Vector3();
const bz = new Vector3();
const shoulderL = new Vector3();
const shoulderR = new Vector3();
const hipL = new Vector3();
const hipR = new Vector3();
const hand = [new Vector3(), new Vector3()];
const ankle = [new Vector3(), new Vector3()];
const wingA = new Vector3();
const wingB = new Vector3();

/** Two-bone IK: bends toward `bend`, clamping unreachable targets. */
function solveLimb(start: Vector3, target: Vector3, a: number, b: number, bend: Vector3): void {
  dir.subVectors(target, start);
  const length = clamp(dir.length(), Math.abs(a - b) + 0.01, a + b - 0.004);
  dir.normalize();
  const x = (a * a - b * b + length * length) / (2 * length);
  const y = Math.sqrt(Math.max(0, a * a - x * x));
  pole.copy(bend).addScaledVector(dir, -bend.dot(dir));
  if (pole.lengthSq() < 1e-6) pole.set(0, 0, -1).addScaledVector(dir, dir.z);
  pole.normalize();
  mid.copy(start).addScaledVector(dir, x).addScaledVector(pole, y);
  end.copy(start).addScaledVector(dir, length);
}

/** Matrix placing a limb part (hanging along -Y) from `from` toward `to`. */
function segment(out: Matrix4, from: Vector3, to: Vector3, back: Vector3): void {
  by.subVectors(from, to).normalize();
  bz.copy(back).addScaledVector(by, -back.dot(by));
  if (bz.lengthSq() < 1e-6) bz.set(1, 0, 0).addScaledVector(by, -by.x);
  bz.normalize();
  bx.crossVectors(by, bz);
  out.makeBasis(bx, by, bz).setPosition(from);
}

export function solve(skel: Skel, held: HeldKind, out: Solved): void {
  // Torso frame at the waist, shoulders and head derived from it.
  q.setFromEuler(euler.set(skel.torsoPitch, skel.torsoYaw, skel.torsoRoll, 'YXZ'));
  root.set(skel.pelvis.x, skel.pelvis.y + (SKELETON.waist - SKELETON.pelvis), skel.pelvis.z);
  out.torso.compose(root, q, one);
  const lift = SKELETON.shoulderY - SKELETON.waist;
  shoulderL.set(-SKELETON.shoulderX, lift, 0).applyMatrix4(out.torso);
  shoulderR.set(SKELETON.shoulderX, lift, 0).applyMatrix4(out.torso);
  root.set(0, SKELETON.neck - SKELETON.waist, 0).applyMatrix4(out.torso);
  // The head aims independently of the torso's lean.
  q.setFromEuler(euler.set(skel.headPitch + skel.torsoPitch * 0.25, skel.torsoYaw + skel.headYaw, skel.torsoRoll * 0.5, 'YXZ'));
  out.head.compose(root, q, one);

  q.setFromEuler(euler.set(skel.torsoPitch * 0.3, skel.torsoYaw * 0.35, 0, 'YXZ'));
  out.pelvis.compose(skel.pelvis, q, one);
  const hipDrop = SKELETON.hipY - SKELETON.pelvis;
  hipL.set(-SKELETON.hipX, hipDrop, 0).applyMatrix4(out.pelvis);
  hipR.set(SKELETON.hipX, hipDrop, 0).applyMatrix4(out.pelvis);

  const backDir = temp.set(Math.sin(skel.torsoYaw), 0, Math.cos(skel.torsoYaw));
  for (let i = 0; i < 2; i++) {
    const s = i === 0 ? -1 : 1;
    const shoulder = i === 0 ? shoulderL : shoulderR;
    const target = i === 0 ? skel.handL : skel.handR;
    // Elbows drop down and out, slightly behind.
    temp2.set(s * skel.elbowOut * Math.cos(skel.torsoYaw), -0.75, -s * skel.elbowOut * Math.sin(skel.torsoYaw) + 0.3);
    solveLimb(shoulder, target, SKELETON.upperArm, SKELETON.forearm + 0.04, temp2);
    segment(out.upperArm[i]!, shoulder, mid, backDir);
    segment(out.forearm[i]!, mid, end, backDir);
    hand[i]!.copy(end);
  }
  for (let i = 0; i < 2; i++) {
    const s = i === 0 ? -1 : 1;
    const hip = i === 0 ? hipL : hipR;
    const target = i === 0 ? skel.footL : skel.footR;
    // Knees bend forward and slightly out.
    temp2.set(s * 0.12, 0.15, -1);
    solveLimb(hip, target, SKELETON.thigh, SKELETON.shin, temp2);
    segment(out.thigh[i]!, hip, mid, forwardBack);
    segment(out.shin[i]!, mid, end, forwardBack);
    ankle[i]!.copy(end);
    q.setFromEuler(euler.set(i === 0 ? skel.footPitchL : skel.footPitchR, -s * 0.08, 0, 'YXZ'));
    out.boot[i]!.compose(end, q, one);
  }

  if (held) {
    q.setFromEuler(euler.set(skel.itemPitch, skel.itemYaw, skel.itemRoll, 'YXZ'));
    out.item.compose(skel.item, q, one);
  }
  // Slung weapon: diagonal across the back.
  q.setFromEuler(euler.set(1.25, skel.torsoYaw, 0.55, 'YXZ'));
  root.set(0.02, 0.24, 0.3).applyMatrix4(out.torso);
  out.back.compose(root, q, one);

  if (skel.wings > 0) {
    for (let i = 0; i < 2; i++) {
      const shoulder = i === 0 ? shoulderL : shoulderR;
      wingA.subVectors(hand[i]!, shoulder);
      // Freefall keeps the membrane short (to the hip); gliding runs to the ankle.
      wingB.subVectors(ankle[i]!, shoulder).multiplyScalar(0.55 + 0.45 * smoothstep(0.55, 1, skel.wings));
      membrane(out.wings[i]!, shoulder, wingA, wingB);
    }
    root.set(0, skel.pelvis.y - 0.08, skel.pelvis.z);
    wingA.subVectors(ankle[0]!, root);
    wingB.subVectors(ankle[1]!, root);
    membrane(out.wings[2]!, root, wingA, wingB);
  }
}

const forwardBack = new Vector3(0, 0, 1);

/** Affine map of the unit triangle onto origin + u*a + v*b. */
function membrane(out: Matrix4, origin: Vector3, a: Vector3, b: Vector3): void {
  bz.crossVectors(a, b);
  if (bz.z < 0) bz.negate();
  bz.normalize().multiplyScalar(0.8);
  out.makeBasis(a, b, bz).setPosition(origin);
}
