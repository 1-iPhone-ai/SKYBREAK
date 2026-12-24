import { describe, expect, it } from 'vitest';
import type { GameEvent } from '../src/sim/events';
import { fitsAt } from '../src/sim/movement/controller';
import type { Sim } from '../src/sim/sim';
import { MOVEMENT, SIM_DT } from '../src/sim/tuning';
import type { Actor, ActorCommand } from '../src/sim/types';
import type { ColliderDef } from '../src/sim/world/collider';
import { Rng } from '../src/shared/rng';
import { at, flatMap, makeSim, run, type FlatMapOptions } from './helpers';

const M = MOVEMENT;

/** An axis-aligned box from x/z extents and heights. */
function box(minX: number, maxX: number, minZ: number, maxZ: number, y0: number, y1: number): ColliderDef {
  return {
    shape: 'box',
    x: (minX + maxX) / 2,
    z: (minZ + maxZ) / 2,
    hx: (maxX - minX) / 2,
    hz: (maxZ - minZ) / 2,
    y0,
    y1,
    surface: 'wood',
    visual: 'wood',
  };
}

interface Stage {
  sim: Sim;
  a: Actor;
  events: GameEvent[];
  /** Steps with per-tick commands until `until` holds or `ticks` run out. */
  drive(ticks: number, input?: (t: number) => Partial<ActorCommand>, until?: () => boolean): number;
}

/** One actor on a custom map, facing north (-Z) unless turned; `pos.y` picks the floor to stand on. */
function stage(map: FlatMapOptions = {}, pos = at(0, 0, 0), yaw = 0): Stage {
  const sim = makeSim({ map: flatMap(map) });
  const a = sim.actor(0);
  sim.placeActor(a, at(pos.x, sim.world.groundAt(pos.x, pos.z, pos.y, M.radius).y, pos.z), yaw);
  const events: GameEvent[] = [];
  const drive: Stage['drive'] = (ticks, input = () => ({}), until) => {
    for (let t = 0; t < ticks; t++) {
      run(sim, 1, () => [input(t)]);
      events.push(...sim.takeEvents());
      if (until?.()) return t + 1;
    }
    return ticks;
  };
  return { sim, a, events, drive };
}

const speed = (a: Actor) => Math.hypot(a.vel.x, a.vel.z);
const seconds = (s: number) => Math.round(s / SIM_DT);
const count = (events: GameEvent[], type: GameEvent['type']) => events.filter((e) => e.type === type).length;
const forward = { moveY: 1 };
const sprinting = { moveY: 1, sprintHeld: true };
/** A press of the jump button on the first tick, held afterwards. */
const jumpAt = (tick: number, extra: Partial<ActorCommand> = {}) => (t: number): Partial<ActorCommand> => ({
  ...extra,
  jumpPressed: t === tick,
  jumpHeld: t >= tick,
});

describe('walking and sprinting', () => {
  it('scales speed with the stick, caps diagonals and slows strafing, backpedalling and walking', () => {
    const cases: [Partial<ActorCommand>, number][] = [
      [{ moveY: 1 }, M.runSpeed],
      [{ moveY: 0.5 }, M.runSpeed / 2],
      [{ moveY: 1, walk: true }, M.walkSpeed],
      [{ moveY: -1 }, M.runSpeed * M.backpedalScale],
      [{ moveX: 1 }, M.runSpeed * M.strafeScale],
      [{ moveY: 1, aim: true }, M.runSpeed * M.adsSpeedScale],
      [{ moveX: 1, moveY: 1 }, M.runSpeed * Math.hypot(M.strafeScale, 1) * Math.SQRT1_2],
    ];
    for (const [input, expected] of cases) {
      const s = stage();
      s.drive(seconds(1), () => input);
      expect(speed(s.a), JSON.stringify(input)).toBeCloseTo(expected, 4);
    }
  });

  it('walks slowly while a consumable is in use', () => {
    const s = stage();
    s.drive(seconds(0.5), () => {
      // Set every tick: the combat system ends uses that no item backs.
      s.a.use = { slot: 0, item: 'mend', timer: 0, duration: 100 };
      return forward;
    });
    expect(speed(s.a)).toBeCloseTo(M.runSpeed * M.consumableSpeedScale, 4);
  });

  it('drains stamina while sprinting, falls back to running at zero and recovers', () => {
    const s = stage({ half: 128 }, at(0, 0, 100));
    s.drive(seconds(1), () => sprinting);
    expect(speed(s.a)).toBeCloseTo(M.sprintSpeed, 4);
    expect(s.a.stamina).toBeCloseTo(M.staminaMax - M.sprintDrain, 0);

    s.drive(seconds(M.staminaMax / M.sprintDrain), () => sprinting);
    expect(s.a.exhausted).toBe(true);
    expect(s.a.sprinting).toBe(false);
    expect(speed(s.a)).toBeCloseTo(M.runSpeed, 4);

    // Still holding sprint: nothing until the delay has passed and enough has recovered.
    const resumed = s.drive(seconds(5), () => sprinting, () => s.a.sprinting);
    const wait = resumed * SIM_DT;
    expect(wait).toBeGreaterThan(0.5);
    expect(s.a.stamina).toBeGreaterThanOrEqual(M.sprintResumeAt - M.sprintDrain * SIM_DT * 2);
    expect(s.a.exhausted).toBe(false);
  });

  it('ends sprint on aim or fire and ignores sprint when moving sideways', () => {
    const s = stage();
    s.drive(seconds(0.3), () => sprinting);
    expect(s.a.sprinting).toBe(true);
    s.drive(1, () => ({ ...sprinting, aim: true }));
    expect(s.a.sprinting).toBe(false);
    s.drive(1, () => ({ ...sprinting, fire: true }));
    expect(s.a.sprinting).toBe(false);
    s.drive(1, () => ({ moveX: 1, sprintHeld: true }));
    expect(s.a.sprinting).toBe(false);
  });

  it('supports toggle sprint and auto-sprint', () => {
    const s = stage();
    const toggle = { moveY: 1, sprintToggle: true };
    s.drive(1, () => ({ ...toggle, sprintPressed: true }));
    s.drive(seconds(0.3), () => toggle);
    expect(s.a.sprinting).toBe(true);
    s.drive(1, () => ({ ...toggle, sprintPressed: true }));
    s.drive(5, () => toggle);
    expect(s.a.sprinting).toBe(false);
    s.drive(1, () => ({ ...toggle, sprintPressed: true }));
    s.drive(5, () => ({ sprintToggle: true })); // stopping releases the toggle
    s.drive(5, () => toggle);
    expect(s.a.sprinting).toBe(false);

    s.drive(seconds(0.3), () => ({ moveY: 1, autoSprint: true }));
    expect(s.a.sprinting).toBe(true);
  });
});

