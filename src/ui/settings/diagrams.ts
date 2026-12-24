/**
 * Live control diagrams: an original keyboard + mouse drawing and a controller
 * drawing that show current bindings and light up as inputs are pressed.
 */
import type { BindingRow, PadKind } from '../../input/types';
import { s } from '../dom';
import { shortActionName } from '../text';

export interface Diagram {
  readonly el: SVGSVGElement;
  update(rows: BindingRow[]): void;
  /** Emphasises the inputs of the focused binding row. */
  highlight(codes: readonly string[]): void;
  start(): void;
  stop(): void;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text);

function text(x: number, y: number, content: string, cls: string, anchor: 'start' | 'middle' | 'end' = 'middle'): SVGTextElement {
  const t = s('text', { x, y, class: cls, 'text-anchor': anchor });
  t.textContent = content;
  return t;
}

// ---------------------------------------------------------------- keyboard

type KeySpec = [code: string, cap: string, width?: number];

const KEY_ROWS: KeySpec[][] = [
  [['Escape', 'Esc'], ['', '', 0.5], ['F1', 'F1'], ['F2', 'F2'], ['F3', 'F3'], ['F4', 'F4'], ['', '', 0.5], ['F5', 'F5'], ['F6', 'F6'], ['F7', 'F7'], ['F8', 'F8']],
  [['Backquote', '`'], ['Digit1', '1'], ['Digit2', '2'], ['Digit3', '3'], ['Digit4', '4'], ['Digit5', '5'], ['Digit6', '6'], ['Digit7', '7'], ['Digit8', '8'], ['Digit9', '9'], ['Digit0', '0'], ['Minus', '−'], ['Equal', '='], ['Backspace', '⌫', 2]],
  [['Tab', 'Tab', 1.5], ['KeyQ', 'Q'], ['KeyW', 'W'], ['KeyE', 'E'], ['KeyR', 'R'], ['KeyT', 'T'], ['KeyY', 'Y'], ['KeyU', 'U'], ['KeyI', 'I'], ['KeyO', 'O'], ['KeyP', 'P'], ['BracketLeft', '['], ['BracketRight', ']'], ['Backslash', '\\', 1.5]],
  [['CapsLock', 'Caps', 1.75], ['KeyA', 'A'], ['KeyS', 'S'], ['KeyD', 'D'], ['KeyF', 'F'], ['KeyG', 'G'], ['KeyH', 'H'], ['KeyJ', 'J'], ['KeyK', 'K'], ['KeyL', 'L'], ['Semicolon', ';'], ['Quote', '’'], ['Enter', 'Enter', 2.25]],
  [['ShiftLeft', 'Shift', 2.25], ['KeyZ', 'Z'], ['KeyX', 'X'], ['KeyC', 'C'], ['KeyV', 'V'], ['KeyB', 'B'], ['KeyN', 'N'], ['KeyM', 'M'], ['Comma', ','], ['Period', '.'], ['Slash', '/'], ['ShiftRight', 'Shift', 2.75]],
  [['ControlLeft', 'Ctrl', 1.5], ['MetaLeft', 'Meta', 1.25], ['AltLeft', 'Alt', 1.25], ['Space', 'Space', 6.25], ['AltRight', 'Alt', 1.25], ['MetaRight', 'Meta', 1.25], ['ContextMenu', 'Menu'], ['ControlRight', 'Ctrl', 1.25]],
];

/** Mouse inputs and arrow keys, placed to the right of the main block (in units). */
const EXTRA_KEYS: [code: string, cap: string, x: number, y: number, w: number, h: number][] = [
  ['Mouse0', 'LMB', 15.6, 0, 1.3, 1.6],
  ['WheelUp', 'Wheel ▲', 16.95, 0, 1.3, 0.75],
  ['Mouse1', 'MMB', 16.95, 0.8, 1.3, 0.8],
  ['WheelDown', 'Wheel ▼', 16.95, 1.65, 1.3, 0.75],
  ['Mouse2', 'RMB', 18.3, 0, 1.3, 1.6],
  ['Mouse3', 'Side 4', 15.6, 1.65, 1.3, 0.75],
  ['Mouse4', 'Side 5', 15.6, 2.45, 1.3, 0.75],
  ['ArrowUp', '↑', 16.95, 3.8, 1.3, 0.95],
  ['ArrowLeft', '←', 15.6, 4.8, 1.3, 0.95],
  ['ArrowDown', '↓', 16.95, 4.8, 1.3, 0.95],
  ['ArrowRight', '→', 18.3, 4.8, 1.3, 0.95],
];

