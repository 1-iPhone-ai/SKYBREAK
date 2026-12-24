/** Per-frame view of the match shared by HUD parts. */
import type { Sim } from '../../sim/sim';
import type { Actor } from '../../sim/types';
import type { UiEnv } from '../env';
import type { HudContext } from '../types';

export interface Frame {
  ctx: HudContext;
  env: UiEnv;
  sim: Sim;
  viewer: Actor;
  local: Actor;
  /** Viewing your own living actor: prompts, build and use UI apply. */
  self: boolean;
  /** Full-screen overlay currently open, if any. */
  overlay: 'map' | 'inventory' | null;
  /** UI time in seconds. */
  time: number;
  dt: number;
  /** HUD em in CSS pixels. */
  u: number;
  width: number;
  height: number;
  reduced: boolean;
}
