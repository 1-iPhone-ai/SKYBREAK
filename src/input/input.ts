/**
 * Turns keyboard, mouse, touch and gamepads into actor commands and menu
 * actions.
 *
 * Handoff rule: a press belongs to the context in which it began. When the
 * context (or the kind of item held) changes, whatever is still held does
 * nothing until it is released; only movement carries over between combat,
 * Build and Edit. Presses are latched between ticks, so even a press shorter
 * than a tick is delivered once (held for that tick).
 */
import { loadSettings, saveSettings, type ControllerLayout, type Settings } from '../app/settings';
import { clamp, wrapAngle } from '../shared/math';
import { idleCommand, type ActorCommand, type PieceType } from '../sim/types';
import { radialDeadzone, responseCurve, triggerPressed } from './analog';
import {
  actionLabel,
  BINDING_CONTEXTS,
  bindingKey,
  bindingRow,
  CONSTRUCTION_ACTIONS,
  effectiveBindings,
  gesturePlan,
  HOLD_TIMES,
  isRemappable,
  listBindings,
  liveKeys,
  MOVEMENT_ACTIONS,
  PAD_BUTTON,
  remapBinding,
  resetBinding,
  resetBindings,
  splitKey,
  type BindDevice,
  type GesturePlan,
  type RemapResult,
  type RowStyle,
} from './bindings';
import { detectPadKind } from './glyphs';
import type {
  BindingContext,
  BindingRow,
  InputAction,
  InputContext,
  InputFrameInfo,
  InputSystem,
  InputSystemEvents,
  LookState,
  PadKind,
  UiAction,
  UiActionType,
} from './types';

export { ALTERNATE_PAD_BINDINGS, DEFAULT_KEY_BINDINGS, DEFAULT_PAD_BINDINGS, listBindings, type RemapResult } from './bindings';

export interface EventTargetLike {
  addEventListener(type: string, listener: (event: any) => void, options?: boolean | AddEventListenerOptions): void;
  removeEventListener(type: string, listener: (event: any) => void, options?: boolean | EventListenerOptions): void;
}

export interface InputDocument extends EventTargetLike {
  readonly pointerLockElement: unknown;
  readonly visibilityState?: string;
  exitPointerLock?(): void;
  hasFocus?(): boolean;
}

export interface InputDeps {
  getGamepads?: () => ReadonlyArray<Gamepad | null>;
  /** Monotonic milliseconds (tap/hold thresholds and repeats). */
  now?: () => number;
  /** Element that takes pointer lock (the game canvas). */
  lockElement?: HTMLElement;
  document?: InputDocument;
  /** Where remapped bindings are saved (localStorage by default). */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

/** The contract plus a few extras used by settings screens and touch controls. */
export interface SkybreakInput extends InputSystem {
  events: InputSystemEvents & {
    /** Bindings were remapped or reset: `settings` is updated and saved. */
    onBindingsChanged?: (settings: Settings) => void;
  };
  /** `append` adds an alternative binding instead of replacing (e.g. Ctrl beside C). */
  capture(
    device: BindDevice,
    context: BindingContext,
    action: InputAction,
    done: (result: RemapResult) => void,
    options?: { append?: boolean },
  ): void;
  /** Binds a known code with the same conflict rules as capture. */
  bind(device: BindDevice, context: BindingContext, action: InputAction, code: string, options?: { append?: boolean }): RemapResult;
  /** On-screen touch buttons go through the same handoff rules. */
  virtualPress(action: InputAction): void;
  virtualRelease(action: InputAction): void;
  /** On-screen movement stick: x = strafe right, y = forward, both -1..1. */
  virtualStick(x: number, y: number): void;
}

const MOUSE_RADIANS = 0.0022;
const TOUCH_RADIANS = 0.006;
const DEG = Math.PI / 180;
const PITCH_LIMIT = 1.45;
/** Larger single mouse deltas are pointer-lock glitches, not flicks. */
const MAX_MOUSE_STEP = 900;
/** Browsers emulate mouse events after a touch. */
const EMULATED_MOUSE_MS = 800;
const NAV_DELAY = 380;
const NAV_REPEAT = 120;
const HOLD_SHOWN_AFTER = 80;
/** After confirm or reset, an early aim press is kept for the context that follows. */
const EDIT_EXIT_GRACE = 300;

type Source = 'kbm' | 'gamepad' | 'touch';

interface Gesture extends GesturePlan {
  holdMs: number;
  tapMaxMs: number;
  fired: boolean;
}

/** One physical key, button, stick direction or touch button. */
interface Control {
  readonly source: Source;
  readonly code: string;
  down: boolean;
  /** Ignored until physically released. */
  blocked: boolean;
  /** Pressed since the last command: reported as held for that tick. */
  latched: boolean;
  since: number;
  gesture: Gesture | null;
  repeatAt: number;
  /** Aim pressed while an edit closes; it belongs to the context that follows. */
  deferred: boolean;
}

interface Stick {
  x: number;
  y: number;
}

interface PadState {
  kind: PadKind;
  pressed: boolean[];
  left: Stick;
  right: Stick;
  /** Left stick as a menu direction. */
  dir: string | null;
  leftHot: boolean;
  rightHot: boolean;
}

interface Capture {
  device: BindDevice;
  context: BindingContext;
  action: InputAction;
  done: (result: RemapResult) => void;
  append: boolean;
}

/** Every context a match can be in. */
const IN_MATCH: readonly InputContext[] = ['combat', 'transport', 'build', 'edit', 'inventory', 'map', 'spectate'];

const ui = (entries: [InputAction, UiActionType][]) => new Map<InputAction, UiActionType>(entries);
const UI_ACTIONS = ui([
  ['pause', 'pause'],
  ['map', 'map'],
  ['inventory', 'inventory'],
  ['waypoint', 'waypoint'],
  ['uiUp', 'up'],
  ['uiDown', 'down'],
  ['uiLeft', 'left'],
  ['uiRight', 'right'],
  ['uiAccept', 'accept'],
  ['uiBack', 'back'],
  ['uiTabNext', 'tabNext'],
  ['uiTabPrev', 'tabPrev'],
  ['dropItem', 'dropItem'],
  ['splitStack', 'splitStack'],
  ['moveItem', 'moveItem'],
  ['spectateNext', 'spectateNext'],
  ['spectatePrev', 'spectatePrev'],
  ['restart', 'restart'],
  ['perfPanel', 'perf'],
  ['botDebug', 'botDebug'],
]);
const NAV_ACTIONS: ReadonlySet<InputAction> = new Set<InputAction>(['uiUp', 'uiDown', 'uiLeft', 'uiRight']);
const STICK_NAV = new Map<string, InputAction>([
  ['LS-up', 'uiUp'],
  ['LS-down', 'uiDown'],
  ['LS-left', 'uiLeft'],
  ['LS-right', 'uiRight'],
]);
const SLOT_ACTIONS: readonly InputAction[] = ['slot1', 'slot2', 'slot3', 'slot4', 'slot5'];
const PIECES: readonly PieceType[] = ['wall', 'floor', 'ramp', 'roof'];
const isPiece = (a: InputAction): a is PieceType => (PIECES as readonly string[]).includes(a);
const placesPiece = (a: InputAction) => a === 'place' || isPiece(a);

const COMMAND_CONTEXTS: ReadonlySet<InputContext> = new Set<InputContext>(['combat', 'build', 'edit', 'transport', 'inventory', 'map']);
/** Contexts with a live camera (and therefore pointer lock). */
const LOOK_CONTEXTS: ReadonlySet<InputContext> = new Set<InputContext>(['combat', 'build', 'edit', 'transport', 'spectate']);

/** What the left stick does; a change of role requires re-centring it. */
const stickRole = (ctx: InputContext) => (ctx === 'menu' || ctx === 'inventory' || ctx === 'map' ? 'nav' : ctx === 'spectate' ? 'none' : 'move');

const MOUSE_BITS: ReadonlyArray<readonly [number, number]> = [
  [0, 1],
  [1, 4],
  [2, 2],
  [3, 8],
  [4, 16],
];
/** Browsers do not let a page cancel these with Ctrl held, so it never tries. */
const UNCANCELLABLE_WITH_CTRL: ReadonlySet<string> = new Set(['KeyW', 'KeyT', 'KeyN', 'Tab']);

function stickDirection(v: Stick, previous: string | null): string | null {
  const horizontal = Math.abs(v.x) > Math.abs(v.y);
  const dir = horizontal ? (v.x > 0 ? 'LS-right' : 'LS-left') : v.y > 0 ? 'LS-down' : 'LS-up';
  return Math.max(Math.abs(v.x), Math.abs(v.y)) >= (dir === previous ? 0.35 : 0.55) ? dir : null;
}

function isTextEntry(target: unknown): boolean {
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean } | null | undefined;
  if (el?.isContentEditable) return true;
  if (el?.tagName === 'TEXTAREA' || el?.tagName === 'SELECT') return true;
  return el?.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button', 'submit', 'reset'].includes(el.type ?? 'text');
}

