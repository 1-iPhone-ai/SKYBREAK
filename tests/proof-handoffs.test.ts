/**
 * Proof of the control-handoff requirements, end to end: the real App (real
 * input system, UI, modes and simulation on the real island) runs on a small
 * fake DOM, driven by a fake controller, keyboard and mouse. Only the renderer
 * and the audio engine are stubbed. Ammunition, salvage, pieces and items are
 * asserted as exact deltas.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, SETTINGS_KEY, type Settings } from '../src/app/settings';
import { ALL_KEYS, conflictsFor, defaultCodes, effectiveBindings, INPUT_CONTEXTS, liveKeys, remapBinding, resetBinding, splitKey } from '../src/input/bindings';
import { createInputSystem } from '../src/input/input';
import type { InputContext, InputFrameInfo } from '../src/input/types';
import type { ModeController } from '../src/modes/types';
import type { ViewState } from '../src/render/types';
import type { GameEvent } from '../src/sim/events';
import { BUILD, WEAPONS } from '../src/sim/tuning';
import type { Actor, ActorCommand, ItemStack, WeaponStack } from '../src/sim/types';
import { BTN, DUALSENSE, FakeDocument, FakeTarget, makePad, XBOX, type FakePad } from './inputFakes';

const stubs = vi.hoisted(() => ({ view: null as unknown }));
vi.mock('../src/render/renderer', () => ({
  createRenderer: () => ({
    setMap() {},
    setSim() {},
    handleEvents() {},
    render(v: unknown) {
      stubs.view = v;
    },
    resize() {},
    applySettings() {},
    stats: () => ({ drawCalls: 0, triangles: 0, geometries: 0 }),
    project: () => ({ x: 640, y: 360 }),
    contextLost: () => false,
    dispose() {},
  }),
}));
vi.mock('../src/audio/engine', () => ({
  createAudioEngine: () => ({ unlock() {}, load: async () => ({ missing: [] }), handle() {}, ui() {}, applySettings() {}, stopAll() {}, dispose() {} }),
}));
// Building the island once is enough: matches never change the map data.
vi.mock('../src/map/island', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/map/island')>();
  let map: ReturnType<typeof real.buildIsland> | null = null;
  return { ...real, buildIsland: () => (map ??= real.buildIsland()) };
});

// ---------------------------------------------------------------- a small DOM

type Listener = (e: any) => void;

class FakeNode {
  parentNode: FakeNode | null = null;
  private readonly listeners = new Map<string, { fn: Listener; capture: boolean }[]>();
  addEventListener(type: string, fn: Listener, options?: boolean | { capture?: boolean }): void {
    const capture = typeof options === 'boolean' ? options : !!options?.capture;
    const list = this.listeners.get(type) ?? [];
    if (!list.some((l) => l.fn === fn && l.capture === capture)) list.push({ fn, capture });
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: Listener): void {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((l) => l.fn !== fn));
  }
  /** Capture from the window down, then the target and bubble phases. */
  dispatchEvent(original: any): boolean {
    // Node's own events (CustomEvent) have read-only targets.
    const event: any = original instanceof Event ? { type: original.type, bubbles: original.bubbles } : original;
    const path: FakeNode[] = [this];
    for (let p = this.up(); p; p = p.up()) path.push(p);
    event.target ??= this;
    event.preventDefault ??= () => void (event.defaultPrevented = true);
    const run = (node: FakeNode, capture: boolean) => {
      for (const l of [...(node.listeners.get(event.type) ?? [])]) if (l.capture === capture) l.fn(event);
    };
    for (let i = path.length - 1; i >= 0; i--) run(path[i]!, true);
    for (let i = 0; i < path.length; i++) {
      if (i > 0 && event.bubbles === false) break;
      run(path[i]!, false);
    }
    return !event.defaultPrevented;
  }
  up(): FakeNode | null {
    return this.parentNode;
  }
}

