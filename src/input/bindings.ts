/**
 * Default binding tables, per-player overrides, conflict rules and the rows
 * shown by the settings screen and control diagrams.
 *
 * Codes are strings: `KeyboardEvent.code`, 'Mouse0'..'Mouse4', 'WheelUp' and
 * 'WheelDown' for keyboard and mouse; standard-mapping button indices for pads.
 * Overrides are stored in Settings under "context.action".
 */
import type { ControllerLayout, Settings } from '../app/settings';
import { keyGlyph, LEFT_STICK_GLYPH, padGlyph } from './glyphs';
import type { BindingContext, BindingRow, InputAction, InputContext, PadKind } from './types';

export type BindDevice = 'kbm' | 'gamepad';
export type BindingTable<T> = Readonly<Record<BindingContext, Readonly<Partial<Record<InputAction, readonly T[]>>>>>;

export const INPUT_CONTEXTS: readonly InputContext[] = ['combat', 'build', 'edit', 'menu', 'inventory', 'map', 'spectate', 'transport'];
export const BINDING_CONTEXTS: readonly BindingContext[] = ['combat', 'build', 'edit', 'inventory', 'menu'];

// ---------------------------------------------------------------- defaults

export const DEFAULT_KEY_BINDINGS: BindingTable<string> = {
  combat: {
    moveForward: ['KeyW'],
    moveBack: ['KeyS'],
    moveLeft: ['KeyA'],
    moveRight: ['KeyD'],
    walk: ['Backquote'], // hold; the stick walks on a pad
    sprint: ['ShiftLeft', 'ShiftRight'],
    jump: ['Space'],
    crouch: ['KeyC'], // Ctrl is optional: add it as a second binding
    aim: ['Mouse2'],
    fire: ['Mouse0'],
    reload: ['KeyR'],
    interact: ['KeyE'],
    swapShoulder: ['KeyQ'],
    nextSlot: ['WheelDown'],
    prevSlot: ['WheelUp'],
    slot1: ['Digit1'],
    slot2: ['Digit2'],
    slot3: ['Digit3'],
    slot4: ['Digit4'],
    slot5: ['Digit5'],
    melee: ['KeyV'],
    buildToggle: ['KeyF'],
    edit: ['KeyG'],
    map: ['KeyM'],
    inventory: ['Tab'],
    waypoint: ['Mouse1'],
    pause: ['Escape'],
  },
  build: {
    wall: ['KeyZ'],
    floor: ['KeyX'],
    ramp: ['KeyB'],
    roof: ['KeyT'],
    place: ['Mouse0'],
    rotate: ['KeyR'],
    repair: ['KeyH'],
    dismantle: ['KeyG'], // hold
    edit: ['KeyG'], // tap
    buildToggle: ['KeyF'],
    prevSlot: ['WheelUp'],
    nextSlot: ['WheelDown'],
    interact: ['KeyE'],
    slot1: ['Digit1'],
    slot2: ['Digit2'],
    slot3: ['Digit3'],
    slot4: ['Digit4'],
    slot5: ['Digit5'],
  },
  edit: {
    editSelect: ['Mouse0'],
    editConfirm: ['KeyG'],
    editReset: ['Mouse2'],
    editCancel: ['Escape'],
  },
  inventory: {
    uiUp: ['ArrowUp'],
    uiDown: ['ArrowDown'],
    uiLeft: ['ArrowLeft'],
    uiRight: ['ArrowRight'],
    uiAccept: ['Enter', 'NumpadEnter'],
    moveItem: ['Space'],
    splitStack: ['KeyV'],
    dropItem: ['KeyX'],
    uiTabPrev: ['KeyQ'],
    uiTabNext: ['KeyE'],
    uiBack: ['Escape'],
  },
  menu: {
    uiUp: ['ArrowUp'],
    uiDown: ['ArrowDown'],
    uiLeft: ['ArrowLeft'],
    uiRight: ['ArrowRight'],
    uiAccept: ['Enter', 'NumpadEnter'],
    uiBack: ['Escape'],
    uiTabPrev: ['KeyQ'],
    uiTabNext: ['KeyE'],
    waypoint: ['Mouse1'],
    spectatePrev: ['KeyA', 'ArrowLeft'],
    spectateNext: ['KeyD', 'ArrowRight'],
    restart: ['KeyR'],
    perfPanel: ['KeyP'],
    botDebug: ['KeyO'],
  },
};

