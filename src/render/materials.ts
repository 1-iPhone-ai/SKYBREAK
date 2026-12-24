/**
 * Shared Lambert materials patched with small shader additions:
 * - surfaces: world-space masonry, planks, corrugation, etc. (no textures),
 *   plus crack and flash overlays for damageable instanced shapes;
 * - characters: two instance tint channels, dithered fading and a rim light
 *   so fighters stay legible against the terrain.
 */
import {
  DoubleSide,
  MeshBasicMaterial,
  MeshLambertMaterial,
  type MeshLambertMaterialParameters,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { shared } from './uniforms';

const NOISE_GLSL = /* glsl */ `
float sbHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float sbNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = sbHash(i), b = sbHash(i + vec2(1.0, 0.0)), c = sbHash(i + vec2(0.0, 1.0)), d = sbHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// Anti-aliased line of half width w around distance d; fades when thinner than a pixel.
float sbLine(float d, float w, float fw) {
  return (1.0 - smoothstep(w - fw, w + fw, d)) * clamp(w * 1.6 / max(fw, 1e-4), 0.0, 1.0);
}
`;

const PATTERN_GLSL = /* glsl */ `
vec3 sbPattern(float id, vec2 uv, vec3 wpos, vec3 n, vec3 base) {
  float fw = max(fwidth(uv.x), fwidth(uv.y)) * 0.75;
  bool flatTop = n.y > 0.7;
  if (id < 0.5) return base;
  if (id < 1.5) { // masonry
    float rowH = flatTop ? 1.1 : 0.55;
    float row = floor(uv.y / rowH);
    float u = uv.x + sbHash(vec2(row, 3.0)) * 1.3;
    float bw = flatTop ? 1.4 : 1.25;
    float cell = floor(u / bw);
    float dy = min(fract(uv.y / rowH), 1.0 - fract(uv.y / rowH)) * rowH;
    float dx = min(fract(u / bw), 1.0 - fract(u / bw)) * bw;
    float m = max(sbLine(dy, 0.018, fw), sbLine(dx, 0.016, fw));
    float tone = 0.93 + 0.12 * sbHash(vec2(cell, row));
    float grain = 0.96 + 0.08 * sbNoise(uv * 6.0);
    return base * tone * grain * (1.0 - 0.22 * m);
  }
  if (id < 2.5) { // planks (vertical on walls)
    float pw = 0.24;
    float idx = floor(uv.x / pw);
    float d = min(fract(uv.x / pw), 1.0 - fract(uv.x / pw)) * pw;
    float grain = sbNoise(vec2(uv.x * 30.0, uv.y * 2.0 + idx * 7.0));
    return base * (0.88 + 0.2 * sbHash(vec2(idx, 1.0))) * (0.93 + 0.12 * grain) * (1.0 - 0.35 * sbLine(d, 0.012, fw));
  }
  if (id < 3.5) { // corrugated sheet
    float s = sin(uv.x * 26.0);
    float vis = clamp(0.12 / max(fw, 1e-4), 0.0, 1.0);
    float sheet = floor(uv.x / 1.8);
    float d = min(fract(uv.y / 1.6), 1.0 - fract(uv.y / 1.6)) * 1.6;
    float rust = smoothstep(0.62, 0.86, sbNoise(uv * vec2(1.4, 0.35) + 17.0));
    vec3 c = base * (1.0 + 0.11 * s * vis) * (0.94 + 0.1 * sbHash(vec2(sheet, 2.0))) * (1.0 - 0.18 * sbLine(d, 0.015, fw));
    return mix(c, vec3(0.30, 0.14, 0.07), rust * 0.45);
  }
  if (id < 4.5) { // weathered copper with verdigris and rivet bands
    float patina = smoothstep(0.52, 0.82, sbNoise(uv * 0.9) * 0.65 + sbNoise(uv * 3.7) * 0.35);
    vec3 c = mix(base, vec3(0.12, 0.36, 0.30), patina * (flatTop ? 0.35 : 0.6));
    float d = min(fract(uv.y / 1.2), 1.0 - fract(uv.y / 1.2)) * 1.2;
    float u = fract(uv.x / 0.3) - 0.5;
    float rivet = step(length(vec2(u * 0.3, d - 0.09)), 0.028) * clamp(0.05 / max(fw, 1e-4), 0.0, 1.0);
    return c * (1.0 - 0.25 * sbLine(d, 0.02, fw)) * (1.0 - 0.3 * rivet) * (0.94 + 0.12 * sbNoise(uv * 8.0));
  }
  if (id < 5.5) { // solar cells
    vec2 g = fract(uv / 0.55);
    float d = min(min(g.x, 1.0 - g.x), min(g.y, 1.0 - g.y)) * 0.55;
    vec3 c = base * (0.85 + 0.3 * sbNoise(floor(uv / 0.55) * 3.1));
    return mix(c, vec3(0.55, 0.62, 0.7), sbLine(d, 0.014, fw) * 0.85);
  }
  if (id < 6.5) { // cast concrete panels with rain streaks
    float dx = min(fract(uv.x / 2.4), 1.0 - fract(uv.x / 2.4)) * 2.4;
    float dy = min(fract(uv.y / 1.5), 1.0 - fract(uv.y / 1.5)) * 1.5;
    float m = max(sbLine(dx, 0.014, fw), sbLine(dy, 0.014, fw));
    float streak = flatTop ? 0.0 : smoothstep(0.55, 0.9, sbNoise(vec2(uv.x * 2.3, uv.y * 0.18)));
    return base * (0.95 + 0.09 * sbNoise(uv * 4.0)) * (1.0 - 0.16 * m) * (1.0 - 0.12 * streak);
  }
  if (id < 7.5) { // rock mottling and limestone strata
    float strata = sin(wpos.y * 4.2 + sbNoise(wpos.xz * 0.35) * 4.0);
    float m = sbNoise(uv * 1.7) * 0.6 + sbNoise(uv * 6.0) * 0.4;
    return base * (0.86 + 0.24 * m) * (1.0 - 0.1 * smoothstep(0.55, 0.95, strata));
  }
  if (id < 8.5) { // sandbag weave
    return base * (0.92 + 0.14 * sbNoise(uv * 14.0));
  }
  if (id < 9.5) { // roof tiles
    float row = floor(uv.y / 0.28);
    float u = uv.x / 0.32 + mod(row, 2.0) * 0.5;
    float scallop = abs(fract(u) - 0.5) * 2.0;
    float d = fract(uv.y / 0.28) * 0.28;
    return base * (0.9 + 0.18 * sbHash(vec2(floor(u), row))) * (1.0 - 0.28 * sbLine(d, 0.02 + 0.03 * scallop, fw));
  }
  if (id < 10.5) { // composite salvage panels: diagonal weave and seam
    float a = (uv.x + uv.y) / 0.7;
    float d = min(fract(a), 1.0 - fract(a)) * 0.5;
    float dx = min(fract(uv.x / 1.333), 1.0 - fract(uv.x / 1.333)) * 1.333;
    return base * (0.95 + 0.08 * sbNoise(uv * 3.0)) * (1.0 - 0.07 * sbLine(d, 0.03, fw)) * (1.0 - 0.14 * sbLine(dx, 0.015, fw));
  }
  if (id < 11.5) { // deck boards
    float pw = 0.3;
    float idx = floor(uv.y / pw);
    float d = min(fract(uv.y / pw), 1.0 - fract(uv.y / pw)) * pw;
    float grain = sbNoise(vec2(uv.x * 2.0 + idx * 5.0, uv.y * 24.0));
    float joint = abs(fract(uv.x / 2.6 + sbHash(vec2(idx, 4.0))) - 0.5) * 2.6;
    return base * (0.88 + 0.2 * sbHash(vec2(idx, 9.0))) * (0.92 + 0.14 * grain)
      * (1.0 - 0.38 * sbLine(d, 0.012, fw)) * (1.0 - 0.3 * sbLine(joint, 0.012, fw));
  }
  // metal plate seams
  float dx = min(fract(uv.x / 1.6), 1.0 - fract(uv.x / 1.6)) * 1.6;
  float dy = min(fract(uv.y / 1.1), 1.0 - fract(uv.y / 1.1)) * 1.1;
  return base * (0.95 + 0.1 * sbNoise(uv * 2.5)) * (1.0 - 0.2 * max(sbLine(dx, 0.012, fw), sbLine(dy, 0.012, fw)));
}

float sbCracks(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  float d1 = 8.0, d2 = 8.0;
  for (int y = -1; y <= 1; y++) {
    for (int x = -1; x <= 1; x++) {
      vec2 g = vec2(float(x), float(y));
      vec2 o = vec2(sbHash(i + g), sbHash(i + g + 41.7));
      vec2 r = g + o - f;
      float d = dot(r, r);
      if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
    }
  }
  return sqrt(d2) - sqrt(d1);
}
`;

export interface SurfaceOptions extends MeshLambertMaterialParameters {
  /** Instanced shapes with per-instance aInst = (damage, white flash, warning flash). */
  damage?: boolean;
}

export function surfaceMaterial(options: SurfaceOptions = {}): MeshLambertMaterial {
  const { damage, ...params } = options;
  const material = new MeshLambertMaterial({ vertexColors: true, ...params });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTime = shared.uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aPat;
varying float vPat;
varying vec3 vSurfPos;
varying vec3 vSurfNormal;
${damage ? 'attribute vec3 aInst;\nvarying vec3 vInst;\nvarying vec3 vLocal;\nvarying vec3 vLocalNormal;' : ''}`,
      )
      .replace(
        '#include <fog_vertex>',
        `#include <fog_vertex>
vec4 sbWorld = vec4(transformed, 1.0);
vec3 sbN = objectNormal;
#ifdef USE_INSTANCING
  sbWorld = instanceMatrix * sbWorld;
  sbN = mat3(instanceMatrix) * sbN;
#endif
vSurfPos = (modelMatrix * sbWorld).xyz;
vSurfNormal = normalize(mat3(modelMatrix) * sbN);
vPat = aPat;
${damage ? 'vInst = aInst;\nvLocal = position;\nvLocalNormal = normal;\n#ifdef USE_INSTANCING\n  vLocal += vec3(instanceMatrix[3].x, 0.0, instanceMatrix[3].z) * 0.37;\n#endif' : ''}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
varying float vPat;
varying vec3 vSurfPos;
varying vec3 vSurfNormal;
${damage ? 'varying vec3 vInst;\nvarying vec3 vLocal;\nvarying vec3 vLocalNormal;' : ''}
${NOISE_GLSL}
${PATTERN_GLSL}`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec3 sbn = normalize(vSurfNormal);
  vec2 sbuv = abs(sbn.y) > 0.7 ? vSurfPos.xz : vec2(dot(vSurfPos.xz, normalize(vec2(-sbn.z, sbn.x))), vSurfPos.y);
  diffuseColor.rgb = sbPattern(floor(vPat + 0.5), sbuv, vSurfPos, sbn, diffuseColor.rgb);
${
  damage
    ? `  if (vInst.x > 0.01) {
    vec3 ln = abs(vLocalNormal);
    vec2 cuv = ln.y > 0.7 ? vLocal.xz : (ln.x > 0.7 ? vLocal.zy : vLocal.xy);
    float fwc = fwidth(cuv.x * 1.3) + 0.002;
    float c = sbCracks(cuv * 1.3);
    float crack = 1.0 - smoothstep(0.02 + 0.03 * vInst.x, 0.02 + 0.03 * vInst.x + fwc, c);
    if (vInst.x > 0.8) crack = max(crack, 1.0 - smoothstep(0.035, 0.035 + fwc * 2.4, sbCracks(cuv * 3.1 + 7.0)));
    diffuseColor.rgb *= 1.0 - 0.16 * vInst.x;
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.035, 0.025, 0.02), crack * min(1.0, 0.35 + vInst.x));
  }`
    : ''
}
}`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
${
  damage
    ? `totalEmissiveRadiance += vec3(0.55, 0.85, 0.9) * vInst.y;
totalEmissiveRadiance += vec3(0.9, 0.18, 0.05) * vInst.z * (0.55 + 0.45 * sin(uTime * 22.0));`
    : ''
}`,
      );
  };
  material.customProgramCacheKey = () => `sb-surface-${damage ? 'd' : 's'}`;
  return material;
}

/** Characters: aTint selects the instance colour channel; aFade dithers out. */
export function characterMaterial(params: MeshLambertMaterialParameters = {}): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ vertexColors: true, ...params });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    // Thin fabric keeps one lighting normal, so its back face stays bright.
    if (params.side === DoubleSide) {
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
    }
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float aTint;
attribute vec3 aColor2;
attribute float aFade;
varying float vFade;`,
      )
      .replace(
        '#include <color_vertex>',
        `vColor = vec4(1.0);
vColor.rgb *= color;
#ifdef USE_INSTANCING_COLOR
  if (aTint > 1.5) vColor.rgb *= aColor2;
  else if (aTint > 0.5) vColor.rgb *= instanceColor.rgb;
#endif
vFade = aFade;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying float vFade;
float sbBayer(vec2 p) {
  ivec2 q = ivec2(mod(p, 4.0));
  int i = q.x + q.y * 4;
  float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
  return (m[i] + 0.5) / 16.0;
}`,
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
if (vFade < 0.999 && vFade < sbBayer(gl_FragCoord.xy)) discard;`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
{
  float sbRim = pow(1.0 - saturate(dot(normalize(vViewPosition), normal)), 2.6);
  reflectedLight.indirectDiffuse += (diffuseColor.rgb * 0.55 + vec3(0.06, 0.09, 0.12)) * sbRim * 0.85;
  reflectedLight.indirectDiffuse += diffuseColor.rgb * 0.08;
}`,
      );
  };
  material.customProgramCacheKey = () => (params.side === DoubleSide ? 'sb-character-fabric' : 'sb-character');
  return material;
}

/** Instanced pickups: gentle bob and spin from aAnim = (phase, spin, bob). */
export function lootMaterial(): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTime = shared.uTime;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uTime;
attribute vec3 aAnim;
mat2 sbSpin() {
  float a = aAnim.x * 6.2832 + uTime * aAnim.y;
  return mat2(cos(a), -sin(a), sin(a), cos(a));
}`,
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
objectNormal.xz = sbSpin() * objectNormal.xz;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
transformed.xz = sbSpin() * transformed.xz;
transformed.y += (sin(uTime * 2.2 + aAnim.x * 6.2832) + 1.0) * aAnim.z;`,
      );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * 0.22;`,
    );
  };
  material.customProgramCacheKey = () => 'sb-loot';
  return material;
}

/** Unlit vertex colours for lamps, screens and energy cores. */
export function glowMaterial(): MeshBasicMaterial {
  return new MeshBasicMaterial({ vertexColors: true, toneMapped: false });
}
