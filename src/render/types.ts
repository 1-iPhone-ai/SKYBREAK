/** Contract of the Three.js renderer. It reads simulation state and never changes it. */
import type { Settings } from '../app/settings';
import type { MapData } from '../map/types';
import type { Vec3 } from '../shared/math';
import type { Placement } from '../sim/build/build';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';

export type CameraView =
  | { mode: 'follow'; actorId: number; yaw: number; pitch: number }
  | { mode: 'orbit' }
  | { mode: 'free'; pos: Vec3; target: Vec3 };

export interface ViewState {
  dt: number;
  time: number;
  /** Interpolation factor between actor.prevPos and actor.pos. */
  alpha: number;
  camera: CameraView;
  buildPreview: Placement | null;
  editOverlay: { pieceId: number; selection: number; hover: number; valid: boolean } | null;
  bracePreview: { tower: number; brace: 0 | 1 } | null;
  targetedPiece: number | null;
  waypoint: Vec3 | null;
  /** Developer view: path and threats of the selected bot. */
  debugPath: Vec3[] | null;
}

export interface RenderStats {
  drawCalls: number;
  triangles: number;
  geometries: number;
}

export interface GameRenderer {
  setMap(map: MapData): void;
  /** Rebuilds dynamic views for a new match (null to show only the island). */
  setSim(sim: Sim | null): void;
  handleEvents(events: GameEvent[]): void;
  render(view: ViewState): void;
  resize(): void;
  applySettings(s: Settings): void;
  stats(): RenderStats;
  /** Screen position (CSS pixels) of a world point, or null when behind the camera. */
  project(p: Vec3): { x: number; y: number } | null;
  /** True after a WebGL context loss that has not been restored. */
  contextLost(): boolean;
  dispose(): void;
}
