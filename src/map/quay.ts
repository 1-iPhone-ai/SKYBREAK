/**
 * Copper Quay: three warehouses with breakable bays on columns, container
 * alleys, a crane and a low timber dock that flanks along the waterline.
 */
import { clamp, v3 } from '../shared/math';
import { STRUCTURE_HP } from '../sim/tuning';
import type { ColliderDef } from '../sim/world/collider';
import { MAT, block, box, slope, type Material, type MapBuilder } from './builder';
import { QUAY } from './layout';
import { DOWNWIND_YAW, container, crate } from './structures';

/** One 4 m stretch of warehouse wall. */
type Module = 'solid' | 'panel' | 'door' | 'window';

interface Warehouse {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** Roof sections along x, each carried by four columns. */
  bays: number;
  north: Module[];
  south: Module[];
  west: Module[];
  east: Module[];
  /** End wall whose panels come down when either of its corner columns breaks. */
  fragile?: 'east' | 'west';
}

const FLOOR = QUAY.floor;
const WALL_HEIGHT = 4.5;
const WALL_T = 0.35;

const WAREHOUSES: readonly Warehouse[] = [
  {
    x0: 108,
    x1: 132,
    z0: 146,
    z1: 162,
    bays: 3,
    north: ['solid', 'panel', 'door', 'panel', 'window', 'panel'],
    south: ['panel', 'solid', 'panel', 'door', 'panel', 'solid'],
    west: ['solid', 'door', 'panel', 'solid'],
    east: ['panel', 'door', 'panel', 'panel'],
    fragile: 'east',
  },
  {
    x0: 144,
    x1: 164,
    z0: 146,
    z1: 170,
    bays: 2,
    north: ['solid', 'door', 'panel', 'panel', 'solid'],
    south: ['panel', 'door', 'panel', 'window', 'solid'],
    west: ['solid', 'panel', 'door', 'panel', 'window', 'solid'],
    east: ['solid', 'panel', 'panel', 'door', 'panel', 'solid'],
  },
  {
    x0: 110,
    x1: 130,
    z0: 174,
    z1: 190,
    bays: 2,
    north: ['solid', 'door', 'panel', 'panel', 'solid'],
    south: ['panel', 'door', 'panel', 'panel', 'solid'],
    west: ['window', 'panel', 'door', 'solid'],
    east: ['solid', 'door', 'panel', 'panel'],
    fragile: 'east',
  },
];

function column(b: MapBuilder, x: number, z: number): number {
  return b.destructible('support', STRUCTURE_HP.support, [
    box(x - 0.25, x + 0.25, FLOOR, FLOOR + WALL_HEIGHT, z - 0.25, z + 0.25, MAT.copper),
  ]);
}

/** Lays one side of a warehouse; `span` turns along-wall ranges into boxes. */
function side(
  b: MapBuilder,
  modules: Module[],
  from: number,
  to: number,
  span: (a: number, c: number, y0: number, y1: number, m: Material) => ColliderDef,
  rubbleAt: (a: number, c: number) => ColliderDef,
  requires: { ids: number[]; min: number } | undefined,
): void {
  const width = (to - from) / modules.length;
  const top = FLOOR + WALL_HEIGHT;
  const base = FLOOR - 0.2;
  modules.forEach((kind, i) => {
    const a = from + i * width;
    const c = a + width;
    const wall = (p: number, q: number, y0: number, y1: number) => b.add(span(p, q, y0, y1, MAT.warehouse));
    switch (kind) {
      case 'solid':
        wall(a, c, base, top);
        break;
      case 'door':
        wall(a, a + 0.7, base, top);
        wall(c - 0.7, c, base, top);
        wall(a + 0.7, c - 0.7, FLOOR + 3, top);
        break;
      case 'window':
        wall(a, c, base, FLOOR + 1.1);
        wall(a, c, FLOOR + 2.5, top);
        wall(a, a + 0.6, FLOOR + 1.1, FLOOR + 2.5);
        wall(c - 0.6, c, FLOOR + 1.1, FLOOR + 2.5);
        break;
      case 'panel':
        b.destructible('panel', STRUCTURE_HP.panel, [span(a + 0.02, c - 0.02, base, top, MAT.panel)], {
          rubble: [rubbleAt(a, c)],
          ...(requires ? { requires } : {}),
        });
        break;
    }
  });
}

