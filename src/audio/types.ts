/** Contract of positional sound playback. */
import type { Settings } from '../app/settings';
import type { Vec3 } from '../shared/math';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';

export interface Listener {
  pos: Vec3;
  yaw: number;
  /** The player's own actor, whose sounds are mixed differently. */
  actorId: number | null;
}

export type UiSound = 'move' | 'accept' | 'back' | 'error' | 'pickup' | 'hitmarker' | 'headshot' | 'armorbreak' | 'elim';

export interface AudioEngine {
  /** Call from a user gesture so the browser allows playback. */
  unlock(): void;
  load(): Promise<{ missing: string[] }>;
  handle(events: GameEvent[], listener: Listener, sim: Sim | null): void;
  ui(sound: UiSound): void;
  applySettings(s: Settings): void;
  stopAll(): void;
  dispose(): void;
}
