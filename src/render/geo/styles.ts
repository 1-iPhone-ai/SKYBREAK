/**
 * How each VisualKind looks: colours, surface pattern and small architectural
 * details. Details stay within a few centimetres of the collision shape so
 * what you see is what stops bullets.
 */
import { Color } from 'three';
import type { ColliderDef, VisualKind } from '../../sim/world/collider';
import { PALETTE, col } from '../palette';
import { GeoBuilder, hash3, type FaceStyle } from './builder';
import { addSolidLocal } from './solids';

/** Ids understood by the surface shader. */
export const PATTERN = {
  plain: 0,
  masonry: 1,
  planks: 2,
  corrugated: 3,
  copper: 4,
  solar: 5,
  concrete: 6,
  rock: 7,
  sandbag: 8,
  tiles: 9,
  composite: 10,
  deck: 11,
  plate: 12,
} as const;

interface KindStyle {
  side: Color;
  top: Color;
  pattern: number;
  topPattern?: number;
}

const k = (side: Color, pattern: number, top?: Color, topPattern?: number): KindStyle => ({
  side,
  top: top ?? side.clone().multiplyScalar(1.08),
  pattern,
  topPattern,
});

export const KIND_STYLES: Record<VisualKind, KindStyle> = {
  limestone: k(PALETTE.limestone, PATTERN.masonry, col('#e4d9be')),
  stone: k(col('#bfb5a1'), PATTERN.masonry, col('#cabfaa')),
  rock: k(col('#a89c86'), PATTERN.rock, col('#b9ad95')),
  copper: k(PALETTE.copper, PATTERN.copper, PALETTE.copperLight),
  metal: k(PALETTE.metal, PATTERN.plate),
  wood: k(PALETTE.wood, PATTERN.planks, col('#ab815c')),
  deck: k(col('#9e7a55'), PATTERN.planks, PALETTE.deck, PATTERN.deck),
  rail: k(col('#d5cebd'), PATTERN.plain),
  beam: k(col('#9a5536'), PATTERN.plate),
  turbine: k(col('#e9e5da'), PATTERN.plate),
  dam: k(col('#c9bea6'), PATTERN.concrete, col('#d6ccb4')),
  panel: k(col('#88b0ad'), PATTERN.composite),
  crate: k(col('#b9894f'), PATTERN.planks, col('#c99a60'), PATTERN.deck),
  roof: k(PALETTE.terracotta, PATTERN.tiles, col('#c46a4a')),
  warehouse: k(col('#80969a'), PATTERN.corrugated, col('#8fa3a6')),
  rubble: k(col('#aca08b'), PATTERN.rock),
  mast: k(PALETTE.copper, PATTERN.copper, PALETTE.copperLight),
  brace: k(col('#e2873a'), PATTERN.plate),
  walkway: k(col('#a27b52'), PATTERN.planks, col('#c29a6c'), PATTERN.deck),
  channel: k(col('#aa9d84'), PATTERN.masonry),
  tank: k(col('#a5603f'), PATTERN.copper, col('#bf7a52')),
  solar: k(col('#2a4677'), PATTERN.solar, col('#1f3a69')),
  bunker: k(col('#9a968a'), PATTERN.concrete, col('#a9a598')),
  sandbag: k(col('#c1ab80'), PATTERN.sandbag, col('#cdb88e')),
  piece: k(col('#aebfbd'), PATTERN.composite),
  invisible: k(PALETTE.white, PATTERN.plain),
};

const tmpColor = new Color();

function faceStyles(def: ColliderDef): { side: FaceStyle; top: FaceStyle } {
  const s = KIND_STYLES[def.visual] ?? KIND_STYLES.stone;
  const v = 0.95 + 0.1 * hash3(def.x, def.y0, def.z);
  return {
    side: { color: s.side.clone().multiplyScalar(v), pattern: s.pattern },
    top: { color: s.top.clone().multiplyScalar(v), pattern: s.topPattern ?? s.pattern },
  };
}

