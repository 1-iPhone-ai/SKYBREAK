/**
 * The touch overlay: a movement stick and the buttons that do something right
 * now, feeding the input layer's virtual controls, so presses hand off between
 * contexts like any other device's. Fire, place and select let the touch through
 * to the game canvas, where the same finger turns the camera, and are hit-tested
 * here. Tapping a hotbar slot selects it.
 */
import type { SkybreakInput } from '../../input/input';
import type { InputAction, InputSystem } from '../../input/types';
import { canBuild } from '../../sim/build/mode';
import { describePrompt, type InteractionPrompt } from '../../sim/loot/loot';
import { canExitFlight } from '../../sim/match/flight';
import { BUILD } from '../../sim/tuning';
import type { PieceType } from '../../sim/types';
import { h, setClass, show } from '../dom';
import type { Frame } from '../hud/frame';
import { itemIcon } from '../hud/hotbar';
import { placeControl, TOUCH_CONTROLS, TOUCH_IDS, visibleControls, type TouchArea, type TouchId, type TouchSituation } from './layout';
import { controlView, type ControlView } from './view';

type TouchInput = InputSystem & Pick<SkybreakInput, 'virtualPress' | 'virtualRelease' | 'virtualStick'>;
type ButtonId = Exclude<TouchId, 'stick'>;

const PIECES: PieceType[] = ['wall', 'floor', 'ramp', 'roof'];
const INTERACT_CAPTION: Record<InteractionPrompt['action'], string> = {
  take: 'Take',
  stack: 'Stack',
  replace: 'Swap',
  full: 'Use',
  open: 'Open',
  door: 'Door',
  switch: 'Switch',
};

/** Stick travel for full speed, as a share of its diameter, and its dead zone. */
const STICK_REACH = 0.38;
const STICK_DEADZONE = 0.15;

function situationOf(f: Frame, prompt: InteractionPrompt | null): TouchSituation {
  const a = f.viewer;
  const sim = f.sim;
  const piece = sim.ruleset === 'build' && f.self && a.mode !== 'edit' && canBuild(a) ? sim.build.pickOwned(a) : null;
  return {
    spectating: f.ctx.spectating,
    alive: a.alive,
    mode: a.mode,
    move: a.move,
    ruleset: sim.ruleset,
    item: a.inventory.slots[a.inventory.active]?.kind ?? 'empty',
    interaction: prompt !== null && prompt.action !== 'full',
    canDrop: a.move === 'transport' && canExitFlight(sim),
    canEdit: piece !== null && sim.build.accessReason(a, piece) === null,
  };
}

/** Whether a pointer is on a round control, or within `slack` times its radius. */
function hits(el: HTMLElement, e: PointerEvent, slack = 1): boolean {
  const r = el.getBoundingClientRect();
  return Math.hypot(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)) <= (r.width / 2) * slack;
}

export class TouchControls {
  readonly el: HTMLElement;
  private readonly input: TouchInput;
  private readonly views = new Map<TouchId, ControlView>(TOUCH_IDS.map((id) => [id, controlView(id)]));
  private readonly sideways = h('p', 'sb-touch-sideways', 'Turn your device sideways');
  /** Buttons under a finger, by pointer id. */
  private readonly held = new Map<number, ButtonId>();
  private stick: { pointer: number; x: number; y: number; reach: number } | null = null;
  private aiming = false;
  private active = false;
  private slotsLive = false;
  private context = '';
  private size = { key: '', width: 0, height: 0 };

