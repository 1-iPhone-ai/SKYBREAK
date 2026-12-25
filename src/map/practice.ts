/**
 * The resettable practice course west of Splitwater Mast, and the 1v1 drill
 * arena. Course heading is due east:
 *
 *   start pad and rack -> run-up slope -> low beam -> mantle deck (salvage,
 *   build area) -> thin rail -> turbine housing -> braces in view -> fallen span
 */
import { v3, yawFromDir } from '../shared/math';
import { INVENTORY, WEAPONS } from '../sim/tuning';
import type { LootContent } from '../sim/types';
import { MAT, block, box, slope, type MapBuilder } from './builder';
import { DRILL_ARENA, PLATEAU, TOWER_SITES } from './layout';
import { DOWNWIND_YAW, rock } from './structures';
import type { DrillLayout, PracticeLayout, TowerDef, Zone } from './types';

/** Dimensions the course teaches: each sits on one side of a movement threshold. */
export const PRACTICE_COURSE = {
  /** Clear height under the beam: a slide or crouch passes, a standing body does not. */
  beamGap: 1.25,
  /** Above vault height, within mantle reach. */
  deckHeight: 1.5,
  /** Vault height. */
  railHeight: 0.9,
  turbineHeight: 2.4,
} as const;

const HEADING_EAST = yawFromDir(1, 0);
const Z = -10;
const PAD_Y = PLATEAU + 1.5;
const DECK_Y = PLATEAU + PRACTICE_COURSE.deckHeight;
/** About 13 m from the firing position, well inside the scattergun's useful range. */
const STAND = { x: -31, z: -17 };

const zone = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): Zone => ({
  minX: x0,
  maxX: x1,
  minY: y0,
  maxY: y1,
  minZ: z0,
  maxZ: z1,
});

function courseGeometry(b: MapBuilder): void {
  const gap = PLATEAU + PRACTICE_COURSE.beamGap;
  // The beam on two posts, with short fences guiding the run-up underneath it.
  b.add(box(-56.25, -55.75, gap, gap + 0.5, Z - 3, Z + 3, MAT.beam));
  for (const side of [-1, 1]) {
    const inner = Z + side * 3;
    const outer = Z + side * 3.5;
    b.add(box(-56.25, -55.75, PLATEAU, gap + 0.5, Math.min(inner, outer), Math.max(inner, outer), MAT.beam));
    const fence = Z + side * 3.55;
    b.add(box(-61, -52, PLATEAU, PLATEAU + 1.4, fence - 0.1, fence + 0.1, MAT.rail));
  }

  // Mantle deck: its west face is the obstacle, the south ramp is the easy way.
  b.add(box(-48, -36, PLATEAU - 0.5, DECK_Y, -16, -4, MAT.deck));
  b.add(slope(v3(-42.5, PLATEAU, 1.5), v3(-42.5, DECK_Y, -4), 3, MAT.deck));
  b.add(box(-37.38, -37.22, DECK_Y, DECK_Y + PRACTICE_COURSE.railHeight, -16, -4, MAT.rail));

  // A stand at deck height: the close target for a shot through a firing window.
  b.add(box(STAND.x - 0.6, STAND.x + 0.6, PLATEAU, DECK_Y, STAND.z - 0.6, STAND.z + 0.6, MAT.deck));

  // Turbine housing to shoulder-peek around, facing the mast's braces.
  b.add(box(-30.9, -29.1, PLATEAU, PLATEAU + PRACTICE_COURSE.turbineHeight, -8.4, -5.6, MAT.turbine, { climbable: false }));
  b.decorate('flag', -84.5, PAD_Y, -17, DOWNWIND_YAW, 1.2);
  b.decorate('lamp', -72.5, PAD_Y, -1, 0, 1);
  b.decorate('lamp', -36.3, DECK_Y, -15.6, 0, 1);
}

function rack(): PracticeLayout['rack'] {
  const items: LootContent[] = [
    { kind: 'weapon', id: 'carbine', rarity: 0, mag: WEAPONS.carbine.magazine },
    { kind: 'weapon', id: 'scattergun', rarity: 0, mag: WEAPONS.scattergun.magazine },
    { kind: 'weapon', id: 'longrifle', rarity: 0, mag: WEAPONS.longrifle.magazine },
    { kind: 'ammo', ammo: 'light', count: INVENTORY.ammoPickup.light * 2 },
    { kind: 'ammo', ammo: 'shells', count: INVENTORY.ammoPickup.shells * 2 },
    { kind: 'ammo', ammo: 'rifle', count: INVENTORY.ammoPickup.rifle * 2 },
    { kind: 'consumable', id: 'mend', count: 3 },
    { kind: 'consumable', id: 'cell', count: 3 },
  ];
  // In a row beside the start pad, out of the running line.
  return items.map((content, i) => ({ pos: v3(-83 + i * 1.4, PAD_Y, -2), content }));
}

