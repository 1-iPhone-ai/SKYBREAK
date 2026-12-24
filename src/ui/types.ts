/** Contract of the DOM user interface (menus, HUD, overlays). */
import type { Settings } from '../app/settings';
import type { BotDebug } from '../bots/types';
import type { InputSystem, UiAction } from '../input/types';
import type { ModeHud, PracticeSection } from '../modes/types';
import type { RenderStats } from '../render/types';
import type { Vec3 } from '../shared/math';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import type { InventoryOp, Ruleset } from '../sim/types';

export type Screen = 'loading' | 'home' | 'practice' | 'settings' | 'touchLayout' | 'hud' | 'pause' | 'results' | 'error';

export interface UiCallbacks {
  startSolo(ruleset: Ruleset): void;
  startPractice(ruleset: Ruleset): void;
  startDrill(ruleset: Ruleset, newSeed: boolean): void;
  resume(): void;
  /** Same mode again with a new seed. */
  restart(): void;
  /** Same mode and seed. */
  rematch(): void;
  quitToHome(): void;
  spectate(direction: 1 | -1): void;
  settingsChanged(s: Settings): void;
  /** Positional-audio and click feedback. */
  sound(name: 'move' | 'accept' | 'back' | 'error'): void;
  /** Map overlay placed or removed the player's waypoint (null removes it). */
  setWaypoint?(pos: Vec3 | null): void;
  /** Build practice only: turn free construction on or off. */
  setUnlimited?(on: boolean): void;
  /** Practice course only: jump to a section and carry on playing. */
  startSection?(id: string): void;
}

export interface PerfInfo {
  fps: number;
  frameMs: number;
  frameP95: number;
  simMs: number;
  botMs: number;
  pathMs: number;
  pathQueries: number;
  bots: number;
  alive: number;
  render: RenderStats;
}

export interface HudContext {
  sim: Sim;
  localId: number;
  /** The actor being shown (differs while spectating). */
  viewedId: number;
  spectating: boolean;
  input: InputSystem;
  project: (p: Vec3) => { x: number; y: number } | null;
  mode: ModeHud;
  settings: Settings;
  waypoint: Vec3 | null;
  /** Camera yaw for compass and indicators. */
  viewYaw: number;
  botDebug: BotDebug | null;
  perf: PerfInfo | null;
  /** Set only where free construction can be toggled (Build practice). */
  unlimited?: boolean;
  /** Practice course sections offered in the pause menu. */
  sections?: readonly PracticeSection[];
}

export interface ResultsReport {
  victory: boolean;
  draw: boolean;
  placement: number;
  total: number;
  eliminations: number;
  damage: number;
  survival: number;
  winnerName: string | null;
  eliminatedBy: string | null;
  mode: 'solo' | 'drill';
  /** Whether other bots are still fighting and can be watched. */
  canSpectate: boolean;
}

export interface Ui {
  show(screen: Screen): void;
  screen(): Screen;
  overlay(): 'map' | 'inventory' | null;
  setOverlay(o: 'map' | 'inventory' | null): void;
  /** Per simulation step, for hit markers, feed and directional cues. */
  handleEvents(events: GameEvent[], ctx: HudContext): void;
  /** Per rendered frame. */
  update(ctx: HudContext, dt: number): void;
  /** Menu navigation from keyboard or controller; returns true if consumed. */
  navigate(a: UiAction): boolean;
  takeInventoryOps(): InventoryOp[];
  showResults(r: ResultsReport): void;
  showError(title: string, message: string, retry?: () => void): void;
  /** A non-blocking problem shown on the home screen, with a way to try again. */
  setNotice(text: string, retry: () => void): void;
  setLoading(progress: number, text: string): void;
  applySettings(s: Settings): void;
  /** Resume requires a click when pointer lock is needed. */
  setPausePrompt(text: string): void;
  dispose(): void;
}
