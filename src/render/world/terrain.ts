/**
 * The island heightfield as vertex-coloured chunks with three levels of detail.
 * Colour comes from surface class, slope and height; a shader adds fine grain,
 * limestone strata on cliffs and a wet band along the shore.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Group,
  Mesh,
  MeshLambertMaterial,
  Sphere,
  Vector3,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { SURFACES, type Terrain } from '../../sim/world/terrain';
import type { Surface } from '../../sim/types';
import { PALETTE } from '../palette';

interface Chunk {
  meshes: Mesh[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxY: number;
  lod: number;
}

/** Smooth value noise used for large-scale colour variation. */
function vnoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const h = (a: number, b: number) => {
    const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = h(ix, iz);
  const b = h(ix + 1, iz);
  const c = h(ix, iz + 1);
  const d = h(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a + (a - b + d - c) * ux) * uz;
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

export class TerrainView {
  readonly group = new Group();
  private readonly chunks: Chunk[] = [];
  private readonly material: MeshLambertMaterial;
  private readonly uWater = { value: 0 };
  detail = 100;

  constructor(terrain: Terrain, waterLevel: number) {
    this.uWater.value = waterLevel;
    this.material = this.makeMaterial();
    const n = terrain.n;
    const res = terrain.res;
    const half = terrain.half;
    const heights = terrain.heights;
    const colors = this.bakeColors(terrain, waterLevel);
    const cells = Math.max(8, Math.round(112 / res / 4) * 4);
    const count = Math.ceil((n - 1) / cells);
    const indices = [1, 2, 4].map((s) => chunkIndices(cells, s));
    const side = cells + 1;
    const vertsPerChunk = side * side + side * 4;
    const clampI = (i: number) => Math.min(n - 1, Math.max(0, i));
    const h = (i: number, j: number) => heights[clampI(j) * n + clampI(i)]!;

    for (let cz = 0; cz < count; cz++) {
      for (let cx = 0; cx < count; cx++) {
        const pos = new Float32Array(vertsPerChunk * 3);
        const nor = new Float32Array(vertsPerChunk * 3);
        const colr = new Float32Array(vertsPerChunk * 3);
        let maxY = -Infinity;
        const put = (v: number, gi: number, gj: number, drop: number) => {
          const y = h(gi, gj);
          if (y > maxY) maxY = y;
          pos[v * 3] = -half + clampI(gi) * res;
          pos[v * 3 + 1] = y - drop;
          pos[v * 3 + 2] = -half + clampI(gj) * res;
          const nx = -(h(gi + 1, gj) - h(gi - 1, gj)) / (2 * res);
          const nz = -(h(gi, gj + 1) - h(gi, gj - 1)) / (2 * res);
          const l = Math.hypot(nx, 1, nz);
          nor[v * 3] = nx / l;
          nor[v * 3 + 1] = 1 / l;
          nor[v * 3 + 2] = nz / l;
          const c = (clampI(gj) * n + clampI(gi)) * 3;
          colr[v * 3] = colors[c]!;
          colr[v * 3 + 1] = colors[c + 1]!;
          colr[v * 3 + 2] = colors[c + 2]!;
        };
        for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) put(j * side + i, cx * cells + i, cz * cells + j, 0);
        const base = side * side;
        for (let k = 0; k < side; k++) {
          put(base + k, cx * cells + k, cz * cells, 3);
          put(base + side + k, cx * cells + k, cz * cells + cells, 3);
          put(base + side * 2 + k, cx * cells, cz * cells + k, 3);
          put(base + side * 3 + k, cx * cells + cells, cz * cells + k, 3);
        }
        // Skip chunks that sit entirely in deep water; they are never visible.
        if (maxY < waterLevel - 6) continue;
        const position = new BufferAttribute(pos, 3);
        const normal = new BufferAttribute(nor, 3);
        const color = new BufferAttribute(colr, 3);
        const minX = -half + cx * cells * res;
        const minZ = -half + cz * cells * res;
        const maxX = Math.min(half, minX + cells * res);
        const maxZ = Math.min(half, minZ + cells * res);
        const center = new Vector3((minX + maxX) / 2, maxY / 2, (minZ + maxZ) / 2);
        const sphere = new Sphere(center, Math.hypot(maxX - minX, maxZ - minZ) / 2 + Math.abs(maxY) / 2 + 4);
        const meshes = indices.map((idx, l) => {
          const g = new BufferGeometry();
          g.setAttribute('position', position);
          g.setAttribute('normal', normal);
          g.setAttribute('color', color);
          g.setIndex(idx);
          g.boundingSphere = sphere;
          const m = new Mesh(g, this.material);
          m.receiveShadow = true;
          m.visible = l === 1;
          m.matrixAutoUpdate = false;
          this.group.add(m);
          return m;
        });
        this.chunks.push({ meshes, minX, maxX, minZ, maxZ, maxY, lod: 1 });
      }
    }
  }

  private bakeColors(terrain: Terrain, waterLevel: number): Float32Array {
    const n = terrain.n;
    const res = terrain.res;
    const half = terrain.half;
    const out = new Float32Array(n * n * 3);
    const base: Record<Surface, [Color, Color]> = {
      stone: [PALETTE.limestone, PALETTE.limestoneB],
      grass: [PALETTE.grassA, PALETTE.grassB],
      sand: [PALETTE.sand, PALETTE.sand.clone().multiplyScalar(0.9)],
      metal: [PALETTE.metalGround, PALETTE.metalGround],
      wood: [PALETTE.woodGround, PALETTE.woodGround],
      water: [PALETTE.sandWet, PALETTE.seabed],
      gravel: [PALETTE.gravel, PALETTE.limestoneB],
    };
    const c = new Color();
    const tmp = new Color();
    const surf = (i: number, j: number) => SURFACES[terrain.surfaces[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))]!]!;
    const height = (i: number, j: number) => terrain.heights[Math.min(n - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))]!;
    const step = Math.max(1, Math.round(1.6 / res));
    const stencil: [number, number, number][] = [
      [0, 0, 2],
      [step, 0, 1],
      [-step, 0, 1],
      [0, step, 1],
      [0, -step, 1],
    ];
    for (let j = 0; j < n; j++) {
      const z = -half + j * res;
      for (let i = 0; i < n; i++) {
        const x = -half + i * res;
        const h = height(i, j);
        const big = vnoise(x * 0.035, z * 0.035);
        const mid = vnoise(x * 0.13 + 7, z * 0.13 + 3);
        let r = 0;
        let g = 0;
        let b = 0;
        for (const [dx, dz, w] of stencil) {
          const pair = base[surf(i + dx, j + dz)];
          c.copy(pair[0]).lerp(pair[1], smooth(0.35, 0.7, big * 0.6 + mid * 0.4));
          r += c.r * w;
          g += c.g * w;
          b += c.b * w;
        }
        c.setRGB(r / 6, g / 6, b / 6);
        if (surf(i, j) === 'grass') {
          // Sun-bleached patches keep the grass from reading as a flat carpet.
          c.lerp(PALETTE.grassDry, smooth(0.62, 0.82, vnoise(x * 0.06 + 31, z * 0.06)) * 0.75);
        }
        const nx = -(height(i + 1, j) - height(i - 1, j)) / (2 * res);
        const nz = -(height(i, j + 1) - height(i, j - 1)) / (2 * res);
        const slope = (Math.atan(Math.hypot(nx, nz)) * 180) / Math.PI;
        const cliff = smooth(31, 45, slope);
        if (cliff > 0) {
          const band = Math.sin(h * 1.7 + mid * 3) * 0.5 + 0.5;
          tmp.copy(PALETTE.cliff).lerp(PALETTE.cliffDark, band * 0.55 + smooth(48, 70, slope) * 0.25);
          c.lerp(tmp, cliff);
        }
        const above = h - waterLevel;
        if (above < 0.45) c.lerp(PALETTE.sandWet, smooth(0.45, -0.1, above) * 0.85);
        if (above < -0.6) {
          c.lerp(PALETTE.seabed, smooth(-0.6, -2.8, above));
          c.lerp(PALETTE.seabedDeep, smooth(-3, -7, above));
        }
        const v = 0.93 + 0.14 * mid;
        out[(j * n + i) * 3] = c.r * v;
        out[(j * n + i) * 3 + 1] = c.g * v;
        out[(j * n + i) * 3 + 2] = c.b * v;
      }
    }
    return out;
  }

  private makeMaterial(): MeshLambertMaterial {
    const material = new MeshLambertMaterial({ vertexColors: true });
    material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
      shader.uniforms.uWaterLevel = this.uWater;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTerrainPos;\nvarying float vTerrainUp;')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\nvTerrainPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvTerrainUp = objectNormal.y;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform float uWaterLevel;
varying vec3 vTerrainPos;
varying float vTerrainUp;
float tHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float tNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(tHash(i), tHash(i + vec2(1.0, 0.0)), f.x), mix(tHash(i + vec2(0.0, 1.0)), tHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`,
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
{
  vec2 p = vTerrainPos.xz;
  float fw = max(fwidth(p.x), fwidth(p.y));
  float fine = tNoise(p * 2.3) * clamp(0.6 / max(fw, 1e-3) - 0.4, 0.0, 1.0);
  float coarse = tNoise(p * 0.45 + 13.0);
  diffuseColor.rgb *= 0.93 + 0.09 * fine + 0.08 * coarse;
  float steep = 1.0 - smoothstep(0.62, 0.86, vTerrainUp);
  if (steep > 0.0) {
    float s = vTerrainPos.y * 2.4 + tNoise(p * 0.18) * 5.0;
    float layer = smoothstep(0.55, 0.95, sin(s)) + 0.5 * smoothstep(0.8, 1.0, sin(s * 2.7 + 1.3));
    diffuseColor.rgb *= 1.0 - steep * (0.13 * layer + 0.1 * (tNoise(vec2(p.x + p.y, vTerrainPos.y) * 1.3) - 0.5));
  }
  float above = vTerrainPos.y - uWaterLevel;
  float wet = 1.0 - smoothstep(0.08, 0.32 + 0.12 * tNoise(p * 0.8), above);
  diffuseColor.rgb *= 1.0 - 0.22 * wet * step(-0.6, above);
}`,
        );
    };
    material.customProgramCacheKey = () => 'sb-terrain';
    return material;
  }

  update(camera: Vector3): void {
    for (const c of this.chunks) {
      const dx = Math.max(c.minX - camera.x, 0, camera.x - c.maxX);
      const dz = Math.max(c.minZ - camera.z, 0, camera.z - c.maxZ);
      const dy = Math.max(0, camera.y - c.maxY);
      const d = Math.hypot(dx, dy, dz);
      const lod = d < this.detail ? 0 : d < this.detail * 2.4 ? 1 : 2;
      if (lod !== c.lod) {
        c.meshes[c.lod]!.visible = false;
        c.meshes[lod]!.visible = true;
        c.lod = lod;
      }
    }
  }

  dispose(): void {
    for (const c of this.chunks) for (const m of c.meshes) m.geometry.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}

/** Grid indices at a vertex stride, plus two-sided skirts that hide LOD cracks. */
function chunkIndices(cells: number, s: number): BufferAttribute {
  const side = cells + 1;
  const out: number[] = [];
  const v = (i: number, j: number) => j * side + i;
  for (let j = 0; j < cells; j += s) {
    for (let i = 0; i < cells; i += s) {
      const a = v(i, j);
      const b = v(i, j + s);
      const c = v(i + s, j + s);
      const d = v(i + s, j);
      out.push(a, b, c, a, c, d);
    }
  }
  const base = side * side;
  const edge = (offset: number, top: (k: number) => number) => {
    for (let k = 0; k < cells; k += s) {
      const a = top(k);
      const b = top(k + s);
      const a2 = base + offset + k;
      const b2 = base + offset + k + s;
      out.push(a, b, b2, a, b2, a2, a, b2, b, a, a2, b2);
    }
  };
  edge(0, (k) => v(k, 0));
  edge(side, (k) => v(k, cells));
  edge(side * 2, (k) => v(0, k));
  edge(side * 3, (k) => v(cells, k));
  return new BufferAttribute(new Uint32Array(out), 1);
}