export function buildPractice(b: MapBuilder, towers: readonly TowerDef[]): PracticeLayout {
  courseGeometry(b);
  const salvageNodeId = b.node(-46.5, DECK_Y, -5.5, 0);
  const lift = towers[1]!.updraft;

  const layout: PracticeLayout = {
    spawn: v3(-78, PAD_Y, Z),
    spawnYaw: HEADING_EAST,
    zones: {
      start: zone(-84, -72, PAD_Y - 0.5, PAD_Y + 3, -18, 0),
      beam: zone(-57, -55, PLATEAU - 0.2, PLATEAU + PRACTICE_COURSE.beamGap, -13, -7),
      beyondBeam: zone(-54.5, -49, PLATEAU - 0.2, PLATEAU + 3, -13.5, -6.5),
      deck: zone(-48, -36, DECK_Y - 0.1, DECK_Y + 3.5, -16, -4),
      buildArea: zone(-44, -40, DECK_Y - 0.1, DECK_Y + 6, -16, -4),
      rail: zone(-38.4, -36.2, DECK_Y - 0.1, DECK_Y + 2.5, -16, -4),
      beyondRail: zone(-37.1, -33, PLATEAU - 0.2, DECK_Y + 2.5, -16, -4),
      turbine: zone(-34.5, -30.9, PLATEAU - 0.2, PLATEAU + 3, -10, -4),
      lift: zone(lift.x - 3, lift.x + 3, lift.y0 - 0.2, lift.y1, lift.z - 3, lift.z + 3),
      span: zone(TOWER_SITES.splitwater.x - 1, 18.6, PLATEAU - 0.2, PLATEAU + 4, -20, 0),
      cover: zone(12, 30, PLATEAU - 0.5, PLATEAU + 5, -28, 8),
    },
    salvageNodeId,
    targets: [
      { a: v3(-27, PLATEAU, -19), b: v3(-27, PLATEAU, -12), speed: 1.6 },
      { a: v3(-24, PLATEAU, -5), b: v3(-24, PLATEAU, 3), speed: 2.4 },
      { a: v3(STAND.x, DECK_Y, STAND.z), b: v3(STAND.x, DECK_Y, STAND.z), speed: 0 },
    ],
    rack: rack(),
    switches: [
      { pos: v3(-81, PAD_Y, -16), ruleset: 'build' },
      { pos: v3(-77, PAD_Y, -16), ruleset: 'zero' },
    ],
    rival: { spawn: v3(-18, PLATEAU, -21), spawnYaw: yawFromDir(0, 1) },
    breakTower: 0,
    liftTower: 1,
  };

  b.decorate('sign', -81, PAD_Y, -17.4, 0, 1, 'BUILD');
  b.decorate('sign', -77, PAD_Y, -17.4, 0, 1, 'ZERO BUILD');
  for (const p of [layout.spawn, ...layout.rack.map((r) => r.pos), ...layout.switches.map((s) => s.pos), layout.rival.spawn]) {
    b.reserve(p.x, p.z, 1.5);
  }
  for (const t of layout.targets) b.reservePath([[t.a.x, t.a.z], [t.b.x, t.b.z]], 1.5);
  b.reservePath(
    [
      [-84, Z],
      [-20, Z],
    ],
    7,
  );
  return layout;
}

/** Mirrored cover around a centre wall, a raised ledge to the west and a trench to the east. */
export function buildDrill(b: MapBuilder): DrillLayout {
  const { x, z, radius } = DRILL_ARENA;
  const playerZ = z + 20;
  const botZ = z - 20;

  // Cover that hides each spawn from the other.
  rock(b, x, playerZ - 3.4, 1.8, 0.7, 2.2, 0);
  rock(b, x, botZ + 3.4, 1.8, 0.7, 2.2, 0);
  b.add(box(x - 7, x - 4, PLATEAU, PLATEAU + 0.9, z + 13.6, z + 14.4, MAT.sandbag));
  b.add(box(x + 4, x + 7, PLATEAU, PLATEAU + 0.9, z - 14.4, z - 13.6, MAT.sandbag));

  // Centre: a low wall between two head-high boulders.
  b.add(box(x - 3.5, x + 3.5, PLATEAU, PLATEAU + 1.1, z - 0.3, z + 0.3, MAT.limestone));
  rock(b, x - 7.5, z - 3, 1.1, 0.9, 2, 0.5);
  rock(b, x + 7.5, z + 3, 1.1, 0.9, 2, 0.5);

  // West flank: a mantle-high ledge with a ramp at its south end.
  b.add(box(x - 22, x - 16, PLATEAU - 0.5, PLATEAU + 1.6, z - 6, z + 6, MAT.limestone));
  b.add(slope(v3(x - 19, PLATEAU, z + 11), v3(x - 19, PLATEAU + 1.6, z + 6), 3, MAT.stone));
  rock(b, x - 11, z - 12, 0.9, 1.3, 1.3, -0.4);
  rock(b, x - 12, z + 13, 1.2, 0.8, 1.6, 0.7);

  // East flank: rocks beside the drainage trench.
  rock(b, x + 20, z - 6, 1, 1, 1.9, 0);
  rock(b, x + 20.5, z + 11, 1.3, 0.8, 1.2, 0.3);
  rock(b, x + 10, z - 9, 0.8, 0.8, 1.2, 0.9);
  b.add(block(x - 4, z + 7, 0.6, 0.6, PLATEAU, PLATEAU + 1.2, 0.3, MAT.crate));

  const layout: DrillLayout = {
    playerSpawn: v3(x, PLATEAU, playerZ),
    playerYaw: yawFromDir(0, -1),
    botSpawn: v3(x, PLATEAU, botZ),
    botYaw: yawFromDir(0, 1),
    radius,
  };
  b.reserve(x, playerZ, 2);
  b.reserve(x, botZ, 2);
  b.reserve(x, z, radius + 4);
  return layout;
}
