/** Quick bar with rarity and counts, the pick, ammo and reserve counters. */
import { AMMO_TYPES } from '../../sim/combat/inventory';
import { reloadDuration } from '../../sim/combat/ballistics';
import { CONSUMABLES, RARITY, WEAPONS } from '../../sim/tuning';
import type { AmmoType, ItemStack } from '../../sim/types';
import { h, icon, pulse, setClass, setHtml, setStyle, setText, show } from '../dom';
import { glyphFor } from '../env';
import { ammoIcon, consumableIcon, pickIcon, salvageIcon, weaponIcon } from '../icons';
import { countdownFraction } from '../logic';
import { CONSUMABLE_ROLE } from '../text';
import { glyph } from '../widgets';
import type { Frame } from './frame';

export function itemIcon(item: ItemStack): string {
  return item.kind === 'weapon' ? weaponIcon(item.id) : consumableIcon(item.id);
}

interface Slot {
  el: HTMLElement;
  key: HTMLElement;
  icon: HTMLElement;
  count: HTMLElement;
  tag: HTMLElement;
}

export class Hotbar {
  readonly el: HTMLElement;
  private readonly slots: Slot[];
  private readonly pickKey = glyph('');
  private readonly pick: HTMLElement;
  private readonly info = h('div', 'sb-item-info');
  private readonly infoText = h('span', 'sb-item-text');
  private readonly infoKey = glyph('');
  private readonly infoVerb = h('span', 'sb-item-verb');
  private activeKey = '';
  private activeSince = 0;

  constructor() {
    this.slots = Array.from({ length: 5 }, () => {
      const key = glyph('', 'sb-slot-key');
      const ic = h('span', 'sb-slot-icon');
      const count = h('span', 'sb-slot-count');
      const tag = h('span', 'sb-slot-tag');
      return { el: h('div', 'sb-slot', key, ic, count, tag), key, icon: ic, count, tag };
    });
    // Tapping a slot selects it on touch screens.
    this.slots.forEach((slot, i) => slot.el.setAttribute('data-slot', `slot${i + 1}`));
    this.pick = h('div', { class: 'sb-pick', attrs: { 'aria-label': 'Rigger Pick' } }, icon(pickIcon()), this.pickKey);
    this.info.append(this.infoText, this.infoKey, this.infoVerb);
    this.el = h('div', 'sb-hotbar', this.info, h('div', 'sb-slots', this.pick, ...this.slots.map((s) => s.el)));
  }

  /** `replaceSlot` marks the slot a highlighted pickup would replace. */
  update(f: Frame, replaceSlot: number | null, targetSlot: number | null): void {
    const inv = f.viewer.inventory;
    const input = f.ctx.input;
    const touch = input.device() === 'touch';
    this.slots.forEach((slot, i) => {
      const item = inv.slots[i] ?? null;
      setText(slot.key, touch ? String(i + 1) : glyphFor(input, `slot${i + 1}` as 'slot1', 'combat') || String(i + 1));
      setClass(slot.el, 'is-active', inv.active === i);
      setClass(slot.el, 'is-empty', !item);
      setClass(slot.el, 'is-replace', replaceSlot === i);
      setClass(slot.el, 'is-target', targetSlot === i);
      for (let r = 0; r < 3; r++) setClass(slot.el, `rarity-${r}`, item?.kind === 'weapon' && item.rarity === r);
      setClass(slot.el, 'is-consumable', item?.kind === 'consumable');
      setHtml(slot.icon, item ? itemIcon(item) : '');
      if (!item) {
        setText(slot.count, '');
        setText(slot.tag, '');
      } else if (item.kind === 'weapon') {
        setText(slot.count, String(item.mag));
        setText(slot.tag, RARITY[item.rarity].name);
      } else {
        setText(slot.count, `×${item.count}`);
        setText(slot.tag, item.id === 'mend' ? 'Heal' : 'Armor');
      }
    });
    // Outside combat these buttons build or edit, so they are not offered.
    const armed = f.viewer.mode === 'combat';
    const pickKey = armed ? glyphFor(input, 'melee', 'combat') : '';
    setText(this.pickKey, pickKey);
    show(this.pickKey, pickKey !== '');
    setClass(this.pick, 'is-swinging', f.viewer.melee.swing < 0.35);

    const active = inv.slots[inv.active] ?? null;
    const key = `${inv.active}:${active ? `${active.kind}:${active.id}` : ''}:${f.viewer.id}`;
    if (key !== this.activeKey) {
      this.activeKey = key;
      this.activeSince = f.time;
    }
    if (active?.kind === 'consumable') {
      const c = CONSUMABLES[active.id];
      setText(this.infoText, `${c.name} ×${active.count} · ${CONSUMABLE_ROLE[active.id].replace(/\.$/, '')} · ${c.useTime.toFixed(1)} s`);
      setText(this.infoKey, glyphFor(input, 'fire', 'combat'));
      setText(this.infoVerb, 'Use');
      show(this.infoKey, f.self && armed);
      show(this.infoVerb, f.self && armed);
      show(this.info, true);
    } else if (active?.kind === 'weapon' && f.time - this.activeSince < 2.2) {
      setText(this.infoText, `${WEAPONS[active.id].name} · ${RARITY[active.rarity].name}`);
      show(this.infoKey, false);
      show(this.infoVerb, false);
      show(this.info, true);
    } else show(this.info, false);
  }
}

