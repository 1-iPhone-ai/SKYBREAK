/**
 * The two wind towers. Splitwater Mast (0) topples into a bridge over the gorge;
 * Sunspire Mast (1) either ramps onto the bunker roof or bridges the ravine.
 */
import { v3, yawFromDir, type Vec3 } from '../shared/math';
import { TOWER } from '../sim/tuning';
import type { ColliderDef } from '../sim/world/collider';
import { MAT, block, box, slope, strut } from './builder';
import { BUNKER, PLATEAU, TOWER_SITES } from './layout';
import type { BraceDef, FallDef, TowerDef } from './types';

/** Ground line along which a mast comes down: unit direction from the hinge. */
interface Run {
  base: Vec3;
  dx: number;
  dz: number;
}

/** Point `s` metres along the run and `side` metres to its left. */
function along(r: Run, s: number, side = 0): { x: number; z: number } {
  return { x: r.base.x + r.dx * s + r.dz * side, z: r.base.z + r.dz * s - r.dx * side };
}

function footprint(r: Run, from: number, to: number, left: number, right: number): { x: number; z: number }[] {
  return [along(r, from, left), along(r, to, left), along(r, to, -right), along(r, from, -right)];
}

function walkLine(r: Run, length: number, height: (s: number) => number): Vec3[] {
  const n = Math.ceil(length / 4);
  return Array.from({ length: n + 1 }, (_, i) => {
    const s = (length * i) / n;
    const p = along(r, s);
    return v3(p.x, height(s), p.z);
  });
}

/**
 * What stays standing at the hinge: torn plates of the mast's skin along both
 * edges of the way on, stepping down with the fall. Cover that leaves it clear.
 */
function tornBase(r: Run): ColliderDef[] {
  const plate = (side: number, s0: number, s1: number, height: number): ColliderDef => {
    const a = along(r, s0, side);
    const b = along(r, s1, side);
    // Down to the underside of the deck, so nothing hangs over a drop.
    return strut(a.x, a.z, b.x, b.z, r.base.y - 0.35, r.base.y + height, 0.2, MAT.mast);
  };
  // Just proud of the 3 m deck's sides and end, so no two faces coincide.
  return [1.42, -1.42].flatMap((side) => [plate(side, -0.65, 0.2, 1.55), plate(side, 0.2, 0.8, 1.25), plate(side, 0.8, 1.4, 0.95)]);
}

/**
 * A mast lying flat: a 3 m deck with low side rails, both ends flush with the
 * banks, and the crumpled perch beside the far end as a scrap of cover.
 */
function bridge(r: Run, length: number, name: string, hint: string, debrisSide: 1 | -1): FallDef {
  const top = r.base.y + 0.35;
  const deck = (s0: number, s1: number, side: number, y0: number, y1: number, width: number, m = MAT.mast): ColliderDef => {
    const a = along(r, s0, side);
    const b = along(r, s1, side);
    return strut(a.x, a.z, b.x, b.z, y0, y1, width, m);
  };
  const debris = along(r, length - 2.5, debrisSide * 3.2);
  const yaw = Math.atan2(r.dx, r.dz);
  return {
    azimuth: yawFromDir(r.dx, r.dz),
    angle: Math.PI / 2,
    colliders: [
      deck(-0.6, length, 0, top - 0.7, top, 3),
      deck(4, length - 4, 1.4, top, top + 0.6, 0.2, MAT.rail),
      deck(4, length - 4, -1.4, top, top + 0.6, 0.2, MAT.rail),
      block(debris.x, debris.z, 0.8, 1.1, r.base.y - 0.6, r.base.y + 1.1, yaw + 0.35, MAT.metal),
      ...tornBase(r),
    ],
    footprint: footprint(r, -0.6, length + 0.5, debrisSide > 0 ? 4.6 : 2.2, debrisSide > 0 ? 2.2 : 4.6),
    path: walkLine(r, length - 0.5, () => top),
    name,
    hint,
  };
}

