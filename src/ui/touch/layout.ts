/**
 * Which on-screen controls are offered and where they sit: defaults anchored to
 * the screen edges for a phone held sideways, overridden by the player's saved
 * placements. No DOM, so it runs under Node in tests.
 */
import type { Settings, TouchControlPlacement } from '../../app/settings';
import type { InputAction } from '../../input/types';
import { clamp } from '../../shared/math';
import type { ActorMode, MoveState, Ruleset } from '../../sim/types';

/** The movement stick, or a button named after the action it presses. */
export type TouchId =
  | 'stick'
  | Extract<
      InputAction,
      | 'fire' | 'aim' | 'jump' | 'crouch' | 'sprint' | 'reload' | 'interact' | 'melee' | 'swapShoulder' | 'prevSlot' | 'nextSlot'
      | 'buildToggle' | 'edit' | 'place' | 'wall' | 'floor' | 'ramp' | 'roof' | 'rotate' | 'repair' | 'dismantle'
      | 'editSelect' | 'editConfirm' | 'editReset' | 'editCancel' | 'pause' | 'map' | 'inventory'
    >;

/**
 * What a finger does on a control. `drag` is held and the same finger turns the
 * camera; `tap` acts on lifting, so the screen it opens is not clicked as well.
 */
export type PressKind = 'hold' | 'drag' | 'toggle' | 'tap';

/** The screen being laid out: CSS pixels, and the HUD em. */
export interface TouchArea {
  width: number;
  height: number;
  unit: number;
}

/** Centre in pixels for a layout unit `t`. */
type Anchor = (area: TouchArea, t: number) => [number, number];

const fromRight = (dx: number, dy: number): Anchor => (a, t) => [a.width - dx * t, a.height - dy * t];
const fromLeft = (dx: number, dy: number): Anchor => (a, t) => [dx * t, a.height - dy * t];
/** A column of menu buttons beside the minimap (on touch: 9em wide, 1em in from the edge). */
const byMinimap = (row: number): Anchor => (a, t) => [10 * a.unit + 0.55 * t, (0.55 + row) * t];
/** Either side of the hotbar. */
const byHotbar = (side: 1 | -1): Anchor => (a, t) => [a.width / 2 + side * (15.5 * a.unit + 0.5 * t), a.height - 0.6 * t];

export interface TouchControlSpec {
  name: string;
  press: PressKind;
  /** Diameter in layout units. */
  size: number;
  at: Anchor;
}

const control = (name: string, size: number, at: Anchor, press: PressKind = 'hold'): TouchControlSpec => ({ name, size, at, press });
/** The right thumb's main button: fire, place or select. */
const trigger = (name: string): TouchControlSpec => control(name, 1.4, fromRight(1.9, 2), 'drag');

export const TOUCH_CONTROLS: Readonly<Record<TouchId, TouchControlSpec>> = {
  stick: control('Move', 2.4, fromLeft(2.15, 2.15)),
  sprint: control('Sprint', 0.95, fromLeft(4.05, 2.9)),
  swapShoulder: control('Swap shoulder', 0.75, fromLeft(3.95, 1.5)),

  fire: trigger('Fire'),
  place: trigger('Place'),
  editSelect: trigger('Select'),
  jump: control('Jump', 1.05, fromRight(0.75, 2.95)),
  crouch: control('Crouch', 1, fromRight(0.75, 1)),
  aim: control('Aim', 1, fromRight(1.9, 3.55), 'toggle'),
  rotate: control('Rotate', 1, fromRight(1.9, 3.55)),
  editReset: control('Reset', 1, fromRight(1.9, 3.55)),
  buildToggle: control('Build', 0.95, fromRight(0.75, 4.3)),
  edit: control('Edit', 0.9, fromRight(1.9, 5)),
  interact: control('Use', 1.1, fromRight(3.35, 5.25)),
  reload: control('Reload', 0.9, fromRight(3.35, 2.75)),
  melee: control('Pick', 0.9, fromRight(3.35, 4.05)),
  wall: control('Wall', 1.05, fromRight(4.55, 2.75)),
  floor: control('Floor', 1.05, fromRight(3.35, 2.75)),
  ramp: control('Ramp', 1.05, fromRight(4.55, 1.45)),
  roof: control('Roof', 1.05, fromRight(3.35, 1.45)),
  repair: control('Repair', 0.95, fromRight(3.35, 4.05)),
  dismantle: control('Remove', 0.95, fromRight(4.55, 4.05)),
  editCancel: control('Cancel', 1.05, fromRight(3.35, 2.75)),
  editConfirm: control('Confirm', 1.1, fromRight(3.35, 1.45)),

  prevSlot: control('Previous item', 0.8, byHotbar(-1)),
  nextSlot: control('Next item', 0.8, byHotbar(1)),
  pause: control('Pause', 0.8, byMinimap(0), 'tap'),
  map: control('Map', 0.8, byMinimap(1), 'tap'),
  inventory: control('Bag', 0.8, byMinimap(2), 'tap'),
};

