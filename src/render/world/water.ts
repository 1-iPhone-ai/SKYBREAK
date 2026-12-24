/**
 * Turquoise sea, gorge and channels: one camera-following disc with gentle
 * vertex waves. Depth tint and shoreline foam come from the terrain heights.
 */
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  DataUtils,
  DoubleSide,
  HalfFloatType,
  LinearFilter,
  Mesh,
  RedFormat,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector3,
} from 'three';
import type { Terrain } from '../../sim/world/terrain';
import { PALETTE } from '../palette';
import { shared } from '../uniforms';

/** Terrain heights as a filterable half-float texture (also used by the storm wall). */
export function heightTexture(terrain: Terrain): DataTexture {
  const data = new Uint16Array(terrain.n * terrain.n);
  for (let i = 0; i < data.length; i++) data[i] = DataUtils.toHalfFloat(terrain.heights[i]!);
  const tex = new DataTexture(data, terrain.n, terrain.n, RedFormat, HalfFloatType);
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

function discGeometry(radii: number[], segments: number): BufferGeometry {
  const pos: number[] = [0, 0, 0];
  const index: number[] = [];
  for (let r = 1; r < radii.length; r++) {
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      pos.push(Math.cos(a) * radii[r]!, 0, Math.sin(a) * radii[r]!);
    }
  }
  const at = (ring: number, s: number) => 1 + (ring - 1) * segments + (s % segments);
  for (let s = 0; s < segments; s++) index.push(0, at(1, s + 1), at(1, s));
  for (let r = 1; r + 1 < radii.length; r++) {
    for (let s = 0; s < segments; s++) {
      index.push(at(r, s), at(r + 1, s + 1), at(r + 1, s), at(r, s), at(r, s + 1), at(r + 1, s + 1));
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(index);
  return g;
}

export class WaterView {
  readonly mesh: Mesh;
  private readonly material: ShaderMaterial;

  constructor(terrain: Terrain, waterLevel: number, heights: DataTexture) {
    const geometry = discGeometry([0, 2.5, 5, 8, 11, 15, 20, 26, 34, 44, 57, 74, 96, 128, 175, 250, 370, 560, 900, 1500, 2600], 80);
    const uniforms = UniformsUtils.merge([
      UniformsLib.fog,
      {
        uHalf: { value: terrain.half },
        uRes: { value: terrain.res },
        uN: { value: terrain.n },
        uLevel: { value: waterLevel },
        uShallow: { value: PALETTE.waterShallow },
        uMid: { value: PALETTE.waterMid },
        uDeep: { value: PALETTE.waterDeep },
        uFoam: { value: PALETTE.foam },
        uSunColor: { value: PALETTE.sun },
        uSkyLow: { value: PALETTE.skyHorizon },
        uSkyHigh: { value: PALETTE.skyMid },
      },
    ]);
    uniforms.uTime = shared.uTime;
    uniforms.uWind = shared.uWind;
    uniforms.uSunDir = shared.uSunDir;
    uniforms.uHeight = { value: heights };
    this.material = new ShaderMaterial({
      uniforms,
      transparent: true,
      fog: true,
      side: DoubleSide,
      vertexShader: /* glsl */ `
uniform float uTime;
uniform float uLevel;
varying vec3 vWorld;
#include <fog_pars_vertex>
void main() {
  vec4 world = modelMatrix * vec4(position, 1.0);
  float d = distance(world.xz, cameraPosition.xz);
  float amp = 0.08 * (1.0 - smoothstep(30.0, 90.0, d));
  world.y = uLevel - 0.02 + amp * (sin(dot(world.xz, vec2(0.23, 0.13)) + uTime * 1.25)
    + 0.55 * sin(dot(world.xz, vec2(-0.12, 0.37)) + uTime * 1.9));
  vWorld = world.xyz;
  vec4 mvPosition = viewMatrix * world;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
      fragmentShader: /* glsl */ `
uniform sampler2D uHeight;
uniform float uHalf, uRes, uN, uLevel, uTime;
uniform vec2 uWind;
uniform vec3 uShallow, uMid, uDeep, uFoam, uSunColor, uSunDir, uSkyLow, uSkyHigh;
varying vec3 vWorld;
#include <common>
#include <fog_pars_fragment>
float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float wNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), f.x), mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float waves(vec2 p) {
  return wNoise(p * 0.42 + uWind * uTime * 0.55) + 0.5 * wNoise(p * 1.1 - uWind.yx * uTime * 0.8)
    + 0.25 * wNoise(p * 2.7 + uTime * vec2(0.9, -0.7));
}
void main() {
  vec2 p = vWorld.xz;
  vec2 uv = ((p + uHalf) / uRes + 0.5) / uN;
  float edge = max(abs(p.x), abs(p.y));
  float height = edge <= uHalf ? texture2D(uHeight, uv).r : -8.0;
  // Fade deep water out toward the heightmap border so no seam shows there.
  float ground = mix(height, min(height, -8.0), smoothstep(uHalf - 45.0, uHalf, edge) * smoothstep(0.0, 2.0, uLevel - height));
  float depth = uLevel - ground;
  if (depth < -0.08) discard;

  float e = 0.2;
  float h0 = waves(p);
  vec3 n = normalize(vec3((h0 - waves(p + vec2(e, 0.0))) / e * 0.16, 1.0, (h0 - waves(p + vec2(0.0, e))) / e * 0.16));
  float dist = length(cameraPosition - vWorld);
  n = normalize(mix(n, vec3(0.0, 1.0, 0.0), smoothstep(40.0, 350.0, dist)));
  vec3 v = normalize(cameraPosition - vWorld);
  if (!gl_FrontFacing) n = -n;

  vec3 col = mix(uShallow, uMid, smoothstep(0.15, 2.4, depth));
  col = mix(col, uDeep, smoothstep(2.0, 8.5, depth));
  col *= 0.82 + 0.26 * max(dot(n, uSunDir), 0.0) + 0.1 * (h0 - 0.9);
  // Caustic sparkle in the shallows.
  float caustic = smoothstep(0.62, 0.9, wNoise(p * 1.6 + uTime * 0.6) * wNoise(p * 1.9 - uTime * 0.5) * 2.0);
  col += uShallow * caustic * (1.0 - smoothstep(0.3, 1.6, depth)) * 0.35;
  float fres = pow(1.0 - clamp(abs(dot(n, v)), 0.0, 1.0), 4.0);
  vec3 r = reflect(-v, n);
  vec3 sky = mix(uSkyLow, uSkyHigh, clamp(r.y * 1.6, 0.0, 1.0));
  col = mix(col, sky, fres * 0.75);
  float spec = pow(max(dot(reflect(-uSunDir, n), v), 0.0), 240.0);
  col += uSunColor * spec * 1.6;

  float shore = 1.0 - smoothstep(0.0, 0.6, depth);
  float fn = wNoise(p * 2.1 + vec2(uTime * 0.35, -uTime * 0.22));
  float band = smoothstep(0.55, 0.95, sin(depth * 16.0 - uTime * 2.0 + fn * 4.0));
  float foam = clamp(shore * (0.35 + 0.65 * band) * smoothstep(0.25, 0.6, fn + shore * 0.3), 0.0, 1.0);
  col = mix(col, uFoam, foam);

  float alpha = mix(0.5, 0.92, smoothstep(0.0, 1.7, depth));
  alpha = mix(alpha, 1.0, smoothstep(2.6, 4.5, depth));
  alpha = max(alpha, foam * 0.92);
  alpha *= smoothstep(-0.08, 0.04, depth);
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`,
    });
    this.mesh = new Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  update(camera: Vector3): void {
    this.mesh.position.set(Math.round(camera.x / 2.5) * 2.5, 0, Math.round(camera.z / 2.5) * 2.5);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}
