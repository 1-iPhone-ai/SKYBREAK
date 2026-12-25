/** Rendering that can be checked without WebGL: the slide pose, shot effects and fallen towers. */
import { InstancedMesh, Matrix4, Vector3, type InstancedBufferGeometry, type Mesh } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { buildIsland } from '../src/map/island';
import { createAnim, poseActor, Solved, solve, type PoseResult } from '../src/render/characters/rig';
import { Effects, type EffectHooks } from '../src/render/effects/effects';
import { GeoBuilder } from '../src/render/geo/builder';
import { addStyled } from '../src/render/geo/styles';
import { QUALITY } from '../src/render/quality';
import { StaticWorld } from '../src/render/world/statics';
import { StructureView } from '../src/render/world/structures';
import { TowerView } from '../src/render/world/towers';
import { v3, type Vec3 } from '../src/shared/math';
import type { GameEvent } from '../src/sim/events';
import { MOVEMENT, WEAPONS } from '../src/sim/tuning';
import type { ColliderDef } from '../src/sim/world/collider';
import { flatMap, makeSim, type FlatMapOptions } from './helpers';

/** A slide heading north, solved into world positions. */
function slide(opts: FlatMapOptions, z = 0) {
  const sim = makeSim({ map: flatMap(opts) });
  const actor = sim.actors[0]!;
  sim.placeActor(actor, v3(0, sim.world.groundAt(0, z, 10, 0.38).y, z), 0);
  actor.move = 'slide';
  actor.grounded = true;
  actor.vel.z = -8;
  const result: PoseResult = { root: new Matrix4(), held: null, back: null, wings: 0, visible: true, fade: 1 };
  const groundAt = (x: number, gz: number, maxY: number) => sim.world.groundAt(x, gz, maxY, 0.08).y;
  const skel = poseActor(createAnim(actor), { actor, time: 0, dt: 1 / 60, aimYaw: 0, aimPitch: 0, pos: actor.pos, groundAt }, result);
  const solved = new Solved();
  solve(skel, result.held, solved);
  const world = (m: Matrix4) => new Vector3().setFromMatrixPosition(m).applyMatrix4(result.root);
  return {
    /** Ankle heights above whatever is under them: trailing leg, then leading leg. */
    ankles: solved.boot.map((m) => {
      const p = world(m);
      return p.y - groundAt(p.x, p.z, p.y + 0.3);
    }),
    pelvis: world(solved.pelvis).y - actor.pos.y,
    torsoPitch: skel.torsoPitch,
  };
}

describe('slide pose', () => {
  const flat = slide({});
  const incline = (degrees: number, cross = 0) => ({
    height: (x: number, z: number) => -z * Math.tan((degrees * Math.PI) / 180) + x * Math.tan((cross * Math.PI) / 180),
  });
  const grounded = (ankles: number[]) => ankles.forEach((h, i) => expect(Math.abs(h - flat.ankles[i]!)).toBeLessThan(0.05));

  it('lays the legs on the slope it rides without tipping the aim', () => {
    for (const degrees of [-37, -20, 20, 37]) {
      for (const cross of [0, 15]) {
        const s = slide(incline(degrees, cross));
        grounded(s.ankles);
        expect(s.torsoPitch).toBeCloseTo(flat.torsoPitch);
      }
    }
  });

  it('follows built ramps, which are not terrain', () => {
    const ramp: ColliderDef = { shape: 'ramp', x: 0, z: 0, y0: 0, y1: 3, hx: 2, hz: 2, thickness: 0.3, surface: 'wood', visual: 'piece' };
    grounded(slide({ colliders: [ramp] }, 0.5).ankles); // down the ramp
    grounded(slide({ colliders: [{ ...ramp, yaw: Math.PI }] }, 0.5).ankles); // up it
  });

  it('does not drop the hips when a leg hangs over an edge', () => {
    const deck: ColliderDef = { shape: 'box', x: 0, z: 0, y0: 0, y1: 3, hx: 2, hz: 2, surface: 'wood', visual: 'deck' };
    expect(slide({ colliders: [deck] }, -1.6).pelvis).toBeCloseTo(flat.pelvis);
  });
});

