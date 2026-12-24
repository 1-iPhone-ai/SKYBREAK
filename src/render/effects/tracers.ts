/** Pooled bullet tracers: a bright head racing from muzzle to impact with a short tail. */
import {
  AdditiveBlending,
  BufferAttribute,
  Color,
  DoubleSide,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
} from 'three';
import type { Vec3 } from '../../shared/math';

export class TracerPool {
  readonly mesh: Mesh;
  private readonly geometry = new InstancedBufferGeometry();
  private readonly material: ShaderMaterial;
  private readonly from: InstancedBufferAttribute;
  private readonly to: InstancedBufferAttribute;
  private readonly tint: InstancedBufferAttribute;
  private next = 0;
  private used = 0;
  private time = 0;

  constructor(private readonly capacity: number) {
    this.geometry.setAttribute('position', new BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geometry.setIndex([0, 1, 2, 0, 2, 3]);
    const make = () => {
      const a = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      a.setUsage(DynamicDrawUsage);
      return a;
    };
    this.from = make();
    this.to = make();
    this.tint = make();
    this.geometry.setAttribute('aFrom', this.from);
    this.geometry.setAttribute('aTo', this.to);
    this.geometry.setAttribute('aTint', this.tint);
    this.geometry.instanceCount = 0;
    const uniforms = UniformsUtils.merge([UniformsLib.fog, { uNow: { value: 0 } }]);
    this.material = new ShaderMaterial({
      uniforms,
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      side: DoubleSide,
      fog: true,
      vertexShader: /* glsl */ `
#include <common>
#include <fog_pars_vertex>
uniform float uNow;
attribute vec4 aFrom, aTo, aTint;
varying vec2 vUv;
varying vec4 vColor2;
void main() {
  vec3 d = aTo.xyz - aFrom.xyz;
  float len = max(length(d), 0.01);
  vec3 dir = d / len;
  float t = uNow - aFrom.w;
  float speed = 420.0;
  float head = t * speed;
  float tail = max(0.0, head - aTo.w);
  if (t < 0.0 || tail > len) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float at = mix(tail, min(head, len), position.y);
  vec3 p = aFrom.xyz + dir * at;
  vec3 toCam = cameraPosition - p;
  float dist = length(toCam);
  vec3 side = normalize(cross(dir, toCam) + vec3(1e-4));
  // Keep a visible width at range without being fat up close.
  float width = aTint.w * clamp(dist * 0.0022, 0.6, 3.0) * 0.018;
  p += side * position.x * width;
  vUv = position.xy;
  vColor2 = vec4(aTint.rgb, 1.0);
  vec4 mvPosition = viewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`,
      fragmentShader: /* glsl */ `
#include <common>
#include <fog_pars_fragment>
varying vec2 vUv;
varying vec4 vColor2;
void main() {
  float a = (1.0 - abs(vUv.x)) * (0.25 + 0.75 * vUv.y);
  gl_FragColor = vec4(vColor2.rgb * a * 1.6, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #ifdef USE_FOG
    gl_FragColor.rgb *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth) * 0.8;
  #endif
}`,
    });
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
  }

  add(from: Vec3, to: Vec3, color: Color, tail = 9, width = 1): void {
    const i = this.next;
    this.next = (this.next + 1) % this.capacity;
    this.used = Math.min(this.capacity, this.used + 1);
    this.from.setXYZW(i, from.x, from.y, from.z, this.time);
    this.to.setXYZW(i, to.x, to.y, to.z, tail);
    this.tint.setXYZW(i, color.r, color.g, color.b, width);
    this.from.needsUpdate = true;
    this.to.needsUpdate = true;
    this.tint.needsUpdate = true;
  }

  update(dt: number): void {
    this.time += dt;
    this.material.uniforms.uNow!.value = this.time;
    this.geometry.instanceCount = this.used;
  }

  clear(): void {
    this.used = 0;
    this.next = 0;
    this.geometry.instanceCount = 0;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}