describe('footsteps', () => {
  it('reports the pace and surface of each step', () => {
    for (const [input, kind] of [
      [{ moveY: 1, walk: true }, 'walk'],
      [{ moveY: 1 }, 'run'],
      [sprinting, 'sprint'],
      [{ moveY: 1, crouchHeld: true }, 'crouch'],
    ] as const) {
      const s = stage();
      s.drive(seconds(2), () => input);
      const steps = s.events.filter((e) => e.type === 'footstep');
      expect(steps.length, kind).toBeGreaterThan(1);
      expect(steps.at(-1)).toMatchObject({ kind, surface: 'grass' });
    }
  });
});

describe('crouching', () => {
  it('lowers capsule and eye, slows movement, and supports hold and toggle', () => {
    const s = stage();
    s.drive(seconds(0.5), () => ({ moveY: 1, crouchHeld: true }));
    expect(s.a.crouched).toBe(true);
    expect(s.a.height).toBe(M.crouchHeight);
    expect(s.a.viewHeight).toBeCloseTo(M.crouchView, 5);
    expect(speed(s.a)).toBeCloseTo(M.crouchSpeed, 4);
    s.drive(2);
    expect(s.a.crouched).toBe(false);

    const toggle = { crouchToggle: true };
    s.drive(1, () => ({ ...toggle, crouchPressed: true }));
    s.drive(seconds(0.5), () => toggle);
    expect(s.a.crouched).toBe(true);
    s.drive(1, () => ({ ...toggle, crouchPressed: true }));
    s.drive(1, () => toggle);
    expect(s.a.crouched).toBe(false);

    // A latched crouch is released by jump, without jumping on that press.
    s.drive(1, () => ({ ...toggle, crouchPressed: true }));
    s.drive(1, () => ({ ...toggle, jumpPressed: true }));
    expect(s.a.crouched).toBe(false);
    s.drive(5, () => toggle);
    expect(s.a.grounded).toBe(true);
  });

  // A beam 1.25 m off the ground, too low to stand under.
  const beam = box(-3, 3, -13, -3, 1.25, 1.7);

  it('blocks a standing actor at a low beam', () => {
    const s = stage({ colliders: [beam] });
    s.drive(seconds(2), () => forward);
    expect(s.a.pos.z).toBeGreaterThan(-3 + M.radius - 0.02);
    expect(fitsAt(s.sim.world, at(0, 0, -8), M.standHeight)).toBe(false);
    expect(fitsAt(s.sim.world, at(0, 0, -8), M.crouchHeight)).toBe(true);
  });

  it('slides under the gap, stays crouched under it and stands only once clear', () => {
    const s = stage({ colliders: [beam] }, at(0, 0, 4));
    const toggle = { crouchToggle: true };
    s.drive(seconds(2), () => ({ ...sprinting, ...toggle }), () => s.a.pos.z < -2);
    s.drive(1, () => ({ ...sprinting, ...toggle, crouchPressed: true }));
    expect(s.a.move).toBe('slide');
    expect(s.a.height).toBe(M.slideHeight);
    expect(s.a.crouchLatched).toBe(false); // the sliding press must not latch
    s.drive(seconds(3), () => toggle, () => s.a.move !== 'slide');
    expect(s.a.pos.z).toBeLessThan(-4);
    expect(s.a.pos.z).toBeGreaterThan(-12);
    expect(s.a.crouched).toBe(true);
    expect(s.a.height).toBe(M.crouchHeight);

    // Neither releasing crouch nor sprinting can stand it up here.
    s.drive(1, () => ({ sprintPressed: true, sprintHeld: true }));
    s.drive(seconds(0.3), () => sprinting);
    expect(s.a.crouched).toBe(true);
    expect(s.a.sprinting).toBe(false);
    s.drive(seconds(4), () => forward, () => s.a.pos.z < -14);
    expect(s.a.crouched).toBe(false);
    expect(s.a.height).toBe(M.standHeight);
  });
});

