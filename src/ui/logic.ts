/**
 * Pure UI logic: geometry, formatting and derived HUD facts. No DOM access, so
 * it runs under Node for tests/ui.test.ts.
 */
import type { BindingContext, InputAction } from '../input/types';
import { clamp, dist, wrapAngle, yawFromDir, type Vec3 } from '../shared/math';
import { TILE_GRID } from '../sim/build/patterns';
import type { GameEvent, FootstepKind } from '../sim/events';
import { HEARING } from '../sim/tuning';
import type { PieceType, StormState } from '../sim/types';
import type { ResultsReport } from './types';

export interface XZ {
  x: number;
  z: number;
}

// ---------------------------------------------------------------- formatting

function clockText(s: number): string {
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Countdown text: rounds up so a timer never shows 0:00 while time remains. */
export function formatClock(seconds: number): string {
  return clockText(Math.max(0, Math.ceil(seconds - 1e-6)));
}

/** Elapsed time text (rounds down). */
export function formatTime(seconds: number): string {
  return clockText(Math.max(0, Math.floor(seconds)));
}

export function ordinal(n: number): string {
  const v = n % 100;
  const suffix = v >= 11 && v <= 13 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
  return `${n}${suffix}`;
}

// ---------------------------------------------------------------- directions

/** Compass bearing in degrees (0 = north, 90 = east) for a view yaw. */
export function headingDeg(yaw: number): number {
  const d = (-yaw * 180) / Math.PI;
  return ((d % 360) + 360) % 360;
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export function cardinal(deg: number): string {
  return CARDINALS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;
}

/** Screen angle of a target: radians clockwise from "straight ahead", in (-PI, PI]. */
export function relativeAngle(viewYaw: number, from: XZ, to: XZ): number {
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  if (Math.hypot(dx, dz) < 1e-6) return 0;
  return wrapAngle(viewYaw - yawFromDir(dx, dz));
}

/** Snaps an angle to the centre of one of `sectors` equal sectors (coarse cues only). */
export function sectorAngle(angle: number, sectors = 16): number {
  const step = (Math.PI * 2) / sectors;
  return wrapAngle(Math.round(wrapAngle(angle) / step) * step);
}

// ---------------------------------------------------------------- hearing cues

export type CueKind = 'shot' | 'step' | 'break' | 'tower';

export interface SoundCue {
  kind: CueKind;
  pos: Vec3;
  range: number;
  distance: number;
  /** 0.2 (edge of hearing) .. 1 (right beside you). */
  strength: number;
}

const FOOTSTEP_RANGE: Record<FootstepKind, number> = {
  walk: HEARING.footstepWalk,
  run: HEARING.footstepRun,
  sprint: HEARING.footstepSprint,
  crouch: HEARING.footstepCrouch,
};

function cueRange(e: GameEvent): { kind: CueKind; range: number; source: number | null; pos: Vec3 } | null {
  switch (e.type) {
    case 'shot':
      return { kind: 'shot', range: e.weapon === 'longrifle' ? HEARING.longshot : HEARING.gunshot, source: e.actor, pos: e.pos };
    case 'footstep':
      return { kind: 'step', range: FOOTSTEP_RANGE[e.kind], source: e.actor, pos: e.pos };
    case 'land':
      return { kind: 'step', range: HEARING.land, source: e.actor, pos: e.pos };
    case 'slide':
      return { kind: 'step', range: HEARING.slide, source: e.actor, pos: e.pos };
    case 'mantle':
      return { kind: 'step', range: HEARING.mantle, source: e.actor, pos: e.pos };
    case 'swim':
    case 'splash':
      return { kind: 'step', range: HEARING.swim, source: e.actor, pos: e.pos };
    case 'pieceDestroyed':
    case 'destructibleDestroyed':
      return { kind: 'break', range: HEARING.structureBreak, source: e.by, pos: e.pos };
    case 'towerWarning':
      return { kind: 'tower', range: HEARING.towerWarning, source: e.by, pos: e.pos };
    case 'towerFallen':
      return { kind: 'tower', range: HEARING.towerFall, source: null, pos: e.pos };
    default:
      return null;
  }
}

/**
 * The directional indicator an event produces for `viewer` standing at `at`, or
 * null. Uses exactly the ranges bots hear; the viewer's own noise is ignored.
 */
export function soundCue(e: GameEvent, viewer: number, at: Vec3): SoundCue | null {
  const c = cueRange(e);
  if (!c || c.source === viewer) return null;
  const d = dist(c.pos, at);
  if (d > c.range) return null;
  return { kind: c.kind, pos: c.pos, range: c.range, distance: d, strength: clamp(1 - d / c.range, 0.2, 1) };
}

// ---------------------------------------------------------------- building

export type ReasonSymbol = 'salvage' | 'range' | 'blocked' | 'support' | 'locked' | 'height' | 'generic';

/** Picks the symbol shown beside a placement failure reason. */
export function reasonSymbol(reason: string): ReasonSymbol {
  const r = reason.toLowerCase();
  if (/salvage|resource|material|afford/.test(r)) return 'salvage';
  if (/reach|too far|range|distance/.test(r)) return 'range';
  if (/protect|not allowed|no build|disabled|zero|restricted|tower|not your/.test(r)) return 'locked';
  if (/pattern/.test(r)) return 'generic';
  if (/support|floating|anchor|collaps/.test(r)) return 'support';
  if (/high|height|tall|below|underwater|water/.test(r)) return 'height';
  if (/block|occup|overlap|already|inside|player|someone|obstruct|collid|solid|exists|in the way/.test(r)) return 'blocked';
  return 'generic';
}

/**
 * Tile bits of an edit pattern in the order the viewer sees them (row by row,
 * top-left first). Walls mirror when seen from the far side; floors and roofs
 * turn with the viewer's compass facing (0 = north, 1 = east, ...).
 */
export function editGridOrder(type: PieceType, facing: 0 | 1 | 2 | 3, mirrored: boolean): number[] {
  const { cols, rows } = TILE_GRID[type];
  const out: number[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (type === 'wall') out.push(r * cols + (mirrored ? cols - 1 - c : c));
      else if (cols === 2) {
        // Quadrant bits are qz * 2 + qx in world axes.
        const [qx, qz] = facing === 0 ? [c, r] : facing === 1 ? [1 - r, c] : facing === 2 ? [1 - c, 1 - r] : [r, 1 - c];
        out.push(qz * 2 + qx);
      } else out.push(0);
    }
  }
  return out;
}

/** Compass quadrant (0 north, 1 east, 2 south, 3 west) a yaw is facing. */
export function facingQuadrant(yaw: number): 0 | 1 | 2 | 3 {
  return (Math.round(headingDeg(yaw) / 90) % 4) as 0 | 1 | 2 | 3;
}

// ---------------------------------------------------------------- combat HUD

/** Pixel radius on screen of a cone half-angle (radians) for a vertical field of view. */
export function spreadPixels(spreadRad: number, vfovDeg: number, viewportHeight: number): number {
  return (Math.tan(spreadRad) / Math.tan((vfovDeg * Math.PI) / 360)) * (viewportHeight / 2);
}

/** 0..1 progress of a timer counting down from `duration`. */
export function countdownFraction(remaining: number, duration: number): number {
  return duration > 0 ? clamp(1 - remaining / duration, 0, 1) : 1;
}

// ---------------------------------------------------------------- warnings

/** Shortest way out of a ground polygon from (x, z). */
export function footprintExit(x: number, z: number, polygon: readonly XZ[]): { dx: number; dz: number; distance: number } | null {
  let best = Infinity;
  let bx = 0;
  let bz = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const l2 = ex * ex + ez * ez;
    const t = l2 > 0 ? clamp(((x - a.x) * ex + (z - a.z) * ez) / l2, 0, 1) : 0;
    const px = a.x + ex * t;
    const pz = a.z + ez * t;
    const d = Math.hypot(px - x, pz - z);
    if (d < best) {
      best = d;
      bx = px;
      bz = pz;
    }
  }
  if (!Number.isFinite(best)) return null;
  return best > 1e-6 ? { dx: (bx - x) / best, dz: (bz - z) / best, distance: best } : { dx: 0, dz: 0, distance: 0 };
}

