/**
 * Inventory overlay: slots, ammo and salvage. Select with mouse or navigation,
 * then move, swap, split or drop. Operations are queued for the next command.
 */
import type { UiAction } from '../input/types';
import { AMMO_NAMES, AMMO_TYPES } from '../sim/combat/inventory';
import { CONSUMABLES, INVENTORY, RARITY } from '../sim/tuning';
import type { AmmoType, InventoryOp, ItemStack } from '../sim/types';
import { h, icon, setClass, setHtml, setStyle, setText, show } from './dom';
import { glyphFor, type UiEnv } from './env';
import type { Frame } from './hud/frame';
import { itemIcon } from './hud/hotbar';
import { ammoIcon, salvageIcon } from './icons';
import { itemDetails, itemName } from './text';
import { button, glyph } from './widgets';

interface Card {
  el: HTMLButtonElement;
  icon: HTMLElement;
  name: HTMLElement;
  count: HTMLElement;
  tag: HTMLElement;
}

export class InventoryOverlay {
  readonly el: HTMLElement;
  private readonly cards: Card[];
  private readonly details = h('div', 'sb-inv-details');
  private readonly message = h('p', { class: 'sb-inv-message', attrs: { role: 'status' } });
  private readonly ammo: Record<AmmoType, { value: HTMLElement; fill: HTMLElement }>;
  private readonly salvage = h('b');
  private readonly salvageRow: HTMLElement;
  private readonly move: HTMLButtonElement;
  private readonly split: HTMLButtonElement;
  private readonly drop: HTMLButtonElement;
  private readonly moveKey = glyph('');
  private readonly splitKey = glyph('');
  private readonly dropKey = glyph('');
  private readonly closeKey = glyph('');
  private readonly ops: InventoryOp[] = [];
  private slots: (ItemStack | null)[] = [];
  private selected = 0;
  private moving: number | null = null;
  private detailsKey = '';

  constructor(
    private readonly env: UiEnv,
    close: () => void,
  ) {
    this.cards = Array.from({ length: INVENTORY.slots }, (_, i) => {
      const ic = h('span', 'sb-inv-icon');
      const name = h('span', 'sb-inv-name');
      const count = h('span', 'sb-inv-count');
      const tag = h('span', 'sb-inv-tag');
      const el = button([h('span', 'sb-inv-key', String(i + 1)), ic, name, tag, count], () => this.press(i), { class: 'sb-inv-slot' });
      el.addEventListener('sb-focus', () => this.select(i));
      return { el, icon: ic, name, count, tag };
    });
    this.ammo = Object.fromEntries(AMMO_TYPES.map((t) => [t, { value: h('b'), fill: h('span', 'sb-meter-fill') }])) as typeof this.ammo;
    this.salvageRow = h('div', 'sb-inv-ammo-row', icon(salvageIcon()), h('span', {}, 'Salvage'), this.salvage);
    this.move = button(['Move', this.moveKey], () => this.toggleMove(), { class: 'sb-btn sb-btn-small' });
    this.split = button(['Split', this.splitKey], () => this.splitSelected(), { class: 'sb-btn sb-btn-small' });
    this.drop = button(['Drop', this.dropKey], () => this.dropSelected(), { class: 'sb-btn sb-btn-small' });
    const closeButton = button(['Close', this.closeKey], close, { class: 'sb-btn sb-btn-small', sound: 'back' });
    this.el = h(
      'div',
      { class: 'sb-overlay sb-inventory sb-dim', attrs: { role: 'dialog', 'aria-label': 'Inventory' } },
      h(
        'div',
        'sb-inv-panel sb-panel',
        h('div', 'sb-inv-head', h('h2', 'sb-heading', 'Inventory'), closeButton),
        h('div', 'sb-inv-slots', ...this.cards.map((c) => c.el)),
        h(
          'div',
          'sb-inv-body',
          h('div', 'sb-inv-info', this.details, this.message, h('div', 'sb-inv-actions', this.move, this.split, this.drop)),
          h(
            'div',
            'sb-inv-ammo',
            h('span', 'sb-label', 'Reserves'),
            ...AMMO_TYPES.map((t) =>
              h('div', 'sb-inv-ammo-row', icon(ammoIcon(t)), h('span', {}, AMMO_NAMES[t]), this.ammo[t].value, h('span', 'sb-meter', this.ammo[t].fill)),
            ),
            this.salvageRow,
          ),
        ),
      ),
    );
    show(this.el, false);
  }

  defaultFocus(): HTMLElement {
    return this.cards[this.selected]!.el;
  }

  open(frame: Frame | null): void {
    this.moving = null;
    this.detailsKey = '';
    if (frame) {
      this.selected = frame.viewer.inventory.active;
      this.update(frame);
    }
  }

  takeOps(): InventoryOp[] {
    return this.ops.splice(0, this.ops.length);
  }

  navigate(a: UiAction): boolean {
    switch (a.type) {
      case 'dropItem':
        this.dropSelected();
        return true;
      case 'splitStack':
        this.splitSelected();
        return true;
      case 'moveItem':
        this.pressFocused();
        return true;
      case 'back':
        if (this.moving === null) return false;
        this.moving = null;
        return true;
      default:
        return false;
    }
  }

