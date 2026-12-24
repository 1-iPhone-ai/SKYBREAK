/** What screens and overlays need from the UI shell (avoids import cycles). */
import type { Settings } from '../app/settings';
import type { BindingContext, InputAction, InputSystem, UiAction } from '../input/types';
import type { Ruleset } from '../sim/types';
import type { FocusNav } from './focus';
import { actionContext } from './logic';
import type { Screen, UiCallbacks } from './types';

export interface UiEnv {
  readonly callbacks: UiCallbacks;
  readonly input: InputSystem;
  readonly nav: FocusNav;
  settings(): Settings;
  /** The mode chosen on the home / practice screens. */
  ruleset(): Ruleset;
  setRuleset(r: Ruleset): void;
  go(screen: Screen): void;
  /** Leaves settings or practice toward where they were opened from. */
  back(): void;
  /** Tells the app a setting changed (it saves and applies it). */
  commitSettings(): void;
}

export interface ScreenView {
  readonly el: HTMLElement;
  /** Refresh dynamic content when the screen appears. */
  show(): void;
  hide?(): void;
  defaultFocus(): HTMLElement | null;
  /** Screen-specific handling before generic navigation. */
  navigate?(a: UiAction): boolean;
}

/** Current-device glyph for an action, looking in its binding context first. */
export function glyphFor(input: InputSystem, action: InputAction, context?: BindingContext): string {
  const ctx = context ?? actionContext(action);
  return input.glyph(action, ctx) || input.glyph(action);
}

/** Whether the control `glyphFor` names has to be held for this action. */
export function holdFor(input: InputSystem, action: InputAction, context?: BindingContext): boolean {
  const ctx = context ?? actionContext(action);
  return input.glyph(action, ctx) ? input.needsHold(action, ctx) : input.needsHold(action);
}
