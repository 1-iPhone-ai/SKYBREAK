/**
 * Control handoffs under pressure, end to end: the real input system drives the
 * real simulation through a fake controller (and mouse), and the tests assert
 * exact ammunition, salvage and piece counts.
 */
import { describe, expect, it } from 'vitest';
import { defaultSettings } from '../src/app/settings';
import { createInputSystem, type SkybreakInput } from '../src/input/input';
import type { InputFrameInfo } from '../src/input/types';
import { v3 } from '../src/shared/math';
import type { Sim } from '../src/sim/sim';
import { BUILD, SIM_DT, WEAPONS } from '../src/sim/tuning';
import { weaponStack } from '../src/sim/combat/inventory';
import { makeSim } from './helpers';
import { BTN, FakeDocument, FakeTarget, makePad, type FakePad } from './inputFakes';

const SALVAGE_START = 300;
const ticksFor = (seconds: number) => Math.round(seconds / SIM_DT);

class Game {
  private time = 1000;
  /** A menu or pause overlay is open. */
  overlay = false;
  readonly sim: Sim;
  readonly input: SkybreakInput;
  readonly pad: FakePad = makePad();
  readonly pads: (FakePad | null)[] = [];
  private readonly target = new FakeTarget();
  private readonly doc = new FakeDocument();
  padsLost = 0;

  constructor(quickBuild: boolean) {
    const settings = defaultSettings();
    settings.quickBuild = { kbm: quickBuild, gamepad: quickBuild };
    const lock = {
      requestPointerLock: () => {
        this.doc.pointerLockElement = lock;
        this.doc.dispatch('pointerlockchange');
      },
    };
    this.input = createInputSystem(this.target, settings, {
      getGamepads: () => this.pads as unknown as (Gamepad | null)[],
      now: () => this.time,
      lockElement: lock as unknown as HTMLElement,
      document: this.doc,
      storage: { getItem: () => null, setItem: () => undefined },
    });
    this.input.events.onPadLost = () => this.padsLost++;
    this.input.requestPointerLock();

    this.sim = makeSim();
    const a = this.sim.actor(0);
    this.sim.placeActor(a, v3(2, 0, 2), 0);
    a.inventory.salvage = SALVAGE_START;
    a.inventory.slots[0] = weaponStack('carbine');
    a.inventory.slots[1] = weaponStack('scattergun');
    a.inventory.slots[2] = { kind: 'consumable', id: 'mend', count: 2 };
    a.inventory.ammo.light = 90;
    a.inventory.ammo.shells = 12;
    a.inventory.active = 0;
    this.input.setLook(a.yaw, a.pitch);
    this.pads[0] = this.pad;
    this.run(ticksFor(0.6)); // Let the pad register and the weapon come up.
  }

  private info(): InputFrameInfo {
    if (this.overlay) return { context: 'menu', actor: null, aimFriction: 0 };
    const a = this.sim.actor(0);
    const item = a.inventory.slots[a.inventory.active];
    return {
      context: a.mode,
      ruleset: this.sim.ruleset,
      aimFriction: 0,
      actor: {
        mode: a.mode,
        move: a.move,
        activeKind: item ? item.kind : 'empty',
        interaction: false,
        aiming: a.aiming,
        buildPiece: a.build.piece,
      },
    };
  }

  /** One rendered frame with one simulation tick, as the app does it. */
  tick(): void {
    this.time += SIM_DT * 1000;
    const info = this.info();
    this.input.update(SIM_DT, info);
    this.sim.step([this.input.command(info)]);
    this.sim.takeEvents();
  }

  run(ticks: number): void {
    for (let i = 0; i < ticks; i++) this.tick();
  }

  button(index: number, down: boolean): void {
    this.pad.buttons[index] = { pressed: down, value: down ? 1 : 0 };
  }

  /** A short press and release, then a few ticks for it to take effect. */
  tap(index: number): void {
    this.button(index, true);
    this.run(4);
    this.button(index, false);
    this.run(4);
  }

  mouse(button: number, down: boolean): void {
    this.target.dispatch(down ? 'mousedown' : 'mouseup', { button });
  }

  key(code: string, down: boolean): void {
    this.target.dispatch(down ? 'keydown' : 'keyup', { code, repeat: false });
  }

  get me() {
    return this.sim.actor(0);
  }

  /** Rounds fired from the carbine and scattergun so far. */
  get shots(): { carbine: number; scattergun: number } {
    const mag = (slot: number) => (this.me.inventory.slots[slot] as { mag: number }).mag;
    return { carbine: WEAPONS.carbine.magazine - mag(0), scattergun: WEAPONS.scattergun.magazine - mag(1) };
  }

  get spent(): number {
    return SALVAGE_START - this.me.inventory.salvage;
  }
}

