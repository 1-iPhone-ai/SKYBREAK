/**
 * Drop ship flight path and exit.
 *
 * The ship crosses the island once on a seeded straight line. Riders may leave
 * whenever `canExitFlight` allows it and are put off the ship at the far end.
 *
 * OWNER: match subsystem.
 */
import { copy, v3, yawFromDir, type Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import { FLIGHT } from '../tuning';
import type { Actor, FlightState } from '../types';

/** Spiral step between riders, so no two leave from the same spot. */
const SPREAD_ANGLE = Math.PI * (3 - Math.sqrt(5));
const EPS = 1e-9;

/** Creates the seeded flight and puts every actor aboard at its start. */
export function createFlight(sim: Sim): FlightState {
  const rng = sim.rng.flight;
  const heading = rng.float(0, Math.PI * 2);
  const offset = rng.float(-FLIGHT.maxCentreOffset, FLIGHT.maxCentreOffset);
  const dirX = Math.cos(heading);
  const dirZ = Math.sin(heading);
  // The line's closest point to the centre lies `offset` metres along its normal.
  const midX = -dirZ * offset;
  const midZ = dirX * offset;
  const half = FLIGHT.length / 2;
  const flight: FlightState = {
    from: v3(midX - dirX * half, FLIGHT.altitude, midZ - dirZ * half),
    to: v3(midX + dirX * half, FLIGHT.altitude, midZ + dirZ * half),
    duration: FLIGHT.length / FLIGHT.speed,
    t: 0,
    active: true,
  };

  const velocity = flightVelocity(flight);
  const yaw = yawFromDir(velocity.x, velocity.z);
  for (const a of sim.actors) {
    a.move = 'transport';
    a.yaw = yaw;
    ride(a, flight.from, velocity);
    copy(a.prevPos, a.pos);
  }
  return flight;
}

export function flightPosition(f: FlightState, t = f.t): Vec3 {
  const k = f.duration > 0 ? Math.min(1, t / f.duration) : 1;
  return { x: f.from.x + (f.to.x - f.from.x) * k, y: f.from.y + (f.to.y - f.from.y) * k, z: f.from.z + (f.to.z - f.from.z) * k };
}

/** The ship's velocity along its line (m/s). */
export function flightVelocity(f: FlightState): Vec3 {
  if (f.duration <= 0) return v3();
  return v3((f.to.x - f.from.x) / f.duration, (f.to.y - f.from.y) / f.duration, (f.to.z - f.from.z) / f.duration);
}

/** True once riders may jump: the ship has flown a little and is over the island. */
export function canExitFlight(sim: Sim): boolean {
  const f = sim.flight;
  if (!f || !f.active) return false;
  // Past the half-way mark the door is always open, so no map can trap riders.
  if (f.t >= f.duration / 2) return true;
  const velocity = flightVelocity(f);
  if (f.t * Math.hypot(velocity.x, velocity.z) < FLIGHT.exitOpenDistance) return false;
  const p = flightPosition(f);
  const half = sim.world.terrain.half;
  return Math.abs(p.x) <= half && Math.abs(p.z) <= half;
}

export function stepFlight(sim: Sim, dt: number): void {
  const f = sim.flight;
  if (!f || !f.active) return;
  f.t = Math.min(f.duration, f.t + dt);
  const position = flightPosition(f);
  const velocity = flightVelocity(f);
  for (const a of sim.actors) {
    if (a.alive && a.move === 'transport') ride(a, position, velocity);
  }
  if (f.t >= f.duration - EPS) {
    for (const a of sim.actors) {
      if (a.alive && a.move === 'transport') exitFlight(sim, a);
    }
    f.active = false;
  }
}

/**
 * Leaves the drop ship and begins freefall. Ignored for actors who are not
 * aboard, or while the ship is still on approach (see `canExitFlight`).
 */
export function exitFlight(sim: Sim, actor: Actor): void {
  const f = sim.flight;
  if (!f || actor.move !== 'transport') return;
  if (f.active && !canExitFlight(sim)) return;

  const ship = flightPosition(f);
  const velocity = flightVelocity(f);
  // A sunflower spiral over the riders: evenly spaced and repeatable.
  const angle = actor.id * SPREAD_ANGLE;
  const radius = FLIGHT.exitSpread * Math.sqrt((actor.id + 0.5) / Math.max(1, sim.actors.length));
  actor.pos.x = ship.x + Math.cos(angle) * radius;
  actor.pos.y = ship.y - FLIGHT.exitDrop;
  actor.pos.z = ship.z + Math.sin(angle) * radius;
  actor.vel.x = velocity.x * FLIGHT.exitMomentum;
  actor.vel.y = 0;
  actor.vel.z = velocity.z * FLIGHT.exitMomentum;

  actor.move = 'freefall';
  actor.grounded = false;
  actor.airTime = 0;
  actor.coyote = 0;
  actor.jumpBuffer = 0;
  actor.jumpUsed = false;
  actor.deployWindow = 0;
  actor.crouched = false;
  actor.crouchLatched = false;
  actor.sprinting = false;
  actor.sprintLatched = false;
  actor.mantle = null;
}

function ride(a: Actor, position: Vec3, velocity: Vec3): void {
  copy(a.pos, position);
  copy(a.vel, velocity);
  a.grounded = false;
  a.airTime = 0;
}
