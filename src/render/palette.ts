/**
 * The island's colours. Values are authored in sRGB and converted to linear
 * working space by THREE.Color, so vertex colours and uniforms match.
 */
import { Color } from 'three';

export const col = (hex: string | number): Color => new Color(hex);

export const PALETTE = {
  // Sky and atmosphere
  skyZenith: col('#2f77c4'),
  skyMid: col('#73b6e0'),
  skyHorizon: col('#cfe7e6'),
  haze: col('#bcd8dc'),
  sun: col('#fff1d0'),
  hemiSky: col('#cfe6ff'),
  hemiGround: col('#a08a68'),
  cloud: col('#ffffff'),
  stormDark: col('#241f36'),
  stormMid: col('#524674'),
  stormEdge: col('#bdf3ff'),
  stormFog: col('#5a5072'),

  // Water
  waterShallow: col('#43d6c6'),
  waterMid: col('#119aa6'),
  waterDeep: col('#0a4766'),
  foam: col('#eafffa'),

  // Terrain
  grassA: col('#7f9750'),
  grassB: col('#a7a862'),
  grassDry: col('#b8ab6c'),
  limestone: col('#d9cdb0'),
  limestoneB: col('#c6b899'),
  cliff: col('#cdbf9f'),
  cliffDark: col('#a9987a'),
  sand: col('#e8d29d'),
  sandWet: col('#c2a87a'),
  gravel: col('#afa594'),
  seabed: col('#56807a'),
  seabedDeep: col('#2d5660'),
  metalGround: col('#8c959c'),
  woodGround: col('#a68560'),

  // Structures
  copper: col('#b86c40'),
  copperDark: col('#86492f'),
  copperLight: col('#d8925c'),
  verdigris: col('#5f9f8c'),
  metal: col('#8e99a2'),
  metalDark: col('#4a545c'),
  wood: col('#9c7250'),
  woodDark: col('#6b4b34'),
  deck: col('#b48e66'),
  white: col('#ece8de'),
  concrete: col('#bdb5a2'),
  slate: col('#58636c'),
  terracotta: col('#b5583e'),
  black: col('#1c1f24'),

  // Accents
  cyan: col('#38e1ff'),
  amber: col('#ffb43a'),
  coral: col('#ef5f45'),
  red: col('#ff4545'),
  blue: col('#48b4ff'),
  gold: col('#ffc444'),
  green: col('#63e08a'),
} as const;

/** Bright fabric used for ribbons, flags, windsocks and wingsuit panels. */
export const FABRIC = [col('#ff5f4a'), col('#ffb31f'), col('#19c3b4'), col('#f4ede0'), col('#c94fd0'), col('#3d8bff')];

/** The local player: pale suit with a cyan accent (also their wing and trail colour). */
export const LOCAL_SUIT = col('#f4f0e2');
export const LOCAL_ACCENT = col('#19c4dc');