describe('sliding', () => {
  /** Runs north, then slides; returns the stage one tick into the slide. */
  function slideFrom(map: FlatMapOptions, start = at(0, 0, 0), input: Partial<ActorCommand> = forward): Stage {
    const s = stage(map, start);
    s.drive(seconds(0.5), () => input);
    s.drive(1, () => ({ ...input, crouchPressed: true, crouchHeld: true }));
    expect(s.a.move).toBe('slide');
    return s;
  }

  it('needs speed, adds a capped boost and a fresh press for the next one', () => {
    const slow = stage();
    slow.drive(1, () => ({ crouchPressed: true, crouchHeld: true }));
    expect(slow.a.move).toBe('ground');
    expect(slow.a.crouched).toBe(true);

    const s = slideFrom({}, at(0, 0, 40), sprinting);
    expect(speed(s.a)).toBeGreaterThan(M.sprintSpeed + 1);
    expect(speed(s.a)).toBeLessThanOrEqual(M.slideMaxSpeed);
    // Holding crouch after the slide ends neither restarts it nor stands up.
    s.drive(seconds(3), () => ({ ...sprinting, crouchHeld: true }));
    expect(s.events.filter((e) => e.type === 'slide')).toHaveLength(1);
    expect(s.a.move).toBe('ground');
    expect(s.a.crouched).toBe(true);
  });

  it('gains speed downhill and loses it quickly uphill', () => {
    const grade = 0.364; // 20 degrees
    const flat = slideFrom({}, at(0, 0, 30));
    const down = slideFrom({ height: (_x, z) => grade * z }, at(0, 0, 30));
    const up = slideFrom({ height: (_x, z) => grade * (40 - z) }, at(0, 0, 30));
    const entry = speed(down.a);
    for (const s of [flat, down, up]) s.drive(seconds(0.6), () => ({ crouchHeld: true }));
    expect(down.a.move).toBe('slide');
    expect(speed(down.a)).toBeGreaterThan(entry);
    expect(up.a.move).toBe('ground'); // ran out of speed climbing
    expect(flat.a.move).toBe('slide');
    expect(speed(flat.a)).toBeLessThan(entry - 2);
    expect(down.a.pos.y).toBeCloseTo(grade * down.a.pos.z, 1);
  });

  it('gains speed on a gentle slope too, such as the run-up on the practice course', () => {
    const s = slideFrom({ height: (_x, z) => 0.15 * z }, at(0, 0, 30)); // 8.5 degrees
    const entry = speed(s.a);
    s.drive(seconds(0.6), () => ({ crouchHeld: true }));
    expect(s.a.move).toBe('slide');
    expect(speed(s.a)).toBeGreaterThan(entry + 0.5);
  });

  it('steers only within its turn rate', () => {
    const s = slideFrom({}, at(0, 0, 30), sprinting);
    s.drive(seconds(0.5), () => ({ moveX: 1, crouchHeld: true }));
    const heading = Math.atan2(s.a.vel.x, -s.a.vel.z); // 0 = north, + = east
    expect(heading).toBeGreaterThan(0.3);
    expect(heading).toBeLessThanOrEqual(M.slideSteerRate * 0.5 + 1e-6);
  });

  it('cancels to aiming while standing', () => {
    const s = slideFrom({});
    s.drive(1, () => ({ aim: true, crouchHeld: true }));
    s.drive(5, () => ({ aim: true, crouchHeld: true }));
    expect(s.a.move).toBe('ground');
    expect(s.a.crouched).toBe(false);
  });

  it('slide-jumps with capped momentum and never stacks speed', () => {
    const s = slideFrom({ half: 200 }, at(0, 0, 150), sprinting);
    let fastest = speed(s.a);
    let slides = 1;
    for (let cycle = 0; cycle < 6; cycle++) {
      s.drive(1, () => ({ ...sprinting, jumpPressed: true }));
      expect(s.a.move).toBe('air');
      expect(speed(s.a)).toBeLessThanOrEqual(M.slideJumpMaxSpeed + 1e-9);
      // The first jump carries the slide's speed: well past a sprint.
      if (cycle === 0) expect(speed(s.a)).toBeGreaterThan(M.sprintSpeed + 1);
      // Ride the jump, then slide again on landing.
      s.drive(seconds(1), () => sprinting, () => s.a.grounded);
      s.drive(1, () => ({ ...sprinting, crouchPressed: true }));
      if (s.a.move === 'slide') slides++;
      fastest = Math.max(fastest, speed(s.a));
    }
    expect(slides).toBeGreaterThan(3);
    expect(fastest).toBeLessThanOrEqual(M.sprintSpeed + M.slideBoost + 1e-9);
  });

  it('keeps even a downhill slide-jump under its cap', () => {
    const s = slideFrom({ height: (_x, z) => 0.7 * z, half: 128 }, at(0, 0, 100), sprinting);
    s.drive(seconds(1.5), () => ({ crouchHeld: true }));
    expect(speed(s.a)).toBeCloseTo(M.slideMaxSpeed, 4);
    s.drive(1, () => ({ jumpPressed: true }));
    expect(s.a.move).toBe('air');
    // Faster than the cap on the ground, so the jump leaves at exactly the cap.
    expect(speed(s.a)).toBeCloseTo(M.slideJumpMaxSpeed, 4);
  });
});

