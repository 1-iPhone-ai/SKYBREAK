import { describe, expect, it } from 'vitest';
import { defaultSettings, loadSettings, SETTINGS_KEY, type Settings } from '../src/app/settings';
import { radialDeadzone, triggerPressed } from '../src/input/analog';
import {
  ALL_KEYS,
  BINDING_CONTEXTS,
  canShare,
  conflictsFor,
  DEFAULT_KEY_BINDINGS,
  defaultCodes,
  effectiveBindings,
  INPUT_CONTEXTS,
  listBindings,
  liveKeys,
  remapBinding,
  resetBinding,
  splitKey,
} from '../src/input/bindings';
import { createInputSystem, type SkybreakInput } from '../src/input/input';
import type { InputContext, InputFrameInfo } from '../src/input/types';
import { BTN, DUALSENSE, FakeDocument, FakeTarget, makePad, XBOX, type FakePad } from './inputFakes';

// ---------------------------------------------------------------- fakes

function memoryStorage(initial?: string) {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(SETTINGS_KEY, initial);
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

class Rig {
  time = 1000;
  context: InputContext = 'combat';
  activeKind: 'weapon' | 'consumable' | 'empty' = 'weapon';
  interaction = false;
  aiming = false;
  friction = 0;
  ruleset: 'build' | 'zero' = 'build';
  lost = { pad: 0, lock: 0 };
  readonly devices: string[] = [];
  readonly target = new FakeTarget();
  readonly doc = new FakeDocument();
  readonly pads: (FakePad | null)[] = [];
  readonly lockElement: HTMLElement;
  readonly input: SkybreakInput;

  constructor(
    readonly settings: Settings = defaultSettings(),
    readonly storage: Pick<Storage, 'getItem' | 'setItem'> = memoryStorage(),
  ) {
    const lock = {
      requestPointerLock: () => {
        this.doc.pointerLockElement = lock;
        this.doc.dispatch('pointerlockchange');
      },
    };
    this.lockElement = lock as unknown as HTMLElement;
    this.input = createInputSystem(this.target, settings, {
      getGamepads: () => this.pads as unknown as (Gamepad | null)[],
      now: () => this.time,
      lockElement: this.lockElement,
      document: this.doc,
      storage,
    });
    this.input.events.onPadLost = () => this.lost.pad++;
    this.input.events.onPointerLockLost = () => this.lost.lock++;
    this.input.events.onDeviceChange = (d) => this.devices.push(d);
    this.input.requestPointerLock();
    this.frame();
  }

  info(): InputFrameInfo {
    const mode = this.context === 'build' ? 'build' : this.context === 'edit' ? 'edit' : 'combat';
    return {
      context: this.context,
      actor:
        this.context === 'menu'
          ? null
          : {
              mode,
              move: this.context === 'transport' ? 'transport' : 'ground',
              activeKind: this.activeKind,
              interaction: this.interaction,
              aiming: this.aiming,
            },
      aimFriction: this.friction,
      ruleset: this.ruleset,
    };
  }

  frame(ms = 16): void {
    this.time += ms;
    this.input.update(ms / 1000, this.info());
  }

  /** One frame with one simulation tick. */
  tick(ms = 16) {
    this.frame(ms);
    return this.input.command(this.info());
  }

  ui(): string[] {
    return this.input.takeUiActions().map((a) => a.type);
  }

  to(context: InputContext) {
    this.context = context;
    return this.tick();
  }

  key(code: string, down: boolean, extra: Record<string, unknown> = {}) {
    return this.target.dispatch(down ? 'keydown' : 'keyup', { code, repeat: false, ...extra });
  }

  mouse(button: number, down: boolean) {
    return this.target.dispatch(down ? 'mousedown' : 'mouseup', { button });
  }

  move(dx: number, dy: number) {
    this.target.dispatch('mousemove', { movementX: dx, movementY: dy });
  }

  connect(id = DUALSENSE, index = 0): FakePad {
    const pad = makePad(id, index);
    this.pads[index] = pad;
    this.frame();
    return pad;
  }

  /** Sets a button or trigger on the first pad (seen at the next frame). */
  button(index: number, down: boolean | number, pad = this.pads[0]!): void {
    const value = typeof down === 'number' ? down : down ? 1 : 0;
    pad.buttons[index] = { pressed: value > 0.5, value };
  }

  tap(index: number, ms = 60) {
    this.button(index, true);
    const down = this.tick();
    this.time += ms;
    this.button(index, false);
    return { down, up: this.tick() };
  }
}

// ---------------------------------------------------------------- analog

describe('analog conditioning', () => {
  it('reads exactly zero inside the radial dead zone and rescales outside it', () => {
    expect(radialDeadzone(0.08, -0.08, 0.14).mag).toBe(0);
    expect(radialDeadzone(0.14, 0, 0.14).x).toBe(0);
    expect(radialDeadzone(1, 0, 0.14).x).toBe(1);
    expect(radialDeadzone(0.55, 0, 0.14).x).toBeCloseTo(0.5, 5);
    expect(radialDeadzone(Number.NaN, 0, 0.1).mag).toBe(0);
  });

  it('releases a trigger lower than it presses', () => {
    expect(triggerPressed(0.3, false)).toBe(false);
    expect(triggerPressed(0.36, false)).toBe(true);
    expect(triggerPressed(0.25, true)).toBe(true);
    expect(triggerPressed(0.15, true)).toBe(false);
  });
});

// ---------------------------------------------------------------- handoffs

describe('handoffs', () => {
  it('R2 held after placing a wall does not fire when combat returns', () => {
    const rig = new Rig();
    rig.context = 'build';
    rig.connect();
    rig.button(BTN.r2, true);
    const placed = rig.tick();
    expect(placed.selectPiece).toBe('wall');
    expect(placed.buildHold).toBe('wall');
    expect(placed.fire).toBe(false);

    rig.context = 'combat';
    for (let i = 0; i < 5; i++) {
      const cmd = rig.tick(200);
      expect(cmd.fire).toBe(false);
      expect(cmd.firePressed).toBe(false);
    }
    rig.button(BTN.r2, false);
    rig.tick();
    rig.button(BTN.r2, true);
    const fired = rig.tick();
    expect(fired.fire).toBe(true);
    expect(fired.firePressed).toBe(true);
  });

  it('R2 held in combat does not spend salvage on entering Build', () => {
    const rig = new Rig();
    rig.connect();
    rig.button(BTN.r2, true);
    expect(rig.tick().fire).toBe(true);
    const cmd = rig.to('build');
    expect(cmd.buildHold).toBeNull();
    expect(cmd.selectPiece).toBeNull();
    expect(rig.tick(500).buildHold).toBeNull();
    rig.button(BTN.r2, false);
    rig.tick();
    rig.button(BTN.r2, true);
    expect(rig.tick().buildHold).toBe('wall');
  });

  it('confirming an edit with R2 held selects no tiles and does not fire', () => {
    const rig = new Rig();
    rig.connect();
    rig.to('edit');
    rig.button(BTN.r2, true);
    const drag = rig.tick();
    expect(drag.editSelectPressed).toBe(true);
    expect(drag.editSelectHeld).toBe(true);

    rig.button(BTN.circle, true);
    const confirm = rig.tick();
    expect(confirm.editConfirmPressed).toBe(true);
    expect(confirm.editSelectPressed).toBe(false);
    expect(confirm.editSelectHeld).toBe(false);
    expect(rig.tick().editSelectHeld).toBe(false);

    const combat = rig.to('combat');
    expect(combat.fire).toBe(false);
    expect(combat.firePressed).toBe(false);
    expect(combat.buildTogglePressed).toBe(false);
    rig.button(BTN.r2, false);
    rig.button(BTN.circle, false);
    const after = rig.tick();
    expect(after.buildTogglePressed).toBe(false);
    expect(after.editPressed).toBe(false);
  });

  it('applies the same rules to mouse buttons', () => {
    const rig = new Rig();
    rig.to('build');
    rig.mouse(0, true);
    expect(rig.tick().buildHold).toBe('wall');
    let cmd = rig.to('combat');
    expect(cmd.fire).toBe(false);
    expect(cmd.firePressed).toBe(false);
    rig.mouse(0, false);
    rig.tick();

    rig.mouse(0, true);
    expect(rig.tick().fire).toBe(true);
    cmd = rig.to('build');
    expect(cmd.buildHold).toBeNull();
    rig.mouse(0, false);

    rig.to('edit');
    rig.mouse(0, true);
    expect(rig.tick().editSelectHeld).toBe(true);
    rig.key('KeyG', true);
    cmd = rig.tick();
    expect(cmd.editConfirmPressed).toBe(true);
    expect(cmd.editSelectHeld).toBe(false);
    cmd = rig.to('combat');
    expect(cmd.fire).toBe(false);
    expect(cmd.firePressed).toBe(false);
    expect(cmd.editPressed).toBe(false);
  });

  it('blocks a held attack when the selected item turns into a consumable, and back', () => {
    const rig = new Rig();
    rig.mouse(0, true);
    expect(rig.tick().fire).toBe(true);
    rig.key('Digit2', true);
    const swap = rig.tick();
    expect(swap.selectSlot).toBe(1);
    expect(swap.fire).toBe(false);
    rig.activeKind = 'consumable';
    const heal = rig.tick();
    expect(heal.fire).toBe(false);
    expect(heal.firePressed).toBe(false);
    rig.mouse(0, false);
    rig.tick();
    rig.mouse(0, true);
    const use = rig.tick();
    expect(use.firePressed).toBe(true);
    // The stack runs out or auto-swaps back to a weapon while still held.
    rig.activeKind = 'weapon';
    expect(rig.tick().fire).toBe(false);
    expect(rig.tick().fire).toBe(false);
  });

  it('never carries fire over a wheel or bumper swap', () => {
    const rig = new Rig();
    rig.connect();
    rig.button(BTN.r2, true);
    expect(rig.tick().fire).toBe(true);
    rig.button(BTN.r1, true);
    const cmd = rig.tick();
    expect(cmd.cycleSlot).toBe(1);
    expect(cmd.fire).toBe(false);
    expect(rig.tick().fire).toBe(false);
  });

  it('requires a fresh press after reconnecting with the trigger held', () => {
    const rig = new Rig();
    rig.connect();
    rig.button(BTN.r2, true);
    expect(rig.tick().fire).toBe(true);
    const pad = rig.pads[0]!;
    rig.pads[0] = null;
    expect(rig.tick().fire).toBe(false);
    expect(rig.lost.pad).toBe(1);
    rig.pads[0] = pad;
    for (let i = 0; i < 3; i++) {
      const cmd = rig.tick();
      expect(cmd.fire).toBe(false);
      expect(cmd.firePressed).toBe(false);
    }
    rig.button(BTN.r2, false);
    rig.tick();
    rig.button(BTN.r2, true);
    expect(rig.tick().firePressed).toBe(true);
  });

  it('ignores a button still held on the way back from a menu', () => {
    const rig = new Rig();
    rig.connect();
    rig.to('menu');
    rig.time += 1000;
    rig.button(BTN.cross, true);
    rig.tick();
    expect(rig.ui()).toContain('accept');
    let cmd = rig.to('combat');
    expect(cmd.jumpPressed).toBe(false);
    expect(cmd.jumpHeld).toBe(false);
    rig.button(BTN.cross, false);
    rig.tick();
    rig.button(BTN.cross, true);
    cmd = rig.tick();
    expect(cmd.jumpPressed).toBe(true);
    rig.button(BTN.cross, false);

    rig.to('menu');
    rig.mouse(0, true);
    rig.key('Space', true);
    cmd = rig.to('combat');
    expect(cmd.fire).toBe(false);
    expect(cmd.firePressed).toBe(false);
    expect(cmd.jumpHeld).toBe(false);
  });

  it('releaseAll (pause, overlay) drops held inputs until they are pressed again', () => {
    const rig = new Rig();
    rig.key('KeyW', true);
    rig.mouse(0, true);
    expect(rig.tick().fire).toBe(true);
    rig.input.releaseAll();
    let cmd = rig.tick();
    expect(cmd.fire).toBe(false);
    expect(cmd.moveY).toBe(0);
    rig.key('KeyW', true, { repeat: true });
    expect(rig.tick().moveY).toBe(0);
    rig.key('KeyW', false);
    rig.key('KeyW', true);
    cmd = rig.tick();
    expect(cmd.moveY).toBe(1);
    expect(cmd.fire).toBe(false);
  });

  it('keeps movement and camera through combat, Build and Edit', () => {
    const rig = new Rig();
    rig.key('KeyW', true);
    rig.key('ShiftLeft', true);
    rig.tick();
    for (const context of ['build', 'edit', 'combat', 'edit', 'build'] as const) {
      const cmd = rig.to(context);
      expect(cmd.moveY, context).toBe(1);
      expect(cmd.sprintHeld, context).toBe(true);
      expect(cmd.sprintPressed, context).toBe(false);
    }
    rig.key('KeyW', false);
    rig.key('ShiftLeft', false);

    const pad = rig.connect();
    pad.axes = [0, -1, 1, 0];
    rig.tick();
    let yaw = rig.input.look.yaw;
    for (const context of ['combat', 'build', 'edit', 'combat'] as const) {
      const cmd = rig.to(context);
      expect(cmd.moveY, context).toBeGreaterThan(0.99);
      expect(rig.input.look.yaw, context).not.toBe(yaw);
      yaw = rig.input.look.yaw;
    }
  });

  it('loses focus cleanly', () => {
    const rig = new Rig();
    rig.key('KeyW', true);
    expect(rig.tick().moveY).toBe(1);
    rig.target.dispatch('blur');
    expect(rig.tick().moveY).toBe(0);
    rig.key('KeyW', true, { repeat: true });
    expect(rig.tick().moveY).toBe(0);
    rig.key('KeyW', true);
    expect(rig.tick().moveY).toBe(1);
  });

  it('lets a combat player aim through the new opening at once', () => {
    const rig = new Rig();
    rig.to('edit');
    rig.mouse(0, true);
    rig.tick();
    rig.key('KeyG', true);
    expect(rig.tick().editConfirmPressed).toBe(true);
    // Pressed while the edit is still closing: kept for combat, not a reset.
    rig.mouse(2, true);
    const closing = rig.tick();
    expect(closing.editResetPressed).toBe(false);
    const combat = rig.to('combat');
    expect(combat.aim).toBe(true);
    expect(combat.fire).toBe(false);
  });

  it('an edit opened from Build does not turn that aim press into anything', () => {
    const rig = new Rig();
    rig.context = 'build';
    rig.tick();
    rig.to('edit');
    rig.key('KeyG', true);
    rig.tick();
    rig.mouse(2, true);
    const cmd = rig.tick();
    expect(cmd.editResetPressed).toBe(true);
    expect(rig.to('build').aim).toBe(false);
  });
});

// ---------------------------------------------------------------- tap and hold

describe('tap and hold', () => {
  it('Circle tap toggles Build; a hold enters Edit and its release never confirms', () => {
    const rig = new Rig();
    rig.connect();
    const tapped = rig.tap(BTN.circle, 80);
    expect(tapped.down.buildTogglePressed).toBe(false);
    expect(tapped.up.buildTogglePressed).toBe(true);
    expect(tapped.up.editPressed).toBe(false);

    rig.button(BTN.circle, true);
    rig.tick();
    rig.frame(100);
    const progress = rig.input.holdProgress();
    expect(progress?.action).toBe('edit');
    expect(progress?.progress).toBeGreaterThan(0.3);
    expect(progress?.progress).toBeLessThan(1);
    const held = rig.tick(200);
    expect(held.editPressed).toBe(true);
    expect(held.buildTogglePressed).toBe(false);
    expect(rig.input.holdProgress()).toBeNull();
    rig.to('edit');
    expect(rig.tick().editConfirmPressed).toBe(false);
    rig.button(BTN.circle, false);
    const released = rig.tick();
    expect(released.editConfirmPressed).toBe(false);
    expect(released.buildTogglePressed).toBe(false);
    // The next, deliberate press confirms.
    rig.button(BTN.circle, true);
    expect(rig.tick().editConfirmPressed).toBe(true);
  });

  it('Square: tap interacts, hold reloads, and reloads at once with nothing highlighted', () => {
    const rig = new Rig();
    rig.connect();
    rig.interaction = true;
    const tapped = rig.tap(BTN.square, 100);
    expect(tapped.up.interactPressed).toBe(true);
    expect(tapped.up.reloadPressed).toBe(false);

    rig.button(BTN.square, true);
    rig.tick();
    const held = rig.tick(400);
    expect(held.reloadPressed).toBe(true);
    expect(held.interactPressed).toBe(false);
    rig.button(BTN.square, false);
    const released = rig.tick();
    expect(released.interactPressed).toBe(false);
    expect(released.reloadPressed).toBe(false);

    rig.interaction = false;
    rig.button(BTN.square, true);
    const now = rig.tick();
    expect(now.reloadPressed).toBe(true);
    expect(now.interactPressed).toBe(false);
  });

  it('G: immediate edit in combat; tap edits and hold dismantles in Build', () => {
    const rig = new Rig();
    rig.key('KeyG', true);
    expect(rig.tick().editPressed).toBe(true);
    rig.key('KeyG', false);
    rig.to('build');

    rig.key('KeyG', true);
    expect(rig.tick().editPressed).toBe(false);
    rig.key('KeyG', false);
    let cmd = rig.tick();
    expect(cmd.editPressed).toBe(true);
    expect(cmd.dismantlePressed).toBe(false);

    rig.key('KeyG', true);
    rig.tick();
    cmd = rig.tick(650);
    expect(cmd.dismantlePressed).toBe(true);
    expect(rig.tick(650).dismantlePressed).toBe(false);
    rig.key('KeyG', false);
    cmd = rig.tick();
    expect(cmd.editPressed).toBe(false);

    // Neither a tap nor a completed hold: nothing happens.
    rig.key('KeyG', true);
    rig.tick(450);
    rig.key('KeyG', false);
    cmd = rig.tick();
    expect(cmd.editPressed).toBe(false);
    expect(cmd.dismantlePressed).toBe(false);
  });

  it('D-pad down in Build: tap opens the inventory, hold dismantles', () => {
    const rig = new Rig();
    rig.connect();
    rig.to('build');
    rig.tap(BTN.down, 80);
    expect(rig.ui()).toEqual(['inventory']);
    rig.button(BTN.down, true);
    rig.tick();
    expect(rig.tick(700).dismantlePressed).toBe(true);
    rig.button(BTN.down, false);
    rig.tick();
    expect(rig.ui()).toEqual([]);
  });
});

// ---------------------------------------------------------------- devices

describe('devices', () => {
  it('a stick resting inside its dead zone never overrides the mouse', () => {
    const rig = new Rig();
    const pad = rig.connect();
    pad.axes = [0.09, -0.07, -0.08, 0.06];
    for (let i = 0; i < 10; i++) rig.tick();
    expect(rig.input.device()).toBe('kbm');
    expect(rig.input.look).toEqual({ yaw: 0, pitch: 0 });
    rig.move(100, 0);
    const after = rig.input.look.yaw;
    expect(after).toBeCloseTo(-0.22, 5);
    for (let i = 0; i < 10; i++) {
      pad.axes = [0.09 - i * 0.001, -0.07, -0.08, 0.06 + i * 0.001];
      const cmd = rig.tick();
      expect(cmd.moveX).toBe(0);
      expect(cmd.moveY).toBe(0);
    }
    expect(rig.input.look.yaw).toBe(after);
    expect(rig.input.device()).toBe('kbm');
    expect(rig.devices).toEqual([]);
  });

  it('switches to whatever was used last and reports it', () => {
    const rig = new Rig();
    const pad = rig.connect();
    pad.axes = [0, 0, 0.8, 0];
    rig.tick();
    expect(rig.input.device()).toBe('gamepad');
    rig.move(1, 0); // jitter is not use
    expect(rig.input.device()).toBe('gamepad');
    rig.move(12, 0);
    expect(rig.input.device()).toBe('kbm');
    rig.tick(); // a stick held still does not steal the prompts back
    expect(rig.input.device()).toBe('kbm');
    expect(rig.devices).toEqual(['gamepad', 'kbm']);
  });

  it('shows DualSense, Xbox and keyboard prompts', () => {
    const rig = new Rig();
    expect(rig.input.glyph('jump')).toBe('Space');
    expect(rig.input.glyph('fire')).toBe('LMB');
    expect(rig.input.glyph('interact')).toBe('E');
    rig.connect(DUALSENSE);
    rig.tap(BTN.cross);
    expect(rig.input.padKind()).toBe('dualsense');
    expect(rig.input.glyph('jump')).toBe('✕');
    expect(rig.input.glyph('fire')).toBe('R2');
    expect(rig.input.glyph('wall', 'build')).toBe('R2');
    expect(rig.input.glyph('place', 'build')).toBe('R2');
    expect(rig.input.glyph('moveForward')).toBe('L stick');
    expect(rig.input.glyph('wall', 'combat')).toBe('');
    const xbox = new Rig();
    xbox.connect(XBOX);
    xbox.tap(BTN.cross);
    expect(xbox.input.padKind()).toBe('xbox');
    expect(xbox.input.glyph('jump')).toBe('A');
    expect(xbox.input.glyph('fire')).toBe('RT');
    expect(xbox.input.glyph('pause')).toBe('Menu');
  });

  it('delivers presses shorter than a tick exactly once', () => {
    const rig = new Rig();
    rig.key('Space', true);
    rig.key('Space', false);
    rig.mouse(0, true);
    rig.mouse(0, false);
    let cmd = rig.tick();
    expect([cmd.jumpPressed, cmd.jumpHeld, cmd.firePressed, cmd.fire]).toEqual([true, true, true, true]);
    cmd = rig.tick();
    expect([cmd.jumpPressed, cmd.jumpHeld, cmd.firePressed, cmd.fire]).toEqual([false, false, false, false]);

    rig.to('build');
    rig.mouse(0, true);
    rig.mouse(0, false);
    expect(rig.tick().buildHold).toBe('wall');
    expect(rig.tick().buildHold).toBeNull();
    rig.settings.quickBuild.kbm = true;
    rig.key('KeyX', true);
    rig.key('KeyX', false);
    cmd = rig.tick();
    expect([cmd.selectPiece, cmd.buildHold]).toEqual(['floor', 'floor']);
    expect(rig.tick().buildHold).toBeNull();

    rig.to('edit');
    rig.mouse(0, true);
    rig.mouse(0, false);
    cmd = rig.tick();
    expect([cmd.editSelectPressed, cmd.editSelectHeld]).toEqual([true, true]);
    cmd = rig.tick();
    expect([cmd.editSelectPressed, cmd.editSelectHeld]).toEqual([false, false]);
  });

  it('reports a lost controller and clears its input', () => {
    const rig = new Rig();
    const pad = rig.connect();
    pad.axes = [0, -1, 0, 0];
    rig.button(BTN.l2, true);
    let cmd = rig.tick();
    expect(cmd.aim).toBe(true);
    expect(cmd.moveY).toBeGreaterThan(0.9);
    pad.connected = false;
    cmd = rig.tick();
    expect(cmd.aim).toBe(false);
    expect(cmd.moveY).toBe(0);
    expect(rig.lost.pad).toBe(1);
  });

  it('uses the pad being touched when two are connected', () => {
    const rig = new Rig();
    rig.connect(DUALSENSE, 0);
    const second = rig.connect(XBOX, 1);
    expect(rig.input.padKind()).toBe('dualsense');
    rig.button(BTN.cross, true, second);
    expect(rig.tick().jumpPressed).toBe(true);
    expect(rig.input.padKind()).toBe('xbox');
  });

  it('hysteresis keeps a wavering trigger from repeating', () => {
    const rig = new Rig();
    rig.connect();
    const presses: boolean[] = [];
    for (const value of [0.3, 0.5, 0.25, 0.4, 0.2, 0.9, 0.19, 0.1, 0.3, 0.36]) {
      rig.button(BTN.r2, value);
      presses.push(rig.tick().firePressed);
    }
    expect(presses).toEqual([false, true, false, false, false, false, false, false, false, true]);
  });

  it('turns with a response curve, per-context sensitivity, invert Y and aim slowdown', () => {
    const turn = (context: InputContext, change: (s: Settings, rig: Rig) => void = () => {}) => {
      const rig = new Rig();
      change(rig.settings, rig);
      const pad = rig.connect();
      rig.to(context);
      pad.axes = [0, 0, 1, -1];
      rig.tick(); // first frame activates the pad
      rig.input.setLook(0, 0);
      rig.frame(50);
      return { ...rig.input.look };
    };
    const base = turn('combat');
    expect(base.yaw).toBeLessThan(0);
    expect(base.pitch).toBeGreaterThan(0);
    expect(turn('combat', (s) => (s.invertY.gamepad = true)).pitch).toBeCloseTo(-base.pitch, 6);
    expect(turn('combat', (s) => (s.invertY.kbm = true)).pitch).toBeCloseTo(base.pitch, 6);
    expect(turn('combat', (_, rig) => (rig.aiming = true)).yaw).toBeCloseTo(base.yaw * 0.55, 6);
    expect(turn('edit').yaw).toBeCloseTo(base.yaw * 0.8, 6);
    expect(turn('build', (s) => (s.padBuildScale = 0.5)).yaw).toBeCloseTo(base.yaw * 0.5, 6);
    expect(turn('combat', (_, rig) => (rig.friction = 0.4)).yaw).toBeCloseTo(base.yaw * 0.6, 6);
    expect(turn('build', (_, rig) => (rig.friction = 0.4)).yaw).toBeCloseTo(base.yaw, 6);
    expect(turn('edit', (_, rig) => (rig.friction = 0.4)).yaw).toBeCloseTo(base.yaw * 0.8, 6);
    const off = turn('combat', (s, rig) => ((s.aimSlowdown = false), (rig.friction = 0.4)));
    expect(off.yaw).toBeCloseTo(base.yaw, 6);
  });

  it('turns the camera for a finger that starts on the game, not one on a button', () => {
    const rig = new Rig();
    const finger = (type: string, clientX: number, target: unknown, cancelable = true) =>
      rig.target.dispatch(type, { target, cancelable, changedTouches: [{ identifier: 4, clientX, clientY: 100 }] });
    finger('touchstart', 300, {});
    finger('touchmove', 260, {});
    finger('touchend', 260, {});
    expect(rig.input.look.yaw).toBe(0);
    expect(rig.input.device()).toBe('touch');
    finger('touchstart', 300, rig.lockElement);
    expect(finger('touchmove', 260, rig.lockElement).defaultPrevented).toBe(true);
    const turned = rig.input.look.yaw;
    expect(turned).toBeGreaterThan(0);
    // A touch the browser has already claimed still turns, without asking to cancel it.
    expect(finger('touchmove', 220, rig.lockElement, false).defaultPrevented).toBe(false);
    expect(rig.input.look.yaw).toBeCloseTo(turned * 2, 6);
  });

  it('never turns a finger lifted from the game into a click', () => {
    const rig = new Rig();
    const lift = (target: unknown) => {
      const init = { target, cancelable: true, changedTouches: [{ identifier: 1, clientX: 0, clientY: 0 }] };
      rig.target.dispatch('touchstart', init);
      return rig.target.dispatch('touchend', init).defaultPrevented;
    };
    // A screen that opens under a resting finger must not be pressed by it; menu buttons still work.
    expect(lift(rig.lockElement)).toBe(true);
    expect(lift({})).toBe(false);
  });

  it('passes sprint and crouch preferences of the device that pressed', () => {
    const rig = new Rig();
    rig.settings.autoSprint = true;
    rig.key('ShiftLeft', true);
    rig.key('KeyC', true);
    let cmd = rig.tick();
    expect([cmd.sprintToggle, cmd.crouchToggle, cmd.autoSprint]).toEqual([false, false, true]);
    expect([cmd.sprintPressed, cmd.crouchPressed, cmd.crouchHeld]).toEqual([true, true, true]);
    rig.connect();
    rig.button(BTN.l3, true);
    rig.button(BTN.r3, true);
    cmd = rig.tick();
    expect([cmd.sprintToggle, cmd.crouchToggle]).toEqual([true, true]);
  });

  it('leaves browser shortcuts alone and only claims keys while playing', () => {
    const rig = new Rig();
    expect(rig.key('KeyW', true, { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(rig.tick().moveY).toBe(0);
    expect(rig.key('KeyR', true, { metaKey: true }).defaultPrevented).toBe(false);
    expect(rig.key('F5', true).defaultPrevented).toBe(false);
    expect(rig.key('Tab', true).defaultPrevented).toBe(true);
    expect(rig.key('Space', true).defaultPrevented).toBe(true);
    rig.to('menu');
    rig.key('Tab', false);
    rig.key('Space', false);
    expect(rig.key('Tab', true).defaultPrevented).toBe(false);
    expect(rig.key('Space', true).defaultPrevented).toBe(false);
    expect(rig.key('ArrowDown', true).defaultPrevented).toBe(true);
  });
});

// ---------------------------------------------------------------- menus and pointer lock

describe('menus', () => {
  it('navigates with the D-pad and stick, repeating after a delay', () => {
    const rig = new Rig();
    const pad = rig.connect();
    rig.to('menu');
    rig.button(BTN.down, true);
    rig.tick();
    expect(rig.ui()).toEqual(['down']);
    rig.tick(300);
    expect(rig.ui()).toEqual([]);
    rig.tick(100);
    expect(rig.ui()).toEqual(['down']);
    rig.tick(130);
    expect(rig.ui()).toEqual(['down']);
    rig.button(BTN.down, false);
    rig.tick(500);
    expect(rig.ui()).toEqual([]);

    pad.axes = [0.1, 1, 0, 0];
    rig.tick();
    expect(rig.ui()).toEqual(['down']);
    pad.axes = [0, 0.45, 0, 0]; // still held, thanks to the lower release point
    rig.tick();
    expect(rig.ui()).toEqual([]);
    pad.axes = [0, 0, 0, 0];
    rig.tick();
    for (const button of [BTN.cross, BTN.circle, BTN.l1, BTN.r1]) rig.tap(button);
    rig.time += 1000;
    rig.tap(BTN.options);
    expect(rig.ui()).toEqual(['accept', 'back', 'tabPrev', 'tabNext', 'pause']);
  });

  it('supports menus, inventory and spectating from the keyboard and pad', () => {
    const rig = new Rig();
    rig.key('Escape', true);
    rig.key('KeyM', true);
    rig.key('Tab', true);
    rig.mouse(1, true);
    expect(rig.ui()).toEqual(['pause', 'map', 'inventory', 'waypoint']);
    for (const code of ['Escape', 'KeyM', 'Tab']) rig.key(code, false);
    rig.mouse(1, false);

    rig.to('inventory');
    rig.key('KeyX', true);
    rig.key('KeyV', true);
    rig.key('Space', true);
    rig.key('Escape', true);
    expect(rig.ui()).toEqual(['dropItem', 'splitStack', 'moveItem', 'back']);
    const pad = new Rig();
    pad.connect();
    pad.to('inventory');
    for (const button of [BTN.square, BTN.triangle, BTN.cross, BTN.circle]) pad.tap(button);
    expect(pad.ui()).toEqual(['dropItem', 'splitStack', 'moveItem', 'back']);

    pad.to('spectate');
    pad.tap(BTN.r1);
    pad.tap(BTN.l1);
    pad.time += 1000;
    pad.tap(BTN.triangle);
    expect(pad.ui()).toEqual(['spectateNext', 'spectatePrev', 'restart']);
  });

  it('does not let a press meant for the fight answer a screen that just appeared', () => {
    const rig = new Rig();
    rig.connect();
    rig.to('menu'); // e.g. the results screen, without a pause
    rig.tap(BTN.cross);
    rig.tap(BTN.triangle);
    expect(rig.ui()).toEqual([]);
    rig.time += 1000;
    rig.tap(BTN.cross);
    expect(rig.ui()).toEqual(['accept']);
  });

  it('pauses on unexpected pointer lock loss, but not when the game releases it', () => {
    const rig = new Rig();
    rig.input.exitPointerLock();
    expect(rig.lost.lock).toBe(0);
    rig.input.requestPointerLock();
    rig.key('KeyW', true);
    rig.tick();
    rig.doc.exitPointerLock();
    expect(rig.lost.lock).toBe(1);
    expect(rig.tick().moveY).toBe(0);
    // The click that takes the pointer back does not shoot.
    rig.mouse(0, true);
    expect(rig.tick().firePressed).toBe(false);
  });

  it('ignores cursor travel reported before the lock is announced', () => {
    const rig = new Rig();
    rig.input.exitPointerLock();
    const before = { ...rig.input.look };
    // Chromium marks the element as locked and moves before `pointerlockchange`.
    rig.doc.pointerLockElement = rig.lockElement;
    rig.move(-178, -175);
    rig.tick();
    expect(rig.input.look).toEqual(before);
    rig.doc.dispatch('pointerlockchange');
    rig.move(10, 0);
    rig.tick();
    expect(rig.input.look.yaw).toBeLessThan(before.yaw);
  });

  it('cancels an edit instead of pausing when the pointer is freed in Edit', () => {
    const rig = new Rig();
    rig.to('edit');
    rig.doc.exitPointerLock();
    expect(rig.lost.lock).toBe(0);
    expect(rig.tick().editCancelPressed).toBe(true);
    expect(rig.tick().editCancelPressed).toBe(false);
  });
});

// ---------------------------------------------------------------- building options

describe('building', () => {
  it('flags quick build per device and keeps preview-first available', () => {
    const rig = new Rig();
    // Preview-first is what a new player gets; quick build is the option.
    expect(rig.settings.quickBuild).toEqual({ kbm: false, gamepad: false });
    rig.settings.quickBuild.kbm = true;
    rig.to('build');
    rig.key('KeyB', true);
    let cmd = rig.tick();
    expect([cmd.selectPiece, cmd.buildHold, cmd.quickBuild]).toEqual(['ramp', 'ramp', true]);
    rig.key('KeyB', false);
    rig.tick();
    rig.settings.quickBuild.kbm = false;
    rig.key('KeyT', true);
    cmd = rig.tick();
    expect([cmd.selectPiece, cmd.buildHold, cmd.quickBuild]).toEqual(['roof', null, false]);
    rig.mouse(0, true);
    expect(rig.tick().buildHold).toBe('roof');
    rig.connect();
    rig.button(BTN.r1, true);
    cmd = rig.tick();
    expect([cmd.selectPiece, cmd.buildHold, cmd.quickBuild]).toEqual(['floor', 'floor', false]);
  });

  it('cancels, rather than releases, a preview interrupted by a menu, focus loss or unplugging', () => {
    const rig = new Rig();
    rig.connect();
    rig.to('build');
    const preview = () => {
      rig.button(BTN.r2, false);
      rig.tick();
      rig.button(BTN.r2, true);
      const cmd = rig.tick();
      expect([cmd.buildHold, cmd.buildCancel ?? false]).toEqual(['wall', false]);
    };
    const expectCancel = (cmd: ReturnType<Rig['tick']>) => {
      expect([cmd.buildHold, cmd.buildCancel]).toEqual([null, true]);
      expect(rig.tick().buildCancel ?? false).toBe(false);
    };
    preview();
    rig.input.releaseAll(); // the app does this on pause and overlays
    expectCancel(rig.tick());
    preview();
    expectCancel(rig.to('inventory'));
    rig.to('build');
    preview();
    rig.target.dispatch('blur');
    expectCancel(rig.tick());
    preview();
    rig.pads[0] = null;
    expectCancel(rig.tick());
    // A genuine release is not a cancel.
    rig.connect();
    preview();
    rig.button(BTN.r2, false);
    const released = rig.tick();
    expect([released.buildHold, released.buildCancel ?? false]).toEqual([null, false]);
  });

  it('lets the newest piece button win and drops pending placement on leaving Build', () => {
    const rig = new Rig();
    rig.connect();
    rig.to('build');
    rig.button(BTN.r2, true);
    expect(rig.tick().buildHold).toBe('wall');
    rig.button(BTN.l1, true);
    expect(rig.tick().buildHold).toBe('roof');
    rig.button(BTN.l1, false);
    expect(rig.tick().buildHold).toBeNull();
    rig.button(BTN.r2, false);
    rig.button(BTN.r1, true);
    rig.tick();
    const tapped = rig.tap(BTN.circle, 50);
    expect(tapped.up.buildTogglePressed).toBe(true);
    expect(tapped.up.buildHold).toBeNull();
    expect(rig.tick().buildHold).toBeNull();
  });

  it('alternate layout: dedicated edit press and separate preview and placement', () => {
    const rig = new Rig();
    rig.settings.controllerLayout = 'alternate';
    rig.input.applySettings(rig.settings);
    rig.connect();
    rig.button(BTN.left, true);
    expect(rig.tick().editPressed).toBe(true);
    rig.button(BTN.left, false);
    rig.tick();
    rig.button(BTN.circle, true);
    expect(rig.tick().buildTogglePressed).toBe(true);
    rig.button(BTN.circle, false);
    rig.to('build');
    rig.button(BTN.r1, true);
    let cmd = rig.tick();
    expect([cmd.selectPiece, cmd.buildHold]).toEqual(['floor', null]);
    rig.button(BTN.r2, true);
    cmd = rig.tick();
    expect(cmd.buildHold).toBe('floor');
  });

  it('ignores construction bindings and hides their prompts in Zero Build', () => {
    const rig = new Rig();
    rig.ruleset = 'zero';
    rig.tick();
    rig.key('KeyF', true);
    rig.key('KeyG', true);
    let cmd = rig.tick();
    expect([cmd.buildTogglePressed, cmd.editPressed]).toEqual([false, false]);
    expect(rig.input.glyph('buildToggle')).toBe('');
    rig.connect();
    rig.tap(BTN.circle);
    rig.button(BTN.circle, true);
    rig.tick();
    cmd = rig.tick(400);
    expect([cmd.buildTogglePressed, cmd.editPressed]).toEqual([false, false]);
    expect(rig.input.holdProgress()).toBeNull();
  });
});

// ---------------------------------------------------------------- bindings

describe('bindings', () => {
  const codes = (rig: Rig, device: 'kbm' | 'gamepad', action: string, context: 'combat' | 'build' | 'menu' = 'combat') =>
    rig.input.listBindings(device, context).find((r) => r.action === action)!.codes;

  it('default tables have no conflicts on either device or layout', () => {
    for (const layout of ['default', 'alternate'] as const) {
      const settings = { ...defaultSettings(), controllerLayout: layout };
      for (const device of ['kbm', 'gamepad'] as const) {
        const bindings = effectiveBindings(settings, device);
        for (const ctx of INPUT_CONTEXTS) {
          for (const key of liveKeys(ctx, device)) {
            for (const code of bindings.get(key)!) expect(conflictsFor(bindings, device, key, code), `${layout} ${device} ${key} ${code}`).toEqual([]);
          }
        }
      }
    }
  });

  it('lists every context with labels, glyphs and gestures', () => {
    for (const device of ['kbm', 'gamepad'] as const) {
      for (const context of BINDING_CONTEXTS) {
        const rows = listBindings(defaultSettings(), device, context, { padKind: 'dualsense' });
        expect(rows.length).toBeGreaterThan(0);
        for (const row of rows) expect(row.label.length).toBeGreaterThan(0);
      }
    }
    const build = listBindings(defaultSettings(), 'gamepad', 'build', { padKind: 'dualsense' });
    const row = (action: string) => build.find((r) => r.action === action)!;
    expect(row('buildToggle')).toMatchObject({ glyphs: ['○'], gesture: 'tap' });
    expect(row('edit')).toMatchObject({ glyphs: ['○'], gesture: 'hold' });
    expect(row('dismantle')).toMatchObject({ glyphs: ['↓'], gesture: 'hold' });
    expect(row('moveForward')).toMatchObject({ glyphs: ['L stick'], remappable: false });
    expect(row('place').glyphs).toEqual(['R2', 'R1', 'L2', 'L1']);
    const combat = listBindings(defaultSettings(), 'kbm', 'combat');
    expect(combat.find((r) => r.action === 'crouch')!.glyphs).toEqual(['C']);
    expect(combat.find((r) => r.action === 'pause')!.remappable).toBe(false);
  });

  it('swaps on conflict, persists, and resets one or all', () => {
    const rig = new Rig();
    const result = rig.input.bind('kbm', 'combat', 'jump', 'KeyC');
    expect(result.ok).toBe(true);
    expect(result.conflict).toContain('Crouch');
    expect(codes(rig, 'kbm', 'jump')).toEqual(['KeyC']);
    expect(codes(rig, 'kbm', 'crouch')).toEqual(['Space']);
    rig.key('KeyC', true);
    const cmd = rig.tick();
    expect([cmd.jumpPressed, cmd.crouchPressed]).toEqual([true, false]);

    const reloaded = loadSettings(rig.storage);
    expect(reloaded.keyBindings['combat.jump']).toEqual(['KeyC']);
    const next = new Rig(reloaded, rig.storage);
    expect(codes(next, 'kbm', 'crouch')).toEqual(['Space']);

    next.input.resetBinding('kbm', 'combat', 'jump');
    expect(codes(next, 'kbm', 'jump')).toEqual(['Space']);
    expect(codes(next, 'kbm', 'crouch')).toEqual(['KeyC']);
    expect(loadSettings(next.storage).keyBindings).toEqual({});

    expect(next.input.bind('kbm', 'combat', 'melee', 'KeyZ').ok).toBe(true);
    // Waypoint cannot move to Triangle (it rotates pieces in Build), so nothing changes.
    expect(next.input.bind('gamepad', 'combat', 'melee', '14')).toEqual({ ok: false, conflict: 'Waypoint' });
    expect(codes(next, 'gamepad', 'melee')).toEqual(['3']);
    expect(next.input.bind('gamepad', 'combat', 'melee', '8').ok).toBe(true);
    next.input.resetBindings('kbm');
    expect(codes(next, 'kbm', 'melee')).toEqual(['KeyV']);
    expect(codes(next, 'gamepad', 'melee')).toEqual(['8']);
    next.input.resetBindings();
    expect(codes(next, 'gamepad', 'melee')).toEqual(['3']);
  });

  it('maps jump and crouch onto whatever buttons rear paddles send', () => {
    const rig = new Rig();
    rig.connect();
    expect(rig.input.bind('gamepad', 'combat', 'jump', '11').ok).toBe(true);
    expect(codes(rig, 'gamepad', 'crouch')).toEqual(['0']);
    rig.button(BTN.r3, true);
    const cmd = rig.tick();
    expect([cmd.jumpPressed, cmd.crouchPressed]).toEqual([true, false]);
  });

  /** Every binding the player can make from the defaults of each preset. */
  function* singleRebinds() {
    const padCodes = Array.from({ length: 16 }, (_, i) => String(i));
    const keyCodes = [...new Set([...Object.values(DEFAULT_KEY_BINDINGS).flatMap((map) => Object.values(map).flat()), 'KeyK', 'Mouse3'])];
    for (const [device, controllerLayout] of [['kbm', 'default'], ['gamepad', 'default'], ['gamepad', 'alternate']] as const) {
      for (const key of ALL_KEYS) {
        for (const code of device === 'kbm' ? keyCodes : padCodes) {
          for (const append of [false, true]) {
            const settings: Settings = { ...defaultSettings(), controllerLayout };
            if (!remapBinding(settings, device, ...splitKey(key), code, append).ok) continue;
            yield { settings, device, key, append, label: `${controllerLayout} ${device} ${key} ${append ? '+' : '='} ${code}` };
          }
        }
      }
    }
  }

  /** Actions the preset gives a control that currently have none. */
  const unbound = (settings: Settings, device: 'kbm' | 'gamepad') => {
    const bindings = effectiveBindings(settings, device);
    return ALL_KEYS.filter((key) => defaultCodes(device, settings.controllerLayout, key).length && !bindings.get(key)!.length);
  };

  it('leaves nothing unbound, and undoes the whole swap, when any row it moved is reset', () => {
    for (const { settings, device, key, label } of singleRebinds()) {
      const fresh = effectiveBindings({ ...defaultSettings(), controllerLayout: settings.controllerLayout }, device);
      const bound = effectiveBindings(settings, device);
      for (const row of ALL_KEYS) {
        if (row !== key && String(bound.get(row)) === String(fresh.get(row))) continue;
        const copy = structuredClone(settings);
        resetBinding(copy, device, ...splitKey(row));
        const after = effectiveBindings(copy, device);
        expect(after.get(row), `${label}, reset ${row}`).toEqual(fresh.get(row));
        expect(unbound(copy, device), `${label}, reset ${row}`).toEqual([]);
        // A row that may share a control with the rebound one can leave that where it is.
        if (row === key || !canShare(key, row)) expect(after, `${label}, reset ${row}`).toEqual(fresh);
      }
    }
  });

  it('leaves no action unbound when the preset changes under a custom binding', () => {
    for (const { settings, device, key, append, label } of singleRebinds()) {
      if (device === 'kbm') continue;
      const other: Settings = { ...settings, controllerLayout: settings.controllerLayout === 'default' ? 'alternate' : 'default' };
      expect(unbound(other, device), label).toEqual([]);
      const bindings = effectiveBindings(other, device);
      for (const ctx of INPUT_CONTEXTS) {
        for (const live of liveKeys(ctx, device)) {
          for (const code of bindings.get(live)!) expect(conflictsFor(bindings, device, live, code), `${label}: ${live} ${code}`).toEqual([]);
        }
      }
      // Jump and slide keep the player's button in either preset.
      if (!append && (key === 'combat.jump' || key === 'combat.crouch')) {
        expect(bindings.get(key), label).toEqual(effectiveBindings(settings, device).get(key));
      }
    }
  });

  it('keeps jump on a rear paddle across presets and moves what it displaces', () => {
    const rig = new Rig();
    rig.connect();
    expect(rig.input.bind('gamepad', 'combat', 'jump', String(BTN.r1)).ok).toBe(true);
    rig.settings.controllerLayout = 'alternate';
    rig.input.applySettings(rig.settings);
    expect(codes(rig, 'gamepad', 'jump')).toEqual([String(BTN.r1)]);
    expect(codes(rig, 'gamepad', 'nextSlot', 'build')).toEqual([String(BTN.cross)]);

    rig.to('build');
    rig.button(BTN.cross, true);
    expect(rig.tick().selectPiece).toBe('floor');
    rig.button(BTN.cross, false);
    rig.button(BTN.r1, true);
    const cmd = rig.tick();
    expect([cmd.jumpPressed, cmd.selectPiece]).toEqual([true, null]);
    rig.button(BTN.r1, false);

    // A binding made here still holds after going back and forth.
    expect(rig.input.bind('gamepad', 'build', 'rotate', String(BTN.cross)).ok).toBe(true);
    for (const controllerLayout of ['default', 'alternate'] as const) {
      rig.settings.controllerLayout = controllerLayout;
      expect(codes(rig, 'gamepad', 'rotate', 'build'), controllerLayout).toEqual([String(BTN.cross)]);
      expect(codes(rig, 'gamepad', 'jump'), controllerLayout).toEqual([String(BTN.r1)]);
      expect(unbound(rig.settings, 'gamepad'), controllerLayout).toEqual([]);
    }
  });

  it('asks before leaving mid-match when anything played there is on Ctrl', () => {
    const rig = new Rig();
    const asked = () => rig.target.dispatch('beforeunload').defaultPrevented;
    expect(asked()).toBe(false);
    expect(rig.input.bind('kbm', 'build', 'wall', 'ControlLeft').ok).toBe(true);
    expect(asked()).toBe(true);
    rig.to('menu');
    expect(asked()).toBe(false);
  });

  it('keeps the mouse buttons and wheel off map and inventory bindings', () => {
    const rig = new Rig();
    for (const code of ['Mouse0', 'Mouse2', 'WheelUp']) {
      expect(rig.input.bind('kbm', 'menu', 'waypoint', code).ok).toBe(false);
      expect(rig.input.bind('kbm', 'inventory', 'dropItem', code).ok).toBe(false);
    }
    // A saved file that says otherwise is not honoured, and spectating may use the wheel.
    const saved = new Rig({ ...defaultSettings(), keyBindings: { 'menu.waypoint': ['Mouse0'] } });
    expect(codes(saved, 'kbm', 'waypoint', 'menu')).toEqual(['Mouse1']);
    expect(rig.input.bind('kbm', 'menu', 'spectateNext', 'WheelDown').ok).toBe(true);
  });

  it('never falls back onto a mouse button for a menu or inventory action a swap displaced', () => {
    const rig = new Rig();
    for (const code of ['ArrowDown', 'Mouse0', 'ArrowLeft']) {
      expect(rig.input.bind('kbm', 'combat', 'moveForward', code).ok).toBe(true);
    }
    for (const context of ['menu', 'inventory'] as const) {
      const rows = rig.input.listBindings('kbm', context);
      for (const action of ['uiUp', 'uiDown', 'uiLeft', 'uiRight']) {
        const bound = rows.find((r) => r.action === action)!.codes;
        expect(bound.length).toBeGreaterThan(0);
        expect(bound.filter((c) => c === 'Mouse0' || c === 'Mouse2' || c.startsWith('Wheel'))).toEqual([]);
      }
    }
  });

  it('keeps a rebind that leaves a developer toggle with no control it may use', () => {
    const rig = new Rig();
    // The second rebind would hand the performance panel the mouse button.
    for (const code of ['Mouse0', 'KeyP']) {
      expect(rig.input.bind('kbm', 'combat', 'moveLeft', code).ok).toBe(true);
    }
    expect(codes(rig, 'kbm', 'moveLeft')).toEqual(['KeyP']);
    expect(codes(rig, 'kbm', 'fire')).toEqual(['KeyA']);
    expect(rig.input.listBindings('kbm', 'menu').find((r) => r.action === 'perfPanel')!.codes).toEqual([]);
  });

  it('lists no inventory control that the inventory ignores', () => {
    for (const device of ['kbm', 'gamepad'] as const) {
      const listed = new Rig().input.listBindings(device, 'inventory').map((r) => r.action);
      expect(listed).toContain('dropItem');
      expect(listed).not.toContain('uiTabPrev');
      expect(listed).not.toContain('uiTabNext');
    }
  });

  it('adds Ctrl beside C only when asked', () => {
    const rig = new Rig();
    rig.key('ControlLeft', true, { ctrlKey: true });
    expect(rig.tick().crouchHeld).toBe(false);
    rig.key('ControlLeft', false);
    expect(rig.input.bind('kbm', 'combat', 'crouch', 'ControlLeft', { append: true }).ok).toBe(true);
    expect(codes(rig, 'kbm', 'crouch')).toEqual(['KeyC', 'ControlLeft']);
    rig.key('ControlLeft', true, { ctrlKey: true });
    rig.key('KeyW', true, { ctrlKey: true });
    const cmd = rig.tick();
    expect([cmd.crouchHeld, cmd.moveY]).toEqual([true, 1]);
  });

  it('refuses reserved controls and anything that would strand an action', () => {
    const rig = new Rig();
    expect(rig.input.bind('kbm', 'combat', 'jump', 'Escape').ok).toBe(false);
    expect(rig.input.bind('kbm', 'combat', 'jump', 'F5').ok).toBe(false);
    expect(rig.input.bind('gamepad', 'combat', 'jump', '9').ok).toBe(false);
    expect(rig.input.bind('kbm', 'combat', 'pause', 'KeyP').ok).toBe(false);
    // Accept cannot take Escape's slot, and Back is fixed.
    expect(rig.input.bind('kbm', 'menu', 'uiBack', 'KeyB').ok).toBe(false);
    expect(rig.settings.keyBindings).toEqual({});
    expect(rig.settings.padBindings).toEqual({});
  });

  it('captures the next press on the right device and ignores it afterwards', () => {
    const rig = new Rig();
    rig.to('menu');
    let result: { ok: boolean; conflict?: string } | null = null;
    rig.input.capture('kbm', 'combat', 'crouch', (r) => (result = r));
    rig.connect();
    rig.tap(BTN.cross); // the other device is ignored
    expect(result).toBeNull();
    rig.key('ArrowDown', true);
    expect(result).toMatchObject({ ok: true });
    expect(rig.ui()).toEqual([]);
    expect(codes(rig, 'kbm', 'crouch')).toEqual(['ArrowDown']);

    result = null;
    rig.input.capture('kbm', 'combat', 'jump', (r) => (result = r));
    rig.key('Escape', true);
    expect(result).toEqual({ ok: false });
    expect(codes(rig, 'kbm', 'jump')).toEqual(['Space']);

    result = null;
    rig.input.capture('gamepad', 'combat', 'jump', (r) => (result = r));
    rig.tap(BTN.r3);
    expect(result).toMatchObject({ ok: true });
    expect(codes(rig, 'gamepad', 'jump')).toEqual(['11']);
    result = null;
    rig.input.capture('gamepad', 'combat', 'jump', (r) => (result = r));
    rig.tap(BTN.options);
    expect(result).toEqual({ ok: false });
  });

  it('recovers from corrupt or unavailable storage', () => {
    const corrupt = memoryStorage('{not json');
    const rig = new Rig(loadSettings(corrupt), corrupt);
    expect(codes(rig, 'kbm', 'jump')).toEqual(['Space']);
    rig.input.bind('kbm', 'combat', 'melee', 'KeyX');
    expect(loadSettings(corrupt).keyBindings['combat.melee']).toEqual(['KeyX']);

    const nonsense = memoryStorage(JSON.stringify({ keyBindings: { 'combat.jump': 7, 'combat.nope': ['KeyP'] }, padBindings: 'x' }));
    expect(codes(new Rig(loadSettings(nonsense), nonsense), 'kbm', 'jump')).toEqual(['Space']);

    const broken = {
      getItem: (): string => {
        throw new Error('blocked');
      },
      setItem: (): void => {
        throw new Error('full');
      },
    };
    const offline = new Rig(loadSettings(broken), broken);
    expect(offline.input.bind('kbm', 'combat', 'melee', 'KeyX').ok).toBe(true);
    expect(codes(offline, 'kbm', 'melee')).toEqual(['KeyX']);
  });

  it('keeps a usable table when stored overrides contradict each other', () => {
    const settings = defaultSettings();
    settings.keyBindings = { 'combat.jump': ['KeyK'], 'combat.crouch': ['KeyK'], 'menu.uiAccept': [] };
    const bindings = effectiveBindings(settings, 'kbm');
    expect(bindings.get('combat.jump')).toEqual(['KeyK']);
    expect(bindings.get('combat.crouch')).toEqual([]);
    expect(bindings.get('menu.uiAccept')!.length).toBeGreaterThan(0);
  });
});