const hooks: EffectHooks = { muzzle: () => null, shake() {}, pieceHit() {}, structureHit() {}, braceHit() {} };

/** Handles events seen from the origin and returns where opaque particles appeared. */
function particlesFor(events: GameEvent[], zoom = 1, opts: FlatMapOptions = {}): Vec3[] {
  const map = flatMap(opts);
  const effects = new Effects(QUALITY.low);
  effects.setMap(map);
  effects.setSim(makeSim({ map }));
  const camera = new Vector3(0, 2, 0);
  effects.update(0, camera, zoom, 0);
  effects.handle(events, hooks);
  effects.update(0, camera, zoom, 0);
  const mesh = effects.group.children[0] as Mesh<InstancedBufferGeometry>;
  const start = mesh.geometry.getAttribute('aStart');
  const out = Array.from({ length: mesh.geometry.instanceCount }, (_, i) => v3(start.getX(i), start.getY(i), start.getZ(i)));
  effects.dispose();
  return out;
}

const hit = (pos: Vec3): GameEvent => ({ type: 'impact', pos, normal: v3(0, 1, 0), surface: 'sand' });
const shot = (from: Vec3, to: Vec3): GameEvent => ({ type: 'shot', actor: 0, pos: from, weapon: 'carbine', tracers: [{ from, to }], blocked: false });

describe('shot effects', () => {
  const sea = { waterLevel: 0, height: () => -4 };

  it('splashes where a shot enters the water and leaves the bed alone', () => {
    const bed = v3(0, -4, -22);
    const seen = particlesFor([shot(v3(0, 2, 0), bed), hit(bed)], 1, sea);
    expect(seen.length).toBeGreaterThan(0);
    for (const p of seen) {
      expect(p.y).toBeCloseTo(0.05);
      expect(p.z).toBeCloseTo(-22 / 3);
    }
  });

  it('adds no splash to a shot that stays above the water', () => {
    expect(particlesFor([shot(v3(0, 2, 0), v3(0, 1, -22))], 1, sea)).toEqual([]);
  });

  it('draws distant surface hits once the zoom brings them into view', () => {
    const far = v3(0, 0, -300);
    expect(particlesFor([hit(far)], 1)).toEqual([]);
    expect(particlesFor([hit(far)], 70 / 24).length).toBeGreaterThan(0);
    expect(particlesFor([hit(v3(0, 0, -100))], 1).length).toBeGreaterThan(0);
  });

  it('shows an aimed hit anywhere within a gun’s range', () => {
    for (const w of Object.values(WEAPONS)) {
      const zoom = Math.max(1, 70 / w.adsZoomFov);
      expect(particlesFor([hit(v3(0, 0, -w.range))], zoom).length, w.id).toBeGreaterThan(0);
    }
  });
});

describe('tower stumps', () => {
  it('stay under the fallen span: what stands at a hinge is collision, drawn with the span', () => {
    // A canvas that accepts anything, for the brace symbol atlas.
    const paint: Record<string, unknown> = new Proxy({}, { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => paint), set: (t: Record<string, unknown>, k: string, v) => ((t[k] = v), true) });
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => paint }) });
    const map = buildIsland();
    const view = new TowerView(map);
    vi.unstubAllGlobals();
    const { towers } = view as unknown as { towers: { stump: Mesh }[] };
    map.towers.forEach((def, i) => {
      const { stump } = towers[i]!;
      stump.geometry.computeBoundingBox();
      // The lowest fallen deck starts 0.15 m above the hinge.
      expect(stump.position.y + stump.geometry.boundingBox!.max.y - def.base.y).toBeLessThan(0.15);
    });
  });
});