describe('jumping and falling', () => {
  // A 1 m platform whose north edge is at z = 0.
  const platform = box(-3, 3, 0, 8, 0, 1);

  /** Walks off the platform edge and returns after `delay` airborne ticks. */
  function walkOff(delay: number): Stage {
    const s = stage({ colliders: [platform] }, at(0, 1, 2));
    s.drive(seconds(2), () => forward, () => !s.a.grounded);
    s.drive(delay, () => forward);
    return s;
  }

  it('allows a jump within coyote time of leaving an edge, not after', () => {
    const early = walkOff(4);
    early.drive(1, () => ({ ...forward, jumpPressed: true }));
    expect(early.a.vel.y).toBeGreaterThan(5);

    const late = walkOff(9);
    late.drive(1, () => ({ ...forward, jumpPressed: true }));
    expect(late.a.vel.y).toBeLessThan(0);
    expect(count(late.events, 'jump')).toBe(0);
  });

  it('buffers a jump pressed just before landing', () => {
    const s = stage();
    s.drive(1, () => ({ jumpPressed: true }));
    s.drive(seconds(1), () => ({}), () => s.a.vel.y < 0 && s.a.pos.y < 0.3);
    s.drive(1, () => ({ jumpPressed: true }));
    s.drive(seconds(0.2));
    expect(count(s.events, 'jump')).toBe(2);
  });

  it('refuses a second jump in mid-air', () => {
    const s = stage();
    s.drive(1, () => ({ jumpPressed: true }));
    s.drive(seconds(0.25));
    const rising = s.a.vel.y;
    s.drive(1, () => ({ jumpPressed: true }));
    expect(s.a.vel.y).toBeLessThan(rising);
    s.drive(seconds(1));
    expect(count(s.events, 'jump')).toBe(1);
  });

  it('respects headroom', () => {
    const low = stage({ colliders: [box(-2, 2, -2, 2, 1.85, 2.2)] });
    low.drive(2, () => ({ jumpPressed: true }));
    expect(low.a.grounded).toBe(true);
    expect(count(low.events, 'jump')).toBe(0);

    const roof = stage({ colliders: [box(-2, 2, -2, 2, 2.3, 2.6)] });
    roof.drive(1, () => ({ jumpPressed: true }));
    let top = 0;
    roof.drive(seconds(1), () => ({}), () => {
      top = Math.max(top, roof.a.pos.y);
      return roof.a.grounded;
    });
    expect(top).toBeCloseTo(2.3 - M.standHeight, 5);
  });

  it('hurts only falls faster than the safe speed', () => {
    for (const [height, hurt] of [[5, false], [9, true]] as const) {
      const s = stage();
      s.a.pos.y = height;
      s.drive(seconds(2), () => ({}), () => s.a.grounded);
      s.drive(1);
      const landing = s.events.find((e) => e.type === 'land');
      expect(landing).toBeDefined();
      if (hurt) {
        const impact = landing?.type === 'land' ? landing.speed : 0;
        expect(100 - s.a.health).toBeCloseTo((impact - M.fallSafeSpeed) * M.fallDamagePerSpeed, 5);
        expect(s.a.health).toBeLessThan(90);
      } else expect(s.a.health).toBe(100);
    }
  });
});

describe('slopes and steps', () => {
  it('steps over curbs but not over waist-high ledges', () => {
    const curb = stage({ colliders: [box(-2, 2, -4, -2, 0, 0.3)] });
    curb.drive(seconds(0.5), () => forward);
    expect(curb.a.pos.y).toBeCloseTo(0.3);

    const ledge = stage({ colliders: [box(-2, 2, -4, -2, 0, 0.6)] });
    ledge.drive(seconds(1), () => forward);
    expect(ledge.a.pos.y).toBe(0);
    expect(ledge.a.pos.z).toBeGreaterThan(-2 + M.radius - 0.02);
  });

  it('climbs walkable slopes and slides back off steep ones', () => {
    const gentle = stage({ height: (_x, z) => Math.max(0, -z - 2) * 0.8 });
    gentle.drive(seconds(2), () => forward);
    expect(gentle.a.pos.y).toBeGreaterThan(4);

    // Repeated jumps never gain more than one jump's height on a cliff face.
    const cliff = stage({ height: (_x, z) => Math.max(0, -z - 2) * 2 });
    let top = 0;
    cliff.drive(seconds(4), (t) => ({ ...forward, jumpPressed: t % 20 === 0 }), () => {
      top = Math.max(top, cliff.a.pos.y);
      return false;
    });
    expect(top).toBeLessThan(M.jumpVelocity ** 2 / (2 * M.gravity) + 0.1);
    cliff.drive(seconds(1), () => forward);
    expect(cliff.a.pos.y).toBeLessThan(0.2);
  });
});