const isUiButton = (target: unknown): boolean =>
  !!(target as Partial<Element> | null)?.closest?.('button,[role="button"],[data-capture-ignore]');

const isPromise = (v: unknown): v is Promise<unknown> => typeof (v as Promise<unknown> | undefined)?.then === 'function';

class Input implements SkybreakInput {
  readonly look: LookState = { yaw: 0, pitch: 0 };
  events: SkybreakInput['events'] = {};

  private readonly now: () => number;
  private readonly getGamepads: () => ReadonlyArray<Gamepad | null>;
  private readonly doc: InputDocument | null;
  private readonly lockElement: HTMLElement | null;
  private readonly storage: InputDeps['storage'];
  private readonly disposers: (() => void)[] = [];

  private settings: Settings;
  private layout: ControllerLayout;
  private bindings!: Record<BindDevice, Map<string, string[]>>;
  private readonly actionMaps = new Map<string, Map<string, InputAction[]>>();
  private keyboardLayout: ReadonlyMap<string, string> | null = null;

  private ctx: InputContext = 'menu';
  private info: InputFrameInfo | null = null;
  private itemKind: string | null = null;
  private construction = true;
  private dev: Source = 'kbm';

  private readonly controls = new Map<string, Control>();
  /** Press edges waiting for the next command. */
  private readonly pending = new Set<InputAction>();
  private uiQueue: UiAction[] = [];
  private cycleQueue = 0;
  private piece: PieceType = 'wall';
  private pendingPiece: PieceType | null = null;
  private sprintSource: Source | null = null;
  private crouchSource: Source | null = null;
  private selectSource: Source | null = null;
  private selectWasHeld = false;
  private selectForced = false;
  private stickyCancel = false;
  /** A place button may have been dropped rather than released: preview-first must not place. */
  private buildCancelled = false;
  private preEdit: InputContext = 'combat';
  private editClosingUntil = 0;
  private pausedAt = -Infinity;
  private acceptGuardUntil = 0;
  private restartGuardUntil = 0;

  private readonly pads = new Map<number, PadState>();
  private activePad: number | null = null;
  private lastPadKind: PadKind | null = null;
  private leftStick: Stick = { x: 0, y: 0 };
  private rightStick: Stick = { x: 0, y: 0 };
  private moveStickBlocked = false;

  private touchStick: Stick = { x: 0, y: 0 };
  private lookTouch: { id: number; x: number; y: number } | null = null;
  private touchAt = -Infinity;
  private jitter = 0;
  private jitterAt = 0;
  private wheelTravel = 0;
  private wheelAt = 0;

  private lockPending = false;
  private locked = false;
  private cancelLock = false;
  private expectUnlock = false;
  private blurred = false;
  private escapedAt = -Infinity;
  private escapeMutedUntil = 0;
  private capturing: Capture | null = null;

  constructor(
    private readonly target: EventTargetLike,
    settings: Settings,
    deps: InputDeps,
  ) {
    this.settings = settings;
    this.layout = settings.controllerLayout;
    this.now = deps.now ?? (() => performance.now());
    this.getGamepads = deps.getGamepads ?? (() => (typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []));
    const page = typeof document === 'undefined' ? null : document;
    this.doc = deps.document ?? page;
    this.lockElement = deps.lockElement ?? page?.body ?? null;
    this.storage = deps.storage;
    this.rebuild();
    this.attach();
    this.readKeyboardLayout();
  }

  // ---------------------------------------------------------------- per frame and per tick

  update(dt: number, info: InputFrameInfo): void {
    this.sync(info);
    this.pollPads();
    this.checkHolds();
    this.repeatNavigation();
    if (this.editClosingUntil && this.ctx === 'edit' && this.now() >= this.editClosingUntil) {
      // The edit did not close after all.
      for (const c of this.controls.values()) if (c.deferred) this.block(c);
      this.editClosingUntil = 0;
    }
    this.stickLook(clamp(dt, 0, 0.1));
  }

  command(info: InputFrameInfo): ActorCommand {
    this.sync(info);
    this.checkHolds();
    const cmd = idleCommand(this.look.yaw, this.look.pitch);
    if (info.actor && COMMAND_CONTEXTS.has(this.ctx)) this.fill(cmd);
    let postponed = false;
    if (this.buildCancelled) {
      // A button pressed afresh in this very tick starts on the next one.
      postponed = cmd.buildHold !== null;
      cmd.buildHold = null;
      cmd.buildCancel = true;
      this.buildCancelled = false;
    }
    this.pending.clear();
    this.pendingPiece = null;
    if (!postponed) for (const c of this.controls.values()) c.latched = false;
    return cmd;
  }

