import type { Vec3 } from '../../shared/math';
import type { Surface } from '../types';

export const SURFACES: readonly Surface[] = ['stone', 'grass', 'sand', 'metal', 'wood', 'water', 'gravel'];

/** Height used outside the authored area (open sea floor). */
export const SEABED = -8;

/**
 * Square heightfield centred on the origin. Samples are `res` metres apart.
 * Bilinear interpolation; identical in the browser and in headless runs.
 */
export class Terrain {
  readonly half: number;
  readonly res: number;
  readonly n: number;
  readonly heights: Float32Array;
  readonly surfaces: Uint8Array;
  private readonly blockSize = 8; // samples per coarse block
  private readonly blockCount: number;
  private readonly blockMax: Float32Array;
  readonly maxHeight: number;

  constructor(
    half: number,
    res: number,
    heightFn: (x: number, z: number) => number,
    surfaceFn: (x: number, z: number, h: number, slope: number) => Surface,
  ) {
    this.half = half;
    this.res = res;
    this.n = Math.round((half * 2) / res) + 1;
    this.heights = new Float32Array(this.n * this.n);
    this.surfaces = new Uint8Array(this.n * this.n);
    for (let j = 0; j < this.n; j++) {
      const z = -half + j * res;
      for (let i = 0; i < this.n; i++) {
        const x = -half + i * res;
        this.heights[j * this.n + i] = heightFn(x, z);
      }
    }
    for (let j = 0; j < this.n; j++) {
      const z = -half + j * res;
      for (let i = 0; i < this.n; i++) {
        const x = -half + i * res;
        const h = this.heights[j * this.n + i]!;
        const nrm = this.normalAt(x, z);
        const s = surfaceFn(x, z, h, Math.acos(Math.min(1, nrm.y)));
        this.surfaces[j * this.n + i] = Math.max(0, SURFACES.indexOf(s));
      }
    }
    this.blockCount = Math.ceil((this.n - 1) / this.blockSize);
    this.blockMax = new Float32Array(this.blockCount * this.blockCount).fill(-Infinity);
    let max = -Infinity;
    for (let j = 0; j < this.n; j++) {
      for (let i = 0; i < this.n; i++) {
        const h = this.heights[j * this.n + i]!;
        if (h > max) max = h;
        // A sample on a block border belongs to both neighbouring blocks.
        for (const bj of [Math.floor((j - 1) / this.blockSize), Math.floor(j / this.blockSize)]) {
          if (bj < 0 || bj >= this.blockCount) continue;
          for (const bi of [Math.floor((i - 1) / this.blockSize), Math.floor(i / this.blockSize)]) {
            if (bi < 0 || bi >= this.blockCount) continue;
            const k = bj * this.blockCount + bi;
            if (h > this.blockMax[k]!) this.blockMax[k] = h;
          }
        }
      }
    }
    this.maxHeight = max;
  }

  heightAt(x: number, z: number): number {
    const fx = (x + this.half) / this.res;
    const fz = (z + this.half) / this.res;
    if (fx < 0 || fz < 0 || fx > this.n - 1 || fz > this.n - 1) return SEABED;
    const i = Math.min(this.n - 2, Math.floor(fx));
    const j = Math.min(this.n - 2, Math.floor(fz));
    const tx = fx - i;
    const tz = fz - j;
    const k = j * this.n + i;
    const h = this.heights;
    const a = h[k]! + (h[k + 1]! - h[k]!) * tx;
    const b = h[k + this.n]! + (h[k + this.n + 1]! - h[k + this.n]!) * tx;
    return a + (b - a) * tz;
  }

  normalAt(x: number, z: number): Vec3 {
    const e = this.res;
    const hx = this.heightAt(x + e, z) - this.heightAt(x - e, z);
    const hz = this.heightAt(x, z + e) - this.heightAt(x, z - e);
    const nx = -hx / (2 * e);
    const nz = -hz / (2 * e);
    const l = Math.hypot(nx, 1, nz);
    return { x: nx / l, y: 1 / l, z: nz / l };
  }

  surfaceAt(x: number, z: number): Surface {
    const i = Math.round((x + this.half) / this.res);
    const j = Math.round((z + this.half) / this.res);
    if (i < 0 || j < 0 || i >= this.n || j >= this.n) return 'water';
    return SURFACES[this.surfaces[j * this.n + i]!]!;
  }

  /** Distance along a ray to the terrain, or null. `d` must be normalized. */
  raycast(o: Vec3, d: Vec3, maxDist: number): number | null {
    const step = Math.max(0.5, this.res);
    let t = 0;
    let prevT = 0;
    if (o.y < this.heightAt(o.x, o.z) - 0.01) return 0;
    const bs = this.blockSize * this.res;
    while (t <= maxDist) {
      const x = o.x + d.x * t;
      const y = o.y + d.y * t;
      const z = o.z + d.z * t;
      if (d.y >= 0 && y > this.maxHeight) return null;
      const bi = Math.floor((x + this.half) / bs);
      const bj = Math.floor((z + this.half) / bs);
      if (bi >= 0 && bj >= 0 && bi < this.blockCount && bj < this.blockCount) {
        const bmax = this.blockMax[bj * this.blockCount + bi]!;
        if (y > bmax + 0.5 && d.y >= -0.001) {
          prevT = t;
          t += step * 2;
          continue;
        }
      }
      if (y < this.heightAt(x, z)) {
        let lo = prevT;
        let hi = t;
        for (let k = 0; k < 12; k++) {
          const mid = (lo + hi) / 2;
          if (o.y + d.y * mid < this.heightAt(o.x + d.x * mid, o.z + d.z * mid)) hi = mid;
          else lo = mid;
        }
        return hi <= maxDist ? hi : null;
      }
      prevT = t;
      t += step;
    }
    return null;
  }
}
