/**
 * The open ground between landmarks. Huts, outcrops, boulder clusters and broken
 * walls are placed by hand so that every crossing is a series of choices; the
 * seeded stream only varies the shape of individual boulders.
 */
import type { Rng } from '../shared/rng';
import { block, MAT, type MapBuilder } from './builder';
import { gorgeAt } from './heightfield';
import { HUTS, MESAS, PATHS } from './layout';
import { hut, lowWall, mesa, rock } from './structures';

const ROCK_CLUSTERS: readonly (readonly [number, number])[] = [
  [-105, -70], [-56, -46], [-95, 62], [-44, 102], [-128, 102], [-60, 178], [-24, 142], [42, 148],
  [58, 82], [104, 40], [96, 96], [132, 104], [192, 62], [150, -40], [178, -58], [128, -132],
  [80, -150], [32, -112], [-30, -172], [-100, -130], [-190, -82], [-212, 92], [-110, 206], [2, 252],
  [-22, -232], [62, -222], [212, 22], [198, 112], [42, -42], [-150, -60], [-160, 100], [120, -6],
  [-30, 46], [-76, 30], [-200, -10], [10, 130], [76, 12], [-62, -100], [112, -150], [-230, 40],
  // The coastal ring and the last bare patches inland.
  [126, -208], [252, 62], [-160, -204], [-102, -228], [72, 246], [220, -108], [-158, -170], [98, -194],
  [18, -210], [-68, -236], [30, -246], [256, -26], [-18, 240], [-240, -126], [202, -86], [42, 248],
  [74, 216], [-130, -210], [-254, -50], [-212, -54], [138, -182], [98, -228], [-20, -68], [-70, 228],
  [260, 30], [-130, -150], [242, 90], [-250, 6], [-206, -118], [210, 144], [-220, 126], [-118, -58],
  [224, 70], [-26, 178], [66, -18], [-218, 14], [-172, -136], [46, -76], [-162, -90], [-18, 20],
];

/** Broken walls: centre, length and heading in degrees (0 runs north-south). */
const RUINS: readonly (readonly [number, number, number, number])[] = [
  [-70, 40, 6, 20], [-80, -60, 5, 100], [-30, 60, 4.5, 60], [40, 70, 6, 150], [70, 60, 5, 30],
  [120, 80, 6, 80], [90, 20, 5, 0], [60, 10, 4.5, 90], [100, -12, 6, 45], [140, -20, 5, 120],
  [60, -120, 6, 0], [-20, -192, 5, 30], [-80, -112, 6, 135], [-130, -90, 5, 70], [-150, 100, 6, 10],
  [-90, 182, 5, 100], [0, 162, 6, 80], [80, 172, 5, 40], [170, 92, 6, 130], [170, 0, 5, 60],
  [-60, 140, 5, 0], [-190, 130, 5, 45], [130, -70, 4.5, 20], [20, -60, 5, 90],
];

/** Scattered pickups, mostly tucked beside the ruins and clusters above. */
const SCATTERED: readonly (readonly [number, number, 'weapon' | 'heal' | 'armor' | 'ammo' | 'any'])[] = [
  [-68, 37, 'weapon'], [-82, -63, 'ammo'], [-33, 62, 'any'], [43, 72, 'heal'], [123, 82, 'weapon'],
  [87, 22, 'ammo'], [103, -10, 'any'], [63, -122, 'weapon'], [-17, -194, 'heal'], [-77, -114, 'any'],
  [-147, 102, 'weapon'], [-87, 180, 'ammo'], [3, 160, 'armor'], [83, 174, 'any'], [173, 94, 'heal'],
  [173, 2, 'ammo'], [-102, -68, 'weapon'], [-92, 65, 'any'], [-21, 145, 'weapon'], [45, 151, 'ammo'],
  [195, 64, 'armor'], [131, -129, 'weapon'], [-27, -169, 'any'], [-187, -79, 'weapon'], [-209, 95, 'heal'],
  [5, 254, 'weapon'], [-19, -229, 'ammo'], [215, 24, 'any'], [-235, 10, 'weapon'], [0, -258, 'heal'],
  [232, -62, 'any'], [-40, 252, 'ammo'], [72, 232, 'weapon'], [153, -43, 'heal'], [83, -147, 'armor'],
  [-113, -175, 'weapon'], [-176, 168, 'weapon'], [57, 236, 'any'], [205, -27, 'armor'], [-233, -45, 'any'],
  [28, -112, 'ammo'], [-62, -98, 'any'], [79, 14, 'weapon'], [-160, -55, 'heal'], [14, 133, 'any'],
];