class FakeText {
  parentNode: FakeNode | null = null;
  constructor(public data: string) {}
  get textContent(): string {
    return this.data;
  }
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function context2d(): unknown {
  const state: Record<string | symbol, unknown> = {
    measureText: () => ({ width: 0 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    createPattern: () => ({}),
  };
  return new Proxy(state, {
    get: (t, k) => (k in t ? t[k] : (t[k] = () => undefined)),
    set: (t, k, v) => ((t[k] = v), true),
  });
}

class FakeElement extends FakeNode {
  childNodes: (FakeElement | FakeText)[] = [];
  private readonly attrs = new Map<string, string>();
  readonly style: Record<string, any> = {
    setProperty(this: Record<string, string>, k: string, v: string) {
      this[k] = v;
    },
    removeProperty(this: Record<string, string>, k: string) {
      delete this[k];
    },
  };
  readonly dataset: Record<string, string>;
  disabled = false;
  width = 300;
  height = 150;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 640;
  offsetWidth = 640;
  private ctx: unknown = null;
  private order = 0;

  constructor(
    readonly tagName: string,
    private readonly owner: FakeDoc,
  ) {
    super();
    const attrs = this.attrs;
    this.dataset = new Proxy({} as Record<string, string>, {
      get: (_t, k) => (typeof k === 'string' ? attrs.get(`data-${kebab(k)}`) : undefined),
      set: (_t, k, v) => (attrs.set(`data-${kebab(k as string)}`, String(v)), true),
    });
  }

  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((c): c is FakeElement => c instanceof FakeElement);
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.attrs.set('class', v);
  }
  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.childNodes = [];
    if (v !== '') this.append(String(v));
  }
  set innerHTML(_markup: string) {
    this.childNodes = [];
  }
  readonly classList = {
    contains: (c: string): boolean => this.className.split(' ').includes(c),
    add: (c: string) => void this.classList.toggle(c, true),
    remove: (c: string) => void this.classList.toggle(c, false),
    toggle: (c: string, on = !this.classList.contains(c)): boolean => {
      this.className = [...this.className.split(' ').filter((x) => x && x !== c), ...(on ? [c] : [])].join(' ');
      return on;
    },
  };

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  private adopt(n: FakeElement | FakeText | string): FakeElement | FakeText {
    const node = typeof n === 'string' ? new FakeText(n) : n;
    if (node.parentNode instanceof FakeElement) node.parentNode.removeChild(node);
    node.parentNode = this;
    return node;
  }
  append(...nodes: (FakeElement | FakeText | string)[]): void {
    for (const n of nodes) this.childNodes.push(this.adopt(n));
  }
  appendChild(n: FakeElement): FakeElement {
    this.append(n);
    return n;
  }
  prepend(...nodes: FakeElement[]): void {
    this.childNodes.unshift(...nodes.map((n) => this.adopt(n)));
  }
  insertBefore(n: FakeElement, ref: FakeElement | null): FakeElement {
    const node = this.adopt(n);
    const i = ref ? this.childNodes.indexOf(ref) : -1;
    if (i < 0) this.childNodes.push(node);
    else this.childNodes.splice(i, 0, node);
    return n;
  }
  removeChild(n: FakeElement | FakeText): void {
    const i = this.childNodes.indexOf(n);
    if (i >= 0) this.childNodes.splice(i, 1);
    n.parentNode = null;
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  replaceChildren(...nodes: (FakeElement | string)[]): void {
    for (const c of [...this.childNodes]) this.removeChild(c);
    this.append(...nodes);
  }
  contains(node: FakeElement | null): boolean {
    for (let n = node; n; n = n.parentElement) if (n === this) return true;
    return false;
  }

  private simple(selector: string): boolean {
    const tag = /^[a-z][a-z0-9-]*/i.exec(selector)?.[0];
    if (tag && tag !== this.tagName) return false;
    for (const part of selector.slice(tag?.length ?? 0).match(/\.[\w-]+|\[[^\]]+\]/g) ?? []) {
      if (part.startsWith('.')) {
        if (!this.classList.contains(part.slice(1))) return false;
      } else {
        const [name, value] = part.slice(1, -1).split('=');
        if (!this.attrs.has(name!)) return false;
        if (value !== undefined && this.attrs.get(name!) !== value.replace(/^["']|["']$/g, '')) return false;
      }
    }
    return true;
  }
  /** Tag, class, attribute and descendant selectors, and lists of them. */
  matches(selector: string): boolean {
    return selector.split(',').some((s) => {
      const parts = s.trim().split(/\s+/);
      if (!this.simple(parts.pop()!)) return false;
      let node = this.parentElement;
      while (parts.length > 0) {
        while (node && !node.simple(parts[parts.length - 1]!)) node = node.parentElement;
        if (!node) return false;
        parts.pop();
        node = node.parentElement;
      }
      return true;
    });
  }
  closest(selector: string): FakeElement | null {
    if (this.matches(selector)) return this;
    return this.parentElement?.closest(selector) ?? null;
  }
  querySelectorAll(selector: string): FakeElement[] {
    return this.children.flatMap((c) => [...(c.matches(selector) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  /** Attached to the page with nothing above it hidden. */
  visible(): boolean {
    for (let n: FakeElement | null = this; n; n = n.parentElement) {
      if (n.hidden) return false;
      if (n === this.owner.body) return true;
    }
    return false;
  }
  getClientRects(): unknown[] {
    return this.visible() ? [{}] : [];
  }
  /** Everything stacked in document order, so up and down walk a screen. */
  getBoundingClientRect() {
    let i = 0;
    const walk = (e: FakeElement) => {
      e.order = i++;
      for (const c of e.children) walk(c);
    };
    walk(this.owner.body);
    const top = this.order * 50;
    return { left: 0, top, width: 200, height: 40, right: 200, bottom: top + 40 };
  }
  scrollIntoView(): void {}
  click(): void {
    if (!this.disabled) this.dispatchEvent({ type: 'click', bubbles: true });
  }
  setPointerCapture(): void {}
  hasPointerCapture(): boolean {
    return false;
  }
  getContext(): unknown {
    return (this.ctx ??= context2d());
  }
}

class FakeDoc extends FakeNode {
  readonly body: FakeElement;
  visibilityState: 'visible' | 'hidden' = 'visible';
  pointerLockElement: unknown = null;
  focused = true;
  title = '';
  /** Pointer lock changes arrive with the next frame, as in a browser. */
  pending: (() => void)[] = [];
  constructor(private readonly win: FakeNode) {
    super();
    this.body = new FakeElement('body', this);
    this.body.parentNode = this;
  }
  override up(): FakeNode {
    return this.win;
  }
  get hidden(): boolean {
    return this.visibilityState === 'hidden';
  }
  hasFocus(): boolean {
    return this.focused;
  }
  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  createElementNS(_ns: string, tag: string): FakeElement {
    return new FakeElement(tag, this);
  }
  getElementById(): null {
    return null;
  }
  lock(el: unknown): void {
    this.pending.push(() => {
      this.pointerLockElement = el;
      this.dispatchEvent({ type: 'pointerlockchange' });
    });
  }
  exitPointerLock(): void {
    this.lock(null);
  }
}

class FakeWin extends FakeNode {
  innerWidth = 1280;
  innerHeight = 720;
  devicePixelRatio = 1;
}

// ---------------------------------------------------------------- the app under test

interface AppView {
  state: 'menu' | 'playing' | 'paused' | 'spectating' | 'results';
  mode: ModeController | null;
  viewedId: number;
  settings: Settings;
  input: ReturnType<typeof createInputSystem>;
  ui: { nav: { current: FakeElement | null }; screen(): string; overlay(): 'map' | 'inventory' | null };
}

interface Ledger {
  /** Magazine plus reserve. */
  light: number;
  shells: number;
  salvage: number;
  pieces: number;
  mend: number;
}

interface RigOptions {
  settings?: (s: Settings) => void;
  pad?: string;
}

const START_SALVAGE = 300;

class Rig {
  private clock = 1000;
  private queue: { id: number; cb: (t: number) => void }[] = [];
  private frameIds = 0;
  private readonly win = new FakeWin();
  readonly doc = new FakeDoc(this.win);
  readonly canvas = this.doc.createElement('canvas') as FakeElement & { requestPointerLock: () => void };
  readonly root = this.doc.createElement('div');
  readonly pad: FakePad;
  readonly pads: (FakePad | null)[] = [];
  readonly events: GameEvent[] = [];
  /** Every command the input system produced for the simulation. */
  readonly commands: ActorCommand[] = [];
  private hooked: unknown = null;
  app!: AppView;

  private constructor(options: RigOptions) {
    this.pad = makePad(options.pad ?? DUALSENSE);
    const store = new Map<string, string>();
    if (options.settings) {
      const s = defaultSettings();
      options.settings(s);
      store.set(SETTINGS_KEY, JSON.stringify(s));
    }
    this.canvas.requestPointerLock = () => this.doc.lock(this.canvas);
    this.doc.body.append(this.canvas, this.root);
    vi.stubGlobal('window', this.win);
    vi.stubGlobal('document', this.doc);
    vi.stubGlobal('navigator', { getGamepads: () => this.pads });
    vi.stubGlobal('performance', { now: () => this.clock });
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => (this.queue.push({ id: ++this.frameIds, cb }), this.frameIds));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => void (this.queue = this.queue.filter((f) => f.id !== id)));
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal(
      'ImageData',
      class {
        readonly data: Uint8ClampedArray;
        constructor(width: number, height: number) {
          this.data = new Uint8ClampedArray(width * height * 4);
        }
      },
    );
  }

  static async open(options: RigOptions = {}): Promise<Rig> {
    const rig = new Rig(options);
    const { App } = await import('../src/app/app');
    const app = new App(rig.canvas as unknown as HTMLCanvasElement, rig.root as unknown as HTMLElement, new URLSearchParams('seed=7'));
    let booted = false;
    void app.boot().then(() => (booted = true));
    while (!booted) {
      await new Promise((r) => setImmediate(r));
      rig.frame();
    }
    rig.app = app as unknown as AppView;
    const command = rig.app.input.command.bind(rig.app.input);
    rig.app.input.command = (info) => {
      const c = command(info);
      rig.commands.push(structuredClone(c));
      return c;
    };
    rig.pads[0] = rig.pad;
    rig.frame(2);
    return rig;
  }

  // ---------------------------------------------------------- time and devices

  /** One display frame at 60 Hz. */
  frame(n = 1): void {
    for (let i = 0; i < n; i++) {
      this.clock += 1000 / 60 + 0.001;
      for (const change of this.doc.pending.splice(0)) change();
      const due = this.queue;
      this.queue = [];
      for (const { cb } of due) cb(this.clock);
      const sim = this.app?.mode?.sim;
      if (sim && sim !== this.hooked) {
        this.hooked = sim;
        const take = sim.takeEvents.bind(sim);
        sim.takeEvents = () => {
          const events = take();
          this.events.push(...events);
          return events;
        };
      }
    }
  }
  seconds(s: number): void {
    this.frame(Math.round(s * 60));
  }

  button(index: number, value: boolean | number): void {
    const v = Number(value);
    this.pad.buttons[index] = { pressed: v > 0.5, value: v };
  }
  /** Changes a pad button and lets one frame see it. */
  set(index: number, value: boolean | number): void {
    this.button(index, value);
    this.frame();
  }
  tap(index: number, frames = 3): void {
    this.button(index, true);
    this.frame(frames);
    this.button(index, false);
    this.frame(3);
  }
  stick(side: 'left' | 'right', x: number, y: number): void {
    const k = side === 'left' ? 0 : 2;
    this.pad.axes[k] = x;
    this.pad.axes[k + 1] = y;
  }
  key(code: string, down: boolean, init: Record<string, unknown> = {}): void {
    this.doc.body.dispatchEvent({ type: down ? 'keydown' : 'keyup', code, repeat: false, bubbles: true, ...init });
  }
  tapKey(code: string, frames = 3): void {
    this.key(code, true);
    this.frame(frames);
    this.key(code, false);
    this.frame(3);
  }
  /** MouseEvent.buttons: bit 1 left, 2 right, 4 middle. */
  private buttons = 0;
  mouse(button: number, down: boolean, target: FakeElement = this.canvas): void {
    const bit = [1, 4, 2][button]!;
    this.buttons = down ? this.buttons | bit : this.buttons & ~bit;
    target.dispatchEvent({ type: down ? 'mousedown' : 'mouseup', button, buttons: this.buttons, bubbles: true });
  }
  tapMouse(button: number, frames = 3): void {
    this.mouse(button, true);
    this.frame(frames);
    this.mouse(button, false);
    this.frame(3);
  }
  /** A real click: down, up, click on the same element. */
  click(el: FakeElement): void {
    this.mouse(0, true, el);
    this.frame();
    this.mouse(0, false, el);
    el.click();
    this.frame(3);
  }
  moveMouse(dx: number, dy: number): void {
    this.canvas.dispatchEvent({ type: 'mousemove', movementX: dx, movementY: dy, buttons: this.buttons, bubbles: true });
  }
  blur(): void {
    this.doc.focused = false;
    this.win.dispatchEvent({ type: 'blur' });
    this.frame();
  }
  focus(): void {
    this.doc.focused = true;
    this.win.dispatchEvent({ type: 'focus' });
    this.frame();
  }
  /** The browser frees the pointer (Escape, another window). */
  unlockByBrowser(): void {
    this.doc.lock(null);
    this.frame();
  }
  get locked(): boolean {
    return this.doc.pointerLockElement === this.canvas;
  }

  // ---------------------------------------------------------- menus

  get screen(): string {
    return this.app.ui.screen();
  }
  get overlay() {
    return this.app.ui.overlay();
  }
  get state() {
    return this.app.state;
  }
  get focusLabel(): string {
    const el = this.app.ui.nav.current;
    return el ? (el.getAttribute('aria-label') ?? el.textContent) : '';
  }
  /** Walks the screen with the D-pad until the wanted control is focused. */
  navTo(label: string): void {
    for (let i = 0; i < 120; i++) {
      if (this.focusLabel.startsWith(label)) return;
      this.tap(BTN.down, 1);
    }
    throw new Error(`no control "${label}" on ${this.screen}; focused: ${this.focusLabel}`);
  }
  choose(label: string): void {
    this.navTo(label);
    this.tap(BTN.cross);
  }
  find(selector: string): FakeElement {
    const el = this.root.querySelector(selector);
    if (!el) throw new Error(`no ${selector}`);
    return el;
  }
  buttonLabelled(label: string): FakeElement {
    const el = this.root.querySelectorAll('button').find((b) => b.visible() && (b.getAttribute('aria-label') ?? b.textContent).startsWith(label));
    if (!el) throw new Error(`no button "${label}"`);
    return el;
  }

  // ---------------------------------------------------------- the match

  get sim() {
    return this.app.mode!.sim;
  }
  get me(): Actor {
    return this.sim.actor(this.app.mode!.localId);
  }
  get view(): ViewState {
    return stubs.view as ViewState;
  }

  /** Home, Practice, Practice course, with the controller. */
  startPractice(): void {
    this.choose('Practice');
    this.choose('Practice course');
    expect([this.state, this.app.mode?.kind]).toEqual(['playing', 'practice']);
    this.seconds(0.5);
  }

  /** Fresh counters: 300 salvage, a two-stack of mends in slot 3, hurt, carbine in hand. */
  arm(): Ledger {
    const inv = this.me.inventory;
    inv.salvage = START_SALVAGE;
    inv.slots[2] = { kind: 'consumable', id: 'mend', count: 2 };
    inv.active = 0;
    this.me.health = 40;
    this.seconds(0.6);
    return this.ledger();
  }

  ledger(): Ledger {
    const inv = this.me.inventory;
    const mag = (id: string) => (inv.slots.find((s) => s?.kind === 'weapon' && s.id === id) as WeaponStack | undefined)?.mag ?? 0;
    return {
      light: inv.ammo.light + mag('carbine'),
      shells: inv.ammo.shells + mag('scattergun'),
      salvage: inv.salvage,
      pieces: this.sim.build.pieces.size,
      mend: inv.slots.reduce((n, s) => n + (s?.kind === 'consumable' && s.id === 'mend' ? s.count : 0), 0),
    };
  }

  /** What changed since `before`: rounds fired, salvage spent, pieces added, mends used. */
  used(before: Ledger): Ledger {
    const now = this.ledger();
    return {
      light: before.light - now.light,
      shells: before.shells - now.shells,
      salvage: before.salvage - now.salvage,
      pieces: now.pieces - before.pieces,
      mend: before.mend - now.mend,
    };
  }

  get wall() {
    return [...this.sim.build.pieces.values()][0]!;
  }
}

const NOTHING: Ledger = { light: 0, shells: 0, salvage: 0, pieces: 0, mend: 0 };
const delta = (over: Partial<Ledger>): Ledger => ({ ...NOTHING, ...over });
const WALL = delta({ pieces: 1, salvage: BUILD.cost.wall });
const tiles = (mask: number) => mask.toString(2).replace(/0/g, '').length;

type Layout = 'default' | 'alternate';
const PRESETS = [
  ['preview-first', 'default', false],
  ['quick build', 'default', true],
  ['preview-first', 'alternate', false],
  ['quick build', 'alternate', true],
] as const;

const withPreset =
  (layout: Layout, quick: boolean, more: (s: Settings) => void = () => {}) =>
  (s: Settings) => {
    s.controllerLayout = layout;
    s.quickBuild = { kbm: quick, gamepad: quick };
    more(s);
  };

const count = (rig: Rig, type: GameEvent['type']) => rig.events.filter((e) => e.type === type && 'actor' in e && e.actor === 0).length;

/** From a menu into a settings tab, turning tabs with R1. */
function settingsTab(rig: Rig, tab: 'controls' | 'aim' | 'gameplay'): void {
  rig.choose('Settings');
  for (let i = 0; i < 6 && !rig.find('.sb-settings-body').dataset.tab?.startsWith(tab); i++) rig.tap(BTN.r1);
  expect(rig.find('.sb-settings-body').dataset.tab).toBe(tab);
}

/** Circle held in the default layout, D-pad left in the alternate one. */
function enterEdit(rig: Rig, layout: Layout): void {
  if (layout === 'alternate') rig.tap(BTN.left);
  else {
    rig.button(BTN.circle, true);
    rig.seconds(0.4);
    rig.button(BTN.circle, false);
    rig.frame(3);
  }
  expect(rig.me.mode).toBe('edit');
}

/** Unplugs the controller, plugs it back with whatever is held, and resumes with Cross. */
function dropAndResume(rig: Rig): void {
  rig.pads[0] = null;
  rig.frame(3);
  expect(rig.state).toBe('paused');
  const tick = rig.sim.tick;
  rig.seconds(0.5);
  expect(rig.sim.tick).toBe(tick);
  rig.pads[0] = rig.pad;
  rig.seconds(0.6);
  expect(rig.state).toBe('paused');
  rig.tap(BTN.cross);
  expect(rig.state).toBe('playing');
}

afterEach(() => void vi.unstubAllGlobals());

// ---------------------------------------------------------------- R2 handoffs

describe.each(PRESETS)('R2 handoffs through the app, %s placement, %s layout', (_placement, layout, quick) => {
  const open = async () => {
    const rig = await Rig.open({ settings: withPreset(layout, quick) });
    rig.startPractice();
    return { rig, start: rig.arm() };
  };

  it('places one wall and does not fire when combat returns with R2 still held', async () => {
    const { rig, start } = await open();
    rig.tap(BTN.circle);
    expect(rig.me.mode).toBe('build');
    rig.button(BTN.r2, true);
    rig.seconds(1);
    expect(rig.used(start)).toEqual(WALL);
    rig.tap(BTN.circle);
    expect(rig.me.mode).toBe('combat');
    rig.seconds(1);
    expect(rig.used(start)).toEqual(WALL);
    // Easing off without crossing the release threshold is still the same press.
    for (const v of [0.25, 1, 0.19, 0.8]) {
      rig.set(BTN.r2, v);
      rig.frame(10);
    }
    expect(rig.used(start)).toEqual(WALL);
    // Released below 0.18; 0.3 is not a press yet; 0.4 is.
    rig.set(BTN.r2, 0.1);
    rig.set(BTN.r2, 0.3);
    rig.frame(10);
    expect(rig.used(start)).toEqual(WALL);
    rig.set(BTN.r2, 0.4);
    rig.set(BTN.r2, 0);
    rig.frame(10);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: 1 }));
  });

  it('spends no salvage when Build is entered with R2 held from combat', async () => {
    const { rig, start } = await open();
    rig.button(BTN.r2, true);
    rig.seconds(0.5);
    expect(rig.used(start)).toEqual(delta({ light: 4 }));
    rig.tap(BTN.circle);
    expect(rig.me.mode).toBe('build');
    const fired = rig.used(start).light;
    rig.seconds(1);
    // Moving so the targeted cell changes under the held trigger.
    rig.stick('left', 1, 0);
    rig.seconds(1);
    rig.stick('left', 0, 0);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
    rig.set(BTN.r2, false);
    rig.seconds(0.3);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
    rig.tap(BTN.r2);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: fired }));
  });

  it('confirms an edit with R2 held without selecting more panels or firing', async () => {
    const { rig, start } = await open();
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.tap(BTN.circle);
    expect(rig.used(start)).toEqual(WALL);
    enterEdit(rig, layout);
    rig.seconds(0.3);
    expect(rig.me.mode).toBe('edit');
    rig.button(BTN.r2, true);
    rig.frame(5);
    const selected = rig.me.edit!.selection;
    expect(tiles(selected)).toBe(1);
    rig.tap(BTN.circle);
    expect(rig.me.mode).toBe('combat');
    // Look across the other panels with the trigger still down.
    rig.stick('right', 0.6, 0.3);
    rig.seconds(0.5);
    rig.stick('right', 0, 0);
    expect(rig.wall.removed).toBe(selected);
    expect(rig.me.mode).toBe('combat');
    expect(rig.used(start)).toEqual(WALL);
    rig.set(BTN.r2, false);
    rig.tap(BTN.r2);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: 1 }));
  });

  // The same three handoffs, with the controller pulled mid-way and the
  // trigger held through reconnect and resume.
  it('keeps the wall handoff after disconnect, reconnect and resume with R2 held', async () => {
    const { rig, start } = await open();
    rig.tap(BTN.circle);
    rig.button(BTN.r2, true);
    rig.seconds(0.6);
    expect(rig.used(start)).toEqual(WALL);
    dropAndResume(rig);
    rig.stick('left', 1, 0);
    rig.seconds(1);
    rig.stick('left', 0, 0);
    expect(rig.me.mode).toBe('build');
    expect(rig.used(start)).toEqual(WALL);
    rig.tap(BTN.circle);
    rig.seconds(0.6);
    expect(rig.me.mode).toBe('combat');
    expect(rig.used(start)).toEqual(WALL);
    rig.set(BTN.r2, false);
    rig.tap(BTN.r2);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: 1 }));
  });

  it('keeps the Build-entry handoff after disconnect, reconnect and resume with R2 held', async () => {
    const { rig, start } = await open();
    rig.button(BTN.r2, true);
    rig.seconds(0.3);
    const fired = rig.used(start).light;
    expect(fired).toBeGreaterThan(0);
    dropAndResume(rig);
    rig.seconds(0.6);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
    rig.tap(BTN.circle);
    expect(rig.me.mode).toBe('build');
    rig.seconds(0.6);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
    rig.set(BTN.r2, false);
    rig.tap(BTN.r2);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: fired }));
  });

  it('keeps the edit handoff after disconnect, reconnect and resume with R2 held', async () => {
    const { rig, start } = await open();
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.tap(BTN.circle);
    enterEdit(rig, layout);
    rig.button(BTN.r2, true);
    rig.frame(5);
    const selected = rig.me.edit!.selection;
    dropAndResume(rig);
    rig.stick('right', 0.6, 0.3);
    rig.seconds(0.4);
    rig.stick('right', 0, 0);
    expect(rig.me.mode).toBe('edit');
    expect(rig.me.edit!.selection).toBe(selected);
    expect(rig.wall.removed).toBe(0);
    rig.tap(BTN.circle);
    rig.seconds(0.6);
    expect(rig.me.mode).toBe('combat');
    expect(rig.wall.removed).toBe(selected);
    expect(rig.used(start)).toEqual(WALL);
    rig.set(BTN.r2, false);
    rig.tap(BTN.r2);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: 1 }));
  });
});

