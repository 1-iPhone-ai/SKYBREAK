import type { UiAction } from '../../input/types';
import type { DrillStats } from '../../modes/types';
import { h, setClass, setText, show } from '../dom';
import { glyphFor, type ScreenView, type UiEnv } from '../env';
import { focusables } from '../focus';
import { formatTime, resultsHeadline } from '../logic';
import type { ResultsReport } from '../types';
import { button, glyph } from '../widgets';
import { menuHints } from './home';

export class ResultsScreen implements ScreenView {
  readonly el: HTMLElement;
  private readonly panel = h('div', 'sb-panel sb-dialog sb-results-panel');
  private readonly hints;
  private report: ResultsReport | null = null;
  private primary: HTMLButtonElement | null = null;
  /** The restart legend on the first button, which follows the device. */
  private readonly hotkey = glyph('');
  private drillSeen = '';

  constructor(private readonly env: UiEnv) {
    this.hints = menuHints(env, { back: false });
    this.el = h('section', 'sb-screen sb-results sb-dim', this.panel);
  }

  /**
   * The app opens results in the same frame as the final hit, one update before
   * the drill statistics include it, so keep them current.
   */
  refresh(drill: DrillStats | null): void {
    if (this.report?.mode === 'drill' && JSON.stringify(drill) !== this.drillSeen) this.render(this.report, drill);
  }

  render(report: ResultsReport, drill: DrillStats | null): void {
    const focused = this.env.nav.current?.dataset.key;
    this.report = report;
    this.drillSeen = JSON.stringify(drill);
    const headline = resultsHeadline(report);
    for (const tone of ['victory', 'defeat', 'draw']) setClass(this.el, `is-${tone}`, headline.tone === tone);
    const stat = (label: string, value: string, note = '') =>
      h('div', 'sb-stat', h('span', { class: 'sb-stat-value', text: value }), h('span', { class: 'sb-stat-label', text: label }), note ? h('span', { class: 'sb-stat-note', text: note }) : '');
    const isDrill = report.mode === 'drill';
    const tiles = isDrill
      ? [
          stat('Damage dealt', String(Math.round(drill?.damageDealt ?? report.damage))),
          stat('Damage taken', String(Math.round(drill?.damageTaken ?? 0))),
          stat('First hit', drill?.timeToFirstHit != null ? `${drill.timeToFirstHit.toFixed(2)} s` : '—'),
          stat('Duel time', formatTime(report.survival)),
        ]
      : [
          stat('Placement', `#${report.placement}`, `of ${report.total}`),
          stat('Eliminations', String(report.eliminations)),
          stat('Damage', String(report.damage)),
          stat('Survived', formatTime(report.survival)),
        ];

    const make = (key: string, label: string, fn: () => void, cls = 'sb-btn') => {
      const b = button(label, fn, { class: cls });
      b.dataset.key = key;
      return b;
    };
    const actions: HTMLButtonElement[] = isDrill
      ? [
          make('rematch', 'Rematch', () => this.env.callbacks.rematch(), 'sb-btn sb-btn-primary'),
          make('seed', 'New seed', () => this.env.callbacks.restart()),
        ]
      : [
          make('restart', 'Play again', () => this.env.callbacks.restart(), 'sb-btn sb-btn-primary'),
          make('rematch', 'Rematch same seed', () => this.env.callbacks.rematch()),
        ];
    if (report.canSpectate) actions.push(make('spectate', 'Spectate', () => this.env.callbacks.spectate(1)));
    const menu = make('menu', 'Main menu', () => this.env.callbacks.quitToHome(), 'sb-btn sb-btn-quiet');
    menu.dataset.sound = 'back';
    actions.push(menu);
    this.primary = actions[0]!;
    this.primary.append(this.hotkey);

    this.panel.replaceChildren(
      h('h1', { class: 'sb-headline', text: headline.title }),
      h('p', { class: 'sb-sub', text: headline.sub }),
      h('div', 'sb-stats', ...tiles),
      isDrill ? this.drillLog(drill) : '',
      h('div', 'sb-result-actions', ...actions),
      this.hints.el,
    );
    this.show();
    if (focused) {
      const same = focusables(this.el).find((e) => e.dataset.key === focused);
      if (same) this.env.nav.set(same, false);
    }
  }

  private drillLog(drill: DrillStats | null): HTMLElement {
    const recent = drill?.recent.slice(-6).reverse() ?? [];
    return h(
      'div',
      'sb-drill-log',
      h('h3', { class: 'sb-label', text: `Last damage events${drill ? ` · seed ${drill.seed}` : ''}` }),
      recent.length
        ? h(
            'ul',
            null,
            ...recent.map((r) =>
              h(
                'li',
                r.dealt ? 'is-dealt' : 'is-taken',
                h('span', { class: 'sb-log-time', text: `${r.time.toFixed(1)}s` }),
                h('span', { class: 'sb-log-text', text: r.text }),
                h('span', { class: 'sb-log-amount', text: `${r.dealt ? '+' : '−'}${Math.round(r.amount)}` }),
              ),
            ),
          )
        : h('p', { class: 'sb-muted', text: 'No damage was exchanged.' }),
    );
  }

  show(): void {
    const key = this.env.input.device() === 'touch' ? '' : glyphFor(this.env.input, 'restart');
    setText(this.hotkey, key);
    show(this.hotkey, key !== '');
    this.hints.refresh();
  }

  navigate(a: UiAction): boolean {
    if (a.type === 'restart' && this.report) {
      if (this.report.mode === 'drill') this.env.callbacks.rematch();
      else this.env.callbacks.restart();
      return true;
    }
    return false;
  }

  defaultFocus(): HTMLElement | null {
    return this.primary;
  }
}