const SCATTERED_CACHES: readonly (readonly [number, number])[] = [
  [-92, 65], [46, 152], [131, -135], [-103, -133], [195, 60], [-206, 94], [-19, -227], [65, -219],
  [-173, 170], [204, -34], [-113, -181], [-232, 14],
];

const SCATTERED_NODES: readonly (readonly [number, number])[] = [
  [-60, 45], [72, 66], [-96, -52], [140, 60], [22, -108], [-70, 190], [116, -118], [-150, -90],
];

export function buildWilds(b: MapBuilder, rng: Rng): void {
  for (const path of PATHS) b.reservePath(path, 1.8);
  // Hut contents come first so nothing is scattered into their doorways.
  HUTS.forEach((site, i) => {
    hut(b, site);
    const y = b.ground(site.x, site.z);
    b.loot(site.x - 0.6, y, site.z + 0.3, i % 3 === 0 ? 'weapon' : 'any', null);
    if (i % 4 === 1) b.cache(site.x + 1.4, y, site.z - 1.2, i);
  });
  for (const site of MESAS) {
    mesa(b, site);
    const top = b.ground(site.x, site.z) + site.height;
    b.loot(site.x, top, site.z, site.height > 3 ? 'weapon' : 'any', null);
  }

  for (const [x, z, length, degrees] of RUINS) {
    lowWall(b, x, z, length, (degrees * Math.PI) / 180);
    b.reserve(x, z, length / 2);
  }
  for (const [cx, cz] of ROCK_CLUSTERS) boulders(b, rng, cx, cz);

  for (const [x, z, role] of SCATTERED) {
    const p = b.openGround(x, z);
    b.loot(p.x, p.y, p.z, role, null);
  }
  for (const [x, z] of SCATTERED_CACHES) {
    const p = b.openGround(x, z, 1.2);
    b.cache(p.x, p.y, p.z, rng.float(-Math.PI, Math.PI));
  }
  for (const [x, z] of SCATTERED_NODES) {
    const p = b.openGround(x, z, 1.4);
    b.node(p.x, p.y, p.z, rng.float(0, Math.PI));
  }
}

/** Two to four boulders around a point, from vaultable stones to head-high cover. */
function boulders(b: MapBuilder, rng: Rng, cx: number, cz: number): void {
  const count = rng.int(2, 4);
  const spin = rng.float(0, Math.PI * 2);
  for (let i = 0; i < count; i++) {
    const angle = spin + (i / count) * Math.PI * 2;
    const reach = rng.float(2.2, 4.2);
    const x = cx + Math.cos(angle) * reach;
    const z = cz + Math.sin(angle) * reach;
    const hx = rng.float(0.7, 1.7);
    const hz = rng.float(0.6, 1.3);
    const height = rng.weighted([
      { value: 0.9, weight: 3 },
      { value: 1.3, weight: 3 },
      { value: 2.2, weight: 2 },
    ]);
    const yaw = rng.float(0, Math.PI);
    const span = Math.hypot(hx, hz);
    const inWater = b.ground(x, z) < 0.6 || Math.abs(x - gorgeAt(z).x) < gorgeAt(z).half + 2;
    if (inWater || !b.unreserved(x, z, span) || !b.unobstructed(x, z, span + 0.9)) continue;
    rock(b, x, z, hx, hz, height, yaw);
    // Now and then a slab of rubble lies against the big stones.
    if (height > 2 && rng.chance(0.5)) {
      const sx = x + Math.cos(angle) * (span + 0.9);
      const sz = z + Math.sin(angle) * (span + 0.9);
      if (b.unreserved(sx, sz, 0.8) && b.unobstructed(sx, sz, 0.9)) {
        b.add(block(sx, sz, 0.7, 0.45, b.lowGround(sx, sz, 0.7, 0.7) - 0.3, b.ground(sx, sz) + 0.55, yaw + 0.6, MAT.rock));
      }
    }
  }
}