/** Standard-mapping button indices. */
export const PAD_BUTTON = {
  cross: 0,
  circle: 1,
  square: 2,
  triangle: 3,
  l1: 4,
  r1: 5,
  l2: 6,
  r2: 7,
  create: 8,
  options: 9,
  l3: 10,
  r3: 11,
  up: 12,
  down: 13,
  left: 14,
  right: 15,
  home: 16,
} as const;

const B = PAD_BUTTON;

export const DEFAULT_PAD_BINDINGS: BindingTable<number> = {
  combat: {
    moveForward: [], // left stick
    moveBack: [],
    moveLeft: [],
    moveRight: [],
    walk: [],
    sprint: [B.l3],
    jump: [B.cross],
    crouch: [B.r3],
    aim: [B.l2],
    fire: [B.r2],
    interact: [B.square], // tap when something is highlighted
    reload: [B.square], // press, or hold near loot
    swapShoulder: [B.right],
    nextSlot: [B.r1],
    prevSlot: [B.l1],
    slot1: [],
    slot2: [],
    slot3: [],
    slot4: [],
    slot5: [],
    melee: [B.triangle],
    buildToggle: [B.circle], // tap
    edit: [B.circle], // hold
    map: [B.up],
    inventory: [B.down],
    waypoint: [B.left],
    pause: [B.options],
  },
  build: {
    wall: [B.r2],
    floor: [B.r1],
    ramp: [B.l2],
    roof: [B.l1],
    place: [], // the piece buttons place
    rotate: [B.triangle],
    repair: [B.square],
    dismantle: [B.down], // hold
    edit: [B.circle], // hold
    buildToggle: [B.circle], // tap
    prevSlot: [],
    nextSlot: [],
    interact: [],
    slot1: [],
    slot2: [],
    slot3: [],
    slot4: [],
    slot5: [],
  },
  edit: {
    editSelect: [B.r2],
    editConfirm: [B.circle],
    editReset: [B.l2],
    editCancel: [B.triangle],
  },
  inventory: {
    uiUp: [B.up],
    uiDown: [B.down],
    uiLeft: [B.left],
    uiRight: [B.right],
    uiAccept: [],
    moveItem: [B.cross],
    splitStack: [B.triangle],
    dropItem: [B.square],
    uiTabPrev: [B.l1],
    uiTabNext: [B.r1],
    uiBack: [B.circle],
  },
  menu: {
    uiUp: [B.up],
    uiDown: [B.down],
    uiLeft: [B.left],
    uiRight: [B.right],
    uiAccept: [B.cross],
    uiBack: [B.circle],
    uiTabPrev: [B.l1],
    uiTabNext: [B.r1],
    waypoint: [B.square],
    spectatePrev: [B.l1],
    spectateNext: [B.r1],
    restart: [B.triangle],
    perfPanel: [],
    botDebug: [],
  },
};

/**
 * Alternate controller layout: a dedicated edit button, Circle toggles building
 * on press, L1/R1 choose (and preview) the piece and R2 places it.
 */
export const ALTERNATE_PAD_BINDINGS: BindingTable<number> = {
  ...DEFAULT_PAD_BINDINGS,
  combat: { ...DEFAULT_PAD_BINDINGS.combat, edit: [B.left], waypoint: [B.create] },
  build: {
    ...DEFAULT_PAD_BINDINGS.build,
    wall: [],
    floor: [],
    ramp: [],
    roof: [],
    place: [B.r2],
    prevSlot: [B.l1],
    nextSlot: [B.r1],
    edit: [B.left],
  },
  edit: { ...DEFAULT_PAD_BINDINGS.edit, editConfirm: [B.circle, B.left] },
};

// ---------------------------------------------------------------- actions

const DIRECTIONS: readonly InputAction[] = ['moveForward', 'moveBack', 'moveLeft', 'moveRight', 'walk'];
const MOVE: readonly InputAction[] = [...DIRECTIONS, 'sprint', 'jump', 'crouch'];
const SLOTS: readonly InputAction[] = ['slot1', 'slot2', 'slot3', 'slot4', 'slot5'];
const UI_NAV: readonly InputAction[] = ['uiUp', 'uiDown', 'uiLeft', 'uiRight', 'uiAccept', 'uiBack', 'uiTabPrev', 'uiTabNext'];

