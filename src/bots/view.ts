/** Where the crosshair goes: camera geometry, a limited turn rate and tracking error. */
import { clamp, pitchFromDir, rightXZ, sub, v3, wrapAngle, yawFromDir, type Vec3 } from '../shared/math';
import type { Rng } from '../shared/rng';
import { CAMERA, SIM_DT } from '../sim/tuning';
import type { Actor } from '../sim/types';

export interface Angles {
  yaw: number;
  pitch: number;
}

/**
 * The view angles that put the crosshair on `point`. The camera ray runs through
 * the shoulder point, so solve from there; recoil is not included.
 */
export function anglesTo(actor: Actor, point: Vec3): Angles {
  const height = actor.pos.y + actor.viewHeight + actor.stepLag + CAMERA.lift;
  const side = (CAMERA.shoulder + (CAMERA.adsShoulder - CAMERA.shoulder) * actor.aimBlend) * actor.shoulder;
  let yaw = yawFromDir(point.x - actor.pos.x, point.z - actor.pos.z);
  let pitch = 0;
  for (let i = 0; i < 3; i++) {
    const right = rightXZ(yaw);
    const d = sub(point, v3(actor.pos.x + right.x * side, height, actor.pos.z + right.z * side));
    yaw = yawFromDir(d.x, d.z);
    pitch = pitchFromDir(d);
  }
  return { yaw, pitch };
}

/** Angle between two view directions. */
export const angleBetween = (a: Angles, b: Angles): number =>
  Math.hypot(wrapAngle(a.yaw - b.yaw) * Math.cos(b.pitch), a.pitch - b.pitch);

export class View {
  private errYaw = 0;
  private errPitch = 0;
  private followed = 0;
  private key: number | null = null;
  private last: Angles | null = null;

  /**
   * Tracking error (radians) while following target `key`: large on a fresh
   * target and settling toward `sigma` as it is followed.
   */
  wobble(rng: Rng, key: number, sigma: number): Angles {
    if (key !== this.key) {
      this.key = key;
      this.followed = 0;
      this.errYaw = rng.gaussian() * sigma * 2.5;
      this.errPitch = rng.gaussian() * sigma * 1.5;
    }
    this.followed += SIM_DT;
    const settle = 1 + 1.5 * Math.exp(-this.followed / 0.5);
    const k = SIM_DT / 0.3;
    const kick = sigma * settle * Math.sqrt(2 * k);
    this.errYaw += kick * rng.gaussian() - this.errYaw * k;
    this.errPitch += kick * 0.6 * rng.gaussian() - this.errPitch * k;
    return { yaw: this.errYaw, pitch: this.errPitch };
  }

  /**
   * The next commanded angles on the way to `want`: never faster than `rate`,
   * pulling down `control` of the current recoil.
   */
  turn(actor: Actor, want: Angles, rate: number, control: number): Angles {
    const goalYaw = want.yaw - actor.weapon.recoilYaw * control;
    const goalPitch = want.pitch - actor.weapon.recoilPitch * control;
    // Carry over part of the aim point's own motion, then close the remaining gap.
    const driftYaw = this.last ? wrapAngle(want.yaw - this.last.yaw) * 0.6 : 0;
    const driftPitch = this.last ? (want.pitch - this.last.pitch) * 0.6 : 0;
    this.last = want;
    const step = (gap: number, drift: number, limit: number) =>
      clamp(Math.abs(gap) < 0.004 ? gap : gap * 0.22 + drift, -limit, limit);
    return {
      yaw: wrapAngle(actor.yaw + step(wrapAngle(goalYaw - actor.yaw), driftYaw, rate * SIM_DT)),
      pitch: clamp(actor.pitch + step(goalPitch - actor.pitch, driftPitch, rate * 0.8 * SIM_DT), -1.45, 1.45),
    };
  }
}
