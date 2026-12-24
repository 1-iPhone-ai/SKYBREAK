/**
 * Centre of the screen: a small spread-aware reticle, the blocked-muzzle X,
 * hit markers, damage totals, elimination confirmation and the progress ring
 * for reloading, item use and held actions.
 */
import { reloadDuration } from '../../sim/combat/ballistics';
import { aimPreview, equippedWeapon, spreadRadians } from '../../sim/combat/weapons';
import { CONSUMABLES, WEAPONS } from '../../sim/tuning';
import { dist } from '../../shared/math';
import { h, pulse, s, setAttr, setClass, setStyle, setText, show } from '../dom';
import { countdownFraction, spreadPixels } from '../logic';
import { actionName } from '../text';
import type { Frame } from './frame';

export type HitKind = 'health' | 'armor' | 'overshield' | 'head' | 'break' | 'elim';

const HIT_PRIORITY: Record<HitKind, number> = { health: 1, overshield: 2, armor: 2, head: 3, break: 4, elim: 5 };
const RING_R = 22;
const RING_C = 2 * Math.PI * RING_R;
/** Muzzle obstructions further than this are not "nearby cover". */
const NEARBY_COVER = 12;

export class Reticle {
  readonly el: HTMLElement;
  private readonly ticks: SVGLineElement[];
  private readonly ring = s('circle', { class: 'sb-ret-ring', r: 20, cx: 0, cy: 0 });
  private readonly dot = s('circle', { class: 'sb-ret-dot', r: 1.6, cx: 0, cy: 0 });
  private readonly shape: SVGGElement;
  private readonly build = s('path', { class: 'sb-ret-build', d: 'M-9 -4V-9H-4M4 -9H9V-4M9 4V9H4M-4 9H-9V4' });
  private readonly edit = s('path', { class: 'sb-ret-edit', d: 'M0 -7L7 0L0 7L-7 0Z' });
  private readonly blocked = s('g', { class: 'sb-ret-blocked' }, s('path', { d: 'M8 8l9 9M17 8l-9 9' }));
  private readonly marker: SVGSVGElement;
  private readonly damage = h('div', 'sb-dmg');
  private readonly confirm = h('div', { class: 'sb-confirm', attrs: { role: 'status' } });
  private readonly progress: SVGSVGElement;
  private readonly progressArc = s('circle', { class: 'sb-progress-arc', r: RING_R, cx: 0, cy: 0 });
  private readonly progressLabel = h('div', 'sb-progress-label');
  private readonly progressBox: HTMLElement;
  private readonly scope = h('div', 'sb-scope', h('div', 'sb-scope-ring'), h('div', 'sb-scope-h'), h('div', 'sb-scope-v'));
  private gap = 8;
  private markerUntil = 0;
  private markerKind: HitKind = 'health';
  private damageTotal = 0;
  private damageUntil = 0;
  private confirmUntil = 0;

  constructor() {
    this.ticks = [0, 1, 2, 3].map(() => s('line', { class: 'sb-ret-tick' }));
    this.shape = s('g', {}, ...this.ticks, this.ring);
    const svg = s('svg', { class: 'sb-ret-svg', viewBox: '-100 -100 200 200' }, this.shape, this.dot, this.build, this.edit, this.blocked);
    this.marker = s(
      'svg',
      { class: 'sb-marker', viewBox: '-30 -30 60 60' },
      s('path', { class: 'sb-marker-x', d: 'M-16 -16L-7 -7M7 -7L16 -16M16 16L7 7M-7 7L-16 16' }),
      s('path', { class: 'sb-marker-armor', d: 'M-15 -8V-15H-8M8 -15H15V-8M15 8V15H8M-8 15H-15V8' }),
      s('path', { class: 'sb-marker-over', d: 'M0 -19L19 0L0 19L-19 0Z' }),
      s('circle', { class: 'sb-marker-head', r: 12, cx: 0, cy: 0 }),
      s('path', { class: 'sb-marker-break', d: 'M-3 -24L5 -21 1 -18 6 -16C5 -12 2 -10 0 -9C-3 -10 -6 -13 -6 -17V-22Z' }),
    );
    this.progress = s('svg', { class: 'sb-ring', viewBox: '-28 -28 56 56' }, s('circle', { class: 'sb-progress-bg', r: RING_R, cx: 0, cy: 0 }), this.progressArc);
    this.progressArc.style.strokeDasharray = String(RING_C);
    this.progressBox = h('div', 'sb-progress-box', this.progress, this.progressLabel);
    show(this.marker, false);
    show(this.damage, false);
    show(this.confirm, false);
    show(this.progressBox, false);
    show(this.scope, false);
    this.el = h('div', 'sb-center', this.scope, svg, this.marker, this.damage, this.confirm, this.progressBox);
  }

