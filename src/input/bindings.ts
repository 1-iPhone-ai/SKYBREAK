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
  inventory: ['uiUp', 'uiDown', 'uiLeft', 'uiRight', 'uiAccept', 'moveItem', 'splitStack', 'dropItem', 'uiBack', 'inventory', 'map', ...DIRECTIONS, 'sprint', 'pause'],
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

/**
 * Menus, the map and the inventory take the mouse's own clicks and keep the
 * wheel for scrolling, so a binding there on either would act twice or never.
 */
function pointerOwned(key: string, code: string): boolean {
  const [context, action] = splitKey(key);
  if (context !== 'menu' && context !== 'inventory') return false;
  if (code === 'Mouse0' || code === 'Mouse2') return true;
  // Spectating looks around as play does, so the wheel reaches its actions.
  return (code === 'WheelUp' || code === 'WheelDown') && !action.startsWith('spectate') && action !== 'restart';
}

/** Why a control can never be bound (to this key, if one is given), or null when it can. */
export const reservedReason = (device: BindDevice, code: string, key?: string): string | null =>
  device === 'kbm' && key && pointerOwned(key, code) ? 'the mouse pointer' : (RESERVED[device].get(code) ?? null);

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

/** The stored overrides that can be honoured at all, in table order. */
function storedChoices(settings: Settings, device: BindDevice): Map<string, string[]> {
  const overrides = overridesOf(settings, device);
  const out = new Map<string, string[]>();
  for (const key of ALL_KEYS) {
    const raw = isRemappable(device, key) ? overrides[key] : undefined;
    if (!raw) continue;
    const codes = [...new Set(raw.map(String))].filter((c) => !reservedReason(device, c, key));
    // A choice of nothing but refused controls is no choice: the default stands.
    if (codes.length || (!raw.length && !REQUIRED.has(key))) out.set(key, codes);
  }
  return out;
}

/** Stored key -> control codes actually in force. */
export function effectiveBindings(settings: Settings, device: BindDevice): Map<string, string[]> {
  const choices = storedChoices(settings, device);
  const defaults = (key: string) => defaultCodes(device, settings.controllerLayout, key);
  for (;;) {
    const table = new Map(ALL_KEYS.map((key) => [key, defaults(key)]));
    const ignored = layOver(table, device, choices, defaults);
    if (ignored === null || !choices.delete(ignored)) return table;
  }
}

/**
 * Writes the player's choices over a layout's defaults. An action that loses
 * its default to a choice made under the other layout takes a control the
 * choice left free. Returns a choice to ignore in this layout because it would
 * leave some action with nothing, or null.
 */
