/**
 * How the body is held in each movement state. The renderer draws this pose and
 * the hit shapes are built from it, so what can be seen can be hit. Arms,
 * weapons and flourishes (strides, breathing, flutter) are the renderer's own.
 *
 * Body space is the renderer's: origin at the feet, -Z the way the legs face.
 */
import { clamp, smoothstep, v3, type Vec3 } from '../../shared/math';
import { MOVEMENT } from '../tuning';
import type { Actor, MoveState } from '../types';

export const SKELETON = {
  pelvis: 0.93,
  waist: 1.0,
  neck: 1.47,
  shoulderX: 0.225,
  shoulderY: 1.38,
  hipX: 0.1,
  hipY: 0.92,
  thigh: 0.43,
  shin: 0.43,
  upperArm: 0.29,
  forearm: 0.31,
} as const;

/** How far the hips drop and the trunk leans forward in a full crouch. */
const CROUCH_DROP = 0.49;
const CROUCH_LEAN = 0.65;
/** Hip height and backward lean of a slide: the eyes come down to the slide view. */
const SLIDE_HIP = 0.22;
const SLIDE_LEAN = 0.55;

export interface Posture {
  pelvis: Vec3;
  /** Trunk lean (negative is forward) and sideways roll. */
  torsoPitch: number;
  torsoRoll: number;
  headPitch: number;
  /** Foot targets; the renderer strides these while walking. */
  footL: Vec3;
  footR: Vec3;
  /** Whole-body tilt about a point `pivotY` above the feet. */
  bodyPitch: number;
  pivotY: number;
}

export const createPosture = (): Posture => ({
  pelvis: v3(),
  torsoPitch: 0,
  torsoRoll: 0,
  headPitch: 0,
  footL: v3(),
  footR: v3(),
  bodyPitch: 0,
  pivotY: 0,
});

/** 0 standing, 1 crouched, following the eye as it moves between them. */
export const crouchAmount = (a: Actor): number =>
  clamp((MOVEMENT.standView - a.viewHeight) / (MOVEMENT.standView - MOVEMENT.crouchView), 0, 1);

/** Off the floor long enough to be drawn as jumping or falling. */
export const inFlight = (a: Actor): boolean => !a.grounded && a.move === 'air' && a.airTime > 0.08;

const put = (out: Vec3, x: number, y: number, z: number) => {
  out.x = x;
  out.y = y;
  out.z = z;
};

/** The pose for a move state, looking `aimPitch` up or down. */
export function posture(a: Actor, aimPitch: number, out: Posture, move: MoveState = a.move): Posture {
  const pitch = clamp(aimPitch, -1.2, 1.2);
  const speed = Math.hypot(a.vel.x, a.vel.z);
  put(out.pelvis, 0, SKELETON.pelvis, 0);
  out.torsoPitch = pitch * 0.35;
  out.torsoRoll = 0;
  out.headPitch = pitch * 0.7;
  put(out.footL, -0.11, 0.08, 0);
  put(out.footR, 0.11, 0.08, 0);
  out.bodyPitch = 0;
  out.pivotY = 0;

  if (move === 'freefall') {
    const dive = clamp(-aimPitch / MOVEMENT.divePitch, 0, 1);
    out.pivotY = 1.0;
    out.bodyPitch = -1.3 - 0.28 * dive;
    out.torsoPitch = 0.1;
    out.headPitch = 1.05 - 0.25 * dive;
    put(out.footL, -0.34 + 0.2 * dive, 0.14, 0.14);
    put(out.footR, 0.34 - 0.2 * dive, 0.14, 0.14);
  } else if (move === 'glide') {
    out.pivotY = 1.0;
    out.bodyPitch = -1.28 - clamp(-aimPitch, 0, 1) * 0.25 + clamp(aimPitch, 0, 0.6) * 0.3;
    out.torsoPitch = 0.08;
    out.headPitch = 1.05;
    put(out.footL, -0.2, 0.08, 0.08);
    put(out.footR, 0.2, 0.08, 0.08);
  } else if (move === 'swim') {
    const stroking = speed > 0.6;
    out.pivotY = 1.25;
    out.bodyPitch = stroking ? -1.18 : -0.15;
    out.torsoPitch = 0;
    out.headPitch = stroking ? 0.95 : 0.1;
    put(out.footL, -0.13, stroking ? 0.12 : 0.2, 0);
    put(out.footR, 0.13, stroking ? 0.12 : 0.2, 0);
  } else if (move === 'mantle' && a.mantle) {
    const t = clamp(a.mantle.t / Math.max(0.01, a.mantle.duration), 0, 1);
    out.headPitch = 0;
    if (a.mantle.kind === 'vault') {
      // Low over the obstacle with the legs swung out to the side.
      const tuck = smoothstep(0, 0.3, t) * (1 - smoothstep(0.7, 1, t));
      out.torsoPitch = -0.95 * tuck;
      out.torsoRoll = 0.3 * tuck;
      out.headPitch = 0.4 * tuck;
      put(out.pelvis, 0.1 * tuck, SKELETON.pelvis - 0.55 * tuck, 0);
      put(out.footL, -0.11 + 0.66 * tuck, 0.08 + 0.4 * tuck, -0.25 * tuck);
      put(out.footR, 0.11 + 0.64 * tuck, 0.08 + 0.3 * tuck, 0.1 * tuck);
    } else {
      const reach = 1 - smoothstep(0.35, 0.75, t);
      const knee = Math.sin(smoothstep(0.3, 1, t) * Math.PI);
      out.torsoPitch = -0.15 - 0.45 * (1 - reach) * (1 - t);
      out.pelvis.y = SKELETON.pelvis - 0.18 * knee;
      put(out.footL, -0.12, 0.1 + 0.2 * reach + 0.1 * knee, 0.12 - 0.2 * knee);
      put(out.footR, 0.14, 0.08 + 0.62 * knee, -0.28 * knee);
    }
  } else if (move === 'slide') {
    put(out.pelvis, 0, SLIDE_HIP, 0.12);
    out.torsoPitch = SLIDE_LEAN + pitch * 0.4;
    out.torsoRoll = -0.1;
    out.headPitch -= 0.15;
    put(out.footR, 0.14, 0.12, -0.7);
    put(out.footL, -0.2, 0.1, -0.12);
  } else {
    const crouch = crouchAmount(a);
    put(out.pelvis, 0, SKELETON.pelvis - CROUCH_DROP * crouch, 0.05 * crouch);
    // Already bent over, a crouched trunk follows the aim less, keeping the head close in.
    out.torsoPitch = out.torsoPitch * (1 - 0.5 * crouch) - CROUCH_LEAN * crouch;
    out.headPitch += 0.2 * crouch;
    if (inFlight(a)) {
      const falling = clamp(-a.vel.y / 9, 0, 1);
      out.pelvis.y -= 0.06;
      out.torsoPitch -= 0.08;
      put(out.footR, 0.13, 0.38 - 0.22 * falling, -0.18);
      put(out.footL, -0.13, 0.2 - 0.08 * falling, 0.2 - 0.1 * falling);
    } else {
      const run = smoothstep(2.8, 5, speed);
      const sprint = smoothstep(5.6, 7.6, speed);
      out.torsoPitch -= 0.1 * run + 0.16 * sprint;
      out.headPitch += 0.12 * run + 0.15 * sprint;
      out.pelvis.y -= 0.05 * sprint;
    }
  }
  return out;
}
