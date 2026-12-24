/**
 * Ribbons, flags and windsocks: one merged mesh whose vertex shader flaps them
 * downwind, so wind direction is readable from across the island.
 */
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  Mesh,
  MeshLambertMaterial,
  type WebGLProgramParametersWithUniforms,
} from 'three';
import { FABRIC } from '../palette';
import { WIND, shared } from '../uniforms';

export class ClothBuilder {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private wave: number[] = [];

  private vertex(x: number, y: number, z: number, c: Color, w: number, phase: number, amp: number, droop: number, nx: number, ny: number, nz: number): void {
    this.pos.push(x, y, z);
    this.nor.push(nx, ny, nz);
    this.col.push(c.r, c.g, c.b);
    this.wave.push(w, phase, amp, droop);
  }

  /**
   * A strip from an anchor streaming downwind: width varies from w0 to w1,
   * split into `rows` bands coloured by `color(u, v)`.
   */
  strip(
    x: number,
    y: number,
    z: number,
    length: number,
    w0: number,
    w1: number,
    segments: number,
    rows: number,
    color: (seg: number, row: number) => Color,
    phase: number,
    amp: number,
    droop: number,
  ): void {
    const nx = -WIND.y;
    const nz = WIND.x;
    const point = (s: number, r: number): [number, number, number, number] => {
      const t = s / segments;
      const width = w0 + (w1 - w0) * t;
      return [x + WIND.x * length * t, y + width * (0.5 - r / rows), z + WIND.y * length * t, t];
    };
    for (let s = 0; s < segments; s++) {
      for (let r = 0; r < rows; r++) {
        const c = color(s, r);
        const a = point(s, r);
        const b = point(s, r + 1);
        const d = point(s + 1, r);
        const e = point(s + 1, r + 1);
        for (const p of [a, b, e, a, e, d]) this.vertex(p[0], p[1], p[2], c, p[3], phase, amp, droop, nx, 0.25, nz);
      }
    }
  }

  /** A tapered windsock tube with alternating bands. */
  sock(x: number, y: number, z: number, length: number, r0: number, r1: number, phase: number): void {
    const segments = 6;
    const sides = 10;
    const sx = -WIND.y;
    const sz = WIND.x;
    const a = FABRIC[0]!;
    const b = FABRIC[3]!;
    for (let s = 0; s < segments; s++) {
      const c = s % 2 === 0 ? a : b;
      for (let k = 0; k < sides; k++) {
        const point = (seg: number, side: number) => {
          const t = seg / segments;
          const r = r0 + (r1 - r0) * t;
          const th = (side / sides) * Math.PI * 2;
          const ox = Math.cos(th) * r;
          const oy = Math.sin(th) * r;
          return {
            x: x + WIND.x * length * t + sx * ox,
            y: y + oy,
            z: z + WIND.y * length * t + sz * ox,
            n: [sx * Math.cos(th), Math.sin(th), sz * Math.cos(th)] as const,
            t,
          };
        };
        const p0 = point(s, k);
        const p1 = point(s, k + 1);
        const p2 = point(s + 1, k + 1);
        const p3 = point(s + 1, k);
        for (const p of [p0, p1, p2, p0, p2, p3]) this.vertex(p.x, p.y, p.z, c, p.t, phase, 0.14, 0.35, p.n[0], p.n[1], p.n[2]);
      }
    }
  }

  get empty(): boolean {
    return this.pos.length === 0;
  }

  build(): Mesh {
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new BufferAttribute(new Float32Array(this.nor), 3));
    g.setAttribute('color', new BufferAttribute(new Float32Array(this.col), 3));
    g.setAttribute('aCloth', new BufferAttribute(new Float32Array(this.wave), 4));
    g.computeBoundingSphere();
    if (g.boundingSphere) g.boundingSphere.radius += 1;
    const mesh = new Mesh(g, clothMaterial());
    mesh.matrixAutoUpdate = false;
    return mesh;
  }
}

export function clothMaterial(): MeshLambertMaterial {
  const material = new MeshLambertMaterial({ vertexColors: true, side: DoubleSide });
  material.onBeforeCompile = (shader: WebGLProgramParametersWithUniforms) => {
    shader.uniforms.uTime = shared.uTime;
    shader.uniforms.uWind = shared.uWind;
    // Thin fabric keeps one lighting normal, so its back face stays bright.
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nuniform vec2 uWind;\nattribute vec4 aCloth;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
{
  float w = aCloth.x, ph = aCloth.y, amp = aCloth.z;
  vec3 side = vec3(-uWind.y, 0.0, uWind.x);
  float gust = 0.75 + 0.25 * sin(uTime * 0.9 + ph * 0.3);
  float flap = sin(uTime * 7.3 - w * 8.0 + ph) * 0.8 + sin(uTime * 12.1 - w * 14.0 + ph * 1.7) * 0.25;
  float k = smoothstep(0.0, 0.35, w);
  transformed += side * flap * amp * k * gust;
  transformed.y += (cos(uTime * 6.1 - w * 7.0 + ph) * amp * 0.55 - aCloth.w * w * w * (1.3 - gust)) * k;
}`,
      );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * 0.18;',
    );
  };
  material.customProgramCacheKey = () => 'sb-cloth';
  return material;
}
