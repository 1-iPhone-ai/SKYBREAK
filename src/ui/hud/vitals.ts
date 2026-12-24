/** Overshield, armor, health and stamina (bottom left). */
import { HEALTH, MOVEMENT } from '../../sim/tuning';
import { h, icon, pulse, setClass, setStyle, setText, show } from '../dom';
import { armorIcon, healthIcon, overshieldIcon, staminaIcon } from '../icons';
import type { Frame } from './frame';

type Pool = 'overshield' | 'armor' | 'health';

interface Bar {
  el: HTMLElement;
  fill: HTMLElement;
  ghost: HTMLElement;
  value: HTMLElement;
  trail: number;
}

const POOLS: { id: Pool; label: string; icon: () => string; max: number }[] = [
  { id: 'overshield', label: 'Overshield', icon: overshieldIcon, max: HEALTH.overshieldMax },
  { id: 'armor', label: 'Armor', icon: armorIcon, max: HEALTH.armorMax },
  { id: 'health', label: 'Health', icon: healthIcon, max: HEALTH.max },
];

export class Vitals {
  readonly el: HTMLElement;
  private readonly bars = new Map<Pool, Bar>();
  private readonly staminaFill = h('span', 'sb-stamina-fill');
  private readonly stamina: HTMLElement;
  private readonly broken = h('div', { class: 'sb-broken', attrs: { role: 'status' } });
  private brokenUntil = 0;
  private viewed = -1;

  constructor() {
    const rows = POOLS.map((p) => {
      const fill = h('span', 'sb-bar-fill');
      const ghost = h('span', 'sb-bar-ghost');
      const value = h('span', 'sb-bar-value');
      const el = h(
        'div',
        { class: `sb-bar sb-bar-${p.id}`, attrs: { 'aria-label': p.label } },
        icon(p.icon(), 'sb-bar-icon'),
        h('span', 'sb-bar-track', ghost, fill),
        value,
      );
      this.bars.set(p.id, { el, fill, ghost, value, trail: 0 });
      return el;
    });
    this.stamina = h('div', { class: 'sb-stamina', attrs: { 'aria-label': 'Stamina' } }, icon(staminaIcon(), 'sb-bar-icon'), h('span', 'sb-stamina-track', this.staminaFill));
    show(this.broken, false);
    this.el = h('div', 'sb-vitals', this.broken, ...rows, this.stamina);
  }

  /** Visible cue when a shield layer is shattered. */
  armorBroken(layer: 'armor' | 'overshield', time: number): void {
    setText(this.broken, layer === 'armor' ? 'Armor broken' : 'Overshield down');
    this.broken.dataset.layer = layer;
    show(this.broken, true);
    pulse(this.broken, 'sb-pop');
    const bar = this.bars.get(layer)!;
    pulse(bar.el, 'sb-shatter');
    this.brokenUntil = time + 1.6;
  }

  update(f: Frame): void {
    const a = f.viewer;
    if (a.id !== this.viewed) {
      this.viewed = a.id;
      for (const p of POOLS) this.bars.get(p.id)!.trail = a[p.id];
    }
    const zero = f.sim.ruleset === 'zero';
    for (const p of POOLS) {
      const bar = this.bars.get(p.id)!;
      const v = Math.max(0, a[p.id]);
      if (p.id === 'overshield') show(bar.el, zero || v > 0);
      bar.trail = v >= bar.trail || f.reduced ? v : Math.max(v, bar.trail - p.max * 0.9 * f.dt);
      setStyle(bar.fill, 'transform', `scaleX(${(v / p.max).toFixed(3)})`);
      setStyle(bar.ghost, 'transform', `scaleX(${(bar.trail / p.max).toFixed(3)})`);
      setText(bar.value, String(Math.ceil(v)));
      setClass(bar.el, 'is-empty', v <= 0);
      setClass(bar.el, 'is-low', p.id === 'health' && v <= 30 && a.alive);
      setClass(bar.el, 'is-full', v >= p.max);
    }
    const recharging = zero && a.overshield < HEALTH.overshieldMax && a.sinceDamage >= HEALTH.overshieldDelay && a.alive;
    setClass(this.bars.get('overshield')!.el, 'is-recharging', recharging);
    const k = a.stamina / MOVEMENT.staminaMax;
    setStyle(this.staminaFill, 'transform', `scaleX(${k.toFixed(3)})`);
    setClass(this.stamina, 'is-full', k >= 0.999);
    setClass(this.stamina, 'is-exhausted', a.exhausted);
    if (this.brokenUntil && f.time > this.brokenUntil) {
      this.brokenUntil = 0;
      show(this.broken, false);
    }
  }
}
