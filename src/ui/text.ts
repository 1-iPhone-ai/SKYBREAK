/** Player-facing names and short descriptions (pure data; no DOM). */
import type { InputAction } from '../input/types';
import { AMMO_NAMES } from '../sim/combat/inventory';
import { CONSUMABLES, MELEE, RARITY, WEAPONS } from '../sim/tuning';
import type { ConsumableId, DamageCause, ItemStack, PieceType, WeaponId } from '../sim/types';

export { itemName } from '../sim/combat/inventory';

export const PIECE_NAME: Record<PieceType, string> = { wall: 'Wall', floor: 'Floor', ramp: 'Ramp', roof: 'Roof' };

export const WEAPON_ROLE: Record<WeaponId, string> = {
  carbine: 'Steady automatic fire for mid range.',
  scattergun: 'Brutal up close; weak past a few metres.',
  longrifle: 'One precise, heavy shot. Slow to cycle and reload.',
};

export const CONSUMABLE_ROLE: Record<ConsumableId, string> = {
  mend: `Restores ${CONSUMABLES.mend.amount} health.`,
  cell: `Restores ${CONSUMABLES.cell.amount} armor.`,
};

/** Stat lines shown in the inventory overlay. */
export function itemDetails(item: ItemStack): string[] {
  if (item.kind === 'consumable') {
    const c = CONSUMABLES[item.id];
    return [CONSUMABLE_ROLE[item.id], `${c.useTime.toFixed(1)} s to use · holds up to ${c.maxStack}`];
  }
  const w = WEAPONS[item.id];
  const r = RARITY[item.rarity];
  const dmg = Math.round(w.damage * r.damageScale);
  const reload = w.reload * r.reloadScale;
  return [
    WEAPON_ROLE[item.id],
    `${w.pellets > 1 ? `${w.pellets} × ${dmg}` : dmg} damage · ${w.headshot}× headshot`,
    `${w.magazine} rounds · ${reload.toFixed(1)} s reload · ${AMMO_NAMES[w.ammo].toLowerCase()}`,
  ];
}

export function causeText(cause: DamageCause, weapon: WeaponId | null): string {
  switch (cause) {
    case 'weapon':
      return weapon ? WEAPONS[weapon].name : 'gunfire';
    case 'melee':
      return MELEE.name;
    case 'storm':
      return 'the storm';
    case 'fall':
      return 'a fall';
    case 'crush':
      return 'the collapse';
  }
}

const ACTION_NAMES: Partial<Record<InputAction, string>> = {
  moveForward: 'Move forward',
  moveBack: 'Move back',
  moveLeft: 'Strafe left',
  moveRight: 'Strafe right',
  walk: 'Walk',
  sprint: 'Sprint',
  jump: 'Jump',
  crouch: 'Crouch / slide',
  aim: 'Aim',
  fire: 'Fire / use',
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
  melee: 'Rigger Pick',
  map: 'Map',
  inventory: 'Inventory',
  waypoint: 'Waypoint',
  pause: 'Pause',
  buildToggle: 'Build mode',
  wall: 'Wall',
  floor: 'Floor',
  ramp: 'Ramp',
  roof: 'Roof',
  place: 'Place piece',
  rotate: 'Rotate',
  repair: 'Repair',
  dismantle: 'Dismantle',
  edit: 'Edit piece',
  editSelect: 'Select tiles',
  editConfirm: 'Confirm edit',
  editReset: 'Reset edit',
  editCancel: 'Cancel edit',
  dropItem: 'Drop',
  splitStack: 'Split',
  moveItem: 'Move',
  spectateNext: 'Next player',
  spectatePrev: 'Previous player',
  restart: 'Restart',
  uiAccept: 'Select',
  uiBack: 'Back',
  uiUp: 'Up',
  uiDown: 'Down',
  uiLeft: 'Left',
  uiRight: 'Right',
  uiTabPrev: 'Previous tab',
  uiTabNext: 'Next tab',
  perfPanel: 'Performance',
  botDebug: 'Bot debug',
};

/** Very short labels that fit on a diagram key. */
const SHORT_NAMES: Partial<Record<InputAction, string>> = {
  moveForward: 'Fwd',
  moveBack: 'Back',
  moveLeft: 'Left',
  moveRight: 'Right',
  swapShoulder: 'Shldr',
  interact: 'Use',
  reload: 'Load',
  nextSlot: 'Next',
  prevSlot: 'Prev',
  melee: 'Pick',
  inventory: 'Bag',
  waypoint: 'Mark',
  buildToggle: 'Build',
  place: 'Place',
  dismantle: 'Demo',
  crouch: 'Slide',
  editSelect: 'Tiles',
  editConfirm: 'OK',
  editReset: 'Reset',
  editCancel: 'Exit',
  splitStack: 'Split',
  dropItem: 'Drop',
  moveItem: 'Move',
  spectateNext: 'Spec+',
  spectatePrev: 'Spec−',
  uiAccept: 'OK',
  uiBack: 'Back',
  uiTabPrev: 'Tab−',
  uiTabNext: 'Tab+',
  perfPanel: 'Perf',
  botDebug: 'Bots',
  slot1: '1',
  slot2: '2',
  slot3: '3',
  slot4: '4',
  slot5: '5',
  fire: 'Fire',
  aim: 'Aim',
  jump: 'Jump',
  sprint: 'Run',
  walk: 'Walk',
  map: 'Map',
  pause: 'Pause',
  wall: 'Wall',
  floor: 'Floor',
  ramp: 'Ramp',
  roof: 'Roof',
  rotate: 'Turn',
  repair: 'Fix',
  edit: 'Edit',
  restart: 'Redo',
};

export function actionName(action: InputAction): string {
  return ACTION_NAMES[action] ?? action;
}

export function shortActionName(action: InputAction): string {
  return SHORT_NAMES[action] ?? actionName(action).slice(0, 5);
}
