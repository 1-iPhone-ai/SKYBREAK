/**
 * Original low-poly character parts, outfit variants and weapon models.
 *
 * Part geometry is authored around its joint: limbs hang along -Y, the torso and
 * head rise along +Y, forward is -Z. Weapon geometry sits around the grip with
 * the barrel along -Z. Tint channels: 1 = outfit colour, 2 = accent colour.
 */
import { BufferAttribute, BufferGeometry, Color, Matrix4 } from 'three';
import { GeoBuilder, type FaceStyle } from '../geo/builder';
import { col } from '../palette';

export const SKELETON = {
  pelvis: 0.93,
  waist: 1.0,
  neck: 1.47,
  shoulderX: 0.225,
  shoulderY: 1.38,
  hipX: 0.1,
  hipY: 0.92,
  thigh: 0.43,
  shin: 0.43,
  upperArm: 0.29,
  forearm: 0.31,
} as const;

/** Weapon handling points relative to the right-hand grip (weapon space). */
export const WEAPON_POINTS = {
  carbine: { fore: [0, -0.015, -0.27], muzzle: [0, 0.045, -0.56], stock: 0.2 },
  scattergun: { fore: [0, -0.02, -0.31], muzzle: [0, 0.045, -0.57], stock: 0.2 },
  longrifle: { fore: [0, -0.01, -0.38], muzzle: [0, 0.05, -0.88], stock: 0.22 },
} as const;

const tinted = (shade = 1, tint: 1 | 2 = 1): FaceStyle => ({ color: new Color(shade, shade, shade), tint });
const solid = (hex: string): FaceStyle => ({ color: col(hex) });

const DARK = solid('#232b31');
const LEATHER = solid('#4a382c');
const GLOVE = solid('#2c2522');
const METAL = solid('#7f8e93');
const GUNMETAL = solid('#39454b');
const WOOD = solid('#8a5a36');

function build(fn: (b: GeoBuilder) => void): BufferGeometry {
  const b = new GeoBuilder();
  b.gradient = 0.08;
  fn(b);
  return b.build({ tint: true });
}

/** Tapered prism from y0 to y1 with independent half widths and depths. */
function prism(b: GeoBuilder, y0: number, y1: number, w0: number, d0: number, w1: number, d1: number, style: FaceStyle, z0 = 0, z1 = 0): void {
  const a = [-w0, y0, z0 + d0] as const;
  const c = [w0, y0, z0 + d0] as const;
  const e = [w0, y0, z0 - d0] as const;
  const f = [-w0, y0, z0 - d0] as const;
  const g = [-w1, y1, z1 + d1] as const;
  const h = [w1, y1, z1 + d1] as const;
  const i = [w1, y1, z1 - d1] as const;
  const j = [-w1, y1, z1 - d1] as const;
  b.quad(a, c, h, g, style, [0.86, 0.86, 0.95, 0.95]);
  b.quad(e, f, j, i, style, [0.9, 0.9, 1, 1]);
  b.quad(c, e, i, h, style, [0.84, 0.84, 0.92, 0.92]);
  b.quad(f, a, g, j, style, [0.8, 0.8, 0.9, 0.9]);
  b.quad(g, h, i, j, style, [1.05, 1.05, 1.05, 1.05]);
  b.quad(f, e, c, a, style, [0.65, 0.65, 0.65, 0.65]);
}

export interface PartSet {
  pelvis: BufferGeometry;
  torso: BufferGeometry;
  head: BufferGeometry;
  helmets: BufferGeometry[];
  packs: BufferGeometry[];
  upperArm: BufferGeometry;
  forearm: BufferGeometry;
  thigh: BufferGeometry;
  shin: BufferGeometry;
  boot: BufferGeometry;
  wing: BufferGeometry;
  impostor: BufferGeometry;
  weapons: Record<'carbine' | 'scattergun' | 'longrifle' | 'pick' | 'mend' | 'cell' | 'tool', BufferGeometry>;
}

