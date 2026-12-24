/** Contract between devices/bindings and the rest of the client. */
import type { Settings } from '../app/settings';
import type { ActorCommand, ActorMode, MoveState, PieceType, Ruleset } from '../sim/types';

/** Which action map a press belongs to. Each press is owned by the context it started in. */
export type InputContext = 'combat' | 'build' | 'edit' | 'menu' | 'inventory' | 'map' | 'spectate' | 'transport';

/** Binding tables shown and remapped in settings. */
export type BindingContext = 'combat' | 'build' | 'edit' | 'inventory' | 'menu';

export type InputAction =
  | 'moveForward' | 'moveBack' | 'moveLeft' | 'moveRight' | 'walk'
  | 'sprint' | 'jump' | 'crouch'
  | 'aim' | 'fire' | 'swapShoulder'
  | 'interact' | 'reload'
  | 'slot1' | 'slot2' | 'slot3' | 'slot4' | 'slot5' | 'nextSlot' | 'prevSlot' | 'melee'
  | 'map' | 'inventory' | 'waypoint' | 'pause'
  | 'buildToggle' | 'wall' | 'floor' | 'ramp' | 'roof' | 'place' | 'rotate' | 'repair' | 'dismantle'
  | 'edit' | 'editSelect' | 'editConfirm' | 'editReset' | 'editCancel'
  | 'dropItem' | 'splitStack' | 'moveItem'
  | 'spectateNext' | 'spectatePrev' | 'restart'
  | 'uiAccept' | 'uiBack' | 'uiUp' | 'uiDown' | 'uiLeft' | 'uiRight' | 'uiTabPrev' | 'uiTabNext'
  | 'perfPanel' | 'botDebug';

export interface LookState {
  yaw: number;
  pitch: number;
}

/** Sim-side facts the input layer needs to resolve contextual buttons. */
export interface InputFrameInfo {
  context: InputContext;
  actor: {
    mode: ActorMode;
    move: MoveState;
    activeKind: 'weapon' | 'consumable' | 'empty';
    /** Something highlighted to interact with. */
    interaction: boolean;
    aiming: boolean;
    /** Optional: `actor.build.piece`, so placing and cycling pieces match the simulation. */
    buildPiece?: PieceType;
  } | null;
  /** 0..1 strength of controller aim slowdown from visible enemies near the reticle. */
  aimFriction: number;
  /** Optional: 'zero' disables construction and editing bindings and their prompts. */
  ruleset?: Ruleset;
}

export type UiActionType =
  | 'pause' | 'map' | 'inventory' | 'waypoint'
  | 'up' | 'down' | 'left' | 'right' | 'accept' | 'back' | 'tabNext' | 'tabPrev'
  | 'dropItem' | 'splitStack' | 'moveItem'
  | 'spectateNext' | 'spectatePrev' | 'restart' | 'perf' | 'botDebug';

export interface UiAction {
  type: UiActionType;
  device: 'kbm' | 'gamepad' | 'touch';
}

export type PadKind = 'dualsense' | 'xbox' | 'generic';

export interface BindingRow {
  action: InputAction;
  label: string;
  /** Physical codes (KeyboardEvent.code, 'Mouse0'.., 'WheelUp') or gamepad button indices as strings. */
  codes: string[];
  glyphs: string[];
  /** Gesture, e.g. 'tap', 'hold', 'press'. */
  gesture: string;
  remappable: boolean;
}

export interface InputSystemEvents {
  /** The active gamepad disconnected. */
  onPadLost?: () => void;
  onPointerLockLost?: () => void;
  onDeviceChange?: (device: 'kbm' | 'gamepad' | 'touch') => void;
}

export interface InputSystem {
  readonly look: LookState;
  events: InputSystemEvents;
  setLook(yaw: number, pitch: number): void;
  /** Poll devices and integrate analog look. Call once per rendered frame. */
  update(dt: number, info: InputFrameInfo): void;
  /** Command for the local player for the next simulation tick. Press edges are consumed. */
  command(info: InputFrameInfo): ActorCommand;
  takeUiActions(): UiAction[];
  /** Cancels held inputs until physically released (pause, menus, focus loss, reconnect). */
  releaseAll(): void;
  device(): 'kbm' | 'gamepad' | 'touch';
  padKind(): PadKind | null;
  /** Short label for the current device's binding of an action, e.g. "E", "□", "RT". */
  glyph(action: InputAction, context?: BindingContext): string;
  /** Whether that control only does this when held, not when tapped. */
  needsHold(action: InputAction, context?: BindingContext): boolean;
  holdProgress(): { action: InputAction; progress: number } | null;
  requestPointerLock(): void;
  exitPointerLock(): void;
  hasPointerLock(): boolean;
  applySettings(s: Settings): void;
  listBindings(device: 'kbm' | 'gamepad', context: BindingContext): BindingRow[];
  /** Waits for the next physical press and binds it (or adds it with `append`); reports conflicting actions. */
  capture(device: 'kbm' | 'gamepad', context: BindingContext, action: InputAction, done: (result: { ok: boolean; conflict?: string }) => void, options?: { append?: boolean }): void;
  cancelCapture(): void;
  resetBinding(device: 'kbm' | 'gamepad', context: BindingContext, action: InputAction): void;
  resetBindings(device?: 'kbm' | 'gamepad'): void;
  dispose(): void;
}
