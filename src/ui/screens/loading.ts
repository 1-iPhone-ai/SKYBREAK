import { GAME_TITLE } from '../../config';
import { h, setAttr, setStyle, setText } from '../dom';
import type { ScreenView } from '../env';
import { emblem } from '../icons';

export class LoadingScreen implements ScreenView {
  readonly el: HTMLElement;
  private readonly fill = h('span', 'sb-progress-fill');
  private readonly bar = h('div', { class: 'sb-progress', attrs: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' } }, this.fill);
  private readonly text = h('p', { class: 'sb-loading-text', text: 'Loading' });

  constructor() {
    this.el = h(
      'section',
      'sb-screen sb-loading',
      h('div', 'sb-loading-card', h('div', { class: 'sb-loading-emblem', html: emblem('is-spinning') }), h('h1', { class: 'sb-title', text: GAME_TITLE }), this.bar, this.text),
    );
  }

  set(progress: number, text: string): void {
    const p = Math.round(Math.min(1, Math.max(0, progress)) * 100);
    setStyle(this.fill, 'width', `${p}%`);
    setAttr(this.bar, 'aria-valuenow', String(p));
    setText(this.text, text);
  }

  show(): void {}

  defaultFocus(): HTMLElement | null {
    return null;
  }
}
