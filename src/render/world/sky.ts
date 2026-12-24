/** Gradient sky dome with a sun and soft drifting clouds. */
import { BackSide, Mesh, ShaderMaterial, SphereGeometry, Vector3 } from 'three';
import { PALETTE } from '../palette';
import { shared } from '../uniforms';

export class SkyView {
  readonly mesh: Mesh;
  private readonly material: ShaderMaterial;

  constructor() {
    this.material = new ShaderMaterial({
      uniforms: {
        uTime: shared.uTime,
        uWind: shared.uWind,
        uSunDir: shared.uSunDir,
        uZenith: { value: PALETTE.skyZenith },
        uMid: { value: PALETTE.skyMid },
        uHorizon: { value: PALETTE.skyHorizon },
        uSun: { value: PALETTE.sun },
        uCloud: { value: PALETTE.cloud },
        uStormColor: { value: PALETTE.stormFog },
        uStorm: { value: 0 },
      },
      side: BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      vertexShader: /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`,
      fragmentShader: /* glsl */ `
uniform float uTime, uStorm;
uniform vec2 uWind;
uniform vec3 uSunDir, uZenith, uMid, uHorizon, uSun, uCloud, uStormColor;
varying vec3 vDir;
float sHash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float sNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sHash(i), sHash(i + vec2(1.0, 0.0)), f.x), mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * sNoise(p); p = p * 2.13 + 7.1; a *= 0.5; }
  return s;
}
void main() {
  vec3 d = normalize(vDir);
  float h = d.y;
  vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.22, h));
  col = mix(col, uZenith, smoothstep(0.18, 0.75, h));
  col = mix(col, uHorizon * 0.82, smoothstep(0.0, -0.25, h));
  float sd = max(dot(d, uSunDir), 0.0);
  col += uSun * (smoothstep(0.9993, 0.9997, sd) * 1.4 + pow(sd, 180.0) * 0.45 + pow(sd, 12.0) * 0.12);
  if (h > 0.01) {
    vec2 p = d.xz / (h + 0.16) * 1.3 + uWind * uTime * 0.01;
    float f = fbm(p + fbm(p * 1.7) * 0.6);
    float cloud = smoothstep(0.52, 0.78, f) * smoothstep(0.01, 0.2, h);
    float lit = fbm(p * 1.4 + uSunDir.xz * 0.25);
    vec3 cc = mix(uCloud * 0.82, uCloud * 1.05 + uSun * 0.08, lit);
    col = mix(col, cc, cloud * 0.85);
    // Thin high streaks aligned with the wind.
    vec2 w = vec2(dot(p, uWind), dot(p, vec2(-uWind.y, uWind.x)));
    float streak = smoothstep(0.62, 0.9, fbm(vec2(w.x * 0.35, w.y * 2.8) + uTime * 0.004));
    col = mix(col, uCloud, streak * 0.35 * smoothstep(0.08, 0.35, h));
  }
  col = mix(col, uStormColor * (0.8 + 0.4 * fbm(d.xz * 4.0 + uTime * 0.05)), uStorm * 0.85);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
    });
    this.mesh = new Mesh(new SphereGeometry(100, 32, 18), this.material);
    this.mesh.renderOrder = -100;
    this.mesh.frustumCulled = false;
  }

  set storm(v: number) {
    this.material.uniforms.uStorm!.value = v;
  }

  update(camera: Vector3): void {
    this.mesh.position.copy(camera);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.removeFromParent();
  }
}
