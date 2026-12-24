/**
 * Touch layout editor: drag a control to move it, resize the selected one, or
 * reset everything. Placements are saved with the other settings.
 */
import { clamp } from '../../shared/math';
import type { ActorMode } from '../../sim/types';
import { h, setClass, setText, show } from '../dom';
import type { ScreenView, UiEnv } from '../env';
import { button, segmented, type Control } from '../widgets';
import { controlsInMode, keepInside, placeControl, TOUCH_CONTROLS, TOUCH_IDS, toPlacement, type Placed, type TouchArea, type TouchId } from './layout';
import { controlView, type ControlView } from './view';

const SCALE_STEP = 0.1;
/** Finger travel before a touch on a control counts as moving it. */
const DRAG_SLOP = 6;

interface Drag {
  id: TouchId;
  pointer: number;
  /** Finger position when grabbed, and the control's centre then. */
  from: { x: number; y: number };
  at: Placed;
  to: { x: number; y: number } | null;
}

export class TouchLayoutScreen implements ScreenView {
  readonly el: HTMLElement;
  private readonly stage = h('div', 'sb-touch-stage');
  private readonly views = new Map<TouchId, ControlView>(TOUCH_IDS.map((id) => [id, controlView(id)]));
  private readonly layers: Control;
  private readonly status = h('p', { class: 'sb-touch-status', attrs: { role: 'status' } });
  private readonly smaller: HTMLButtonElement;
  private readonly larger: HTMLButtonElement;
  private readonly done: HTMLButtonElement;
  private mode: ActorMode = 'combat';
  private selected: TouchId | null = null;
  private drag: Drag | null = null;

  /** `unit` is the HUD em, which the default positions beside the minimap and hotbar need. */
  constructor(
    private readonly env: UiEnv,
    private readonly unit: () => number,
  ) {
    this.layers = segmented<ActorMode>(
      [
        { value: 'combat', label: 'Combat' },
        { value: 'build', label: 'Build' },
        { value: 'edit', label: 'Edit' },
      ],
      () => this.mode,
      (mode) => {
        this.mode = mode;
        this.selected = null;
        this.render();
      },
    );
    this.smaller = button('−', () => this.resize(-SCALE_STEP), { class: 'sb-btn sb-btn-small' });
    this.smaller.setAttribute('aria-label', 'Smaller');
    this.larger = button('+', () => this.resize(SCALE_STEP), { class: 'sb-btn sb-btn-small' });
    this.larger.setAttribute('aria-label', 'Larger');
    this.done = button('Done', () => env.back(), { class: 'sb-btn sb-btn-small', sound: 'back' });
    const reset = button('Reset layout', () => this.reset(), { class: 'sb-btn sb-btn-small sb-btn-quiet' });

    for (const [id, view] of this.views) {
      view.el.addEventListener('pointerdown', (e) => this.grab(id, e));
      view.el.addEventListener('pointermove', this.move);
      view.el.addEventListener('pointerup', this.drop);
      view.el.addEventListener('pointercancel', this.drop);
      this.stage.append(view.el);
    }
    this.el = h(
      'section',
      'sb-screen sb-touch-editor sb-dim',
      h(
        'div',
        'sb-panel sb-touch-tools',
        this.layers.el,
        h('div', 'sb-touch-row', this.smaller, this.status, this.larger),
        h('div', 'sb-touch-row', reset, this.done),
      ),
      // Outlines of the HUD the controls should leave clear.
      h('div', { class: 'sb-touch-ghost is-map', text: 'Map' }),
      h('div', { class: 'sb-touch-ghost is-items', text: 'Health and items' }),
      this.stage,
    );
  }

  show(): void {
    this.selected = null;
    window.addEventListener('resize', this.render);
    this.render();
  }

  hide(): void {
    this.drag = null;
    window.removeEventListener('resize', this.render);
  }

  defaultFocus(): HTMLElement {
    return this.done;
  }

  private area(): TouchArea {
    return { width: this.stage.clientWidth, height: this.stage.clientHeight, unit: this.unit() };
  }

  private placed(id: TouchId): Placed {
    return placeControl(id, this.env.settings().touchLayout, this.area());
  }

  private readonly render = (): void => {
    this.layers.refresh();
    const layer = new Set(controlsInMode(this.mode));
    for (const [id, view] of this.views) {
      show(view.el, layer.has(id));
      if (layer.has(id)) view.place(this.placed(id));
      setClass(view.el, 'is-selected', id === this.selected);
    }
    const scale = this.selected ? this.placed(this.selected).scale : null;
    const name = this.selected ? `${TOUCH_CONTROLS[this.selected].name} · ${Math.round(scale! * 100)}%` : 'Drag to move, tap to resize';
    setText(this.status, name);
    this.smaller.disabled = scale === null || scale <= 0.5;
    this.larger.disabled = scale === null || scale >= 2;
  };

  private resize(step: number): void {
    if (!this.selected) return;
    const at = this.placed(this.selected);
    this.save(this.selected, at.x, at.y, clamp(Math.round((at.scale + step) * 10) / 10, 0.5, 2));
  }

  private save(id: TouchId, x: number, y: number, scale: number): void {
    const settings = this.env.settings();
    settings.touchLayout = { ...settings.touchLayout, [id]: toPlacement(x, y, scale, this.area()) };
    this.env.commitSettings();
    this.render();
  }

  private reset(): void {
    this.env.settings().touchLayout = {};
    this.env.commitSettings();
    this.render();
  }

  private grab(id: TouchId, e: PointerEvent): void {
    if (this.drag || e.button > 0) return;
    e.preventDefault();
    this.selected = id;
    this.render();
    this.drag = { id, pointer: e.pointerId, from: { x: e.clientX, y: e.clientY }, at: this.placed(id), to: null };
    this.views.get(id)!.el.setPointerCapture(e.pointerId);
  }

  private readonly move = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || d.pointer !== e.pointerId) return;
    const dx = e.clientX - d.from.x;
    const dy = e.clientY - d.from.y;
    if (!d.to && Math.hypot(dx, dy) < DRAG_SLOP) return;
    d.to = keepInside(d.at.x + dx, d.at.y + dy, d.at.size, this.area());
    this.views.get(d.id)!.place({ ...d.at, ...d.to });
  };

  private readonly drop = (e: PointerEvent): void => {
    const d = this.drag;
    if (!d || d.pointer !== e.pointerId) return;
    this.drag = null;
    if (d.to) this.save(d.id, d.to.x, d.to.y, d.at.scale);
  };
}