export const TOUCH_IDS = Object.keys(TOUCH_CONTROLS) as TouchId[];

// ---------------------------------------------------------------- what is offered

export interface TouchSituation {
  spectating: boolean;
  alive: boolean;
  mode: ActorMode;
  move: MoveState;
  ruleset: Ruleset;
  item: 'weapon' | 'consumable' | 'empty';
  /** Something in reach that interacting would act on. */
  interaction: boolean;
  /** Aboard the ship with the drop door open. */
  canDrop: boolean;
  /** An own piece under the crosshair, close enough to edit. */
  canEdit: boolean;
}

/** Only the controls whose action does something right now. */
export function visibleControls(s: TouchSituation): TouchId[] {
  if (s.spectating) return ['pause', 'map'];
  // Practice leaves the HUD up while waiting to respawn.
  if (!s.alive) return ['pause'];
  if (s.move === 'transport') return [...(s.canDrop ? (['jump'] as const) : []), 'pause', 'map'];
  if (s.move === 'freefall') return ['stick', 'jump', 'pause', 'map'];
  if (s.move === 'glide') return ['stick', 'pause', 'map'];
  const swimming = s.move === 'swim';
  const ids: TouchId[] = ['stick', 'jump', 'swapShoulder', 'pause'];
  if (!swimming) ids.push('crouch', 'sprint');
  if (s.mode === 'edit') return [...ids, 'editSelect', 'editConfirm', 'editReset', 'editCancel'];
  ids.push('map', 'inventory');
  if (s.interaction) ids.push('interact');
  if (s.ruleset === 'build') ids.push('buildToggle', ...(s.canEdit ? (['edit'] as const) : []));
  if (s.mode === 'build') return [...ids, 'place', 'wall', 'floor', 'ramp', 'roof', 'rotate', 'repair', 'dismantle'];
  ids.push('prevSlot', 'nextSlot');
  if (swimming) return ids;
  ids.push('melee');
  if (s.item !== 'empty') ids.push('fire');
  if (s.item === 'weapon') ids.push('aim', 'reload');
  return ids;
}

/** Everything that can be offered in one mode: the layers of the layout editor. */
export function controlsInMode(mode: ActorMode): TouchId[] {
  return visibleControls({
    spectating: false,
    alive: true,
    mode,
    move: 'ground',
    ruleset: 'build',
    item: 'weapon',
    interaction: true,
    canDrop: false,
    canEdit: true,
  });
}

// ---------------------------------------------------------------- placement

/** Smallest diameter a control may shrink to and still be hit. */
const MIN_SIZE = 32;

/** The layout unit: about a thumb, growing with the screen up to tablet size. */
export const touchUnit = (area: TouchArea): number => clamp(Math.min(area.width, area.height) * 0.135, 44, 72);

export interface Placed {
  /** Centre in pixels. */
  x: number;
  y: number;
  /** Diameter in pixels. */
  size: number;
  /** The player's size multiplier. */
  scale: number;
}

/** Where a control sits: the saved placement, else the default; always fully on screen. */
export function placeControl(id: TouchId, saved: Settings['touchLayout'], area: TouchArea): Placed {
  const spec = TOUCH_CONTROLS[id];
  const own = saved[id];
  const t = touchUnit(area);
  const scale = own?.scale ?? 1;
  const size = Math.max(MIN_SIZE, spec.size * t * scale);
  const [x, y] = own ? [own.x * area.width, own.y * area.height] : spec.at(area, t);
  return { ...keepInside(x, y, size, area), size, scale };
}

/** The centre nearest (x, y) at which a control of this size stays on screen. */
export function keepInside(x: number, y: number, size: number, area: TouchArea): { x: number; y: number } {
  return { x: clamp(x, size / 2, area.width - size / 2), y: clamp(y, size / 2, area.height - size / 2) };
}

/** A pixel placement in the screen fractions the settings store. */
export const toPlacement = (x: number, y: number, scale: number, area: TouchArea): TouchControlPlacement => ({
  x: x / area.width,
  y: y / area.height,
  scale,
});