describe('vaulting and mantling', () => {
  const rail = box(-3, 3, -1.06, -0.94, 0, 0.9);
  const deck = box(-3, 3, -7, -1, 0, 1.5);

  it('vaults a low rail', () => {
    const s = stage({ colliders: [rail] }, at(0, 0, -0.35));
    s.drive(1, jumpAt(0, forward));
    expect(s.a.mantle?.kind).toBe('vault');
    s.drive(seconds(0.6), () => forward, () => s.a.move === 'ground');
    expect(s.a.pos.z).toBeLessThan(-1.5);
    expect(s.a.pos.y).toBe(0);
    expect(count(s.events, 'mantle')).toBe(1);
  });

  it('mantles onto a 1.5 m deck', () => {
    const s = stage({ colliders: [deck] }, at(0, 0, -0.35));
    s.drive(1, jumpAt(0, forward));
    expect(s.a.mantle?.kind).toBe('mantle');
    s.drive(seconds(1), () => ({}), () => s.a.move === 'ground');
    expect(s.a.pos.y).toBeCloseTo(1.5);
    expect(s.a.pos.z).toBeLessThan(-1.3);
    expect(s.a.height).toBe(M.standHeight);
    expect(s.a.health).toBe(100);
  });

  it('keeps a jump ordinary without forward input', () => {
    const s = stage({ colliders: [deck] }, at(0, 0, -0.35));
    s.drive(2, jumpAt(0));
    expect(s.a.move).toBe('air');
  });

  it('catches a high ledge at the top of a jump', () => {
    const s = stage({ colliders: [box(-3, 3, -7, -1, 0, 2.9)] }, at(0, 0, -0.5));
    s.drive(1, jumpAt(0, forward));
    expect(s.a.move).toBe('air');
    s.drive(seconds(1.5), jumpAt(-1, forward), () => s.a.move === 'ground' && s.a.pos.y > 2);
    expect(s.a.pos.y).toBeCloseTo(2.9);
  });

  it('lands and steps over a curb instead of climbing it, even with jump held', () => {
    const s = stage({ colliders: [box(-3, 3, -6, -3.4, 0, 0.3)] });
    s.drive(1, jumpAt(0, forward));
    s.drive(seconds(2), jumpAt(-1, forward));
    expect(count(s.events, 'mantle')).toBe(0);
    expect(s.a.pos.z).toBeLessThan(-6);
  });

  it('pulls up onto a terrain cliff', () => {
    // A 1.8 m bank rising between z = -1 and z = -2: too steep to walk.
    const s = stage({ height: (_x, z) => (z <= -2 ? 1.8 : 0) }, at(0, 0, -0.5));
    s.drive(1, jumpAt(0, forward));
    expect(s.a.mantle).toMatchObject({ kind: 'mantle', ledgeId: null });
    s.drive(seconds(1), () => ({}), () => s.a.move === 'ground');
    expect(s.a.pos.y).toBeCloseTo(1.8);
    expect(s.a.pos.z).toBeLessThan(-2);
  });

  it('vaults through a wall window that is tall enough, not a slit', () => {
    const wall = (gapTop: number) => [
      box(-3, -0.6, -1.12, -0.88, 0, 3),
      box(0.6, 3, -1.12, -0.88, 0, 3),
      box(-0.6, 0.6, -1.12, -0.88, 0, 1),
      box(-0.6, 0.6, -1.12, -0.88, gapTop, 3),
    ];
    const open = stage({ colliders: wall(2) }, at(0, 0, -0.45));
    open.drive(1, jumpAt(0, forward));
    expect(open.a.mantle?.kind).toBe('vault');
    open.drive(seconds(0.6), () => ({}), () => open.a.move === 'ground');
    expect(open.a.pos.z).toBeLessThan(-1.5);
    expect(open.a.pos.y).toBe(0);

    const slit = stage({ colliders: wall(1.6) }, at(0, 0, -0.45));
    slit.drive(2, jumpAt(0, forward));
    expect(slit.a.move).toBe('air');
  });

  it('does not vault into a wall behind the rail', () => {
    const s = stage({ colliders: [rail, box(-3, 3, -1.6, -1.3, 0, 2.6)] }, at(0, 0, -0.45));
    s.drive(1, jumpAt(0, forward));
    expect(s.a.move).toBe('air');
    s.drive(seconds(1.5), () => forward);
    expect(s.a.pos.z).toBeGreaterThan(-1.3);
    expect(count(s.events, 'mantle')).toBe(0);
  });

  it('drops safely if the ledge breaks mid-climb', () => {
    const s = stage({ colliders: [deck] }, at(0, 0, -0.35));
    const [ledge] = s.sim.world.all();
    s.drive(1, jumpAt(0, forward));
    s.drive(8);
    expect(s.a.move).toBe('mantle');
    s.sim.world.remove(ledge!.id);
    s.drive(1);
    expect(s.a.move).toBe('air');
    expect(s.a.mantle).toBeNull();
    s.drive(seconds(1), () => ({}), () => s.a.grounded);
    expect(s.a.pos.y).toBe(0);
    expect(s.a.health).toBe(100);
  });

  it('is stopped by a wall built across the way, not by building further off', () => {
    const rail = box(0, 4, -3.56, -3.44, 0, 0.9);
    // Grid line -1 (z = -4) crosses the vault; line -3 (z = -12) is beyond it.
    for (const [line, stopped] of [[-1, true], [-3, false]] as const) {
      const sim = makeSim({ count: 2, map: flatMap({ half: 128, colliders: [rail] }) });
      const [a, b] = sim.actors as [Actor, Actor];
      b.inventory.salvage = 500;
      sim.placeActor(a, at(2, 0, -2.95), 0);
      sim.placeActor(b, at(2, 0, -7), Math.PI);
      run(sim, 1, () => [jumpAt(0, forward)(0)]);
      expect(a.mantle?.kind).toBe('vault');
      run(sim, 2);
      expect(sim.build.placeAt(b, sim.build.placementAt(b, 'wall', 0, line, 'x', 0, 0))).not.toBeNull();
      run(sim, seconds(0.7));
      expect([a.move, a.pos.z > -3.45]).toEqual(['ground', stopped]);
    }
  });
});

