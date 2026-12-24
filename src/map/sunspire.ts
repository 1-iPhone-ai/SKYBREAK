/**
 * Sunspire Array: a fortified bunker with a permanent way onto its roof, raised
 * precision lanes and a field of heliostat mirrors.
 */
import { v3 } from '../shared/math';
import { MAT, block, box, slope, type MapBuilder } from './builder';
import { BUNKER, PLATEAU } from './layout';
import { DOWNWIND_YAW, crate } from './structures';

const GROUND = PLATEAU;
/** Walking surface of the precision lanes. */
const LANE_TOP = GROUND + 4.5;

/** Walls, roof, parapet and the permanent stair ramp up the south face. */
function bunker(b: MapBuilder): void {
  const { x0, x1, z0, z1, roofY } = BUNKER;
  const t = 0.6;
  const wallTop = roofY - 0.4;
  const wall = (ax0: number, ax1: number, y0: number, y1: number, az0: number, az1: number) =>
    b.add(box(ax0, ax1, y0, y1, az0, az1, MAT.bunker));

  wall(x0, x0 + t, GROUND, wallTop, z0, z1);
  wall(x0 + t, x1 - t, GROUND, wallTop, z1 - t, z1);
  // North wall with the doorway.
  wall(x0 + t, 96, GROUND, wallTop, z0, z0 + t);
  wall(98.6, x1 - t, GROUND, wallTop, z0, z0 + t);
  wall(96, 98.6, GROUND + 2.6, wallTop, z0, z0 + t);
  // East wall with a firing window.
  wall(x1 - t, x1, GROUND, wallTop, z0, -43);
  wall(x1 - t, x1, GROUND, wallTop, -41, z1);
  wall(x1 - t, x1, GROUND, GROUND + 1.1, -43, -41);
  wall(x1 - t, x1, GROUND + 2.2, wallTop, -43, -41);
  b.add(box(x0, x1, wallTop, roofY, z0, z1, MAT.bunker));

  // Parapet, open where the fallen mast lands (west) and where the stairs arrive (south-east).
  const rim = roofY + 1;
  b.add(
    box(x0, x0 + 0.3, roofY, rim, z0, -44.5, MAT.sandbag),
    box(x0, x0 + 0.3, roofY, rim, -39.5, z1, MAT.sandbag),
    box(x1 - 0.3, x1, roofY, rim, z0, z1, MAT.sandbag),
    box(x0 + 0.3, x1 - 0.3, roofY, rim, z0, z0 + 0.3, MAT.sandbag),
    box(x0 + 0.3, 101.5, roofY, rim, z1 - 0.3, z1, MAT.sandbag),
    box(96.5, 98, roofY, roofY + 1.1, -43, -41.5, MAT.metal),
    box(100, 101, roofY, roofY + 0.9, -46.5, -45.5, MAT.metal),
  );

  b.add(slope(v3(89, GROUND, z1 + 1.3), v3(101.5, roofY, z1 + 1.3), 2.6, MAT.stone));
  b.add(box(101.5, x1, GROUND, roofY, z1, z1 + 2.6, MAT.stone));

  crate(b, 93.5, -37.5, GROUND);
  b.add(box(99, 101.5, GROUND, GROUND + 1.1, -42.4, -41.6, MAT.sandbag));
  b.reservePath(
    [
      [86, z1 + 1.3],
      [102.5, z1 + 1.3],
      [102.5, -38],
    ],
    1.8,
  );
  b.reservePath(
    [
      [97.3, -56],
      [97.3, -46],
    ],
    1.8,
  );
}