function warehouse(b: MapBuilder, w: Warehouse): void {
  const top = FLOOR + WALL_HEIGHT;
  const width = w.x1 - w.x0;
  const xs = Array.from({ length: w.bays + 1 }, (_, i) => clamp(w.x0 + (width * i) / w.bays, w.x0 + 0.6, w.x1 - 0.6));
  const north = xs.map((x) => column(b, x, w.z0 + 0.6));
  const south = xs.map((x) => column(b, x, w.z1 - 0.6));

  const corners = (i: number) => ({ ids: [north[i]!, south[i]!], min: 2 });
  const h = WALL_T / 2;
  // Walls running along x (north/south) and along z (west/east). `inward` points into the room.
  const alongX = (z: number, inward: 1 | -1, modules: Module[]) =>
    side(
      b,
      modules,
      w.x0,
      w.x1,
      (a, c, y0, y1, m) => box(a, c, y0, y1, z - h, z + h, m),
      (a, c) => block((a + c) / 2 - 0.4, z + inward * 0.55, (c - a) * 0.3, 0.45, FLOOR, FLOOR + 0.8, 0.12 * inward, MAT.rubble),
      undefined,
    );
  const alongZ = (x: number, inward: 1 | -1, modules: Module[], requires: { ids: number[]; min: number } | undefined) =>
    side(
      b,
      modules,
      w.z0,
      w.z1,
      (a, c, y0, y1, m) => box(x - h, x + h, y0, y1, a, c, m),
      (a, c) => block(x + inward * 0.55, (a + c) / 2 + 0.3, 0.45, (c - a) * 0.3, FLOOR, FLOOR + 0.8, -0.14 * inward, MAT.rubble),
      requires,
    );
  alongX(w.z0, 1, w.north);
  alongX(w.z1, -1, w.south);
  alongZ(w.x0, 1, w.west, w.fragile === 'west' ? corners(0) : undefined);
  alongZ(w.x1, -1, w.east, w.fragile === 'east' ? corners(w.bays) : undefined);

  const depth = w.z1 - w.z0;
  for (let i = 0; i < w.bays; i++) {
    const a = w.x0 + (width * i) / w.bays;
    const c = w.x0 + (width * (i + 1)) / w.bays;
    b.destructible('roof', STRUCTURE_HP.roof, [box(a, c, top, top + 0.3, w.z0, w.z1, MAT.roof)], {
      requires: { ids: [north[i]!, north[i + 1]!, south[i]!, south[i + 1]!], min: 3 },
      // Fallen roof sections: chest-low chunks that become cover in the open bay.
      rubble: [
        block(a + (c - a) * 0.3, w.z0 + depth * 0.33, 0.9, 0.55, FLOOR, FLOOR + 0.9, 0.5, MAT.rubble),
        block(a + (c - a) * 0.68, w.z0 + depth * 0.68, 0.55, 1.0, FLOOR, FLOOR + 0.9, 0.3, MAT.rubble),
      ],
    });
  }
}

/** Chest-high shelving and crates inside the warehouses, clear of the doorways. */
function interiors(b: MapBuilder): void {
  for (const [x, z] of [
    [115, 155],
    [149, 155],
    [159, 160.5],
    [122.5, 184],
  ] as const) {
    b.add(box(x - 2, x + 2, FLOOR, FLOOR + 1.4, z - 0.4, z + 0.4, MAT.wood));
  }
  for (const [x, z] of [
    [122, 150.5],
    [126.5, 157],
    [150.5, 164],
    [158, 150.5],
    [113, 178],
    [126, 186],
  ] as const) {
    crate(b, x, z, FLOOR);
  }
}

/** Alleys, containers (one of them a mantle route to a roof), crane and crates. */
function yard(b: MapBuilder): void {
  container(b, 138, 182, FLOOR, true);
  container(b, 152, 186, FLOOR, false);
  container(b, 138, 163, FLOOR, false);
  container(b, 106.6, 157, FLOOR, false);
  container(b, 166.6, 150, FLOOR, false);
  b.add(box(139.5, 142.5, FLOOR, FLOOR + 2.2, 145, 148, MAT.tank, { climbable: false }));
  b.add(box(118, 122, FLOOR, FLOOR + 1, 193.4, 194.2, MAT.sandbag));
  b.add(box(143, 143.8, FLOOR, FLOOR + 1, 176, 180, MAT.sandbag));

  b.add(box(157.4, 158.6, FLOOR, FLOOR + 14, 192.4, 193.6, MAT.metal, { climbable: false }));
  b.add(box(155.2, 157.4, FLOOR, FLOOR + 1.4, 192.2, 193.8, MAT.metal));
  b.decorate('crane', 158, FLOOR, 193, 0, 1.4);

  for (const [x, z] of [
    [134.2, 150],
    [135.6, 150],
    [142, 172],
    [118, 168],
    [126, 194],
    [150, 175],
    [104, 186],
  ] as const) {
    crate(b, x, z, FLOOR);
  }
}