/** Movement carries on uninterrupted between combat, Build and Edit. */
export const MOVEMENT_ACTIONS: ReadonlySet<InputAction> = new Set(MOVE);

/** Unavailable (and hidden from prompts) under Zero Build. */
export const CONSTRUCTION_ACTIONS: ReadonlySet<InputAction> = new Set<InputAction>([
  'buildToggle',
  'wall',
  'floor',
  'ramp',
  'roof',
  'place',
  'rotate',
  'repair',
  'dismantle',
  'edit',
  'editSelect',
  'editConfirm',
  'editReset',
  'editCancel',
]);

/** Rows of each action map, in display order. */
export const CONTEXT_ACTIONS: Readonly<Record<BindingContext, readonly InputAction[]>> = {
  combat: [...MOVE, 'aim', 'fire', 'reload', 'interact', 'swapShoulder', 'nextSlot', 'prevSlot', ...SLOTS, 'melee', 'buildToggle', 'edit', 'map', 'inventory', 'waypoint', 'pause'],
  build: [...MOVE, 'wall', 'floor', 'ramp', 'roof', 'place', 'rotate', 'repair', 'dismantle', 'edit', 'buildToggle', 'prevSlot', 'nextSlot', 'swapShoulder', 'interact', ...SLOTS, 'map', 'inventory', 'waypoint', 'pause'],
  edit: [...MOVE, 'editSelect', 'editConfirm', 'editReset', 'editCancel', 'swapShoulder', 'pause'],
  inventory: ['uiUp', 'uiDown', 'uiLeft', 'uiRight', 'uiAccept', 'moveItem', 'splitStack', 'dropItem', 'uiTabPrev', 'uiTabNext', 'uiBack', 'inventory', 'map', ...DIRECTIONS, 'sprint', 'pause'],
  menu: [...UI_NAV, 'waypoint', 'spectatePrev', 'spectateNext', 'restart', 'perfPanel', 'botDebug', 'pause'],
};

const LABELS: Readonly<Record<InputAction, string>> = {
  moveForward: 'Move forward',
  moveBack: 'Move back',
  moveLeft: 'Move left',
  moveRight: 'Move right',
  walk: 'Walk',
  sprint: 'Sprint',
  jump: 'Jump / mantle',
  crouch: 'Crouch / slide',
  aim: 'Aim',
  fire: 'Fire / use item',
  swapShoulder: 'Swap shoulder',
  interact: 'Interact',
  reload: 'Reload',
  slot1: 'Slot 1',
  slot2: 'Slot 2',
  slot3: 'Slot 3',
  slot4: 'Slot 4',
  slot5: 'Slot 5',
  nextSlot: 'Next item',
  prevSlot: 'Previous item',
  melee: 'Melee',
  map: 'Map',
  inventory: 'Inventory',
  waypoint: 'Waypoint',
  pause: 'Pause / resume',
  buildToggle: 'Build mode',
  wall: 'Wall',
  floor: 'Floor',
  ramp: 'Ramp',
  roof: 'Roof',
  place: 'Place piece',
  rotate: 'Rotate piece',
  repair: 'Repair',
  dismantle: 'Dismantle',
  edit: 'Edit piece',
  editSelect: 'Select tiles',
  editConfirm: 'Confirm edit',
  editReset: 'Reset edit',
  editCancel: 'Cancel edit',
  dropItem: 'Drop item',
  splitStack: 'Split stack',
  moveItem: 'Move item',
  spectateNext: 'Watch next',
  spectatePrev: 'Watch previous',
  restart: 'Play again',
  uiAccept: 'Select',
  uiBack: 'Back / close',
  uiUp: 'Up',
  uiDown: 'Down',
  uiLeft: 'Left',
  uiRight: 'Right',
  uiTabPrev: 'Previous tab',
  uiTabNext: 'Next tab',
  perfPanel: 'Performance panel',
  botDebug: 'Bot debug view',
};