describe('climbing inside structures', () => {
  it('never treats the ceiling of a closed room as a ledge', () => {
    const room = [
      box(-2.12, -1.88, -2, 2, 0, 3),
      box(1.88, 2.12, -2, 2, 0, 3),
      box(-2, 2, -2.12, -1.88, 0, 3),
      box(-2, 2, 1.88, 2.12, 0, 3),
      box(-2, 2, -2, 2, 2.76, 3),
    ];
    const s = stage({ colliders: room });
    s.drive(seconds(4), (t) => ({ ...forward, jumpPressed: t % 40 === 0, jumpHeld: true }), () => s.a.pos.z < -2);
    expect(s.a.pos.z).toBeGreaterThan(-2);
    expect(count(s.events, 'mantle')).toBe(0);
  });

  it('catches the edge of a floor overhead when just outside it', () => {
    const s = stage({ colliders: [box(-3, 3, -4, 0, 2.76, 3)] }, at(0, 0, 0.3));
    s.drive(seconds(1.5), jumpAt(0, forward), () => s.a.move === 'ground' && s.a.pos.y > 2);
    expect(s.a.pos.y).toBeCloseTo(3);
    expect(s.a.pos.z).toBeLessThan(0);
  });

  it('vaults through the gap under an upper wall with a tucked body', () => {
    const upper = box(-3, 3, -1.12, -0.88, 3, 6);
    const s = stage({ colliders: [box(-3, 3, -1.12, -0.88, 0, 2), upper] }, at(0, 0, -0.45));
    let tallest = 0;
    s.drive(seconds(1.5), jumpAt(0, forward), () => {
      if (s.a.move === 'mantle') tallest = Math.max(tallest, s.a.height);
      return s.a.pos.z < -1.6 && s.a.grounded;
    });
    expect(tallest).toBe(M.vaultClearHeight);
    expect(s.a.pos.z).toBeLessThan(-1.6);
    expect(s.a.pos.y).toBe(0);
  });

  it('stops under a low ceiling on a ramp instead of being shoved aside', () => {
    const ramp: ColliderDef = { ...box(-2, 2, 0, 4, 0, 3), shape: 'ramp', yaw: Math.PI, thickness: 0.3 };
    const s = stage({ colliders: [ramp, box(-2, 2, 0, 4, 2.76, 3)] }, at(0.7, 0, 5));
    let last = { ...s.a.pos };
    let longest = 0;
    const track = () => {
      longest = Math.max(longest, Math.hypot(s.a.pos.x - last.x, s.a.pos.z - last.z));
      last = { ...s.a.pos };
      return false;
    };
    s.drive(seconds(1.5), () => forward, track);
    // Creeping at a crawl must not sneak the head into the floor either.
    s.drive(seconds(3), () => ({ moveY: 0.06 }), track);
    s.drive(seconds(1), () => forward, track);
    expect(longest).toBeLessThan(M.runSpeed * SIM_DT * 1.5);
    expect(s.a.pos.y + s.a.height).toBeLessThanOrEqual(2.77);
  });

  it('never rises into a hillside while jumping uphill', () => {
    const slope = (_x: number, z: number) => Math.max(0, -z) * 0.9;
    const s = stage({ height: slope });
    let deepest = 0;
    s.drive(seconds(3), (t) => ({ ...sprinting, jumpPressed: t % 30 === 0 }), () => {
      deepest = Math.max(deepest, s.sim.world.terrain.heightAt(s.a.pos.x, s.a.pos.z) - s.a.pos.y);
      return false;
    });
    expect(s.a.pos.y).toBeGreaterThan(5);
    expect(deepest).toBeLessThan(0.01);
  });
});

