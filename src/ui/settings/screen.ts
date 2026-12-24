import { bindingKey } from '../../input/bindings';
import { defaultSettings, type Settings } from '../../app/settings';
import type { BindingContext, BindingRow, UiAction } from '../../input/types';
import { h, setText, show } from '../dom';
import { glyphFor, type ScreenView, type UiEnv } from '../env';
import { button, choice, glyph, segmented, slider, toggle, type Control } from '../widgets';
import { menuHints } from '../screens/home';
import { ControlsPanel } from './controls';
import { formatNumber, resetTab, SETTINGS_TABS, type SettingRow, type TabId } from './schema';
import { StickPreview } from './sticks';

const CAPTURE_TIMEOUT_MS = 8000;

export class SettingsScreen implements ScreenView {
  readonly el: HTMLElement;
  private tab: TabId = 'controls';
  private readonly body = h('div', 'sb-settings-body');
  private readonly tabBar: Control;
  private readonly tabPrev = glyph('', 'sb-tab-glyph');
  private readonly tabNext = glyph('', 'sb-tab-glyph');
  private readonly hints;
  private readonly message = h('p', { class: 'sb-settings-message', attrs: { role: 'status' } });
  private readonly captureTitle = h('h2', 'sb-heading');
  private readonly captureText = h('p', 'sb-sub');
  private readonly captureModal: HTMLElement;
  private controlsOnTab: Control[] = [];
  private controls: ControlsPanel | null = null;
  private sticks: StickPreview | null = null;
  private visible = false;
  private captureToken = 0;
  private captureTimer: ReturnType<typeof setTimeout> | undefined;
  private capturingNow = false;
  private quietUntil = 0;

  constructor(private readonly env: UiEnv) {
    this.tabBar = segmented<TabId>(
      SETTINGS_TABS.map((t) => ({ value: t.id, label: t.label })),
      () => this.tab,
      (t) => this.open(t),
      'sb-tabs',
    );
    this.hints = menuHints(env);
    const cancel = button('Cancel', () => this.cancelCapture(), { class: 'sb-btn', sound: 'back' });
    this.captureModal = h(
      'div',
      { class: 'sb-capture', attrs: { role: 'dialog', 'aria-modal': 'true' } },
      h('div', 'sb-panel sb-dialog', this.captureTitle, this.captureText, h('p', { class: 'sb-muted', text: 'Cancels by itself after a few seconds.' }), cancel),
    );
    show(this.captureModal, false);
    const back = button('Back', () => env.back(), { class: 'sb-btn', sound: 'back' });
    const reset = button('Reset this tab', () => this.resetCurrentTab(), { class: 'sb-btn sb-btn-quiet' });
    this.el = h(
      'section',
      'sb-screen sb-settings sb-dim',
      h(
        'div',
        'sb-panel sb-settings-panel',
        h('header', 'sb-settings-head', h('h1', { class: 'sb-heading', text: 'Settings' }), h('div', 'sb-tabs-wrap', this.tabPrev, this.tabBar.el, this.tabNext)),
        this.body,
        h('footer', 'sb-settings-foot', back, reset, this.message, this.hints.el),
      ),
      this.captureModal,
    );
  }

  get capturing(): boolean {
    return this.capturingNow;
  }

  /** True briefly after a capture, so the captured press does not also navigate. */
  get quiet(): boolean {
    return performance.now() < this.quietUntil;
  }

  show(): void {
    this.visible = true;
    setText(this.message, '');
    this.open(this.tab);
  }

  hide(): void {
    this.visible = false;
    this.cancelCapture();
    this.controls?.stop();
    this.sticks?.stop();
  }

  /** Re-reads every value (after settings or bindings change). */
  refresh(): void {
    for (const c of this.controlsOnTab) c.refresh();
    this.controls?.refresh();
    this.sticks?.refresh();
    this.refreshGlyphs();
  }

  private refreshGlyphs(): void {
    setText(this.tabPrev, glyphFor(this.env.input, 'uiTabPrev', 'menu'));
    setText(this.tabNext, glyphFor(this.env.input, 'uiTabNext', 'menu'));
    this.hints.refresh();
  }