/** Two elevated catwalks meeting in an L, each with a ramp and waist-high cover. */
function lanes(b: MapBuilder): void {
  const under = LANE_TOP - 0.3;
  const post = (x: number, z: number) => {
    b.add(box(x - 0.2, x + 0.2, b.lowGround(x, z, 0.2, 0.2) - 0.3, under, z - 0.2, z + 0.2, MAT.metal));
  };

  // North-south lane east of the bunker.
  b.add(box(113, 116.5, under, LANE_TOP, -96, -28, MAT.walkway));
  for (let z = -30; z >= -90; z -= 10) {
    post(113.3, z);
    post(116.2, z);
  }
  b.add(slope(v3(114.75, GROUND, -19), v3(114.75, LANE_TOP, -28), 3.5, MAT.walkway, { thickness: 0.35 }));
  for (const z of [-40.5, -56.5, -72.5, -86.5]) b.add(box(113, 113.25, LANE_TOP, LANE_TOP + 1, z - 1.5, z + 1.5, MAT.rail));
  b.add(box(116.3, 116.5, LANE_TOP, LANE_TOP + 0.6, -96, -28, MAT.rail));

  // East-west lane above the mirrors.
  b.add(box(74, 113, under, LANE_TOP, -96, -93, MAT.walkway));
  for (const x of [76, 86, 96, 106]) {
    post(x, -95.7);
    post(x, -93.3);
  }
  b.add(slope(v3(65, GROUND, -94.5), v3(74, LANE_TOP, -94.5), 3, MAT.walkway, { thickness: 0.35 }));
  for (const x of [81.5, 93.5, 105.5]) b.add(box(x - 1.5, x + 1.5, LANE_TOP, LANE_TOP + 1, -93.2, -93, MAT.rail));
  b.add(box(74, 116.5, LANE_TOP, LANE_TOP + 0.6, -96, -95.8, MAT.rail));

  // Stacked crates: a second, riskier way up (two mantles).
  b.add(box(110.6, 112.9, GROUND, GROUND + 2.2, -78, -75.6, MAT.crate));
  b.reservePath(
    [
      [114.75, -16],
      [114.75, -30],
    ],
    2,
  );
  b.reservePath(
    [
      [61, -94.5],
      [75, -94.5],
    ],
    2,
  );
}

/** Low heliostat panels: crouch cover that leaves the lanes their sight lines. */
function mirrors(b: MapBuilder): void {
  for (const z of [-85, -79, -73]) {
    for (let x = 76; x <= 106; x += 6) {
      b.add(block(x, z, 1.5, 0.15, GROUND, GROUND + 1.35, 0, MAT.solar));
      b.decorate('mirror', x, GROUND + 1.35, z, 0.25, 1);
    }
  }
}

function loot(b: MapBuilder): void {
  const spot = (x: number, y: number, z: number, role: 'weapon' | 'heal' | 'armor' | 'ammo' | 'any') =>
    b.loot(x, y, z, role, 'sunspire');
  const roof = BUNKER.roofY;
  spot(95, GROUND, -45.5, 'weapon');
  spot(95, roof, -46, 'weapon');
  spot(114.8, LANE_TOP, -62, 'weapon');
  spot(89, LANE_TOP, -94.4, 'weapon');
  spot(85, GROUND, -76, 'weapon');
  spot(101, GROUND, -38, 'heal');
  spot(100.5, roof, -38, 'heal');
  spot(60, GROUND, -78, 'heal');
  spot(95, roof, -38.5, 'armor');
  spot(119, GROUND, -70, 'armor');
  spot(94, GROUND, -68, 'ammo');
  spot(108, GROUND, -30, 'ammo');
  spot(72, GROUND, -100, 'ammo');
  spot(56, GROUND, -30, 'any');
  spot(123, GROUND, -50, 'any');
  spot(82, GROUND, -101, 'any');

  b.cache(93, GROUND, -46.8, 0);
  b.cache(119.5, GROUND, -94, -Math.PI / 2);
  b.cache(70, GROUND, -22, Math.PI);
  b.node(110, GROUND, -85, 0.3);
  b.node(72, GROUND, -68, 1.2);
  b.node(84, GROUND, -27, 0);
}

function dressing(b: MapBuilder): void {
  b.decorate('sign', 54, GROUND, -23, Math.PI / 2, 1.4, 'SUNSPIRE ARRAY');
  b.decorate('windsock', 103, BUNKER.roofY, -36, DOWNWIND_YAW, 1.3);
  b.decorate('flag', 92, BUNKER.roofY + 1, -48.5, DOWNWIND_YAW, 1.4);
  b.decorate('flag', 116.3, LANE_TOP + 0.6, -95, DOWNWIND_YAW, 1.4);
  for (const z of [-35, -55, -75]) b.decorate('lamp', 116.2, LANE_TOP, z, 0, 1);
  for (const x of [79, 91, 103]) b.decorate('ribbon', x, LANE_TOP + 0.6, -95.9, DOWNWIND_YAW, 1);
  for (const x of [78, 90, 102]) b.decorate('pipe', x, GROUND, -88.5, Math.PI / 2, 1);
}

export function buildSunspire(b: MapBuilder): void {
  bunker(b);
  lanes(b);
  mirrors(b);
  loot(b);
  dressing(b);
}
