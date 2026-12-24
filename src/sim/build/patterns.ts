/**
 * Edit patterns. A pattern is a bitmask of removed tiles, bit = row * cols + col.
 * Walls are 3x3 with row 0 at the top and col 0 at the low-coordinate end of the
 * edge. Floors and roofs are 2x2 quadrants (bit = qz * 2 + qx, world axes).
 * Ramps have a single tile: removing it reverses the ascent.
 */
import type { PieceType } from '../types';

export const TILE_GRID: Record<PieceType, { cols: number; rows: number }> = {
  wall: { cols: 3, rows: 3 },
  floor: { cols: 2, rows: 2 },
  ramp: { cols: 1, rows: 1 },
  roof: { cols: 2, rows: 2 },
};

/** Number of selectable tiles on a piece of this type. */
export function tilesFor(type: PieceType): number {
  const g = TILE_GRID[type];
  return g.cols * g.rows;
}

const mask = (...tiles: number[]): number => tiles.reduce((m, t) => m | (1 << t), 0);

const WINDOWS = [mask(4), mask(3), mask(5), mask(3, 4), mask(4, 5), mask(3, 5), mask(3, 4, 5)];
const FIRING_PORTS = [mask(4), mask(3), mask(5), mask(3, 5)];
/** Door opening by column: left, middle, right. */
const DOORS = [mask(3, 6), mask(4, 7), mask(5, 8)];
const PASSAGES = [mask(3, 4, 6, 7), mask(4, 5, 7, 8), mask(3, 4, 5, 6, 7, 8)];
/** Half wall (top row removed) and low wall (top two rows removed). */
const TRIMS = [mask(0, 1, 2), mask(0, 1, 2, 3, 4, 5)];

const QUADRANTS = [0, mask(0), mask(1), mask(2), mask(3), mask(0, 1), mask(2, 3), mask(0, 2), mask(1, 3)];

const ALLOWED: Record<PieceType, ReadonlySet<number>> = {
  wall: new Set([0, ...WINDOWS, ...DOORS, ...PASSAGES, ...TRIMS]),
  floor: new Set(QUADRANTS),
  roof: new Set(QUADRANTS),
  ramp: new Set([0, 1]),
};

export function isAllowedPattern(type: PieceType, removed: number): boolean {
  return ALLOWED[type].has(removed);
}

/** Whether a wall with this pattern carries an openable door. */
export function isDoorPattern(removed: number): boolean {
  return DOORS.includes(removed);
}

/** Column (0..2) of a door pattern's opening, or -1. */
export function doorColumn(removed: number): number {
  return DOORS.indexOf(removed);
}

/** Wall openings at waist height only. */
export function isWindowPattern(removed: number): boolean {
  return WINDOWS.includes(removed);
}

/**
 * Windows with no two neighbouring panels open are firing ports: too narrow to
 * get through, so their sills cannot be vaulted. Wider windows can be.
 */
export function isFiringPort(removed: number): boolean {
  return FIRING_PORTS.includes(removed);
}

/** What a piece becomes once this selection is confirmed. */
export function patternName(type: PieceType, removed: number): string {
  if (!removed) return type === 'ramp' ? 'Ramp as built' : `Full ${type}`;
  if (type === 'ramp') return 'Ramp reversed';
  if (type === 'floor') return 'Floor opening';
  if (type === 'roof') return 'Roof opening';
  if (DOORS.includes(removed)) return 'Door';
  if (PASSAGES.includes(removed)) return 'Passage';
  if (FIRING_PORTS.includes(removed)) return 'Firing port';
  if (WINDOWS.includes(removed)) return 'Wide window';
  return removed === TRIMS[0] ? 'Half wall' : 'Low wall';
}
