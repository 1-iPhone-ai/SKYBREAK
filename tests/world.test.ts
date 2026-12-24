import { describe, expect, it } from 'vitest';
import { v3 } from '../src/shared/math';
import { flatMap, makeSim, run } from './helpers';

describe('collision world', () => {
  it('raycasts boxes, ramps and terrain', () => {
    const sim = makeSim();
    const w = sim.world;
    w.add({ shape: 'box', x: 0, z: -5, y0: 0, y1: 3, hx: 2, hz: 0.12, surface: 'wood', visual: 'wood' });
    const hit = w.raycast(v3(0, 1, 0), v3(0, 0, -1), 20);
    expect(hit?.t).toBeCloseTo(4.88, 2);
    expect(hit?.normal.z).toBeCloseTo(1, 5);
    const down = w.raycast(v3(10, 5, 10), v3(0, -1, 0), 20);
    expect(down?.collider).toBeNull();
    expect(down?.t).toBeCloseTo(5, 2);
  });

  it('gives ramp surface heights along the slope and allows walking under a thin slab', () => {
    const sim = makeSim();
    const w = sim.world;
    // Ascends toward -Z (yaw PI), from y=0 at z=+2 to y=3 at z=-2.
    w.add({ shape: 'ramp', x: 0, z: 0, y0: 0, y1: 3, hx: 2, hz: 2, yaw: Math.PI, thickness: 0.3, surface: 'wood', visual: 'wood' });
    expect(w.groundAt(0, 0, 10, 0.3).y).toBeCloseTo(1.5, 5);
    expect(w.groundAt(0, 1.9, 10, 0.3).y).toBeLessThan(0.4);
    // Beneath the high end there is head room.
    expect(w.overlapCylinder(0, -1.9, 0, 1.8, 0.38)).toBeNull();
    expect(w.overlapCylinder(0, 1.0, 0, 1.8, 0.38)).not.toBeNull();
  });

  it('pushes a capsule out of walls but lets it step onto low ledges', () => {
    const sim = makeSim();
    const w = sim.world;
    w.add({ shape: 'box', x: 0, z: -1, y0: 0, y1: 3, hx: 2, hz: 0.12, surface: 'wood', visual: 'wood' });
    const p = w.pushOut(0, -0.8, 0, 1.8, 0.38, 0.45);
    expect(p.z).toBeGreaterThan(-0.51);
    w.add({ shape: 'box', x: 5, z: 0, y0: 0, y1: 0.3, hx: 1, hz: 1, surface: 'stone', visual: 'stone' });
    const q = w.pushOut(5, 0, 0, 1.8, 0.38, 0.45);
    expect(q.x).toBe(5);
    expect(w.groundAt(5, 0, 0.45, 0.38).y).toBeCloseTo(0.3);
  });

  it('removes colliders from queries', () => {
    const sim = makeSim();
    const w = sim.world;
    const c = w.add({ shape: 'box', x: 0, z: -5, y0: 0, y1: 3, hx: 2, hz: 0.12, surface: 'wood', visual: 'wood' });
    expect(w.segmentClear(v3(0, 1, 0), v3(0, 1, -10), 'sight')).toBe(false);
    w.remove(c.id);
    expect(w.segmentClear(v3(0, 1, 0), v3(0, 1, -10), 'sight')).toBe(true);
  });

  it('builds deterministic sims from a seed', () => {
    const a = makeSim({ map: flatMap(), seed: 7 });
    const b = makeSim({ map: flatMap(), seed: 7 });
    run(a, 30);
    run(b, 30);
    expect(a.rng.combat.next()).toBe(b.rng.combat.next());
  });
});