describe('preview-first release', () => {
  it.each(['default', 'alternate'] as const)('%s layout: a preview left by switching to combat is dropped, not placed', async (layout) => {
    const rig = await Rig.open({ settings: withPreset(layout, false) });
    rig.startPractice();
    const start = rig.arm();
    rig.tap(BTN.circle);
    rig.button(BTN.r2, true);
    rig.frame(6); // under the 0.3 s repeat delay: previewing only
    expect(rig.used(start)).toEqual(NOTHING);
    rig.tap(BTN.circle);
    rig.seconds(0.5);
    rig.set(BTN.r2, false);
    rig.frame(5);
    expect(rig.me.mode).toBe('combat');
    expect(rig.used(start)).toEqual(NOTHING);
  });
});

// ---------------------------------------------------------------- mouse buttons

describe.each([
  ['preview-first', false],
  ['quick build', true],
] as const)('mouse buttons through the app, %s placement', (_name, quick) => {
  const open = async () => {
    const rig = await Rig.open({ settings: withPreset('default', quick) });
    rig.startPractice();
    // The player takes over with the mouse: the first click only captures the pointer.
    const before = rig.arm();
    rig.click(rig.canvas);
    expect(rig.locked).toBe(true);
    expect(rig.used(before)).toEqual(NOTHING);
    return { rig, start: rig.ledger() };
  };

  it('places one wall for a held left button and does not fire back in combat', async () => {
    const { rig, start } = await open();
    rig.tapKey('KeyF');
    expect(rig.me.mode).toBe('build');
    rig.mouse(0, true);
    rig.seconds(1);
    expect(rig.used(start)).toEqual(WALL);
    rig.tapKey('KeyF');
    rig.seconds(1);
    expect(rig.me.mode).toBe('combat');
    expect(rig.used(start)).toEqual(WALL);
    rig.mouse(0, false);
    rig.tapMouse(0);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: 1 }));
  });

  it('does not fire when a slot key leaves Build with the left button held', async () => {
    const { rig, start } = await open();
    rig.tapKey('KeyF');
    rig.mouse(0, true);
    rig.seconds(0.6);
    rig.tapKey('Digit1');
    expect(rig.me.mode).toBe('combat');
    rig.seconds(1);
    expect(rig.used(start)).toEqual(WALL);
  });

  it('spends no salvage when Build is entered with the left button held from combat', async () => {
    const { rig, start } = await open();
    rig.mouse(0, true);
    rig.seconds(0.5);
    rig.tapKey('KeyF');
    expect(rig.me.mode).toBe('build');
    const fired = rig.used(start).light;
    expect(fired).toBeGreaterThan(2);
    rig.key('KeyD', true);
    rig.seconds(1);
    rig.key('KeyD', false);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
    rig.mouse(0, false);
    rig.seconds(0.3);
    rig.tapMouse(0);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: fired }));
  });

  it.each([
    ['confirm (G)', 'confirm'],
    ['reset (right button)', 'reset'],
    ['cancel (Escape)', 'cancel'],
  ] as const)('leaves an edit by %s with the left button held without selecting or firing', async (_label, how) => {
    const { rig, start } = await open();
    rig.tapKey('KeyF');
    rig.tapMouse(0);
    rig.tapKey('KeyF');
    rig.tapKey('KeyG');
    expect(rig.me.mode).toBe('edit');
    rig.mouse(0, true);
    rig.frame(5);
    const selected = rig.me.edit!.selection;
    expect(tiles(selected)).toBe(1);
    if (how === 'confirm') rig.tapKey('KeyG');
    else if (how === 'reset') rig.tapMouse(2);
    else {
      rig.key('Escape', true);
      rig.unlockByBrowser();
      rig.key('Escape', false);
      rig.frame(3);
    }
    expect([rig.state, rig.me.mode]).toEqual(['playing', 'combat']);
    for (let i = 0; i < 20; i++) {
      rig.moveMouse(30, 10);
      rig.frame(2);
    }
    expect(rig.wall.removed).toBe(how === 'confirm' ? selected : 0);
    expect(rig.used(start)).toEqual(WALL);
    expect(rig.me.aiming).toBe(false);
  });

  it('gives a held left button nothing after a focus loss, a pause or a closed inventory', async () => {
    const { rig, start } = await open();
    // Inventory opened and closed with Tab while the button stays down.
    rig.mouse(0, true);
    rig.seconds(0.3);
    rig.tapKey('Tab');
    expect(rig.overlay).toBe('inventory');
    const fired = rig.used(start).light;
    rig.seconds(0.5);
    rig.tapKey('Tab');
    expect(rig.overlay).toBeNull();
    rig.seconds(0.6);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
    // The browser frees the pointer: pause; resume with the Resume button.
    rig.mouse(0, false);
    rig.click(rig.canvas);
    rig.mouse(0, true);
    rig.seconds(0.3);
    const again = rig.used(start).light;
    expect(again).toBeGreaterThan(fired);
    rig.unlockByBrowser();
    expect(rig.state).toBe('paused');
    rig.click(rig.buttonLabelled('Resume'));
    expect([rig.state, rig.locked]).toEqual(['playing', true]);
    rig.seconds(0.6);
    expect(rig.used(start)).toEqual(delta({ light: again }));
    // Focus loss with the button down, back again, resume with Enter.
    rig.mouse(0, false);
    rig.mouse(0, true);
    rig.frame(2);
    const third = rig.used(start).light;
    expect(third).toBeGreaterThan(again);
    rig.blur();
    rig.focus();
    rig.tapKey('Enter');
    rig.seconds(0.6);
    expect(rig.state).toBe('playing');
    expect(rig.used(start)).toEqual(delta({ light: third }));
  });
});

// ---------------------------------------------------------------- reconnection in play

describe('a controller that reconnects while the keyboard is in use (no pause)', () => {
  it.each(['combat', 'build'] as const)('R2 and the stick already held stay inert until let go (%s)', async (mode) => {
    const rig = await Rig.open();
    rig.startPractice();
    const start = rig.arm();
    rig.click(rig.canvas);
    if (mode === 'build') rig.tapKey('KeyF');
    rig.pads[0] = null;
    rig.frame(5);
    expect([rig.state, rig.me.mode]).toEqual(['playing', mode]);
    rig.button(BTN.r2, true);
    rig.stick('left', 0, -1);
    rig.pads[0] = rig.pad;
    const at = { ...rig.me.pos };
    rig.seconds(1);
    expect([rig.state, rig.used(start)]).toEqual(['playing', NOTHING]);
    expect(Math.hypot(rig.me.pos.x - at.x, rig.me.pos.z - at.z)).toBeLessThan(0.01);
    rig.stick('left', 0, 0);
    rig.set(BTN.r2, false);
    rig.tap(BTN.r2);
    expect(rig.used(start)).toEqual(mode === 'build' ? WALL : delta({ light: 1 }));
  });
});

// ---------------------------------------------------------------- attack and heal

describe('attack-to-heal swaps', () => {
  const open = async () => {
    const rig = await Rig.open();
    rig.startPractice();
    return { rig, start: rig.arm() };
  };
  const usedOnce = (rig: Rig) => rig.events.filter((e) => e.type === 'useStart').length;

  it('pad: R2 that was shooting does not heal; a fresh pull heals once however long it is held', async () => {
    const { rig, start } = await open();
    rig.button(BTN.r2, true);
    rig.seconds(0.4);
    rig.tap(BTN.r1);
    rig.tap(BTN.r1);
    expect(rig.me.inventory.active).toBe(2);
    const fired = rig.used(start).light;
    expect(fired).toBeGreaterThan(0);
    rig.seconds(1);
    expect(usedOnce(rig)).toBe(0);
    rig.set(BTN.r2, false);
    rig.button(BTN.r2, true);
    rig.seconds(8);
    expect(usedOnce(rig)).toBe(1);
    expect(rig.used(start)).toEqual(delta({ light: fired, mend: 1 }));
  });

  it('pad: R2 that is healing does not fire the weapon swapped to', async () => {
    const { rig, start } = await open();
    rig.tap(BTN.l1);
    expect(rig.me.inventory.active).toBe(2);
    rig.seconds(0.6);
    rig.button(BTN.r2, true);
    rig.seconds(0.3);
    expect(rig.me.use?.item).toBe('mend');
    rig.tap(BTN.r1);
    expect(rig.me.inventory.active).toBe(0);
    rig.seconds(1);
    expect(rig.me.use).toBeNull();
    expect(rig.used(start)).toEqual(NOTHING);
  });

  it.each([
    ['number keys', 'digit'],
    ['mouse wheel', 'wheel'],
  ] as const)('mouse: the left button carries neither way across %s', async (_name, how) => {
    const { rig, start } = await open();
    rig.click(rig.canvas);
    const select = (slot: 0 | 2) => {
      if (how === 'digit') rig.tapKey(`Digit${slot + 1}`);
      else {
        rig.doc.body.dispatchEvent({ type: 'wheel', deltaY: slot === 2 ? -100 : 100, deltaMode: 0, bubbles: true });
        rig.frame(3);
      }
      expect(rig.me.inventory.active).toBe(slot);
    };
    rig.mouse(0, true);
    rig.seconds(0.3);
    const fired = rig.used(start).light;
    select(2);
    rig.seconds(1);
    expect(usedOnce(rig)).toBe(0);
    rig.mouse(0, false);
    rig.mouse(0, true);
    rig.seconds(0.3);
    expect(usedOnce(rig)).toBe(1);
    select(0);
    rig.seconds(1);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
  });
});

// ---------------------------------------------------------------- menus and overlays

describe('returning from menus and overlays', () => {
  it('sets and removes a waypoint at the map cursor with Square or the middle button', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    const waypoint = () => (rig.app as unknown as { waypoint: { x: number; z: number } | null }).waypoint;
    rig.tap(BTN.up);
    expect(rig.overlay).toBe('map');
    rig.tap(BTN.square);
    expect(waypoint()).not.toBeNull();
    rig.tap(BTN.square);
    expect(waypoint()).toBeNull();
    rig.tapMouse(1);
    expect(waypoint()).not.toBeNull();
  });

  const open = async (quick = false) => {
    const rig = await Rig.open({ settings: withPreset('default', quick) });
    rig.startPractice();
    return { rig, start: rig.arm() };
  };
  const ROUTES = [
    ['pause, resumed with Cross', (r: Rig) => r.tap(BTN.options), (r: Rig) => r.tap(BTN.cross)],
    ['pause, resumed with Circle', (r: Rig) => r.tap(BTN.options), (r: Rig) => r.tap(BTN.circle)],
    ['pause, resumed with Options', (r: Rig) => r.tap(BTN.options), (r: Rig) => r.tap(BTN.options)],
    [
      'settings from the pause menu',
      (r: Rig) => {
        r.tap(BTN.options);
        r.choose('Settings');
        expect(r.screen).toBe('settings');
      },
      (r: Rig) => {
        r.tap(BTN.circle);
        r.tap(BTN.circle);
      },
    ],
    ['the inventory', (r: Rig) => r.tap(BTN.down), (r: Rig) => r.tap(BTN.circle)],
    ['the map', (r: Rig) => r.tap(BTN.up), (r: Rig) => r.tap(BTN.circle)],
  ] as const;

  it.each(ROUTES)('R2 held through %s does not shoot; no other button acts in the fight', async (_name, leave, back) => {
    const { rig, start } = await open();
    rig.button(BTN.r2, true);
    rig.seconds(0.3);
    leave(rig);
    const fired = rig.used(start).light;
    rig.seconds(0.5);
    back(rig);
    expect([rig.state, rig.overlay]).toEqual(['playing', null]);
    rig.seconds(1);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
    expect(rig.me.mode).toBe('combat');
    expect(rig.events.filter((e) => ['jump', 'melee', 'useStart', 'drop'].includes(e.type))).toEqual([]);
    rig.set(BTN.r2, false);
    rig.tap(BTN.r2);
    expect(rig.used(start)).toEqual(delta({ light: fired + 1 }));
  });

  it.each([false, true])('a placement button held through a pause or inventory places nothing more (quick build %s)', async (quick) => {
    const { rig, start } = await open(quick);
    rig.tap(BTN.circle);
    for (const [leave, back] of [
      [BTN.options, BTN.cross],
      [BTN.down, BTN.circle],
    ] as const) {
      const before = rig.ledger();
      rig.button(BTN.r2, true);
      rig.frame(5); // preview-first: still previewing
      rig.tap(leave);
      rig.seconds(0.3);
      rig.tap(back);
      // Turn to fresh cells with the trigger still down.
      rig.stick('right', 1, 0);
      rig.seconds(0.45);
      rig.stick('right', 0, 0);
      rig.seconds(0.6);
      rig.set(BTN.r2, false);
      rig.frame(5);
      expect(rig.me.mode).toBe('build');
      // Quick build placed on the press; preview-first never places at all.
      expect(rig.used(before)).toEqual(quick ? WALL : NOTHING);
    }
    expect(rig.used(start).pieces).toBe(quick ? 2 : 0);
  });

  it.each([
    ['default', 'while paused'],
    ['alternate', 'while paused'],
    ['default', 'after resuming'],
    ['alternate', 'after resuming'],
  ] as const)('R2 held in Edit through a pause neither selects nor confirms (%s layout, let go %s)', async (layout, when) => {
    const rig = await Rig.open({ settings: withPreset(layout, false, (s) => (s.confirmOnRelease = { kbm: true, gamepad: true })) });
    rig.startPractice();
    const start = rig.arm();
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.tap(BTN.circle);
    enterEdit(rig, layout);
    rig.button(BTN.r2, true);
    rig.frame(5);
    const selected = rig.me.edit!.selection;
    rig.tap(BTN.options);
    if (when === 'while paused') rig.set(BTN.r2, false);
    rig.tap(BTN.cross);
    rig.stick('right', 0.6, 0.3);
    rig.seconds(0.4);
    rig.stick('right', 0, 0);
    rig.set(BTN.r2, false);
    rig.seconds(0.5);
    expect([rig.me.mode, rig.me.edit?.selection, rig.wall.removed]).toEqual(['edit', selected, 0]);
    expect(rig.used(start)).toEqual(WALL);
  });
});

