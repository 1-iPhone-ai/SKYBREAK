/**
 * The drop ship: an original cargo airship with a striped gas envelope, copper
 * ribs, a plank-decked gondola and twin ducted propellers.
 */
import { Color, Group, Matrix4, Mesh, type Material } from 'three';
import { flightPosition, flightVelocity } from '../sim/match/flight';
import type { Sim } from '../sim/sim';
import { SIM_DT } from '../sim/tuning';
import { GeoBuilder } from './geo/builder';
import { PATTERN } from './geo/styles';
import { glowMaterial, surfaceMaterial } from './materials';
import { FABRIC, PALETTE, col } from './palette';
import { beam } from './shapes';

export class AirshipView {
  readonly group = new Group();
  private readonly ship = new Group();
  private readonly props: Mesh[] = [];
  private readonly materials: Material[];
  private sim: Sim | null = null;
  private spin = 0;

  constructor() {
    const surface = surfaceMaterial();
    const glow = glowMaterial();
    this.materials = [surface, glow];
    const hull = new Mesh(hullGeometry(), surface);
    hull.castShadow = true;
    const lights = new Mesh(lightGeometry(), glow);
    this.ship.add(hull, lights);
    const prop = propellerGeometry();
    for (const s of [-1, 1]) {
      const p = new Mesh(prop, surface);
      p.position.set(s * 6.6, 2.4, 6.4);
      this.props.push(p);
      this.ship.add(p);
    }
    this.group.add(this.ship);
    this.group.visible = false;
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.group.visible = false;
  }

  update(dt: number, alpha: number): void {
    const f = this.sim?.flight;
    this.group.visible = !!f?.active;
    if (!f?.active) return;
    const p = flightPosition(f, Math.max(0, f.t - SIM_DT * (1 - alpha)));
    const v = flightVelocity(f);
    this.ship.position.set(p.x, p.y, p.z);
    this.ship.rotation.set(0, Math.atan2(-v.x, -v.z), 0);
    this.spin += dt * 14;
    this.props.forEach((m, i) => (m.rotation.z = i ? -this.spin : this.spin));
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof Mesh) o.geometry.dispose();
    });
    for (const m of this.materials) m.dispose();
    this.group.removeFromParent();
  }
}