  constructor(input: InputSystem) {
    this.input = input as TouchInput;
    this.el = h('div', 'sb-touch', this.sideways, ...[...this.views.values()].map((v) => v.el));
    show(this.el, false);
    for (const [id, view] of this.views) {
      if (id === 'stick') view.el.addEventListener('pointerdown', this.startStick);
      else if (TOUCH_CONTROLS[id].press !== 'drag') view.el.addEventListener('pointerdown', (e) => this.press(id, e));
    }
    // A lifting finger must not also click whatever appears under it next.
    this.el.addEventListener('touchend', (e) => e.cancelable && e.preventDefault(), { passive: false });
    window.addEventListener('pointerdown', this.onDown, true);
    window.addEventListener('pointermove', this.onMove, true);
    window.addEventListener('pointerup', this.onUp, true);
    window.addEventListener('pointercancel', this.onUp, true);
    // Lifts are not delivered to a page that lost focus or was put away.
    window.addEventListener('blur', this.releaseAll);
    document.addEventListener('visibilitychange', this.releaseAll);
  }

  /** Each frame of play: offers what applies now, or steps aside for another device. */
  update(f: Frame): void {
    if (this.input.device() !== 'touch' || f.overlay !== null) return this.hide();
    const a = f.viewer;
    const prompt = f.self && a.alive ? describePrompt(f.sim, a) : null;
    const situation = situationOf(f, prompt);
    const visible = new Set(visibleControls(situation));
    this.active = true;
    this.slotsLive = f.self && a.alive && a.mode !== 'edit';
    show(this.el, true);
    show(this.sideways, f.height > f.width);

    // A new item or context ends the aim toggle, as it blocks a held button.
    const context = `${a.id}:${a.mode}:${a.inventory.active}:${situation.item}`;
    if (context !== this.context || !visible.has('aim')) this.setAim(false);
    this.context = context;
    // Let go of anything that just disappeared from under a finger.
    for (const [pointer, id] of this.held) if (!visible.has(id)) this.lift(pointer);
    if (!visible.has('stick')) this.endStick();

    const area = this.area(f);
    for (const [id, view] of this.views) {
      show(view.el, visible.has(id));
      if (visible.has(id)) view.place(placeControl(id, f.ctx.settings.touchLayout, area));
    }
    this.dress(f, prompt);
  }

  /** Lets go of everything and takes the controls off the screen. */
  hide(): void {
    if (!this.active) return;
    this.active = false;
    this.slotsLive = false;
    this.releaseAll();
    show(this.el, false);
  }

  dispose(): void {
    this.hide();
    window.removeEventListener('pointerdown', this.onDown, true);
    window.removeEventListener('pointermove', this.onMove, true);
    window.removeEventListener('pointerup', this.onUp, true);
    window.removeEventListener('pointercancel', this.onUp, true);
    window.removeEventListener('blur', this.releaseAll);
    document.removeEventListener('visibilitychange', this.releaseAll);
  }

  /** The overlay is inset by the screen's safe areas: measured once per window size. */
  private area(f: Frame): TouchArea {
    const key = `${f.width}x${f.height}`;
    if (key !== this.size.key) this.size = { key, width: this.el.clientWidth || f.width, height: this.el.clientHeight || f.height };
    return { width: this.size.width, height: this.size.height, unit: f.u };
  }

  /** Captions, icons and on states that follow the match. */
  private dress(f: Frame, prompt: InteractionPrompt | null): void {
    const a = f.viewer;
    const view = (id: TouchId) => this.views.get(id)!;
    const item = a.inventory.slots[a.inventory.active];
    view('fire').face(item?.kind === 'consumable' ? 'Use' : 'Fire', item ? itemIcon(item) : '');
    const deploy = a.move === 'freefall' || (a.move === 'air' && a.deployWindow > 0 && a.inUpdraft);
    view('jump').face(a.move === 'transport' ? 'Drop' : deploy ? 'Deploy' : 'Jump');
    if (prompt) view('interact').face(prompt.action === 'door' ? prompt.name.split(' ')[0]! : INTERACT_CAPTION[prompt.action]);
    view('buildToggle').face(a.mode === 'build' ? 'Weapons' : 'Build');
    setClass(view('buildToggle').el, 'is-on', a.mode === 'build');
    setClass(view('crouch').el, 'is-on', a.crouched);
    setClass(view('sprint').el, 'is-on', a.sprinting);
    const free = f.sim.options.unlimitedSalvage === true;
    for (const type of PIECES) {
      setClass(view(type).el, 'is-on', a.build.piece === type);
      setClass(view(type).el, 'is-poor', !free && a.inventory.salvage < BUILD.cost[type]);
    }
  }

