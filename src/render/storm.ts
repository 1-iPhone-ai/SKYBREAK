/**
 * The storm: a dark rolling cloud wall with a bright boundary that hugs the
 * ground, plus a dashed ring marking the next safe circle.
 */
import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Color,
  type DataTexture,
} from 'three';
import type { Sim } from '../sim/sim';
import type { Terrain } from '../sim/world/terrain';
import { PALETTE } from './palette';
import { shared } from './uniforms';

const NOISE = /* glsl */ `
float stHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.1, 0.17, 0.13)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float stNoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(stHash(i), stHash(i + vec3(1, 0, 0)), f.x), mix(stHash(i + vec3(0, 1, 0)), stHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(stHash(i + vec3(0, 0, 1)), stHash(i + vec3(1, 0, 1)), f.x), mix(stHash(i + vec3(0, 1, 1)), stHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float stFbm(vec3 p) { return stNoise(p) * 0.55 + stNoise(p * 2.07 + 3.1) * 0.3 + stNoise(p * 4.3 + 7.7) * 0.15; }
`;

export class StormView {
  readonly group = new Group();
  private readonly wall: Mesh;
  private readonly next: Mesh;
  private readonly material: ShaderMaterial;
  private readonly ringMaterial: ShaderMaterial;
  private sim: Sim | null = null;

  constructor(terrain: Terrain, waterLevel: number, heights: DataTexture) {
    const geometry = new CylinderGeometry(1, 1, 1, 160, 1, true);
    geometry.translate(0, 0.5, 0);
    this.material = wallMaterial(terrain, waterLevel, heights);
    this.wall = new Mesh(geometry, this.material);
    this.wall.frustumCulled = false;
    this.wall.renderOrder = 3;
    this.ringMaterial = ringMaterial(heights, terrain, waterLevel);
    this.next = new Mesh(ringGeometry(192), this.ringMaterial);
    this.next.frustumCulled = false;
    this.next.renderOrder = 2;
    this.group.add(this.wall, this.next);
    this.group.visible = false;
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.update();
  }

  /** How deep the point is outside the safe circle (metres), or 0. */
  outside(x: number, z: number): number {
    const s = this.sim?.storm?.state;
    if (!s) return 0;
    if (s.stage === 'closed') return 1000;
    return Math.max(0, Math.hypot(x - s.center.x, z - s.center.z) - s.radius);
  }

  update(): void {
    const storm = this.sim?.storm?.state;
    this.group.visible = !!storm;
    if (!storm) return;
    const radius = Math.max(0.5, storm.radius);
    this.wall.visible = storm.radius > 1 || storm.stage === 'closed';
    this.wall.position.set(storm.center.x, -20, storm.center.z);
    this.wall.scale.set(radius, 170, radius);
    this.material.uniforms.uRadius!.value = radius;
    const next = storm.next;
    this.next.visible = !!next && next.radius > 2 && (Math.abs(next.radius - storm.radius) > 3 || Math.hypot(next.x - storm.center.x, next.z - storm.center.z) > 3);
    if (next) {
      const u = this.ringMaterial.uniforms;
      u.uCenterX!.value = next.x;
      u.uCenterZ!.value = next.z;
      u.uRadius!.value = next.radius;
    }
  }

  dispose(): void {
    this.wall.geometry.dispose();
    this.next.geometry.dispose();
    this.material.dispose();
    this.ringMaterial.dispose();
    this.group.removeFromParent();
  }
}

function terrainUniforms(terrain: Terrain, waterLevel: number) {
  return {
    uHalf: { value: terrain.half },
    uRes: { value: terrain.res },
    uN: { value: terrain.n },
    uLevel: { value: waterLevel },
  };
}

const HEIGHT = /* glsl */ `
uniform sampler2D uHeights;
uniform float uHalf, uRes, uN, uLevel;
float groundHeight(vec2 p) {
  if (abs(p.x) > uHalf || abs(p.y) > uHalf) return uLevel;
  vec2 uv = ((p + uHalf) / uRes + 0.5) / uN;
  return max(texture2D(uHeights, uv).r, uLevel);
}
`;

