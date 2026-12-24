import { describe, expect, it } from 'vitest';
import { v3, yawFromDir, type Vec3 } from '../src/shared/math';
import { cameraPose } from '../src/sim/combat/aim';
import { pelletDamage, roundDamage, timeToEliminate } from '../src/sim/combat/ballistics';
import { chestPoint, headCenter } from '../src/sim/combat/hitbox';
import { giveContent, weaponStack } from '../src/sim/combat/inventory';
import { aimPreview, stepCombat } from '../src/sim/combat/weapons';
import type { GameEvent } from '../src/sim/events';
import type { Sim } from '../src/sim/sim';
import { COMBAT, HEALTH, MELEE, SIM_DT, WEAPONS } from '../src/sim/tuning';
import { idleCommand, type Actor, type ActorCommand, type Ruleset, type WeaponId, type WeaponStack } from '../src/sim/types';
import type { ColliderDef } from '../src/sim/world/collider';
import { cmd, flatMap, makeSim } from './helpers';

type Input = (tick: number) => Partial<ActorCommand>;

const ticks = (s: number) => Math.round(s / SIM_DT);

/** Steps the sim with commands for actor 0 (everyone else stands idle), collecting events. */
function drive(sim: Sim, count: number, input: Input = () => ({})): GameEvent[] {
  const events: GameEvent[] = [];
  for (let t = 0; t < count; t++) {
    sim.step(sim.actors.map((a) => (a.id === 0 ? cmd(sim, 0, input(t)) : null)));
    events.push(...sim.takeEvents());
  }
  return events;
}

const of = <T extends GameEvent['type']>(events: GameEvent[], type: T) =>
  events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);

const wall = (x: number, z: number, hx: number, hz = 0.2, y1 = 4): ColliderDef => ({
  shape: 'box', x, z, y0: 0, y1, hx, hz, surface: 'stone', visual: 'stone',
});

/** View angles that put the reticle (camera ray) on `point`, ignoring recoil. */
function reticleAt(sim: Sim, a: Actor, point: Vec3): { yaw: number; pitch: number } {
  let yaw = yawFromDir(point.x - a.pos.x, point.z - a.pos.z);
  let pitch = 0;
  for (let i = 0; i < 8; i++) {
    const weapon = { ...a.weapon, recoilPitch: 0, recoilYaw: 0 };
    const cam = cameraPose(sim.world, { ...a, yaw, pitch, weapon });
    const dx = point.x - cam.origin.x;
    const dz = point.z - cam.origin.z;
    yaw = yawFromDir(dx, dz);
    pitch = Math.atan2(point.y - cam.origin.y, Math.hypot(dx, dz));
  }
  return { yaw, pitch };
}

/** Keeps the reticle on `point` while compensating recoil, like a steady player. */
function steady(sim: Sim, a: Actor, point: Vec3): { yaw: number; pitch: number } {
  const v = reticleAt(sim, a, point);
  return { yaw: v.yaw - a.weapon.recoilYaw, pitch: v.pitch - a.weapon.recoilPitch };
}

interface Duel {
  weapon?: WeaponId;
  /** Muzzle-to-target distance, roughly. */
  distance?: number;
  ruleset?: Ruleset;
  armor?: number;
  mag?: number;
  reserve?: number;
  colliders?: ColliderDef[];
  count?: number;
}

/** Actor 0 at the origin facing north with `weapon` in hand; actor 1 downrange. */
function duel(opts: Duel = {}) {
  const sim = makeSim({
    count: opts.count ?? 2,
    ruleset: opts.ruleset ?? 'build',
    map: flatMap({ half: 128, colliders: opts.colliders }),
  });
  const me = sim.actor(0);
  const them = sim.actor(1);
  const distance = opts.distance ?? 10;
  sim.placeActor(me, v3(0, 0, distance / 2), 0);
  // Muzzle sits ~0.55 m ahead of the actor and the target's surface ~0.36 m ahead of its centre.
  sim.placeActor(them, v3(0, 0, distance / 2 - distance - 0.91), Math.PI);
  them.armor = opts.armor ?? 0;
  if (opts.weapon) {
    giveContent(sim, me, weaponStack(opts.weapon, 0, opts.mag));
    me.inventory.ammo[WEAPONS[opts.weapon].ammo] = opts.reserve ?? 30;
  }
  return { sim, me, them };
}