  takeUiActions(): UiAction[] {
    const actions = this.uiQueue;
    this.uiQueue = [];
    return actions;
  }

  releaseAll(): void {
    for (const c of this.controls.values()) this.block(c);
    // A forced release must not count as letting go of an edit drag.
    if (this.selectWasHeld) this.selectForced = true;
    this.pending.clear();
    this.uiQueue = [];
    this.cycleQueue = 0;
    this.pendingPiece = null;
    this.editClosingUntil = 0;
    this.buildCancelled = true;
    this.moveStickBlocked = true;
    this.lookTouch = null;
    this.touchStick = { x: 0, y: 0 };
  }

  private sync(info: InputFrameInfo): void {
    this.info = info;
    this.construction = info.ruleset !== 'zero';
    if (info.context !== this.ctx) this.changeContext(info.context);
    const kind = info.actor?.activeKind ?? null;
    if (kind && this.itemKind && kind !== this.itemKind) this.changeItem();
    this.itemKind = kind;
    if (!info.actor) this.piece = 'wall';
    else if (info.actor.buildPiece && !this.pendingPiece) this.piece = info.actor.buildPiece;
  }

  // ---------------------------------------------------------------- handoffs

  private changeContext(next: InputContext): void {
    const prev = this.ctx;
    this.ctx = next;
    this.editClosingUntil = 0;
    if (next !== 'edit') this.selectWasHeld = false;
    if (prev === 'build') this.buildCancelled = true;
    if (next === 'edit' && (prev === 'combat' || prev === 'build')) this.preEdit = prev;
    if (next === 'combat' || next === 'build') this.stickyCancel = false;
    const playing = prev !== 'menu' && next !== 'menu';
    for (const c of this.controls.values()) {
      if (c.deferred) {
        c.deferred = false;
        if (next === 'combat' && c.down) c.latched = true;
        else this.block(c);
      } else if (((c.down && !c.blocked) || c.latched) && !(playing && this.carries(c, prev, next))) this.block(c);
    }
    for (const a of this.pending) if (!(playing && MOVEMENT_ACTIONS.has(a))) this.pending.delete(a);
    this.cycleQueue = 0;
    this.pendingPiece = null;
    if (stickRole(prev) !== stickRole(next)) this.moveStickBlocked = true;

    // Screens that appear by themselves (elimination, results) must not be
    // answered by a jump or reload that was meant for the fight.
    const now = this.now();
    if ((next === 'menu' && now - this.pausedAt > 500) || next === 'spectate') {
      this.acceptGuardUntil = now + 500;
      this.restartGuardUntil = now + 900;
    }
  }

  /** Only movement survives a change, and only while it still means the same thing. */
  private carries(c: Control, prev: InputContext, next: InputContext): boolean {
    const after = this.actionsFor(c, next);
    if (after.length === 0) return false;
    const before = this.actionsFor(c, prev);
    return after.every((a) => MOVEMENT_ACTIONS.has(a) && before.includes(a));
  }

  /** Attack to heal and back: held buttons stop acting on the new item. */
  private changeItem(): void {
    if (this.ctx !== 'combat' && this.ctx !== 'transport') return;
    this.blockWhere((a) => !MOVEMENT_ACTIONS.has(a) && !SLOT_ACTIONS.includes(a));
  }

  private block(c: Control): void {
    c.blocked = c.down;
    c.latched = false;
    c.gesture = null;
    c.repeatAt = Infinity;
    c.deferred = false;
  }

  /** Discards a control's state without requiring a release (lost events, unplugged pad). */
  private forget(c: Control): void {
    c.down = false;
    this.block(c);
  }

  private blockWhere(match: (a: InputAction) => boolean, except?: Control): void {
    for (const c of this.controls.values()) {
      if (c !== except && (c.down || c.latched) && this.actionsFor(c, this.ctx).some(match)) this.block(c);
    }
    for (const a of this.pending) if (match(a)) this.pending.delete(a);
  }

  // ---------------------------------------------------------------- presses

  private control(source: Source, code: string): Control {
    const id = `${source}:${code}`;
    let c = this.controls.get(id);
    if (!c) {
      c = { source, code, down: false, blocked: false, latched: false, since: 0, gesture: null, repeatAt: Infinity, deferred: false };
      this.controls.set(id, c);
    }
    return c;
  }

  /** What a control means in a context; empty when it means nothing there. */
  private actionsFor(c: Control, ctx: InputContext): readonly InputAction[] {
    let actions: readonly InputAction[];
    if (c.source === 'touch') {
      const action = c.code as InputAction;
      const live = (device: BindDevice) => liveKeys(ctx, device).some((key) => splitKey(key)[1] === action);
      actions = live('kbm') || live('gamepad') ? [action] : [];
    } else if (STICK_NAV.has(c.code)) actions = stickRole(ctx) === 'nav' ? [STICK_NAV.get(c.code)!] : [];
    else actions = this.actionMap(ctx, c.source).get(c.code) ?? [];
    return this.construction ? actions : actions.filter((a) => !CONSTRUCTION_ACTIONS.has(a));
  }

  private actionMap(ctx: InputContext, device: BindDevice): Map<string, InputAction[]> {
    const id = `${ctx}|${device}`;
    let map = this.actionMaps.get(id);
    if (!map) {
      map = new Map();
      for (const key of liveKeys(ctx, device)) {
        for (const code of this.bindings[device].get(key) ?? []) map.set(code, [...(map.get(code) ?? []), splitKey(key)[1]]);
      }
      this.actionMaps.set(id, map);
    }
    return map;
  }

  private press(c: Control): void {
    const now = this.now();
    Object.assign(c, { down: true, blocked: false, latched: true, since: now, gesture: null, repeatAt: Infinity, deferred: false });
    if (this.capturing) return this.captureFrom(c);
    if (this.ctx === 'edit' && this.preEdit === 'combat' && now < this.editClosingUntil && this.actionsFor(c, 'combat').includes('aim')) {
      c.deferred = true;
      c.latched = false;
      return;
    }
    const actions = this.actionsFor(c, this.ctx);
    const plan = gesturePlan(actions);
    // With nothing highlighted there is no tap to wait for: reload at once.
    if (plan?.hold === 'reload' && !this.info?.actor?.interaction) return this.emit('reload', c);
    if (plan) {
      c.latched = false;
      c.gesture = { ...plan, ...HOLD_TIMES[plan.hold]!, fired: false };
      return;
    }
    for (const a of actions) this.emit(a, c);
    if (c.source === 'gamepad' && actions.some((a) => NAV_ACTIONS.has(a))) c.repeatAt = now + NAV_DELAY;
  }