// ---------------------------------------------------------------- stuck movement

describe('no stuck movement', () => {
  const open = async () => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.arm();
    return rig;
  };
  const speed = (rig: Rig) => Math.hypot(rig.me.vel.x, rig.me.vel.z);
  const still = (rig: Rig) => {
    rig.seconds(0.5);
    const at = { ...rig.me.pos };
    rig.seconds(0.5);
    expect(Math.hypot(rig.me.pos.x - at.x, rig.me.pos.z - at.z)).toBeLessThan(0.01);
    expect(speed(rig)).toBeLessThan(0.05);
  };

  it.each([
    ['the inventory', BTN.down, BTN.circle],
    ['the map', BTN.up, BTN.circle],
    ['a pause', BTN.options, BTN.cross],
  ] as const)('stick held through %s stays put until re-centred, then moves again', async (_name, leave, back) => {
    const rig = await open();
    rig.stick('left', 0, -1);
    rig.seconds(0.3);
    expect(speed(rig)).toBeGreaterThan(3);
    rig.tap(leave);
    rig.seconds(0.3);
    rig.tap(back);
    still(rig);
    rig.stick('left', 0, 0);
    rig.frame(3);
    rig.stick('left', 1, 0);
    rig.seconds(0.3);
    expect(speed(rig)).toBeGreaterThan(3);
    rig.stick('left', 0, 0);
    still(rig);
  });

  it('a key released while the inventory is open does not keep the player walking', async () => {
    const rig = await open();
    rig.key('KeyD', true);
    rig.seconds(0.3);
    expect(speed(rig)).toBeGreaterThan(3);
    rig.tapKey('Tab');
    rig.key('KeyD', false);
    rig.seconds(0.2);
    rig.tapKey('Tab');
    still(rig);
    // Walking with the inventory open stops with the key.
    rig.tapKey('Tab');
    rig.key('KeyA', true);
    rig.seconds(0.3);
    expect(speed(rig)).toBeGreaterThan(3);
    rig.key('KeyA', false);
    rig.tapKey('Tab');
    still(rig);
  });

  it('keys and stick held at a focus loss or an unplug are cleared', async () => {
    const rig = await open();
    rig.key('KeyD', true);
    rig.seconds(0.3);
    rig.blur(); // the release is never delivered
    rig.focus();
    rig.tapKey('Enter');
    expect(rig.state).toBe('playing');
    still(rig);
    rig.key('KeyD', true, { repeat: true });
    still(rig);

    rig.stick('left', 0, -1);
    rig.seconds(0.3);
    rig.pads[0] = null;
    rig.frame(3);
    expect(rig.state).toBe('paused');
    rig.pads[0] = rig.pad; // back with the stick still pushed
    rig.seconds(0.6); // the pause screen ignores Accept at first
    rig.tap(BTN.cross);
    expect(rig.state).toBe('playing');
    still(rig);
  });

  it('switching device mid-move leaves nothing running once everything is released', async () => {
    const rig = await open();
    rig.stick('left', 0, -1);
    rig.seconds(0.3);
    rig.key('KeyD', true); // the keyboard joins in
    rig.seconds(0.3);
    expect(rig.app.input.device()).toBe('kbm');
    rig.stick('left', 0, 0);
    rig.seconds(0.2);
    rig.key('KeyD', false);
    still(rig);
    rig.key('KeyW', true);
    rig.seconds(0.2);
    rig.stick('left', 1, 0); // and back to the pad
    rig.seconds(0.2);
    rig.key('KeyW', false);
    rig.stick('left', 0, 0);
    still(rig);
    expect(rig.state).toBe('playing');
  });

  it.each(['keyboard', 'controller'] as const)('a direction let go during an edit does not carry on after confirming it (%s)', async (device) => {
    const rig = await open();
    // A wall on the deck, placed with the pad.
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.tap(BTN.circle);
    rig.seconds(0.5);
    const walk = (on: boolean) => (device === 'keyboard' ? rig.key('KeyD', on) : rig.stick('left', on ? 0.45 : 0, 0));
    const confirm = () => (device === 'keyboard' ? rig.tapKey('KeyG') : rig.tap(BTN.circle));
    walk(true);
    rig.seconds(0.1);
    if (device === 'keyboard') {
      rig.tapKey('KeyG');
      expect(rig.me.mode).toBe('edit');
    } else enterEdit(rig, 'default');
    expect(speed(rig)).toBeGreaterThan(0.5);
    walk(false);
    rig.seconds(0.1);
    confirm();
    expect(rig.me.mode).toBe('combat');
    still(rig);
  });

  it('a click that takes over from the controller only captures the pointer', async () => {
    const rig = await open();
    const start = rig.ledger();
    rig.button(BTN.r2, true);
    rig.seconds(0.2);
    rig.set(BTN.r2, false);
    rig.seconds(0.3);
    const fired = rig.used(start).light;
    expect(rig.locked).toBe(false);
    rig.moveMouse(20, 0);
    rig.click(rig.canvas);
    rig.seconds(0.5);
    expect(rig.locked).toBe(true);
    expect(rig.used(start)).toEqual(delta({ light: fired }));
    rig.tapMouse(0);
    expect(rig.used(start)).toEqual(delta({ light: fired + 1 }));
  });
});

// ---------------------------------------------------------------- inventory items

describe('closing the inventory loses nothing', () => {
  const items = (rig: Rig) => rig.me.inventory.slots.map((s: ItemStack | null) => (s ? `${s.id}${s.kind === 'consumable' ? `x${s.count}` : `:${s.mag}`}` : '-'));
  const open = async () => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.arm();
    return rig;
  };

  it('closing with a move pending leaves every item in place, and the move is forgotten', async () => {
    const rig = await open();
    const before = items(rig);
    rig.tap(BTN.down);
    expect(rig.focusLabel).toBe('Slot 1: Tern Carbine');
    rig.tap(BTN.cross); // pick up slot 1
    rig.tap(BTN.down); // the close button is at the top: walk on to slot 2
    rig.navTo('Slot 2');
    rig.tap(BTN.down, 1);
    rig.tap(BTN.options); // close without choosing
    expect(rig.overlay).toBeNull();
    rig.seconds(0.3);
    expect(items(rig)).toEqual(before);
    // Reopened: Cross picks up afresh instead of completing the old move.
    rig.tap(BTN.down);
    rig.navTo('Slot 2');
    rig.tap(BTN.cross);
    rig.seconds(0.2);
    expect(items(rig)).toEqual(before);
    rig.navTo('Slot 4');
    rig.tap(BTN.cross);
    rig.seconds(0.2);
    expect(items(rig)).toEqual([before[0], '-', before[2], before[1], '-']);
    rig.tap(BTN.circle);
    expect(rig.overlay).toBeNull();
  });

  it('a swap or split chosen just before closing is applied once', async () => {
    const rig = await open();
    const before = items(rig);
    rig.tap(BTN.down);
    rig.tap(BTN.cross);
    rig.navTo('Slot 2');
    rig.button(BTN.cross, true);
    rig.button(BTN.circle, true); // swap and close in the same poll
    rig.frame(3);
    rig.button(BTN.cross, false);
    rig.button(BTN.circle, false);
    rig.seconds(0.3);
    expect(rig.overlay).toBeNull();
    expect(items(rig)).toEqual([before[1], before[0], before[2], '-', '-']);
    rig.tap(BTN.down);
    rig.navTo('Slot 3');
    rig.set(BTN.triangle, true);
    rig.button(BTN.circle, true);
    rig.frame(3);
    rig.button(BTN.triangle, false);
    rig.button(BTN.circle, false);
    rig.seconds(0.3);
    expect(items(rig)).toEqual([before[1], before[0], 'mendx1', 'mendx1', '-']);
    expect(rig.events.filter((e) => e.type === 'melee')).toEqual([]);
    expect(rig.me.mode).toBe('combat');
  });
});

// ---------------------------------------------------------------- focus loss and pause

describe('offline Solo pauses when focus is lost and needs a deliberate resume', () => {
  const solo = async () => {
    const rig = await Rig.open();
    rig.choose('Play');
    expect([rig.state, rig.app.mode?.kind]).toEqual(['playing', 'solo']);
    rig.seconds(1);
    return rig;
  };
  const frozen = (rig: Rig) => {
    const { tick } = rig.sim;
    const time = rig.sim.match.time;
    rig.seconds(3);
    expect([rig.state, rig.sim.tick, rig.sim.match.time]).toEqual(['paused', tick, time]);
  };

  it.each([
    ['window blur', (r: Rig) => r.blur(), (r: Rig) => r.focus()],
    [
      'hidden tab',
      (r: Rig) => {
        r.doc.visibilityState = 'hidden';
        r.doc.dispatchEvent({ type: 'visibilitychange' });
        r.frame();
      },
      (r: Rig) => {
        r.doc.visibilityState = 'visible';
        r.doc.dispatchEvent({ type: 'visibilitychange' });
        r.frame();
      },
    ],
  ] as const)('%s', async (_name, away, back) => {
    const rig = await solo();
    away(rig);
    expect([rig.state, rig.screen]).toEqual(['paused', 'pause']);
    frozen(rig);
    back(rig);
    frozen(rig);
    // Playing inputs do not resume: moving, firing, jumping keys, the mouse.
    rig.stick('left', 0, -1);
    rig.button(BTN.r2, true);
    rig.key('KeyW', true);
    rig.key('Space', true);
    rig.moveMouse(50, 0);
    rig.mouse(0, true);
    frozen(rig);
    rig.stick('left', 0, 0);
    rig.button(BTN.r2, false);
    rig.key('KeyW', false);
    rig.key('Space', false);
    rig.mouse(0, false);
    const { tick } = rig.sim;
    rig.choose('Resume');
    rig.seconds(1);
    expect(rig.state).toBe('playing');
    expect(rig.sim.tick).toBeGreaterThan(tick + 50);
  });

  it('spectating pauses too, and a match running behind the results screen is held', async () => {
    const rig = await solo();
    rig.sim.queueDamage({ target: 0, amount: 999, source: 1, cause: 'weapon', weapon: 'carbine', headshot: false, pos: rig.me.pos, sourcePos: rig.me.pos });
    rig.seconds(1.5);
    expect([rig.me.alive, rig.state]).toEqual([false, 'results']);
    rig.blur();
    const { tick } = rig.sim;
    rig.seconds(2);
    expect(rig.sim.tick).toBe(tick);
    rig.focus();
    rig.seconds(2);
    expect(rig.sim.tick).toBe(tick);
    rig.choose('Spectate');
    rig.seconds(0.5);
    expect(rig.state).toBe('spectating');
    expect(rig.sim.tick).toBeGreaterThan(tick);
    rig.blur();
    frozen(rig);
    rig.focus();
    rig.choose('Resume');
    rig.seconds(0.5);
    expect(rig.state).toBe('spectating');
  });
});

// ---------------------------------------------------------------- repeats and taps

describe('context changes beat pending repeats', () => {
  const open = async (quick: boolean, layout: Layout = 'default') => {
    const rig = await Rig.open({ settings: withPreset(layout, quick) });
    rig.startPractice();
    rig.arm();
    rig.me.inventory.salvage = 900;
    const start = rig.ledger();
    rig.tap(BTN.circle);
    // Holding R2 while strafing lays one wall after another.
    rig.button(BTN.r2, true);
    rig.stick('left', 1, 0);
    rig.seconds(1);
    const laid = rig.used(start).pieces;
    expect(laid).toBeGreaterThanOrEqual(2);
    expect(rig.used(start)).toEqual(delta({ pieces: laid, salvage: laid * BUILD.cost.wall }));
    return { rig, start };
  };
  const holdForEdit = (r: Rig) => {
    r.button(BTN.circle, true);
    r.seconds(0.4);
    r.button(BTN.circle, false);
    r.frame(3);
  };
  const CHANGES = [
    ['leaving for combat', (r: Rig) => r.tap(BTN.circle), (r: Rig) => r.me.mode === 'combat', (r: Rig) => r.tap(BTN.circle)],
    ['opening the inventory', (r: Rig) => r.tap(BTN.down), (r: Rig) => r.overlay === 'inventory', (r: Rig) => r.tap(BTN.circle)],
    ['a pause', (r: Rig) => r.tap(BTN.options), (r: Rig) => r.state === 'paused', (r: Rig) => r.tap(BTN.cross)],
    ['an edit', holdForEdit, (r: Rig) => r.me.mode === 'edit', (r: Rig) => r.tap(BTN.triangle)],
  ] as const;

  it.each([false, true])('control: with no context change the same turn keeps building (quick build %s)', async (quick) => {
    const { rig, start } = await open(quick);
    rig.stick('left', 0, 0);
    rig.seconds(0.3);
    const before = rig.used(start).pieces;
    rig.stick('right', 1, 0);
    rig.stick('left', -1, 0);
    rig.seconds(0.6);
    expect(rig.used(start).pieces).toBeGreaterThan(before);
  });

  describe.each([false, true])('quick build %s', (quick) => {
    it.each(CHANGES)('%s ends the repeat; the held trigger stays dead until released', async (_name, change, changed, restore) => {
      const { rig, start } = await open(quick);
      rig.stick('left', 0, 0); // only the trigger stays down
      rig.seconds(0.3);
      change(rig);
      expect(changed(rig)).toBe(true);
      const after = rig.used(start);
      rig.seconds(0.5);
      restore(rig);
      expect([rig.state, rig.overlay, rig.me.mode]).toEqual(['playing', null, 'build']);
      // Turn and walk so the targeted cell keeps changing under the held trigger.
      rig.stick('right', 1, 0);
      rig.stick('left', -1, 0);
      rig.seconds(0.6);
      rig.stick('right', 0, 0);
      rig.stick('left', 0, 0);
      rig.seconds(0.3);
      expect(rig.used(start)).toEqual(after);
      rig.set(BTN.r2, false);
      rig.tap(BTN.r2);
      expect(rig.used(start).pieces).toBe(after.pieces + 1);
      expect(rig.used(start).salvage).toBe(after.salvage + BUILD.cost.wall);
    });
  });

  it('a held menu direction does not carry its repeat out of the menu', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.tap(BTN.down); // the inventory
    rig.button(BTN.down, true);
    rig.seconds(1); // repeating through the slots
    rig.tap(BTN.circle);
    expect(rig.overlay).toBeNull();
    rig.seconds(1);
    expect(rig.overlay).toBeNull();
    rig.set(BTN.down, false);
    rig.seconds(0.3);
    expect(rig.overlay).toBeNull();
  });

  it('holding the map or inventory button opens it once without scrolling it', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.button(BTN.down, true);
    rig.frame(2);
    const focus = rig.focusLabel;
    rig.seconds(1.5);
    expect([rig.overlay, rig.focusLabel]).toEqual(['inventory', focus]);
  });
});

