/**
 * Ray tests against actor hitboxes: a head sphere and capsules along the legs,
 * trunk and shoulders, hung on the pose the actor is drawn in (posture.ts).
 */
import { copy, set, v3, wrapAngle, yawFromDir, type Vec3 } from '../../shared/math';
import type { Actor } from '../types';
import { createPosture, posture, SKELETON } from './posture';

export const HEAD_RADIUS = 0.2;
const BODY_RADIUS = 0.36;
const SHOULDER_RADIUS = 0.27;
/** Heights up the spine: head centre above the neck, chest and shoulders above the waist. */
const HEAD_RISE = 0.15;
const CHEST_RISE = 0.08;
/** Low enough that standing upright the shoulders add nothing above the trunk, under the chin. */
const SHOULDER_RISE = 0.17;
/** No pose reaches further than this from the middle of a standing body. */
const REACH = 1.5;

const pose = createPosture();
const body = { feet: v3(), hips: v3(), chest: v3(), shoulders: v3(), head: v3() };
const waist = v3();
const neck = v3();

/** Which way the body is drawn facing: a slide and a climb have their own direction. */
function facing(a: Actor): number {
  if (a.move === 'mantle' && a.mantle) return yawFromDir(a.mantle.to.x - a.mantle.from.x, a.mantle.to.z - a.mantle.from.z);
  if (a.move === 'slide' && (a.vel.x !== 0 || a.vel.z !== 0)) return yawFromDir(a.vel.x, a.vel.z);
  return a.yaw;
}

/** `length` up a spine leaning `pitch` and `roll`, twisted `yaw` from the legs, on top of `from`. */
function up(out: Vec3, from: Vec3, length: number, pitch: number, yaw: number, roll: number): Vec3 {
  const x = -length * Math.sin(roll);
  const y = length * Math.cos(roll);
  const z = y * Math.sin(pitch);
  out.x = from.x + x * Math.cos(yaw) + z * Math.sin(yaw);
  out.y = from.y + y * Math.cos(pitch);
  out.z = from.z + z * Math.cos(yaw) - x * Math.sin(yaw);
  return out;
}

/** The joints the hit shapes hang on, in world space (a scratch shared by every call). */
function joints(a: Actor, pos: Vec3): typeof body {
  posture(a, a.pitch, pose);
  const legsYaw = facing(a);
  // Only a slider's trunk turns from its legs: it still faces where it aims.
  const twist = a.move === 'slide' ? wrapAngle(a.yaw - legsYaw) : 0;
  const { torsoPitch: pitch, torsoRoll: roll, pelvis, footL, footR } = pose;

  copy(body.hips, pelvis);
  set(waist, pelvis.x, pelvis.y + (SKELETON.waist - SKELETON.pelvis), pelvis.z);
  up(body.chest, waist, CHEST_RISE, pitch, twist, roll);
  up(body.shoulders, waist, SHOULDER_RISE, pitch, twist, roll);
  up(neck, waist, SKELETON.neck - SKELETON.waist, pitch, twist, roll);
  up(body.head, neck, HEAD_RISE, pose.headPitch + pitch * 0.25, twist, roll * 0.5);
  body.feet.x = (footL.x + footR.x) / 2;
  body.feet.y = Math.max(BODY_RADIUS * 0.8, (footL.y + footR.y) / 2);
  body.feet.z = (footL.z + footR.z) / 2;

  // Tilt the whole body (swimming, gliding, falling), then turn and place it.
  const tc = Math.cos(pose.bodyPitch);
  const ts = Math.sin(pose.bodyPitch);
  const c = Math.cos(legsYaw);
  const s = Math.sin(legsYaw);
  for (const p of [body.feet, body.hips, body.chest, body.shoulders, body.head]) {
    const y = p.y - pose.pivotY;
    const z = y * ts + p.z * tc;
    const x = p.x;
    p.x = pos.x + x * c + z * s;
    p.y = pos.y + pose.pivotY + y * tc - p.z * ts;
    p.z = pos.z - x * s + z * c;
  }
  return body;
}

export function headCenter(a: Actor, pos: Vec3 = a.pos): Vec3 {
  return { ...joints(a, pos).head };
}

/** A point well inside the body in every pose, for aiming at and reaching to. */
export function chestPoint(a: Actor, pos: Vec3 = a.pos): Vec3 {
  return { x: pos.x, y: pos.y + a.height * 0.62, z: pos.z };
}

function raySphere(o: Vec3, d: Vec3, c: Vec3, r: number): number | null {
  const ox = o.x - c.x;
  const oy = o.y - c.y;
  const oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z;
  const cc = ox * ox + oy * oy + oz * oz - r * r;
  const disc = b * b - cc;
  if (disc < 0) return null;
  const s = Math.sqrt(disc);
  const t = -b - s;
  if (t >= 0) return t;
  return -b + s >= 0 ? 0 : null;
}

/** Ray against a capsule of radius r around the segment p..q. */
function rayCapsule(o: Vec3, d: Vec3, p: Vec3, q: Vec3, r: number): number | null {
  let best: number | null = null;
  const sx = q.x - p.x;
  const sy = q.y - p.y;
  const sz = q.z - p.z;
  const ox = o.x - p.x;
  const oy = o.y - p.y;
  const oz = o.z - p.z;
  const ss = sx * sx + sy * sy + sz * sz;
  const sd = sx * d.x + sy * d.y + sz * d.z;
  const so = sx * ox + sy * oy + sz * oz;
  const a = ss - sd * sd;
  if (a > 1e-9) {
    const b = ss * (ox * d.x + oy * d.y + oz * d.z) - so * sd;
    const c = ss * (ox * ox + oy * oy + oz * oz - r * r) - so * so;
    const disc = b * b - a * c;
    if (disc >= 0) {
      let t = (-b - Math.sqrt(disc)) / a;
      if (t < 0 && c <= 0) t = 0;
      if (t >= 0) {
        const along = so + sd * t;
        if (along >= 0 && along <= ss) best = t;
      }
    }
  }
  for (const end of [p, q]) {
    const t = raySphere(o, d, end, r);
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}

/** Distance along a normalized ray to the actor, and whether it is a headshot. */
export function rayActor(o: Vec3, d: Vec3, maxDist: number, a: Actor, pos: Vec3 = a.pos): { t: number; head: boolean } | null {
  // Cheap reject: distance from the ray to the middle of the actor.
  const mx = pos.x - o.x;
  const my = pos.y + 0.9 - o.y;
  const mz = pos.z - o.z;
  const along = mx * d.x + my * d.y + mz * d.z;
  if (along < -2 || along > maxDist + 2) return null;
  const px = mx - d.x * along;
  const py = my - d.y * along;
  const pz = mz - d.z * along;
  if (px * px + py * py + pz * pz > REACH * REACH) return null;

  const { feet, hips, chest, shoulders, head: skull } = joints(a, pos);
  const headT = raySphere(o, d, skull, HEAD_RADIUS);
  let t: number | null = null;
  for (const hit of [
    rayCapsule(o, d, feet, hips, BODY_RADIUS),
    rayCapsule(o, d, hips, chest, BODY_RADIUS),
    rayCapsule(o, d, chest, shoulders, SHOULDER_RADIUS),
  ]) {
    if (hit !== null && (t === null || hit < t)) t = hit;
  }
  let head = false;
  if (headT !== null && (t === null || headT <= t + 0.05)) {
    t = headT;
    head = true;
  }
  if (t === null || t > maxDist) return null;
  return { t, head };
}