/** A mast resting on a rooftop edge: a walkable ramp with low side rails. */
function rampOntoRoof(r: Run, length: number, roofY: number, name: string, hint: string): FallDef {
  const low = r.base.y + 0.15;
  const high = roofY + 0.15;
  const rise = high - low;
  const reach = Math.sqrt(length * length - rise * rise);
  const height = (s: number) => low + (rise * s) / reach;
  const piece = (s0: number, s1: number, side: number, lift: number, width: number, thickness: number, m = MAT.mast) => {
    const a = along(r, s0, side);
    const b = along(r, s1, side);
    return slope(v3(a.x, height(s0) + lift, a.z), v3(b.x, height(s1) + lift, b.z), width, m, { thickness });
  };
  const onRoof = along(r, reach + 2);
  return {
    azimuth: yawFromDir(r.dx, r.dz),
    angle: Math.acos(rise / length),
    colliders: [
      piece(0, reach, 0, 0, 3, 0.5),
      piece(3, reach - 4, 1.4, 0.6, 0.2, 0.6, MAT.rail),
      piece(3, reach - 4, -1.4, 0.6, 0.2, 0.6, MAT.rail),
      ...tornBase(r),
    ],
    footprint: footprint(r, 0, reach + 0.5, 2.2, 2.2),
    path: [...walkLine(r, reach, height), v3(onRoof.x, roofY, onRoof.z)],
    name,
    hint,
  };
}

function brace(symbol: BraceDef['symbol'], label: string, x: number, z: number): BraceDef {
  return { symbol, label, collider: box(x - 0.25, x + 0.25, PLATEAU, PLATEAU + 3, z - 0.25, z + 0.25, MAT.brace) };
}

function splitwaterMast(): TowerDef {
  const { x, z, height, width } = TOWER_SITES.splitwater;
  const base = v3(x, PLATEAU, z);
  const deckY = PLATEAU + 30;
  const heading = (north: number): Run => {
    const a = (north * Math.PI) / 180;
    return { base, dx: Math.cos(a), dz: -Math.sin(a) };
  };
  return {
    id: 0,
    name: 'Splitwater Mast',
    base,
    height,
    width,
    updraft: { x, z: z - 5.2, y0: PLATEAU, y1: PLATEAU + 40, radius: TOWER.updraftRadius },
    standing: [
      block(x, z, width / 2, width / 2, PLATEAU - 1, PLATEAU + height, 0, MAT.mast, { climbable: false }),
      // Sniper perch looking out over the gorge; the lift rises just north of it.
      box(x + 1, x + 4, deckY - 0.4, deckY, z - 2, z + 2, MAT.deck),
      box(x + 3.8, x + 4, deckY, deckY + 0.9, z - 2, z + 2, MAT.rail),
      box(x + 1, x + 3.8, deckY, deckY + 0.7, z + 1.8, z + 2, MAT.rail),
    ],
    braces: [brace('▲', 'North brace', x - 1.35, z - 1.35), brace('●', 'South brace', x - 1.35, z + 1.35)],
    falls: [
      bridge(heading(11), height, 'North bridge', 'Lands among boulders on the east bank: slower, but covered.', 1),
      bridge(heading(-11), height, 'South bridge', 'Drops onto the open south ledge: quick, with long lanes to the dam.', -1),
    ],
  };
}

function sunspireMast(): TowerDef {
  const { x, z, height, width } = TOWER_SITES.sunspire;
  const base = v3(x, PLATEAU, z);
  const deckY = PLATEAU + 22;
  return {
    id: 1,
    name: 'Sunspire Mast',
    base,
    height,
    width,
    updraft: { x, z: z + 5.2, y0: PLATEAU, y1: PLATEAU + 38, radius: TOWER.updraftRadius },
    standing: [
      block(x, z, width / 2, width / 2, PLATEAU - 1, PLATEAU + height, 0, MAT.mast, { climbable: false }),
      box(x - 3.8, x - 0.9, deckY - 0.4, deckY, z - 2, z + 2, MAT.deck),
      box(x - 3.8, x - 3.6, deckY, deckY + 0.9, z - 2, z + 2, MAT.rail),
      box(x - 3.6, x - 0.9, deckY, deckY + 0.7, z - 2, z - 1.8, MAT.rail),
    ],
    braces: [brace('■', 'South brace', x - 1.3, z + 1.3), brace('◆', 'North brace', x - 1.3, z - 1.3)],
    falls: [
      rampOntoRoof({ base, dx: 1, dz: 0 }, height, BUNKER.roofY, 'Rooftop ramp', 'Climbs straight onto the fortified bunker roof.'),
      bridge({ base, dx: 0, dz: -1 }, height, 'Ravine bridge', 'Spans the ravine to the north bluff: a quick flank behind the array.', -1),
    ],
  };
}

export function buildTowers(): TowerDef[] {
  return [splitwaterMast(), sunspireMast()];
}