describe('one tap, one action; a sustained hold repeats only where intended', () => {
  const open = async (settings?: (s: Settings) => void) => {
    const rig = await Rig.open({ settings });
    rig.startPractice();
    return { rig, start: rig.arm() };
  };
  it('automatic repeats while held; semi-automatic, heal, reload and melee happen once', async () => {
    const { rig, start } = await open();
    rig.tap(BTN.r2, 1);
    expect(rig.used(start)).toEqual(delta({ light: 1 }));
    rig.seconds(0.3);
    rig.button(BTN.r2, true);
    rig.frame(60);
    rig.set(BTN.r2, false);
    // One second of the carbine at 0.135 s per round.
    expect(rig.used(start).light).toBe(1 + Math.floor(1 / WEAPONS.carbine.fireInterval) + 1);

    rig.tap(BTN.r1); // scattergun
    rig.seconds(0.8);
    rig.button(BTN.r2, true);
    rig.seconds(3);
    rig.set(BTN.r2, false);
    expect(rig.used(start).shells).toBe(1);
    rig.seconds(1);
    rig.button(BTN.square, true);
    rig.seconds(5);
    rig.set(BTN.square, false);
    expect(count(rig, 'reload')).toBe(2); // one reload: its start and its end
    rig.button(BTN.triangle, true);
    rig.seconds(3);
    rig.set(BTN.triangle, false);
    expect(count(rig, 'melee')).toBe(1);
    rig.tap(BTN.r1); // mend
    rig.seconds(0.6);
    rig.button(BTN.r2, true);
    rig.seconds(10);
    expect(count(rig, 'useStart')).toBe(1);
    expect(rig.used(start).mend).toBe(1);
  });

  it('a held jump jumps once', async () => {
    const { rig } = await open();
    let takeoffs = 0;
    let grounded = rig.me.grounded;
    rig.button(BTN.cross, true);
    for (let i = 0; i < 180; i++) {
      rig.frame();
      if (grounded && !rig.me.grounded) takeoffs++;
      grounded = rig.me.grounded;
    }
    expect(takeoffs).toBe(1);
  });

  it.each([false, true])('build (quick %s): a tap places one wall and a still hold adds nothing more', async (quick) => {
    const { rig, start } = await open(withPreset('default', quick));
    rig.tap(BTN.circle);
    rig.tap(BTN.r2, 1);
    rig.seconds(0.5);
    expect(rig.used(start)).toEqual(WALL);
    rig.stick('right', -1, 0); // turn to face another side
    rig.frame(30);
    rig.stick('right', 0, 0);
    const turned = rig.ledger();
    rig.button(BTN.r2, true);
    rig.seconds(3);
    rig.set(BTN.r2, false);
    rig.seconds(0.3);
    expect(rig.used(turned)).toEqual(WALL);
    expect(count(rig, 'buildReject')).toBe(0);
  });

  it('a long dismantle hold removes one piece', async () => {
    const { rig, start } = await open(withPreset('default', true));
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.stick('left', 1, 0);
    rig.button(BTN.r2, true);
    rig.seconds(0.6);
    rig.set(BTN.r2, false);
    rig.stick('left', 0, 0);
    const laid = rig.used(start).pieces;
    expect(laid).toBeGreaterThanOrEqual(2);
    rig.seconds(0.3);
    rig.button(BTN.down, true);
    rig.seconds(3);
    rig.set(BTN.down, false);
    expect(rig.used(start).pieces).toBe(laid - 1);
    expect(rig.overlay).toBeNull();
  });

  it('a mouse click shorter than a frame fires once and places once', async () => {
    const { rig, start } = await open();
    rig.click(rig.canvas);
    rig.mouse(0, true);
    rig.mouse(0, false);
    rig.seconds(0.5);
    expect(rig.used(start)).toEqual(delta({ light: 1 }));
    rig.tapKey('KeyF');
    rig.mouse(0, true);
    rig.mouse(0, false);
    rig.seconds(0.5);
    expect(rig.used(start)).toEqual(delta({ ...WALL, light: 1 }));
  });
});

// ---------------------------------------------------------------- tap and hold

describe('tap and hold thresholds, progress and the edit entry', () => {
  const ring = (rig: Rig) => {
    const box = rig.root.querySelector('.sb-progress-box')!;
    return box.visible() ? box.querySelector('.sb-progress-label')!.textContent : null;
  };

  it('Circle: the hold shows progress, enters Edit and its release neither toggles nor confirms', async () => {
    const rig = await Rig.open({ settings: withPreset('default', false, (s) => (s.confirmOnRelease = { kbm: true, gamepad: true })) });
    rig.startPractice();
    rig.arm();
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.tap(BTN.circle);
    expect(ring(rig)).toBeNull();
    rig.button(BTN.circle, true);
    rig.frame(9); // 150 ms
    expect(ring(rig)).toBe('Hold to edit piece');
    expect(rig.me.mode).toBe('combat');
    rig.frame(9); // 300 ms
    expect(rig.me.mode).toBe('edit');
    expect(ring(rig)).toBeNull();
    rig.set(BTN.circle, false);
    rig.seconds(0.5);
    expect([rig.me.mode, rig.me.edit?.selection, rig.wall.removed, rig.wall.version]).toEqual(['edit', 0, 0, 1]);
  });

  it('D-pad down in Build: a half-hearted hold does neither; the full hold shows progress and dismantles', async () => {
    const rig = await Rig.open({ settings: withPreset('default', true) });
    rig.startPractice();
    const start = rig.arm();
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.button(BTN.down, true);
    rig.frame(27); // 450 ms: past the tap, short of the hold
    expect(ring(rig)).toBe('Hold to dismantle');
    rig.set(BTN.down, false);
    rig.frame(5);
    expect([rig.overlay, rig.used(start).pieces]).toEqual([null, 1]);
    expect(ring(rig)).toBeNull();
    rig.button(BTN.down, true);
    rig.seconds(0.7);
    rig.set(BTN.down, false);
    rig.frame(5);
    expect([rig.overlay, rig.used(start).pieces]).toEqual([null, 0]);
    rig.tap(BTN.down); // a tap is the inventory
    expect(rig.overlay).toBe('inventory');
  });

  it('G in Build: the release that opens Edit does not confirm it, even with confirm-on-release', async () => {
    const rig = await Rig.open({ settings: (s) => (s.confirmOnRelease = { kbm: true, gamepad: true }) });
    rig.startPractice();
    rig.arm();
    rig.click(rig.canvas);
    rig.tapKey('KeyF');
    rig.tapMouse(0);
    rig.tapKey('KeyG');
    rig.seconds(0.5);
    expect([rig.me.mode, rig.me.edit?.returnMode, rig.me.edit?.selection, rig.wall.removed, rig.wall.version]).toEqual(['edit', 'build', 0, 0, 1]);
  });
});

// ---------------------------------------------------------------- returning from Edit

describe('after an edit the previous context returns', () => {
  const PAD_WAYS = [
    ['confirm', BTN.circle],
    ['cancel', BTN.triangle],
    ['reset', BTN.l2],
  ] as const;
  describe.each(['default', 'alternate'] as const)('controller, %s layout', (layout) => {
    it.each(PAD_WAYS)('%s returns to combat or to Build, whichever it came from', async (_name, button) => {
      const rig = await Rig.open({ settings: withPreset(layout, false) });
      rig.startPractice();
      const start = rig.arm();
      rig.tap(BTN.circle);
      rig.tap(BTN.r2);
      for (const mode of ['build', 'combat'] as const) {
        if (rig.me.mode !== mode) rig.tap(BTN.circle);
        expect(rig.me.mode).toBe(mode);
        enterEdit(rig, layout);
        // Held for a second: Circle, Triangle and L2 mean other things outside Edit.
        rig.button(button, true);
        rig.seconds(1);
        expect([rig.me.mode, rig.me.aiming]).toEqual([mode, false]);
        rig.set(button, false);
        rig.seconds(0.3);
        expect(rig.me.mode).toBe(mode);
      }
      expect(rig.used(start)).toEqual(WALL);
      expect(rig.events.filter((e) => e.type === 'melee')).toEqual([]);
    });
  });

  it.each([
    ['confirm (G)', (r: Rig) => r.tapKey('KeyG')],
    ['reset (right button)', (r: Rig) => r.tapMouse(2)],
    [
      'cancel (Escape)',
      (r: Rig) => {
        r.key('Escape', true);
        r.unlockByBrowser();
        r.key('Escape', false);
        r.frame(3);
        r.click(r.canvas);
      },
    ],
  ] as const)('keyboard and mouse: %s returns to Build, then to combat', async (_name, leave) => {
    const rig = await Rig.open();
    rig.startPractice();
    const start = rig.arm();
    rig.click(rig.canvas);
    rig.tapKey('KeyF');
    rig.tapMouse(0);
    for (const mode of ['build', 'combat'] as const) {
      if (rig.me.mode !== mode) rig.tapKey('KeyF');
      rig.tapKey('KeyG'); // tap in Build, press in combat
      expect(rig.me.mode).toBe('edit');
      leave(rig);
      expect([rig.state, rig.me.mode]).toEqual(['playing', mode]);
    }
    expect(rig.used(start)).toEqual(WALL);
  });
});

// ---------------------------------------------------------------- uninterrupted movement and camera

describe('movement and camera carry through combat, Build and Edit', () => {
  /** Runs `change` while checking every frame still moves and turns. */
  function flowing(rig: Rig, turn: () => void, change: (step: (n: number) => void) => void): void {
    let { x, z } = rig.me.pos;
    let yaw = rig.app.input.look.yaw;
    const step = (n: number) => {
      for (let i = 0; i < n; i++) {
        turn();
        rig.frame();
        expect(Math.hypot(rig.me.pos.x - x, rig.me.pos.z - z), `moving in ${rig.me.mode}`).toBeGreaterThan(0.005);
        expect(rig.app.input.look.yaw, `turning in ${rig.me.mode}`).not.toBe(yaw);
        ({ x, z } = rig.me.pos);
        yaw = rig.app.input.look.yaw;
      }
    };
    change(step);
  }

  it('controller: left and right sticks keep working across toggles, an edit and a cancel', async () => {
    const rig = await Rig.open({ settings: withPreset('default', true) });
    rig.startPractice();
    rig.arm();
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.tap(BTN.circle);
    rig.stick('left', 0.45, 0);
    rig.stick('right', 0.16, 0);
    rig.seconds(0.2);
    flowing(rig, () => {}, (step) => {
      const press = (i: number, held: number) => {
        rig.button(i, true);
        step(held);
        rig.button(i, false);
        step(3);
      };
      press(BTN.circle, 3); // Build
      expect(rig.me.mode).toBe('build');
      press(BTN.circle, 3); // combat
      press(BTN.circle, 20); // hold: Edit
      expect(rig.me.mode).toBe('edit');
      press(BTN.triangle, 3); // cancel
      expect(rig.me.mode).toBe('combat');
      step(10);
    });
  });

  it('keyboard and mouse: a strafe key and mouse look keep working across F and G', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.arm();
    rig.click(rig.canvas);
    rig.tapKey('KeyF');
    rig.tapMouse(0);
    rig.tapKey('KeyF');
    let swing = 3;
    rig.key('KeyD', true);
    rig.frame(2);
    flowing(rig, () => rig.moveMouse((swing = -swing), 0), (step) => {
      const press = (code: string) => {
        rig.key(code, true);
        step(3);
        rig.key(code, false);
        step(3);
      };
      press('KeyG');
      expect(rig.me.mode).toBe('edit');
      press('KeyG');
      expect(rig.me.mode).toBe('combat');
      press('KeyF');
      expect(rig.me.mode).toBe('build');
      press('KeyF');
      expect(rig.me.mode).toBe('combat');
      step(10);
    });
  });
});

// ---------------------------------------------------------------- quick build and preview