/** Lets the equip delay (and ADS blend) finish with the trigger released. */
function ready(sim: Sim, aim = false): void {
  drive(sim, ticks(0.7), () => ({ aim }));
}

const heldWeapon = (a: Actor) => a.inventory.slots[a.inventory.active] as WeaponStack;

/** One fresh trigger pull. */
const pull: Partial<ActorCommand> = { fire: true, firePressed: true };

describe('fire control', () => {
  it('repeats a held trigger only on automatic weapons', () => {
    const counts = (['carbine', 'scattergun', 'longrifle'] as const).map((weapon) => {
      const { sim } = duel({ weapon });
      ready(sim);
      const events = drive(sim, ticks(2), (t) => ({ fire: true, firePressed: t === 0 }));
      return of(events, 'shot').length;
    });
    // 2 s of carbine fire at one round per 0.135 s.
    expect(counts).toEqual([15, 1, 1]);
  });

  it('does not fire a weapon equipped while the trigger is held', () => {
    const { sim } = duel({ weapon: 'carbine' });
    const events = drive(sim, ticks(1.5), () => ({ fire: true }));
    expect(of(events, 'shot')).toHaveLength(0);
    drive(sim, 2);
    expect(of(drive(sim, 1, () => pull), 'shot')).toHaveLength(1);
  });

  it('never fires while the weapon is stowed in build mode', () => {
    const { sim, me } = duel({ weapon: 'carbine' });
    ready(sim);
    me.mode = 'build';
    const events: GameEvent[] = [];
    for (let i = 0; i < 30; i++) {
      stepCombat(sim, me, { ...idleCommand(me.yaw, 0), ...pull }, SIM_DT);
      events.push(...sim.takeEvents());
    }
    expect(of(events, 'shot')).toHaveLength(0);
  });

  it('keeps the fire cooldown across a weapon swap', () => {
    const { sim, me } = duel({ weapon: 'longrifle' });
    giveContent(sim, me, weaponStack('carbine'));
    me.inventory.ammo.light = 30;
    ready(sim);
    expect(of(drive(sim, 1, () => pull), 'shot')).toHaveLength(1);
    const firstShot = sim.match.time;
    drive(sim, 1, () => ({ selectSlot: 1 }));
    drive(sim, ticks(0.5)); // equip time of the carbine is 0.4 s
    let carbineShot = -1;
    drive(sim, ticks(1.5), (t) => {
      if (carbineShot < 0 && heldWeapon(me).mag < WEAPONS.carbine.magazine) carbineShot = sim.match.time;
      return { fire: true, firePressed: t === 0 };
    });
    const wait = carbineShot - firstShot;
    expect(wait).toBeGreaterThanOrEqual(WEAPONS.longrifle.fireInterval - 2 * SIM_DT);
    expect(wait).toBeLessThanOrEqual(WEAPONS.longrifle.fireInterval + 2 * SIM_DT);
  });

  it('recovers recoil, and builds it up under sustained automatic fire', () => {
    const { sim, me } = duel({ weapon: 'carbine' });
    ready(sim);
    drive(sim, 1, () => pull);
    const single = me.weapon.recoilPitch;
    expect(single).toBeGreaterThan(0);
    drive(sim, ticks(0.5));
    expect(me.weapon.recoilPitch).toBe(0);
    drive(sim, ticks(2), (t) => ({ fire: true, firePressed: t === 0 }));
    expect(me.weapon.recoilPitch).toBeGreaterThan(single * 4);
    expect(me.weapon.recoilPitch).toBeLessThanOrEqual((COMBAT.maxRecoilPitchDeg * Math.PI) / 180 + 1e-9);
  });
});