export interface StormSummary {
  title: string;
  timerLabel: string;
  time: number | null;
}

export function stormSummary(s: StormState): StormSummary {
  switch (s.stage) {
    case 'loot':
      return { title: 'Looting window', timerLabel: 'Storm forms in', time: s.timeLeft };
    case 'warn':
      return { title: `Storm phase ${s.cycle}`, timerLabel: 'Zone shrinks in', time: s.timeLeft };
    case 'close':
      return { title: `Storm phase ${s.cycle}`, timerLabel: 'Shrinking', time: s.timeLeft };
    case 'final':
      return { title: 'Final squeeze', timerLabel: 'Closing', time: s.timeLeft };
    case 'closed':
      return { title: 'Storm closed', timerLabel: 'No safe ground', time: null };
  }
}

// ---------------------------------------------------------------- results

export interface Headline {
  title: string;
  sub: string;
  tone: 'victory' | 'defeat' | 'draw';
}

export function resultsHeadline(r: ResultsReport): Headline {
  if (r.draw && r.placement <= 1) {
    return { title: 'Draw', sub: 'The last contestants went down on the same instant.', tone: 'draw' };
  }
  if (r.victory) {
    return {
      title: 'Victory',
      sub: r.mode === 'drill' ? 'You won the duel.' : 'Last one standing on the island.',
      tone: 'victory',
    };
  }
  const by = r.eliminatedBy ? `Eliminated by ${r.eliminatedBy}` : '';
  const end = r.draw ? 'the match ended in a draw' : r.winnerName ? `${r.winnerName} won the match` : '';
  const sub = [by, end].filter(Boolean).join(' · ') || 'Match over';
  return { title: r.mode === 'drill' ? 'Defeat' : `Placed ${ordinal(r.placement)} of ${r.total}`, sub, tone: 'defeat' };
}

