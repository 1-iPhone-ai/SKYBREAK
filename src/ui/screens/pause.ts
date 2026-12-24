import type { GameModeKind, Ruleset } from '../../sim/types';
import { h, setText, show } from '../dom';
import type { ScreenView, UiEnv } from '../env';
import { button } from '../widgets';
import { menuHints, MODE_COPY } from './home';

export class PauseScreen implements ScreenView {
  readonly el: HTMLElement;
  private readonly resume: HTMLButtonElement;
  private readonly restart: HTMLButtonElement;
  private readonly rematch: HTMLButtonElement;
  private readonly materials: HTMLButtonElement;
  private unlimited: boolean | undefined;
  private readonly prompt = h('p', 'sb-sub sb-pause-prompt');
  private readonly badge = h('span', 'sb-badge');
  private readonly hints;
  private kind: GameModeKind = 'solo';
  private ruleset: Ruleset = 'build';

  constructor(env: UiEnv) {
    this.hints = menuHints(env);
    this.resume = button('Resume', () => env.callbacks.resume(), { class: 'sb-btn sb-btn-primary sb-btn-wide' });
    this.restart = button('Restart', () => env.callbacks.restart(), { class: 'sb-btn sb-btn-wide' });
    this.rematch = button('Rematch same seed', () => env.callbacks.rematch(), { class: 'sb-btn sb-btn-wide' });
    this.materials = button('', () => {
      if (this.unlimited === undefined) return;
      env.callbacks.setUnlimited?.(!this.unlimited);
      this.setUnlimited(!this.unlimited);
    }, { class: 'sb-btn sb-btn-wide' });
    show(this.materials, false);
    this.el = h(
      'section',
      'sb-screen sb-pause sb-dim',
      h(
        'div',
        'sb-panel sb-dialog',
        this.badge,
        h('h1', { class: 'sb-heading', text: 'Paused' }),
        this.prompt,
        this.resume,
        button('Settings', () => env.go('settings'), { class: 'sb-btn sb-btn-wide' }),
        this.restart,
        this.rematch,
        this.materials,
        button('Quit to menu', () => env.callbacks.quitToHome(), { class: 'sb-btn sb-btn-wide sb-btn-quiet', sound: 'back' }),
        this.hints.el,
      ),
    );
  }

  setContext(kind: GameModeKind, ruleset: Ruleset): void {
    this.kind = kind;
    this.ruleset = ruleset;
  }

  setUnlimited(unlimited: boolean | undefined): void {
    this.unlimited = unlimited;
    show(this.materials, unlimited !== undefined);
    setText(this.materials, `Unlimited materials: ${unlimited ? 'On' : 'Off'}`);
  }

  setPrompt(text: string): void {
    setText(this.prompt, text);
  }

  show(): void {
    const label = this.kind === 'solo' ? 'Solo' : this.kind === 'drill' ? '1v1 drill' : 'Practice';
    setText(this.badge, `${label} · ${MODE_COPY[this.ruleset].name}`);
    setText(this.restart, this.kind === 'practice' ? 'Restart course' : this.kind === 'drill' ? 'New duel (new seed)' : 'New match');
    show(this.rematch, this.kind !== 'practice');
    this.hints.refresh();
  }

  defaultFocus(): HTMLElement {
    return this.resume;
  }
}
