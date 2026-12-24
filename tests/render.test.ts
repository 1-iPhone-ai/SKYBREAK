/** Rendering that can be checked without WebGL: the slide pose, shot effects and fallen towers. */
import { Matrix4, Vector3, type InstancedBufferGeometry, type Mesh } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { buildIsland } from '../src/map/island';
import { createAnim, poseActor, Solved, solve, type PoseResult } from '../src/render/characters/rig';
import { Effects, type EffectHooks } from '../src/render/effects/effects';
import { QUALITY } from '../src/render/quality';
import { TowerView } from '../src/render/world/towers';
import { v3, type Vec3 } from '../src/shared/math';
import type { GameEvent } from '../src/sim/events';
import { WEAPONS } from '../src/sim/tuning';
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