const CONTEXT_LABELS: Partial<Record<BindingContext, Partial<Record<InputAction, string>>>> = {
  combat: {
    moveForward: 'Move forward / dive (look down)',
    moveBack: 'Move back / brake glide',
    jump: 'Jump, mantle, leave ship, wingsuit',
    buildToggle: 'Enter Build',
  },
  build: { buildToggle: 'Exit Build', nextSlot: 'Next piece', prevSlot: 'Previous piece' },
  inventory: { inventory: 'Close inventory', map: 'Open map' },
  menu: { waypoint: 'Waypoint (map screen)', pause: 'Pause / resume' },
};

export const actionLabel = (action: InputAction, context?: BindingContext): string =>
  (context && CONTEXT_LABELS[context]?.[action]) ?? LABELS[action];

// ---------------------------------------------------------------- where bindings live and apply

/** Movement and a few screen actions are stored once, in the combat map. */
export function homeContext(context: BindingContext, action: InputAction): BindingContext {
  if (action === 'pause') return 'combat';
  if (action === 'perfPanel' || action === 'botDebug') return 'menu';
  const shared =
    (MOVEMENT_ACTIONS.has(action) && context !== 'menu') ||
    (action === 'swapShoulder' && (context === 'build' || context === 'edit')) ||
    ((action === 'map' || action === 'inventory') && (context === 'build' || context === 'inventory')) ||
    (action === 'waypoint' && context === 'build');
  return shared ? 'combat' : context;
}

export const bindingKey = (context: BindingContext, action: InputAction): string => `${homeContext(context, action)}.${action}`;

export function splitKey(key: string): [BindingContext, InputAction] {
  const dot = key.indexOf('.');
  return [key.slice(0, dot) as BindingContext, key.slice(dot + 1) as InputAction];
}

const keyLabel = (key: string): string => {
  const [context, action] = splitKey(key);
  return actionLabel(action, context);
};

/** Every distinct stored binding. */
export const ALL_KEYS: readonly string[] = [...new Set(BINDING_CONTEXTS.flatMap((c) => CONTEXT_ACTIONS[c].map((a) => bindingKey(c, a))))];

const GLOBAL_KEYS = ['menu.perfPanel', 'menu.botDebug'];
const liveCache = new Map<string, readonly string[]>();

/** Stored bindings that are live while `ctx` owns the input. */
export function liveKeys(ctx: InputContext, device: BindDevice): readonly string[] {
  const id = `${ctx}|${device}`;
  let keys = liveCache.get(id);
  if (!keys) liveCache.set(id, (keys = [...new Set([...contextKeys(ctx, device), ...GLOBAL_KEYS])]));
  return keys;
}

function contextKeys(ctx: InputContext, device: BindDevice): string[] {
  const kbm = device === 'kbm';
  const keys = (context: BindingContext, actions: readonly InputAction[]) => actions.map((a) => bindingKey(context, a));
  switch (ctx) {
    case 'combat':
    case 'transport':
      return keys('combat', CONTEXT_ACTIONS.combat);
    case 'build':
      return keys('build', CONTEXT_ACTIONS.build);
    case 'edit':
      // On a keyboard Escape cancels the edit instead of pausing.
      return keys('edit', CONTEXT_ACTIONS.edit.filter((a) => a !== 'pause' || !kbm));
    case 'inventory':
      return keys(
        'inventory',
        CONTEXT_ACTIONS.inventory.filter((a) => (kbm ? a !== 'pause' : !MOVEMENT_ACTIONS.has(a) && a !== 'map' && a !== 'inventory')),
      );
    case 'map':
      return [
        ...keys('menu', [...UI_NAV, 'waypoint']),
        ...(kbm ? keys('inventory', [...DIRECTIONS, 'sprint', 'inventory', 'map']) : ['combat.pause']),
      ];
    case 'menu':
      return [...keys('menu', [...UI_NAV, 'restart']), ...(kbm ? [] : ['combat.pause'])];
    case 'spectate':
      return ['menu.spectatePrev', 'menu.spectateNext', 'menu.restart', ...(kbm ? [] : ['menu.uiBack']), 'combat.map', 'combat.pause'];
  }
}

// ---------------------------------------------------------------- tap / hold

/** How one physical control resolves when a context gives it several actions. */
export interface GesturePlan {
  tap: InputAction | null;
  hold: InputAction;
}

