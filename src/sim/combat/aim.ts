/**
 * The third-person camera and muzzle geometry. The simulation and renderer use
 * the same functions so what the reticle shows is what the shot verifies.
 */
import { dirFromYawPitch, rightXZ, type Vec3 } from '../../shared/math';
import { CAMERA } from '../tuning';
import type { Actor } from '../types';
import type { World } from '../world/world';

export interface AimRay {
  origin: Vec3;
  dir: Vec3;
  /** Camera pivot above the actor (used to ignore geometry behind the player). */
  pivot: Vec3;
}

/** Effective view angles including recoil. */
export function effectiveLook(a: Actor): { yaw: number; pitch: number } {
  return {
    yaw: a.yaw + a.weapon.recoilYaw,
    pitch: Math.max(-1.45, Math.min(1.45, a.pitch + a.weapon.recoilPitch)),
  };
}

/**
 * Over-the-shoulder camera. It pulls in when walls are between the pivot and
 * the desired position so it never looks from inside geometry.
 */
export function cameraPose(
  world: World,
  a: Actor,
  pos: Vec3 = a.pos,
  viewHeight = a.viewHeight,
  /** Newer view angles than the simulation has seen (rendering); recoil is still applied. */
  look?: { yaw: number; pitch: number },
): AimRay {
  const { yaw, pitch } = look
    ? { yaw: look.yaw + a.weapon.recoilYaw, pitch: Math.max(-1.45, Math.min(1.45, look.pitch + a.weapon.recoilPitch)) }
    : effectiveLook(a);
  const dir = dirFromYawPitch(yaw, pitch);
  const right = rightXZ(yaw);
  const blend = a.aimBlend;
  const distance = CAMERA.distance + (CAMERA.adsDistance - CAMERA.distance) * blend;
  const shoulder = (CAMERA.shoulder + (CAMERA.adsShoulder - CAMERA.shoulder) * blend) * a.shoulder;
  const pivot = { x: pos.x, y: pos.y + viewHeight, z: pos.z };

  // Step sideways first (stopping short of walls), then back along the view.
  let side = shoulder;
  const sideDir = { x: right.x * Math.sign(shoulder), y: 0, z: right.z * Math.sign(shoulder) };
  const sideHit = world.raycast(pivot, sideDir, Math.abs(shoulder) + 0.25, 'solid');
  if (sideHit) side = Math.sign(shoulder) * Math.max(0, sideHit.t - 0.25);
  const shoulderPos = { x: pivot.x + right.x * side, y: pivot.y + CAMERA.lift, z: pivot.z + right.z * side };

  const back = { x: -dir.x, y: -dir.y, z: -dir.z };
  let d = distance;
  const hit = world.raycast(shoulderPos, back, distance + 0.3, 'solid');
  if (hit) d = Math.max(CAMERA.minDistance, hit.t - 0.25);
  // A slightly offset probe catches corners the centre ray slips past.
  const probe = { x: shoulderPos.x, y: shoulderPos.y - 0.2, z: shoulderPos.z };
  const hit2 = world.raycast(probe, back, d + 0.3, 'solid');
  if (hit2) d = Math.max(CAMERA.minDistance, Math.min(d, hit2.t - 0.25));

  return {
    origin: { x: shoulderPos.x + back.x * d, y: shoulderPos.y + back.y * d, z: shoulderPos.z + back.z * d },
    dir,
    pivot,
  };
}

/** Where bullets leave the weapon: below the eye, toward the shoulder side, slightly forward. */
export function muzzlePoint(a: Actor, pos: Vec3 = a.pos, viewHeight = a.viewHeight): Vec3 {
  const { yaw, pitch } = effectiveLook(a);
  const dir = dirFromYawPitch(yaw, pitch);
  const right = rightXZ(yaw);
  const side = 0.24 * a.shoulder;
  return {
    x: pos.x + right.x * side + dir.x * 0.55,
    y: pos.y + viewHeight - 0.22 + dir.y * 0.55,
    z: pos.z + right.z * side + dir.z * 0.55,
  };
}
