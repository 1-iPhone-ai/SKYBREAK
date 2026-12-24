/** Stick and trigger conditioning. Pure functions, shared with settings previews. */

/** Trigger travel needed to count as pressed, and the lower point where it releases. */
export const TRIGGER_PRESS = 0.35;
export const TRIGGER_RELEASE = 0.18;

/** Worn sticks rarely report a full 1.0, so full speed is reached slightly earlier. */
const OUTER_SATURATION = 0.96;

export interface StickValue {
  x: number;
  y: number;
  /** 0 inside the dead zone, 1 at full tilt. */
  mag: number;
}

const REST: Readonly<StickValue> = { x: 0, y: 0, mag: 0 };

/**
 * Radial dead zone: keeps the direction, rescales so the edge of the zone reads
 * 0 and full tilt reads 1. A stick resting inside the zone is exactly zero.
 */
export function radialDeadzone(x: number, y: number, zone: number): StickValue {
  const len = Math.hypot(x, y);
  if (!(len > zone)) return REST;
  const mag = Math.min(1, (len - zone) / Math.max(0.01, OUTER_SATURATION - zone));
  return { x: (x / len) * mag, y: (y / len) * mag, mag };
}

/** Exponential response: 1 is linear, higher gives finer control near the centre. */
export const responseCurve = (mag: number, exponent: number): number => Math.pow(mag, exponent);

/** Hysteresis so a trigger hovering near the threshold cannot repeat actions. */
export function triggerPressed(value: number, wasPressed: boolean): boolean {
  return wasPressed ? value > TRIGGER_RELEASE : value >= TRIGGER_PRESS;
}
