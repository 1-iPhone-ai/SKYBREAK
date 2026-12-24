/**
 * Splitwater Gorge: the dam and its sheltered gallery, the limestone arch in the
 * north, the landing pads for the fallen mast and the wind farm around them.
 */
import { v3 } from '../shared/math';
import { MAT, block, box, slope, type MapBuilder } from './builder';
import { ARCH, DAM, PLATEAU, TOWER_SITES } from './layout';
import { DOWNWIND_YAW, crate, hut, lowWall, rock, windTurbine } from './structures';

/** Dam crest walkway, a covered gallery just above the water, and stairs down to it. */
function dam(b: MapBuilder): void {
  const { x0, x1, z0, z1, galleryY: floor, topY } = DAM;
  const ceiling = floor + 3.2;
  const crown = topY - 1.4;
  b.add(
    box(x0, x1, -8, floor, z0, z1, MAT.dam),
    box(x0, x1, floor, crown, z0, z0 + 2, MAT.dam),
    box(x0, x1, ceiling, crown, z0 + 2, z1, MAT.dam),
    box(x0, x1, crown, topY, z0, z1, MAT.walkway),
    box(-6.8, 18.8, topY, topY + 0.9, z0, z0 + 0.25, MAT.rail),
    box(-6.8, 18.8, topY, topY + 0.9, z1 - 0.25, z1, MAT.rail),
  );
  // Downstream colonnade with waist-high cover between the columns.
  for (const x of [0.5, 10.5]) b.add(box(x - 0.45, x + 0.45, floor, ceiling, z1 - 1.4, z1 - 0.5, MAT.dam, { climbable: false }));
  b.add(box(1.4, 3.2, floor, floor + 0.9, z1 - 0.6, z1 - 0.3, MAT.dam));
  b.add(box(8, 9.8, floor, floor + 0.9, z1 - 0.6, z1 - 0.3, MAT.dam));
  crate(b, -1, z0 + 3, floor);
  crate(b, 12, z0 + 3, floor);

  // Stairs from both rims down to the gallery ledge.
  for (const x of [-3.7, 15.7]) b.add(slope(v3(x, floor, z1), v3(x, topY, z1 + 18), 3, MAT.walkway, { thickness: 0.5 }));
  b.add(box(-10, -2.2, topY - 0.5, topY, z1 + 18, z1 + 22, MAT.walkway));
  b.add(box(14.2, 22, topY - 0.5, topY, z1 + 18, z1 + 22, MAT.walkway));
  // A slipway so swimmers can climb out onto the ledge.
  b.add(slope(v3(5.5, -1.8, z1 + 6), v3(5.5, floor, z1), 4, MAT.walkway, { thickness: 0.5 }));

  hut(b, { x: -21, z: 93, door: 'e', breakable: false });
  hut(b, { x: 29, z: 93, door: 'w', breakable: false });
  b.reservePath(
    [
      [-12, 106],
      [-3.7, 106],
      [-3.7, 82],
      [15.7, 82],
      [15.7, 106],
      [24, 106],
    ],
    2,
  );
}

/** A natural rock bridge across the northern gorge. */
function arch(b: MapBuilder): void {
  const { x0, x1, z0, z1, topY } = ARCH;
  b.add(
    box(x0, x1, topY - 1.6, topY, z0, z1, MAT.limestone),
    box(-20.5, -16, 6, topY - 1.6, z0 + 1, z1 - 1, MAT.rock),
    box(0, 4.5, 6, topY - 1.6, z0 + 1, z1 - 1, MAT.rock),
    box(-20.5, -18, 2, 6, z0 + 2, z1 - 2, MAT.rock),
    box(2, 4.5, 2, 6, z0 + 2, z1 - 2, MAT.rock),
    // Boulders that break up the crossing without closing it.
    block(-13, z0 + 1.6, 0.9, 0.7, topY, topY + 1.2, 0.4, MAT.rock),
    block(-2.5, z1 - 1.6, 1.0, 0.8, topY, topY + 1.0, -0.3, MAT.rock),
  );
  b.reservePath(
    [
      [-28, -150],
      [12, -150],
    ],
    2.5,
  );
}

/**
 * Where Splitwater Mast lands: the north pad is strewn with boulders, the south
 * ledge stays open toward the dam.
 */
