/** Behaviour that spans more than one simulation subsystem. */
import { describe, expect, it } from 'vitest';
import { v3 } from '../src/shared/math';
import type { Sim } from '../src/sim/sim';
import { CONSUMABLES, MOVEMENT, SIM_DT, TOWER } from '../src/sim/tuning';
import type { ActorCommand, Piece } from '../src/sim/types';
import { cmd, makeSim } from './helpers';

const bits = (...tiles: number[]) => tiles.reduce((m, t) => m | (1 << t), 0);
const seconds = (s: number) => Math.round(s / SIM_DT);

function drive(sim: Sim, ticks: number, part: (tick: number) => Partial<ActorCommand> = () => ({})): void {
  for (let t = 0; t < ticks; t++) sim.step([cmd(sim, 0, part(t))]);
}

/** One wall on the z = 0 edge of cell (0, 0), edited to `removed`; the actor stands south of it. */
function wallWithOpening(removed: number): { sim: Sim; wall: Piece } {
  const sim = makeSim();
  const a = sim.actor(0);
  a.inventory.salvage = 300;
  sim.placeActor(a, v3(2, 0, 2), 0);
  const wall = sim.build.placeAt(a, sim.build.placementAt(a, 'wall', 0, 0, 'x', 0, 0));
  expect(wall).not.toBeNull();
  expect(sim.build.applyEdit(a, wall!.id, removed)).toBe(true);
  return { sim, wall: wall! };
}

/** Runs forward from `x`, jumping once near the wall, and returns where the actor ends up. */
function jumpThrough(sim: Sim, x: number): number {
  const a = sim.actor(0);
  sim.placeActor(a, v3(x, 0, 1.1), 0);
  drive(sim, 1);
  drive(sim, seconds(1.2), (t) => ({ moveY: 1, jumpPressed: t === 1, jumpHeld: t >= 1 && t < 20 }));
  return a.pos.z;
}

describe('window openings', () => {
  it('lets a player vault through a window two panels wide', () => {
    const { sim } = wallWithOpening(bits(3, 4));
    expect(jumpThrough(sim, 1.33)).toBeLessThan(-0.4);
  });

  it('lets a player vault through the full-width window', () => {
    const { sim } = wallWithOpening(bits(3, 4, 5));
    expect(jumpThrough(sim, 2)).toBeLessThan(-0.4);
  });

  it('keeps a single firing window impassable', () => {
    const { sim } = wallWithOpening(bits(4));
    expect(jumpThrough(sim, 2)).toBeGreaterThan(0);
  });
});

describe('healing and sprint', () => {
  function healing(): Sim {
    const sim = makeSim();
    const a = sim.actor(0);
    a.inventory.slots[0] = { kind: 'consumable', id: 'mend', count: 2 };
    a.inventory.active = 0;
    a.health = 40;
    drive(sim, seconds(0.5));
    return sim;
  }

  const running = { moveY: 1, sprintHeld: true };

  it('is not cancelled by a sprint button that was already held', () => {
    const sim = healing();
    const a = sim.actor(0);
    drive(sim, 10, () => running);
    expect(a.sprinting).toBe(true);
    drive(sim, 1, () => ({ ...running, fire: true, firePressed: true }));
    expect(a.use).not.toBeNull();
    drive(sim, seconds(CONSUMABLES.mend.useTime) + 5, () => running);
    expect(a.health).toBeGreaterThan(40);
  });

  it('is cancelled by a fresh sprint press', () => {
    const sim = healing();
    const a = sim.actor(0);
    drive(sim, 1, () => ({ fire: true, firePressed: true }));
    expect(a.use).not.toBeNull();
    drive(sim, 5);
    drive(sim, 1, () => ({ ...running, sprintPressed: true }));
    expect(a.use).toBeNull();
    expect(a.health).toBe(40);
  });
});

describe('sprinting while building', () => {
  it('keeps running while the place button is held in Build', () => {
    const sim = makeSim();
    const a = sim.actor(0);
    drive(sim, 1, () => ({ buildTogglePressed: true }));
    expect(a.mode).toBe('build');
    drive(sim, 20, () => ({ moveY: 1, sprintHeld: true, fire: true }));
    expect(a.sprinting).toBe(true);
  });

  it('still ends the sprint when firing in combat', () => {
    const sim = makeSim();
    const a = sim.actor(0);
    drive(sim, 20, () => ({ moveY: 1, sprintHeld: true, fire: true }));
    expect(a.sprinting).toBe(false);
  });
});

describe('riders dropped by a falling tower', () => {
  function drop(autoDeploy: boolean, height = 28, rise = 0): Sim {
    const sim = makeSim();
    const a = sim.actor(0);
    sim.placeActor(a, v3(0, height, 0), 0);
    a.move = 'air';
    a.grounded = false;
    a.vel.y = rise;
    a.deployWindow = TOWER.riderGrace;
    a.autoDeploy = autoDeploy;
    drive(sim, seconds(6));
    expect(a.move).toBe('ground');
    return sim;
  }

  it('opens the wingsuit before a damaging fall', () => {
    expect(drop(true).actor(0).health).toBe(100);
  });

  it('does not open it for an ordinary drop with the same window', () => {
    expect(drop(false).actor(0).health).toBeLessThan(100);
  });

  it('takes no harm when the lift dies too low for the wingsuit to open', () => {
    // Coasting up off a dead lift: too fast on the way down, too near the floor to deploy.
    for (const height of [2.6, 3.1, 3.7]) {
      expect(drop(true, height, MOVEMENT.updraftLiftSpeed).actor(0).health).toBe(100);
      expect(drop(false, height, MOVEMENT.updraftLiftSpeed).actor(0).health).toBeLessThan(100);
    }
  });

  it('ends the grace with its window, even for someone who never left the ground', () => {
    const sim = makeSim();
    const a = sim.actor(0);
    a.deployWindow = TOWER.riderGrace;
    a.autoDeploy = true;
    drive(sim, seconds(TOWER.riderGrace + 0.1));
    expect([a.move, a.deployWindow, a.autoDeploy]).toEqual(['ground', 0, false]);
  });
});