describe('reloading', () => {
  it('reloads an empty magazine, moving ammunition once on completion', () => {
    const { sim, me } = duel({ weapon: 'carbine', mag: 1, reserve: 10 });
    ready(sim);
    const start = drive(sim, 1, () => pull);
    expect(of(start, 'reload')).toMatchObject([{ done: false }]);
    const gun = heldWeapon(me);
    const early = drive(sim, ticks(WEAPONS.carbine.reload) - 5);
    expect([gun.mag, me.inventory.ammo.light]).toEqual([0, 10]);
    expect(of(early, 'reload')).toHaveLength(0);
    const end = drive(sim, 10);
    expect([gun.mag, me.inventory.ammo.light]).toEqual([10, 0]);
    expect(of(end, 'reload')).toMatchObject([{ done: true }]);
    expect(of(drive(sim, ticks(3)), 'reload')).toHaveLength(0);
    expect(gun.mag).toBe(10);
  });

  it('clicks when there is no ammunition at all', () => {
    const { sim } = duel({ weapon: 'carbine', mag: 2, reserve: 0 });
    ready(sim);
    const burst = drive(sim, ticks(1), (t) => ({ fire: true, firePressed: t === 0 }));
    expect(of(burst, 'shot')).toHaveLength(2);
    expect(of(burst, 'reload')).toHaveLength(0);
    drive(sim, 2);
    expect(of(drive(sim, 1, () => pull), 'dryfire')).toHaveLength(1);
  });

  it('cancels a reload for good when switching weapons', () => {
    const { sim, me } = duel({ weapon: 'carbine', mag: 5, reserve: 100 });
    ready(sim);
    const gun = heldWeapon(me);
    drive(sim, 1, () => ({ reloadPressed: true }));
    expect(me.weapon.reloading).toBe(true);
    const events = [
      ...drive(sim, ticks(1.5)),
      ...drive(sim, 1, () => ({ selectSlot: 1 })),
      ...drive(sim, ticks(2)),
      ...drive(sim, 1, () => ({ selectSlot: 0 })),
      ...drive(sim, ticks(3)),
    ];
    expect([gun.mag, me.inventory.ammo.light, me.weapon.reloading]).toEqual([5, 100, false]);
    expect(of(events, 'reload').filter((e) => e.done)).toHaveLength(0);
    drive(sim, 1, () => ({ reloadPressed: true }));
    drive(sim, ticks(WEAPONS.carbine.reload) + 1);
    expect([gun.mag, me.inventory.ammo.light]).toEqual([30, 75]);
  });
});

describe('camera', () => {
  it('never sees from beyond a thin wall, however the view is turned', () => {
    // A 0.24 m wall along x with its near face at z = 0.5; the player stands right against it.
    const wall: ColliderDef = { shape: 'box', x: 0, z: 0.62, y0: 0, y1: 5, hx: 8, hz: 0.12, surface: 'stone', visual: 'stone' };
    const sim = makeSim({ map: flatMap({ colliders: [wall] }) });
    const a = sim.actor(0);
    sim.placeActor(a, v3(0, 0, 0.1), 0);
    let beyond = 0;
    for (let yaw = -Math.PI; yaw < Math.PI; yaw += 0.05) {
      for (let pitch = -1.2; pitch <= 1.2; pitch += 0.2) {
        for (const shoulder of [-1, 1] as const) {
          const cam = cameraPose(sim.world, { ...a, yaw, pitch, shoulder });
          if (cam.origin.z > 0.5 - 0.02) beyond++;
        }
      }
    }
    expect(beyond).toBe(0);
  });
});

