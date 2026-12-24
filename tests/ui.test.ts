/**
 * UI logic under Node: formatting, directions, cues, navigation, hints and
 * settings data, plus a few overlay behaviours on a minimal element stand-in.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultSettings, sanitizeSettings, type Settings } from '../src/app/settings';
import { BINDING_CONTEXTS, CONTEXT_ACTIONS } from '../src/input/bindings';
import { createInputSystem } from '../src/input/input';
import type { InputAction, InputSystem } from '../src/input/types';
import { v3, type Vec3 } from '../src/shared/math';
import type { GameEvent } from '../src/sim/events';
import { HEARING } from '../src/sim/tuning';
import type { Actor } from '../src/sim/types';
import { show } from '../src/ui/dom';
import { glyphFor, type UiEnv } from '../src/ui/env';
import { FocusNav } from '../src/ui/focus';
import type { Frame } from '../src/ui/hud/frame';
import { Hotbar } from '../src/ui/hud/hotbar';
import { Prompts } from '../src/ui/hud/prompts';
import { StormPanel } from '../src/ui/hud/storm';
import { InventoryOverlay } from '../src/ui/inventory';
import { ResultsScreen } from '../src/ui/screens/results';
import {
  actionContext,
  buildHints,
  objectiveActions,
  cardinal,
  countdownFraction,
  cycleValue,
  editGridOrder,
  facingQuadrant,
  footprintExit,
  formatClock,
  formatDps,
  formatTime,
  headingDeg,
  interactControl,
  mapHints,
  ordinal,
  pickSpatial,
  reasonSymbol,
  relativeAngle,
  resultsHeadline,
  sectorAngle,
  soundCue,
  spreadPixels,
  stepValue,
  stormSummary,
  wrapSpatial,
  type Box,
} from '../src/ui/logic';
import { formatNumber, resetTab, SETTINGS_TABS, UNEDITED_KEYS } from '../src/ui/settings/schema';
import { SettingsScreen } from '../src/ui/settings/screen';
import { stickResponse } from '../src/ui/settings/sticks';
import { actionName, causeText, itemDetails, shortActionName } from '../src/ui/text';
import type { ResultsReport } from '../src/ui/types';
import { BTN, FakeDocument, FakeTarget, makePad, type FakePad } from './inputFakes';

/** The real input layer on a fake window, showing keyboard or DualSense prompts. */
function inputOn(device: 'kbm' | 'gamepad', settings = defaultSettings()): InputSystem {
  const pads: FakePad[] = [];
  const input = createInputSystem(new FakeTarget(), settings, {
    getGamepads: () => pads as unknown as Gamepad[],
    document: new FakeDocument(),
    storage: { getItem: () => null, setItem: () => {} },
  });
  if (device === 'gamepad') {
    pads[0] = makePad();
    pads[0].buttons[BTN.cross] = { pressed: true, value: 1 };
    input.update(0.016, { context: 'menu', actor: null, aimFriction: 0 });
  }
  return input;
}

describe('formatting', () => {
  it('rounds countdowns up and elapsed time down', () => {
    expect(formatClock(0.2)).toBe('0:01');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(-3)).toBe('0:00');
    expect(formatClock(60)).toBe('1:00');
    expect(formatTime(59.9)).toBe('0:59');
    expect(formatTime(125)).toBe('2:05');
    expect(formatDps(1.5)).toBe('1.5 dmg/s');
    expect(formatDps(10 + 1.2 * (47 / 60))).toBe('10.9 dmg/s');
    expect(formatDps(8)).toBe('8 dmg/s');
  });

  it('writes ordinals', () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 103].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '103rd']);
  });
});

