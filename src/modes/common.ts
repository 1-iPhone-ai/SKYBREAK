/** Helpers shared by the mode controllers. */
import type { Zone } from '../map/types';
import type { Vec3 } from '../shared/math';
import { createActor } from '../sim/actor';
import { resetCombatState } from '../sim/combat/weapons';
import type { Sim } from '../sim/sim';
import type { Actor } from '../sim/types';

/** The human is always actor 0. */
export const LOCAL_ID = 0;
export const LOCAL_NAME = 'You';

export const inZone = (zone: Zone, p: Vec3): boolean =>
  p.x >= zone.minX && p.x <= zone.maxX && p.y >= zone.minY && p.y <= zone.maxY && p.z >= zone.minZ && p.z <= zone.maxZ;

/** Puts an actor back on its feet, unhurt and empty-handed. */
export function revive(sim: Sim, actor: Actor, pos: Vec3, yaw: number): void {
  Object.assign(actor, createActor(actor.id, actor, sim.ruleset));
  resetCombatState(actor);
  sim.placeActor(actor, pos, yaw);
}
