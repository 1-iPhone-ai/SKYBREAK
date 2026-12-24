/**
 * Fixed coordinates of the SKYBREAK island. Terrain shaping, structures and the
 * practice/drill layouts all read from here so they stay aligned.
 * +X east, +Z south, +Y up.
 */
import type { Landmark } from './types';

export const HALF = 320;
export const RES = 1;
export const WATER_LEVEL = 0;
export const PLATEAU = 12;

/** Prevailing wind: the unit XZ direction the air moves toward (east-north-east). */
export const WIND = { x: 0.944, z: -0.33 } as const;

export const LANDMARKS: readonly Landmark[] = [
  {
    id: 'gorge',
    name: 'Splitwater Gorge',
    x: 0,
    z: 15,
    radius: 85,
    purpose: 'Central mast and exposed shortcut; a slower, sheltered route runs beneath the dam.',
  },
  {
    id: 'quay',
    name: 'Copper Quay',
    x: 137,
    z: 170,
    radius: 55,
    purpose: 'Tight warehouse fights, breakable bays and a waterfront flank.',
  },
  {
    id: 'sunspire',
    name: 'Sunspire Array',
    x: 90,
    z: -65,
    radius: 55,
    purpose: 'Elevated precision lanes and a mast that opens rooftop access.',
  },
  {
    id: 'mossbank',
    name: 'Mossbank Terraces',
    x: -150,
    z: 20,
    radius: 65,
    purpose: 'A quiet landing with winding irrigation channels and plenty of salvage.',
    quiet: true,
  },
];

// ---------------------------------------------------------------------------
// Water and earthworks
// ---------------------------------------------------------------------------

/** Gorge centreline: at `z`, the channel is centred on `x` and `half` metres wide each side. */
export const GORGE_PATH: readonly { z: number; x: number; half: number }[] = [
  { z: -320, x: 22, half: 17 },
  { z: -255, x: 14, half: 14 },
  { z: -200, x: 0, half: 12 },
  { z: -162, x: -8, half: 12 },
  { z: -138, x: -8, half: 12 },
  { z: -105, x: 0, half: 13 },
  { z: -62, x: 0, half: 12 },
  { z: -32, x: -4, half: 13 },
  { z: 14, x: -4, half: 13 },
  { z: 40, x: 2, half: 13 },
  { z: 68, x: 6, half: 13 },
  { z: 96, x: 6, half: 13 },
  { z: 135, x: -6, half: 14 },
  { z: 190, x: -10, half: 13 },
  { z: 250, x: 2, half: 15 },
  { z: 320, x: 10, half: 18 },
];
export const GORGE_BED = -6;
/** Horizontal run of the gorge walls: small values make them sheer. */
export const GORGE_WALL_RUN = 2.5;

/** Sloped gullies cut into one gorge wall so swimmers can climb out. */
export const GORGE_EXITS: readonly { z: number; side: 1 | -1 }[] = [
  { z: 40, side: 1 },
  { z: -105, side: -1 },
];

/** Dry ravine between Sunspire and the north bluff, open to the gorge at its west end. */
export const RAVINE = { z: -56, half: 6, bed: 5, x0: 4, x1: 116, rampStart: 96, wallRun: 1.8 } as const;

export const HARBOR_DEPTH = -5;

/** Copper Quay's basin: overlapping capsules along the waterfront and out to sea. */
export const HARBOR: readonly { line: readonly (readonly [number, number])[]; radius: number }[] = [
  { line: [[108, 212], [186, 212]], radius: 18 },
  { line: [[187, 140], [187, 212]], radius: 21 },
  { line: [[188, 212], [232, 246]], radius: 24 },
];

export interface Channel {
  points: readonly (readonly [number, number])[];
  depth: number;
}

/** Irrigation and drainage trenches (about 1 m deep, walkable or mantle-able). */
export const CHANNELS: readonly Channel[] = [
  // Mossbank irrigation.
  { depth: 1, points: [[-132, -40], [-129, -20], [-136, 4], [-129, 26], [-134, 50], [-131, 78]] },
  { depth: 1, points: [[-172, -40], [-167, -16], [-176, 10], [-170, 34], [-175, 68]] },
  { depth: 1, points: [[-106, 30], [-124, 35], [-148, 27], [-166, 23], [-192, 31]] },
  // Drainage across open ground.
  { depth: 1, points: [[-92, 42], [-70, 56], [-46, 62], [-34, 74]] },
  { depth: 1, points: [[42, 100], [61, 115], [88, 136]] },
  { depth: 1, points: [[112, -6], [132, 6], [160, 4], [176, 14]] },
  { depth: 1, points: [[-84, -108], [-66, -130], [-58, -160]] },
  // The drill arena's east flank.
  { depth: 1, points: [[-75, 112], [-76, 130], [-75, 148]] },
];

/** Gravel tracks linking the landmarks (surface only). */
export const PATHS: readonly (readonly (readonly [number, number])[])[] = [
  [[-86, -10], [-98, -7], [-112, -4]],
  [[-12, 106], [-40, 96], [-80, 80], [-108, 56]],
  [[24, 106], [48, 118], [80, 140], [104, 146]],
  [[128, 140], [120, 100], [104, 40], [86, -16]],
  [[58, -28], [36, -16], [24, -12]],
  [[-24, -150], [-60, -130], [-100, -96], [-112, -52], [-112, -30]],
  [[8, -150], [40, -140], [58, -100]],
];