function layOver(
  table: Map<string, string[]>,
  device: BindDevice,
  choices: ReadonlyMap<string, string[]>,
  defaults: (key: string) => string[],
): string | null {
  const custom = [...choices.keys()].filter((key) => defaults(key).length);
  for (const key of custom) table.set(key, [...choices.get(key)!]);
  // A choice takes its control from anything that would now clash. Defaults
  // give way first, so another layout's cannot split a tap-and-hold pair.
  for (const key of custom) {
    for (const code of table.get(key)!) {
      for (const other of conflictsFor(table, device, key, code)) {
        if (!choices.has(other) && isRemappable(device, other)) table.set(other, table.get(other)!.filter((c) => c !== code));
      }
    }
  }
  // Choices that contradict each other (an inconsistent file): earlier entries win.
  custom.forEach((key, index) => {
    for (const code of [...table.get(key)!]) {
      for (const other of conflictsFor(table, device, key, code)) {
        const otherRank = custom.indexOf(other);
        const loser = !isRemappable(device, other) || (otherRank >= 0 && otherRank < index) ? key : other;
        table.set(loser, table.get(loser)!.filter((c) => c !== code));
        if (loser === key) break;
      }
    }
  });
  for (const key of ALL_KEYS) {
    if (choices.has(key) || table.get(key)!.length || !defaults(key).length) continue;
    const free = (code: string) => !reservedReason(device, code, key) && conflictsFor(table, device, key, code).length === 0;
    // What an action no longer uses of its own default.
    const vacated = (k: string) => defaults(k).filter((c) => !table.get(k)!.includes(c));
    const rivals = [...new Set(defaults(key).flatMap((c) => conflictsFor(table, device, key, c)))];
    const handedOver = rivals.flatMap(vacated);
    // Its own control if that is free after all, else the one a rebind would have handed it.
    let spare = [...defaults(key), ...handedOver].find(free);
    // Failing that, any control the player's choices vacated.
    spare ??= custom.flatMap(vacated).find(free);
    if (spare !== undefined) table.set(key, [spare]);
    // A developer toggle goes without a control before a player's choice is set aside.
    else if (GLOBAL_KEYS.includes(key)) continue;
    else {
      // Set aside whatever of the player's sits on the handed-over control, or failing that the rival.
      const inTheWay = handedOver.flatMap((c) => conflictsFor(table, device, key, c));
      return [...inTheWay, ...rivals, ...custom].find((k) => choices.has(k)) ?? null;
    }
  }
  // Choices for actions this layout gives no control only get what nobody needs.
  for (const [key, codes] of choices) {
    if (!defaults(key).length) table.set(key, codes.filter((c) => conflictsFor(table, device, key, c).length === 0));
  }
  return null;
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

const sameCodes = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((c) => b.includes(c));

/** Rewrites the stored overrides to say what `table` says under the current layout. */
function storeBindings(settings: Settings, device: BindDevice, table: ReadonlyMap<string, readonly string[]>): void {
  for (const [key, codes] of table) {
    const isDefault = !codes.length || sameCodes(codes, defaultCodes(device, settings.controllerLayout, key));
    // Mutate in place: other holders of the settings object see the change.
    if (device === 'kbm') {
      if (isDefault) delete settings.keyBindings[key];
      else settings.keyBindings[key] = [...codes];
    } else if (isDefault) delete settings.padBindings[key];
    else settings.padBindings[key] = codes.map(Number);
  }
}

/**
 * Gives `key` the controls `next`. Whatever clashes hands those over and takes
 * whichever of `freed` fit. Returns what each of them held before.
 */
function swap(
  table: Map<string, string[]>,
  device: BindDevice,
  key: string,
  next: string[],
  freed: readonly string[],
  movable: (other: string) => boolean = () => true,
): Map<string, string[]> {
  table.set(key, next);
  const taken = new Map<string, string[]>();
  for (const code of next) {
    for (const other of conflictsFor(table, device, key, code).filter(movable)) taken.set(other, [...(taken.get(other) ?? []), code]);
  }
  const before = new Map<string, string[]>();
  for (const [other, codes] of taken) {
    before.set(other, table.get(other)!);
    let left = table.get(other)!.filter((c) => !codes.includes(c));
    table.set(other, left);
    for (const spare of freed) {
      if (!left.includes(spare) && conflictsFor(table, device, other, spare).length === 0) table.set(other, (left = [...left, spare]));
    }
  }
  return before;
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
  const reserved = reservedReason(device, code, key);
  if (reserved) return { ok: false, conflict: reserved };
  const bindings = effectiveBindings(settings, device);
  const current = bindings.get(key) ?? [];
  const next = append ? [...new Set([...current, code])] : [code];
  const clashing = conflictsFor(bindings, device, key, code);
  const fixed = clashing.find((k) => !isRemappable(device, k));
  if (fixed) return { ok: false, conflict: keyLabel(fixed) };

  const moved = swap(bindings, device, key, next, current.filter((c) => !next.includes(c)));
  const stranded = [...moved.keys()].find((k) => !bindings.get(k)!.length);
  if (stranded) return { ok: false, conflict: keyLabel(stranded) };
  storeBindings(settings, device, bindings);
  return clashing.length ? { ok: true, conflict: [...new Set(clashing.map(keyLabel))].join(', ') } : { ok: true };
}

/**
 * Restores one action's default. Whatever was swapped onto it takes the
 * controls given up, and returns to its own default when none of them fit.
 */
export function resetBinding(settings: Settings, device: BindDevice, context: BindingContext, action: InputAction): void {
  const key = bindingKey(context, action);
  if (!isRemappable(device, key)) return;
  const defaults = (k: string) => defaultCodes(device, settings.controllerLayout, k);
  // Work on what is saved, not on what the current layout makes of it.
  const choices = storedChoices(settings, device);
  const table = new Map(ALL_KEYS.map((k) => [k, choices.get(k) ?? defaults(k)]));
  // Defaults never clash with one another, so only moved actions give way.
  const moved = (k: string) => !sameCodes(table.get(k)!, defaults(k));
  const restore = (k: string, held: readonly string[]): void => {
    const home = defaults(k);
    const freed = held.filter((c) => !home.includes(c));
    for (const [other, before] of swap(table, device, k, home, freed, moved)) if (!table.get(other)!.length) restore(other, before);
  };
  const start = new Map(table);
  restore(key, effectiveBindings(settings, device).get(key)!);
  // Whatever else the swap carried off goes home once that is free: an action
  // this reset left with part of its default, or one that differs from it only
  // in controls which have now moved again.
  const givenUp = new Set([...start].flatMap(([k, codes]) => codes.filter((c) => !table.get(k)!.includes(c))));
  for (const k of ALL_KEYS) {
    const home = defaults(k);
    const codes = table.get(k)!;
    const trimmed = codes !== start.get(k) && codes.every((c) => home.includes(c));
    const carried = [...home, ...codes].every((c) => (home.includes(c) && codes.includes(c)) || givenUp.has(c));
    if ((trimmed || carried) && home.every((c) => conflictsFor(table, device, k, c).length === 0)) table.set(k, home);
  }
  storeBindings(settings, device, table);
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