describe('what is drawn matches what is solid after a collapse', () => {
  const canvas = () => {
    // A canvas that accepts anything, for the brace symbol atlas.
    const paint: Record<string, unknown> = new Proxy({}, { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => paint), set: (t: Record<string, unknown>, k: string, v) => ((t[k] = v), true) });
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => paint }) });
  };

  it.each([
    [0, 0],
    [0, 1],
    [1, 0],
    [1, 1],
  ] as const)('tower %s fallen on side %s: the mast is gone and every collider of the fall is drawn', (tower, brace) => {
    const map = buildIsland();
    const sim = makeSim({ map });
    const collider = [...sim.world.all()].find((c) => c.owner.kind === 'tower' && c.owner.id === map.towers[tower]!.id && c.owner.part === brace)!;
    sim.damageCollider(collider, 10_000, 0, v3(collider.def.x, collider.def.y0, collider.def.z));
    for (let i = 0; i < 15 * 60; i++) sim.env.step(1 / 60);
    expect(sim.env.towers[tower]).toMatchObject({ phase: 'fallen', direction: brace });

    canvas();
    const view = new TowerView(map);
    view.setSim(sim);
    view.update(0);
    vi.unstubAllGlobals();
    const vis = (view as unknown as { towers: { mast: { visible: boolean }; fallen: (Mesh | null)[] }[] }).towers[tower]!;
    expect(vis.mast.visible).toBe(false);
    const mesh = vis.fallen[brace]!;
    expect(mesh.visible).toBe(true);
    const at = mesh.geometry.getAttribute('position');
    for (const c of map.towers[tower]!.falls[brace].colliders) {
      // Something is drawn inside the space each collider takes up.
      const reach = Math.hypot(c.hx, c.hz) + 0.3;
      let near = 0;
      for (let i = 0; i < at.count && near < 4; i++)
        if (Math.hypot(at.getX(i) - c.x, at.getZ(i) - c.z) <= reach && at.getY(i) >= c.y0 - 0.3 && at.getY(i) <= c.y1 + 0.3) near++;
      expect(near, `${c.visual} at ${c.x},${c.z}`).toBe(4);
    }
  });

  it('a wrecked structure is drawn as its rubble, not as it stood', () => {
    const map = buildIsland();
    const sim = makeSim({ map });
    canvas();
    const view = new StructureView(map);
    view.setSim(sim);
    const drawn = () => {
      const places: string[] = [];
      const m = new Matrix4();
      view.group.traverse((o) => {
        if (!(o instanceof InstancedMesh) || !o.visible) return;
        for (let i = 0; i < o.count; i++) {
          o.getMatrixAt(i, m);
          const p = new Vector3().setFromMatrixPosition(m);
          places.push([p.x, p.y, p.z].map((n) => n.toFixed(2)).join(','));
        }
      });
      return places;
    };
    const place = (c: ColliderDef) => [c.x, c.y0, c.z].map((n) => n.toFixed(2)).join(',');
    const def = map.destructibles.find((d) => d.rubble?.length)!;
    const before = drawn();
    for (const c of def.colliders) expect(before).toContain(place(c));

    const part = [...sim.world.all()].find((c) => c.owner.kind === 'destructible' && c.owner.id === def.id)!;
    sim.damageCollider(part, 100_000, 0, v3(part.def.x, part.def.y0, part.def.z));
    expect(sim.env.destructibles.get(def.id)!.destroyed).toBe(true);
    view.update(0.016);
    const after = drawn();
    const rubble = new Set(def.rubble!.map(place));
    for (const c of def.colliders) if (!rubble.has(place(c))) expect(after).not.toContain(place(c));
    for (const r of def.rubble!) expect(after).toContain(place(r));
    vi.unstubAllGlobals();
  });
});

