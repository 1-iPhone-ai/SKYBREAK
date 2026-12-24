/** Controls tab: binding diagram, per-context binding list and remapping. */
import type { BindingContext, BindingRow, PadKind } from '../../input/types';
import { h, setClass } from '../dom';
import type { UiEnv } from '../env';
import { focusables } from '../focus';
import { button, glyph, segmented, type Control } from '../widgets';
import { gamepadDiagram, keyboardDiagram, type Diagram } from './diagrams';

type BindDevice = 'kbm' | 'gamepad';

const CONTEXTS: { value: BindingContext; label: string }[] = [
  { value: 'combat', label: 'Combat' },
  { value: 'build', label: 'Build' },
  { value: 'edit', label: 'Edit' },
  { value: 'inventory', label: 'Inventory' },
  { value: 'menu', label: 'Menus' },
];

export interface ControlsHooks {
  /** Wait for a physical press and bind it (the screen shows the modal). `append` keeps the current controls. */
  capture(device: BindDevice, context: BindingContext, row: BindingRow, append: boolean): void;
  /** Bindings changed: persist them. */
  changed(): void;
}

export class ControlsPanel {
  readonly el: HTMLElement;
  private device: BindDevice;
  private context: BindingContext = 'combat';
  private diagram: Diagram;
  private diagramKey: string;
  private readonly diagramBox = h('div', 'sb-diagram');
  private readonly list = h('div', 'sb-bind-list');
  private readonly deviceControl: Control;
  private readonly contextControl: Control;
  private readonly footer = h('div', 'sb-bind-footer');
  private lastRows = '';
  private running = false;

  constructor(
    private readonly env: UiEnv,
    private readonly hooks: ControlsHooks,
  ) {
    this.device = env.input.device() === 'gamepad' ? 'gamepad' : 'kbm';
    this.deviceControl = segmented<BindDevice>(
      [
        { value: 'kbm', label: 'Keyboard & mouse' },
        { value: 'gamepad', label: 'Controller' },
      ],
      () => this.device,
      (d) => {
        this.device = d;
        this.refresh();
      },
    );
    this.contextControl = segmented<BindingContext>(
      CONTEXTS,
      () => this.context,
      (c) => {
        this.context = c;
        this.refresh();
      },
      'sb-segmented sb-segmented-small',
    );
    this.diagramKey = '';
    this.diagram = this.makeDiagram();
    this.el = h(
      'div',
      'sb-controls',
      h('div', 'sb-controls-bar', this.deviceControl.el, this.contextControl.el),
      this.diagramBox,
      this.list,
      this.footer,
    );
    this.refresh();
  }

  private padKind(): PadKind {
    return this.env.input.padKind() ?? 'generic';
  }

  private makeDiagram(): Diagram {
    this.diagram?.stop();
    this.diagramKey = this.device === 'kbm' ? 'kbm' : `pad:${this.padKind()}`;
    const d = this.device === 'kbm' ? keyboardDiagram() : gamepadDiagram(this.padKind());
    this.diagramBox.replaceChildren(d.el);
    if (this.running) d.start();
    return d;
  }

  refresh(): void {
    this.deviceControl.refresh();
    this.contextControl.refresh();
    const key = this.device === 'kbm' ? 'kbm' : `pad:${this.padKind()}`;
    if (key !== this.diagramKey) this.diagram = this.makeDiagram();
    const rows = this.env.input.listBindings(this.device, this.context);
    this.diagram.update(rows);
    const sig = `${this.device}|${this.context}|${JSON.stringify(rows)}`;
    if (sig === this.lastRows) return;
    this.lastRows = sig;
    const focused = this.env.nav.current?.dataset.key;
    this.list.replaceChildren(...rows.map((r) => this.renderRow(r)));
    if (!rows.length) this.list.append(h('p', { class: 'sb-muted', text: 'Nothing to bind here.' }));
    this.footer.replaceChildren(
      button(
        this.device === 'kbm' ? 'Reset keyboard & mouse bindings' : 'Reset controller bindings',
        () => {
          this.env.input.resetBindings(this.device);
          this.lastRows = '';
          this.refresh();
          this.hooks.changed();
        },
        { class: 'sb-btn sb-btn-small' },
      ),
    );
    if (focused) {
      const same = focusables(this.el).find((e) => e.dataset.key === focused);
      if (same) this.env.nav.set(same, false);
    }
  }

  private renderRow(row: BindingRow): HTMLElement {
    const keys = h(
      'span',
      'sb-bind-keys',
      ...(row.glyphs.length ? row.glyphs.map((g) => glyph(g)) : [h('span', { class: 'sb-unbound', text: 'Unbound' })]),
      row.gesture && row.gesture !== 'press' ? h('small', { class: 'sb-gesture', text: row.gesture }) : null,
    );
    const actions = h('span', 'sb-bind-actions');
    if (row.remappable) {
      const rebind = button('Rebind', () => this.hooks.capture(this.device, this.context, row, false), { class: 'sb-btn sb-btn-small' });
      rebind.dataset.key = `${row.action}:rebind`;
      rebind.setAttribute('aria-label', `Rebind ${row.label}`);
      actions.append(rebind);
      // A second control for the same action (say Ctrl beside C), where Rebind would replace.
      if (row.codes.length) {
        const add = button(this.device === 'kbm' ? 'Add key' : 'Add button', () => this.hooks.capture(this.device, this.context, row, true), {
          class: 'sb-btn sb-btn-small sb-btn-quiet',
        });
        add.dataset.key = `${row.action}:add`;
        add.setAttribute('aria-label', `Add another control for ${row.label}`);
        actions.append(add);
      }
      const reset = button(
        'Reset',
        () => {
          this.env.input.resetBinding(this.device, this.context, row.action);
          this.lastRows = '';
          this.refresh();
          this.hooks.changed();
        },
        { class: 'sb-btn sb-btn-small sb-btn-quiet' },
      );
      reset.dataset.key = `${row.action}:reset`;
      reset.setAttribute('aria-label', `Reset ${row.label}`);
      actions.append(reset);
    } else {
      actions.append(h('span', { class: 'sb-fixed', text: 'Fixed' }));
    }
    const el = h('div', 'sb-bind-row', h('span', { class: 'sb-bind-action', text: row.label }), keys, actions);
    const light = (on: boolean) => {
      this.diagram.highlight(on ? row.codes : []);
      setClass(el, 'is-active', on);
    };
    el.addEventListener('pointerenter', () => light(true));
    el.addEventListener('pointerleave', () => light(false));
    el.addEventListener('sb-focus', () => light(true));
    el.addEventListener('sb-blur', () => light(false));
    return el;
  }

  /** Live input lights on the diagram while the tab is visible. */
  start(): void {
    this.running = true;
    this.diagram.start();
  }

  stop(): void {
    this.running = false;
    this.diagram.stop();
  }
}