export class AmmoPanel {
  readonly el: HTMLElement;
  private readonly mag = h('span', 'sb-ammo-mag');
  private readonly reserve = h('span', 'sb-ammo-reserve');
  private readonly name = h('div', 'sb-ammo-name');
  private readonly reload = h('span', 'sb-reload-fill');
  private readonly reloadBox = h('div', 'sb-reload', this.reload);
  private readonly counters: Record<AmmoType, HTMLElement>;
  private readonly counterBoxes: Record<AmmoType, HTMLElement>;
  private readonly salvage = h('span', 'sb-salvage-count');
  private readonly buildKey = glyph('');
  private readonly buildHint: HTMLElement;
  private readonly salvageRow: HTMLElement;
  private readonly main: HTMLElement;
  private readonly gain = h('div', 'sb-gain');
  private gainUntil = 0;

  constructor() {
    this.counters = { light: h('b'), shells: h('b'), rifle: h('b') };
    this.counterBoxes = {
      light: h('span', 'sb-counter', icon(ammoIcon('light')), this.counters.light),
      shells: h('span', 'sb-counter', icon(ammoIcon('shells')), this.counters.shells),
      rifle: h('span', 'sb-counter', icon(ammoIcon('rifle')), this.counters.rifle),
    };
    this.main = h('div', 'sb-ammo-main', this.mag, h('span', 'sb-ammo-sep', '/'), this.reserve);
    this.buildHint = h('span', 'sb-build-hint', this.buildKey, 'Build');
    this.salvageRow = h('div', 'sb-salvage', icon(salvageIcon()), this.salvage, this.buildHint);
    this.el = h(
      'div',
      'sb-ammo',
      this.gain,
      this.main,
      this.name,
      this.reloadBox,
      h('div', 'sb-counters', ...AMMO_TYPES.map((t) => this.counterBoxes[t])),
      this.salvageRow,
    );
    show(this.gain, false);
  }

  /** "+45 Light rounds" tick for auto-collected pickups. */
  gained(text: string, time: number): void {
    const next = this.gainUntil > time ? `${this.gain.textContent} · ${text}` : text;
    setText(this.gain, next.length > 60 ? text : next);
    show(this.gain, true);
    pulse(this.gain, 'sb-pop');
    this.gainUntil = time + 2;
  }

  update(f: Frame): void {
    const a = f.viewer;
    const inv = a.inventory;
    const item = inv.slots[inv.active] ?? null;
    const weapon = item?.kind === 'weapon' ? item : null;
    show(this.main, !!weapon);
    if (weapon) {
      const w = WEAPONS[weapon.id];
      setText(this.mag, String(weapon.mag));
      setText(this.reserve, String(inv.ammo[w.ammo]));
      setClass(this.main, 'is-low', weapon.mag <= Math.ceil(w.magazine * 0.25));
      setClass(this.main, 'is-dry', weapon.mag === 0 && inv.ammo[w.ammo] === 0);
      setText(this.name, a.weapon.reloading ? 'Reloading' : w.name);
    } else setText(this.name, item ? CONSUMABLES[item.id as 'mend' | 'cell'].name : 'Rigger Pick');
    show(this.reloadBox, a.weapon.reloading && !!weapon);
    if (a.weapon.reloading && weapon) {
      const k = countdownFraction(a.weapon.reloadTimer, reloadDuration(weapon.id, weapon.rarity));
      setStyle(this.reload, 'transform', `scaleX(${k.toFixed(3)})`);
    }
    const activeAmmo = weapon ? WEAPONS[weapon.id].ammo : null;
    for (const t of AMMO_TYPES) {
      setText(this.counters[t], String(inv.ammo[t]));
      setClass(this.counterBoxes[t], 'is-current', t === activeAmmo);
    }
    const build = f.sim.ruleset === 'build';
    show(this.salvageRow, build);
    if (build) {
      setText(this.salvage, f.sim.options.unlimitedSalvage ? '∞' : String(inv.salvage));
      setText(this.buildKey, glyphFor(f.ctx.input, 'buildToggle', 'combat'));
      show(this.buildHint, f.self && a.mode === 'combat');
    }
    if (this.gainUntil && f.time > this.gainUntil) {
      this.gainUntil = 0;
      show(this.gain, false);
    }
  }
}
