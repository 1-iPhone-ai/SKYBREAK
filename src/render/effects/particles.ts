/**
 * A fixed ring buffer of GPU-animated particles. Spawning writes one slot; the
 * vertex shader does the motion, so cost does not grow with particle age.
 */
import {
  AdditiveBlending,
  BufferAttribute,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  NormalBlending,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
} from 'three';

export const SHAPE = {
  soft: 0,
  streak: 1,
  chip: 2,
  hex: 3,
  star: 4,
  groundRing: 5,
  ring: 6,
  plus: 7,
  shard: 8,
  puff: 9,
} as const;

export interface ParticleSpec {
  x: number;
  y: number;
  z: number;
  vx?: number;
  vy?: number;
  vz?: number;
  life: number;
  size: number;
  /** Size at the end of life. */
  end?: number;
  color: Color;
  alpha?: number;
  shape: number;
  gravity?: number;
  drag?: number;
}

export class ParticlePool {
  readonly mesh: Mesh;
  private readonly geometry = new InstancedBufferGeometry();
  private readonly material: ShaderMaterial;
  private readonly start: InstancedBufferAttribute;
  private readonly velocity: InstancedBufferAttribute;
  private readonly params: InstancedBufferAttribute;
  private readonly tint: InstancedBufferAttribute;
  private next = 0;
  private used = 0;
  private dirtyFrom = -1;
  private dirtyCount = 0;
  private time = 0;

  constructor(
    readonly capacity: number,
    additive: boolean,
  ) {
    this.geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const make = () => {
      const a = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      a.setUsage(DynamicDrawUsage);
      return a;
    };
    this.start = make();
    this.velocity = make();
    this.params = make();
    this.tint = make();
    this.geometry.setAttribute('aStart', this.start);
    this.geometry.setAttribute('aVel', this.velocity);
    this.geometry.setAttribute('aParams', this.params);
    this.geometry.setAttribute('aTintDrag', this.tint);
    this.geometry.instanceCount = 0;
    this.material = particleMaterial(additive);
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 6 : 5;
  }

  spawn(s: ParticleSpec): void {
    const i = this.next;
    this.next = (this.next + 1) % this.capacity;
    this.used = Math.min(this.capacity, this.used + 1);
    this.start.setXYZW(i, s.x, s.y, s.z, this.time);
    this.velocity.setXYZW(i, s.vx ?? 0, s.vy ?? 0, s.vz ?? 0, s.life);
    // Alpha is packed into the integer part of the shape id's hundredths.
    this.params.setXYZW(i, s.size, s.end ?? s.size, s.shape + Math.round((s.alpha ?? 1) * 100) * 16, s.gravity ?? 0);
    this.tint.setXYZW(i, s.color.r, s.color.g, s.color.b, s.drag ?? 0);
    if (this.dirtyFrom < 0) this.dirtyFrom = i;
    this.dirtyCount = Math.min(this.capacity, this.dirtyCount + 1);
  }

  update(dt: number): void {
    this.time += dt;
    this.material.uniforms.uNow!.value = this.time;
    this.geometry.instanceCount = this.used;
    if (this.dirtyCount > 0) {
      for (const a of [this.start, this.velocity, this.params, this.tint]) {
        a.clearUpdateRanges();
        const from = this.dirtyFrom;
        const first = Math.min(this.dirtyCount, this.capacity - from);
        a.addUpdateRange(from * 4, first * 4);
        if (this.dirtyCount > first) a.addUpdateRange(0, (this.dirtyCount - first) * 4);
        a.needsUpdate = true;
      }
      this.dirtyFrom = -1;
      this.dirtyCount = 0;
    }
  }

