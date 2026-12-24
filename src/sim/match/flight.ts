/**
 * Drop ship flight path and exit.
 *
 * OWNER: match subsystem.
 */
import type { Vec3 } from '../../shared/math';
import { v3 } from '../../shared/math';
import type { Sim } from '../sim';
import type { Actor, FlightState } from '../types';

export function createFlight(_sim: Sim): FlightState {
  return { from: v3(), to: v3(), duration: 1, t: 0, active: false };
}

export function flightPosition(f: FlightState, t = f.t): Vec3 {
  const k = f.duration > 0 ? Math.min(1, t / f.duration) : 1;
  return { x: f.from.x + (f.to.x - f.from.x) * k, y: f.from.y + (f.to.y - f.from.y) * k, z: f.from.z + (f.to.z - f.from.z) * k };
}

export function stepFlight(_sim: Sim, _dt: number): void {
  // TODO
}

/** Leaves the drop ship and begins freefall. */
export function exitFlight(_sim: Sim, _actor: Actor): void {
  // TODO
}