describe('directions', () => {
  it('turns view yaw into a compass bearing', () => {
    expect(headingDeg(0)).toBeCloseTo(0);
    expect(headingDeg(-Math.PI / 2)).toBeCloseTo(90);
    expect(headingDeg(Math.PI / 2)).toBeCloseTo(270);
    expect(cardinal(0)).toBe('N');
    expect(cardinal(91)).toBe('E');
    expect(cardinal(359)).toBe('N');
    expect(facingQuadrant(-Math.PI / 2)).toBe(1);
  });

  it('measures targets clockwise from straight ahead', () => {
    const at = { x: 0, z: 0 };
    expect(relativeAngle(0, at, { x: 0, z: -10 })).toBeCloseTo(0);
    expect(relativeAngle(0, at, { x: 10, z: 0 })).toBeCloseTo(Math.PI / 2);
    expect(relativeAngle(-Math.PI / 2, at, { x: 0, z: -10 })).toBeCloseTo(-Math.PI / 2);
    expect(Math.abs(relativeAngle(0, at, { x: 0, z: 10 }))).toBeCloseTo(Math.PI);
    expect(relativeAngle(1, at, at)).toBe(0);
  });

  it('snaps cues to coarse sectors so exact positions are never shown', () => {
    expect(sectorAngle(0.1, 8)).toBeCloseTo(0);
    expect(sectorAngle(0.7, 8)).toBeCloseTo(Math.PI / 4);
  });
});

describe('sound cues', () => {
  const listener = { id: 0, pos: v3(), viewHeight: 1.6, height: 1.8 } as Actor;
  const inSight = () => true;
  const behindCover = () => false;
  const shot = (actor: number, x: number, tracers: { from: Vec3; to: Vec3 }[] = []): GameEvent => ({ type: 'shot', actor, weapon: 'carbine', pos: v3(x, 0, 0), tracers, blocked: false });
  const step = (kind: 'walk' | 'run' | 'sprint', x: number): GameEvent => ({ type: 'footstep', actor: 3, kind, pos: v3(x, 0, 0), surface: 'grass' });

  it('uses the ranges bots hear and ignores your own noise', () => {
    const near = soundCue(shot(2, 30), listener, inSight);
    expect(near?.kind).toBe('shot');
    expect(near?.range).toBe(HEARING.gunshot);
    expect(near!.strength).toBeGreaterThan(0.2);
    expect(soundCue(shot(0, 30), listener, inSight)).toBeNull();
    expect(soundCue(shot(2, HEARING.gunshot + 1), listener, inSight)).toBeNull();
  });

  it('covers footsteps by gait and ignores silent events', () => {
    const between = (HEARING.footstepWalk + HEARING.footstepSprint) / 2;
    expect(soundCue(step('walk', between), listener, inSight)).toBeNull();
    expect(soundCue(step('sprint', between), listener, inSight)?.kind).toBe('step');
    expect(soundCue({ type: 'notice', actor: 0, text: 'hi' }, listener, inSight)).toBeNull();
  });

  it('shortens shots and movement behind cover as bots do, but not breaking structures', () => {
    for (const [event, range, share] of [
      [(x: number) => shot(2, x), HEARING.gunshot, 0.7],
      [(x: number) => step('run', x), HEARING.footstepRun, 0.6],
    ] as const) {
      expect(soundCue(event(range * share - 1), listener, behindCover)).not.toBeNull();
      expect(soundCue(event(range * share + 1), listener, behindCover)).toBeNull();
      expect(soundCue(event(range * share + 1), listener, inSight)).not.toBeNull();
    }
    const broken: GameEvent = { type: 'pieceDestroyed', pieceId: 1, piece: 'wall', pos: v3(HEARING.structureBreak - 1, 0, 0), by: 2, collapse: false };
    expect(soundCue(broken, listener, behindCover)?.kind).toBe('break');
    // The line of sight is checked from the ear to a body height above the feet.
    const rays: Vec3[][] = [];
    soundCue(step('run', 18), listener, (a, b) => rays.push([a, b]) > 0);
    expect(rays).toEqual([[v3(0, 1.6, 0), v3(18, 0.8, 0)]]);
  });

  it('always shows a shot that passes close by', () => {
    const nearMiss = [{ from: v3(120, 1, 0), to: v3(1, 1.2, 1) }];
    expect(soundCue(shot(2, 120, nearMiss), listener, behindCover)?.kind).toBe('shot');
    expect(soundCue(shot(2, 90, [{ from: v3(90, 1, 0), to: v3(1, 1.2, 9) }]), listener, behindCover)).toBeNull();
  });
});