/** Thin beams along the twelve edges of a box (frames on crates, panels, pieces). */
export function addEdgeFrame(
  b: GeoBuilder,
  hx: number,
  y0: number,
  y1: number,
  hz: number,
  t: number,
  style: FaceStyle,
  out = 0.015,
): void {
  const ox = hx + out;
  const oz = hz + out;
  const h = (y1 - y0) / 2;
  const ym = (y0 + y1) / 2;
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) b.box(sx * (ox - t), ym, sz * (oz - t), t, h + out, t, style);
  for (const y of [y0 + t - out, y1 - t + out]) {
    for (const sz of [-1, 1]) b.box(0, y, sz * (oz - t), ox - 2 * t, t, t, style);
    for (const sx of [-1, 1]) b.box(sx * (ox - t), y, 0, t, t, oz - 2 * t, style);
  }
}

/** A rounded, jittered block that still fills its collision box. */
export function addRock(b: GeoBuilder, hx: number, y0: number, y1: number, hz: number, style: FaceStyle, top: FaceStyle, seed: number): void {
  const n = 3;
  const hy = (y1 - y0) / 2;
  const cy = (y0 + y1) / 2;
  const point = (x: number, y: number, z: number): [number, number, number] => {
    const extremes = (Math.abs(x) > 0.99 ? 1 : 0) + (Math.abs(y) > 0.99 ? 1 : 0) + (Math.abs(z) > 0.99 ? 1 : 0);
    const round = extremes === 3 ? 0.84 : extremes === 2 ? 0.93 : 1.0;
    const j = (a: number) => (hash3(x * 7.3 + seed + a, y * 3.1, z * 5.9) - 0.5) * 0.12;
    const yy = y < -0.99 ? y : y * round + j(2) * 0.8;
    return [(x * round + j(1)) * hx, cy + yy * hy, (z * round + j(3)) * hz];
  };
  const shade = (y: number) => 0.82 + 0.2 * (y * 0.5 + 0.5);
  const face = (map: (u: number, v: number) => [number, number, number], st: FaceStyle, flat?: number) => {
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const u0 = -1 + (2 * i) / n;
        const u1 = -1 + (2 * (i + 1)) / n;
        const v0 = -1 + (2 * j) / n;
        const v1 = -1 + (2 * (j + 1)) / n;
        const a = map(u0, v0);
        const bb = map(u1, v0);
        const c = map(u1, v1);
        const d = map(u0, v1);
        const s = (p: [number, number, number]) => flat ?? shade(p[1]);
        const pa = point(a[0], a[1], a[2]);
        const pb = point(bb[0], bb[1], bb[2]);
        const pc = point(c[0], c[1], c[2]);
        const pd = point(d[0], d[1], d[2]);
        b.quad(pa, pb, pc, pd, st, [s(a), s(bb), s(c), s(d)]);
      }
    }
  };
  face((u, v) => [1, v, -u], style);
  face((u, v) => [-1, v, u], style);
  face((u, v) => [u, v, 1], style);
  face((u, v) => [-u, v, -1], style);
  face((u, v) => [u, 1, -v], top, 1.06);
  face((u, v) => [u, -1, v], style, 0.6);
}

function addSandbags(b: GeoBuilder, def: ColliderDef, side: FaceStyle): void {
  const alongX = def.hx >= def.hz;
  const len = 2 * (alongX ? def.hx : def.hz);
  const depth = alongX ? def.hz : def.hx;
  const h = def.y1 - def.y0;
  const rows = Math.max(1, Math.round(h / 0.27));
  const rh = h / rows;
  const bags = Math.max(1, Math.round(len / 0.62));
  const bw = len / bags;
  for (let r = 0; r < rows; r++) {
    const offset = r % 2 ? bw / 2 : 0;
    for (let i = -1; i <= bags; i++) {
      let start = -len / 2 + i * bw + offset;
      let end = start + bw;
      start = Math.max(start, -len / 2);
      end = Math.min(end, len / 2);
      if (end - start < 0.12) continue;
      const c = (start + end) / 2;
      const half = (end - start) / 2;
      const y = def.y0 + rh * (r + 0.5);
      const v = 0.92 + 0.16 * hash3(i, r, def.x + def.z);
      const st = { color: side.color.clone().multiplyScalar(v), pattern: PATTERN.plain };
      if (alongX) b.ellipsoid(c, y, 0, half * 1.06, rh * 0.62, depth * 1.04, 1, st, 0.06, i + r);
      else b.ellipsoid(0, y, c, depth * 1.04, rh * 0.62, half * 1.06, 1, st, 0.06, i + r);
    }
  }
}

