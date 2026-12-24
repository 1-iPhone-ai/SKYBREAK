/** Focusable menu controls that work with mouse, keyboard, controller and touch. */
import { h, setAttr, setClass, setStyle, setText } from './dom';
import { setAdjuster } from './focus';
import { chevronLeft, chevronRight } from './icons';
import { cycleValue, stepValue } from './logic';

export interface ButtonOptions {
  class?: string;
  /** Click feedback: 'back' for buttons that leave a screen. */
  sound?: 'accept' | 'back';
}

export function button(content: string | Node | (string | Node)[], onPress: () => void, opts: ButtonOptions = {}): HTMLButtonElement {
  const el = h('button', { class: opts.class ?? 'sb-btn', attrs: { type: 'button', tabindex: '-1', 'data-nav': '' } });
  el.append(...(Array.isArray(content) ? content : [content]));
  if (opts.sound) el.dataset.sound = opts.sound;
  // Clicking must not move native focus: Enter/Space would then click twice.
  el.addEventListener('mousedown', (e) => e.preventDefault());
  el.addEventListener('click', onPress);
  return el;
}

export function glyph(label: string, cls = ''): HTMLElement {
  return h('kbd', { class: `sb-glyph ${cls}`, text: label || '·' });
}

/** A key hint: the glyphs (empty ones skipped) followed by what they do. */
export function hint(keys: readonly string[], text: string): HTMLElement {
  return h('span', 'sb-hint', ...keys.filter(Boolean).map((k) => glyph(k)), text);
}

export interface Control {
  el: HTMLElement;
  refresh(): void;
}

export function toggle(label: string, get: () => boolean, set: (v: boolean) => void): Control {
  const state = h('span', 'sb-toggle-state');
  const el = button([h('span', { class: 'sb-switch', attrs: { 'aria-hidden': 'true' } }, h('span', 'sb-switch-knob')), state], () => set(!get()), {
    class: 'sb-ctl sb-toggle',
  });
  el.setAttribute('role', 'switch');
  el.setAttribute('aria-label', label);
  const refresh = () => {
    const on = get();
    setClass(el, 'is-on', on);
    setAttr(el, 'aria-checked', String(on));
    setText(state, on ? 'On' : 'Off');
  };
  setAdjuster(el, (dir) => {
    if (get() !== dir > 0) set(dir > 0);
  });
  refresh();
  return { el, refresh };
}

export interface Option<T> {
  value: T;
  label: string;
  note?: string;
}

export function choice<T>(label: string, options: readonly Option<T>[], get: () => T, set: (v: T) => void): Control {
  const values = options.map((o) => o.value);
  const text = h('span', 'sb-choice-label');
  const note = h('span', 'sb-choice-note');
  const prev = h('span', { class: 'sb-choice-arrow sb-prev', html: chevronLeft() });
  const next = h('span', { class: 'sb-choice-arrow sb-next', html: chevronRight() });
  const el = button([prev, h('span', 'sb-choice-value', text, note), next], () => {}, { class: 'sb-ctl sb-choice' });
  el.setAttribute('aria-label', label);
  el.addEventListener('click', (e) => {
    const back = (e.target as Element).closest('.sb-prev') !== null;
    set(cycleValue(values, get(), back ? -1 : 1));
  });
  const refresh = () => {
    const o = options.find((x) => x.value === get()) ?? options[0]!;
    setText(text, o.label);
    setText(note, o.note ?? '');
  };
  setAdjuster(el, (dir) => set(cycleValue(values, get(), dir)));
  refresh();
  return { el, refresh };
}

export interface SliderSpec {
  label: string;
  min: number;
  max: number;
  step: number;
  get: () => number;
  set: (v: number) => void;
  format: (v: number) => string;
}

export function slider(spec: SliderSpec): Control {
  const fill = h('span', 'sb-slider-fill');
  const knob = h('span', 'sb-slider-knob');
  const track = h('span', 'sb-slider-track', fill, knob);
  const value = h('span', 'sb-slider-value');
  const el = h('div', { class: 'sb-ctl sb-slider', attrs: { 'data-nav': '', role: 'slider', 'aria-label': spec.label, 'aria-valuemin': String(spec.min), 'aria-valuemax': String(spec.max) } }, track, value);
  const refresh = () => {
    const v = spec.get();
    const k = (v - spec.min) / (spec.max - spec.min);
    setStyle(fill, 'width', `${k * 100}%`);
    setStyle(knob, 'left', `${k * 100}%`);
    setText(value, spec.format(v));
    setAttr(el, 'aria-valuenow', String(v));
  };
  const fromPointer = (e: PointerEvent) => {
    const r = track.getBoundingClientRect();
    const k = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const raw = spec.min + k * (spec.max - spec.min);
    const snapped = stepValue(Math.round(raw / spec.step) * spec.step - spec.step, 1, spec.step, spec.min, spec.max);
    if (snapped !== spec.get()) spec.set(snapped);
  };
  track.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    track.setPointerCapture(e.pointerId);
    fromPointer(e);
  });
  track.addEventListener('pointermove', (e) => {
    if (track.hasPointerCapture(e.pointerId)) fromPointer(e);
  });
  setAdjuster(el, (dir) => spec.set(stepValue(spec.get(), dir, spec.step, spec.min, spec.max)));
  refresh();
  return { el, refresh };
}

/** A row of mutually exclusive buttons (tabs, mode switches). */
export function segmented<T>(options: readonly Option<T>[], get: () => T, set: (v: T) => void, cls = 'sb-segmented'): Control {
  const buttons = options.map((o) => {
    const b = button(o.label, () => set(o.value), { class: 'sb-segment' });
    b.dataset.value = String(o.value);
    return b;
  });
  const el = h('div', { class: cls, attrs: { role: 'radiogroup' } }, ...buttons);
  const refresh = () => {
    buttons.forEach((b, i) => {
      const on = options[i]!.value === get();
      setClass(b, 'is-selected', on);
      setAttr(b, 'aria-checked', String(on));
      b.setAttribute('role', 'radio');
    });
  };
  refresh();
  return { el, refresh };
}