describe('building helpers', () => {
  it('chooses a symbol for a failed placement', () => {
    expect(reasonSymbol('Not enough salvage')).toBe('salvage');
    expect(reasonSymbol('Too far away')).toBe('range');
    expect(reasonSymbol('Needs support')).toBe('support');
    expect(reasonSymbol('Space is occupied')).toBe('blocked');
    expect(reasonSymbol('Building disabled here')).toBe('locked');
    expect(reasonSymbol('Protected tower base')).toBe('locked');
    expect(reasonSymbol('Too high')).toBe('height');
    expect(reasonSymbol('Someone is there')).toBe('blocked');
    expect(reasonSymbol('Unsupported pattern')).toBe('generic');
    expect(reasonSymbol('???')).toBe('generic');
  });

  it('lays edit tiles out as the viewer sees them', () => {
    const wall = editGridOrder('wall', 0, false);
    expect(wall).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(editGridOrder('wall', 0, true).slice(0, 3)).toEqual([2, 1, 0]);
    expect(editGridOrder('floor', 0, false)).toEqual([0, 1, 2, 3]);
    expect(editGridOrder('floor', 2, false)).toEqual([3, 2, 1, 0]);
    for (const f of [0, 1, 2, 3] as const) expect([...editGridOrder('roof', f, false)].sort()).toEqual([0, 1, 2, 3]);
    expect(editGridOrder('ramp', 0, false)).toEqual([0]);
  });
});

describe('combat and warnings', () => {
  it('converts spread to screen pixels', () => {
    expect(spreadPixels((37.5 * Math.PI) / 180, 75, 1000)).toBeCloseTo(500);
    expect(spreadPixels(0, 75, 1000)).toBe(0);
    expect(countdownFraction(1.5, 2)).toBeCloseTo(0.25);
    expect(countdownFraction(0, 0)).toBe(1);
  });

  it('points the shortest way out of a tower footprint', () => {
    const square = [
      { x: 0, z: 0 },
      { x: 10, z: 0 },
      { x: 10, z: 10 },
      { x: 0, z: 10 },
    ];
    const exit = footprintExit(8, 5, square)!;
    expect(exit.distance).toBeCloseTo(2);
    expect(exit.dx).toBeCloseTo(1);
    expect(exit.dz).toBeCloseTo(0);
    expect(footprintExit(0, 0, [])).toBeNull();
  });

  it('summarises each storm stage', () => {
    const base = { cycle: 2, timeLeft: 30 } as Parameters<typeof stormSummary>[0];
    for (const stage of ['loot', 'warn', 'close', 'final'] as const) expect(stormSummary({ ...base, stage }).time).toBe(30);
    expect(stormSummary({ ...base, stage: 'closed' }).time).toBeNull();
    expect(stormSummary({ ...base, stage: 'warn' }).title).toContain('2');
  });
});

describe('results', () => {
  const report = (extra: Partial<ResultsReport>): ResultsReport => ({
    mode: 'solo',
    victory: false,
    draw: false,
    placement: 5,
    total: 16,
    eliminations: 1,
    damage: 120,
    survival: 200,
    eliminatedBy: 'Vale',
    winnerName: null,
    canSpectate: true,
    ...extra,
  });

  it('distinguishes victory, placement and simultaneous elimination', () => {
    expect(resultsHeadline(report({ victory: true, placement: 1 })).tone).toBe('victory');
    expect(resultsHeadline(report({})).title).toBe('Placed 5th of 16');
    expect(resultsHeadline(report({})).sub).toContain('Vale');
    expect(resultsHeadline(report({ draw: true, placement: 1, eliminatedBy: null })).tone).toBe('draw');
    expect(resultsHeadline(report({ mode: 'drill' })).title).toBe('Defeat');
  });
});