  private release(c: Control): void {
    if (!c.down) return;
    const { gesture, blocked, deferred } = c;
    c.down = false;
    c.blocked = false;
    c.deferred = false;
    c.gesture = null;
    c.repeatAt = Infinity;
    if (blocked || deferred) {
      c.latched = false;
      return;
    }
    if (!gesture || gesture.fired) return;
    const held = this.now() - c.since;
    if (held >= gesture.holdMs) this.emit(gesture.hold, c);
    else if (gesture.tap && held <= gesture.tapMaxMs) this.emit(gesture.tap, c);
  }

  /** A fresh action from a control: a UI action now, or an edge for the next command. */
  private emit(a: InputAction, c: Control): void {
    if (this.capturing) return;
    const type = UI_ACTIONS.get(a);
    if (type) {
      if (a === 'pause') this.pausedAt = this.now();
      if ((type === 'accept' && this.now() < this.acceptGuardUntil) || (type === 'restart' && this.now() < this.restartGuardUntil)) return;
      this.uiQueue.push({ type, device: c.source });
      return;
    }
    if (!COMMAND_CONTEXTS.has(this.ctx)) return;
    switch (a) {
      case 'wall':
      case 'floor':
      case 'ramp':
      case 'roof':
        this.choosePiece(a);
        if (this.holdsPiece(c)) this.supersede(c);
        return;
      case 'place':
        this.supersede(c);
        return;
      case 'nextSlot':
      case 'prevSlot': {
        const step = a === 'nextSlot' ? 1 : -1;
        if (this.ctx === 'build') this.choosePiece(PIECES[(PIECES.indexOf(this.piece) + step + PIECES.length) % PIECES.length]!);
        else {
          this.cycleQueue = clamp(this.cycleQueue + step, -3, 3);
          this.disarmFire();
        }
        return;
      }
      case 'slot1':
      case 'slot2':
      case 'slot3':
      case 'slot4':
      case 'slot5':
        for (const slot of SLOT_ACTIONS) this.pending.delete(slot);
        this.disarmFire();
        break;
      case 'sprint':
        this.sprintSource = c.source;
        break;
      case 'crouch':
        this.crouchSource = c.source;
        break;
      case 'editSelect':
        this.selectSource = c.source;
        this.selectForced = false;
        break;
    }
    this.pending.add(a);
  }

  /** A held trigger never carries over to a newly selected item. */
  private disarmFire(): void {
    if (this.ctx === 'combat' || this.ctx === 'transport') this.blockWhere((a) => a === 'fire');
  }

  private choosePiece(piece: PieceType): void {
    this.piece = piece;
    this.pendingPiece = piece;
  }

  /** Keyboard piece keys only place by themselves with quick build. */
  private holdsPiece(c: Control): boolean {
    return c.source !== 'kbm' || this.settings.quickBuild.kbm;
  }

  /** The newest piece button wins; an older one cannot place again when it lifts. */
  private supersede(newest: Control): void {
    this.blockWhere(placesPiece, newest);
  }

  private checkHolds(): void {
    const now = this.now();
    for (const c of this.controls.values()) {
      const g = c.gesture;
      if (g && !g.fired && c.down && !c.blocked && now - c.since >= g.holdMs) {
        g.fired = true;
        this.emit(g.hold, c);
      }
    }
  }

  private repeatNavigation(): void {
    const now = this.now();
    for (const c of this.controls.values()) {
      if (!c.down || c.blocked || now < c.repeatAt) continue;
      c.repeatAt = now + NAV_REPEAT;
      for (const a of this.actionsFor(c, this.ctx)) if (NAV_ACTIONS.has(a)) this.emit(a, c);
    }
  }

  // ---------------------------------------------------------------- commands

  private holder(action: InputAction): Control | null {
    for (const c of this.controls.values()) {
      if ((c.latched || (c.down && !c.blocked)) && !c.gesture && !c.deferred && this.actionsFor(c, this.ctx).includes(action)) return c;
    }
    return null;
  }

  private held(action: InputAction): boolean {
    return this.holder(action) !== null;
  }

  private prefs(source: Source | null): BindDevice {
    return (source ?? this.dev) === 'kbm' ? 'kbm' : 'gamepad';
  }

  private fill(cmd: ActorCommand): void {
    const s = this.settings;
    let x = Number(this.held('moveRight')) - Number(this.held('moveLeft'));
    let y = Number(this.held('moveForward')) - Number(this.held('moveBack'));
    const length = Math.hypot(x, y);
    if (length > 1) {
      x /= length;
      y /= length;
    } else if (length === 0 && stickRole(this.ctx) === 'move') {
      const stick = radialDeadzone(this.leftStick.x, this.leftStick.y, s.padDeadzoneLeft);
      if (stick.mag > 0 && !this.moveStickBlocked) {
        x = stick.x;
        y = 0 - stick.y;
      } else ({ x, y } = this.touchStick);
    }
    cmd.moveX = x;
    cmd.moveY = y;
    cmd.walk = this.held('walk');
    cmd.sprintPressed = this.pending.has('sprint');
    cmd.sprintHeld = this.held('sprint');
    cmd.sprintToggle = s.sprintMode[this.prefs(this.sprintSource)] === 'toggle';
    cmd.autoSprint = s.autoSprint;
    cmd.crouchPressed = this.pending.has('crouch');
    cmd.crouchHeld = this.held('crouch');
    cmd.crouchToggle = s.crouchMode[this.prefs(this.crouchSource)] === 'toggle';
    cmd.jumpPressed = this.pending.has('jump');
    cmd.jumpHeld = this.held('jump');
    cmd.shoulderPressed = this.pending.has('swapShoulder');
    if (this.ctx === 'combat' || this.ctx === 'transport') this.fillCombat(cmd);
    else if (this.ctx === 'build') this.fillBuild(cmd);
    else if (this.ctx === 'edit') this.fillEdit(cmd);
  }

  private selectedSlot(): number | null {
    const i = SLOT_ACTIONS.findIndex((a) => this.pending.has(a));
    return i < 0 ? null : i;
  }

  private fillCombat(cmd: ActorCommand): void {
    cmd.aim = this.held('aim');
    cmd.fire = this.held('fire');
    cmd.firePressed = this.pending.has('fire');
    cmd.reloadPressed = this.pending.has('reload');
    cmd.interactPressed = this.pending.has('interact');
    cmd.meleePressed = this.pending.has('melee');
    cmd.selectSlot = this.selectedSlot();
    const step = Math.sign(this.cycleQueue) as -1 | 0 | 1;
    this.cycleQueue -= step;
    cmd.cycleSlot = step;
    cmd.buildTogglePressed = this.pending.has('buildToggle');
    cmd.editPressed = this.pending.has('edit');
  }

