/** What goals read each tick and what they ask the body to do. */
import type { Vec3 } from '../shared/math';
import type { Sim } from '../sim/sim';
import type { ActorCommand } from '../sim/types';

export interface Arena {
  x: number;
  z: number;
  radius: number;
}

/** Shared per-tick context. */
export interface Frame {
  sim: Sim;
  tick: number;
  /** Match time (s). */
  time: number;
  /** Set in duels: bots stay inside it and neither loot nor rotate. */
  arena: Arena | null;
  /** Route searches still allowed this tick. */
  paths: number;
}

/** The opening looting window, before the first circle is in force. */
export const looting = (sim: Sim): boolean => sim.storm?.state.stage === 'loot';

/** The last stretch of a match, when the circle is small and hiding stops paying. */
export function endgame(sim: Sim): boolean {
  const state = sim.storm?.state;
  return state !== undefined && (state.cycle > 4 || (state.cycle === 4 && state.stage !== 'warn'));
}

/**
 * How far off a stranger may be for a temperate bot to start a fight unprovoked:
 * only close by at first, further as the circles close.
 */
export function pickingRange(sim: Sim): number {
  const state = sim.storm?.state;
  if (!state || endgame(sim)) return Infinity;
  return state.stage === 'loot' ? 14 : state.cycle <= 2 ? 12 : 18;
}

/** Few left and the circle still wide: patience pays, so nobody goes looking for a fight. */
export function standoff(sim: Sim): boolean {
  return sim.storm !== null && sim.match.aliveCount <= 5 && !endgame(sim);
}

/** Which enemies may be shot: any worthwhile one, only close or aggressive ones, none. */
export type Engage = 'any' | 'close' | 'none';

export interface Intent {
  /** World-space movement, length up to 1. */
  moveX: number;
  moveZ: number;
  sprint: boolean;
  crouch: boolean;
  slide: boolean;
  jump: boolean;
  /** Face the way of travel even with enemies around (climbing, gliding, lifts). */
  faceMove: boolean;
  /** Point to look at while not aiming at an enemy. */
  look: Vec3 | null;
  /** Exact view angles, overriding everything else (placing and editing). */
  view: { yaw: number; pitch: number } | null;
  engage: Engage;
  /** Something other than an enemy to shoot (a brace, a wall). */
  shoot: Vec3 | null;
  /** Consumable slot to use. */
  use: number | null;
  /** Further buttons copied straight into the command. */
  buttons: Partial<ActorCommand>;
}

export const newIntent = (): Intent => ({
  moveX: 0,
  moveZ: 0,
  sprint: false,
  crouch: false,
  slide: false,
  jump: false,
  faceMove: false,
  look: null,
  view: null,
  engage: 'close',
  shoot: null,
  use: null,
  buttons: {},
});