describe('what is drawn matches what is solid in the open', () => {
  const map = buildIsland();

  it('draws a heliostat no bigger than what stops a shot', () => {
    const panels = map.colliders.filter((c) => c.visual === 'solar');
    expect(panels.length).toBeGreaterThan(0);
    for (const def of panels) {
      const b = new GeoBuilder();
      addStyled(b, def);
      const box = b.build();
      box.computeBoundingBox();
      const { min, max } = box.boundingBox!;
      expect(Math.max(-min.x, max.x) - def.hx).toBeLessThan(0.05);
      expect(Math.max(-min.z, max.z) - def.hz).toBeLessThan(0.05);
      expect(max.y - def.y1).toBeLessThan(0.05);
    }
  });

  it('draws nothing board-like at body height that a shot would pass through', () => {
    const paint: Record<string, unknown> = new Proxy({}, { get: (t: Record<string, unknown>, k: string) => (k in t ? t[k] : () => paint), set: (t: Record<string, unknown>, k: string, v) => ((t[k] = v), true) });
    vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => paint }) });
    // Turbine rotors are up on their masts, a buoy is too small to hide behind,
    // and a boat's mast and sail stand over the solid hull checked below.
    const exempt = new Set(['rotor', 'buoy', 'boat', 'grass', 'shrub', 'pine']);
    const solid = map.colliders.filter((c) => c.solid !== false);
    const inside = (p: Vector3) =>
      solid.some((c) => {
        const dx = p.x - c.x;
        const dz = p.z - c.z;
        const cos = Math.cos(c.yaw ?? 0);
        const sin = Math.sin(c.yaw ?? 0);
        return Math.abs(cos * dx - sin * dz) < c.hx + 0.15 && Math.abs(sin * dx + cos * dz) < c.hz + 0.15 && p.y > c.y0 - 0.15 && p.y < c.y1 + 0.15;
      });
    const loose: string[] = [];
    const { world: ground } = makeSim({ map });
    for (const d of map.decor.filter((d) => !exempt.has(d.kind))) {
      // Body height above whatever a player would stand on there.
      const floor = ground.groundAt(d.x, d.z, d.y + 0.05, 0.1).y;
      const world = new StaticWorld({ ...map, colliders: [], decor: [d] });
      world.group.traverse((o) => {
        const geometry = (o as Mesh).geometry;
        const at = geometry?.getAttribute('position');
        if (!at) return;
        const count = geometry.index ? geometry.index.count : at.count;
        for (let i = 0; i < count; i += 3) {
          const [a, b, c] = [0, 1, 2].map((k) => new Vector3().fromBufferAttribute(at, geometry.index ? geometry.index.getX(i + k) : i + k)) as [Vector3, Vector3, Vector3];
          if (Math.max(a.y, b.y, c.y) < floor + 0.35 || Math.min(a.y, b.y, c.y) > floor + MOVEMENT.standHeight) continue;
          // Posts and struts are slivers; a board is broad in both directions.
          const area = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
          const breadth = (2 * area) / Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
          if (breadth > 0.3 && ![a, b, c].every(inside)) loose.push(`${d.kind} at ${d.x}, ${d.z}`);
        }
      });
      world.dispose();
    }
    vi.unstubAllGlobals();
    expect([...new Set(loose)]).toEqual([]);
  });

  it('stops a shot at the hull of every moored boat', () => {
    const sim = makeSim({ map });
    const boats = map.decor.filter((d) => d.kind === 'boat');
    expect(boats.length).toBeGreaterThan(0);
    for (const boat of boats) {
      // Across the beam, a little above the water.
      const side = v3(Math.cos(boat.yaw), 0, -Math.sin(boat.yaw));
      const from = v3(boat.x + side.x * 6, boat.y + 0.3, boat.z + side.z * 6);
      const hit = sim.world.raycast(from, v3(-side.x, 0, -side.z), 12, 'shots');
      expect(hit?.collider?.def.visual).toBe('invisible');
      expect(hit?.t).toBeGreaterThan(4);
      expect(hit?.t).toBeLessThan(6);
      // The bow is solid where it is drawn, and nothing blocks beyond its tip.
      const half = 2.6 * boat.scale;
      const across = (along: number) => {
        const x = boat.x + Math.sin(boat.yaw) * along + side.x * 6;
        const z = boat.z + Math.cos(boat.yaw) * along + side.z * 6;
        return sim.world.raycast(v3(x, boat.y + 0.3, z), v3(-side.x, 0, -side.z), 12, 'shots');
      };
      expect(across(-0.8 * half)?.collider?.def.visual).toBe('invisible');
      expect(across(-0.8 * half)!.t).toBeGreaterThan(6 - 0.45 * 0.95 * boat.scale);
      expect(across(-1.02 * half)).toBeNull();
      // The cabin stands above the deck.
      const cabin = v3(boat.x + Math.sin(boat.yaw) * 0.35 * half + side.x * 6, boat.y + 0.8 * boat.scale, boat.z + Math.cos(boat.yaw) * 0.35 * half + side.z * 6);
      expect(sim.world.raycast(cabin, v3(-side.x, 0, -side.z), 12, 'shots')?.collider?.def.visual).toBe('invisible');
    }
  });
});