export const HOLD_TIMES: Readonly<Partial<Record<InputAction, { holdMs: number; tapMaxMs: number }>>> = {
  reload: { holdMs: 350, tapMaxMs: 350 },
  edit: { holdMs: 250, tapMaxMs: 250 },
  // Destructive: a longer hold, and a half-hearted hold does nothing at all.
  dismantle: { holdMs: 600, tapMaxMs: 300 },
};

/** Null when every action on the control simply fires on press. */
export function gesturePlan(actions: readonly InputAction[]): GesturePlan | null {
  if (actions.includes('dismantle')) return { hold: 'dismantle', tap: actions.find((a) => a !== 'dismantle') ?? null };
  if (actions.includes('edit') && actions.includes('buildToggle')) return { tap: 'buildToggle', hold: 'edit' };
  if (actions.includes('interact') && actions.includes('reload')) return { tap: 'interact', hold: 'reload' };
  return null;
}

/** Pairs allowed to share a control, resolved as a tap and a hold. */
const SHARABLE: ReadonlyArray<readonly [string, string]> = [
  ['combat.interact', 'combat.reload'],
  ['combat.buildToggle', 'combat.edit'],
  ['build.buildToggle', 'build.edit'],
  ['build.edit', 'build.dismantle'],
  ['build.buildToggle', 'build.dismantle'],
  ['combat.inventory', 'build.dismantle'],
];

export const canShare = (a: string, b: string): boolean => SHARABLE.some(([x, y]) => (x === a && y === b) || (x === b && y === a));

// ---------------------------------------------------------------- overrides and conflicts

/** Bindings the player cannot move (reserved for cancel, back and pause, or the sticks). */
const FIXED: Readonly<Record<BindDevice, ReadonlySet<string>>> = {
  kbm: new Set(['combat.pause', 'edit.editCancel', 'menu.uiBack', 'inventory.uiBack']),
  gamepad: new Set(['combat.pause', 'combat.moveForward', 'combat.moveBack', 'combat.moveLeft', 'combat.moveRight']),
};

export const isRemappable = (device: BindDevice, key: string): boolean => !FIXED[device].has(key);

/** Actions that must always keep a control, so menus and edits stay usable. */
const REQUIRED: ReadonlySet<string> = new Set([
  'menu.uiUp',
  'menu.uiDown',
  'menu.uiLeft',
  'menu.uiRight',
  'menu.uiAccept',
  'menu.uiBack',
  'inventory.uiBack',
  'edit.editSelect',
  'edit.editConfirm',
  'edit.editCancel',
  'combat.pause',
]);

const BROWSER_KEYS = ['MetaLeft', 'MetaRight', 'OSLeft', 'OSRight', 'ContextMenu', 'PrintScreen', 'F1', 'F3', 'F5', 'F6', 'F7', 'F10', 'F11', 'F12'];
const RESERVED: Readonly<Record<BindDevice, ReadonlyMap<string, string>>> = {
  kbm: new Map([['Escape', 'cancel / back'], ['CapsLock', 'the system'], ...BROWSER_KEYS.map((k): [string, string] => [k, 'the browser'])]),
  gamepad: new Map([
    [String(B.options), 'pause'],
    [String(B.home), 'the system'],
  ]),
};

/** Why a control can never be bound, or null when it can. */
export const reservedReason = (device: BindDevice, code: string): string | null => RESERVED[device].get(code) ?? null;

function padTable(layout: ControllerLayout): BindingTable<number> {
  return layout === 'alternate' ? ALTERNATE_PAD_BINDINGS : DEFAULT_PAD_BINDINGS;
}

export function defaultCodes(device: BindDevice, layout: ControllerLayout, key: string): string[] {
  const [context, action] = splitKey(key);
  if (device === 'kbm') return [...(DEFAULT_KEY_BINDINGS[context][action] ?? [])];
  return (padTable(layout)[context][action] ?? []).map(String);
}

const overridesOf = (settings: Settings, device: BindDevice): Record<string, ReadonlyArray<string | number>> =>
  device === 'kbm' ? settings.keyBindings : settings.padBindings;