  private fillBuild(cmd: ActorCommand): void {
    cmd.rotatePressed = this.pending.has('rotate');
    cmd.repairPressed = this.pending.has('repair');
    cmd.dismantlePressed = this.pending.has('dismantle');
    cmd.interactPressed = this.pending.has('interact');
    cmd.selectSlot = this.selectedSlot();
    cmd.editPressed = this.pending.has('edit');
    cmd.buildTogglePressed = this.pending.has('buildToggle');
    let source: Source | null = null;
    if (cmd.editPressed || cmd.buildTogglePressed) {
      // Leaving wins over any placement or repeat still in flight.
      this.blockWhere(placesPiece);
    } else {
      cmd.selectPiece = this.pendingPiece;
      let newest = -Infinity;
      for (const c of this.controls.values()) {
        if (!(c.latched || (c.down && !c.blocked)) || c.gesture || c.since < newest) continue;
        for (const a of this.actionsFor(c, this.ctx)) {
          const piece = a === 'place' ? this.piece : isPiece(a) && this.holdsPiece(c) ? a : null;
          if (!piece) continue;
          cmd.buildHold = piece;
          source = c.source;
          newest = c.since;
        }
      }
    }
    cmd.quickBuild = this.settings.quickBuild[this.prefs(source)];
  }

  private fillEdit(cmd: ActorCommand): void {
    cmd.editSelectPressed = this.pending.has('editSelect');
    cmd.editSelectHeld = this.held('editSelect');
    cmd.editConfirmPressed = this.pending.has('editConfirm');
    cmd.editResetPressed = this.pending.has('editReset');
    cmd.editCancelPressed = this.pending.has('editCancel') || this.stickyCancel;
    this.stickyCancel = false;
    cmd.confirmOnRelease = !cmd.editCancelPressed && !this.selectForced && this.settings.confirmOnRelease[this.prefs(this.selectSource)];
    let closing = cmd.confirmOnRelease && this.selectWasHeld && !cmd.editSelectHeld;
    if (cmd.editConfirmPressed || cmd.editCancelPressed || cmd.editResetPressed) {
      // The edit is ending: nothing still held may pick another tile.
      cmd.editSelectPressed = false;
      cmd.editSelectHeld = false;
      this.blockWhere((a) => a === 'editSelect');
      closing = true;
    }
    if (closing) this.editClosingUntil = this.now() + EDIT_EXIT_GRACE;
    this.selectWasHeld = cmd.editSelectHeld;
  }

  // ---------------------------------------------------------------- camera

  setLook(yaw: number, pitch: number): void {
    this.look.yaw = wrapAngle(yaw);
    this.look.pitch = clamp(pitch, -PITCH_LIMIT, PITCH_LIMIT);
  }

  private lookScale(pad: boolean): number {
    const s = this.settings;
    if (this.ctx === 'build') return pad ? s.padBuildScale : s.mouseBuildScale;
    if (this.ctx === 'edit') return pad ? s.padEditScale : s.mouseEditScale;
    const aiming = this.ctx === 'combat' && (this.info?.actor?.aiming || this.held('aim'));
    return aiming ? (pad ? s.padAdsScale : s.mouseAdsScale) : 1;
  }

  /** Turns the camera by mouse counts or finger pixels. */
  private drag(dx: number, dy: number, radians: number): void {
    if (!LOOK_CONTEXTS.has(this.ctx)) return;
    const s = this.settings;
    const k = radians * s.mouseSensitivity * this.lookScale(false);
    this.setLook(this.look.yaw - dx * k, this.look.pitch - dy * k * (s.invertY.kbm ? -1 : 1));
  }

  private stickLook(dt: number): void {
    if (!LOOK_CONTEXTS.has(this.ctx) || dt <= 0) return;
    const s = this.settings;
    const stick = radialDeadzone(this.rightStick.x, this.rightStick.y, s.padDeadzoneRight);
    if (stick.mag === 0) return;
    const speed = s.padSensitivity * DEG * this.lookScale(true) * this.slowdown();
    const turn = (responseCurve(stick.mag, s.padCurve) / stick.mag) * speed * dt;
    this.setLook(this.look.yaw - stick.x * turn, this.look.pitch - stick.y * turn * (s.invertY.gamepad ? -1 : 1));
  }

  /** Controller aim slowdown near visible enemies. It only slows: never snaps or pulls. */
  private slowdown(): number {
    const actor = this.info?.actor;
    const fighting = (this.ctx === 'combat' || this.ctx === 'transport') && (!actor || actor.mode === 'combat');
    return this.settings.aimSlowdown && fighting ? 1 - clamp(this.info?.aimFriction ?? 0, 0, 0.95) : 1;
  }

  // ---------------------------------------------------------------- gamepads

  private pollPads(): void {
    let pads: ReadonlyArray<Gamepad | null> = [];
    try {
      pads = this.getGamepads();
    } catch {
      // Blocked by a permissions policy: keyboard and mouse still work.
    }
    const seen = new Set<number>();
    for (const pad of pads) {
      if (!pad?.connected) continue;
      seen.add(pad.index);
      this.readPad(pad);
    }
    for (const index of [...this.pads.keys()]) if (!seen.has(index)) this.removePad(index);
  }

  private readPad(pad: Gamepad): void {
    const prev = this.pads.get(pad.index);
    const pressed = Array.from(pad.buttons, (b, i) =>
      i === PAD_BUTTON.l2 || i === PAD_BUTTON.r2 ? triggerPressed(b.value, prev?.pressed[i] ?? false) : b.pressed || b.value > 0.5,
    );
    const axis = (i: number) => pad.axes[i] || 0;
    const left = { x: axis(0), y: axis(1) };
    const right = { x: axis(2), y: axis(3) };
    const state: PadState = {
      kind: detectPadKind(pad.id),
      pressed,
      left,
      right,
      dir: stickDirection(left, prev?.dir ?? null),
      leftHot: Math.hypot(left.x, left.y) > this.settings.padDeadzoneLeft + 0.1,
      rightHot: Math.hypot(right.x, right.y) > this.settings.padDeadzoneRight + 0.1,
    };
    this.pads.set(pad.index, state);
    if (!prev) {
      // Just connected or reconnected: anything already held must be released first.
      if (this.activePad === null) this.activatePad(pad.index, state);
      if (pressed.some(Boolean)) this.activity('gamepad');
      return;
    }
    const fresh = pressed.flatMap((down, i) => (down && !prev.pressed[i] ? [i] : []));
    // A stick counts as use when pushed out or moved, so a drifting one does not keep stealing focus.
    const moved = (a: Stick, b: Stick, hot: boolean, wasHot: boolean) => hot && (!wasHot || Math.hypot(a.x - b.x, a.y - b.y) > 0.3);
    const used = fresh.length > 0 || moved(left, prev.left, state.leftHot, prev.leftHot) || moved(right, prev.right, state.rightHot, prev.rightHot);
    if (pad.index !== this.activePad) {
      if (!used) return;
      this.activatePad(pad.index, prev);
    }
    this.leftStick = left;
    this.rightStick = right;
    if (this.moveStickBlocked && Math.hypot(left.x, left.y) <= this.settings.padDeadzoneLeft) this.moveStickBlocked = false;
    if (used) this.activity('gamepad');
    pressed.forEach((down, i) => {
      if (!down && prev.pressed[i]) this.release(this.control('gamepad', String(i)));
    });
    for (const i of fresh) this.press(this.control('gamepad', String(i)));
    if (state.dir !== prev.dir) {
      if (prev.dir) this.release(this.control('gamepad', prev.dir));
      if (state.dir) this.press(this.control('gamepad', state.dir));
    }
  }