export const HILLS: readonly { x: number; z: number; height: number; radius: number }[] = [
  { x: -175, z: 165, height: 7, radius: 45 },
  { x: -115, z: -178, height: 8, radius: 42 },
  { x: 205, z: -30, height: 6, radius: 38 },
  { x: -232, z: -48, height: 5, radius: 32 },
  { x: 58, z: 238, height: 4, radius: 30 },
];

// ---------------------------------------------------------------------------
// Structure sites (the terrain is levelled beneath them)
// ---------------------------------------------------------------------------

export const DAM = { x0: -11, x1: 23, z0: 76, z1: 86, galleryY: 1, topY: PLATEAU } as const;
export const ARCH = { x0: -23, x1: 7, z0: -154, z1: -146, topY: PLATEAU } as const;
export const QUAY = { x0: 96, x1: 170, z0: 136, z1: 198, floor: 3 } as const;
export const BUNKER = { x0: 90.8, x1: 104, z0: -49, z1: -35, roofY: 19 } as const;

export const TOWER_SITES = {
  splitwater: { x: -18, z: -10, height: 36, width: 2 },
  sunspire: { x: 64, z: -42, height: 28, width: 1.8 },
} as const;

export const DRILL_ARENA = { x: -90, z: 130, radius: 30 } as const;

export type Side = 'n' | 's' | 'e' | 'w';

export interface HutSite {
  x: number;
  z: number;
  door: Side;
  breakable: boolean;
}

/** Small huts that break up the open ground between landmarks. */
export const HUTS: readonly HutSite[] = [
  { x: -62, z: 68, door: 'e', breakable: true },
  { x: -42, z: -94, door: 's', breakable: false },
  { x: 46, z: 44, door: 'w', breakable: true },
  { x: 66, z: 122, door: 'n', breakable: false },
  { x: 152, z: 34, door: 's', breakable: true },
  { x: -72, z: -140, door: 'e', breakable: false },
  { x: 48, z: -170, door: 'w', breakable: true },
  { x: -150, z: -118, door: 's', breakable: false },
  { x: -166, z: 150, door: 'e', breakable: true },
  { x: 176, z: -122, door: 'w', breakable: false },
  { x: 24, z: 200, door: 'w', breakable: true },
  { x: -42, z: 206, door: 'e', breakable: false },
];

export interface MesaSite {
  x: number;
  z: number;
  hx: number;
  hz: number;
  height: number;
  /** Side the permanent access ramp leaves from. */
  ramp: Side;
}

/** Limestone outcrops with a ramp up: small vantage points between landmarks. */
export const MESAS: readonly MesaSite[] = [
  { x: -104, z: -92, hx: 5, hz: 4, height: 3.2, ramp: 's' },
  { x: 108, z: 74, hx: 4.5, hz: 4.5, height: 2.8, ramp: 'w' },
  { x: -122, z: 178, hx: 6, hz: 4, height: 3.5, ramp: 'n' },
  { x: 162, z: -84, hx: 4, hz: 5, height: 3, ramp: 'w' },
  { x: 40, z: 172, hx: 4, hz: 4, height: 2.6, ramp: 'e' },
  { x: -60, z: -195, hx: 5, hz: 5, height: 3, ramp: 's' },
];

export interface Pad {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  /** Rounds the rectangle outward, so a zero-size rectangle becomes a disc. */
  radius?: number;
  /** Level height, or 'local' for the natural height at the centre. */
  height: number | 'local';
  /** Distance over which the levelled ground blends back into the landscape. */
  blend: number;
}

const site = (x: number, z: number, hx: number, hz: number, height: number | 'local', blend: number): Pad => ({
  x0: x - hx,
  x1: x + hx,
  z0: z - hz,
  z1: z + hz,
  height,
  blend,
});

/** Applied in order: later pads win where they overlap. */
export const PADS: readonly Pad[] = [
  { x0: -90, x1: 34, z0: -30, z1: 12, height: PLATEAU, blend: 14 },
  { x0: -30, x1: 40, z0: 66, z1: 112, height: PLATEAU, blend: 10 },
  { x0: -40, x1: 24, z0: -162, z1: -138, height: PLATEAU, blend: 10 },
  { x0: 54, x1: 134, z0: -106, z1: -18, height: PLATEAU, blend: 14 },
  { x0: DRILL_ARENA.x, x1: DRILL_ARENA.x, z0: DRILL_ARENA.z, z1: DRILL_ARENA.z, radius: 34, height: PLATEAU, blend: 12 },
  ...HUTS.map((h) => site(h.x, h.z, 6, 5.5, 'local', 6)),
  ...MESAS.map((m) => {
    const reach = m.height * 1.8;
    const alongX = m.ramp === 'e' || m.ramp === 'w';
    return site(m.x, m.z, m.hx + (alongX ? reach : 0) + 1, m.hz + (alongX ? 0 : reach) + 1, 'local', 6);
  }),
  // Mossbank buildings sit on their own terrace levels.
  { x0: -120, x1: -108, z0: -28, z1: -16, height: PLATEAU, blend: 4 },
  { x0: -117, x1: -107, z0: 39, z1: 49, height: PLATEAU, blend: 3 },
  { x0: -157, x1: -143, z0: 51, z1: 63, height: 8.8, blend: 3 },
  { x0: -181, x1: -171, z0: -27, z1: -17, height: 7.2, blend: 3 },
  { x0: QUAY.x0, x1: QUAY.x1, z0: QUAY.z0, z1: QUAY.z1, height: QUAY.floor, blend: 28 },
];