/** Stored key -> control codes actually in force. */
export function effectiveBindings(settings: Settings, device: BindDevice): Map<string, string[]> {
  const overrides = overridesOf(settings, device);
  const out = new Map<string, string[]>();
  const custom: string[] = [];
  for (const key of ALL_KEYS) {
    const raw = isRemappable(device, key) ? overrides[key] : undefined;
    if (raw) {
      const codes = [...new Set(raw.map(String))].filter((c) => !reservedReason(device, c));
      if (codes.length || !REQUIRED.has(key)) {
        out.set(key, codes);
        custom.push(key);
        continue;
      }
    }
    out.set(key, defaultCodes(device, settings.controllerLayout, key));
  }
  // A player's own choice takes its control from anything that would now clash
  // (another layout's default, or an inconsistent file): earlier entries win.
  custom.forEach((key, index) => {
    for (const code of [...out.get(key)!]) {
      for (const other of conflictsFor(out, device, key, code)) {
        const otherRank = custom.indexOf(other);
        const loser = !isRemappable(device, other) || (otherRank >= 0 && otherRank < index) ? key : other;
        out.set(loser, out.get(loser)!.filter((c) => c !== code));
        if (loser === key) break;
      }
    }
  });
  return out;
}

/** Bindings that cannot share `code` with `key` in some context where `key` is live. */
export function conflictsFor(bindings: ReadonlyMap<string, readonly string[]>, device: BindDevice, key: string, code: string): string[] {
  const found = new Set<string>();
  for (const ctx of INPUT_CONTEXTS) {
    const live = liveKeys(ctx, device);
    if (!live.includes(key)) continue;
    const others = live.filter((k) => k !== key && bindings.get(k)?.includes(code));
    // Only a tap and a hold may share a control; three actions would be ambiguous.
    for (const other of others) if (others.length > 1 || !canShare(key, other)) found.add(other);
  }
  return [...found];
}

const clashes = (device: BindDevice, a: string, b: string): boolean =>
  !canShare(a, b) && INPUT_CONTEXTS.some((ctx) => liveKeys(ctx, device).includes(a) && liveKeys(ctx, device).includes(b));

function storeBinding(settings: Settings, device: BindDevice, key: string, codes: readonly string[]): void {
  const defaults = defaultCodes(device, settings.controllerLayout, key);
  const isDefault = codes.length === defaults.length && codes.every((c) => defaults.includes(c));
  // Mutate in place: other holders of the settings object see the change.
  if (device === 'kbm') {
    if (isDefault) delete settings.keyBindings[key];
    else settings.keyBindings[key] = [...codes];
  } else if (isDefault) delete settings.padBindings[key];
  else settings.padBindings[key] = codes.map(Number);
}

export interface RemapResult {
  ok: boolean;
  /** Label(s) of the actions that were swapped, or that caused the refusal. */
  conflict?: string;
}

/**
 * Binds `code` to an action. Clashing actions take over the control(s) the
 * action gives up; if one of them would be left with nothing, nothing changes.
 */
export function remapBinding(settings: Settings, device: BindDevice, context: BindingContext, action: InputAction, code: string, append = false): RemapResult {
  const key = bindingKey(context, action);
  if (!isRemappable(device, key)) return { ok: false, conflict: keyLabel(key) };
  const reserved = reservedReason(device, code);
  if (reserved) return { ok: false, conflict: reserved };
  const bindings = effectiveBindings(settings, device);
  const current = bindings.get(key) ?? [];
  const next = append ? [...new Set([...current, code])] : [code];
  const clashing = conflictsFor(bindings, device, key, code);
  const fixed = clashing.find((k) => !isRemappable(device, k));
  if (fixed) return { ok: false, conflict: keyLabel(fixed) };

  const freed = current.filter((c) => !next.includes(c));
  const trial = new Map(bindings).set(key, next);
  for (const other of clashing) {
    let codes = trial.get(other)!.filter((c) => c !== code);
    trial.set(other, codes);
    for (const spare of freed) {
      if (!codes.includes(spare) && conflictsFor(trial, device, other, spare).length === 0) {
        codes = [...codes, spare];
        trial.set(other, codes);
      }
    }
    if (codes.length === 0) return { ok: false, conflict: keyLabel(other) };
  }
  for (const k of [key, ...clashing]) storeBinding(settings, device, k, trial.get(k)!);
  return clashing.length ? { ok: true, conflict: [...new Set(clashing.map(keyLabel))].join(', ') } : { ok: true };
}

