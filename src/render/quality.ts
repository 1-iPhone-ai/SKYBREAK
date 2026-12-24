/** Quality presets: pixel ratio, shadows, vegetation, draw distance and effect pools. */
import type { Quality } from '../app/settings';

export interface QualityPreset {
  id: Quality;
  pixelRatioCap: number;
  /** Shadow map resolution; 0 disables shadows. */
  shadowSize: number;
  /** Half size of the shadow frustum around the camera focus (metres). */
  shadowExtent: number;
  /** Multiplier on procedural grass clumps per square metre. */
  grassDensity: number;
  grassRadius: number;
  /** Terrain uses full resolution inside this distance. */
  terrainDetail: number;
  fogNear: number;
  fogFar: number;
  /** Capacity of each particle pool. */
  particles: number;
  tracers: number;
  debris: number;
  /** Characters beyond this distance use the low-detail silhouette. */
  characterDetail: number;
  /** Small decor (shrubs, sparse props) is hidden beyond this distance. */
  decorDistance: number;
  antialias: boolean;
}

export const QUALITY: Record<Quality, QualityPreset> = {
  low: {
    id: 'low',
    pixelRatioCap: 1,
    shadowSize: 0,
    shadowExtent: 30,
    grassDensity: 0.35,
    grassRadius: 30,
    terrainDetail: 70,
    fogNear: 190,
    fogFar: 800,
    particles: 384,
    tracers: 48,
    debris: 60,
    characterDetail: 60,
    decorDistance: 110,
    antialias: false,
  },
  medium: {
    id: 'medium',
    pixelRatioCap: 1.25,
    shadowSize: 1024,
    shadowExtent: 34,
    grassDensity: 0.7,
    grassRadius: 46,
    terrainDetail: 100,
    fogNear: 260,
    fogFar: 1100,
    particles: 1024,
    tracers: 96,
    debris: 160,
    characterDetail: 95,
    decorDistance: 180,
    antialias: true,
  },
  high: {
    id: 'high',
    pixelRatioCap: 1.5,
    shadowSize: 2048,
    shadowExtent: 44,
    grassDensity: 1,
    grassRadius: 64,
    terrainDetail: 140,
    fogNear: 320,
    fogFar: 1400,
    particles: 2048,
    tracers: 160,
    debris: 320,
    characterDetail: 140,
    decorDistance: 260,
    antialias: true,
  },
};