  /** Makes a pad the one that plays; whatever it already holds stays inert until released. */
  private activatePad(index: number, held: PadState): void {
    for (const c of this.controls.values()) if (c.source === 'gamepad') this.forget(c);
    this.activePad = index;
    this.lastPadKind = held.kind;
    const hold = (code: string) => Object.assign(this.control('gamepad', code), { down: true, blocked: true });
    held.pressed.forEach((down, i) => down && hold(String(i)));
    if (held.dir) hold(held.dir);
    this.moveStickBlocked = Math.hypot(held.left.x, held.left.y) > this.settings.padDeadzoneLeft;
    this.leftStick = held.left;
    this.rightStick = held.right;
  }

  private removePad(index: number): void {
    this.pads.delete(index);
    if (index !== this.activePad) return;
    this.activePad = null;
    this.buildCancelled = true;
    // Dropped by the unplug, not released by the player: it must not confirm an edit.
    if (this.selectWasHeld && this.selectSource === 'gamepad') this.selectForced = true;
    for (const c of this.controls.values()) if (c.source === 'gamepad') this.forget(c);
    this.leftStick = { x: 0, y: 0 };
    this.rightStick = { x: 0, y: 0 };
    const [spare] = this.pads;
    if (spare) this.activatePad(spare[0], spare[1]);
    if (this.dev === 'gamepad') {
      this.releaseAll();
      this.events.onPadLost?.();
    }
  }

  padKind(): PadKind | null {
    const state = this.activePad === null ? this.pads.values().next().value : this.pads.get(this.activePad);
    return state?.kind ?? null;
  }

  // ---------------------------------------------------------------- DOM events

  private attach(): void {
    const on = (t: EventTargetLike, type: string, fn: (e: any) => void, options?: AddEventListenerOptions) => {
      t.addEventListener(type, fn, options);
      this.disposers.push(() => t.removeEventListener(type, fn, options));
    };
    const early = { capture: true };
    const active = { capture: true, passive: false };
    on(this.target, 'keydown', (e) => this.onKeyDown(e), early);
    on(this.target, 'keyup', (e) => this.onKeyUp(e), early);
    on(this.target, 'mousedown', (e) => this.onMouseDown(e), early);
    on(this.target, 'mouseup', (e) => this.onMouseUp(e), early);
    on(this.target, 'mousemove', (e) => this.onMouseMove(e), early);
    on(this.target, 'wheel', (e) => this.onWheel(e), active);
    on(this.target, 'contextmenu', (e) => e.preventDefault(), early);
    on(this.target, 'touchstart', (e) => this.onTouchStart(e), { capture: true, passive: true });
    on(this.target, 'touchmove', (e) => this.onTouchMove(e), active);
    on(this.target, 'touchend', (e) => this.onTouchEnd(e), early);
    on(this.target, 'touchcancel', (e) => this.onTouchEnd(e), early);
    // Not in the capture phase: that would also report every element losing focus.
    on(this.target, 'blur', (e) => {
      if (!e?.target || e.target === this.target) this.loseFocus();
    });
    on(this.target, 'focus', () => (this.blurred = false));
    on(this.target, 'gamepaddisconnected', (e) => {
      if (this.pads.has(e?.gamepad?.index)) this.removePad(e.gamepad.index);
    });
    on(this.target, 'beforeunload', (e) => this.onBeforeUnload(e));
    if (!this.doc) return;
    on(this.doc, 'pointerlockchange', () => this.onLockChange());
    on(this.doc, 'pointerlockerror', () => (this.lockPending = false));
    on(this.doc, 'visibilitychange', () => {
      if (this.doc?.visibilityState === 'hidden') this.loseFocus();
    });
  }

  private activity(source: Source): void {
    if (source === this.dev) return;
    this.dev = source;
    this.events.onDeviceChange?.(source);
  }

  device(): Source {
    return this.dev;
  }

  /** Ctrl, Cmd and Alt chords are the browser's unless the player bound that modifier. */
  private isBrowserShortcut(e: KeyboardEvent): boolean {
    if (e.metaKey) return true;
    const bound = (name: string) => ['Left', 'Right'].some((side) => this.actionMap(this.ctx, 'kbm').has(name + side));
    if (e.ctrlKey && !e.code.startsWith('Control') && !bound('Control')) return true;
    return e.altKey && !e.code.startsWith('Alt') && !bound('Alt');
  }

  /** Whether the game takes a key away from the page. Menus keep Tab and Space. */
  private claims(e: KeyboardEvent): boolean {
    const code = e.code;
    if (e.ctrlKey && UNCANCELLABLE_WITH_CTRL.has(code)) return false;
    if (this.capturing) return true;
    const bound = this.actionMap(this.ctx, 'kbm').has(code);
    if (this.ctx === 'menu') return bound && (code.startsWith('Arrow') || code === 'Enter' || code === 'NumpadEnter');
    return bound || code === 'Tab' || code === 'Space' || code.startsWith('Arrow');
  }

  private onKeyDown(e: KeyboardEvent): void {
    const code = e.code;
    if (!code) return;
    // macOS swallows other keys' releases while Command is down.
    if (code === 'MetaLeft' || code === 'MetaRight') return this.dropKeys();
    if ((code !== 'Escape' && isTextEntry(e.target)) || this.isBrowserShortcut(e)) return;
    this.blurred = false;
    if (this.claims(e)) e.preventDefault();
    if (e.repeat) {
      // Auto-repeat only moves through menus; it never re-presses anything.
      const c = this.controls.get(`kbm:${code}`);
      if (c?.down && !c.blocked) for (const a of this.actionsFor(c, this.ctx)) if (NAV_ACTIONS.has(a)) this.emit(a, c);
      return;
    }
    if (code === 'Escape') {
      if (this.now() < this.escapeMutedUntil) return;
      if (this.ctx === 'edit') this.escapedAt = this.now();
    }
    this.activity('kbm');
    const c = this.control('kbm', code);
    if (c.down) this.forget(c); // its release was lost
    this.press(c);
  }