  private select(i: number): void {
    this.selected = i;
  }

  private press(i: number): void {
    this.select(i);
    if (this.moving === null) {
      if (this.slots[i]) this.moving = i;
    } else {
      if (this.moving !== i) this.ops.push({ op: 'swap', a: this.moving, b: i });
      this.moving = null;
    }
  }

  /**
   * Cross / Space. A pad has no other confirm button here, so this presses what
   * is focused: a slot picks up or swaps (`press`), any other button acts.
   */
  private pressFocused(): void {
    const slot = this.cards.findIndex((c) => c.el === this.env.nav.current);
    if (this.moving === null && slot >= 0 && !this.slots[slot]) this.env.callbacks.sound('error');
    else this.env.nav.activate(this.el);
  }

  /** The Move button: starts moving the selected slot, or cancels. */
  private toggleMove(): void {
    if (this.moving !== null) this.moving = null;
    else if (this.slots[this.selected]) this.moving = this.selected;
    else this.env.callbacks.sound('error');
  }

  private canSplit(): boolean {
    const item = this.slots[this.selected];
    return item?.kind === 'consumable' && item.count >= 2 && this.slots.some((s) => !s);
  }

  private splitSelected(): void {
    const item = this.slots[this.selected];
    if (!this.canSplit() || item?.kind !== 'consumable') {
      this.env.callbacks.sound('error');
      return;
    }
    this.ops.push({ op: 'split', slot: this.selected, count: Math.floor(item.count / 2) });
    this.moving = null;
  }

  private dropSelected(): void {
    if (!this.slots[this.selected]) {
      this.env.callbacks.sound('error');
      return;
    }
    this.ops.push({ op: 'drop', slot: this.selected });
    this.moving = null;
  }

  update(f: Frame): void {
    const inv = f.viewer.inventory;
    this.slots = inv.slots;
    if (this.moving !== null && !this.slots[this.moving]) this.moving = null;
    this.cards.forEach((card, i) => {
      const item = inv.slots[i] ?? null;
      setHtml(card.icon, item ? itemIcon(item) : '');
      setText(card.name, item ? itemName(item) : 'Empty');
      setText(card.count, !item ? '' : item.kind === 'weapon' ? `${item.mag} loaded` : `×${item.count} of ${CONSUMABLES[item.id].maxStack}`);
      setText(card.tag, item?.kind === 'weapon' ? RARITY[item.rarity].name : item ? (item.id === 'mend' ? 'Healing' : 'Armor') : '');
      for (let r = 0; r < 3; r++) setClass(card.el, `rarity-${r}`, item?.kind === 'weapon' && item.rarity === r);
      setClass(card.el, 'is-empty', !item);
      setClass(card.el, 'is-held', inv.active === i);
      setClass(card.el, 'is-selected', this.selected === i);
      setClass(card.el, 'is-moving', this.moving === i);
      setClass(card.el, 'is-target', this.moving !== null && this.moving !== i);
      card.el.setAttribute('aria-label', `Slot ${i + 1}: ${item ? itemName(item) : 'empty'}`);
    });

    for (const t of AMMO_TYPES) {
      setText(this.ammo[t].value, `${inv.ammo[t]} / ${INVENTORY.ammoMax[t]}`);
      setStyle(this.ammo[t].fill, 'transform', `scaleX(${(inv.ammo[t] / INVENTORY.ammoMax[t]).toFixed(3)})`);
    }
    show(this.salvageRow, f.sim.ruleset === 'build');
    setText(this.salvage, `${inv.salvage} / ${INVENTORY.salvageMax}`);

    const item = inv.slots[this.selected] ?? null;
    const key = item ? `${this.selected}:${item.kind}:${item.id}:${item.kind === 'weapon' ? item.rarity : ''}` : `${this.selected}:empty`;
    if (key !== this.detailsKey) {
      this.detailsKey = key;
      this.details.replaceChildren(
        ...(item
          ? [
              h('h3', 'sb-inv-title', item.kind === 'weapon' ? `${itemName(item)} · ${RARITY[item.rarity].name}` : itemName(item)),
              ...itemDetails(item).map((line) => h('p', 'sb-inv-line', line)),
            ]
          : [h('h3', 'sb-inv-title', `Slot ${this.selected + 1}`), h('p', 'sb-inv-line', 'Empty. Move an item here to reorder your bar.')]),
      );
    }
    const moving = this.moving === null ? null : inv.slots[this.moving];
    setText(this.message, moving ? `Moving ${itemName(moving)}: choose a slot to swap with.` : 'Choose an item, then pick another slot to move it.');
    setClass(this.move, 'is-active', this.moving !== null);
    this.move.disabled = !item && this.moving === null;
    this.split.disabled = !this.canSplit();
    this.drop.disabled = !item;
    const input = f.ctx.input;
    const touch = input.device() === 'touch';
    for (const [el, action] of [
      [this.moveKey, 'moveItem'],
      [this.splitKey, 'splitStack'],
      [this.dropKey, 'dropItem'],
      [this.closeKey, 'uiBack'],
    ] as const) {
      const label = touch ? '' : glyphFor(input, action, 'inventory');
      setText(el, label);
      show(el, label !== '');
    }
  }
}