  private setAim(on: boolean): void {
    if (on === this.aiming) return;
    this.aiming = on;
    if (on) this.input.virtualPress('aim');
    else this.input.virtualRelease('aim');
    setClass(this.views.get('aim')!.el, 'is-on', on);
  }

  private press(id: ButtonId, e: PointerEvent): void {
    if (e.pointerType === 'mouse') return;
    const first = ![...this.held.values()].includes(id);
    this.held.set(e.pointerId, id);
    setClass(this.views.get(id)!.el, 'is-down', true);
    const kind = TOUCH_CONTROLS[id].press;
    if (kind === 'toggle') this.setAim(!this.aiming);
    else if (first && kind !== 'tap') this.input.virtualPress(id);
  }

  /** `up` is the lifting finger; without it the button is withdrawn, not tapped. */
  private lift(pointer: number, up?: PointerEvent): void {
    const id = this.held.get(pointer);
    if (id === undefined) return;
    this.held.delete(pointer);
    if ([...this.held.values()].includes(id)) return;
    const { el } = this.views.get(id)!;
    setClass(el, 'is-down', false);
    const kind = TOUCH_CONTROLS[id].press;
    if (kind === 'hold' || kind === 'drag') this.input.virtualRelease(id);
    // A finger that stayed near the button tapped it; one that wandered off did not.
    else if (kind === 'tap' && up?.type === 'pointerup' && hits(el, up, 1.3)) {
      this.input.virtualPress(id);
      this.input.virtualRelease(id);
    }
  }

  private readonly startStick = (e: PointerEvent): void => {
    if (e.pointerType === 'mouse' || this.stick) return;
    const r = this.views.get('stick')!.el.getBoundingClientRect();
    this.stick = { pointer: e.pointerId, x: r.left + r.width / 2, y: r.top + r.height / 2, reach: r.width * STICK_REACH };
    this.steer(e);
  };

  private steer(e: PointerEvent): void {
    const s = this.stick!;
    let x = (e.clientX - s.x) / s.reach;
    let y = (e.clientY - s.y) / s.reach;
    const length = Math.hypot(x, y);
    if (length > 1) {
      x /= length;
      y /= length;
    }
    this.views.get('stick')!.knob(x * s.reach, y * s.reach);
    if (length < STICK_DEADZONE) x = y = 0;
    this.input.virtualStick(x, 0 - y);
  }

  private endStick(): void {
    if (!this.stick) return;
    this.stick = null;
    this.views.get('stick')!.knob(0, 0);
    this.input.virtualStick(0, 0);
  }

  private readonly releaseAll = (): void => {
    for (const pointer of [...this.held.keys()]) this.lift(pointer);
    this.endStick();
    this.setAim(false);
  };

  /** Touches that reach the game canvas may be on a look-through button; slots are in the HUD. */
  private readonly onDown = (e: PointerEvent): void => {
    if (!this.active || e.pointerType === 'mouse') return;
    const target = e.target as Element;
    const slot = target.closest<HTMLElement>('[data-slot]');
    if (slot && this.slotsLive) {
      const action = slot.dataset.slot as InputAction;
      this.input.virtualPress(action);
      this.input.virtualRelease(action);
    }
    if (target.closest('.sb-ui')) return;
    for (const [id, view] of this.views) {
      if (id !== 'stick' && TOUCH_CONTROLS[id].press === 'drag' && !view.el.hidden && hits(view.el, e)) return this.press(id, e);
    }
  };

  private readonly onMove = (e: PointerEvent): void => {
    if (this.stick?.pointer === e.pointerId) this.steer(e);
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (this.stick?.pointer === e.pointerId) this.endStick();
    else this.lift(e.pointerId, e);
  };
}
