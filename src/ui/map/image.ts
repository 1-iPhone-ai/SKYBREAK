/**
 * The island picture used by the minimap and full map: terrain colours with
 * hill shading plus the authored structures, built once per map. Destructible
 * cover and wind masts are drawn on a second layer that follows the match.
 */
import type { MapData } from '../../map/types';
import type { Sim } from '../../sim/sim';
import type { Surface } from '../../sim/types';
import type { ColliderDef, VisualKind } from '../../sim/world/collider';

export interface MapBounds {
  minX: number;
  minZ: number;
  size: number;
}

export interface MapImage {
  canvas: HTMLCanvasElement;
  bounds: MapBounds;
}

const RESOLUTION = 1024;

type Rgb = [number, number, number];

const SURFACE_COLOR: Record<Surface, Rgb> = {
  sand: [214, 196, 148],
  grass: [110, 140, 98],
  stone: [178, 172, 156],
  gravel: [160, 150, 130],
  wood: [152, 118, 82],
  metal: [130, 146, 152],
  water: [34, 112, 122],
};

const SHALLOW: Rgb = [42, 134, 140];
const DEEP: Rgb = [10, 50, 63];

export const STRUCTURE_COLOR: Partial<Record<VisualKind, string>> = {
  limestone: '#ece3cf',
  stone: '#a7a193',
  rock: '#8a8478',
  copper: '#c9763e',
  metal: '#7f8f97',
  wood: '#9c7650',
  crate: '#b08a58',
  deck: '#c2a474',
  walkway: '#c9ad7d',
  rail: '#d9c9a3',
  warehouse: '#c07a4c',
  roof: '#a85c36',
  dam: '#d8cfb5',
  turbine: '#cf7f45',
  solar: '#3b6a84',
  tank: '#a9bdc3',
  bunker: '#8f8674',
  sandbag: '#a3987c',
  channel: '#3f9aa0',
  beam: '#b9774a',
  mast: '#e8975a',
  panel: '#b8aa8a',
  rubble: '#77705f',
};

/** Square world bounds around everything above water, with a margin of sea. */
function landBounds(map: MapData): MapBounds {
  const { terrain, waterLevel } = map;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (let z = -terrain.half; z <= terrain.half; z += 4) {
    for (let x = -terrain.half; x <= terrain.half; x += 4) {
      if (terrain.heightAt(x, z) <= waterLevel) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minZ = Math.min(minZ, z);
      maxZ = Math.max(maxZ, z);
    }
  }
  if (!Number.isFinite(minX)) return { minX: -terrain.half, minZ: -terrain.half, size: terrain.half * 2 };
  const size = Math.max(maxX - minX, maxZ - minZ) + 32;
  return { minX: (minX + maxX) / 2 - size / 2, minZ: (minZ + maxZ) / 2 - size / 2, size };
}

function terrainPixels(map: MapData, bounds: MapBounds, n: number): ImageData {
  const { terrain, waterLevel } = map;
  const step = bounds.size / n;
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) heights[j * n + i] = terrain.heightAt(bounds.minX + (i + 0.5) * step, bounds.minZ + (j + 0.5) * step);
  }
  const image = new ImageData(n, n);
  const out = image.data;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      const h = heights[k]!;
      let color: Rgb;
      let shade = 1;
      if (h <= waterLevel) {
        const depth = Math.min(1, (waterLevel - h) / 6);
        color = [0, 1, 2].map((c) => SHALLOW[c]! + (DEEP[c]! - SHALLOW[c]!) * depth) as Rgb;
      } else {
        const x = bounds.minX + (i + 0.5) * step;
        const z = bounds.minZ + (j + 0.5) * step;
        color = SURFACE_COLOR[terrain.surfaceAt(x, z)];
        const west = heights[j * n + Math.max(0, i - 1)]!;
        const north = heights[Math.max(0, j - 1) * n + i]!;
        // Light from the north-west: faces rising toward it are darker.
        shade = 1 + Math.max(-0.32, Math.min(0.32, ((h - west) + (h - north)) / (step * 2.2)));
        shade *= 0.94 + Math.min(0.16, Math.max(0, h - waterLevel) / 120);
        if (Math.floor(h / 4) !== Math.floor(west / 4) || Math.floor(h / 4) !== Math.floor(north / 4)) shade *= 0.88;
      }
      out[k * 4] = color[0] * shade;
      out[k * 4 + 1] = color[1] * shade;
      out[k * 4 + 2] = color[2] * shade;
      out[k * 4 + 3] = 255;
    }
  }
  return image;
}

