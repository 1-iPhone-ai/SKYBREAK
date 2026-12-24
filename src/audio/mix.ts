/**
 * The positional mix as pure functions: distance, bearing and occlusion become a
 * gain, a stereo pan and a low-pass cutoff. No Web Audio here, so it is testable.
 */
import type { Settings } from '../app/settings';
import { clamp, lerp, smoothstep, type Vec3 } from '../shared/math';

export const MIX = {
  /** Cutoff that leaves a sound untouched (Hz). */
  openCutoff: 20000,
  /** Treble left at the far edge of a sound's range. */
  farCutoff: 3500,
  /** Treble left for a source straight behind. */
  behindCutoff: 4000,
  behindGain: 0.85,
  /** Behind cover: muffled and halved. */
  occludedCutoff: 900,
  occludedGain: 0.5,
  /** Hardest pan of a sound at a right angle. */
  panWidth: 0.9,
  /** Shape of the fade from the reference distance to the maximum range. */
  falloff: 1.4,
  /** Quieter than this is not worth a voice. */
  silent: 0.005,
} as const;

export interface Bearing {
  distance: number;
  /** Radians from straight ahead; positive is to the listener's right. */
  angle: number;
  /** Horizontal share of the direction: 1 level with the listener, 0 straight above or below. */
  level: number;
}

/** Where `to` is, as heard from `from` facing `yaw` (0 = -Z, positive turns left). */
export function bearing(from: Vec3, yaw: number, to: Vec3): Bearing {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const horizontal = Math.hypot(dx, dz);
  const distance = Math.hypot(horizontal, dy);
  const right = dx * Math.cos(yaw) - dz * Math.sin(yaw);
  const ahead = -dx * Math.sin(yaw) - dz * Math.cos(yaw);
  return {
    distance,
    angle: horizontal > 1e-6 ? Math.atan2(right, ahead) : 0,
    level: distance > 1e-6 ? horizontal / distance : 0,
  };
}

/** Full volume up to `ref`, falling to exactly zero at `range`. */
export function distanceGain(distance: number, range: number, ref = 2): number {
  if (!(distance < range)) return 0;
  const near = Math.min(ref, range / 2);
  if (distance <= near) return 1;
  return Math.pow(1 - (distance - near) / (range - near), MIX.falloff);
}

/** Interpolates frequencies the way they are heard (geometrically). */
const between = (from: number, to: number, t: number) => from * Math.pow(to / from, t);

export interface PositionalMix {
  gain: number;
  /** -1 left .. 1 right. */
  pan: number;
  /** Low-pass cutoff in Hz. */
  cutoff: number;
}

/** Distance, bearing and occlusion to gain (0..1), pan and cutoff. */
export function positionalMix(
  distance: number,
  angle: number,
  occluded: boolean,
  range: number,
  ref = 2,
  level = 1,
): PositionalMix {
  let gain = distanceGain(distance, range, ref);
  // Direction fades out for sources on top of the listener or straight above.
  const spread = level * smoothstep(0.25, 1.5, distance);
  const pan = clamp(Math.sin(angle) * MIX.panWidth * spread, -1, 1);
  const rear = Math.max(0, -Math.cos(angle)) * spread;
  let cutoff = between(MIX.openCutoff, MIX.farCutoff, smoothstep(range * 0.3, range, distance));
  cutoff = Math.min(cutoff, between(MIX.openCutoff, MIX.behindCutoff, rear));
  gain *= lerp(1, MIX.behindGain, rear);
  if (occluded) {
    cutoff = Math.min(cutoff, MIX.occludedCutoff);
    gain *= MIX.occludedGain;
  }
  return { gain, pan, cutoff };
}

export interface MixInput {
  listener: { pos: Vec3; yaw: number };
  /** World position of the sound; null for non-positional sounds. */
  source: Vec3 | null;
  /** The listener's own action: centred, never attenuated or occluded. */
  own: boolean;
  gain: number;
  range: number;
  ref?: number;
  occluded?: boolean;
  /** Voicing applied to own and non-positional sounds. */
  ownCutoff?: number;
}

export interface Mix extends PositionalMix {
  distance: number;
  audible: boolean;
}

export function computeMix(input: MixInput): Mix {
  if (input.own || !input.source) {
    return { gain: input.gain, pan: 0, cutoff: input.ownCutoff ?? MIX.openCutoff, distance: 0, audible: input.gain > MIX.silent };
  }
  const b = bearing(input.listener.pos, input.listener.yaw, input.source);
  const p = positionalMix(b.distance, b.angle, input.occluded ?? false, input.range, input.ref, b.level);
  const gain = p.gain * input.gain;
  return { gain, pan: p.pan, cutoff: p.cutoff, distance: b.distance, audible: gain > MIX.silent };
}

/** Level of the effects or UI bus for the current settings. */
export function busGain(s: Pick<Settings, 'audioMute' | 'effectsVolume' | 'uiVolume'>, bus: 'effects' | 'ui'): number {
  if (s.audioMute) return 0;
  return clamp(bus === 'ui' ? s.uiVolume : s.effectsVolume, 0, 1);
}
