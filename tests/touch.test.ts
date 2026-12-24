import { describe, expect, it } from 'vitest';
import { liveKeys, bindingKey, CONTEXT_ACTIONS } from '../src/input/bindings';
import type { InputAction, InputContext } from '../src/input/types';
import {
  controlsInMode,
  placeControl,
  TOUCH_CONTROLS,
  TOUCH_IDS,
  toPlacement,
  visibleControls,
  type TouchArea,
  type TouchId,
  type TouchSituation,
} from '../src/ui/touch/layout';

const base: TouchSituation = {
  spectating: false,
  alive: true,
  mode: 'combat',
  move: 'ground',
  ruleset: 'build',
  item: 'weapon',
  interaction: false,
  canDrop: false,
  canEdit: false,
};
const see = (over: Partial<TouchSituation>) => new Set(visibleControls({ ...base, ...over }));

/** Whether the input layer accepts an action while `ctx` owns it. */
function accepted(action: InputAction, ctx: InputContext): boolean {
  if (ctx === 'spectate') return liveKeys(ctx, 'gamepad').some((k) => k.endsWith(`.${action}`));
  const context = ctx === 'transport' ? 'combat' : (ctx as 'combat' | 'build' | 'edit');
  return CONTEXT_ACTIONS[context].includes(action) && liveKeys(ctx, 'gamepad').includes(bindingKey(context, action));
}

describe('touch controls offered', () => {
  const cases: [InputContext, Partial<TouchSituation>][] = [
    ['combat', { interaction: true, canEdit: true }],
    ['combat', { move: 'swim' }],
    ['build', { mode: 'build', interaction: true, canEdit: true }],
    ['edit', { mode: 'edit' }],
    ['transport', { move: 'transport', canDrop: true }],
    ['combat', { move: 'freefall' }],
    ['combat', { move: 'glide' }],
    ['spectate', { spectating: true }],
  ];

  it('only offers actions the input layer accepts in that context', () => {
    for (const [ctx, over] of cases) {
      for (const id of see(over)) if (id !== 'stick') expect(accepted(id, ctx), `${id} in ${ctx}`).toBe(true);
    }
  });

  it('follows the item, the ruleset and what is in reach', () => {
    expect(see({ item: 'empty' }).has('fire')).toBe(false);
    expect(see({ item: 'empty' }).has('melee')).toBe(true);
    expect(see({ item: 'consumable' }).has('fire')).toBe(true);
    expect(see({ item: 'consumable' }).has('aim')).toBe(false);
    expect(see({ item: 'consumable' }).has('reload')).toBe(false);
    expect(see({}).has('interact')).toBe(false);
    expect(see({ interaction: true }).has('interact')).toBe(true);
    expect(see({}).has('edit')).toBe(false);
    expect(see({ canEdit: true }).has('edit')).toBe(true);
    const zero = see({ ruleset: 'zero', canEdit: false });
    expect(zero.has('buildToggle')).toBe(false);
    expect(zero.has('edit')).toBe(false);
  });

  it('switches sets between combat, build and edit', () => {
    const build = see({ mode: 'build' });
    for (const id of ['place', 'wall', 'floor', 'ramp', 'roof', 'rotate', 'repair', 'dismantle', 'buildToggle'] as const) expect(build.has(id)).toBe(true);
    for (const id of ['fire', 'aim', 'reload', 'melee', 'prevSlot'] as const) expect(build.has(id)).toBe(false);
    const edit = see({ mode: 'edit' });
    expect([...edit].filter((id) => id.startsWith('edit'))).toEqual(['editSelect', 'editConfirm', 'editReset', 'editCancel']);
    expect(edit.has('map')).toBe(false);
    expect(edit.has('inventory')).toBe(false);
  });

  it('handles the drop, swimming, spectating and elimination', () => {
    expect([...see({ move: 'transport' })]).toEqual(['pause', 'map']);
    expect(see({ move: 'transport', canDrop: true }).has('jump')).toBe(true);
    expect([...see({ move: 'freefall' })]).toEqual(['stick', 'jump', 'pause', 'map']);
    expect([...see({ move: 'glide' })]).toEqual(['stick', 'pause', 'map']);
    const swim = see({ move: 'swim' });
    expect(swim.has('fire') || swim.has('melee') || swim.has('crouch')).toBe(false);
    expect(swim.has('jump')).toBe(true);
    expect([...see({ spectating: true })]).toEqual(['pause', 'map']);
    expect([...see({ alive: false })]).toEqual(['pause']);
  });

  it('can lay out every control in some layer of the editor', () => {
    const all = new Set((['combat', 'build', 'edit'] as const).flatMap(controlsInMode));
    expect(TOUCH_IDS.filter((id) => !all.has(id))).toEqual([]);
  });
});

const PHONES: [number, number, number][] = [
  [667, 375, 9.4],
  [844, 390, 9.75],
  [932, 430, 10.75],
  [1024, 768, 12],
];

function overlaps(area: TouchArea, ids: TouchId[]): string[] {
  const at = ids.map((id) => ({ id, ...placeControl(id, {}, area) }));
  const found: string[] = [];
  at.forEach((a, i) => {
    for (const b of at.slice(i + 1)) {
      const gap = Math.hypot(a.x - b.x, a.y - b.y) - (a.size + b.size) / 2;
      if (gap < 0) found.push(`${a.id}/${b.id} ${gap.toFixed(1)}`);
    }
  });
  return found;
}

describe('touch layout', () => {
  it('keeps every default control on screen and apart on phones and tablets', () => {
    for (const [width, height, unit] of PHONES) {
      const area = { width, height, unit };
      for (const id of TOUCH_IDS) {
        const p = placeControl(id, {}, area);
        expect(p.x - p.size / 2).toBeGreaterThanOrEqual(0);
        expect(p.x + p.size / 2).toBeLessThanOrEqual(width);
        expect(p.y - p.size / 2).toBeGreaterThanOrEqual(0);
        expect(p.y + p.size / 2).toBeLessThanOrEqual(height);
      }
      for (const mode of ['combat', 'build', 'edit'] as const) expect(overlaps(area, controlsInMode(mode)), `${width}x${height} ${mode}`).toEqual([]);
    }
  });

  it('uses the saved placement and size, kept on screen', () => {
    const area = { width: 844, height: 390, unit: 9.75 };
    const plain = placeControl('jump', {}, area);
    const saved = { jump: toPlacement(400, 100, 1.5, area) };
    const moved = placeControl('jump', saved, area);
    expect(moved.x).toBeCloseTo(400);
    expect(moved.y).toBeCloseTo(100);
    expect(moved.size).toBeCloseTo(plain.size * 1.5);
    const edge = placeControl('jump', { jump: { x: 1, y: 1, scale: 2 } }, area);
    expect(edge.x + edge.size / 2).toBeCloseTo(844);
    expect(edge.y + edge.size / 2).toBeCloseTo(390);
    expect(placeControl('pause', { pause: { x: 0.5, y: 0.5, scale: 0.5 } }, area).size).toBeGreaterThanOrEqual(32);
    expect(TOUCH_CONTROLS.fire.press).toBe('drag');
  });
});