export function buildParts(): PartSet {
  return {
    pelvis: build((b) => {
      prism(b, -0.1, 0.09, 0.13, 0.095, 0.155, 0.11, tinted(0.72, 2));
      b.box(0, 0.075, 0, 0.162, 0.032, 0.117, LEATHER);
      b.box(0, 0.072, -0.118, 0.04, 0.028, 0.008, solid('#d9b45a'));
      for (const s of [-1, 1]) b.box(s * 0.17, -0.02, 0.02, 0.032, 0.062, 0.05, tinted(0.55));
    }),
    torso: build((b) => {
      prism(b, -0.02, 0.18, 0.135, 0.092, 0.15, 0.1, tinted(0.82));
      prism(b, 0.18, 0.45, 0.15, 0.1, 0.205, 0.118, tinted(1));
      prism(b, 0.45, 0.5, 0.2, 0.11, 0.11, 0.08, tinted(0.9));
      // Chest plate and side straps in the accent colour.
      prism(b, 0.2, 0.4, 0.09, 0.02, 0.135, 0.022, tinted(1, 2), -0.105, -0.122);
      for (const s of [-1, 1]) b.box(s * 0.11, 0.3, -0.112, 0.018, 0.17, 0.012, DARK);
      b.box(0, 0.19, -0.104, 0.14, 0.022, 0.012, DARK);
      b.box(0.065, 0.335, -0.148, 0.022, 0.022, 0.006, solid('#8ff7ff'));
      b.box(0, 0.475, 0, 0.085, 0.03, 0.085, DARK);
      b.box(0, 0.3, 0.115, 0.11, 0.12, 0.012, DARK);
    }),
    head: build((b) => {
      b.cylinder(0, -0.02, 0, 0.055, 0.052, 0.09, 8, DARK);
      b.ellipsoid(0, 0.155, 0.005, 0.118, 0.132, 0.122, 1, tinted(0.62));
      // Visor band and glow strip read the facing direction at a glance.
      b.box(0, 0.165, -0.104, 0.082, 0.042, 0.024, solid('#101a20'));
      b.box(0, 0.172, -0.13, 0.068, 0.012, 0.004, solid('#ffd36b'));
      prism(b, 0.05, 0.11, 0.05, 0.03, 0.072, 0.03, tinted(0.95, 2), -0.072, -0.085);
    }),
    helmets: [
      // Rounded shell with a brim.
      build((b) => {
        b.ellipsoid(0, 0.215, 0.012, 0.145, 0.105, 0.15, 1, tinted(1, 2));
        b.box(0, 0.212, -0.135, 0.105, 0.012, 0.045, tinted(0.75, 2));
        for (const s of [-1, 1]) b.ellipsoid(s * 0.135, 0.16, 0.01, 0.03, 0.05, 0.05, 0, DARK);
      }),
      // Swept crest.
      build((b) => {
        b.ellipsoid(0, 0.205, 0.015, 0.134, 0.095, 0.14, 1, tinted(0.92));
        prism(b, 0.27, 0.39, 0.016, 0.15, 0.012, 0.06, tinted(1, 2), 0.01, 0.08);
        for (const s of [-1, 1]) b.box(s * 0.13, 0.17, 0.02, 0.022, 0.045, 0.045, tinted(1, 2));
      }),
      // Pointed hood with goggles.
      build((b) => {
        b.ellipsoid(0, 0.19, 0.035, 0.15, 0.135, 0.15, 1, tinted(0.85));
        b.with(new Matrix4().makeRotationX(0.85).setPosition(0, 0.24, 0.08), () => b.cylinder(0, 0, 0, 0.11, 0.008, 0.2, 7, tinted(0.75)));
        for (const s of [-1, 1]) b.box(s * 0.045, 0.235, -0.122, 0.035, 0.028, 0.018, solid('#3fd3e8'));
        b.box(0, 0.235, -0.11, 0.1, 0.012, 0.012, LEATHER);
      }),
      // Flat-topped block with antenna.
      build((b) => {
        prism(b, 0.19, 0.3, 0.145, 0.145, 0.12, 0.125, tinted(1, 2), 0.005, 0.01);
        b.box(0, 0.302, 0.01, 0.07, 0.014, 0.08, tinted(0.7));
        b.box(0.11, 0.39, 0.06, 0.008, 0.1, 0.008, DARK);
        b.box(0.11, 0.495, 0.06, 0.018, 0.018, 0.018, solid('#ff6b57'));
      }),
    ],
    packs: [
      // Twin air canisters.
      build((b) => {
        b.box(0, 0.28, 0.135, 0.13, 0.16, 0.02, DARK);
        for (const s of [-1, 1]) {
          b.cylinder(s * 0.075, 0.12, 0.2, 0.062, 0.062, 0.3, 8, tinted(1, 2));
          b.ellipsoid(s * 0.075, 0.42, 0.2, 0.062, 0.045, 0.062, 1, tinted(1, 2));
          b.cylinder(s * 0.075, 0.45, 0.2, 0.02, 0.02, 0.04, 6, METAL);
          b.box(s * 0.075, 0.25, 0.2, 0.07, 0.015, 0.07, DARK);
        }
      }),
      // Rolled wing bundle above a soft satchel.
      build((b) => {
        b.with(new Matrix4().makeRotationZ(Math.PI / 2).setPosition(0, 0.46, 0.17), () => {
          b.cylinder(0, -0.24, 0, 0.085, 0.085, 0.48, 9, tinted(1, 2));
          for (const y of [-0.14, 0.14]) b.cylinder(0, y - 0.015, 0, 0.092, 0.092, 0.03, 9, LEATHER);
        });
        prism(b, 0.08, 0.34, 0.11, 0.055, 0.12, 0.06, tinted(0.66), 0.165, 0.16);
      }),
      // Tall supply crate with a whip antenna.
      build((b) => {
        b.box(0, 0.31, 0.215, 0.15, 0.19, 0.085, tinted(0.7));
        b.box(0, 0.31, 0.302, 0.11, 0.14, 0.006, tinted(1, 2));
        for (const y of [0.13, 0.49]) b.box(0, y, 0.215, 0.158, 0.018, 0.092, solid('#c8763e'));
        b.box(0.11, 0.72, 0.24, 0.009, 0.25, 0.009, DARK);
        b.box(0.11, 0.98, 0.24, 0.022, 0.022, 0.022, solid('#ffd36b'));
      }),
      // Ducted fan.
      build((b) => {
        b.box(0, 0.3, 0.135, 0.1, 0.13, 0.025, DARK);
        const n = 10;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2;
          b.with(new Matrix4().makeRotationZ(a).setPosition(0, 0.31, 0.21), () => b.box(0, 0.175, 0, 0.058, 0.024, 0.042, tinted(1, 2)));
        }
        for (let i = 0; i < 3; i++) {
          b.with(new Matrix4().makeRotationZ((i / 3) * Math.PI * 2).setPosition(0, 0.31, 0.205), () => b.box(0, 0.08, 0, 0.025, 0.085, 0.008, METAL));
        }
        b.ellipsoid(0, 0.31, 0.23, 0.045, 0.045, 0.05, 1, solid('#8ff7ff'));
      }),
    ],
    upperArm: build((b) => {
      b.ellipsoid(0, -0.012, 0, 0.078, 0.07, 0.078, 1, tinted(1, 2));
      b.cylinder(0, -0.3, 0, 0.046, 0.058, 0.3, 7, tinted(0.9));
    }),
    forearm: build((b) => {
      b.cylinder(0, -0.25, 0, 0.038, 0.05, 0.26, 7, tinted(0.85));
      b.cylinder(0, -0.22, 0, 0.049, 0.054, 0.11, 7, tinted(1, 2));
      b.box(0, -0.295, 0, 0.036, 0.048, 0.04, GLOVE);
      b.box(0, -0.35, -0.008, 0.032, 0.018, 0.032, GLOVE);
    }),
    thigh: build((b) => {
      b.cylinder(0, -0.45, 0, 0.066, 0.09, 0.46, 7, tinted(0.74));
      b.box(0.075, -0.24, 0, 0.022, 0.07, 0.048, tinted(0.9, 2));
    }),
    shin: build((b) => {
      b.cylinder(0, -0.43, 0, 0.05, 0.066, 0.43, 7, tinted(0.68));
      b.box(0, -0.02, -0.058, 0.05, 0.055, 0.028, tinted(1, 2));
      b.cylinder(0, -0.43, 0, 0.064, 0.062, 0.13, 7, LEATHER);
    }),
    boot: build((b) => {
      prism(b, -0.07, 0.035, 0.062, 0.115, 0.055, 0.068, LEATHER, -0.035, 0);
      b.box(0, -0.072, -0.04, 0.068, 0.014, 0.125, DARK);
    }),
    wing: wingGeometry(),
    impostor: build((b) => {
      for (const s of [-1, 1]) {
        b.box(s * 0.1, 0.46, 0, 0.07, 0.46, 0.08, tinted(0.7));
        b.box(s * 0.27, 1.14, 0, 0.055, 0.29, 0.06, tinted(0.9, 2));
      }
      prism(b, 0.9, 1.46, 0.15, 0.1, 0.21, 0.12, tinted(1));
      b.box(0, 1.25, 0.16, 0.13, 0.18, 0.07, tinted(0.85, 2));
      b.box(0, 1.64, 0, 0.12, 0.13, 0.12, tinted(0.65));
      b.box(0, 1.72, 0, 0.14, 0.07, 0.14, tinted(1, 2));
      b.box(0, 1.1, -0.2, 0.035, 0.05, 0.32, GUNMETAL);
    }),
    weapons: {
      carbine: build((b) => {
        const shell = solid('#2f5d64');
        const accent = solid('#e8893a');
        b.box(0, 0.045, -0.12, 0.033, 0.052, 0.2, shell);
        b.box(0, 0.045, -0.34, 0.026, 0.034, 0.06, GUNMETAL);
        b.box(0, 0.048, -0.48, 0.013, 0.013, 0.09, METAL);
        b.box(0, 0.048, -0.565, 0.019, 0.019, 0.016, GUNMETAL);
        b.with(new Matrix4().makeRotationX(0.22).setPosition(0, -0.07, -0.16), () => b.box(0, 0, 0, 0.022, 0.085, 0.038, GUNMETAL));
        b.with(new Matrix4().makeRotationX(-0.25).setPosition(0, -0.045, 0.012), () => b.box(0, 0, 0, 0.022, 0.055, 0.025, DARK));
        prism(b, -0.02, 0.075, 0.022, 0.035, 0.024, 0.07, shell, 0.15, 0.135);
        b.box(0, 0.035, 0.215, 0.028, 0.065, 0.014, DARK);
        b.box(0, 0.115, -0.1, 0.012, 0.018, 0.07, GUNMETAL);
        b.box(0.035, 0.05, -0.14, 0.004, 0.018, 0.12, accent);
        b.box(-0.035, 0.05, -0.14, 0.004, 0.018, 0.12, accent);
        b.box(0, 0.0, -0.27, 0.024, 0.022, 0.06, DARK);
      }),
      scattergun: build((b) => {
        const shell = solid('#8c3f30');
        b.box(0, 0.035, -0.08, 0.04, 0.056, 0.14, shell);
        for (const s of [-1, 1]) {
          b.box(s * 0.022, 0.055, -0.39, 0.02, 0.02, 0.18, GUNMETAL);
          b.box(s * 0.022, 0.055, -0.575, 0.023, 0.023, 0.012, METAL);
        }
        b.box(0, -0.005, -0.31, 0.046, 0.034, 0.085, WOOD);
        b.with(new Matrix4().makeRotationX(-0.25).setPosition(0, -0.045, 0.012), () => b.box(0, 0, 0, 0.024, 0.058, 0.028, WOOD));
        prism(b, -0.045, 0.06, 0.026, 0.045, 0.026, 0.08, WOOD, 0.15, 0.12);
        b.box(0, 0.096, -0.07, 0.016, 0.008, 0.09, METAL);
        b.box(0.043, 0.035, -0.08, 0.004, 0.02, 0.09, solid('#ffd36b'));
      }),
      longrifle: build((b) => {
        const shell = solid('#c9bfa6');
        b.box(0, 0.035, -0.12, 0.03, 0.05, 0.22, shell);
        b.box(0, 0.048, -0.54, 0.014, 0.014, 0.22, GUNMETAL);
        b.box(0, 0.048, -0.8, 0.011, 0.011, 0.08, METAL);
        b.box(0, 0.048, -0.875, 0.024, 0.024, 0.02, GUNMETAL);
        b.box(0, 0.015, -0.4, 0.024, 0.02, 0.09, solid('#2f5d64'));
        // Scope with a lit lens.
        b.with(new Matrix4().makeRotationX(Math.PI / 2).setPosition(0, 0.135, -0.1), () => {
          b.cylinder(0, -0.14, 0, 0.032, 0.032, 0.28, 8, DARK);
          b.cylinder(0, -0.19, 0, 0.042, 0.042, 0.06, 8, GUNMETAL);
        });
        b.box(0, 0.135, -0.292, 0.028, 0.028, 0.003, solid('#8ff7ff'));
        for (const z of [-0.18, -0.02]) b.box(0, 0.095, z, 0.012, 0.018, 0.016, GUNMETAL);
        b.with(new Matrix4().makeRotationX(-0.25).setPosition(0, -0.045, 0.012), () => b.box(0, 0, 0, 0.022, 0.055, 0.025, DARK));
        prism(b, -0.05, 0.07, 0.022, 0.05, 0.022, 0.085, shell, 0.17, 0.14);
        b.box(0, 0.02, 0.24, 0.028, 0.075, 0.014, DARK);
        b.box(0.032, 0.035, -0.16, 0.003, 0.014, 0.14, solid('#2f5d64'));
      }),
      pick: build((b) => {
        const head = solid('#c8763e');
        b.box(0, 0.18, 0, 0.018, 0.3, 0.018, WOOD);
        b.box(0, -0.08, 0, 0.022, 0.05, 0.022, LEATHER);
        b.box(0, 0.47, 0, 0.03, 0.04, 0.045, GUNMETAL);
        prism(b, 0.45, 0.49, 0.016, 0.07, 0.012, 0.06, head, -0.11, -0.12);
        b.with(new Matrix4().makeRotationX(-0.5).setPosition(0, 0.44, -0.21), () => b.box(0, 0, 0, 0.01, 0.014, 0.055, METAL));
        b.box(0, 0.47, 0.085, 0.034, 0.038, 0.045, head);
      }),
      mend: build((b) => {
        b.cylinder(0, -0.08, -0.02, 0.05, 0.05, 0.15, 10, solid('#f1efe6'));
        b.cylinder(0, 0.07, -0.02, 0.028, 0.028, 0.035, 8, solid('#3fae6a'));
        b.box(0, -0.005, -0.02, 0.053, 0.018, 0.053, solid('#3fae6a'));
        b.box(0, -0.005, -0.072, 0.012, 0.042, 0.004, solid('#3fae6a'));
      }),
      cell: build((b) => {
        b.with(new Matrix4().makeRotationX(Math.PI / 2).setPosition(0, 0, -0.03), () => {
          b.cylinder(0, -0.03, 0, 0.08, 0.08, 0.06, 6, solid('#2c4f7c'));
          b.cylinder(0, -0.036, 0, 0.042, 0.042, 0.072, 6, solid('#6fe8ff'));
        });
      }),
      tool: build((b) => {
        b.box(0, 0.035, -0.09, 0.035, 0.05, 0.13, solid('#d9a441'));
        b.box(0, 0.035, -0.09, 0.038, 0.016, 0.1, DARK);
        b.with(new Matrix4().makeRotationX(-0.25).setPosition(0, -0.045, 0.012), () => b.box(0, 0, 0, 0.022, 0.055, 0.025, DARK));
        for (const s of [-1, 1]) b.box(s * 0.028, 0.045, -0.26, 0.008, 0.012, 0.05, METAL);
        b.box(0, 0.045, -0.265, 0.018, 0.018, 0.018, solid('#6fe8ff'));
        b.box(0, 0.1, -0.02, 0.02, 0.018, 0.035, solid('#6fe8ff'));
      }),
    },
  };
}