  private onKeyUp(e: KeyboardEvent): void {
    const c = this.controls.get(`kbm:${e.code}`);
    if (!c?.down) return;
    if (this.claims(e)) e.preventDefault();
    this.release(c);
  }

  private onMouseDown(e: MouseEvent): void {
    if (this.now() - this.touchAt < EMULATED_MOUSE_MS) return;
    // Side buttons would navigate away; the middle button would start autoscroll.
    if (e.button >= 3 || (e.button === 1 && this.ctx !== 'menu')) e.preventDefault();
    if (this.capturing && isUiButton(e.target)) return; // e.g. the dialog's Cancel button
    this.activity('kbm');
    // The click that takes the pointer back never fires or places.
    if (!this.capturing && LOOK_CONTEXTS.has(this.ctx) && this.canLock() && !this.hasPointerLock()) return;
    const c = this.control('kbm', `Mouse${e.button}`);
    if (c.down) this.forget(c);
    this.press(c);
  }

  private onMouseUp(e: MouseEvent): void {
    if (e.button >= 3) e.preventDefault();
    const c = this.controls.get(`kbm:Mouse${e.button}`);
    if (c) this.release(c);
  }

  private onMouseMove(e: MouseEvent): void {
    const now = this.now();
    if (now - this.touchAt < EMULATED_MOUSE_MS) return;
    const locked = this.hasPointerLock();
    // Catch releases that happened outside the window while the pointer was free.
    if (!locked && typeof e.buttons === 'number') {
      for (const [button, bit] of MOUSE_BITS) {
        const c = this.controls.get(`kbm:Mouse${button}`);
        if (c?.down && !(e.buttons & bit)) this.release(c);
      }
    }
    const dx = e.movementX || 0;
    const dy = e.movementY || 0;
    if (!dx && !dy) return;
    // A pixel or two of jitter must not take the prompts away from a controller.
    if (now - this.jitterAt > 200) this.jitter = 0;
    this.jitterAt = now;
    this.jitter += Math.abs(dx) + Math.abs(dy);
    if (this.jitter >= 4) this.activity('kbm');
    // Chromium can report the cursor's travel to the lock point before it announces
    // the lock; only movement after `pointerlockchange` turns the camera.
    if (locked && this.locked) this.drag(clamp(dx, -MAX_MOUSE_STEP, MAX_MOUSE_STEP), clamp(dy, -MAX_MOUSE_STEP, MAX_MOUSE_STEP), MOUSE_RADIANS);
  }

