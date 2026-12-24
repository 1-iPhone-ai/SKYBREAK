/** Fake window, document and gamepads for input tests. */
export class FakeTarget {
  private readonly listeners = new Map<string, Set<(e: any) => void>>();
  addEventListener(type: string, fn: (e: any) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (e: any) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type: string, init: Record<string, unknown> = {}) {
    const e = {
      type,
      target: null as unknown,
      defaultPrevented: false,
      preventDefault() {
        e.defaultPrevented = true;
      },
      ...init,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e);
    return e;
  }
}

export class FakeDocument extends FakeTarget {
  pointerLockElement: unknown = null;
  visibilityState = 'visible';
  focused = true;
  hasFocus(): boolean {
    return this.focused;
  }
  exitPointerLock(): void {
    this.pointerLockElement = null;
    this.dispatch('pointerlockchange');
  }
}

export interface FakePad {
  id: string;
  index: number;
  connected: boolean;
  axes: number[];
  buttons: { pressed: boolean; value: number }[];
}

export const DUALSENSE = 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)';
export const XBOX = 'Xbox 360 Controller (XInput STANDARD GAMEPAD)';
export const BTN = { cross: 0, circle: 1, square: 2, triangle: 3, l1: 4, r1: 5, l2: 6, r2: 7, create: 8, options: 9, l3: 10, r3: 11, up: 12, down: 13, left: 14, right: 15 };

export const makePad = (id = DUALSENSE, index = 0): FakePad => ({
  id,
  index,
  connected: true,
  axes: [0, 0, 0, 0],
  buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })),
});
