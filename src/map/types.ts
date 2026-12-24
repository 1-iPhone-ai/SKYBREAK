/**
 * Authored island data consumed by the simulation, navigation and renderer.
 * The layout is fixed and hand-authored; loot, flight path and storm vary by seed.
 */
import type { Vec3 } from '../shared/math';
import type { LootContent, Ruleset } from '../sim/types';
import type { ColliderDef } from '../sim/world/collider';
import type { Terrain } from '../sim/world/terrain';

export interface Landmark {
  id: 'gorge' | 'quay' | 'sunspire' | 'mossbank' | string;
  name: string;
  x: number;
  z: number;
  radius: number;
  /** Short gameplay purpose, shown on the map screen. */
  purpose: string;
  /** A low-risk landing: fewer bots make for it. */
  quiet?: boolean;
}

export interface LootSpot {
  x: number;
  y: number;
  z: number;
  /** Landmark id, or null for scattered spots. */
  landmark: string | null;
  /** 'weapon' spots guarantee a weapon with ammo; 'heal' guarantees healing. */
  role: 'weapon' | 'heal' | 'armor' | 'ammo' | 'any';
}

export interface CacheSpot {
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export interface DestructibleDef {
  id: number;
  kind: 'wall' | 'roof' | 'support' | 'crate' | 'panel';
  hp: number;
  colliders: ColliderDef[];
  /** Collapses when fewer than `min` of these destructibles survive. */
  requires?: { ids: number[]; min: number };
  /** Cover left behind after destruction. */
  rubble?: ColliderDef[];
  label?: string;
}

export interface BraceDef {
  symbol: '▲' | '●' | '■' | '◆';
  /** e.g. "North brace". */
  label: string;
  collider: ColliderDef;
}

export interface FallDef {
  /** Yaw pointing from the hinge toward where the mast lands. */
  azimuth: number;
  /** Final tilt from vertical in radians (PI/2 = flat on the ground). */
  angle: number;
  /** Walkable collision once settled (mast deck plus low side rails). */
  colliders: ColliderDef[];
  /** Ground polygon warned during the fall and previewed when aiming at the brace. */
  footprint: { x: number; z: number }[];
  /** Waypoints along the walkable top from the hinge end to the far end. */
  path: Vec3[];
  /** Short contextual hint about the trade-off. */
  hint: string;
  /** Short name for HUD messages, e.g. "North bridge". */
  name: string;
}

export interface TowerDef {
  id: number;
  name: string;
  /** Hinge point at the foot of the mast. */
  base: Vec3;
  height: number;
  width: number;
  /** Lift column while standing. */
  updraft: { x: number; z: number; y0: number; y1: number; radius: number };
  /** Colliders present only while standing (mast trunk and perch platform). */
  standing: ColliderDef[];
  braces: [BraceDef, BraceDef];
  falls: [FallDef, FallDef];
}

export interface SalvageNodeDef {
  id: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
}

export type DecorKind =
  | 'grass'
  | 'shrub'
  | 'pine'
  | 'rotor'
  | 'ribbon'
  | 'flag'
  | 'lamp'
  | 'sign'
  | 'pipe'
  | 'buoy'
  | 'boat'
  | 'windsock'
  | 'mirror'
  | 'crane';

export interface DecorDef {
  kind: DecorKind;
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  text?: string;
}

/** Axis-aligned volume used by practice objectives. */
export interface Zone {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

export interface PracticeLayout {
  spawn: Vec3;
  spawnYaw: number;
  /** Named volumes along the course for objective detection. */
  zones: {
    start: Zone;
    beam: Zone;
    beyondBeam: Zone;
    deck: Zone;
    buildArea: Zone;
    rail: Zone;
    beyondRail: Zone;
    turbine: Zone;
    lift: Zone;
    span: Zone;
    cover: Zone;
  };
  salvageNodeId: number;
  /** Stationary or moving targets (moving targets oscillate between a and b). */
  targets: { a: Vec3; b: Vec3; speed: number }[];
  /** Loaded weapons and supplies laid out on a rack. */
  rack: { pos: Vec3; content: LootContent }[];
  /** Interactable switches to change the practice ruleset. */
  switches: { pos: Vec3; ruleset: Ruleset }[];
  /** A rival bot that uses the lift. */
  rival: { spawn: Vec3; spawnYaw: number };
  /** Which tower the course asks the player to break, and which tower's lift to use. */
  breakTower: number;
  liftTower: number;
}

export interface DrillLayout {
  playerSpawn: Vec3;
  playerYaw: number;
  botSpawn: Vec3;
  botYaw: number;
  /** Fight area radius around the midpoint; the bot retreats within it. */
  radius: number;
}

export interface MapData {
  terrain: Terrain;
  waterLevel: number;
  colliders: ColliderDef[];
  destructibles: DestructibleDef[];
  towers: TowerDef[];
  salvageNodes: SalvageNodeDef[];
  caches: CacheSpot[];
  lootSpots: LootSpot[];
  landmarks: Landmark[];
  decor: DecorDef[];
  /** Circles where players may not build (tower hinges). */
  protectedZones: { x: number; z: number; radius: number }[];
  practice: PracticeLayout;
  drill: DrillLayout;
}
