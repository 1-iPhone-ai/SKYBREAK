/** Practice objectives, 1v1 drill numbers and the spectator bar. */
import type { DrillStats, ModeHud } from '../../modes/types';
import type { InputAction } from '../../input/types';
import { h, icon, setClass, setText, show } from '../dom';
import { glyphFor, holdFor, type UiEnv } from '../env';
import { checkIcon, chevronLeft, chevronRight } from '../icons';
import { formatTime, objectiveActions } from '../logic';
import { button, glyph } from '../widgets';
import type { Frame } from './frame';

export class Objectives {
  readonly el: HTMLElement;
  private readonly list = h('ol', 'sb-objectives-list');
  private readonly progress = h('span', 'sb-objectives-progress');
  private key = '';

  constructor() {
    this.el = h('div', 'sb-objectives', h('div', 'sb-panel-head', h('span', {}, 'Practice course'), this.progress), this.list);
    show(this.el, false);
  }

  update(f: Frame, mode: ModeHud): void {
    const visible = mode.objectives.length > 0 && f.overlay === null;
    show(this.el, visible);
    if (!visible) return;
    const input = f.ctx.input;
    const touch = input.device() === 'touch';
    const glyphs = (actions: InputAction[]) =>
      touch
        ? []
        : objectiveActions(actions, input.device(), f.ctx.settings, f.viewer.mode === 'build', (a) => input.glyph(a) !== '')
            .map((a) => ({ key: glyphFor(input, a), held: holdFor(input, a) }))
            .filter((g) => g.key);
    const key = `${touch}|${mode.objectives.map((o, i) => `${o.id}:${o.done}:${i === mode.current}:${glyphs(o.actions).map((g) => `${g.key}${g.held}`).join(',')}`).join('|')}`;
    if (key === this.key) return;
    this.key = key;
    const done = mode.objectives.filter((o) => o.done).length;
    setText(this.progress, `${done}/${mode.objectives.length}`);
    // Show the neighbourhood of the current objective so the panel stays short;
    // on touch, only the current one, clear of the buttons below.
    const focus = mode.current >= 0 ? mode.current : mode.objectives.length - 1;
    const length = touch ? 1 : 5;
    const start = touch ? focus : Math.max(0, Math.min(focus - 1, mode.objectives.length - length));
    this.list.replaceChildren(
      ...mode.objectives.slice(start, start + length).map((o, offset) => {
        const i = start + offset;
        const li = h(
          'li',
          'sb-objective',
          h('span', 'sb-objective-mark', o.done ? icon(checkIcon()) : String(i + 1)),
          h('span', 'sb-objective-text', o.text),
          !o.done && i === mode.current
            ? h('span', 'sb-objective-keys', ...glyphs(o.actions).flatMap((g) => [g.held ? h('span', 'sb-hold', 'hold') : null, glyph(g.key)]))
            : null,
        );
        setClass(li, 'is-done', o.done);
        setClass(li, 'is-current', i === mode.current);
        return li;
      }),
    );
  }
}

export class DrillPanel {
  readonly el: HTMLElement;
  private readonly seed = h('span', 'sb-drill-seed');
  private readonly dealt = h('b');
  private readonly taken = h('b');
  private readonly first = h('b');
  private readonly recent = h('ul', 'sb-drill-recent');
  private key = '';

  constructor() {
    this.el = h(
      'div',
      'sb-drill',
      h('div', 'sb-panel-head', h('span', {}, '1v1 drill'), this.seed),
      h('div', 'sb-drill-row', h('span', {}, 'Dealt'), this.dealt),
      h('div', 'sb-drill-row', h('span', {}, 'Received'), this.taken),
      h('div', 'sb-drill-row', h('span', {}, 'First hit'), this.first),
      this.recent,
    );
    show(this.el, false);
  }

  update(f: Frame, drill: DrillStats | null): void {
    show(this.el, !!drill && f.overlay === null);
    if (!drill) return;
    setText(this.seed, `Seed ${drill.seed}`);
    setText(this.dealt, String(Math.round(drill.damageDealt)));
    setText(this.taken, String(Math.round(drill.damageTaken)));
    setText(this.first, drill.timeToFirstHit === null ? '—' : formatTime(drill.timeToFirstHit));
    const last = drill.recent.slice(-4);
    const key = last.map((r) => `${r.time}:${r.text}:${r.amount}`).join('|');
    if (key === this.key) return;
    this.key = key;
    this.recent.replaceChildren(
      ...last.map((r) =>
        h('li', r.dealt ? 'is-dealt' : 'is-taken', h('span', 'sb-log-text', r.text), h('b', {}, `${r.dealt ? '+' : '−'}${Math.round(r.amount)}`)),
      ),
    );
  }
}

export class SpectateBar {
  readonly el: HTMLElement;
  private readonly who = h('b', 'sb-spectate-name');
  private readonly prevKey = glyph('');
  private readonly nextKey = glyph('');
  private readonly restartKey = glyph('');
  private readonly menuKey = glyph('');

  constructor(env: UiEnv) {
    const prev = button([icon(chevronLeft()), this.prevKey], () => env.callbacks.spectate(-1), { class: 'sb-btn sb-btn-small sb-spectate-arrow' });
    const next = button([this.nextKey, icon(chevronRight())], () => env.callbacks.spectate(1), { class: 'sb-btn sb-btn-small sb-spectate-arrow' });
    prev.setAttribute('aria-label', 'Watch previous contestant');
    next.setAttribute('aria-label', 'Watch next contestant');
    const restart = button(['Play again', this.restartKey], () => env.callbacks.restart(), { class: 'sb-btn sb-btn-small' });
    const menu = button(['Menu', this.menuKey], () => env.callbacks.quitToHome(), { class: 'sb-btn sb-btn-small sb-btn-quiet' });
    this.el = h(
      'div',
      'sb-spectate',
      h('div', 'sb-spectate-title', h('span', 'sb-label', 'Spectating'), this.who),
      h('div', 'sb-spectate-actions', prev, next, restart, menu),
    );
    show(this.el, false);
  }

  update(f: Frame): void {
    show(this.el, f.ctx.spectating);
    if (!f.ctx.spectating) return;
    const input = f.ctx.input;
    const touch = input.device() === 'touch';
    const g = (a: InputAction) => (touch ? '' : glyphFor(input, a));
    setText(this.who, f.viewer.name);
    setText(this.prevKey, g('spectatePrev'));
    setText(this.nextKey, g('spectateNext'));
    setText(this.restartKey, g('restart'));
    setText(this.menuKey, g('pause'));
    for (const key of [this.prevKey, this.nextKey, this.restartKey, this.menuKey]) show(key, key.textContent !== '');
  }
}
