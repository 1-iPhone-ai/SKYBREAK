/** How an on-screen control looks, shared by the match overlay and the layout editor. */
import { h, icon, setHtml, setStyle, setText, show } from '../dom';
import { chevronLeft, chevronRight, pauseIcon, pickIcon, pieceIcon, pinIcon } from '../icons';
import { TOUCH_CONTROLS, type Placed, type TouchId } from './layout';

/** Visible captions where the full name does not fit, or the icon says it all. */
const CAPTION: Partial<Record<TouchId, string>> = { stick: '', swapShoulder: 'Side', prevSlot: '', nextSlot: '', pause: '' };

const ICON: Partial<Record<TouchId, () => string>> = {
  melee: pickIcon,
  prevSlot: chevronLeft,
  nextSlot: chevronRight,
  pause: pauseIcon,
  map: pinIcon,
  wall: () => pieceIcon('wall'),
  floor: () => pieceIcon('floor'),
  ramp: () => pieceIcon('ramp'),
  roof: () => pieceIcon('roof'),
};

export interface ControlView {
  readonly el: HTMLButtonElement;
  /** Changes the icon and caption (a button may name what it will do). */
  face(caption?: string, iconMarkup?: string): void;
  place(at: Placed): void;
  /** The stick's knob, as an offset from the centre in pixels. */
  knob(dx: number, dy: number): void;
}

export function controlView(id: TouchId): ControlView {
  const picture = icon('', 'sb-touch-icon');
  const text = h('span', 'sb-touch-text');
  const knob = id === 'stick' ? h('span', 'sb-touch-knob') : null;
  const el = h(
    'button',
    { class: `sb-touch-control sb-touch-${id}`, attrs: { type: 'button', tabindex: '-1', 'aria-label': TOUCH_CONTROLS[id].name } },
    knob,
    picture,
    text,
  );
  const view: ControlView = {
    el,
    face(caption = CAPTION[id] ?? TOUCH_CONTROLS[id].name, markup = ICON[id]?.() ?? '') {
      setHtml(picture, markup);
      show(picture, markup !== '');
      setText(text, caption);
      show(text, caption !== '');
    },
    place({ x, y, size }) {
      setStyle(el, '--d', `${size.toFixed(1)}px`);
      setStyle(el, 'left', `${(x - size / 2).toFixed(1)}px`);
      setStyle(el, 'top', `${(y - size / 2).toFixed(1)}px`);
    },
    knob(dx, dy) {
      if (knob) setStyle(knob, 'translate', `${dx.toFixed(1)}px ${dy.toFixed(1)}px`);
    },
  };
  view.face();
  return view;
}
