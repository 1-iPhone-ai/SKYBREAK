/** Base of the modes whose other contestants are all run by the bot controller. */
import { createBots } from '../bots';
import type { BotController, BotDebug, BotOptions } from '../bots/types';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import type { ActorCommand, Ruleset } from '../sim/types';
import { LOCAL_ID } from './common';
import type { ModeRequest } from './types';

export abstract class BotMode {
  readonly localId = LOCAL_ID;
  readonly ruleset: Ruleset;
  readonly seed: number;
  private readonly bots: BotController;

  constructor(
    readonly sim: Sim,
    options: Omit<BotOptions, 'botIds' | 'seed'>,
  ) {
    this.ruleset = sim.ruleset;
    this.seed = sim.options.seed;
    const botIds = sim.actors.filter((a) => a.id !== LOCAL_ID).map((a) => a.id);
    this.bots = createBots(sim, { ...options, seed: this.seed, botIds });
  }

  commands(out: (ActorCommand | null)[]): void {
    this.bots.commands(out);
  }

  afterStep(events: GameEvent[]): void {
    this.bots.observe(events);
  }

  takeRequest(): ModeRequest | null {
    return null;
  }

  botDebug(actorId: number): BotDebug | null {
    return this.bots.debug(actorId);
  }

  botStats(): { thinkMs: number; pathQueries: number; pathMs: number } {
    return this.bots.stats();
  }
}