const U = 40;

export function keyboardDiagram(): Diagram {
  const keys = new Map<string, { g: SVGGElement; act: SVGTextElement; chars: number }>();
  const root = s('svg', { viewBox: `-4 -4 ${19.6 * U + 8} ${5.8 * U + 8}`, class: 'sb-kbd', role: 'img', 'aria-label': 'Keyboard and mouse bindings' });
  const addKey = (code: string, cap: string, x: number, y: number, w: number, h: number) => {
    const g = s('g', { class: 'sb-key', 'data-code': code });
    g.append(s('rect', { x: x + 1.5, y: y + 1.5, width: w - 3, height: h - 3, rx: 5 }));
    g.append(text(x + 6, y + 13, cap, 'sb-key-cap', 'start'));
    const act = text(x + w / 2, y + h - 7, '', 'sb-key-act');
    g.append(act);
    root.append(g);
    keys.set(code, { g, act, chars: Math.max(3, Math.floor((w - 4) / 6.2)) });
  };
  root.append(s('rect', { x: 15.45 * U, y: -2, width: 4.3 * U, height: 3.35 * U, rx: 34, class: 'sb-mouse-body' }));
  let y = 0;
  KEY_ROWS.forEach((row, ri) => {
    const h = ri === 0 ? 0.8 * U : U;
    let x = 0;
    for (const [code, cap, width = 1] of row) {
      if (code) addKey(code, cap, x, y, width * U, h);
      x += width * U;
    }
    y += h;
  });
  for (const [code, cap, x, ky, w, h] of EXTRA_KEYS) addKey(code, cap, x * U, ky * U, w * U, h * U);

  const press = (code: string, down: boolean) => keys.get(code)?.g.classList.toggle('down', down);
  const onKey = (e: KeyboardEvent) => press(e.code, e.type === 'keydown');
  const onMouse = (e: MouseEvent) => press(`Mouse${e.button}`, e.type === 'mousedown');
  const onWheel = (e: WheelEvent) => {
    const code = e.deltaY < 0 ? 'WheelUp' : 'WheelDown';
    press(code, true);
    setTimeout(() => press(code, false), 140);
  };
  let listening = false;

  return {
    el: root,
    update(rows) {
      const byCode = new Map<string, string[]>();
      for (const row of rows) {
        for (const code of row.codes) {
          const list = byCode.get(code) ?? [];
          const name = shortActionName(row.action);
          if (!list.includes(name)) list.push(name);
          byCode.set(code, list);
        }
      }
      for (const [code, k] of keys) {
        const names = byCode.get(code);
        k.g.classList.toggle('bound', !!names);
        k.act.textContent = names ? clip(names.join('/'), k.chars) : '';
      }
    },
    highlight(codes) {
      for (const [code, k] of keys) k.g.classList.toggle('hl', codes.includes(code));
    },
    start() {
      if (listening) return;
      listening = true;
      window.addEventListener('keydown', onKey);
      window.addEventListener('keyup', onKey);
      window.addEventListener('mousedown', onMouse);
      window.addEventListener('mouseup', onMouse);
      window.addEventListener('wheel', onWheel, { passive: true });
    },
    stop() {
      if (!listening) return;
      listening = false;
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKey);
      window.removeEventListener('mousedown', onMouse);
      window.removeEventListener('mouseup', onMouse);
      window.removeEventListener('wheel', onWheel);
      for (const k of keys.values()) k.g.classList.remove('down');
    },
  };
}

// ---------------------------------------------------------------- controller

const PAD_NAMES: Record<PadKind, string[]> = {
  xbox: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS', 'D↑', 'D↓', 'D←', 'D→', 'Guide', 'Share'],
  generic: ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'LS', 'RS', 'D↑', 'D↓', 'D←', 'D→', 'Home', 'Extra'],
  dualsense: ['✕', '○', '□', '△', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3', 'D↑', 'D↓', 'D←', 'D→', 'PS', 'Touchpad'],
};

export function padButtonName(kind: PadKind, index: number): string {
  return PAD_NAMES[kind][index] ?? `B${index}`;
}