/** The waterfront flank: a dock two metres below the quay with ramps at both ends. */
function dock(b: MapBuilder): void {
  const z0 = QUAY.z1 + 0.6;
  const z1 = z0 + 4;
  const top = 1;
  b.add(box(106, 164, 0.5, top, z0, z1, MAT.deck));
  for (const x of [108, 162]) b.add(slope(v3(x, top, z1 - 0.1), v3(x, FLOOR, QUAY.z1), 3, MAT.deck));
  // Slipway for swimmers, and a second one on the east basin.
  b.add(slope(v3(135, -1.8, z1 + 5.5), v3(135, top, z1), 3, MAT.deck, { thickness: 0.5 }));
  b.add(slope(v3(QUAY.x1 + 8, -1.8, 170), v3(QUAY.x1, FLOOR, 170), 3, MAT.stone, { thickness: 0.6 }));
  crate(b, 120, z0 + 2, top);
  crate(b, 146, z0 + 2, top);
  b.reservePath(
    [
      [108, 196],
      [108, 200.6],
      [162, 200.6],
      [162, 196],
    ],
    1.5,
  );
}

function loot(b: MapBuilder): void {
  const spot = (x: number, y: number, z: number, role: 'weapon' | 'heal' | 'armor' | 'ammo' | 'any') =>
    b.loot(x, y, z, role, 'quay');
  spot(111.5, FLOOR, 149.5, 'weapon');
  spot(155, FLOOR, 158, 'weapon');
  spot(115, FLOOR, 182.5, 'weapon');
  spot(156, 1, 200.6, 'weapon');
  spot(140, FLOOR, 191, 'weapon');
  spot(128, FLOOR, 153, 'heal');
  spot(125.5, FLOOR, 179, 'heal');
  spot(160, FLOOR, 166, 'armor');
  spot(138, FLOOR, 155, 'ammo');
  spot(103, FLOOR, 170, 'ammo');
  spot(167, FLOOR, 141, 'any');
  spot(121, FLOOR, 196, 'any');
  spot(115, 1, 200.6, 'any');

  b.cache(129, FLOOR, 159, Math.PI);
  b.cache(161.5, FLOOR, 150, -Math.PI / 2);
  b.cache(113, FLOOR, 187, 0);
  b.node(102, FLOOR, 143, 0);
  b.node(167, FLOOR, 190, Math.PI / 2);
  b.node(141, FLOOR, 140, 0.4);
}

function dressing(b: MapBuilder): void {
  b.decorate('sign', 103, FLOOR, 137.5, -Math.PI / 4, 1.4, 'COPPER QUAY');
  for (const x of [100, 116, 132, 148]) b.decorate('lamp', x, FLOOR, QUAY.z1 - 0.6, 0, 1.1);
  for (const z of [144, 160, 186]) b.decorate('lamp', QUAY.x1 - 0.6, FLOOR, z, 0, 1.1);
  b.decorate('windsock', 100, FLOOR, 150, DOWNWIND_YAW, 1.2);
  for (const x of [112, 140, 166]) b.decorate('flag', x, FLOOR, 197.4, DOWNWIND_YAW, 1.2);
  for (const z of [150, 182]) b.decorate('pipe', 133, FLOOR + 3.4, z, 0, 1.5);
  b.decorate('pipe', 143.2, FLOOR + 3.4, 160, 0, 1.5);
  skiff(b, 120, 210, Math.PI / 2, 1.2);
  skiff(b, 152, 212, Math.PI / 2 + 0.2, 1);
  skiff(b, 184, 152, 0.3, 1.1);
  for (const [x, z] of [
    [126, 222],
    [172, 220],
    [196, 188],
    [194, 146],
  ] as const) {
    b.decorate('buoy', x, 0, z, 0, 1);
  }
}

/** A moored boat, with hull and cabin that stop swimmers, sight and shots. */
function skiff(b: MapBuilder, x: number, z: number, yaw: number, s: number): void {
  b.decorate('boat', x, 0, z, yaw, s);
  const length = 2.6 * s;
  const beam = 0.95 * s;
  const deck = 0.44 * s;
  // `from` and `to` run along the boat in half-lengths, bow toward local -z.
  const part = (from: number, to: number, half: number, y0: number, y1: number) => {
    const along = ((from + to) / 2) * length;
    b.add(block(x + Math.sin(yaw) * along, z + Math.cos(yaw) * along, half * beam, ((to - from) / 2) * length, y0, y1, yaw, MAT.hull));
  };
  // The hull narrows to the bow in two steps.
  part(-0.5, 0.85, 0.85, -0.3 * s, deck);
  part(-0.74, -0.5, 0.55, -0.3 * s, deck);
  part(-0.92, -0.74, 0.25, -0.3 * s, deck);
  // The cabin.
  part(0.15, 0.55, 0.5, deck, 1.16 * s);
}

export function buildQuay(b: MapBuilder): void {
  for (const w of WAREHOUSES) warehouse(b, w);
  interiors(b);
  yard(b);
  dock(b);
  loot(b);
  dressing(b);
}