// ---------------------------------------------------------------- navigation

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Dir = 'up' | 'down' | 'left' | 'right';

/**
 * Spatial focus movement: the best box from `from` in `dir`, or -1. Left/right
 * only move within the current row.
 */
export function pickSpatial(boxes: readonly Box[], from: number, dir: Dir): number {
  const a = boxes[from];
  if (!a) return boxes.length ? 0 : -1;
  const vertical = dir === 'up' || dir === 'down';
  const sign = dir === 'down' || dir === 'right' ? 1 : -1;
  const acx = a.x + a.w / 2;
  const acy = a.y + a.h / 2;
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    if (i === from) return;
    const bcx = b.x + b.w / 2;
    const bcy = b.y + b.h / 2;
    const along = sign * (vertical ? bcy - acy : bcx - acx);
    if (along <= 1) return;
    const gap = vertical
      ? Math.max(0, sign > 0 ? b.y - (a.y + a.h) : a.y - (b.y + b.h))
      : Math.max(0, sign > 0 ? b.x - (a.x + a.w) : a.x - (b.x + b.w));
    const offAxis = vertical
      ? Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w))
      : Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
    // Sideways moves stay on the row; vertical moves must not be mostly sideways.
    if (!vertical && offAxis > Math.max(4, a.h * 0.5)) return;
    if (vertical && sign * (bcy - acy) < Math.min(a.h, b.h) * 0.35) return;
    const centreOff = Math.abs(vertical ? bcx - acx : bcy - acy);
    const score = gap + along * 0.15 + offAxis * 2.5 + centreOff * 0.12;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

/** Wraps vertical movement: the far end in the opposite direction, nearest column first. */
export function wrapSpatial(boxes: readonly Box[], from: number, dir: Dir): number {
  const a = boxes[from];
  if (!a || (dir !== 'up' && dir !== 'down')) return -1;
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    if (i === from) return;
    const y = dir === 'down' ? b.y : -b.y - b.h;
    const score = y + Math.abs(b.x + b.w / 2 - (a.x + a.w / 2)) * 0.5;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

// ---------------------------------------------------------------- settings widgets

/** One step of a slider, snapped to the step grid and clamped. */
export function stepValue(value: number, dir: 1 | -1, step: number, min: number, max: number): number {
  const decimals = (String(step).split('.')[1] ?? '').length;
  const snapped = Math.round(value / step + dir) * step;
  return Number(clamp(snapped, min, max).toFixed(decimals));
}

export function cycleValue<T>(options: readonly T[], current: T, dir: 1 | -1): T {
  const i = options.indexOf(current);
  return options[(Math.max(0, i) + dir + options.length) % options.length]!;
}

// ---------------------------------------------------------------- bindings

const BUILD_ACTIONS: readonly InputAction[] = ['wall', 'floor', 'ramp', 'roof', 'place', 'rotate', 'repair', 'dismantle', 'edit'];
const EDIT_ACTIONS: readonly InputAction[] = ['editSelect', 'editConfirm', 'editReset', 'editCancel'];
const INVENTORY_ACTIONS: readonly InputAction[] = ['dropItem', 'splitStack', 'moveItem'];

/** The binding table that owns an action, for glyph lookups. */
export function actionContext(action: InputAction): BindingContext {
  if (BUILD_ACTIONS.includes(action)) return 'build';
  if (EDIT_ACTIONS.includes(action)) return 'edit';
  if (INVENTORY_ACTIONS.includes(action)) return 'inventory';
  if (action.startsWith('ui')) return 'menu';
  return 'combat';
}
