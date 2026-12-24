/** Game modes: they own a Sim, its bots and any mode rules (drills, objectives). */
import type { BotDebug } from '../bots/types';
import type { InputAction } from '../input/types';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import type { ActorCommand, Difficulty, GameModeKind, Ruleset } from '../sim/types';

export interface ObjectiveView {
  id: string;
  text: string;
  /** Actions whose current bindings the HUD shows next to the text. */
  actions: InputAction[];
  done: boolean;
}

export interface DrillStats {
  seed: number;
  damageDealt: number;
  damageTaken: number;
  timeToFirstHit: number | null;
  recent: { time: number; text: string; dealt: boolean; amount: number }[];
  result: 'ongoing' | 'won' | 'lost' | 'draw';
}

export interface ModeHud {
  kind: GameModeKind;
  objectives: ObjectiveView[];
  /** Index of the next objective, or -1. */
  current: number;
  drill: DrillStats | null;
  banner: string | null;
}

/** A part of the practice course that can be jumped to and repeated. */
export interface PracticeSection {
  id: string;
  label: string;
}

/** Things a mode asks the app to do (it cannot rebuild itself). */
/** `section` names a practice section to jump to once the restart has happened. */
export type ModeRequest = { type: 'restart'; newSeed: boolean; section?: string } | { type: 'switchRuleset'; ruleset: Ruleset };

export interface ModeController {
  readonly kind: GameModeKind;
  readonly ruleset: Ruleset;
  readonly seed: number;
  readonly sim: Sim;
  readonly localId: number;
  /** Commands for every non-local actor for the next tick (indexed by actor id). */
  commands(out: (ActorCommand | null)[]): void;
  /** Call after each sim step with the events it produced. */
  afterStep(events: GameEvent[]): void;
  hud(): ModeHud;
  takeRequest(): ModeRequest | null;
  /** Whether building is free. Both members are absent where the option is not offered. */
  readonly unlimited?: boolean;
  /** Build practice only. */
  setUnlimited?(on: boolean): void;
  /** Practice course only. */
  readonly sections?: readonly PracticeSection[];
  startSection?(id: string): void;
  botDebug(actorId: number): BotDebug | null;
  botStats(): { thinkMs: number; pathQueries: number; pathMs: number };
}

export interface ModeOptions {
  ruleset: Ruleset;
  seed: number;
  difficulty: Difficulty;
  /** Solo only: total contestants including the player. */
  population?: number;
}