describe('quick build and preview-first', () => {
  it.each(['controller', 'mouse'] as const)('%s: quick build shows the cell before the press, places on press, never on release', async (device) => {
    const rig = await Rig.open({ settings: withPreset('default', true) });
    rig.startPractice();
    const start = rig.arm();
    if (device === 'mouse') rig.click(rig.canvas);
    const press = (down: boolean) => (device === 'mouse' ? rig.mouse(0, down) : rig.button(BTN.r2, down));
    if (device === 'mouse') rig.tapKey('KeyF');
    else rig.tap(BTN.circle);
    const preview = rig.view.buildPreview!;
    expect(preview).toMatchObject({ type: 'wall', valid: true });
    expect(rig.used(start)).toEqual(NOTHING);
    press(true);
    rig.frame();
    expect(rig.used(start)).toEqual(WALL);
    const { gx, gz, axis, y } = rig.wall;
    expect([gx, gz, axis, y]).toEqual([preview.gx, preview.gz, preview.axis, preview.y]);
    press(false);
    rig.seconds(0.5);
    expect(rig.used(start)).toEqual(WALL);
  });

  it.each(['controller', 'mouse'] as const)('%s: preview-first shows the cell, waits for the release and places it there', async (device) => {
    const rig = await Rig.open({ settings: withPreset('default', false) });
    rig.startPractice();
    const start = rig.arm();
    if (device === 'mouse') rig.click(rig.canvas);
    const press = (down: boolean) => (device === 'mouse' ? rig.mouse(0, down) : rig.button(BTN.r2, down));
    if (device === 'mouse') rig.tapKey('KeyF');
    else rig.tap(BTN.circle);
    press(true);
    rig.frame(8);
    const preview = rig.view.buildPreview!;
    expect(preview).toMatchObject({ type: 'wall', valid: true });
    expect(rig.used(start)).toEqual(NOTHING);
    press(false);
    rig.frame(3);
    expect(rig.used(start)).toEqual(WALL);
    expect([rig.wall.gx, rig.wall.gz, rig.wall.axis, rig.wall.y]).toEqual([preview.gx, preview.gz, preview.axis, preview.y]);
  });
});

// ---------------------------------------------------------------- separate action maps

describe('each press belongs to one context', () => {
  const CONTEXTS: InputContext[] = ['combat', 'build', 'edit', 'inventory', 'map', 'menu', 'spectate', 'transport'];
  const KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'ShiftLeft', 'KeyC', 'KeyR', 'KeyE', 'KeyQ', 'KeyF', 'KeyG', 'KeyV', 'KeyX', 'KeyZ', 'KeyB', 'KeyT', 'KeyH', 'KeyM', 'Tab', 'Escape', 'Enter', 'Digit1', 'Digit3', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Mouse0', 'Mouse1', 'Mouse2'];
  const PAD = Object.values(BTN);
  const MOVES = new Set<string | number>(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'KeyC', 'Space', BTN.cross, BTN.l3, BTN.r3]);
  const MOVE_EDGES = new Set(['jumpPressed', 'sprintPressed', 'crouchPressed']);

  /** Every non-movement thing a command can ask for. */
  const actions = (c: ActorCommand): string[] =>
    [
      c.fire && 'fire', c.firePressed && 'firePressed', c.aim && 'aim', c.reloadPressed && 'reload', c.interactPressed && 'interact',
      c.meleePressed && 'melee', c.selectSlot !== null && 'slot', c.cycleSlot !== 0 && 'cycle', c.buildTogglePressed && 'buildToggle',
      c.editPressed && 'edit', c.selectPiece !== null && 'piece', c.buildHold !== null && 'place', c.rotatePressed && 'rotate',
      c.repairPressed && 'repair', c.dismantlePressed && 'dismantle', c.editSelectPressed && 'select', c.editSelectHeld && 'selectHeld',
      c.editConfirmPressed && 'confirm', c.editResetPressed && 'reset', c.editCancelPressed && 'cancel', c.shoulderPressed && 'shoulder',
      c.jumpPressed && 'jumpPressed', c.sprintPressed && 'sprintPressed', c.crouchPressed && 'crouchPressed',
    ].filter((a): a is string => !!a);

  function bench(layout: Layout, quick: boolean) {
    const settings = defaultSettings();
    withPreset(layout, quick)(settings);
    let time = 10_000;
    const pad = makePad();
    const target = new FakeTarget();
    const input = createInputSystem(target, settings, {
      getGamepads: () => [pad] as unknown as Gamepad[],
      now: () => time,
      document: new FakeDocument(),
      storage: { getItem: () => null, setItem: () => undefined },
    });
    const info = (context: InputContext): InputFrameInfo => ({
      context,
      ruleset: 'build',
      aimFriction: 0,
      actor: context === 'menu' ? null : { mode: context === 'build' || context === 'edit' ? context : 'combat', move: 'ground', activeKind: 'weapon', interaction: true, aiming: false, buildPiece: 'wall' },
    });
    const frames = (context: InputContext, n: number) => {
      const seen: string[] = [];
      let last: ActorCommand | null = null;
      for (let i = 0; i < n; i++) {
        time += 100;
        input.update(0.1, info(context));
        last = input.command(info(context));
        seen.push(...actions(last), ...input.takeUiActions().map((a) => `ui:${a.type}`));
      }
      return { seen, last: last! };
    };
    const set = (code: string | number, down: boolean) => {
      if (typeof code === 'number') pad.buttons[code] = { pressed: down, value: down ? 1 : 0 };
      else if (code.startsWith('Mouse')) target.dispatch(down ? 'mousedown' : 'mouseup', { button: Number(code.slice(5)) });
      else target.dispatch(down ? 'keydown' : 'keyup', { code, repeat: false });
    };
    return { input, frames, set };
  }

  it('the matrix presses do something in their own context', () => {
    const own = (context: InputContext, code: string | number) => {
      const rig = bench('default', true);
      rig.frames(context, 12); // past the guard on newly arrived screens
      rig.set(code, true);
      const held = rig.frames(context, 8).seen;
      rig.set(code, false);
      return [...new Set([...held, ...rig.frames(context, 3).seen])];
    };
    expect(own('combat', BTN.r2)).toEqual(expect.arrayContaining(['fire', 'firePressed']));
    expect(own('combat', 'Mouse2')).toContain('aim');
    expect(own('build', 'Mouse0')).toContain('place');
    expect(own('build', BTN.r1)).toEqual(expect.arrayContaining(['piece', 'place']));
    expect(own('edit', 'Mouse0')).toEqual(expect.arrayContaining(['select', 'selectHeld']));
    expect(own('edit', BTN.circle)).toContain('confirm');
    expect(own('inventory', BTN.square)).toContain('ui:dropItem');
    expect(own('menu', BTN.cross)).toContain('ui:accept');
    expect(own('spectate', BTN.triangle)).toContain('ui:restart');
    expect(own('map', BTN.circle)).toContain('ui:back');
  });

  it.each([
    ['default', true],
    ['alternate', false],
  ] as const)('%s layout: nothing pressed or half-pressed in one context does anything in another until released', (layout, quick) => {
    const leaks: string[] = [];
    for (const code of [...KEYS, ...PAD]) {
      for (const from of CONTEXTS) {
        for (const to of CONTEXTS) {
          if (from === to) continue;
          const rig = bench(layout, quick);
          rig.frames(from, 2);
          rig.set(code, true);
          // A single short frame with no simulation tick: tap/hold gestures are
          // still pending and a latched press has not been read yet. Menu actions
          // of that frame belong to `from`, as the app handles them at once.
          rig.input.update(0.016, { context: from, actor: from === 'menu' ? null : { mode: 'combat', move: 'ground', activeKind: 'weapon', interaction: true, aiming: false, buildPiece: 'wall' }, aimFriction: 0, ruleset: 'build' });
          rig.input.takeUiActions();
          const held = rig.frames(to, 8);
          rig.set(code, false);
          const released = rig.frames(to, 3);
          // Only movement may carry on, and only between playing contexts.
          const carries = MOVES.has(code) && from !== 'menu' && to !== 'menu';
          const seen = [...held.seen, ...released.seen].filter((a) => !(carries && MOVE_EDGES.has(a)));
          if (seen.length) leaks.push(`${code}: ${from} -> ${to}: ${[...new Set(seen)].join(',')}`);
          const moving = held.last.moveX !== 0 || held.last.moveY !== 0 || held.last.jumpHeld || held.last.crouchHeld || held.last.sprintHeld;
          if (moving && !carries) leaks.push(`${code}: ${from} -> ${to}: moves`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });
});

// ---------------------------------------------------------------- without a mouse

describe('a controller alone covers menus, building, editing, spectating and restarting', () => {
  it.each([
    ['DualSense', DUALSENSE],
    ['Xbox', XBOX],
  ] as const)('%s', async (_name, id) => {
    const rig = await Rig.open({ pad: id });
    // Menus: choose a mode, look through settings, return.
    rig.choose('Zero Build');
    expect(rig.find('.sb-mode-zero').getAttribute('aria-checked')).toBe('true');
    rig.choose('Build');
    rig.choose('Settings');
    rig.tap(BTN.r1);
    rig.tap(BTN.l1);
    rig.tap(BTN.circle);
    expect(rig.screen).toBe('home');
    // Practice: build and edit.
    rig.startPractice();
    const start = rig.arm();
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    enterEdit(rig, 'default');
    rig.button(BTN.r2, true);
    rig.frame(5);
    rig.set(BTN.r2, false);
    rig.tap(BTN.circle);
    expect(tiles(rig.wall.removed)).toBe(1);
    expect(rig.used(start)).toEqual(WALL);
    // Restart the course and leave for the menu from the pause screen.
    rig.tap(BTN.options);
    rig.choose('Restart course');
    expect([rig.state, rig.sim.build.pieces.size]).toEqual(['playing', 0]);
    rig.tap(BTN.options);
    rig.choose('Quit to menu');
    expect(rig.screen).toBe('home');
    // Solo: deploy, get eliminated, spectate, switch, restart, restart again.
    rig.choose('Play');
    expect([rig.state, rig.me.move]).toEqual(['playing', 'transport']);
    rig.seconds(8);
    rig.tap(BTN.cross);
    rig.seconds(0.5);
    expect(rig.me.move).not.toBe('transport');
    rig.sim.queueDamage({ target: 0, amount: 999, source: 1, cause: 'weapon', weapon: 'carbine', headshot: false, pos: rig.me.pos, sourcePos: rig.me.pos });
    rig.seconds(1.5);
    expect([rig.state, rig.screen]).toEqual(['results', 'results']);
    rig.choose('Spectate');
    rig.seconds(0.3);
    expect(rig.state).toBe('spectating');
    const first = rig.app.viewedId;
    rig.tap(BTN.r1);
    const second = rig.app.viewedId;
    expect(second).not.toBe(first);
    rig.tap(BTN.l1);
    expect(rig.app.viewedId).toBe(first);
    rig.tap(BTN.up); // the map, and back
    expect(rig.overlay).toBe('map');
    rig.tap(BTN.circle);
    rig.seconds(0.6); // arriving in the spectator view ignores Accept for half a second
    rig.tap(BTN.options);
    expect(rig.state).toBe('paused');
    rig.tap(BTN.cross);
    expect(rig.state).toBe('spectating');
    const seed = rig.app.mode!.seed;
    rig.seconds(1);
    rig.tap(BTN.triangle);
    expect([rig.state, rig.me.alive]).toEqual(['playing', true]);
    expect(rig.app.mode!.seed).not.toBe(seed);
    // Results can also restart directly with Triangle.
    rig.seconds(8);
    rig.tap(BTN.cross);
    rig.seconds(0.5);
    rig.sim.queueDamage({ target: 0, amount: 999, source: 1, cause: 'weapon', weapon: 'carbine', headshot: false, pos: rig.me.pos, sourcePos: rig.me.pos });
    rig.seconds(2);
    expect(rig.state).toBe('results');
    const next = rig.app.mode!.seed;
    rig.tap(BTN.triangle);
    expect([rig.state, rig.me.alive]).toEqual(['playing', true]);
    expect(rig.app.mode!.seed).not.toBe(next);
    expect(rig.app.input.device()).toBe('gamepad');
  });
});

// ---------------------------------------------------------------- settings, prompts, hot swapping

describe('settings, remapping and prompts from the menus', () => {
  it('dead zone, curve, ADS sensitivity, invert Y and quick build changed with the pad take effect', async () => {
    const rig = await Rig.open();
    settingsTab(rig, 'aim');
    const adjust = (label: string, dir: number, times: number) => {
      rig.navTo(label);
      for (let i = 0; i < times; i++) rig.tap(dir > 0 ? BTN.right : BTN.left, 1);
    };
    adjust('Left stick dead zone', 1, 16);
    adjust('Right stick dead zone', 1, 8);
    adjust('Response curve', -1, 30);
    adjust('Aim-down-sights multiplier', -1, 0);
    // Two sliders share that name: the second is the controller's.
    rig.navTo('Aim-down-sights multiplier');
    rig.tap(BTN.down, 1);
    adjust('Aim-down-sights multiplier', -1, 5);
    rig.choose('Invert vertical look (Controller)');
    const s = rig.app.settings;
    expect([s.padDeadzoneLeft, s.padDeadzoneRight, s.padCurve, s.padAdsScale, s.invertY.gamepad, s.invertY.kbm]).toEqual([0.3, 0.2, 1, 0.3, true, false]);
    expect(s.mouseAdsScale).toBe(defaultSettings().mouseAdsScale);
    rig.tap(BTN.circle);
    settingsTab(rig, 'gameplay');
    rig.choose('Quick build (Controller)');
    expect(rig.app.settings.quickBuild.gamepad).toBe(true);
    rig.tap(BTN.circle);
    rig.startPractice();
    rig.arm();
    const at = { ...rig.me.pos };
    rig.stick('left', 0.28, 0); // inside the new dead zone
    rig.seconds(0.5);
    expect(rig.me.pos.x).toBeCloseTo(at.x, 3);
    rig.stick('left', 0, 0);
    const turn = (x: number, y: number) => {
      rig.app.input.setLook(0, 0);
      rig.stick('right', x, y);
      rig.frame(30);
      rig.stick('right', 0, 0);
      rig.frame(2);
      return { ...rig.app.input.look };
    };
    expect(turn(0.18, 0)).toEqual({ yaw: 0, pitch: 0 });
    // Linear curve: half the travel between dead zone (0.2) and rim (0.96) turns at half speed.
    expect(turn(0.58, 0).yaw / turn(1, 0).yaw).toBeCloseTo(0.5, 1);
    const hip = turn(1, -1);
    expect(hip.pitch).toBeLessThan(0); // inverted
    rig.button(BTN.l2, true);
    rig.seconds(0.4);
    const aimed = turn(1, -1);
    expect(aimed.yaw / hip.yaw).toBeCloseTo(0.3, 1);
    rig.button(BTN.l2, false);
  });

  it('mouse sensitivity, ADS multiplier and invert Y are its own, not the controller\'s', async () => {
    const look = async (settings?: (s: Settings) => void) => {
      const rig = await Rig.open({ settings });
      rig.startPractice();
      rig.click(rig.canvas);
      const move = () => {
        rig.app.input.setLook(0, 0);
        rig.moveMouse(100, 100);
        rig.frame();
        return { ...rig.app.input.look };
      };
      return { rig, move };
    };
    const base = (await look()).move();
    const { rig, move } = await look((s) => {
      s.mouseSensitivity = 2;
      s.mouseAdsScale = 0.3;
      s.invertY = { kbm: true, gamepad: false };
    });
    const hip = move();
    expect(hip.yaw / base.yaw).toBeCloseTo(2, 5);
    expect(hip.pitch / base.pitch).toBeCloseTo(-2, 5);
    rig.mouse(2, true);
    rig.seconds(0.4);
    expect(move().yaw / hip.yaw).toBeCloseTo(0.3, 5);
    rig.mouse(2, false);
    rig.seconds(0.4);
    rig.app.input.setLook(0, 0);
    rig.stick('right', 0, 1); // stick down still looks down
    rig.frame(20);
    expect(rig.app.input.look.pitch).toBeLessThan(0);
  });

  it('remaps jump with the pad, reports the swapped action and uses the new button in play', async () => {
    const rig = await Rig.open();
    settingsTab(rig, 'controls');
    rig.choose('Controller');
    rig.choose('Rebind Jump');
    rig.tap(BTN.l3); // sprint's button: swapped
    expect(rig.find('.sb-settings-message').textContent).toBe('Binding saved. Swapped with Sprint.');
    rig.seconds(0.4);
    rig.tap(BTN.circle);
    expect(rig.screen).toBe('home');
    rig.startPractice();
    rig.tap(BTN.cross);
    expect(rig.me.grounded).toBe(true);
    rig.tap(BTN.l3);
    expect(rig.me.grounded).toBe(false);
  });

  it.each([
    ['DualSense', DUALSENSE, '✕', '○'],
    ['Xbox', XBOX, 'A', 'B'],
  ] as const)('prompts follow the device that was last used (%s)', async (_name, id, accept, back) => {
    const rig = await Rig.open({ pad: id });
    rig.startPractice();
    rig.tap(BTN.options);
    const hints = () => rig.find('.sb-pause .sb-hints').textContent;
    expect(hints()).toBe(`D-padMove${accept}Select${back}Back`);
    rig.tapKey('ArrowDown');
    expect(hints()).toBe('ArrowsMoveEnterSelectEscBack');
    rig.tap(BTN.down);
    expect(hints()).toBe(`D-padMove${accept}Select${back}Back`);
  });

  it('the settings screen redraws its prompts when the device changes on it', async () => {
    const rig = await Rig.open({ pad: DUALSENSE });
    rig.startPractice();
    rig.tap(BTN.options);
    rig.choose('Settings');
    expect(rig.screen).toBe('settings');
    const hints = () => rig.find('.sb-settings .sb-hints').textContent;
    expect(hints()).toContain('✕');
    rig.tapKey('ArrowDown');
    expect(hints()).toContain('Esc');
    rig.tap(BTN.down);
    expect(hints()).toContain('✕');
  });
});

// ---------------------------------------------------------------- disconnect and pointer lock

describe('disconnection and lost pointer lock', () => {
  it('pointer lock lost in play pauses; the click that resumes does not shoot', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    const start = rig.arm();
    rig.click(rig.canvas);
    rig.key('KeyD', true);
    rig.seconds(0.2);
    rig.unlockByBrowser();
    expect(rig.state).toBe('paused');
    const tick = rig.sim.tick;
    rig.seconds(1);
    expect(rig.sim.tick).toBe(tick);
    rig.key('KeyD', false);
    rig.click(rig.buttonLabelled('Resume'));
    rig.seconds(0.5);
    expect([rig.state, rig.locked, rig.used(start).light]).toEqual(['playing', true, 0]);
    expect(Math.hypot(rig.me.vel.x, rig.me.vel.z)).toBeLessThan(0.05);
    rig.tapMouse(0);
    expect(rig.used(start)).toEqual(delta({ light: 1 }));
  });

  it('unplugging while in a menu or overlay changes nothing and replugging works', async () => {
    const rig = await Rig.open();
    rig.pads[0] = null;
    rig.frame(5);
    expect(rig.state).toBe('menu');
    rig.pads[0] = rig.pad;
    rig.frame(5);
    rig.startPractice();
    rig.tap(BTN.down);
    const start = rig.arm();
    rig.pads[0] = null;
    rig.frame(5);
    expect([rig.state, rig.overlay]).toEqual(['paused', null]);
    rig.pads[0] = rig.pad;
    rig.seconds(0.6);
    rig.tap(BTN.cross);
    expect([rig.state, rig.overlay, rig.used(start)]).toEqual(['playing', null, NOTHING]);
  });
});

// ---------------------------------------------------------------- held buttons act once

describe('buttons that should not repeat do not repeat', () => {
  it('controller: weapon step, rotate, repair, menu toggle and inventory pick-up', async () => {
    const rig = await Rig.open({ settings: withPreset('default', true) });
    rig.startPractice();
    rig.arm();
    const hold = (button: number, seconds = 1.5) => {
      rig.button(button, true);
      rig.seconds(seconds);
      rig.set(button, false);
      rig.frame(3);
    };
    hold(BTN.r1);
    expect(rig.me.inventory.active).toBe(1);
    hold(BTN.l1);
    expect(rig.me.inventory.active).toBe(0);
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.sim.build.damage(rig.wall.id, 100, null);
    const salvage = rig.me.inventory.salvage;
    hold(BTN.square, 2);
    expect([count(rig, 'repair'), salvage - rig.me.inventory.salvage]).toEqual([1, BUILD.repairAmount / BUILD.repairPerSalvage]);
    const rotation = rig.me.build.rotation;
    hold(BTN.triangle);
    expect(rig.me.build.rotation).toBe((rotation + 1) % 4);

    rig.tap(BTN.circle);
    rig.tap(BTN.down); // inventory
    rig.button(BTN.cross, true);
    rig.seconds(1.5);
    const moving = () => rig.find('.sb-inv-panel').textContent.includes('Moving Tern Carbine');
    expect(moving()).toBe(true);
    rig.set(BTN.cross, false);
    rig.tap(BTN.options); // close the inventory
    expect(rig.overlay).toBeNull();

    rig.tap(BTN.options);
    settingsTab(rig, 'aim');
    rig.navTo('Invert vertical look (Controller)');
    let flips = 0;
    let was = rig.app.settings.invertY.gamepad;
    rig.button(BTN.cross, true);
    for (let i = 0; i < 120; i++) {
      rig.frame();
      if (rig.app.settings.invertY.gamepad !== was) flips++;
      was = rig.app.settings.invertY.gamepad;
    }
    expect(flips).toBe(1);
  });

  it('keyboard: the build toggle, rotate and repair act once per press', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.arm();
    rig.click(rig.canvas);
    const hold = (code: string) => {
      rig.key(code, true);
      rig.seconds(1.5);
      rig.key(code, false);
      rig.frame(3);
    };
    hold('KeyF');
    expect(rig.me.mode).toBe('build');
    rig.tapMouse(0);
    rig.sim.build.damage(rig.wall.id, 100, null);
    const salvage = rig.me.inventory.salvage;
    hold('KeyH');
    expect([count(rig, 'repair'), salvage - rig.me.inventory.salvage]).toEqual([1, BUILD.repairAmount / BUILD.repairPerSalvage]);
    const rotation = rig.me.build.rotation;
    hold('KeyR');
    expect(rig.me.build.rotation).toBe((rotation + 1) % 4);
    hold('KeyF');
    expect(rig.me.mode).toBe('combat');
  });

  it('G held in Build dismantles once, shows progress and its release does not open Edit', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    const start = rig.arm();
    rig.click(rig.canvas);
    rig.tapKey('KeyF');
    rig.tapMouse(0);
    rig.key('KeyG', true);
    rig.seconds(0.3);
    expect(rig.find('.sb-progress-box').visible()).toBe(true);
    expect(rig.find('.sb-progress-label').textContent).toBe('Hold to dismantle');
    rig.seconds(1);
    rig.key('KeyG', false);
    rig.seconds(0.3);
    expect([rig.me.mode, rig.used(start).pieces]).toEqual(['build', 0]);
    expect(rig.find('.sb-progress-box').visible()).toBe(false);
  });
});