describe('water', () => {
  // A 3.6 m bank rising steeply out of deep water; its top is 0.6 m above the surface.
  const bank: FlatMapOptions = { height: (_x, z) => (z > 0 ? 0.6 : -3), waterLevel: 0 };

  it('swims at the surface and climbs out onto a bank', () => {
    const s = stage(bank, at(0, -3, -5), Math.PI);
    s.drive(seconds(1.5));
    expect(s.a.move).toBe('swim');
    expect(s.a.pos.y).toBeCloseTo(-M.swimFloatDepth);
    s.drive(seconds(3), () => forward);
    expect(s.a.move).toBe('swim');
    expect(s.a.pos.z).toBeLessThan(1);
    expect(count(s.events, 'swim')).toBeGreaterThan(1);

    s.drive(1, jumpAt(0, forward));
    expect(s.a.move).toBe('mantle');
    s.drive(seconds(1), () => ({}), () => s.a.move === 'ground');
    expect(s.a.pos.y).toBeCloseTo(0.6);
    expect(s.a.pos.z).toBeGreaterThan(1);
  });

  it('wades slowly out of a shallow shore', () => {
    const s = stage({ height: (_x, z) => Math.min(0.5, -1.6 + z * 0.25), waterLevel: 0 }, at(0, 0, -2), Math.PI);
    s.a.pos.y = -2.1;
    s.drive(2);
    expect(s.a.move).toBe('swim');
    s.drive(seconds(4), () => forward, () => s.a.move === 'ground');
    s.drive(seconds(0.3), () => forward);
    expect(s.a.wading).toBeGreaterThan(M.wadeDepth);
    expect(speed(s.a)).toBeCloseTo(M.runSpeed * M.wadeSpeedScale, 4);
    s.drive(seconds(4), () => forward);
    expect(s.a.wading).toBe(0);
  });

  it('does not surface into the underside of a dock', () => {
    const s = stage({ height: () => -4, waterLevel: 0, colliders: [box(-2, 2, -2, 2, 0.2, 0.5)] });
    s.a.pos.y = -3;
    s.a.move = 'swim';
    s.a.grounded = false;
    s.drive(seconds(2));
    expect(s.a.move).toBe('swim');
    expect(s.a.pos.y + s.a.height).toBeLessThanOrEqual(0.2 + 0.11);
    expect(s.a.pos.x).toBeCloseTo(0);
    expect(s.a.pos.z).toBeCloseTo(0);
  });

  it('splashes into deep water without fall damage', () => {
    const s = stage({ height: () => -4, waterLevel: 0 });
    s.a.pos.y = 30;
    s.drive(seconds(3), () => ({}), () => s.a.move === 'swim');
    s.drive(seconds(1));
    expect(count(s.events, 'splash')).toBe(1);
    expect(s.a.health).toBe(100);
    expect(s.a.pos.y).toBeCloseTo(-M.swimFloatDepth);
  });
});

