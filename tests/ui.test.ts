/** Pure UI logic (no DOM): formatting, directions, cues, navigation, settings data. */
import { describe, expect, it } from 'vitest';
import { defaultSettings, sanitizeSettings, type Settings } from '../src/app/settings';
import { BINDING_CONTEXTS, CONTEXT_ACTIONS } from '../src/input/bindings';
import { v3 } from '../src/shared/math';
import type { GameEvent } from '../src/sim/events';
import { HEARING } from '../src/sim/tuning';
import {
  actionContext,
  cardinal,
  countdownFraction,
  cycleValue,
  editGridOrder,
  facingQuadrant,
  footprintExit,
  formatClock,
  formatTime,
  headingDeg,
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
import { stickResponse } from '../src/ui/settings/sticks';
import { actionName, causeText, itemDetails, shortActionName } from '../src/ui/text';
import type { ResultsReport } from '../src/ui/types';

describe('formatting', () => {
  it('rounds countdowns up and elapsed time down', () => {
    expect(formatClock(0.2)).toBe('0:01');
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(-3)).toBe('0:00');
    expect(formatClock(60)).toBe('1:00');
    expect(formatTime(59.9)).toBe('0:59');
    expect(formatTime(125)).toBe('2:05');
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
  const shot = (actor: number, x: number): GameEvent => ({ type: 'shot', actor, weapon: 'carbine', pos: v3(x, 0, 0), tracers: [], blocked: false });

  it('uses the ranges bots hear and ignores your own noise', () => {
    const near = soundCue(shot(2, 30), 0, v3());
    expect(near?.kind).toBe('shot');
    expect(near?.range).toBe(HEARING.gunshot);
    expect(near!.strength).toBeGreaterThan(0.2);
    expect(soundCue(shot(0, 30), 0, v3())).toBeNull();
    expect(soundCue(shot(2, HEARING.gunshot + 1), 0, v3())).toBeNull();
  });

  it('covers footsteps by gait and ignores silent events', () => {
    const step = (kind: 'walk' | 'sprint', x: number): GameEvent => ({ type: 'footstep', actor: 3, kind, pos: v3(x, 0, 0), surface: 'grass' });
    const between = (HEARING.footstepWalk + HEARING.footstepSprint) / 2;
    expect(soundCue(step('walk', between), 0, v3())).toBeNull();
    expect(soundCue(step('sprint', between), 0, v3())?.kind).toBe('step');
    expect(soundCue({ type: 'notice', actor: 0, text: 'hi' }, 1, v3())).toBeNull();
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