/** Bow toward local -Z; riders sit at the origin inside the gondola. */
function hullGeometry() {
  const b = new GeoBuilder();
  b.gradient = 0;
  const cream = col('#f1e6c8');
  const teal = col('#2e8c8f');
  const coral = FABRIC[0]!;
  const rib = { color: PALETTE.copper, pattern: PATTERN.copper };
  // Envelope built from latitude rings so the gores can alternate colour.
  const rings = 18;
  const gores = 16;
  const L = 17;
  const R = 5.4;
  const cy = 8.2;
  const profile = (t: number) => {
    const z = -L + 2 * L * t;
    const u = z / L;
    // Fuller bow, tapering stern.
    const r = R * Math.sqrt(Math.max(0, 1 - u * u)) * (1 - 0.18 * Math.max(0, u));
    return { z, r };
  };
  const at = (i: number, j: number): [number, number, number] => {
    const { z, r } = profile(i / rings);
    const a = (j / gores) * Math.PI * 2;
    return [Math.cos(a) * r, cy + Math.sin(a) * r * 0.9, z];
  };
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < gores; j++) {
      const stripe = j % 4;
      let color: Color = stripe === 0 ? coral : stripe === 2 ? teal : cream;
      if (i === 8 || i === 9) color = PALETTE.gold;
      const shade = 0.78 + 0.22 * Math.max(0, Math.sin(((j + 0.5) / gores) * Math.PI * 2)) + 0.06;
      b.quad(at(i, j), at(i, j + 1), at(i + 1, j + 1), at(i + 1, j), { color }, [shade, shade, shade, shade]);
    }
  }
  for (const i of [3, 7, 11, 15]) {
    for (let j = 0; j < gores; j++) {
      const a = at(i, j);
      const c = at(i, j + 1);
      beam(b, a[0] * 1.01, a[1], a[2], c[0] * 1.01, c[1], c[2], 0.13, rib);
    }
  }
  b.ellipsoid(0, cy, -L, 0.7, 0.7, 0.9, 1, rib);
  // Tail fins in bright fabric with copper leading edges.
  for (let k = 0; k < 4; k++) {
    const rot = new Matrix4().makeRotationZ((k * Math.PI) / 2 + Math.PI / 4);
    rot.setPosition(0, cy, 0);
    b.with(rot, () => {
      const fin = { color: k % 2 ? FABRIC[3]! : coral };
      const p0: [number, number, number] = [2.0, 0, L * 0.55];
      const p1: [number, number, number] = [6.2, 0, L * 0.92];
      const p2: [number, number, number] = [6.2, 0, L * 1.14];
      const p3: [number, number, number] = [1.0, 0, L * 1.0];
      b.quad(p0, p1, p2, p3, fin);
      b.quad(p3, p2, p1, p0, fin);
      beam(b, p0[0], p0[1], p0[2], p1[0], p1[1], p1[2], 0.12, rib);
      beam(b, p1[0], p1[1], p1[2], p2[0], p2[1], p2[2], 0.1, rib);
    });
  }
  // Gondola: a boat-like hull under the envelope with an open stern deck.
  const hullColor = { color: col('#8c5a39'), pattern: PATTERN.planks };
  const deck = { color: PALETTE.deck, pattern: PATTERN.deck };
  const outline: [number, number][] = [
    [0, -6.8],
    [1.8, -5.2],
    [2.3, -1],
    [2.3, 4.6],
    [-2.3, 4.6],
    [-2.3, -1],
    [-1.8, -5.2],
  ];
  const ring = (y: number, k: number) => outline.map(([x, z]) => [x * k, y, z * (0.7 + 0.3 * k)] as [number, number, number]);
  const keel = ring(-3.1, 0.55);
  const mid = ring(-1.9, 1);
  const rail = ring(-0.9, 1.04);
  for (let i = 0; i < outline.length; i++) {
    const j = (i + 1) % outline.length;
    b.quad(keel[i]!, mid[i]!, mid[j]!, keel[j]!, hullColor, [0.7, 0.9, 0.9, 0.7]);
    b.quad(mid[i]!, rail[i]!, rail[j]!, mid[j]!, rib);
    b.tri(0, -1.7, 0, mid[j]![0] * 0.96, -1.7, mid[j]![2] * 0.96, mid[i]![0] * 0.96, -1.7, mid[i]![2] * 0.96, deck);
    b.tri(0, -3.1, 0, keel[i]![0], -3.1, keel[i]![2], keel[j]![0], -3.1, keel[j]![2], hullColor, 0.6, 0.6, 0.6);
  }
  // Wheelhouse and cargo.
  b.box(0, -0.35, -2.8, 1.5, 1.35, 1.8, { color: PALETTE.white, pattern: PATTERN.plate });
  b.box(0, 1.08, -2.8, 1.7, 0.1, 2.0, rib);
  for (const [x, z] of [[-1.3, 2.2], [1.2, 3.3], [1.3, 1.3]] as const) b.box(x, -1.25, z, 0.55, 0.45, 0.55, { color: col('#c99a60'), pattern: PATTERN.planks });
  for (const sx of [-1, 1]) {
    for (const z of [-4.2, 0.2, 3.8]) beam(b, sx * 2.0, -0.95, z, sx * 3.4, cy - 3.9, z * 1.3, 0.09, { color: PALETTE.metalDark });
    // Engine pods on outriggers.
    beam(b, sx * 2.3, -1.3, 4.2, sx * 6.6, 2.4, 5.2, 0.16, rib);
    b.with(new Matrix4().makeRotationX(Math.PI / 2).setPosition(sx * 6.6, 2.4, 5.0), () => {
      b.cylinder(0, -1.3, 0, 0.55, 0.8, 1.3, 10, { color: PALETTE.verdigris, pattern: PATTERN.plate });
      b.cylinder(0, 0, 0, 0.8, 0.45, 1.1, 10, rib);
    });
  }
  // Pennants under the keel.
  for (const [z, color] of [[-3, FABRIC[1]!], [0, FABRIC[3]!], [3, coral]] as const) {
    b.tri(-0.7, -3.1, z, 0.7, -3.1, z, 0, -5.0, z + 0.5, { color });
    b.tri(0.7, -3.1, z, -0.7, -3.1, z, 0, -5.0, z + 0.5, { color });
  }
  return b.build({ pattern: true });
}

function lightGeometry() {
  const b = new GeoBuilder();
  const warm = { color: col('#ffe3a3') };
  for (const x of [-1.52, 1.52]) for (const z of [-3.9, -2.8, -1.7]) b.box(x, -0.05, z, 0.02, 0.35, 0.35, warm);
  b.box(0, -0.05, -4.62, 0.9, 0.35, 0.02, warm);
  b.box(2.45, -0.9, 4.4, 0.12, 0.12, 0.12, { color: col('#7dff9c') });
  b.box(-2.45, -0.9, 4.4, 0.12, 0.12, 0.12, { color: col('#ff6a5c') });
  return b.build();
}

function propellerGeometry() {
  const b = new GeoBuilder();
  b.ellipsoid(0, 0, 1.2, 0.28, 0.28, 0.4, 1, { color: PALETTE.copperLight });
  for (let i = 0; i < 3; i++) {
    b.with(new Matrix4().makeRotationZ((i / 3) * Math.PI * 2), () => {
      b.box(0, 1.25, 1.2, 0.2, 1.05, 0.04, { color: PALETTE.white });
      b.box(0, 2.2, 1.2, 0.21, 0.14, 0.045, { color: FABRIC[0]! });
    });
  }
  return b.build({ pattern: true });
}
