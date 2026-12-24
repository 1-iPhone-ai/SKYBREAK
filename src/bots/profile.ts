/** Difficulty presets and seeded personalities. */
import type { Rng } from '../shared/rng';
import type { Difficulty } from '../sim/types';

/** Everything difficulty changes, and nothing else: damage and rules stay identical. */
export interface Skill {
  /** Seconds between noticing something and acting on it. */
  reaction: number;
  /** Settled tracking error (radians, standard deviation). */
  aimError: number;
  /** Seconds between decisions. */
  planInterval: number;
  /** Seconds between construction actions. */
  buildDelay: number;
  /** Seconds between the steps of an edit. */
  editDelay: number;
}

export const SKILLS: Readonly<Record<Difficulty, Skill>> = {
  easy: { reaction: 0.6, aimError: 0.055, planInterval: 0.6, buildDelay: 0.5, editDelay: 0.5 },
  normal: { reaction: 0.42, aimError: 0.038, planInterval: 0.4, buildDelay: 0.3, editDelay: 0.32 },
  hard: { reaction: 0.28, aimError: 0.024, planInterval: 0.25, buildDelay: 0.18, editDelay: 0.2 },
};

/** Temperament, rolled per bot and independent of difficulty. Unmarked values are 0..1. */
export interface Personality {
  aggression: number;
  /** Multiplier on tracking error: below 1 aims better than average. */
  aimSpread: number;
  patience: number;
  /** Appetite for risk: late retreats, late storm rotations. */
  risk: number;
  builder: number;
  sniper: number;
  /** View turn limit (rad/s). */
  turnRate: number;
  /** Share of recoil pulled back down. */
  recoilControl: number;
}

export function rollPersonality(rng: Rng): Personality {
  return {
    aggression: rng.float(0.15, 0.95),
    aimSpread: rng.float(0.8, 1.3),
    patience: rng.float(0.1, 1),
    risk: rng.float(0.1, 0.9),
    builder: rng.float(0.2, 1),
    sniper: rng.next(),
    turnRate: rng.float(4.5, 6.5),
    recoilControl: rng.float(0.5, 0.95),
  };
}
