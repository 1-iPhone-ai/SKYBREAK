/** Contract of the bot controller. Bots act only through ActorCommand. */
import type { Vec3 } from '../shared/math';
import type { GameEvent } from '../sim/events';
import type { ActorCommand, Difficulty } from '../sim/types';

export interface BotDebug {
  goal: string;
  reason: string;
  threats: { pos: Vec3; age: number; uncertainty: number; visible: boolean; actorId: number | null }[];
  path: Vec3[];
  aimAt: Vec3 | null;
}

export interface BotOptions {
  difficulty: Difficulty;
  seed: number;
  botIds: number[];
  /** 'solo' plays the whole match; 'duel' fights inside an arena and rematches cleanly. */
  style?: 'solo' | 'duel';
  arena?: { x: number; z: number; radius: number };
}

export interface BotController {
  /** Writes each bot's command for the next tick into `out[actorId]`. */
  commands(out: (ActorCommand | null)[]): void;
  /** Hearing and reactions from the last tick's events. */
  observe(events: GameEvent[]): void;
  debug(actorId: number): BotDebug | null;
  stats(): { thinkMs: number; pathQueries: number; pathMs: number };
}
