import { GAME_TITLE, GAME_VERSION } from '../../config';
import type { Ruleset } from '../../sim/types';
import { h, setClass, setText, show } from '../dom';
import { glyphFor, type ScreenView, type UiEnv } from '../env';
import { emblem } from '../icons';
import { button, glyph } from '../widgets';

export const MODE_COPY: Record<Ruleset, { name: string; blurb: string }> = {
  build: { name: 'Build', blurb: 'Harvest salvage, raise walls and ramps, edit them mid-fight.' },
  zero: { name: 'Zero Build', blurb: 'No construction. A recharging overshield; fight from cover and terrain.' },
};

/** Two large cards to pick the ruleset; shared by home and practice. */
export function modeCards(env: UiEnv, compact = false): { el: HTMLElement; refresh(): void } {
  const cards = (['build', 'zero'] as const).map((r) => {
    const card = button(
      [h('span', { class: 'sb-mode-name', text: MODE_COPY[r].name }), compact ? '' : h('span', { class: 'sb-mode-blurb', text: MODE_COPY[r].blurb })],
      () => {
        env.setRuleset(r);
        refresh();
      },
      { class: `sb-mode-card sb-mode-${r}` },
    );
    card.setAttribute('role', 'radio');
    card.dataset.ruleset = r;
    return card;
  });
  const refresh = () => {
    for (const c of cards) {
      const on = c.dataset.ruleset === env.ruleset();
      setClass(c, 'is-selected', on);
      c.setAttribute('aria-checked', String(on));
    }
  };
  refresh();
  return { el: h('div', { class: `sb-mode-cards ${compact ? 'is-compact' : ''}`, attrs: { role: 'radiogroup', 'aria-label': 'Game mode' } }, ...cards), refresh };
}

/** "[Enter] Select  [Esc] Back" for the current device; no Back where there is nowhere to go. */
export function menuHints(env: UiEnv, { back = true } = {}): { el: HTMLElement; refresh(): void } {
  const el = h('div', 'sb-hints');
  let last = '';
  const refresh = () => {
    const device = env.input.device();
    const items: [string, string][] =
      device === 'touch'
        ? []
        : [
            [device === 'gamepad' ? 'D-pad' : 'Arrows', 'Move'],
            [glyphFor(env.input, 'uiAccept', 'menu'), 'Select'],
          ];
    if (back && device !== 'touch') items.push([glyphFor(env.input, 'uiBack', 'menu'), 'Back']);
    const key = JSON.stringify(items);
    if (key === last) return;
    last = key;
    el.replaceChildren(...items.map(([g, label]) => h('span', 'sb-hint', glyph(g), label)));
  };
  return { el, refresh };
}

export class HomeScreen implements ScreenView {
  readonly el: HTMLElement;
  private readonly play: HTMLButtonElement;
  private readonly cards;
  private readonly meta = h('p', 'sb-home-meta');
  private readonly hints;
  private readonly noticeText = h('p', 'sb-notice-text');
  private readonly notice = h('div', { class: 'sb-notice', attrs: { role: 'status' } });
  private retry: (() => void) | null = null;

  constructor(private readonly env: UiEnv) {
    this.cards = modeCards(env);
    this.hints = menuHints(env, { back: false });
    this.play = button([h('span', { class: 'sb-play-label', text: 'Play' })], () => env.callbacks.startSolo(env.ruleset()), { class: 'sb-btn sb-btn-primary sb-play' });
    const practice = button('Practice', () => env.go('practice'), { class: 'sb-btn sb-btn-wide' });
    const settings = button('Settings', () => env.go('settings'), { class: 'sb-btn sb-btn-wide' });
    this.notice.append(this.noticeText, button('Retry', () => this.retry?.(), { class: 'sb-btn' }));
    show(this.notice, false);
    this.el = h(
      'section',
      'sb-screen sb-home',
      h(
        'div',
        'sb-home-panel',
        h(
          'header',
          'sb-brand',
          h('span', { class: 'sb-brand-mark', html: emblem() }),
          h('div', null, h('h1', { class: 'sb-title', text: GAME_TITLE }), h('p', { class: 'sb-tagline', text: 'Battle royale on a broken wind-farm coast' })),
        ),
        h('h2', { class: 'sb-label', text: 'Mode' }),
        this.cards.el,
        this.play,
        this.meta,
        h('div', 'sb-home-actions', practice, settings),
        h('p', { class: 'sb-briefing', text: 'Towerfall: break a wind mast’s brace and it crashes down into a new bridge.' }),
        this.notice,
      ),
      h('footer', 'sb-footer', this.hints.el, h('span', { class: 'sb-version', text: `v${GAME_VERSION}` })),
    );
  }

  setNotice(text: string, retry: () => void): void {
    this.retry = retry;
    setText(this.noticeText, text);
    show(this.notice, true);
  }

  show(): void {
    this.cards.refresh();
    this.hints.refresh();
    const s = this.env.settings();
    const diff = s.difficulty[0]!.toUpperCase() + s.difficulty.slice(1);
    setText(this.meta, `Solo · ${s.population} contestants${s.population > 16 ? ' (experimental)' : ''} · ${diff} bots`);
  }

  defaultFocus(): HTMLElement {
    return this.play;
  }
}
