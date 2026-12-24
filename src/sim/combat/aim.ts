/**
 * The third-person camera and muzzle geometry. The simulation and renderer use
 * the same functions so what the reticle shows is what the shot verifies.
 */
import { dirFromYawPitch, rightXZ, type Vec3 } from '../../shared/math';
import { CAMERA } from '../tuning';
import type { Actor } from '../types';
import type { RayHit, World } from '../world/world';

export interface AimRay {
  origin: Vec3;
  dir: Vec3;
  /** Camera pivot above the actor (used to ignore geometry behind the player). */
  pivot: Vec3;
  /** How far the lens sits back from the shoulder, along the view. */
  boom: number;
}

/** Effective view angles including recoil. */
export function effectiveLook(a: Actor): { yaw: number; pitch: number } {
  return {
    yaw: a.yaw + a.weapon.recoilYaw,
    pitch: Math.max(-1.45, Math.min(1.45, a.pitch + a.weapon.recoilPitch)),
  };
}

/**
 * How far along `dir` the lens may sit: short of anything it would pass through,
 * with the same clearance from that surface however shallow the angle.
 */
export function pullIn(want: number, hit: RayHit | null, dir: Vec3): number {
  if (!hit) return want;
  const facing = Math.abs(dir.x * hit.normal.x + dir.y * hit.normal.y + dir.z * hit.normal.z);
  return Math.max(0, Math.min(want, hit.t - CAMERA.clearance / Math.max(0.35, facing)));
}

/** Extra probe length so that a surface just beyond the wanted spot still counts. */
const PROBE_MARGIN = 0.6;

/** The lowest the lens may sit: above the ground, and above the surface while swimming. */
export function lensFloor(world: World, a: Actor, x: number, z: number): number {
  const ground = world.terrain.heightAt(x, z) + 0.15;
  return a.move === 'swim' ? Math.max(ground, world.waterLevel + 0.22) : ground;
}

/** `y`, or just under whatever hangs over that spot above the actor's own body. */
function underCover(world: World, a: Actor, pos: Vec3, x: number, y: number, z: number): number {
  return Math.min(y, world.ceilingAt(x, z, pos.y + a.height - 0.1, CAMERA.clearance) - CAMERA.clearance);
}

/**
 * Over-the-shoulder camera. It pulls in when walls are between the pivot and
 * the desired position, and ducks under beams and decks, so it never looks
 * from inside geometry.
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
  // Part way through a swap the lens is still on its way across.
  const shoulder = (CAMERA.shoulder + (CAMERA.adsShoulder - CAMERA.shoulder) * blend) * a.shoulder * (1 - 2 * a.shoulderSwap);
  const pivot = { x: pos.x, y: pos.y + viewHeight + a.stepLag, z: pos.z };
  pivot.y = underCover(world, a, pos, pivot.x, pivot.y, pivot.z);

  // Step sideways first (stopping short of walls), then back along the view.
  const sign = shoulder < 0 ? -1 : 1;
  const sideDir = { x: right.x * sign, y: 0, z: right.z * sign };
  const sideHit = world.raycast(pivot, sideDir, Math.abs(shoulder) + PROBE_MARGIN, 'solid');
  const side = sign * pullIn(Math.abs(shoulder), sideHit, sideDir);
  const shoulderPos = { x: pivot.x + right.x * side, y: pivot.y + CAMERA.lift, z: pivot.z + right.z * side };
  shoulderPos.y = underCover(world, a, pos, shoulderPos.x, shoulderPos.y, shoulderPos.z);

  const back = { x: -dir.x, y: -dir.y, z: -dir.z };
  let d = pullIn(distance, world.raycast(shoulderPos, back, distance + PROBE_MARGIN, 'solid'), back);
  // A slightly offset probe catches corners the centre ray slips past.
  const probe = { x: shoulderPos.x, y: shoulderPos.y - 0.2, z: shoulderPos.z };
  d = pullIn(d, world.raycast(probe, back, d + PROBE_MARGIN, 'solid'), back);

  const origin = { x: shoulderPos.x + back.x * d, y: shoulderPos.y + back.y * d, z: shoulderPos.z + back.z * d };
  origin.y = Math.max(origin.y, lensFloor(world, a, origin.x, origin.z));
  return { origin, dir, pivot, boom: d };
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