/**
 * A wing membrane panel on the unit triangle: origin at the shoulder, +X toward
 * the wrist, +Y toward the ankle. Striped so the fabric reads at distance.
 */
function wingGeometry(): BufferGeometry {
  const n = 6;
  const pos: number[] = [];
  const nor: number[] = [];
  const colr: number[] = [];
  const tint: number[] = [];
  const point = (i: number, j: number) => {
    const u = i / n;
    const v = j / n;
    // A gentle billow toward +Z (the membrane normal after mapping).
    const billow = Math.sin(Math.min(1, u + v) * Math.PI) * 0.05 * (1 - Math.abs(u - v));
    return [u, v, billow] as const;
  };
  const tri = (a: readonly number[], b: readonly number[], c: readonly number[], shade: number, t: number) => {
    for (const p of [a, b, c]) {
      pos.push(p[0]!, p[1]!, p[2]!);
      nor.push(0, 0, 1);
      colr.push(shade, shade, shade);
      tint.push(t);
    }
  };
  for (let i = 0; i < n; i++) {
    for (let j = 0; i + j < n; j++) {
      const stripe = (i + j) % 3 === 2;
      const edge = i + j === n - 1;
      const shade = edge ? 0.45 : stripe ? 1.25 : 1;
      const t = stripe && !edge ? 2 : 1;
      tri(point(i, j), point(i + 1, j), point(i, j + 1), shade, t);
      if (i + j < n - 1) tri(point(i + 1, j), point(i + 1, j + 1), point(i, j + 1), shade, t);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new BufferAttribute(new Float32Array(colr), 3));
  g.setAttribute('aTint', new BufferAttribute(new Float32Array(tint), 1));
  return g;
}
