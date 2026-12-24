import { SETTINGS_KEY } from '../../app/settings';
import { h, setText, show } from '../dom';
import type { ScreenView } from '../env';
import { warnIcon } from '../icons';
import { button } from '../widgets';

/** Loading or graphics failure, with ways to recover. */
export class ErrorScreen implements ScreenView {
  readonly el: HTMLElement;
  private readonly title = h('h1', 'sb-heading');
  private readonly message = h('p', 'sb-error-message');
  private readonly retry: HTMLButtonElement;
  private readonly reload: HTMLButtonElement;
  private action: (() => void) | null = null;

  constructor() {
    this.retry = button('Try again', () => this.action?.(), { class: 'sb-btn sb-btn-primary' });
    this.reload = button('Reload page', () => location.reload());
    const reset = button(
      'Reset settings and reload',
      () => {
        try {
          localStorage.removeItem(SETTINGS_KEY);
        } catch {
          /* Storage unavailable: a plain reload still helps. */
        }
        location.reload();
      },
      { class: 'sb-btn sb-btn-quiet' },
    );
    this.el = h(
      'section',
      { class: 'sb-screen sb-error sb-dim', attrs: { role: 'alert' } },
      h('div', 'sb-panel sb-dialog', h('div', { class: 'sb-error-icon', html: warnIcon() }), this.title, this.message, this.retry, this.reload, reset),
    );
  }

  render(title: string, message: string, retry?: () => void): void {
    this.action = retry ?? null;
    setText(this.title, title);
    setText(this.message, message);
    show(this.retry, !!retry);
    // With a specific retry, a plain reload is secondary; otherwise it leads.
    this.reload.classList.toggle('sb-btn-primary', !retry);
  }

  show(): void {}

  defaultFocus(): HTMLElement {
    return this.action ? this.retry : this.reload;
  }
}