// ---------------------------------------------------------------- a trigger held into a new match

describe('a trigger held across a restart', () => {
  it('restarting the course from the pause menu with R2 held does not fire the new carbine', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.button(BTN.r2, true);
    rig.seconds(0.3);
    rig.tap(BTN.options);
    rig.choose('Restart course');
    rig.seconds(1.5);
    const carbine = () => [rig.me.inventory.ammo.light, (rig.me.inventory.slots[0] as WeaponStack).mag];
    expect([rig.state, ...carbine()]).toEqual(['playing', 90, 30]);
    rig.set(BTN.r2, false);
    rig.tap(BTN.r2);
    expect(carbine()).toEqual([90, 29]);
  });

  it('restarting Solo from the results with R2 held sends no fire after the drop until it is released', async () => {
    const rig = await Rig.open();
    rig.choose('Play');
    rig.seconds(8);
    rig.tap(BTN.cross);
    rig.seconds(0.5);
    rig.button(BTN.r2, true);
    rig.sim.queueDamage({ target: 0, amount: 999, source: 1, cause: 'weapon', weapon: 'carbine', headshot: false, pos: rig.me.pos, sourcePos: rig.me.pos });
    rig.seconds(2);
    expect(rig.state).toBe('results');
    rig.tap(BTN.triangle);
    expect([rig.state, rig.me.alive]).toEqual(['playing', true]);
    rig.commands.length = 0;
    rig.seconds(8);
    rig.tap(BTN.cross); // deploy, trigger still down
    for (let s = 0; s < 60 && rig.me.move !== 'ground'; s++) rig.seconds(1);
    rig.seconds(2);
    expect([rig.state, rig.me.move]).toEqual(['playing', 'ground']);
    const fired = () => rig.commands.filter((c) => c.fire || c.firePressed).length;
    expect(rig.commands.length).toBeGreaterThan(600);
    expect(fired()).toBe(0);
    rig.set(BTN.r2, false);
    rig.tap(BTN.r2);
    expect(fired()).toBeGreaterThan(0);
  });

  it('a held aim trigger is not aiming again after a pause or the inventory', async () => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.button(BTN.l2, true);
    rig.seconds(0.5);
    expect(rig.me.aiming).toBe(true);
    for (const [leave, back] of [
      [BTN.options, BTN.cross],
      [BTN.down, BTN.circle],
    ] as const) {
      rig.tap(leave);
      rig.tap(back);
      rig.seconds(0.5);
      expect([rig.state, rig.overlay, rig.me.aiming]).toEqual(['playing', null, false]);
    }
    rig.set(BTN.l2, false);
    rig.button(BTN.l2, true);
    rig.seconds(0.3);
    expect(rig.me.aiming).toBe(true);
  });
});

// ---------------------------------------------------------------- confirm-on-release edits

describe('confirm-on-release: only letting go confirms', () => {
  const drag = async (device: 'pad' | 'mouse') => {
    const rig = await Rig.open({ settings: (s) => (s.confirmOnRelease = { kbm: true, gamepad: true }) });
    rig.startPractice();
    const start = rig.arm();
    if (device === 'mouse') {
      rig.click(rig.canvas);
      rig.tapKey('KeyF');
      rig.tapMouse(0);
      rig.tapKey('KeyF');
      rig.tapKey('KeyG');
      rig.mouse(0, true);
    } else {
      rig.tap(BTN.circle);
      rig.tap(BTN.r2);
      rig.tap(BTN.circle);
      enterEdit(rig, 'default');
      rig.button(BTN.r2, true);
    }
    rig.frame(5);
    const selected = rig.me.edit!.selection;
    expect([tiles(selected), rig.wall.removed]).toEqual([1, 0]);
    return { rig, start, selected };
  };

  it.each(['pad', 'mouse'] as const)('%s: releasing the button confirms, without firing', async (device) => {
    const { rig, start, selected } = await drag(device);
    if (device === 'mouse') rig.mouse(0, false);
    else rig.button(BTN.r2, false);
    rig.seconds(0.5);
    expect([rig.me.mode, rig.wall.removed]).toEqual(['combat', selected]);
    expect(rig.used(start)).toEqual(WALL);
  });

  it('pad: pulling the controller mid-drag does not confirm', async () => {
    const { rig, start } = await drag('pad');
    rig.pads[0] = null;
    rig.seconds(0.5);
    expect([rig.state, rig.wall.removed]).toEqual(['paused', 0]);
    rig.button(BTN.r2, false); // let go while unplugged
    rig.pads[0] = rig.pad;
    rig.seconds(0.6);
    rig.tap(BTN.cross);
    rig.seconds(0.5);
    expect([rig.state, rig.wall.removed, rig.used(start)]).toEqual(['playing', 0, WALL]);
  });

  it.each(['pad', 'mouse'] as const)('%s: a focus loss mid-drag does not confirm', async (device) => {
    const { rig, start } = await drag(device);
    rig.blur();
    expect(rig.state).toBe('paused');
    if (device === 'mouse') rig.mouse(0, false);
    else rig.button(BTN.r2, false);
    rig.focus();
    rig.click(rig.buttonLabelled('Resume'));
    rig.seconds(0.5);
    expect([rig.state, rig.wall.removed, rig.used(start)]).toEqual(['playing', 0, WALL]);
  });

  it('mouse: a lost pointer lock mid-drag cancels the edit instead of confirming it', async () => {
    const { rig, start } = await drag('mouse');
    rig.unlockByBrowser();
    rig.seconds(0.3);
    rig.mouse(0, false);
    rig.seconds(0.3);
    expect([rig.state, rig.me.mode, rig.wall.removed, rig.used(start)]).toEqual(['playing', 'combat', 0, WALL]);
  });

  it('alternate layout: the D-pad left release that opened Edit does not confirm it', async () => {
    const rig = await Rig.open({ settings: withPreset('alternate', false, (s) => (s.confirmOnRelease = { kbm: true, gamepad: true })) });
    rig.startPractice();
    rig.arm();
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.tap(BTN.circle);
    rig.button(BTN.left, true); // D-pad left is also a confirm button in this layout
    rig.seconds(0.5);
    rig.set(BTN.left, false);
    rig.seconds(0.5);
    expect([rig.me.mode, rig.me.edit?.selection, rig.wall.removed, rig.wall.version]).toEqual(['edit', 0, 0, 1]);
  });
});