  clear(): void {
    this.used = 0;
    this.next = 0;
    this.dirtyFrom = -1;
    this.dirtyCount = 0;
    this.geometry.instanceCount = 0;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}

function particleMaterial(additive: boolean): ShaderMaterial {
  const uniforms = UniformsUtils.merge([UniformsLib.fog, { uNow: { value: 0 } }]);
  return new ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: additive ? AdditiveBlending : NormalBlending,
    fog: true,
    defines: additive ? { ADDITIVE: '' } : {},
    vertexShader: /* glsl */ `
#include <common>
#include <fog_pars_vertex>
uniform float uNow;
attribute vec4 aStart, aVel, aParams, aTintDrag;
varying vec2 vUv;
varying vec4 vColor2;
varying float vShape;
varying float vAge;
void main() {
  float t = uNow - aStart.w;
  float life = max(aVel.w, 0.001);
  float k = t / life;
  float code = aParams.z;
  float alpha = floor(code / 16.0 + 0.001) / 100.0;
  float shape = mod(code, 16.0);
  if (k < 0.0 || k >= 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float drag = aTintDrag.w;
  float travel = drag > 0.001 ? (1.0 - exp(-drag * t)) / drag : t;
  vec3 p = aStart.xyz + aVel.xyz * travel + vec3(0.0, -0.5 * aParams.w * t * t, 0.0);
  float size = mix(aParams.x, aParams.y, 1.0 - (1.0 - k) * (1.0 - k));
  vUv = position.xy;
  vShape = shape;
  vAge = k;
  float fadeIn = smoothstep(0.0, 0.06, k);
  vColor2 = vec4(aTintDrag.rgb, alpha * (1.0 - smoothstep(0.55, 1.0, k)) * fadeIn);
  vec4 mvPosition;
  if (abs(shape - 5.0) < 0.5) {
    // Lies flat on the ground.
    mvPosition = viewMatrix * vec4(p + vec3(position.x, 0.0, position.y) * size, 1.0);
  } else if (abs(shape - 1.0) < 0.5) {
    // A streak stretched along its current velocity.
    vec3 vel = aVel.xyz * exp(-drag * t) + vec3(0.0, -aParams.w * t, 0.0);
    vec3 head = (viewMatrix * vec4(p, 1.0)).xyz;
    vec3 dirV = (viewMatrix * vec4(vel, 0.0)).xyz;
    vec2 d = length(dirV.xy) > 1e-4 ? normalize(dirV.xy) : vec2(0.0, 1.0);
    float len = size + min(0.9, length(vel) * 0.035);
    vec2 offset = d * position.y * len + vec2(-d.y, d.x) * position.x * size * 0.28;
    mvPosition = vec4(head + vec3(offset, 0.0), 1.0);
  } else {
    mvPosition = viewMatrix * vec4(p, 1.0);
    float spin = (abs(shape - 2.0) < 0.5 || abs(shape - 8.0) < 0.5) ? aStart.w * 37.0 + t * 7.0 : 0.0;
    mat2 rot = mat2(cos(spin), sin(spin), -sin(spin), cos(spin));
    mvPosition.xy += rot * position.xy * size;
  }
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
    fragmentShader: /* glsl */ `
#include <common>
#include <fog_pars_fragment>
varying vec2 vUv;
varying vec4 vColor2;
varying float vShape;
varying float vAge;
void main() {
  int shape = int(vShape + 0.5);
  float r = length(vUv);
  float a = 0.0;
  if (shape == 0) a = smoothstep(1.0, 0.2, r);
  else if (shape == 1) a = (1.0 - abs(vUv.x)) * smoothstep(1.0, 0.4, abs(vUv.y));
  else if (shape == 2) a = max(abs(vUv.x), abs(vUv.y)) < 0.8 ? 1.0 : 0.0;
  else if (shape == 3) {
    vec2 q = abs(vUv);
    float h = max(q.x * 0.866 + q.y * 0.5, q.y);
    a = h < 0.92 ? (h > 0.66 ? 1.0 : 0.28) : 0.0;
  } else if (shape == 4) {
    vec2 q = abs(vUv);
    float star = max(1.0 - (q.x * 7.0 + q.y), 1.0 - (q.y * 7.0 + q.x));
    vec2 d = abs(mat2(0.707, 0.707, -0.707, 0.707) * vUv);
    star = max(star, 0.8 * max(1.0 - (d.x * 9.0 + d.y * 1.8), 1.0 - (d.y * 9.0 + d.x * 1.8)));
    a = clamp(star * 2.2, 0.0, 1.0) + smoothstep(0.32, 0.0, r);
  } else if (shape == 5 || shape == 6) a = smoothstep(0.1, 0.0, abs(r - 0.86) - 0.06 * (1.0 - vAge));
  else if (shape == 7) {
    vec2 q = abs(vUv);
    a = (q.x < 0.28 && q.y < 0.9) || (q.y < 0.28 && q.x < 0.9) ? 1.0 : 0.0;
  } else if (shape == 8) a = (vUv.y > -0.7 && abs(vUv.x) < (0.9 - vUv.y) * 0.45) ? 1.0 : 0.0;
  else {
    float n = sin(vUv.x * 5.0 + vAge * 6.0) * sin(vUv.y * 4.0 - vAge * 4.0);
    a = smoothstep(1.0, 0.25, r + n * 0.16);
  }
  a *= vColor2.a;
  if (a < 0.004) discard;
  gl_FragColor = vec4(vColor2.rgb, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #ifdef USE_FOG
    float fogFactor = smoothstep(fogNear, fogFar, vFogDepth);
    #ifdef ADDITIVE
      gl_FragColor.a *= 1.0 - fogFactor;
    #else
      gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor, fogFactor);
    #endif
  #endif
}`,
  });
}
