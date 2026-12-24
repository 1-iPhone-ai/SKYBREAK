import type { InputAction } from '../../input/types';
import { h } from '../dom';
import { glyphFor, type ScreenView, type UiEnv } from '../env';
import { button, glyph } from '../widgets';
import { menuHints, modeCards } from './home';

/** `touch` names the on-screen control. */
const CONTROLS: { label: string; actions: InputAction[]; touch: string; build?: boolean; stick?: 'left' | 'right' }[] = [
  { label: 'Move', actions: ['moveForward', 'moveLeft', 'moveBack', 'moveRight'], touch: 'Left stick', stick: 'left' },
  { label: 'Jump / deploy', actions: ['jump'], touch: 'Jump' },
  { label: 'Crouch / slide', actions: ['crouch'], touch: 'Crouch' },
  { label: 'Sprint', actions: ['sprint'], touch: 'Sprint' },
  { label: 'Aim', actions: ['aim'], touch: 'Aim' },
  { label: 'Fire / use item', actions: ['fire'], touch: 'Fire' },
  { label: 'Interact', actions: ['interact'], touch: 'Use' },
  { label: 'Reload', actions: ['reload'], touch: 'Reload' },
  { label: 'Rigger Pick', actions: ['melee'], touch: 'Pick' },
  { label: 'Map', actions: ['map'], touch: 'Map' },
  { label: 'Inventory', actions: ['inventory'], touch: 'Bag' },
  { label: 'Build mode', actions: ['buildToggle'], touch: 'Build', build: true },
  { label: 'Edit piece', actions: ['edit'], touch: 'Edit', build: true },
];

export class PracticeScreen implements ScreenView {
  readonly el: HTMLElement;
  private readonly cards;
  private readonly course: HTMLButtonElement;
  private readonly controls = h('dl', 'sb-control-list');
  private readonly controlsTitle = h('h3', 'sb-label');
  private readonly hints;
  private lastKey = '';

  constructor(private readonly env: UiEnv) {
    const compact = modeCards(env, true);
    this.cards = {
      el: compact.el,
      refresh: () => {
        compact.refresh();
        this.renderControls();
      },
    };
    compact.el.addEventListener('click', () => this.renderControls());
    this.hints = menuHints(env);
    const action = (title: string, blurb: string, fn: () => void) =>
      button([h('span', { class: 'sb-action-title', text: title }), h('span', { class: 'sb-action-blurb', text: blurb })], fn, { class: 'sb-action' });
    this.course = action('Practice course', 'Movement, cover, targets and towerfall objectives, at your own pace.', () => env.callbacks.startPractice(env.ruleset()));
    this.el = h(
      'section',
      'sb-screen sb-practice',
      h(
        'div',
        'sb-home-panel',
        h('header', 'sb-screen-head', h('h1', { class: 'sb-heading', text: 'Practice' }), h('p', { class: 'sb-sub', text: 'No storm, no pressure. Restart whenever you like.' })),
        this.cards.el,
        this.course,
        action('1v1 drill · fresh seed', 'One sparring bot in a small arena, with a full damage breakdown.', () => env.callbacks.startDrill(env.ruleset(), true)),
        action('1v1 drill · repeat seed', 'Replay the same duel layout to compare attempts.', () => env.callbacks.startDrill(env.ruleset(), false)),
        button('Back', () => env.back(), { class: 'sb-btn', sound: 'back' }),
      ),
      h('div', 'sb-practice-controls sb-panel', this.controlsTitle, this.controls),
      h('footer', 'sb-footer', this.hints.el),
    );
  }

  private renderControls(): void {
    const input = this.env.input;
    const device = input.device();
    const build = this.env.ruleset() === 'build';
    const rows = CONTROLS.filter((c) => !c.build || build).map((c) => {
      let glyphs: string[];
      if (device === 'touch') glyphs = [c.touch];
      else if (c.stick && device === 'gamepad') glyphs = ['Left stick'];
      else glyphs = c.actions.map((a) => glyphFor(input, a)).filter(Boolean);
      return { label: c.label, glyphs };
    });
    const key = `${device}|${JSON.stringify(rows)}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.controlsTitle.textContent = device === 'gamepad' ? 'Controller' : device === 'touch' ? 'Touch' : 'Keyboard & mouse';
    this.controls.replaceChildren(
      ...rows.flatMap((r) => [h('dt', { text: r.label }), h('dd', null, ...r.glyphs.map((g) => glyph(g)))]),
    );
  }

  show(): void {
    this.cards.refresh();
    this.hints.refresh();
  }

  defaultFocus(): HTMLElement {
    return this.course;
  }
}