  private open(tab: TabId): void {
    const changed = tab !== this.tab;
    this.tab = tab;
    this.tabBar.refresh();
    this.controls?.stop();
    this.sticks?.stop();
    this.controls = null;
    this.sticks = null;
    this.controlsOnTab = [];
    const def = SETTINGS_TABS.find((t) => t.id === tab)!;
    const groups: HTMLElement[] = def.groups.map((g) =>
      h('fieldset', g.wide ? 'sb-group is-wide' : 'sb-group', h('legend', { class: 'sb-label', text: g.title }), ...g.rows.map((r) => this.row(r))),
    );
    const extra: HTMLElement[] = [];
    if (tab === 'controls') {
      this.controls = new ControlsPanel(this.env, {
        capture: (device, context, row, append) => this.startCapture(device, context, row, append),
        changed: () => this.env.commitSettings(),
      });
      extra.push(this.controls.el);
      // First on a touch screen, where the key diagrams matter least.
      if (this.env.input.device() === 'touch') groups.unshift(this.touchGroup());
      else groups.push(this.touchGroup());
    }
    if (tab === 'aim') {
      this.sticks = new StickPreview(this.env);
      // The preview fills the space under the shorter mouse column.
      groups[1] = h('div', 'sb-stack', groups[1]!, this.sticks.el);
    }
    this.body.replaceChildren(...groups, ...extra);
    this.body.dataset.tab = tab;
    this.refreshGlyphs();
    if (this.visible) {
      this.controls?.start();
      this.sticks?.start();
    }
    if (changed) this.body.scrollTop = 0;
  }

  private touchGroup(): HTMLElement {
    const label = h('span', 'sb-row-label', 'Touch layout', h('small', { class: 'sb-row-help', text: 'Move and resize the on-screen controls.' }));
    const edit = button('Edit layout', () => this.env.go('touchLayout'), { class: 'sb-btn sb-btn-small' });
    return h('fieldset', 'sb-group', h('legend', { class: 'sb-label', text: 'Touch' }), h('div', 'sb-row', label, edit));
  }

  private row(r: SettingRow): HTMLElement {
    const st = () => this.env.settings();
    const change = (mutate: (s: Settings) => void) => {
      mutate(st());
      this.env.commitSettings();
      this.refresh();
    };
    const label = h('span', 'sb-row-label', r.label, r.help ? h('small', { class: 'sb-row-help', text: r.help }) : null);
    let control: HTMLElement;
    switch (r.type) {
      case 'slider': {
        const c = slider({
          label: r.label,
          min: r.min,
          max: r.max,
          step: r.step,
          get: () => st()[r.key],
          set: (v) => change((s) => (s[r.key] = v)),
          format: (v) => formatNumber(r.format, v),
        });
        this.controlsOnTab.push(c);
        control = c.el;
        break;
      }
      case 'toggle': {
        const c = toggle(r.label, () => st()[r.key], (v) => change((s) => (s[r.key] = v)));
        this.controlsOnTab.push(c);
        control = c.el;
        break;
      }
      case 'choice': {
        const c = choice<string | number>(
          r.label,
          r.options,
          () => st()[r.key],
          (v) => change((s) => ((s as unknown as Record<string, unknown>)[r.key] = v)),
        );
        this.controlsOnTab.push(c);
        control = c.el;
        break;
      }
      case 'deviceToggle': {
        const make = (d: 'kbm' | 'gamepad', name: string) => {
          const c = toggle(`${r.label} (${name})`, () => st()[r.key][d], (v) => change((s) => (s[r.key] = { ...s[r.key], [d]: v })));
          this.controlsOnTab.push(c);
          return h('div', 'sb-device', h('span', { class: 'sb-device-name', text: name }), c.el);
        };
        control = h('div', 'sb-devices', make('kbm', 'Keyboard & mouse'), make('gamepad', 'Controller'));
        break;
      }
      case 'deviceHold': {
        const make = (d: 'kbm' | 'gamepad', name: string) => {
          const c = choice<'hold' | 'toggle'>(
            `${r.label} (${name})`,
            [
              { value: 'hold', label: 'Hold' },
              { value: 'toggle', label: 'Toggle' },
            ],
            () => st()[r.key][d],
            (v) => change((s) => (s[r.key] = { ...s[r.key], [d]: v })),
          );
          this.controlsOnTab.push(c);
          return h('div', 'sb-device', h('span', { class: 'sb-device-name', text: name }), c.el);
        };
        control = h('div', 'sb-devices', make('kbm', 'Keyboard & mouse'), make('gamepad', 'Controller'));
        break;
      }
    }
    return h('div', `sb-row sb-row-${r.type}`, label, control);
  }