function addRubble(b: GeoBuilder, def: ColliderDef, side: FaceStyle): void {
  const h = def.y1 - def.y0;
  const area = def.hx * def.hz * 4;
  const count = Math.min(14, Math.max(4, Math.round(area * 1.6)));
  // Core mound so the collision volume reads as solid.
  addRock(b, def.hx * 0.82, def.y0, def.y0 + h * 0.72, def.hz * 0.82, side, side, def.x * 3 + def.z);
  for (let i = 0; i < count; i++) {
    const u = hash3(i, def.x, 1) * 2 - 1;
    const v = hash3(i, def.z, 2) * 2 - 1;
    const s = 0.18 + hash3(i, 3, def.x) * 0.3;
    const y = def.y0 + h * (0.35 + 0.55 * hash3(i, 5, def.z));
    const st = { color: side.color.clone().multiplyScalar(0.85 + 0.3 * hash3(i, 7, 1)), pattern: side.pattern };
    b.ellipsoid(u * (def.hx - s * 0.6), Math.min(def.y1 - s * 0.4, y), v * (def.hz - s * 0.6), s, s * 0.7, s * 0.9, 0, st, 0.3, i);
  }
  // A couple of splintered planks.
  for (let i = 0; i < 2; i++) {
    const st = { color: PALETTE.woodDark, pattern: PATTERN.planks };
    b.box((hash3(i, 9, def.x) - 0.5) * def.hx, def.y0 + h * 0.78 + i * 0.05, (hash3(i, 11, def.z) - 0.5) * def.hz, Math.min(def.hx, 0.8), 0.04, 0.07, st);
  }
}

function addRailing(b: GeoBuilder, def: ColliderDef, side: FaceStyle, open: boolean): void {
  const alongX = def.hx >= def.hz;
  const half = alongX ? def.hx : def.hz;
  const thin = Math.max(0.04, Math.min(0.08, alongX ? def.hz : def.hx));
  const h = def.y1 - def.y0;
  const posts = Math.max(2, Math.ceil((half * 2) / 1.4) + 1);
  const postStyle = { color: PALETTE.copper, pattern: PATTERN.plain };
  for (let i = 0; i < posts; i++) {
    const p = -half + 0.05 + ((half * 2 - 0.1) * i) / (posts - 1);
    if (alongX) b.box(p, def.y0 + h / 2, 0, 0.05, h / 2, thin, postStyle);
    else b.box(0, def.y0 + h / 2, p, thin, h / 2, 0.05, postStyle);
  }
  const rail = (y: number, hh: number, style: FaceStyle, t: number) => {
    if (alongX) b.box(0, y, 0, half, hh, t, style);
    else b.box(0, y, 0, t, hh, half, style);
  };
  rail(def.y1 - 0.04, 0.045, { color: PALETTE.copperLight }, thin + 0.015);
  if (open) {
    rail(def.y0 + h * 0.55, 0.03, side, thin * 0.6);
    rail(def.y0 + h * 0.12, 0.03, side, thin * 0.6);
  } else {
    rail(def.y0 + (h - 0.12) / 2, (h - 0.12) / 2, side, thin * 0.55);
  }
}

/**
 * Adds a static collider with its kind's look. The builder transform must
 * already be the collider's footprint transform.
 */