// ---------------------------------------------------------------- switching device

describe('switching input device cannot leave anything running', () => {
  const open = async (settings?: (s: Settings) => void) => {
    const rig = await Rig.open({ settings });
    rig.startPractice();
    return { rig, start: rig.arm() };
  };

  it('a controller resting inside its dead zones never takes over from keyboard and mouse', async () => {
    const { rig, start } = await open();
    rig.click(rig.canvas);
    rig.key('KeyD', true);
    rig.seconds(0.2);
    rig.key('KeyD', false);
    rig.seconds(0.5);
    const at = { ...rig.me.pos };
    const yaw = rig.app.input.look.yaw;
    for (let i = 0; i < 60; i++) {
      // Drift that wanders but stays inside 0.14 (left) and 0.12 (right).
      const wobble = (i % 2 ? 1 : -1) * 0.01;
      rig.stick('left', 0.08 + wobble, -0.08);
      rig.stick('right', -0.07, 0.07 + wobble);
      rig.button(BTN.r2, 0.05);
      rig.frame();
    }
    expect(rig.app.input.device()).toBe('kbm');
    expect(rig.app.input.look.yaw).toBe(yaw);
    expect(Math.hypot(rig.me.pos.x - at.x, rig.me.pos.z - at.z)).toBeLessThan(0.01);
    rig.moveMouse(100, 0);
    rig.frame();
    expect(rig.app.input.look.yaw).not.toBe(yaw);
    expect(rig.used(start)).toEqual(NOTHING);
  });

  it('a held trigger or mouse button stops with its own release after the other device takes over', async () => {
    const { rig, start } = await open();
    rig.button(BTN.r2, true);
    rig.seconds(0.3);
    rig.moveMouse(40, 0);
    rig.seconds(0.3);
    expect(rig.app.input.device()).toBe('kbm');
    rig.set(BTN.r2, false);
    const pad = rig.used(start).light;
    rig.seconds(1);
    expect(rig.used(start)).toEqual(delta({ light: pad }));

    rig.click(rig.canvas);
    rig.mouse(0, true);
    rig.seconds(0.3);
    rig.stick('right', 0.6, 0);
    rig.seconds(0.3);
    expect(rig.app.input.device()).toBe('gamepad');
    rig.stick('right', 0, 0);
    rig.mouse(0, false);
    rig.frame(2);
    const mouse = rig.used(start).light;
    expect(mouse).toBeGreaterThan(pad);
    rig.seconds(1);
    expect(rig.used(start)).toEqual(delta({ light: mouse }));
  });

  it.each(['pad', 'mouse'] as const)('a preview started on the %s places exactly once when the other device takes over', async (device) => {
    // Preview-first for the device that presses, quick build for the other.
    const { rig, start } = await open((s) => (s.quickBuild = { kbm: device === 'pad', gamepad: device === 'mouse' }));
    if (device === 'mouse') {
      rig.click(rig.canvas);
      rig.tapKey('KeyF');
      rig.mouse(0, true);
      rig.frame(8);
      rig.stick('right', 0.6, 0);
      rig.frame(2);
      rig.stick('right', 0, 0);
      rig.mouse(0, false);
    } else {
      rig.tap(BTN.circle);
      rig.button(BTN.r2, true);
      rig.frame(8);
      rig.moveMouse(40, 0);
      rig.frame(2);
      rig.button(BTN.r2, false);
    }
    rig.seconds(0.5);
    expect(rig.used(start)).toEqual(WALL);
  });
});

// ---------------------------------------------------------------- items are never lost

describe('items survive closing the inventory, unplugging and changing device', () => {
  const items = (rig: Rig) => rig.me.inventory.slots.map((s: ItemStack | null) => (s ? s.id : '-'));
  const open = async () => {
    const rig = await Rig.open();
    rig.startPractice();
    const start = rig.arm();
    return { rig, start };
  };

  it('the mouse swaps and closes by button without a shot; the map button too', async () => {
    const { rig, start } = await open();
    rig.click(rig.canvas);
    rig.tapKey('Tab');
    rig.click(rig.buttonLabelled('Slot 1'));
    rig.click(rig.buttonLabelled('Slot 2'));
    rig.click(rig.buttonLabelled('Close'));
    rig.seconds(0.5);
    expect([rig.overlay, rig.locked]).toEqual([null, true]);
    expect(items(rig)).toEqual(['scattergun', 'carbine', 'mend', '-', '-']);
    rig.tapKey('KeyM');
    rig.click(rig.buttonLabelled('Close map'));
    rig.seconds(0.5);
    expect([rig.overlay, rig.locked]).toEqual([null, true]);
    expect(rig.used(start)).toEqual(NOTHING);
    expect(rig.me.mode).toBe('combat');
  });

  it('a move started on the pad and finished with the mouse swaps once', async () => {
    const { rig, start } = await open();
    rig.tap(BTN.down);
    rig.tap(BTN.cross);
    rig.click(rig.buttonLabelled('Slot 4'));
    rig.seconds(0.3);
    expect(items(rig)).toEqual(['-', 'scattergun', 'mend', 'carbine', '-']);
    rig.tap(BTN.circle);
    expect(rig.overlay).toBeNull();
    expect(rig.used(start)).toEqual(NOTHING);
  });

  it('unplugging with a move pending changes nothing, then or later', async () => {
    const { rig, start } = await open();
    const before = items(rig);
    rig.tap(BTN.down);
    rig.tap(BTN.cross);
    rig.pads[0] = null;
    rig.seconds(0.3);
    expect([rig.state, rig.overlay]).toEqual(['paused', null]);
    rig.pads[0] = rig.pad;
    rig.seconds(0.6);
    rig.tap(BTN.cross);
    rig.tap(BTN.down);
    rig.navTo('Slot 2');
    rig.tap(BTN.cross); // picks up; it does not complete the old move
    rig.tap(BTN.options);
    rig.seconds(0.3);
    expect(items(rig)).toEqual(before);
    expect(rig.used(start)).toEqual(NOTHING);
  });

  it('a dropped weapon lies on the ground and can be taken back', async () => {
    const { rig } = await open();
    const lying = () => [...rig.sim.loot.items.values()].filter((i) => i.content.kind === 'weapon' && i.content.id === 'carbine').length;
    const before = lying();
    rig.tap(BTN.down);
    rig.tap(BTN.square);
    rig.tap(BTN.circle);
    rig.seconds(0.5);
    expect([items(rig)[0], lying()]).toEqual(['-', before + 1]);
    rig.tap(BTN.square);
    rig.seconds(0.3);
    expect([items(rig)[0], lying()]).toEqual(['carbine', before]);
  });
});

// ---------------------------------------------------------------- conflicting bindings

describe('conflicting bindings', () => {
  const KEYS = ['KeyW', 'KeyA', 'KeyE', 'KeyR', 'KeyF', 'KeyG', 'KeyK', 'Space', 'Enter', 'Tab', 'KeyM', 'KeyQ', 'Mouse0', 'Mouse2', 'Mouse3', 'ArrowUp', 'ArrowDown', 'Digit1', 'Escape', 'F5'];

  const clashes = (settings: Settings) =>
    (['default', 'alternate'] as const).flatMap((controllerLayout) =>
      (['kbm', 'gamepad'] as const).flatMap((device) => {
        const table = effectiveBindings({ ...settings, controllerLayout }, device);
        return INPUT_CONTEXTS.flatMap((context) =>
          liveKeys(context, device).flatMap((key) =>
            table.get(key)!.flatMap((code) => conflictsFor(table, device, key, code).map((other) => `${controllerLayout} ${device} ${key} and ${other} on ${code}`)),
          ),
        );
      }),
    );

  const random = (seed: number) => (n: number) => (seed = (seed * 48271) % 2147483647) % n;

  it('a saved file full of clashes still yields a conflict-free table', () => {
    const rand = random(1);
    const found: string[] = [];
    for (let round = 0; round < 300; round++) {
      const settings = defaultSettings();
      for (let i = 0; i < 8; i++) {
        settings.keyBindings[ALL_KEYS[rand(ALL_KEYS.length)]!] = [KEYS[rand(KEYS.length)]!];
        settings.padBindings[ALL_KEYS[rand(ALL_KEYS.length)]!] = [rand(16)];
      }
      found.push(...clashes(settings));
    }
    expect(found).toEqual([]);
  });

  it('chains of remaps, resets and preset switches never leave a clash or an unbound action', () => {
    const rand = random(7);
    const problems: string[] = [];
    for (let chain = 0; chain < 150 && problems.length === 0; chain++) {
      const settings = defaultSettings();
      for (let step = 0; step < 8; step++) {
        const device = rand(2) ? 'kbm' : 'gamepad';
        const [context, action] = splitKey(ALL_KEYS[rand(ALL_KEYS.length)]!);
        const what = rand(10);
        if (what === 0) settings.controllerLayout = settings.controllerLayout === 'default' ? 'alternate' : 'default';
        else if (what === 1) resetBinding(settings, device, context, action);
        else remapBinding(settings, device, context, action, device === 'kbm' ? KEYS[rand(KEYS.length)]! : String(rand(16)), rand(5) === 0);
        problems.push(...clashes(settings));
        for (const d of ['kbm', 'gamepad'] as const) {
          const table = effectiveBindings(settings, d);
          problems.push(...ALL_KEYS.filter((key) => defaultCodes(d, settings.controllerLayout, key).length && !table.get(key)!.length).map((key) => `${d} ${key} unbound`));
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

const confirmOnRelease = (s: Settings) => (s.confirmOnRelease = { kbm: true, gamepad: true });

/** A wall in Edit with one panel painted and the select button still down. */
async function drag(device: 'pad' | 'mouse') {
  const rig = await Rig.open({ settings: confirmOnRelease });
  rig.startPractice();
  rig.arm();
  if (device === 'pad') {
    rig.tap(BTN.circle);
    rig.tap(BTN.r2);
    rig.tap(BTN.circle);
    enterEdit(rig, 'default');
    rig.button(BTN.r2, true);
  } else {
    rig.click(rig.canvas);
    rig.tapKey('KeyF');
    rig.tapMouse(0);
    rig.tapKey('KeyF');
    rig.tapKey('KeyG');
    rig.mouse(0, true);
  }
  rig.frame(5);
  expect([rig.me.mode, rig.wall.removed, tiles(rig.me.edit!.selection)]).toEqual(['edit', 0, 1]);
  return rig;
}

describe('inputs dropped by force do not count as letting go of an edit drag', () => {
  it('controller unplugged mid-drag after the mouse was nudged', async () => {
    const rig = await drag('pad');
    rig.moveMouse(30, 0);
    rig.frame(3);
    expect(rig.app.input.device()).toBe('kbm');
    rig.pads[0] = null;
    rig.seconds(0.5);
    expect([rig.wall.removed, rig.wall.version]).toEqual([0, 1]);
  });

  it('Command / Windows key pressed mid-drag with the mouse', async () => {
    const rig = await drag('mouse');
    rig.key('MetaLeft', true);
    rig.seconds(0.3);
    expect([rig.wall.removed, rig.wall.version]).toEqual([0, 1]);
  });
});

describe('Back while moving an inventory item cancels the move', () => {
  it.each(['pad', 'kbm'] as const)('cancels the move and keeps the inventory open (%s)', async (device) => {
    const rig = await Rig.open();
    rig.startPractice();
    rig.arm();
    if (device === 'pad') {
      rig.tap(BTN.down);
      rig.tap(BTN.cross);
    } else {
      rig.tapKey('Tab');
      rig.tapKey('Space');
    }
    expect(rig.find('.sb-inv-panel').textContent).toContain('Moving Tern Carbine');
    if (device === 'pad') rig.tap(BTN.circle);
    else rig.tapKey('Escape');
    expect(rig.overlay).toBe('inventory');
    expect(rig.find('.sb-inv-panel').textContent).not.toContain('Moving Tern Carbine');
  });
});

describe('the Close map button leaves a spectator’s mouse free', () => {
  it('leaves the mouse free for the spectator buttons', async () => {
    const rig = await Rig.open();
    rig.click(rig.buttonLabelled('Play'));
    rig.seconds(8);
    rig.tapKey('Space');
    rig.seconds(0.5);
    rig.sim.queueDamage({ target: 0, amount: 999, source: 1, cause: 'weapon', weapon: 'carbine', headshot: false, pos: rig.me.pos, sourcePos: rig.me.pos });
    rig.seconds(2);
    rig.click(rig.buttonLabelled('Spectate'));
    rig.seconds(1);
    expect([rig.state, rig.locked]).toEqual(['spectating', false]);
    rig.tapKey('KeyM');
    rig.tapKey('KeyM'); // closed by key: the mouse stays free
    expect([rig.overlay, rig.locked]).toEqual([null, false]);
    rig.tapKey('KeyM');
    rig.click(rig.buttonLabelled('Close map')); // closed by button: captured
    expect([rig.overlay, rig.locked]).toEqual([null, false]);
  });
});