/** Draws one collider footprint in world units (the context is already in world space). */
export function drawFootprint(ctx: CanvasRenderingContext2D, def: ColliderDef, fill: string, minHalf: number): void {
  const hx = Math.max(minHalf, def.hx);
  const hz = Math.max(minHalf, def.hz);
  ctx.save();
  ctx.translate(def.x, def.z);
  ctx.rotate(-(def.yaw ?? 0));
  ctx.fillStyle = fill;
  ctx.fillRect(-hx, -hz, hx * 2, hz * 2);
  ctx.restore();
}

/** A canvas in world coordinates covering the bounds. */
export function worldCanvas(bounds: MapBounds): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = RESOLUTION;
  const ctx = canvas.getContext('2d')!;
  const k = RESOLUTION / bounds.size;
  ctx.setTransform(k, 0, 0, k, -bounds.minX * k, -bounds.minZ * k);
  return { canvas, ctx };
}

const cache = new WeakMap<MapData, MapImage>();

export function mapImage(map: MapData): MapImage {
  const hit = cache.get(map);
  if (hit) return hit;
  const bounds = landBounds(map);
  const { canvas, ctx } = worldCanvas(bounds);
  ctx.putImageData(terrainPixels(map, bounds, RESOLUTION), 0, 0);
  const solid = map.colliders.filter((c) => STRUCTURE_COLOR[c.visual]).sort((a, b) => Math.max(a.y0, a.y1) - Math.max(b.y0, b.y1));
  for (const def of solid) {
    // A small drop shadow lifts structures off the ground.
    drawFootprint(ctx, { ...def, x: def.x + 1.2, z: def.z + 1.2 }, 'rgba(4, 24, 30, 0.35)', 0.7);
    drawFootprint(ctx, def, STRUCTURE_COLOR[def.visual]!, 0.7);
  }
  const image = { canvas, bounds };
  cache.set(map, image);
  return image;
}

/** Destructible cover, rubble and masts (standing or fallen) as the match has them. */
export function paintDynamic(ctx: CanvasRenderingContext2D, sim: Sim): void {
  for (const def of sim.map.destructibles) {
    const destroyed = sim.env.destructibles.get(def.id)?.destroyed === true;
    const parts = destroyed ? (def.rubble ?? []) : def.colliders;
    for (const c of parts) drawFootprint(ctx, c, destroyed ? STRUCTURE_COLOR.rubble! : (STRUCTURE_COLOR[c.visual] ?? '#c9b78f'), 0.6);
  }
  for (const tower of sim.map.towers) {
    const state = sim.env.towers.find((t) => t.id === tower.id);
    const fall = state && state.phase === 'fallen' && state.direction !== null ? tower.falls[state.direction] : null;
    if (fall) {
      for (const c of fall.colliders) drawFootprint(ctx, c, '#e8975a', 1.2);
      continue;
    }
    ctx.save();
    ctx.translate(tower.base.x, tower.base.z);
    ctx.fillStyle = '#e8975a';
    ctx.strokeStyle = '#06222a';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(4, tower.width / 2 + 1), 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-5, 0);
    ctx.lineTo(5, 0);
    ctx.moveTo(0, -5);
    ctx.lineTo(0, 5);
    ctx.stroke();
    ctx.restore();
  }
}
