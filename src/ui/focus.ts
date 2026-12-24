/**
 * Virtual focus for keyboard and controller menu navigation. Native focus is
 * never used (buttons are tabindex -1), so a key press cannot both click a
 * focused button and arrive as a UiAction.
 */
import { pickSpatial, wrapSpatial, type Box, type Dir } from './logic';

/** Widgets such as sliders consume left/right instead of moving focus. */
export type Adjuster = (dir: 1 | -1) => void;

const adjusters = new WeakMap<Element, Adjuster>();

export function setAdjuster(el: HTMLElement, fn: Adjuster): void {
  adjusters.set(el, fn);
}

function usable(el: HTMLElement): boolean {
  if ((el as HTMLButtonElement).disabled || el.closest('[hidden]')) return false;
  return el.getClientRects().length > 0;
}

export function focusables(scope: HTMLElement): HTMLElement[] {
  return Array.from(scope.querySelectorAll<HTMLElement>('[data-nav]')).filter(usable);
}

/**
 * Positions as if every scroll area were fully unrolled. On screen, rows
 * scrolled out of view lie "below" a fixed footer, which would strand it.
 */
function layoutBoxes(scope: HTMLElement, list: readonly HTMLElement[]): Box[] {
  const seen = new Set<Element>();
  const scrollers: { el: Element; bottom: number; scrolled: number; hidden: number }[] = [];
  for (const item of list) {
    for (let p = item.parentElement; p && !seen.has(p); p = p === scope ? null : p.parentElement) {
      seen.add(p);
      const hidden = p.scrollHeight - p.clientHeight;
      if (hidden > 1 && /auto|scroll/.test(getComputedStyle(p).overflowY)) {
        scrollers.push({ el: p, bottom: p.getBoundingClientRect().bottom, scrolled: p.scrollTop, hidden });
      }
    }
  }
  return list.map((item) => {
    const r = item.getBoundingClientRect();
    let y = r.top;
    for (const s of scrollers) {
      if (s.el.contains(item)) y += s.scrolled;
      else if (r.top >= s.bottom - 1) y += s.hidden;
    }
    return { x: r.left, y, w: r.width, h: r.height };
  });
}

export class FocusNav {
  private el: HTMLElement | null = null;

  constructor(private readonly onMove: (el: HTMLElement) => void = () => {}) {}

  get current(): HTMLElement | null {
    return this.el;
  }

  set(el: HTMLElement | null, scroll = true): void {
    if (el === this.el) {
      if (el && !el.classList.contains('is-focus')) el.classList.add('is-focus');
      return;
    }
    this.el?.classList.remove('is-focus');
    this.el?.dispatchEvent(new CustomEvent('sb-blur', { bubbles: true }));
    this.el = el;
    if (!el) return;
    el.classList.add('is-focus');
    el.dispatchEvent(new CustomEvent('sb-focus', { bubbles: true }));
    if (scroll) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    this.onMove(el);
  }

  /** Keeps the focus inside `scope`, choosing `preferred` or the first item. */
  ensure(scope: HTMLElement, preferred?: HTMLElement | null): void {
    if (this.el && scope.contains(this.el) && usable(this.el)) {
      this.el.classList.add('is-focus');
      return;
    }
    const target = preferred && scope.contains(preferred) && usable(preferred) ? preferred : focusables(scope)[0];
    this.set(target ?? null, false);
    target?.scrollIntoView({ block: 'nearest' });
  }

  /** Moves focus spatially (or adjusts a widget). Returns false if nothing happened. */
  move(scope: HTMLElement, dir: Dir): boolean {
    const list = focusables(scope);
    if (!list.length) return false;
    const from = this.el ? list.indexOf(this.el) : -1;
    if (from < 0) {
      this.set(list[0]!);
      return true;
    }
    if ((dir === 'left' || dir === 'right') && this.el) {
      const adjust = adjusters.get(this.el);
      if (adjust) {
        adjust(dir === 'right' ? 1 : -1);
        return true;
      }
    }
    const boxes = layoutBoxes(scope, list);
    let next = pickSpatial(boxes, from, dir);
    if (next < 0) next = wrapSpatial(boxes, from, dir);
    if (next < 0) return false;
    this.set(list[next]!);
    return true;
  }

  activate(scope: HTMLElement): boolean {
    if (!this.el || !scope.contains(this.el) || !usable(this.el)) {
      this.ensure(scope);
      return false;
    }
    this.el.click();
    return true;
  }
}
