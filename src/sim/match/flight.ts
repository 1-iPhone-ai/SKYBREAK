/**
 * Drop ship flight path and exit.
 *
 * The ship crosses the island once on a seeded straight line. Riders may leave
 * whenever `canExitFlight` allows it; anyone still aboard is put off over the
 * last dry land on the line, not out at sea.
 *
 * OWNER: match subsystem.
 */
import { copy, v3, yawFromDir, type Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import { groundAt } from '../movement/physics';
import { FLIGHT, MOVEMENT } from '../tuning';
import type { Actor, FlightState } from '../types';
import { isDryGround } from './zones';

/** Spiral step between riders, so no two leave from the same spot. */
const SPREAD_ANGLE = Math.PI * (3 - Math.sqrt(5));
const EPS = 1e-9;
/** Share of the flight after which stragglers may already be put off. */
const EARLIEST_PUT_OFF = 0.4;
/** Most height a self-opening wingsuit gives up before it settles into its glide (metres). */
const OPENING_LOSS = 18;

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
  flight.putOffAt = lastDryPass(sim, flight);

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

/** The latest moment from which even a rider who then does nothing comes down on land. */
function lastDryPass(sim: Sim, f: FlightState): number {
  const v = flightVelocity(f);
  const speed = Math.hypot(v.x, v.z);
  const dirX = v.x / speed;
  const dirZ = v.z / speed;
  let best = f.duration / 2;
  let fewest = Infinity;
  // Latest first: the first wholly dry pass wins, else the least wet one.
  for (let t = f.duration; t > f.duration * EARLIEST_PUT_OFF; t -= 0.25) {
    const wet = wetSpots(sim, flightPosition(f, t), dirX, dirZ);
    if (wet === 0) return t;
    if (wet < fewest) {
      fewest = wet;
      best = t;
    }
  }
  return best;
}

/**
 * How much of the range the self-opening wingsuit can carry riders put off here
 * is water. It opens above whatever is under each of them (water, ground, a
 * roof) and gives up a varying amount of height doing so.
 */
function wetSpots(sim: Sim, from: Vec3, dirX: number, dirZ: number): number {
  const { world } = sim;
  const r = FLIGHT.exitSpread;
  // Riders are spread about this point and drift a little on before they open.
  const beneath: number[] = [];
  for (const along of [-r, 0, r, 2 * r, 3 * r]) {
    for (const across of [-r, 0, r]) {
      const x = from.x + dirX * along - dirZ * across;
      const z = from.z + dirZ * along + dirX * across;
      beneath.push(Math.max(world.waterLevel, groundAt(world, x, z, from.y).y));
    }
  }
  const near = glideReach(sim, from, dirX, dirZ, Math.min(...beneath) + MOVEMENT.autoDeployAgl - OPENING_LOSS);
  const far = glideReach(sim, from, dirX, dirZ, Math.max(...beneath) + MOVEMENT.autoDeployAgl);
  if (near === null || far === null) return Infinity;
  let wet = 0;
  for (let d = near; d < far + 10; d += 10) if (!isDryGround(sim, from.x + dirX * d, from.z + dirZ * d)) wet++;
  return wet;
}

/** Distance a glide starting at this height covers, or null if it would fly into a cliff. */
function glideReach(sim: Sim, from: Vec3, dirX: number, dirZ: number, height: number): number | null {
  const { terrain, waterLevel } = sim.world;
  const ground = (d: number) => Math.max(waterLevel, terrain.heightAt(from.x + dirX * d, from.z + dirZ * d));
  const slope = MOVEMENT.glideSink / MOVEMENT.glideSpeed;
  let d = 0;
  while (height - d * slope > ground(d)) d += 4;
  return d > 0 && ground(d) - ground(d - 4) > 3 ? null : d;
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
  if (f.t >= (f.putOffAt ?? f.duration) - EPS) {
    for (const a of sim.actors) {
      if (a.alive && a.move === 'transport') exitFlight(sim, a);
    }
  }
  if (f.t >= f.duration - EPS) f.active = false;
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