describe('hit validation', () => {
  it('does no damage through a wall', () => {
    const { sim, me, them } = duel({ weapon: 'longrifle', colliders: [wall(0, 0, 8)] });
    ready(sim, true);
    const events = drive(sim, 1, () => ({ ...pull, aim: true, ...reticleAt(sim, me, chestPoint(them)) }));
    expect(of(events, 'shot')).toHaveLength(1);
    expect(of(events, 'impact')[0]!.surface).toBe('stone');
    expect(of(events, 'hit')).toHaveLength(0);
    expect(them.health).toBe(100);
  });

  it('lets cover in front of the muzzle stop a shot the camera can see past', () => {
    // A wall edge just right of the body: the over-shoulder camera sees past it, the gun does not.
    const sim = makeSim({ count: 2, map: flatMap({ colliders: [wall(-0.8, -1.5, 1.2, 0.1, 3)] }) });
    const me = sim.actor(0);
    const them = sim.actor(1);
    sim.placeActor(me, v3(0, 0, 0), 0);
    sim.placeActor(them, v3(0.7, 0, -10), Math.PI);
    giveContent(sim, me, weaponStack('carbine'));
    ready(sim);
    const view = reticleAt(sim, me, chestPoint(them));
    drive(sim, 1, () => view);
    const preview = aimPreview(sim, me)!;
    expect(preview.targetId).toBe(them.id);
    expect(preview.blockedAt).not.toBeNull();

    const events = drive(sim, 1, () => ({ ...pull, ...view }));
    expect(of(events, 'shot')[0]!.blocked).toBe(true);
    const impact = of(events, 'impact')[0]!;
    expect(impact.surface).toBe('stone');
    expect(impact.pos.z).toBeCloseTo(-1.4, 1);
    expect(them.health).toBe(100);

    // Stepping out to the right clears the muzzle.
    sim.placeActor(me, v3(0.6, 0, 0), 0);
    drive(sim, ticks(0.5));
    const clear = drive(sim, 1, () => ({ ...pull, ...reticleAt(sim, me, chestPoint(them)) }));
    expect(of(clear, 'shot')[0]!.blocked).toBe(false);
    expect(them.health).toBeLessThan(100);
  });

  it('multiplies headshots and reduces damage with distance', () => {
    const head = duel({ weapon: 'carbine', distance: 10 });
    ready(head.sim, true);
    const hs = drive(head.sim, 1, () => ({ ...pull, aim: true, ...reticleAt(head.sim, head.me, headCenter(head.them)) }));
    expect(of(hs, 'hit')).toMatchObject([{ headshot: true, amount: roundDamage(19 * 1.5) }]);

    const amountAt = (distance: number) => {
      const { sim, me, them } = duel({ weapon: 'longrifle', distance });
      ready(sim, true);
      const events = drive(sim, 1, () => ({ ...pull, aim: true, ...reticleAt(sim, me, chestPoint(them)) }));
      const shot = of(events, 'shot')[0]!;
      const to = shot.tracers[0]!.to;
      const travelled = Math.hypot(to.x - shot.pos.x, to.y - shot.pos.y, to.z - shot.pos.z);
      expect(of(events, 'hit')[0]!.amount).toBe(roundDamage(pelletDamage(WEAPONS.longrifle, 0, travelled, false)));
      return of(events, 'hit')[0]!.amount;
    };
    expect(amountAt(10)).toBe(86);
    expect(amountAt(220)).toBeLessThan(82);
  });

  it('checks every scattergun pellet but applies the damage once', () => {
    const { sim, me, them } = duel({ weapon: 'scattergun', distance: 4 });
    ready(sim, true);
    const events = drive(sim, 1, () => ({ ...pull, aim: true, ...reticleAt(sim, me, chestPoint(them)) }));
    expect(of(events, 'shot')[0]!.tracers).toHaveLength(9);
    expect(of(events, 'impact').filter((e) => e.surface === 'flesh')).toHaveLength(9);
    expect(of(events, 'hit')).toMatchObject([{ actor: them.id, amount: 99, headshot: false }]);
    expect(them.health).toBe(1);
    expect(me.stats.shotsFired).toBe(1);
    expect(me.stats.shotsHit).toBe(1);
  });

  it('spends overshield, then armor, then health', () => {
    const { sim, me, them } = duel({ weapon: 'longrifle', ruleset: 'zero', armor: 30 });
    ready(sim, true);
    const events = drive(sim, 1, () => ({ ...pull, aim: true, ...reticleAt(sim, me, chestPoint(them)) }));
    expect(of(events, 'armorBreak').map((e) => e.layer)).toEqual(['overshield', 'armor']);
    expect(of(events, 'hit')).toMatchObject([{ layer: 'health', amount: 86 }]);
    expect([them.overshield, them.armor, them.health]).toEqual([0, 0, 94]);
  });

  it('recharges the zero-build overshield after six damage-free seconds', () => {
    const sim = makeSim({ ruleset: 'zero' });
    const me = sim.actor(0);
    const hurt = () =>
      sim.queueDamage({ target: 0, amount: 30, source: null, cause: 'weapon', weapon: null, headshot: false, pos: v3(), sourcePos: v3() });
    hurt();
    drive(sim, 1);
    expect(me.overshield).toBe(20);
    drive(sim, ticks(HEALTH.overshieldDelay) - 2);
    expect(me.overshield).toBe(20);
    drive(sim, ticks(3));
    expect(me.overshield).toBe(HEALTH.overshieldMax);

    const build = makeSim({ ruleset: 'build' });
    drive(build, ticks(7));
    expect(build.actor(0).overshield).toBe(0);
  });
});