  hit(kind: HitKind, amount: number, time: number): void {
    if (time < this.markerUntil && HIT_PRIORITY[kind] < HIT_PRIORITY[this.markerKind]) kind = this.markerKind;
    this.markerKind = kind;
    this.marker.setAttribute('class', `sb-marker is-${kind}`);
    show(this.marker, true);
    pulse(this.marker, 'sb-pop');
    this.markerUntil = time + (kind === 'elim' || kind === 'break' ? 0.6 : 0.25);
    if (amount > 0) {
      if (time > this.damageUntil) this.damageTotal = 0;
      this.damageTotal += amount;
      this.damageUntil = time + 1.2;
      setText(this.damage, String(Math.round(this.damageTotal)));
      this.damage.dataset.kind = kind;
      show(this.damage, true);
    }
  }

  eliminated(name: string, time: number): void {
    setText(this.confirm, `Eliminated ${name}`);
    show(this.confirm, true);
    pulse(this.confirm, 'sb-pop');
    this.confirmUntil = time + 2.5;
  }

  reset(): void {
    this.markerUntil = this.damageUntil = this.confirmUntil = 0;
    show(this.marker, false);
    show(this.damage, false);
    show(this.confirm, false);
  }

  update(f: Frame): void {
    const a = f.viewer;
    const travelling = a.move === 'transport' || a.move === 'freefall' || a.move === 'glide';
    const stack = equippedWeapon(a);
    const visible = a.alive && !travelling && f.overlay === null;
    const mode = a.mode;
    const gun = visible && mode === 'combat' && !!stack;
    const scatter = gun && stack!.id === 'scattergun';
    const scoped = gun && stack!.id === 'longrifle' && a.aimBlend > 0.7;
    show(this.scope, scoped);
    for (const t of this.ticks) show(t, gun && !scatter);
    show(this.ring, scatter);
    show(this.dot, visible && mode === 'combat' && !scoped);
    show(this.build, visible && mode === 'build');
    show(this.edit, visible && mode === 'edit');

    let blocked = false;
    if (gun) {
      const w = WEAPONS[stack!.id];
      const fov = f.ctx.settings.fov + (w.adsZoomFov - f.ctx.settings.fov) * a.aimBlend;
      const px = Math.min(90, Math.max(4, spreadPixels(spreadRadians(a), fov, f.height)));
      this.gap = f.reduced ? px : this.gap + (px - this.gap) * Math.min(1, f.dt * 20);
      const g = this.gap;
      const len = 6;
      const ends = [
        [0, -g, 0, -g - len],
        [0, g, 0, g + len],
        [-g, 0, -g - len, 0],
        [g, 0, g + len, 0],
      ];
      this.ticks.forEach((t, i) => {
        const [x1, y1, x2, y2] = ends[i]!;
        setAttr(t, 'x1', x1!.toFixed(1));
        setAttr(t, 'y1', y1!.toFixed(1));
        setAttr(t, 'x2', x2!.toFixed(1));
        setAttr(t, 'y2', y2!.toFixed(1));
      });
      setAttr(this.ring, 'r', Math.max(7, g).toFixed(1));
      const aim = aimPreview(f.sim, a);
      blocked = !!aim && (aim.obstruction !== null || (aim.blockedAt !== null && dist(aim.muzzle, aim.blockedAt) < NEARBY_COVER));
    }
    show(this.blocked, blocked);
    setClass(this.shape, 'is-blocked', blocked);

    if (this.markerUntil && f.time > this.markerUntil) {
      this.markerUntil = 0;
      show(this.marker, false);
    }
    if (this.damageUntil && f.time > this.damageUntil) {
      this.damageUntil = 0;
      show(this.damage, false);
    }
    if (this.confirmUntil && f.time > this.confirmUntil) {
      this.confirmUntil = 0;
      show(this.confirm, false);
    }
    this.updateProgress(f);
  }

  private updateProgress(f: Frame): void {
    const a = f.viewer;
    let k = -1;
    let label = '';
    let kind = '';
    const hold = f.self ? f.ctx.input.holdProgress() : null;
    if (hold && hold.progress > 0.02) {
      k = hold.progress;
      label = `Hold to ${actionName(hold.action).toLowerCase()}`;
      kind = 'hold';
    } else if (a.use) {
      k = countdownFraction(a.use.timer, a.use.duration);
      label = `Using ${CONSUMABLES[a.use.item].name} · ${a.use.timer.toFixed(1)} s`;
      kind = a.use.item;
    } else if (a.weapon.reloading) {
      const stack = equippedWeapon(a);
      if (stack) {
        k = countdownFraction(a.weapon.reloadTimer, reloadDuration(stack.id, stack.rarity));
        label = `Reloading · ${a.weapon.reloadTimer.toFixed(1)} s`;
        kind = 'reload';
      }
    }
    const visible = k >= 0 && a.alive && f.overlay === null;
    show(this.progressBox, visible);
    if (!visible) return;
    this.progressBox.dataset.kind = kind;
    setStyle(this.progressArc, 'stroke-dashoffset', (RING_C * (1 - k)).toFixed(1));
    setText(this.progressLabel, label);
  }
}