  private onWheel(e: WheelEvent): void {
    // Menus and overlays keep native scrolling.
    if (!this.capturing && !LOOK_CONTEXTS.has(this.ctx)) return;
    e.preventDefault();
    if (!e.deltaY) return;
    const now = this.now();
    if (now - this.wheelAt > 200 || Math.sign(e.deltaY) !== Math.sign(this.wheelTravel)) this.wheelTravel = 0;
    this.wheelAt = now;
    this.wheelTravel += e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1);
    if (Math.abs(this.wheelTravel) < 50) return;
    const c = this.control('kbm', this.wheelTravel > 0 ? 'WheelDown' : 'WheelUp');
    this.wheelTravel = 0;
    this.activity('kbm');
    this.press(c);
    this.release(c);
  }

  private onTouchStart(e: TouchEvent): void {
    this.touchAt = this.now();
    this.activity('touch');
    const t = e.changedTouches?.[0];
    // Only drags that start on the game itself turn the camera, not on-screen buttons.
    if (t && !this.lookTouch && this.lockElement && e.target === this.lockElement) {
      this.lookTouch = { id: t.identifier, x: t.clientX, y: t.clientY };
    }
  }

  private onTouchMove(e: TouchEvent): void {
    this.touchAt = this.now();
    const look = this.lookTouch;
    if (!look) return;
    for (const t of Array.from(e.changedTouches ?? [])) {
      if (t.identifier !== look.id) continue;
      // A browser already scrolling or zooming ignores this and logs a warning if asked.
      if (e.cancelable) e.preventDefault();
      this.drag(t.clientX - look.x, t.clientY - look.y, TOUCH_RADIANS);
      look.x = t.clientX;
      look.y = t.clientY;
    }
  }

  private onTouchEnd(e: TouchEvent): void {
    this.touchAt = this.now();
    // A finger on the game never clicks: a menu may have appeared under it since it landed.
    if (this.lockElement && e.target === this.lockElement && e.cancelable) e.preventDefault();
    if (Array.from(e.changedTouches ?? []).some((t) => t.identifier === this.lookTouch?.id)) this.lookTouch = null;
  }

  virtualPress(action: InputAction): void {
    this.activity('touch');
    const c = this.control('touch', action);
    if (!c.down) this.press(c);
  }

  virtualRelease(action: InputAction): void {
    const c = this.controls.get(`touch:${action}`);
    if (c) this.release(c);
  }

  virtualStick(x: number, y: number): void {
    if (x || y) this.activity('touch');
    const k = 1 / Math.max(1, Math.hypot(x, y));
    this.touchStick = { x: x * k, y: y * k };
  }

  private dropKeys(): void {
    this.buildCancelled = true;
    // Dropped because their releases will never arrive: not a release that confirms an edit.
    if (this.selectWasHeld && this.selectSource !== 'gamepad') this.selectForced = true;
    for (const c of this.controls.values()) if (c.source !== 'gamepad') this.forget(c);
  }

  private loseFocus(): void {
    this.blurred = true;
    this.pausedAt = this.now();
    // Releases are not delivered to an unfocused page.
    this.dropKeys();
    this.releaseAll();
  }

  private onBeforeUnload(e: BeforeUnloadEvent): void {
    // A page cannot cancel Ctrl+W, so ask first mid-game if anything played there sits on Ctrl.
    const onCtrl = (context: InputContext) => {
      const keys = this.actionMap(context, 'kbm');
      return keys.has('ControlLeft') || keys.has('ControlRight');
    };
    if (this.ctx === 'menu' || !IN_MATCH.some(onCtrl)) return;
    e.preventDefault();
    e.returnValue = '';
  }

  private readKeyboardLayout(): void {
    type Keyboard = { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> };
    const keyboard = typeof navigator === 'undefined' ? undefined : (navigator as { keyboard?: Keyboard }).keyboard;
    keyboard
      ?.getLayoutMap?.()
      .then((map) => (this.keyboardLayout = map))
      .catch(() => {});
  }

  // ---------------------------------------------------------------- pointer lock

  private canLock(): boolean {
    return typeof this.lockElement?.requestPointerLock === 'function';
  }

  hasPointerLock(): boolean {
    return !!this.lockElement && this.doc?.pointerLockElement === this.lockElement;
  }

  requestPointerLock(): void {
    const el = this.lockElement;
    if (!el || !this.canLock() || this.hasPointerLock()) return;
    this.lockPending = true;
    this.cancelLock = false;
    const failed = () => (this.lockPending = false);
    const plain = () => {
      try {
        const r: unknown = el.requestPointerLock();
        if (isPromise(r)) r.catch(failed);
      } catch {
        failed();
      }
    };
    try {
      const r: unknown = el.requestPointerLock({ unadjustedMovement: true });
      // Some platforms refuse raw input: retry with acceleration.
      if (isPromise(r)) r.catch((err: unknown) => ((err as Error | null)?.name === 'NotSupportedError' ? plain() : failed()));
    } catch {
      plain();
    }
  }

  exitPointerLock(): void {
    if (this.hasPointerLock()) {
      this.expectUnlock = true;
      this.doc?.exitPointerLock?.();
    } else if (this.lockPending) this.cancelLock = true;
  }

  private onLockChange(): void {
    if (this.hasPointerLock()) {
      this.lockPending = false;
      this.locked = true;
      if (this.cancelLock) {
        this.cancelLock = false;
        this.exitPointerLock();
      }
      return;
    }
    if (!this.locked) return;
    this.locked = false;
    if (this.expectUnlock) {
      this.expectUnlock = false;
      return;
    }
    const now = this.now();
    // Browsers often swallow the Escape that freed the pointer; never act on it twice.
    this.escapeMutedUntil = now + 300;
    const inEdit = this.ctx === 'edit' && !this.blurred && (this.doc?.hasFocus?.() ?? true);
    this.releaseAll();
    if (inEdit) {
      // Escape in Edit cancels the edit instead of pausing; a click re-takes the pointer.
      this.stickyCancel = true;
    } else if (now - this.escapedAt > 500) {
      this.pausedAt = now;
      this.events.onPointerLockLost?.();
    }
  }

  // ---------------------------------------------------------------- bindings and settings

  glyph(action: InputAction, context?: BindingContext): string {
    return this.shownRow(action, context)?.glyphs[0] ?? '';
  }

  /** Whether the control `glyph` names only does this when held, not when tapped. */
  needsHold(action: InputAction, context?: BindingContext): boolean {
    return this.shownRow(action, context)?.gesture === 'hold';
  }

  /** The binding behind the prompt for an action on the device in use. */
  private shownRow(action: InputAction, context?: BindingContext): BindingRow | null {
    if (this.dev === 'touch' || (!this.construction && CONSTRUCTION_ACTIONS.has(action))) return null;
    const device = this.prefs(this.dev);
    const style = this.rowStyle();
    for (const c of context ? [context] : BINDING_CONTEXTS) {
      const row = bindingRow(this.bindings[device], device, c, action, style);
      if (row?.glyphs[0]) return row;
    }
    return null;
  }

  holdProgress(): { action: InputAction; progress: number } | null {
    const now = this.now();
    let best: { action: InputAction; progress: number } | null = null;
    for (const c of this.controls.values()) {
      const g = c.gesture;
      if (!g || g.fired || !c.down || c.blocked || now - c.since < HOLD_SHOWN_AFTER) continue;
      const progress = Math.min(1, (now - c.since) / g.holdMs);
      if (!best || progress > best.progress) best = { action: g.hold, progress };
    }
    return best;
  }

  private rowStyle(): RowStyle {
    return { padKind: this.padKind() ?? this.lastPadKind ?? 'generic', layout: this.keyboardLayout };
  }

  listBindings(device: BindDevice, context: BindingContext): BindingRow[] {
    return listBindings(this.settings, device, context, this.rowStyle());
  }

  private rebuild(): void {
    this.bindings = { kbm: effectiveBindings(this.settings, 'kbm'), gamepad: effectiveBindings(this.settings, 'gamepad') };
    this.actionMaps.clear();
  }

  applySettings(s: Settings): void {
    const relaidOut = s.controllerLayout !== this.layout;
    this.settings = s;
    this.layout = s.controllerLayout;
    this.rebuild();
    if (relaidOut) this.releaseAll();
  }

  private bindingsChanged(): void {
    this.rebuild();
    // Write only the bindings, leaving whatever else is stored untouched.
    const stored = loadSettings(this.storage);
    stored.keyBindings = this.settings.keyBindings;
    stored.padBindings = this.settings.padBindings;
    saveSettings(stored, this.storage);
    this.events.onBindingsChanged?.(this.settings);
  }

  bind(device: BindDevice, context: BindingContext, action: InputAction, code: string, options?: { append?: boolean }): RemapResult {
    const result = remapBinding(this.settings, device, context, action, code, options?.append);
    if (result.ok) this.bindingsChanged();
    return result;
  }

  capture(
    device: BindDevice,
    context: BindingContext,
    action: InputAction,
    done: (result: RemapResult) => void,
    options?: { append?: boolean },
  ): void {
    this.cancelCapture();
    if (!isRemappable(device, bindingKey(context, action))) return done({ ok: false, conflict: actionLabel(action, context) });
    this.capturing = { device, context, action, done, append: options?.append ?? false };
  }

  private captureFrom(c: Control): void {
    const capture = this.capturing!;
    // The press only binds: it must be released before it can do anything.
    c.blocked = true;
    c.latched = false;
    const cancel = (c.source === 'kbm' && c.code === 'Escape') || (c.source === 'gamepad' && c.code === String(PAD_BUTTON.options));
    if (cancel) return this.cancelCapture();
    if (c.source !== capture.device || STICK_NAV.has(c.code) || (c.source === 'gamepad' && c.code === String(PAD_BUTTON.home))) return;
    this.finishCapture(this.bind(capture.device, capture.context, capture.action, c.code, { append: capture.append }));
  }

  private finishCapture(result: RemapResult): void {
    const capture = this.capturing;
    this.capturing = null;
    capture?.done(result);
  }

  cancelCapture(): void {
    this.finishCapture({ ok: false });
  }

  resetBinding(device: BindDevice, context: BindingContext, action: InputAction): void {
    resetBinding(this.settings, device, context, action);
    this.bindingsChanged();
  }

  resetBindings(device?: BindDevice): void {
    resetBindings(this.settings, device);
    this.bindingsChanged();
  }

  dispose(): void {
    for (const off of this.disposers.splice(0)) off();
    this.capturing = null;
  }
}

/**
 * The input system. `target` is the window (or a fake one in tests); `deps`
 * injects pads, clock, lock element, document and storage.
 */
export function createInputSystem(target: Window | EventTargetLike, settings: Settings, deps: InputDeps = {}): SkybreakInput {
  return new Input(target as EventTargetLike, settings, deps);
}