describe('melee', () => {
  it('lands each swing exactly once, on the nearest enemy in front', () => {
    const { sim, them } = duel({ count: 3 });
    const other = sim.actor(2);
    sim.placeActor(sim.actor(0), v3(0, 0, 0), 0);
    sim.placeActor(them, v3(0, 0, -1.3), Math.PI);
    sim.placeActor(other, v3(0.5, 0, -1.8), Math.PI);
    // Holding the button: swings every cooldown, one hit each.
    const events = drive(sim, ticks(1), () => ({ meleePressed: true }));
    expect(of(events, 'melee')).toHaveLength(2);
    expect(of(events, 'hit').map((e) => e.actor)).toEqual([them.id, them.id]);
    expect(them.health).toBe(100 - 2 * MELEE.damage);
    expect(other.health).toBe(100);
  });

  it('cannot reach targets behind the player or behind a wall', () => {
    const behind = duel({ colliders: [wall(0, -0.7, 1, 0.1)] });
    behind.sim.placeActor(behind.me, v3(0, 0, 0), 0);
    behind.sim.placeActor(behind.them, v3(0, 0, -1.4), Math.PI);
    const hits = drive(behind.sim, ticks(0.4), (t) => ({ meleePressed: t === 0 }));
    behind.sim.placeActor(behind.them, v3(0, 0, 1.4), 0);
    drive(behind.sim, ticks(0.4));
    hits.push(...drive(behind.sim, ticks(0.4), (t) => ({ meleePressed: t === 0 })));
    expect(of(hits, 'melee')).toHaveLength(2);
    expect(of(hits, 'hit')).toHaveLength(0);
    expect(behind.them.health).toBe(100);
  });
});