function landingPads(b: MapBuilder): void {
  rock(b, 20.5, -22, 1.4, 1.0, 2.2, 0.3);
  rock(b, 24.5, -13.5, 1.2, 0.9, 1.2, -0.5);
  rock(b, 23.5, -19, 0.8, 0.8, 1.0, 0.9);
  rock(b, 14, -23, 1.0, 1.2, 1.4, 0.2);
  lowWall(b, 24, 4.5, 4, Math.PI / 2, 0.9);
  rock(b, 26.5, -3, 0.7, 0.7, 1.2, 0.2);
  // A felled nacelle between the two places the mast can land: slide in behind it
  // and wait for whoever follows you over.
  const floor = b.lowGround(21, -10, 0.6, 1.4);
  b.add(box(20.4, 21.6, floor - 0.4, b.ground(21, -10) + 1.5, -11.4, -8.6, MAT.turbine));
  b.reserve(21, -10, 2);
  const hinge = TOWER_SITES.splitwater;
  for (const side of [-1, 1]) {
    b.reservePath(
      [
        [hinge.x - 2, hinge.z],
        [hinge.x + 40, hinge.z + side * 7.6],
      ],
      2.5,
    );
  }
}

function windFarm(b: MapBuilder): void {
  for (const [x, z] of [
    [-44, 30],
    [-58, -56],
    [-46, -42],
    [34, 52],
    [44, -122],
    [-34, -122],
  ] as const) {
    windTurbine(b, x, z, 11);
  }
}

function loot(b: MapBuilder): void {
  const spot = (x: number, y: number, z: number, role: 'weapon' | 'heal' | 'armor' | 'ammo' | 'any') =>
    b.loot(x, y, z, role, 'gorge');
  const gallery = DAM.galleryY;
  spot(-2.5, gallery, 81, 'weapon');
  spot(13, PLATEAU, 81, 'weapon');
  spot(-20.5, PLATEAU, 93, 'weapon');
  spot(29.5, PLATEAU, 93.5, 'weapon');
  spot(21.5, PLATEAU, -17, 'weapon');
  spot(-41, b.ground(-41, 26), 26, 'weapon');
  spot(5, gallery, 80.5, 'heal');
  spot(-28, b.ground(-28, -36), -36, 'heal');
  spot(22, PLATEAU, 7.5, 'heal');
  spot(9, gallery, 82, 'armor');
  spot(2, PLATEAU, 81, 'ammo');
  spot(-28, b.ground(-28, 24), 24, 'ammo');
  spot(-24, PLATEAU, 74, 'any');
  spot(33, PLATEAU, -2, 'any');

  b.cache(-24.5, PLATEAU, 89, Math.PI / 2);
  b.cache(15, gallery, 79.3, Math.PI);
  b.cache(33.5, PLATEAU, 98, -Math.PI / 2);
  b.node(-16.5, PLATEAU, 70, 0);
  b.node(29, PLATEAU, -31, 0.6);
}

function dressing(b: MapBuilder): void {
  b.decorate('sign', -26, PLATEAU, -27, Math.PI, 1.4, 'SPLITWATER GORGE');
  b.decorate('sign', -13, PLATEAU, 110, 0, 1, 'GALLERY ROUTE');
  b.decorate('windsock', -30, PLATEAU, 66, DOWNWIND_YAW, 1.2);
  b.decorate('windsock', 30, PLATEAU, -36, DOWNWIND_YAW, 1.2);
  for (const x of [-8, 20]) {
    b.decorate('lamp', x, PLATEAU, DAM.z0 + 0.5, 0, 1);
    b.decorate('flag', x, PLATEAU, DAM.z1 - 0.5, DOWNWIND_YAW, 1.1);
  }
  for (const x of [-4, 4, 12, 17]) b.decorate('ribbon', x, DAM.topY + 0.9, DAM.z1 - 0.12, DOWNWIND_YAW, 0.8);
  for (const x of [-1, 7, 14]) b.decorate('pipe', x, DAM.galleryY + 2.9, DAM.z0 + 2.3, Math.PI / 2, 1);
  for (const z of [-272, 262]) {
    b.decorate('buoy', 8, 0, z, 0, 1);
    b.decorate('buoy', 22, 0, z + 6, 0, 1);
  }
  // Ribbon poles around both masts make the wind direction readable from range.
  for (const t of Object.values(TOWER_SITES)) {
    for (const [dx, dz] of [
      [-7, -7],
      [-7, 7],
      [3, 8],
    ] as const) {
      b.decorate('ribbon', t.x + dx, b.ground(t.x + dx, t.z + dz) + 2.5, t.z + dz, DOWNWIND_YAW, 1.3);
    }
  }
}

export function buildGorge(b: MapBuilder): void {
  dam(b);
  arch(b);
  landingPads(b);
  windFarm(b);
  loot(b);
  dressing(b);
}