describe('spatial focus', () => {
  // Two columns of two buttons above one wide button.
  const boxes: Box[] = [
    { x: 0, y: 0, w: 100, h: 40 },
    { x: 120, y: 0, w: 100, h: 40 },
    { x: 0, y: 60, w: 100, h: 40 },
    { x: 120, y: 60, w: 100, h: 40 },
    { x: 0, y: 120, w: 220, h: 40 },
  ];

  it('moves in all four directions', () => {
    expect(pickSpatial(boxes, 0, 'right')).toBe(1);
    expect(pickSpatial(boxes, 1, 'left')).toBe(0);
    expect(pickSpatial(boxes, 1, 'down')).toBe(3);
    expect(pickSpatial(boxes, 2, 'down')).toBe(4);
    expect(pickSpatial(boxes, 4, 'up')).toBeGreaterThanOrEqual(2);
    expect(pickSpatial(boxes, 0, 'left')).toBe(-1);
    expect(pickSpatial(boxes, -1, 'down')).toBe(0);
    expect(pickSpatial([], 0, 'down')).toBe(-1);
  });

  it('wraps vertically', () => {
    expect(wrapSpatial(boxes, 4, 'down')).toBe(0);
    expect(wrapSpatial(boxes, 1, 'up')).toBe(4);
    expect(wrapSpatial(boxes, 0, 'left')).toBe(-1);
  });
});

describe('setting widgets', () => {
  it('steps sliders on the grid and clamps', () => {
    expect(stepValue(1, 1, 0.05, 0.1, 5)).toBe(1.05);
    expect(stepValue(0.1, -1, 0.05, 0.1, 5)).toBe(0.1);
    expect(stepValue(200, 1, 10, 40, 500)).toBe(210);
    expect(stepValue(0.14, 1, 0.01, 0, 0.5)).toBe(0.15);
    expect(cycleValue([1, 2, 3], 3, 1)).toBe(1);
    expect(cycleValue([1, 2, 3], 1, -1)).toBe(3);
  });

  it('offers every user setting exactly once with defaults in range', () => {
    const d = defaultSettings();
    const keys = SETTINGS_TABS.flatMap((t) => t.groups.flatMap((g) => g.rows.map((r) => r.key)));
    expect(new Set(keys).size).toBe(keys.length);
    const expected = Object.keys(d).filter((k) => !(UNEDITED_KEYS as readonly string[]).includes(k));
    expect([...keys].sort()).toEqual(expected.sort());
    for (const tab of SETTINGS_TABS) {
      for (const row of tab.groups.flatMap((g) => g.rows)) {
        if (row.type === 'slider') {
          const v = d[row.key];
          expect(v).toBeGreaterThanOrEqual(row.min);
          expect(v).toBeLessThanOrEqual(row.max);
          // Extremes survive the loader's clamping, so the UI can never lose a value.
          for (const edge of [row.min, row.max]) expect(sanitizeSettings({ ...d, [row.key]: edge })[row.key]).toBe(edge);
        } else if (row.type === 'choice') {
          expect(row.options.map((o) => o.value)).toContain(d[row.key]);
          for (const o of row.options) expect(sanitizeSettings({ ...d, [row.key]: o.value })[row.key]).toBe(o.value);
        }
      }
    }
  });

  it('formats values and resets one tab only', () => {
    expect(formatNumber('multiplier', 1)).toBe('1.00×');
    expect(formatNumber('percent', 0.45)).toBe('45%');
    expect(formatNumber('curve', 1)).toBe('Linear');
    expect(formatNumber('degreesPerSecond', 200)).toBe('200°/s');
    const s: Settings = { ...defaultSettings(), fov: 90, effectsVolume: 0.1 };
    const display = SETTINGS_TABS.find((t) => t.id === 'display')!;
    resetTab(s, defaultSettings(), display);
    expect(s.fov).toBe(defaultSettings().fov);
    expect(s.effectsVolume).toBe(0.1);
  });

  it('previews dead zone and response curve', () => {
    expect(stickResponse(0.1, 0.12, 1.7)).toBe(0);
    expect(stickResponse(1, 0.12, 1.7)).toBeCloseTo(1);
    expect(stickResponse(0.56, 0.12, 1)).toBeCloseTo(0.5);
    expect(stickResponse(0.56, 0.12, 2)).toBeCloseTo(0.25);
  });
});