  private resetCurrentTab(): void {
    const def = SETTINGS_TABS.find((t) => t.id === this.tab)!;
    resetTab(this.env.settings(), defaultSettings(), def);
    if (this.tab === 'controls') {
      this.env.input.resetBindings();
      this.env.settings().touchLayout = {};
    }
    this.env.commitSettings();
    this.refresh();
    setText(this.message, `${def.label} settings restored to defaults.`);
  }

  private startCapture(device: 'kbm' | 'gamepad', context: BindingContext, row: BindingRow, append: boolean): void {
    this.cancelCapture();
    const token = ++this.captureToken;
    this.capturingNow = true;
    setText(this.captureTitle, device === 'gamepad' ? 'Press a controller button' : 'Press a key or mouse button');
    setText(this.captureText, append ? `Another control for “${row.label}”; the current one stays.` : `New binding for “${row.label}”.`);
    show(this.captureModal, true);
    this.captureTimer = setTimeout(() => {
      this.env.input.cancelCapture();
      this.finishCapture(token, { ok: false }, append);
    }, CAPTURE_TIMEOUT_MS);
    const key = device === 'kbm' ? bindingKey(context, row.action) : null;
    this.env.input.capture(device, context, row.action, (result) => this.finishCapture(token, result, append, key), { append });
  }

  private finishCapture(token: number, result: { ok: boolean; conflict?: string }, append: boolean, key: string | null = null): void {
    if (token !== this.captureToken || !this.capturingNow) return;
    this.closeCapture();
    this.quietUntil = performance.now() + 250;
    const saved = append ? 'Binding added' : 'Binding saved';
    // Nothing is freed when adding, so a clashing action loses the control instead of swapping.
    const moved = append ? 'Taken from' : 'Swapped with';
    if (result.ok) setText(this.message, result.conflict ? `${saved}. ${moved} ${result.conflict}.` : `${saved}.`);
    else setText(this.message, result.conflict ? `Not bound: already used by ${result.conflict}.` : 'Binding unchanged.');
    // A page cannot cancel Ctrl+W, Ctrl+T or Ctrl+N, so say so where Ctrl is bound.
    if (result.ok && key && this.env.settings().keyBindings[key]?.some((c) => c.startsWith('Control'))) {
      this.message.append(' Ctrl with W, T or N is a browser shortcut the game cannot block: it can close the tab mid-match.');
    }
    if (result.ok) this.env.commitSettings();
    else if (result.conflict) this.env.callbacks.sound('error');
    this.controls?.refresh();
  }

  private cancelCapture(): void {
    if (!this.capturingNow) return;
    this.captureToken++;
    this.env.input.cancelCapture();
    this.closeCapture();
  }

  private closeCapture(): void {
    this.capturingNow = false;
    clearTimeout(this.captureTimer);
    show(this.captureModal, false);
  }

  navigate(a: UiAction): boolean {
    if (a.type === 'tabNext' || a.type === 'tabPrev') {
      const i = SETTINGS_TABS.findIndex((t) => t.id === this.tab);
      const next = SETTINGS_TABS[(i + (a.type === 'tabNext' ? 1 : -1) + SETTINGS_TABS.length) % SETTINGS_TABS.length]!;
      this.open(next.id);
      this.env.callbacks.sound('move');
      this.env.nav.set(this.defaultFocus());
      return true;
    }
    return false;
  }

  defaultFocus(): HTMLElement | null {
    return this.body.querySelector<HTMLElement>('[data-nav]') ?? this.tabBar.el.querySelector<HTMLElement>('[data-nav]');
  }
}