function wallMaterial(terrain: Terrain, waterLevel: number, heights: DataTexture): ShaderMaterial {
  const uniforms = UniformsUtils.merge([
    UniformsLib.fog,
    {
      ...terrainUniforms(terrain, waterLevel),
      uRadius: { value: 100 },
      uDark: { value: PALETTE.stormDark },
      uMid: { value: PALETTE.stormMid },
      uEdge: { value: PALETTE.stormEdge },
    },
  ]);
  uniforms.uTime = shared.uTime;
  uniforms.uHeights = { value: heights };
  return new ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: true,
    vertexShader: `
#include <common>
#include <fog_pars_vertex>
varying vec3 vWorld;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
#include <common>
#include <fog_pars_fragment>
uniform float uTime, uRadius;
uniform vec3 uDark, uMid, uEdge;
varying vec3 vWorld;
${HEIGHT}
${NOISE}
void main() {
  float y = vWorld.y;
  // Billows roll around the ring and slowly rise.
  vec3 p = vec3(vWorld.x, y * 1.6, vWorld.z) * 0.045;
  float swirl = stFbm(p + vec3(uTime * 0.12, -uTime * 0.09, uTime * 0.05));
  float big = stFbm(p * 0.35 + vec3(-uTime * 0.05, -uTime * 0.02, 0.0) + swirl * 0.8);
  float fine = stNoise(p * 4.6 + vec3(uTime * 0.3, -uTime * 0.55, swirl * 2.0));
  vec3 col = mix(uDark, uMid, smoothstep(0.32, 0.7, big));
  col = mix(col, uMid * 1.55 + 0.04, smoothstep(0.55, 0.82, swirl * 0.65 + big * 0.35 + fine * 0.2) * 0.75);
  col = mix(col, uDark * 0.55, smoothstep(0.58, 0.3, swirl * 0.7 + fine * 0.3) * 0.7);
  float crown = 118.0 + (big - 0.5) * 50.0;
  float alpha = 0.8 * (1.0 - smoothstep(crown - 30.0, crown, y));
  float ground = groundHeight(vWorld.xz);
  float above = y - ground;
  // Lightning flickers inside the cloud now and then, about 60 m at a time, fading out to
  // the sides so that it never shows an edge.
  float cells = max(1.0, floor(uRadius * PI2 / 60.0));
  float cell = (atan(vWorld.z, vWorld.x) / PI2 + 0.5) * cells;
  float flash = step(0.982, stHash(vec3(floor(uTime * 7.0), floor(cell), 1.0))) * sin(fract(cell) * PI);
  col += uEdge * flash * smoothstep(0.55, 0.75, swirl) * 0.7;
  // The bright boundary: a hard line at ground level, a glow above it and rising ripples.
  float line = 1.0 - smoothstep(0.25, 0.9 + uRadius * 0.002, abs(above - 0.5));
  float glow = exp(-max(above, 0.0) * 0.22);
  float ripple = smoothstep(0.86, 1.0, sin(above * 1.5 - uTime * 3.2 + swirl * 7.0)) * exp(-max(above, 0.0) * 0.28) * 0.7;
  float teeth = 1.0 - smoothstep(0.0, 1.6, above - 2.2 * stNoise(vec3(vWorld.x * 0.7, uTime * 2.5, vWorld.z * 0.7)));
  col = mix(col, uEdge, clamp(line + glow * 0.45 + ripple * 0.6 + teeth * 0.3, 0.0, 1.0));
  alpha = max(alpha, max(line, max(glow * 0.6, ripple * 0.7)));
  // A faint bright lip along the crown keeps the far edge readable.
  float lip = 1.0 - smoothstep(0.0, 2.5, abs(y - (crown - 16.0)));
  col = mix(col, uEdge, lip * 0.5);
  alpha = max(alpha, lip * 0.35);
  if (above < -0.6 || alpha < 0.01) discard;
  // Thin out right against the lens so it never blinds a player standing in it.
  float near = smoothstep(1.0, 9.0, length(vWorld - cameraPosition));
  gl_FragColor = vec4(col, alpha * mix(0.35, 1.0, near));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #ifdef USE_FOG
    // The wall stays visible at range so its direction is always readable.
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth) * 0.45;
    gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
  #endif
}`,
  });
}

/** A strip of the unit circle: position.x/z on the circle, position.y = 0 inner / 1 outer. */
function ringGeometry(segments: number): BufferGeometry {
  const pos: number[] = [];
  const index: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pos.push(Math.cos(a), 0, Math.sin(a), Math.cos(a), 1, Math.sin(a));
    if (i < segments) {
      const k = i * 2;
      index.push(k, k + 1, k + 3, k, k + 3, k + 2);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(index);
  return g;
}

function ringMaterial(heights: DataTexture, terrain: Terrain, waterLevel: number): ShaderMaterial {
  const uniforms = UniformsUtils.merge([
    UniformsLib.fog,
    {
      ...terrainUniforms(terrain, waterLevel),
      uRadius: { value: 100 },
      uCenterX: { value: 0 },
      uCenterZ: { value: 0 },
      uColor: { value: new Color('#f4fbff') },
    },
  ]);
  uniforms.uTime = shared.uTime;
  uniforms.uHeights = { value: heights };
  return new ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    fog: true,
    vertexShader: `
#include <common>
#include <fog_pars_vertex>
uniform float uRadius, uCenterX, uCenterZ;
varying float vArc;
varying float vSide;
${HEIGHT}
void main() {
  float r = uRadius + (position.y - 0.5) * 1.1;
  vec2 xz = vec2(uCenterX, uCenterZ) + position.xz * r;
  float h = max(groundHeight(xz), max(groundHeight(xz + vec2(0.8, 0.0)), groundHeight(xz - vec2(0.8, 0.0)))) + 0.25;
  vArc = atan(position.z, position.x) * uRadius;
  vSide = position.y;
  vec4 mvPosition = viewMatrix * vec4(xz.x, h, xz.y, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: `
#include <common>
#include <fog_pars_fragment>
uniform float uTime;
uniform vec3 uColor;
varying float vArc;
varying float vSide;
void main() {
  float dash = step(0.45, fract(vArc / 5.0 - uTime * 0.35));
  if (dash < 0.5) discard;
  gl_FragColor = vec4(uColor, 0.75 * (1.0 - abs(vSide - 0.5)));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`,
  });
}