describe('text', () => {
  it('names every bindable action', () => {
    for (const context of BINDING_CONTEXTS) {
      for (const action of CONTEXT_ACTIONS[context]) {
        expect(actionName(action)).not.toBe(action);
        expect(shortActionName(action).length).toBeGreaterThan(0);
      }
    }
  });

  it('looks glyphs up in the table that owns the action', () => {
    expect(actionContext('wall')).toBe('build');
    expect(actionContext('editConfirm')).toBe('edit');
    expect(actionContext('dropItem')).toBe('inventory');
    expect(actionContext('uiAccept')).toBe('menu');
    expect(actionContext('jump')).toBe('combat');
  });

  it('describes items and causes of elimination', () => {
    expect(itemDetails({ kind: 'weapon', id: 'carbine', rarity: 1, mag: 10 }).join(' ')).toMatch(/\d/);
    expect(itemDetails({ kind: 'consumable', id: 'cell', count: 2 }).length).toBeGreaterThan(0);
    expect(causeText('weapon', 'longrifle').length).toBeGreaterThan(0);
    expect(causeText('storm', null).toLowerCase()).toContain('storm');
  });
});

describe('key hints', () => {
  const mapKeys = (input: InputSystem) => mapHints(input.device(), (a, c) => glyphFor(input, a, c)).flatMap(([keys]) => keys);

  it('shows every map control on both devices, following remaps', () => {
    expect(mapKeys(inputOn('kbm'))).toEqual(['↑', '↓', '←', '→', 'Enter', 'MMB', 'Q', 'E', 'M']);
    expect(mapKeys(inputOn('kbm', { ...defaultSettings(), keyBindings: { 'combat.map': ['KeyN'] } }))).toContain('N');
    expect(mapKeys(inputOn('gamepad'))).toEqual(['↑', '←', '✕', '□', 'L1', 'R1', '○']);
  });

  it('says how to choose a piece when pieces have no buttons of their own', () => {
    const settings = defaultSettings();
    const labels = (input: InputSystem) => buildHints('build', input, settings).map(([, text]) => text);
    const alternate = inputOn('gamepad', { ...settings, controllerLayout: 'alternate' });
    expect(buildHints('build', alternate, settings)[0]).toEqual([['L1', 'R1'], 'Choose piece']);
    expect(labels(inputOn('gamepad'))).not.toContain('Choose piece');
    expect(labels(inputOn('kbm'))).not.toContain('Choose piece');
  });

  it('says which pad prompts need the button held', () => {
    const settings = defaultSettings();
    const edit = (input: InputSystem) => buildHints('build', input, settings).map(([, text]) => text).find((t) => t.startsWith('Edit'));
    expect(edit(inputOn('gamepad'))).toBe('Edit (hold)');
    expect(edit(inputOn('gamepad', { ...settings, controllerLayout: 'alternate' }))).toBe('Edit');
    expect(edit(inputOn('kbm'))).toBe('Edit');
    expect(inputOn('gamepad').needsHold('edit', 'combat')).toBe(true);
    expect(inputOn('gamepad').needsHold('buildToggle', 'combat')).toBe(false);
  });

  it('shows the placing click on keyboard unless quick build places on the key', () => {
    const settings = defaultSettings();
    expect(objectiveActions(['buildToggle', 'wall'], 'kbm', settings)).toEqual(['buildToggle', 'wall', 'place']);
    expect(objectiveActions(['buildToggle', 'wall'], 'gamepad', settings)).toEqual(['buildToggle', 'wall']);
    expect(objectiveActions(['jump'], 'kbm', settings)).toEqual(['jump']);
    settings.quickBuild.kbm = true;
    expect(objectiveActions(['buildToggle', 'ramp'], 'kbm', settings)).toEqual(['buildToggle', 'ramp']);
  });

  it('writes practice hints for the mode the player is in, on every layout', () => {
    const settings = defaultSettings();
    const shown = (input: InputSystem, device: 'kbm' | 'gamepad', building: boolean, ...actions: InputAction[]) =>
      objectiveActions(actions, device, settings, building, (a) => input.glyph(a) !== '');
    const pad = inputOn('gamepad');
    const kbm = inputOn('kbm');
    // In Build the toggle would only leave it again.
    expect(shown(pad, 'gamepad', true, 'buildToggle', 'wall')).toEqual(['wall']);
    // There the bumpers pick pieces: a pad leaves first, a slot key leaves by itself.
    expect(shown(pad, 'gamepad', true, 'slot2', 'nextSlot')).toEqual(['buildToggle', 'nextSlot']);
    expect(shown(kbm, 'kbm', true, 'slot2', 'nextSlot')).toEqual(['slot2']);
    expect(shown(pad, 'gamepad', false, 'slot2', 'nextSlot')).toEqual(['slot2', 'nextSlot']);
    expect(shown(pad, 'gamepad', true, 'aim', 'fire')).toEqual(['buildToggle', 'aim', 'fire']);
    expect(shown(kbm, 'kbm', true, 'melee')).toEqual(['buildToggle', 'melee']);
    expect(shown(pad, 'gamepad', true, 'edit', 'editSelect', 'editConfirm')).toEqual(['edit', 'editSelect', 'editConfirm']);
    // With no control per piece, the pieces are cycled and then placed.
    const alternate = inputOn('gamepad', { ...settings, controllerLayout: 'alternate' });
    expect(shown(alternate, 'gamepad', false, 'buildToggle', 'wall')).toEqual(['buildToggle', 'prevSlot', 'nextSlot', 'place']);
    expect(shown(alternate, 'gamepad', true, 'buildToggle', 'ramp')).toEqual(['prevSlot', 'nextSlot', 'place']);
    for (const a of shown(alternate, 'gamepad', true, 'buildToggle', 'ramp')) expect(glyphFor(alternate, a)).not.toBe('');
  });

  it('mentions release only for a device that confirms edits on release', () => {
    const settings = defaultSettings();
    const confirm = (device: 'kbm' | 'gamepad') => buildHints('edit', inputOn(device), settings)[1]![1];
    expect([confirm('kbm'), confirm('gamepad')]).toEqual(['Confirm', 'Confirm']);
    settings.confirmOnRelease.gamepad = true;
    expect([confirm('kbm'), confirm('gamepad')]).toEqual(['Confirm', 'Confirm (or release)']);
  });

  it('never borrows the combat button for the pickup prompt in Build', () => {
    const pad = inputOn('gamepad');
    expect(interactControl('combat', pad)).toEqual({ key: '□', blocked: null });
    // Square repairs in Build, so it must not be offered there.
    expect(interactControl('build', pad)).toEqual({ key: '', blocked: 'Leave Build (○) first' });
    expect(interactControl('build', inputOn('kbm'))).toEqual({ key: 'E', blocked: null });
  });
});