export function gamepadDiagram(kind: PadKind): Diagram {
  const sym = kind === 'dualsense';
  const lStick = sym ? [270, 186] : [228, 134];
  const dpad = sym ? [228, 134] : [272, 188];
  const face = [412, 134];
  const rStick = [370, 188];
  const view = sym ? [262, 108] : [296, 134];
  const menu = sym ? [378, 108] : [344, 134];

  const root = s('svg', { viewBox: '0 0 640 300', class: 'sb-pad', role: 'img', 'aria-label': 'Controller bindings' });
  root.append(
    s('path', {
      class: 'sb-pad-body',
      d: 'M215 82C176 82 156 118 146 170L124 258C118 292 146 306 170 286L218 236C228 228 238 226 250 226L390 226C402 226 412 228 422 236L470 286C494 306 522 292 516 258L494 170C484 118 464 82 425 82Z',
    }),
  );

  const buttons = new Map<number, SVGElement[]>();
  const reg = (i: number, el: SVGElement) => {
    buttons.set(i, [...(buttons.get(i) ?? []), el]);
    root.append(el);
    return el;
  };
  const pill = (i: number, x: number, y: number, w: number, h: number, label: string) => {
    const g = s('g', { class: 'sb-pad-btn' }, s('rect', { x, y, width: w, height: h, rx: h / 2 }), text(x + w / 2, y + h / 2 + 4, label, 'sb-pad-cap'));
    reg(i, g);
  };
  const round = (i: number, cx: number, cy: number, r: number, label: string) => {
    const g = s('g', { class: 'sb-pad-btn' }, s('circle', { cx, cy, r }), text(cx, cy + 4, label, 'sb-pad-cap'));
    reg(i, g);
  };
  const names = PAD_NAMES[kind];

  pill(6, 196, 36, 62, 24, names[6]!);
  pill(7, 382, 36, 62, 24, names[7]!);
  pill(4, 188, 66, 76, 14, '');
  pill(5, 376, 66, 76, 14, '');
  if (sym) {
    reg(17, s('g', { class: 'sb-pad-btn' }, s('rect', { x: 282, y: 90, width: 76, height: 44, rx: 8 })));
    pill(8, view[0]! - 6, view[1]! - 9, 12, 18, '');
    pill(9, menu[0]! - 6, menu[1]! - 9, 12, 18, '');
  } else {
    round(8, view[0]!, view[1]!, 8, '');
    round(9, menu[0]!, menu[1]!, 8, '');
  }
  round(16, 320, sym ? 168 : 108, 9, '');

  const [dx, dy] = dpad as [number, number];
  const arm = (i: number, x: number, y: number, w: number, h: number) => reg(i, s('g', { class: 'sb-pad-btn' }, s('rect', { x, y, width: w, height: h, rx: 3 })));
  arm(12, dx - 7, dy - 24, 14, 17);
  arm(13, dx - 7, dy + 7, 14, 17);
  arm(14, dx - 24, dy - 7, 17, 14);
  arm(15, dx + 7, dy - 7, 17, 14);

  const [fx, fy] = face as [number, number];
  round(3, fx, fy - 22, 11, names[3]!);
  round(2, fx - 22, fy, 11, names[2]!);
  round(1, fx + 22, fy, 11, names[1]!);
  round(0, fx, fy + 22, 11, names[0]!);

  const thumbs: SVGCircleElement[] = [];
  [lStick, rStick].forEach((pos, k) => {
    const [cx, cy] = pos as [number, number];
    const ring = s('g', { class: 'sb-pad-btn sb-pad-stick' }, s('circle', { cx, cy, r: 24 }));
    const thumb = s('circle', { cx, cy, r: 14, class: 'sb-pad-thumb' });
    ring.append(thumb);
    thumbs.push(thumb);
    reg(10 + k, ring);
  });

  // Labels in two columns with leader lines to their control.
  type Anchor = { id: number | 'ls' | 'rs'; side: 'l' | 'r'; y: number; to: number[] };
  const anchors: Anchor[] = [
    { id: 6, side: 'l', y: 38, to: [196, 48] },
    { id: 4, side: 'l', y: 68, to: [190, 73] },
    { id: 8, side: 'l', y: 98, to: [view[0]! - 8, view[1]!] },
    { id: 12, side: 'l', y: 138, to: [dx, dy - 18] },
    { id: 14, side: 'l', y: 160, to: [dx - 18, dy] },
    { id: 15, side: 'l', y: 182, to: [dx + 18, dy] },
    { id: 13, side: 'l', y: 204, to: [dx, dy + 18] },
    { id: 'ls', side: 'l', y: 248, to: [lStick[0]!, lStick[1]!] },
    { id: 10, side: 'l', y: 270, to: [lStick[0]!, lStick[1]!] },
    { id: 7, side: 'r', y: 38, to: [444, 48] },
    { id: 5, side: 'r', y: 68, to: [452, 73] },
    { id: 9, side: 'r', y: 98, to: [menu[0]! + 8, menu[1]!] },
    { id: 3, side: 'r', y: 128, to: [fx + 6, fy - 28] },
    { id: 2, side: 'r', y: 150, to: [fx - 22, fy] },
    { id: 1, side: 'r', y: 172, to: [fx + 30, fy] },
    { id: 0, side: 'r', y: 194, to: [fx + 8, fy + 26] },
    { id: 'rs', side: 'r', y: 248, to: [rStick[0]!, rStick[1]!] },
    { id: 11, side: 'r', y: 270, to: [rStick[0]!, rStick[1]!] },
  ];
  if (sym) anchors.push({ id: 17, side: 'r', y: 16, to: [350, 94] });

  const labels = new Map<number, { g: SVGGElement; act: SVGTSpanElement }>();
  for (const a of anchors) {
    const x = a.side === 'l' ? 6 : 634;
    const lineFrom = a.side === 'l' ? 168 : 472;
    const g = s('g', { class: 'sb-pad-label' });
    g.append(s('path', { class: 'sb-pad-lead', d: `M${lineFrom} ${a.y - 4}L${a.to[0]} ${a.to[1]}` }));
    const t = s('text', { x, y: a.y, 'text-anchor': a.side === 'l' ? 'start' : 'end' });
    const key = s('tspan', { class: 'sb-pad-key' });
    const act = s('tspan', { class: 'sb-pad-act', dx: 7 });
    if (a.id === 'ls') {
      key.textContent = 'Left stick';
      act.textContent = 'Move';
    } else if (a.id === 'rs') {
      key.textContent = 'Right stick';
      act.textContent = 'Look';
    } else {
      key.textContent = names[a.id] ?? `B${a.id}`;
      labels.set(a.id, { g, act });
    }
    t.append(key, act);
    g.append(t);
    root.append(g);
  }

  let raf = 0;
  const poll = () => {
    raf = requestAnimationFrame(poll);
    const pad = Array.from(navigator.getGamepads?.() ?? []).find((p): p is Gamepad => !!p);
    for (const [i, els] of buttons) {
      const down = !!pad?.buttons[i]?.pressed;
      for (const el of els) el.classList.toggle('down', down);
    }
    thumbs.forEach((thumb, k) => {
      const [cx, cy] = (k === 0 ? lStick : rStick) as [number, number];
      thumb.setAttribute('cx', String(cx + (pad?.axes[k * 2] ?? 0) * 9));
      thumb.setAttribute('cy', String(cy + (pad?.axes[k * 2 + 1] ?? 0) * 9));
    });
  };

  return {
    el: root,
    update(rows) {
      const byIndex = new Map<number, BindingRow[]>();
      for (const row of rows) {
        for (const code of row.codes) {
          const i = Number(code);
          byIndex.set(i, [...(byIndex.get(i) ?? []), row]);
        }
      }
      const held = (r: BindingRow, name: string) => (r.gesture === 'hold' ? `${name} (hold)` : name);
      for (const [i, l] of labels) {
        const bound = byIndex.get(i);
        l.g.classList.toggle('bound', !!bound);
        // Full labels when they fit, otherwise the short ones used on keys.
        const full = bound?.map((r) => held(r, r.label)).join(' · ') ?? '—';
        const short = bound?.map((r) => held(r, shortActionName(r.action))).join(' · ') ?? '—';
        l.act.textContent = clip(full.length <= 24 ? full : short, 26);
      }
      for (const [i, els] of buttons) for (const el of els) el.classList.toggle('bound', byIndex.has(i));
    },
    highlight(codes) {
      const set = new Set(codes.map(Number));
      for (const [i, els] of buttons) for (const el of els) el.classList.toggle('hl', set.has(i));
      for (const [i, l] of labels) l.g.classList.toggle('hl', set.has(i));
    },
    start() {
      if (!raf) poll();
    },
    stop() {
      cancelAnimationFrame(raf);
      raf = 0;
    },
  };
}