describe('wingsuit and updraft', () => {
  it('dives in freefall, opens automatically and lands without damage', () => {
    const s = stage();
    s.a.pos.y = 120;
    s.a.move = 'freefall';
    s.a.grounded = false;
    s.drive(seconds(1), () => forward);
    expect(s.a.move).toBe('freefall');
    expect(s.a.vel.y).toBeGreaterThanOrEqual(-M.freefallFallSpeed);
    s.drive(seconds(4), () => forward, () => s.a.move === 'glide');
    expect(s.a.pos.y).toBeLessThanOrEqual(M.autoDeployAgl + 1);
    s.drive(seconds(12), () => ({}), () => s.a.grounded);
    expect(s.a.health).toBe(100);
    expect(count(s.events, 'deploy')).toBe(1);
  });

  it('opens on request above the minimum height', () => {
    const s = stage();
    s.a.pos.y = 100;
    s.a.move = 'freefall';
    s.a.grounded = false;
    s.drive(1, () => ({ jumpPressed: true }));
    expect(s.a.move).toBe('glide');
    s.drive(seconds(2), () => forward);
    expect(speed(s.a)).toBeCloseTo(M.glideSpeed, 4);
    expect(s.a.vel.y).toBeCloseTo(-M.glideSink, 4);
  });

  it('keeps a rider who walks into a lift and lets go', () => {
    const s = stage({}, at(0, 0, 4));
    s.sim.env.updraftAt = (p) => Math.hypot(p.x, p.z) < 2.3 && p.y < 60; // taller than the ride
    s.drive(seconds(2), () => forward, () => s.a.inUpdraft);
    s.drive(seconds(3));
    expect(s.a.inUpdraft).toBe(true);
    expect(s.a.pos.y).toBeGreaterThan(25);
    expect(speed(s.a)).toBe(0);
    expect(s.a.health).toBe(100);
  });

  it('lifts riders in an updraft and allows deploying only within the window', () => {
    const s = stage();
    let lifting = true;
    s.sim.env.updraftAt = (p) => lifting && Math.hypot(p.x, p.z) < 3 && p.y < 60;
    s.drive(seconds(1.5));
    expect(s.a.inUpdraft).toBe(true);
    expect(s.a.pos.y).toBeGreaterThan(8);
    expect(s.a.vel.y).toBeCloseTo(M.updraftLiftSpeed, 4);
    s.drive(1, () => ({ jumpPressed: true }));
    expect(s.a.move).toBe('glide');

    // Without the window, a mid-air press does nothing.
    const fall = stage();
    fall.a.pos.y = 40;
    fall.drive(5);
    fall.drive(1, () => ({ jumpPressed: true }));
    expect(fall.a.move).toBe('air');

    // Leaving the lift keeps the window open for a moment, then it closes.
    for (const [delay, expected] of [[1, 'glide'], [M.updraftDeployWindow + 0.2, 'air']] as const) {
      lifting = true;
      s.sim.placeActor(s.a, at(0, 0, 0), 0);
      s.drive(seconds(0.5));
      lifting = false;
      s.a.pos.y = 200;
      s.drive(seconds(delay));
      s.drive(1, () => ({ jumpPressed: true }));
      expect(s.a.move).toBe(expected);
    }
  });

  it('spends the lift window on touching down, so it cannot be opened off a roof', () => {
    const s = stage({ half: 128, colliders: [box(3, 7, -3, 3, 11.5, 12)] });
    s.sim.env.updraftAt = (p) => Math.hypot(p.x, p.z) < 2 && p.y < 13;
    s.drive(seconds(3), () => ({}), () => s.a.pos.y > 12.5);
    s.drive(seconds(3), () => ({ moveX: 1 }), () => s.a.grounded);
    expect(s.a.pos.y).toBe(12);
    s.drive(seconds(2), () => ({ moveX: 1 }), () => !s.a.grounded);
    expect(s.a.move).toBe('air');
    s.drive(1, () => ({ jumpPressed: true }));
    expect(s.a.move).toBe('air');

    // Pulling up onto a ledge is touching down too.
    const climb = stage({ colliders: [box(-3, 3, -7, -1, 0, 1.5)] }, at(0, 0, -0.35));
    climb.a.deployWindow = M.updraftDeployWindow;
    climb.drive(seconds(1), jumpAt(0, forward));
    expect([climb.a.move, climb.a.pos.y, climb.a.deployWindow]).toEqual(['ground', 1.5, 0]);
  });

  it('leaves the drop ship on a jump press', () => {
    const s = stage();
    s.sim.flight = { from: at(-50, 150, 0), to: at(50, 150, 0), duration: 10, t: 8, active: true };
    s.a.move = 'transport';
    s.drive(1, () => ({ jumpPressed: true }));
    expect(s.a.move).toBe('freefall');
  });
});

describe('determinism', () => {
  it('replays the same command timeline identically at any render rate', () => {
    const colliders = [
      box(-3, 3, -9.06, -8.94, 0, 0.9),
      box(-6, -3, -20, -10, 0, 1.5),
      box(3, 6, -16, -12, 1.25, 1.6),
    ];
    const rng = new Rng(11);
    const TICKS = seconds(12);
    const timeline: Partial<ActorCommand>[] = [];
    let held: Partial<ActorCommand> = {};
    for (let t = 0; t < TICKS; t++) {
      if (t % 30 === 0) {
        held = {
          moveX: rng.float(-0.6, 0.6),
          moveY: rng.chance(0.85) ? 1 : -0.5,
          yaw: rng.float(-0.8, 0.8),
          sprintHeld: rng.chance(0.6),
          crouchHeld: rng.chance(0.2),
          jumpHeld: rng.chance(0.3),
          aim: rng.chance(0.1),
        };
      }
      timeline.push({ ...held, jumpPressed: rng.chance(0.04), crouchPressed: rng.chance(0.04) });
    }
    const play = (fps: number) => {
      const s = stage({ colliders, height: (x, z) => Math.sin(x / 7) + Math.cos(z / 9) - 1 });
      let accumulator = 0;
      let tick = 0;
      const path: number[] = [];
      while (tick < TICKS) {
        accumulator += 1 / fps;
        while (accumulator >= SIM_DT - 1e-9 && tick < TICKS) {
          s.drive(1, () => timeline[tick]!);
          path.push(s.a.pos.x, s.a.pos.y, s.a.pos.z);
          accumulator -= SIM_DT;
          tick++;
        }
      }
      return { path, stamina: s.a.stamina, events: s.events };
    };
    const reference = play(60);
    expect(play(30)).toEqual(reference);
    expect(play(120)).toEqual(reference);
    // The timeline really exercises the controller.
    const kinds = new Set(reference.events.map((e) => e.type));
    for (const kind of ['footstep', 'jump', 'land'] as const) expect(kinds).toContain(kind);
  });
});