/** Just enough of an element for h(), button() and FocusNav (no layout or selectors). */
class FakeElement {
  readonly children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  readonly dataset: Record<string, string> = {};
  readonly style = { setProperty: () => {} };
  className = '';
  textContent = '';
  disabled = false;
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, ((e: unknown) => void)[]>();
  readonly classList = {
    contains: (c: string): boolean => this.className.split(' ').includes(c),
    add: (c: string) => this.classList.toggle(c, true),
    remove: (c: string) => this.classList.toggle(c, false),
    toggle: (c: string, on = !this.classList.contains(c)) => {
      this.className = [...this.className.split(' ').filter((x) => x && x !== c), ...(on ? [c] : [])].join(' ');
    },
  };
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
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
  append(...nodes: (FakeElement | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') continue;
      n.parentElement = this;
      this.children.push(n);
    }
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }
  addEventListener(type: string, fn: (e: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  dispatchEvent(e: { type: string }): void {
    for (const fn of this.listeners.get(e.type) ?? []) fn(e);
  }
  click(): void {
    this.dispatchEvent({ type: 'click' });
  }
  /** Depth-first descendants carrying an attribute, for '[name]' selectors. */
  querySelectorAll(selector: string): FakeElement[] {
    const name = selector.slice(1, -1);
    return this.children.flatMap((c) => [...(c.hasAttribute(name) ? [c] : []), ...c.querySelectorAll(selector)]);
  }
  closest(selector: string): FakeElement | null {
    return this.hasAttribute(selector.slice(1, -1)) ? this : (this.parentElement?.closest(selector) ?? null);
  }
  contains(node: FakeElement | null): boolean {
    return !!node && (node === this || this.contains(node.parentElement));
  }
  getClientRects(): FakeElement[] {
    return [this];
  }
  scrollIntoView(): void {}
}

const stubDocument = (): void => {
  const create = () => new FakeElement();
  vi.stubGlobal('document', { createElement: create, createElementNS: create });
};

describe('controls tab', () => {
  beforeEach(() => {
    stubDocument();
    vi.stubGlobal('window', new FakeTarget()); // the diagram lights keys while it is shown
  });
  afterEach(() => void vi.unstubAllGlobals());

  it('adds a control beside the current one, where Rebind replaces it', () => {
    const settings = defaultSettings();
    const keys = new FakeTarget();
    const input = createInputSystem(keys, settings, {
      getGamepads: () => [],
      document: new FakeDocument(),
      storage: { getItem: () => null, setItem: () => {} },
    });
    const env = {
      input,
      nav: new FocusNav(),
      settings: () => settings,
      commitSettings: () => {},
      callbacks: { sound: () => {} },
    } as unknown as UiEnv;
    const screen = new SettingsScreen(env);
    screen.show();
    const bind = (label: string, code: string) => {
      const buttons = (screen.el as unknown as FakeElement).querySelectorAll('[aria-label]');
      buttons.find((b) => b.getAttribute('aria-label') === label)!.click();
      keys.dispatch('keydown', { code, repeat: false });
    };

    bind('Add another control for Crouch / slide', 'ControlLeft');
    expect(settings.keyBindings['combat.crouch']).toEqual(['KeyC', 'ControlLeft']);
    bind('Rebind Crouch / slide', 'KeyZ');
    expect(settings.keyBindings['combat.crouch']).toEqual(['KeyZ']);
    screen.hide();
  });
});

describe('results screen', () => {
  beforeEach(stubDocument);
  afterEach(() => void vi.unstubAllGlobals());

  it('re-letters the restart button when the device changes, without replacing it', () => {
    const target = new FakeTarget();
    const input = createInputSystem(target, defaultSettings(), {
      getGamepads: () => [],
      document: new FakeDocument(),
      storage: { getItem: () => null, setItem: () => {} },
    });
    const screen = new ResultsScreen({ input, nav: new FocusNav(), callbacks: {} } as unknown as UiEnv);
    screen.render({ mode: 'solo', victory: false, draw: false, placement: 5, total: 16, eliminations: 1, damage: 120, survival: 200, eliminatedBy: 'Vale', winnerName: null, canSpectate: false }, null);
    const primary = screen.defaultFocus() as unknown as FakeElement;
    const legend = () => primary.children.find((c) => c.classList.contains('sb-glyph'))!;
    expect(legend().textContent).toBe(glyphFor(input, 'restart'));
    expect(legend().hasAttribute('hidden')).toBe(false);

    // A tap must land on the same button, so only its legend changes.
    target.dispatch('touchstart', { changedTouches: [] });
    screen.show();
    expect(screen.defaultFocus()).toBe(primary);
    expect(legend().hasAttribute('hidden')).toBe(true);
  });
});

describe('hotbar', () => {
  beforeEach(stubDocument);
  afterEach(() => void vi.unstubAllGlobals());

  it('offers the pick and item buttons only while they swing and use', () => {
    const hotbar = new Hotbar();
    const input = inputOn('gamepad');
    const frame = (mode: 'combat' | 'build') =>
      ({
        viewer: { id: 0, mode, melee: { swing: Infinity }, inventory: { slots: [{ kind: 'consumable', id: 'mend', count: 2 }], active: 0 } },
        ctx: { input },
        self: true,
        time: 0,
      }) as unknown as Frame;
    const find = (el: FakeElement, cls: string): FakeElement | undefined => (el.classList.contains(cls) ? el : el.children.map((c) => find(c, cls)).find(Boolean));
    const root = hotbar.el as unknown as FakeElement;
    const keys = () => ['sb-pick', 'sb-item-info'].map((cls) => find(find(root, cls)!, 'sb-glyph')!);

    hotbar.update(frame('combat'), null, null);
    expect(keys().map((k) => k.hasAttribute('hidden'))).toEqual([false, false]);
    // Triangle rotates and R2 places in Build.
    hotbar.update(frame('build'), null, null);
    expect(keys().map((k) => k.hasAttribute('hidden'))).toEqual([true, true]);
  });
});

describe('overlays', () => {
  beforeEach(stubDocument);
  afterEach(() => void vi.unstubAllGlobals());

  it('lets Cross or Space swap slots and press the focused button', () => {
    const input = inputOn('gamepad');
    const nav = new FocusNav();
    const sounds: string[] = [];
    let closed = 0;
    const env = { nav, input, callbacks: { sound: (name: string) => sounds.push(name) } } as unknown as UiEnv;
    const inventory = new InventoryOverlay(env, () => closed++);
    const frame = {
      viewer: {
        inventory: {
          slots: [{ kind: 'weapon', id: 'carbine', rarity: 0, mag: 10 }, null, { kind: 'consumable', id: 'mend', count: 2 }, null, null],
          active: 0,
          ammo: { light: 0, shells: 0, rifle: 0 },
          salvage: 0,
        },
      },
      sim: { ruleset: 'build' },
      ctx: { input },
    } as unknown as Frame;
    show(inventory.el, true);
    inventory.open(frame);
    // Close, the five slots, then Move, Split and Drop.
    const [close, ...rest] = (inventory.el as unknown as FakeElement).querySelectorAll('[data-nav]') as unknown as HTMLElement[];
    const [first, empty, third, , , move] = rest;
    const focus = (on: HTMLElement) => {
      nav.set(on, false);
      inventory.update(frame); // runs every frame in the game
    };
    const cross = (on: HTMLElement) => {
      focus(on);
      inventory.navigate({ type: 'moveItem', device: 'gamepad' });
      inventory.update(frame);
    };

    cross(first!);
    expect(first!.classList.contains('is-moving')).toBe(true);
    cross(third!);
    expect(inventory.takeOps()).toEqual([{ op: 'swap', a: 0, b: 2 }]);
    cross(third!);
    cross(third!); // the same slot again puts it back
    cross(empty!);
    expect(inventory.takeOps()).toEqual([]);
    expect(sounds).toEqual(['error']);

    focus(third!); // passing over a slot selects it
    cross(move!);
    expect(third!.classList.contains('is-moving')).toBe(true);
    cross(move!);
    expect(third!.classList.contains('is-moving')).toBe(false);
    cross(close!);
    expect(closed).toBe(1);
    expect(inventory.takeOps()).toEqual([]);
  });

  it('keeps the tower and storm warnings up over the map and inventory', () => {
    const f = {
      viewer: { alive: true, pos: v3(), move: 'ground' },
      overlay: 'inventory',
      self: false,
      time: 0,
      ctx: { viewYaw: 0, mode: { banner: null }, input: inputOn('kbm') },
      sim: {
        env: { fallWarning: () => ({ tower: 0, direction: 0, timeLeft: 2 }), braceInfo: () => null },
        storm: {
          state: { stage: 'close', cycle: 1, timeLeft: 5, dps: 2, next: null },
          directionToSafety: () => ({ distance: 30, yaw: 0 }),
          isOutside: () => true,
        },
      },
    } as unknown as Frame;
    const prompts = new Prompts();
    const storm = new StormPanel();
    prompts.update(f);
    storm.update(f);
    expect(prompts.tower.hasAttribute('hidden')).toBe(false);
    expect(storm.warning.hasAttribute('hidden')).toBe(false);
  });
});