export function addStyled(b: GeoBuilder, def: ColliderDef): void {
  if (def.visual === 'invisible') return;
  const { side, top } = faceStyles(def);
  const h = def.y1 - def.y0;
  if (def.shape !== 'box') {
    addSolidLocal(b, def, { side, top });
    if (def.shape === 'ramp' && def.visual !== 'rock' && def.visual !== 'rubble') addRampSlats(b, def, { color: side.color.clone().multiplyScalar(0.82) });
    return;
  }
  switch (def.visual) {
    case 'rock':
      addRock(b, def.hx, def.y0, def.y1, def.hz, side, top, def.x * 1.7 + def.z * 2.3);
      return;
    case 'rubble':
      addRubble(b, def, side);
      return;
    case 'sandbag':
      addSandbags(b, def, side);
      return;
    case 'rail':
      addRailing(b, def, side, def.shots === false);
      return;
    default:
      break;
  }
  b.box(0, (def.y0 + def.y1) / 2, 0, def.hx, h / 2, def.hz, side, top);
  switch (def.visual) {
    case 'limestone':
    case 'stone':
    case 'channel': {
      // Coping stones on free-standing walls.
      if (h > 0.9 && Math.min(def.hx, def.hz) <= 0.5) {
        const cap = { color: top.color.clone().multiplyScalar(1.05), pattern: PATTERN.plain };
        b.box(0, def.y1 - 0.06, 0, def.hx + 0.06, 0.065, def.hz + 0.06, cap);
      }
      break;
    }
    case 'dam':
    case 'bunker': {
      if (h > 1.6) {
        const lip = { color: side.color.clone().multiplyScalar(0.82), pattern: PATTERN.plain };
        b.box(0, def.y1 - 0.09, 0, def.hx + 0.05, 0.095, def.hz + 0.05, lip);
        b.box(0, def.y0 + 0.14, 0, def.hx + 0.04, 0.14, def.hz + 0.04, lip);
      }
      break;
    }
    case 'crate':
      addEdgeFrame(b, def.hx, def.y0, def.y1, def.hz, Math.min(0.06, def.hx * 0.2), { color: PALETTE.woodDark, pattern: PATTERN.planks });
      break;
    case 'panel':
      addEdgeFrame(b, def.hx, def.y0, def.y1, def.hz, 0.05, { color: PALETTE.copper });
      break;
    case 'solar': {
      // A heliostat: two mirror leaves on a centre mount under a bright lid.
      // All of it hugs the collider, so what hides a body also stops a shot.
      const frame = { color: PALETTE.white };
      addEdgeFrame(b, def.hx, def.y0, def.y1, def.hz, Math.min(0.06, def.hz), frame);
      const mid = (def.y0 + def.y1) / 2;
      for (const sz of [-1, 1]) {
        b.box(0, mid, sz * (def.hz + 0.012), 0.04, h / 2, 0.012, frame);
        b.box(0, mid, sz * (def.hz + 0.012), def.hx, 0.022, 0.012, { color: PALETTE.metalDark });
      }
      b.box(0, def.y1, 0, def.hx - 0.08, 0.012, def.hz, { color: col('#a9c8ee') });
      break;
    }
    case 'piece':
      addEdgeFrame(b, def.hx, def.y0, def.y1, def.hz, 0.07, { color: PALETTE.copper });
      break;
    case 'beam': {
      const flange = { color: PALETTE.copperDark, pattern: PATTERN.plain };
      b.box(0, def.y1 - 0.03, 0, def.hx + 0.03, 0.035, def.hz + 0.03, flange);
      b.box(0, def.y0 + 0.03, 0, def.hx + 0.03, 0.035, def.hz + 0.03, flange);
      break;
    }
    case 'tank':
    case 'mast': {
      const band = { color: PALETTE.copperDark, pattern: PATTERN.plain };
      const n = Math.max(2, Math.floor(h / 1.6) + 1);
      for (let i = 0; i < n; i++) {
        const y = def.y0 + 0.15 + ((h - 0.3) * i) / (n - 1);
        b.box(0, y, 0, def.hx + 0.035, 0.05, def.hz + 0.035, band);
      }
      break;
    }
    case 'warehouse': {
      if (h > 2) {
        const trim = { color: PALETTE.copperDark, pattern: PATTERN.plain };
        addEdgeFrame(b, def.hx, def.y0, def.y1, def.hz, 0.08, trim, 0.02);
      }
      break;
    }
    case 'metal':
    case 'turbine': {
      if (h > 1.4 && Math.max(def.hx, def.hz) > 0.5) {
        tmpColor.copy(side.color).multiplyScalar(0.75);
        b.box(0, def.y1 - 0.05, 0, def.hx + 0.02, 0.05, def.hz + 0.02, { color: tmpColor.clone() });
      }
      break;
    }
    default:
      break;
  }
}

/** Cross-battens so ramps read as walkable inclines. */
export function addRampSlats(b: GeoBuilder, def: ColliderDef, style: FaceStyle): void {
  const rise = def.y1 - def.y0;
  const run = def.hz * 2;
  const count = Math.max(2, Math.floor(run / 0.55));
  for (let i = 1; i < count; i++) {
    const t = i / count;
    const z = -def.hz + run * t;
    const y = def.y0 + rise * t + 0.012;
    b.box(0, y, z, def.hx - 0.06, 0.018, 0.035, style);
  }
}