describe('healing and armor', () => {
  /** Actor with 2 mend gels selected at 40 health, ready to use. */
  function patient(mends = 2) {
    const { sim, me, them } = duel({ weapon: 'carbine' });
    giveContent(sim, me, { kind: 'consumable', id: 'mend', count: mends });
    drive(sim, 1, () => ({ selectSlot: 1 }));
    ready(sim);
    me.health = 40;
    return { sim, me, them };
  }
  const gels = (a: Actor) => {
    const s = a.inventory.slots[1];
    return s?.kind === 'consumable' ? s.count : 0;
  };

  const interrupts: [string, (sim: Sim, me: Actor) => GameEvent[]][] = [
    [
      'damaged',
      (sim) => {
        sim.queueDamage({ target: 0, amount: 5, source: null, cause: 'fall', weapon: null, headshot: false, pos: v3(), sourcePos: v3() });
        return drive(sim, 1);
      },
    ],
    [
      'sprint',
      (sim, me) => {
        me.sprinting = true;
        return drive(sim, 2, (t) => ({ moveY: 1, sprintHeld: true, sprintPressed: t === 0 }));
      },
    ],
    ['switched', (sim) => drive(sim, 1, () => ({ selectSlot: 0 }))],
    ['melee', (sim) => drive(sim, 1, () => ({ meleePressed: true }))],
  ];

  it.each(interrupts)('is interrupted when %s, without spending the item', (reason, interrupt) => {
    const { sim, me } = patient();
    expect(of(drive(sim, 1, () => pull), 'useStart')).toHaveLength(1);
    drive(sim, ticks(1.5));
    const events = interrupt(sim, me);
    expect(of(events, 'useCancel')).toMatchObject([{ reason }]);
    expect(me.use).toBeNull();
    expect(of(drive(sim, ticks(4)), 'useDone')).toHaveLength(0);
    expect(gels(me)).toBe(2);
    expect(me.health).toBeLessThanOrEqual(40);
  });

  it('spends one item on completion, never overheals, and refuses at full health', () => {
    const { sim, me } = patient(3);
    me.health = 80;
    const events = [...drive(sim, 1, () => pull), ...drive(sim, ticks(3.2) + 1)];
    expect(of(events, 'useDone')).toHaveLength(1);
    expect([me.health, gels(me), me.use]).toEqual([100, 2, null]);
    drive(sim, 2);
    const full = drive(sim, 1, () => pull);
    expect(of(full, 'useStart')).toHaveLength(0);
    expect(of(full, 'notice')).toHaveLength(1);
    expect(gels(me)).toBe(2);
  });

  it('never starts from a fire button held across the swap', () => {
    const { sim, me } = duel({ weapon: 'carbine' });
    giveContent(sim, me, { kind: 'consumable', id: 'cell', count: 2 });
    ready(sim);
    drive(sim, 10, (t) => ({ fire: true, firePressed: t === 0 }));
    const swapped = drive(sim, ticks(1), (t) => ({ fire: true, selectSlot: t === 0 ? 1 : null }));
    expect(of(swapped, 'useStart')).toHaveLength(0);
    expect(of(swapped, 'shot')).toHaveLength(0);
    drive(sim, 2);
    expect(of(drive(sim, 1, () => pull), 'useStart')).toHaveLength(1);
    drive(sim, ticks(2.5));
    expect(me.armor).toBe(50);
    // Back to the gun with the trigger still held: no shot until pressed again.
    const back = drive(sim, ticks(1), (t) => ({ fire: true, selectSlot: t === 0 ? 0 : null }));
    expect(of(back, 'shot')).toHaveLength(0);
  });
});

describe('time to eliminate', () => {
  const cases = [
    { weapon: 'carbine', distance: 8, ruleset: 'build', armor: 100, pool: 200 },
    { weapon: 'longrifle', distance: 35, ruleset: 'zero', armor: 100, pool: 250 },
    { weapon: 'scattergun', distance: 4, ruleset: 'build', armor: 0, pool: 100 },
    { weapon: 'carbine', distance: 8, ruleset: 'build', armor: 0, pool: 100, mag: 3 },
  ] as const;

  it.each(cases)('matches the balance table in the sim: $weapon at $distance m, pool $pool', (c) => {
    const { sim, me, them } = duel({ weapon: c.weapon, distance: c.distance, ruleset: c.ruleset, armor: c.armor, mag: 'mag' in c ? c.mag : undefined });
    ready(sim, true);
    let first = -1;
    let dead = -1;
    for (let t = 0; t < ticks(10) && dead < 0; t++) {
      // Automatics are held; semi-automatics get a fresh pull whenever possible.
      const events = drive(sim, 1, () => ({ ...pull, aim: true, ...steady(sim, me, chestPoint(them)) }));
      if (first < 0 && of(events, 'shot').length > 0) first = sim.match.time;
      if (of(events, 'eliminated').length > 0) dead = sim.match.time;
    }
    const expected = timeToEliminate({ weapon: c.weapon, distance: c.distance, pool: c.pool, loaded: 'mag' in c ? c.mag : undefined });
    expect(them.alive).toBe(false);
    expect(Math.abs(dead - first - expected.time)).toBeLessThanOrEqual(2 * SIM_DT);
    expect(me.stats.shotsFired).toBe(expected.shots);
  });
});
