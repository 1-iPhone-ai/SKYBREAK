/** Button-prompt labels (text only, no artwork) and controller family detection. */
import type { PadKind } from './types';

const PLAYSTATION = ['✕', '○', '□', '△', 'L1', 'R1', 'L2', 'R2', 'Create', 'Options', 'L3', 'R3', '↑', '↓', '←', '→', 'PS', 'Touchpad'];
const XBOX = ['A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'View', 'Menu', 'LS', 'RS', '↑', '↓', '←', '→', 'Guide', 'Share'];

/** Label shown for movement and camera sticks, which are not remappable buttons. */
export const LEFT_STICK_GLYPH = 'L stick';

export function padGlyph(button: number, kind: PadKind): string {
  return (kind === 'dualsense' ? PLAYSTATION : XBOX)[button] ?? `B${button}`;
}

/** Guesses the controller family from `Gamepad.id` (formats differ per browser). */
export function detectPadKind(id: string): PadKind {
  const s = id.toLowerCase();
  if (/xbox|xinput|045e/.test(s)) return 'xbox';
  if (/054c|dualsense|dualshock|playstation|sony/.test(s) || s.startsWith('wireless controller')) return 'dualsense';
  return 'generic';
}

const KEY_NAMES: Readonly<Record<string, string>> = {
  Space: 'Space',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Ctrl',
  ControlRight: 'Ctrl',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  Tab: 'Tab',
  Escape: 'Esc',
  Enter: 'Enter',
  NumpadEnter: 'Num Enter',
  Backspace: 'Backspace',
  CapsLock: 'Caps',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Mouse0: 'LMB',
  Mouse1: 'MMB',
  Mouse2: 'RMB',
  Mouse3: 'Mouse 4',
  Mouse4: 'Mouse 5',
  WheelUp: 'Wheel ↑',
  WheelDown: 'Wheel ↓',
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

/** Keys whose printed character depends on the keyboard layout. */
const LAYOUT_DEPENDENT = /^(Key[A-Z]|Backquote|Minus|Equal|Bracket(Left|Right)|Backslash|Semicolon|Quote|Comma|Period|Slash)$/;

/**
 * Short label for a binding code (`KeyboardEvent.code`, 'Mouse0', 'WheelUp').
 * `layout` maps codes to the characters printed on the player's keyboard.
 */
export function keyGlyph(code: string, layout?: ReadonlyMap<string, string> | null): string {
  if (LAYOUT_DEPENDENT.test(code)) {
    const printed = layout?.get(code);
    if (printed) return printed.toUpperCase();
  }
  const named = KEY_NAMES[code];
  if (named !== undefined) return named;
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  return code;
}
