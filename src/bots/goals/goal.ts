/** A scored action: the bot scores every goal when it thinks and acts on the best each tick. */
import type { Bot } from '../bot';
import type { Frame, Intent } from '../frame';

export interface Goal {
  readonly name: string;
  /** Why it was last wanted (shown in the developer view). */
  reason: string;
  /** How much this is wanted now; 0 or less means not at all. */
  score(bot: Bot, frame: Frame): number;
  act(bot: Bot, frame: Frame, intent: Intent): void;
}