/** Restores one action's default, taking it back from whoever it was swapped with. */
export function resetBinding(settings: Settings, device: BindDevice, context: BindingContext, action: InputAction): void {
  const key = bindingKey(context, action);
  if (!isRemappable(device, key)) return;
  const overrides = overridesOf(settings, device);
  const previous = effectiveBindings(settings, device).get(key) ?? [];
  delete overrides[key];
  const defaults = defaultCodes(device, settings.controllerLayout, key);
  for (const other of Object.keys(overrides)) {
    const held = (overrides[other] ?? []).map(String);
    const taken = held.filter((c) => defaults.includes(c) && clashes(device, key, other));
    if (taken.length === 0) continue;
    let codes = held.filter((c) => !taken.includes(c));
    const trial = effectiveBindings(settings, device).set(key, defaults).set(other, codes);
    for (const spare of previous) {
      if (!defaults.includes(spare) && !codes.includes(spare) && conflictsFor(trial, device, other, spare).length === 0) {
        codes = [...codes, spare];
        trial.set(other, codes);
      }
    }
    if (codes.length) storeBinding(settings, device, other, codes);
    else delete overrides[other];
  }
}

export function resetBindings(settings: Settings, device?: BindDevice): void {
  if (device !== 'gamepad') for (const key of Object.keys(settings.keyBindings)) delete settings.keyBindings[key];
  if (device !== 'kbm') for (const key of Object.keys(settings.padBindings)) delete settings.padBindings[key];
}

// ---------------------------------------------------------------- rows

export interface RowStyle {
  padKind?: PadKind;
  /** Printed characters for layout-dependent keys. */
  layout?: ReadonlyMap<string, string> | null;
}

function relevant(device: BindDevice, context: BindingContext, action: InputAction): boolean {
  if (device === 'kbm') return !(context === 'edit' && action === 'pause');
  return !(context === 'inventory' && (MOVEMENT_ACTIONS.has(action) || action === 'map' || action === 'inventory'));
}

function gestureFor(bindings: ReadonlyMap<string, readonly string[]>, device: BindDevice, context: BindingContext, action: InputAction, codes: readonly string[]): string {
  if (action === 'dismantle') return 'hold';
  const key = bindingKey(context, action);
  const actions = liveKeys(context, device)
    .filter((k) => k === key || bindings.get(k)?.some((c) => codes.includes(c)))
    .map((k) => splitKey(k)[1]);
  const plan = gesturePlan(actions);
  if (plan?.hold === action) return 'hold';
  if (plan?.tap === action) return 'tap';
  return 'press';
}

/** The row for one action of one action map, using already-resolved bindings. */
export function bindingRow(
  bindings: ReadonlyMap<string, readonly string[]>,
  device: BindDevice,
  context: BindingContext,
  action: InputAction,
  style: RowStyle = {},
): BindingRow | null {
  if (!CONTEXT_ACTIONS[context].includes(action) || !relevant(device, context, action)) return null;
  const key = bindingKey(context, action);
  const codes = [...(bindings.get(key) ?? [])];
  const kind = style.padKind ?? 'generic';
  const glyphOf = (code: string) => (device === 'kbm' ? keyGlyph(code, style.layout) : padGlyph(Number(code), kind));
  let glyphs = codes.map(glyphOf);
  let gesture = codes.length ? gestureFor(bindings, device, context, action, codes) : action === 'dismantle' ? 'hold' : 'press';
  if (device === 'gamepad' && codes.length === 0 && DIRECTIONS.includes(action)) {
    glyphs = [LEFT_STICK_GLYPH];
    gesture = 'tilt';
  }
  if (device === 'gamepad' && action === 'place' && codes.length === 0) {
    glyphs = (['wall', 'floor', 'ramp', 'roof'] as const).flatMap((p) => (bindings.get(`build.${p}`) ?? []).map(glyphOf));
  }
  return { action, label: actionLabel(action, context), codes, glyphs: [...new Set(glyphs)], gesture, remappable: isRemappable(device, key) };
}

/** The action map a settings screen or control diagram shows for one device and context. */
export function listBindings(settings: Settings, device: BindDevice, context: BindingContext, style: RowStyle = {}): BindingRow[] {
  const bindings = effectiveBindings(settings, device);
  return CONTEXT_ACTIONS[context].flatMap((action) => bindingRow(bindings, device, context, action, style) ?? []);
}