describe.each([
  ['preview-first', false],
  ['quick build', true],
] as const)('controller handoffs, %s placement', (_name, quickBuild) => {
  it('places one wall for a held trigger and never fires when combat returns with it still held', () => {
    const game = new Game(quickBuild);
    game.tap(BTN.circle);
    expect(game.me.mode).toBe('build');
    game.button(BTN.r2, true);
    game.run(ticksFor(1));
    expect(game.sim.build.pieces.size).toBe(1);
    expect(game.spent).toBe(BUILD.cost.wall);

    game.tap(BTN.circle);
    expect(game.me.mode).toBe('combat');
    game.run(ticksFor(1));
    expect(game.shots.carbine).toBe(0);
    expect(game.spent).toBe(BUILD.cost.wall);

    game.button(BTN.r2, false);
    game.run(2);
    game.tap(BTN.r2);
    expect(game.shots.carbine).toBe(1);
  });

  it('spends no salvage when Build is entered with the trigger held from combat', () => {
    const game = new Game(quickBuild);
    game.button(BTN.r2, true);
    game.run(ticksFor(0.5));
    const fired = game.shots.carbine;
    expect(fired).toBeGreaterThan(2);

    game.tap(BTN.circle);
    expect(game.me.mode).toBe('build');
    game.run(ticksFor(1));
    expect(game.spent).toBe(0);
    expect(game.sim.build.pieces.size).toBe(0);
    // At most the shot already under way when the context changed.
    expect(game.shots.carbine - fired).toBeLessThanOrEqual(1);

    game.button(BTN.r2, false);
    game.run(4);
    expect(game.spent).toBe(0);
    game.tap(BTN.r2);
    expect(game.sim.build.pieces.size).toBe(1);
    expect(game.spent).toBe(BUILD.cost.wall);
  });

  it('confirms an edit with the trigger held without selecting again or firing', () => {
    const game = new Game(quickBuild);
    game.tap(BTN.circle);
    game.tap(BTN.r2);
    game.tap(BTN.circle);
    expect(game.sim.build.pieces.size).toBe(1);

    game.button(BTN.circle, true); // hold to edit
    game.run(ticksFor(0.4));
    expect(game.me.mode).toBe('edit');
    game.button(BTN.circle, false); // this release must not confirm
    game.run(4);
    expect(game.me.mode).toBe('edit');
    game.button(BTN.r2, true);
    game.run(6);
    expect(game.me.edit?.selection).toBe(1 << 4);
    game.tap(BTN.circle);
    expect(game.me.mode).toBe('combat');
    game.run(ticksFor(0.5));
    const [wall] = game.sim.build.pieces.values();
    expect(wall!.removed).toBe(1 << 4);
    expect(game.shots.carbine).toBe(0);

    game.button(BTN.r2, false);
    game.run(2);
    game.tap(BTN.r2);
    expect(game.shots.carbine).toBe(1);
  });

  it('stays quiet after the controller drops and returns with the trigger held', () => {
    const game = new Game(quickBuild);
    game.button(BTN.r2, true);
    game.run(ticksFor(0.4));
    game.pads[0] = null;
    game.run(2);
    expect(game.padsLost).toBe(1);
    const fired = game.shots.carbine;
    game.overlay = true; // the app pauses and drops held input
    game.input.releaseAll();
    game.run(10);
    game.pads[0] = game.pad;
    game.run(10);
    game.overlay = false;
    game.input.releaseAll();
    game.run(ticksFor(0.6));
    expect(game.shots.carbine).toBe(fired);
    expect(game.spent).toBe(0);

    game.button(BTN.r2, false);
    game.run(2);
    game.tap(BTN.r2);
    expect(game.shots.carbine).toBe(fired + 1);
  });

  it('does not start healing with the trigger that was shooting', () => {
    const game = new Game(quickBuild);
    game.me.health = 40;
    game.button(BTN.r2, true);
    game.run(ticksFor(0.4));
    game.tap(BTN.r1); // to the scattergun
    game.tap(BTN.r1); // to the heal
    expect(game.me.inventory.active).toBe(2);
    game.run(ticksFor(0.6));
    expect(game.me.use).toBeNull();

    game.button(BTN.r2, false);
    game.run(2);
    game.tap(BTN.r2);
    expect(game.me.use?.item).toBe('mend');
  });

  it('fires a semi-automatic once per pull and an automatic while held', () => {
    const game = new Game(quickBuild);
    game.tap(BTN.r1);
    game.run(ticksFor(0.6));
    game.button(BTN.r2, true);
    game.run(ticksFor(2));
    expect(game.shots.scattergun).toBe(1);
    game.button(BTN.r2, false);
    game.run(2);
    game.tap(BTN.r2);
    expect(game.shots.scattergun).toBe(2);
  });
});

describe('mouse handoffs', () => {
  it('a held left button places one wall, then does not fire back in combat', () => {
    const game = new Game(true);
    game.key('KeyF', true);
    game.key('KeyF', false);
    game.run(4);
    expect(game.me.mode).toBe('build');
    game.mouse(0, true);
    game.run(ticksFor(1));
    expect(game.spent).toBe(BUILD.cost.wall);
    game.key('KeyF', true);
    game.key('KeyF', false);
    game.run(ticksFor(1));
    expect(game.me.mode).toBe('combat');
    expect(game.shots.carbine).toBe(0);
    game.mouse(0, false);
    game.run(2);
    game.mouse(0, true);
    game.run(2);
    game.mouse(0, false);
    game.run(2);
    expect(game.shots.carbine).toBe(1);
  });
});
