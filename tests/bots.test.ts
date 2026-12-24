/** Bot AI: what bots may know, how fast they act, and whole headless matches. */
import { describe, expect, it } from 'vitest';
import { createBots, type BotController, type BotOptions } from '../src/bots';
import { drive } from '../src/bots/body';
import { Bot } from '../src/bots/bot';
import { newIntent } from '../src/bots/frame';
import { HealGoal, HuntGoal } from '../src/bots/goals/combat';
import { dealDrops } from '../src/bots/goals/airborne';
import { LootGoal } from '../src/bots/goals/loot';
import { StormGoal } from '../src/bots/goals/rotate';
import { rideLift } from '../src/bots/goals/towers';
import { SKILLS } from '../src/bots/profile';
import { Travel } from '../src/bots/travel';
import { buildIsland } from '../src/map/island';
import { distXZ, v3, wrapAngle, type Vec3 } from '../src/shared/math';
import { Rng } from '../src/shared/rng';
import type { GameEvent } from '../src/sim/events';
import { giveContent, weaponStack } from '../src/sim/combat/inventory';
import { Sim } from '../src/sim/sim';
import { HEARING, SIM_DT, STORM } from '../src/sim/tuning';
import type { ActorCommand, LootContent, Ruleset } from '../src/sim/types';
import type { ColliderDef } from '../src/sim/world/collider';
import { cmd, flatMap, makeSim } from './helpers';

const island = buildIsland();

/** A stone wall along x at depth z. */
const wall = (x0: number, x1: number, z: number, height = 4): ColliderDef => ({
  shape: 'box',
  x: (x0 + x1) / 2,
  z,
  y0: 0,
  y1: height,
  hx: (x1 - x0) / 2,
  hz: 0.15,
  surface: 'stone',
  visual: 'stone',
});

const botsFor = (sim: Sim, botIds: number[], extra: Partial<BotOptions> = {}): BotController =>
  createBots(sim, { difficulty: 'normal', seed: 5, botIds, ...extra });

interface TickOptions {
  /** Bots whose commands are applied (the rest think but stand still). Default: all. */
  apply?: number[];
  /** Scripted commands for other actors. */
  script?: Record<number, Partial<ActorCommand>>;
}

function tick(sim: Sim, ai: BotController, opts: TickOptions = {}): { out: (ActorCommand | null)[]; events: GameEvent[] } {
  const out: (ActorCommand | null)[] = sim.actors.map(() => null);
  ai.commands(out);
  sim.step(
    sim.actors.map((a, i) => {
      const scripted = opts.script?.[a.id];
      if (scripted) return cmd(sim, a.id, scripted);
      return !opts.apply || opts.apply.includes(a.id) ? out[i]! : null;
    }),
  );
  const events = sim.takeEvents();
  ai.observe(events);
  return { out, events };
}

/** Runs with every bot standing still, so only what they perceive changes. */
function watch(sim: Sim, ai: BotController, seconds: number, script?: TickOptions['script']): void {
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) tick(sim, ai, { apply: [], script });
}

const contact = (ai: BotController, of: number) => ai.debug(0)!.threats.find((t) => t.actorId === of);

describe('perception', () => {
  it('keeps the last seen position of a target behind a wall, and reacquires it in the open', () => {
    const sim = makeSim({ map: flatMap({ colliders: [wall(-4, 4, -10)] }), count: 2 });
    const me = sim.actor(0);
    const other = sim.actor(1);
    sim.placeActor(me, v3(0, 0, 0), 0);
    sim.placeActor(other, v3(10, 0, -16), 0);
    const ai = botsFor(sim, [0]);
    watch(sim, ai, 1.5);
    expect(contact(ai, 1)).toMatchObject({ visible: true, pos: v3(10, 0, -16) });

    // It slips behind the wall and keeps moving there.
    let grew = 0;
    for (const x of [0, -2.5, 2.5, -1]) {
      sim.placeActor(other, v3(x, 0, -16), 0);
      watch(sim, ai, 0.5);
      const memory = contact(ai, 1)!;
      expect(memory.visible).toBe(false);
      expect(memory.pos).toEqual(v3(10, 0, -16));
      expect(memory.uncertainty).toBeGreaterThan(grew);
      grew = memory.uncertainty;
      const aim = ai.debug(0)!.aimAt;
      if (aim) expect(distXZ(aim, other.pos)).toBeGreaterThan(5);
    }

    sim.placeActor(other, v3(-10, 0, -16), 0);
    watch(sim, ai, 0.2);
    expect(contact(ai, 1)!.pos).toEqual(v3(10, 0, -16));
    watch(sim, ai, 1);
    expect(contact(ai, 1)).toMatchObject({ visible: true, uncertainty: 0, pos: v3(-10, 0, -16) });
  });

  it('still takes a second look when it reaches the spot almost at once', () => {
    for (let seed = 1; seed <= 8; seed++) {
      const sim = makeSim({ map: flatMap(), count: 2 });
      const me = sim.actor(0);
      const other = sim.actor(1);
      sim.placeActor(me, v3(0, 0, 0), 0);
      sim.placeActor(other, v3(10, 0, -16), 0);
      const ai = botsFor(sim, [0], { seed });
      watch(sim, ai, 1.5);
      sim.placeActor(other, v3(0, 0, 60), 0);
      // There as soon as the first 1.5 s are up, with the uncertainty only just past six metres.
      watch(sim, ai, 1.45);
      sim.placeActor(me, v3(5, 0, -8), 0);
      watch(sim, ai, SIM_DT);
      sim.placeActor(me, v3(10, 0, -16), 0);
      watch(sim, ai, 0.25);
      expect(contact(ai, 1), `seed ${seed}`).toBeDefined();
      expect(distXZ(contact(ai, 1)!.pos, v3(10, 0, -16)), `seed ${seed}`).toBeGreaterThanOrEqual(6);
    }
  });

  it('looks once more, further out, when the spot it remembers turns out to be empty', () => {
    const sim = makeSim({ map: flatMap(), count: 2 });
    const me = sim.actor(0);
    const other = sim.actor(1);
    sim.placeActor(me, v3(0, 0, 0), 0);
    sim.placeActor(other, v3(10, 0, -16), 0);
    const ai = botsFor(sim, [0]);
    watch(sim, ai, 1.5);
    expect(contact(ai, 1)!.visible).toBe(true);

    // Gone: behind the bot, where it cannot be seen.
    sim.placeActor(other, v3(0, 0, 60), 0);
    watch(sim, ai, 2);
    expect(contact(ai, 1)!.pos).toEqual(v3(10, 0, -16));

    // Walked there in two hops: a jump of more than 12 m counts as a respawn and wipes memory.
    sim.placeActor(me, v3(5, 0, -8), 0);
    watch(sim, ai, SIM_DT);
    sim.placeActor(me, v3(10, 0, -16), 0);
    watch(sim, ai, 0.5);
    const second = contact(ai, 1)!;
    expect(second.visible).toBe(false);
    const step = distXZ(second.pos, v3(10, 0, -16));
    expect(step).toBeGreaterThanOrEqual(6);
    expect(step).toBeLessThanOrEqual(13);
    // The live position is not part of it.
    expect(distXZ(second.pos, other.pos)).toBeGreaterThan(30);

    const to = { ...second.pos };
    sim.placeActor(me, v3((10 + to.x) / 2, 0, (-16 + to.z) / 2), 0);
    watch(sim, ai, SIM_DT);
    sim.placeActor(me, v3(to.x, 0, to.z), 0);
    watch(sim, ai, 0.5);
    expect(contact(ai, 1)).toBeUndefined();
  });

  it('sees through an edited window and loses the target when the edit is closed', () => {
    const sim = makeSim({ count: 2 });
    const me = sim.actor(0);
    const other = sim.actor(1);
    sim.placeActor(me, v3(2, 0, 2.5), 0);
    sim.placeActor(other, v3(2, 0, -6), Math.PI);
    me.inventory.salvage = 100;
    const piece = sim.build.placeAt(me, sim.build.placementAt(me, 'wall', 0, 0, 'x', 0, 0))!;
    expect(piece).not.toBeNull();
    const ai = botsFor(sim, [0]);
    watch(sim, ai, 1.5);
    expect(contact(ai, 1)).toBeUndefined();

    expect(sim.build.applyEdit(me, piece.id, 1 << 4)).toBe(true);
    watch(sim, ai, 1.5);
    expect(contact(ai, 1)).toMatchObject({ visible: true, pos: v3(2, 0, -6) });

    expect(sim.build.applyEdit(me, piece.id, 0)).toBe(true);
    sim.placeActor(other, v3(4, 0, -6), Math.PI);
    watch(sim, ai, 1);
    expect(contact(ai, 1)).toMatchObject({ visible: false, pos: v3(2, 0, -6) });
  });

  it('hears footsteps only within their range', () => {
    const listen = (depth: number, walk: boolean) => {
      const sim = makeSim({ count: 2 });
      sim.placeActor(sim.actor(0), v3(0, 0, 0), 0);
      // Behind the listener, running east.
      sim.placeActor(sim.actor(1), v3(-5, 0, depth), 0);
      const ai = botsFor(sim, [0]);
      watch(sim, ai, 1.5, { 1: { moveX: 1, walk } });
      return { heard: contact(ai, 1), truth: sim.actor(1).pos };
    };
    const near = listen(HEARING.footstepRun - 10, false);
    expect(near.heard).toMatchObject({ visible: false });
    expect(distXZ(near.heard!.pos, near.truth)).toBeLessThan(5);
    expect(near.heard!.pos).not.toEqual(near.truth);
    expect(listen(HEARING.footstepRun + 2, false).heard).toBeUndefined();
    expect(listen(HEARING.footstepWalk + 2, true).heard).toBeUndefined();
  });

  it('places a shooter by ear only within gunshot range, however close the round passes', () => {
    const listen = (depth: number) => {
      const sim = makeSim({ map: flatMap({ half: 200 }), count: 2 });
      sim.placeActor(sim.actor(0), v3(0, 0, 0), 0);
      // Behind the listener, firing past its ear.
      sim.placeActor(sim.actor(1), v3(0, 0, depth), 0);
      const ai = botsFor(sim, [0]);
      const from = v3(0, 1.6, depth);
      ai.observe([{ type: 'shot', actor: 1, weapon: 'carbine', pos: from, tracers: [{ from, to: v3(0.5, 1.6, -30) }], blocked: false }]);
      return contact(ai, 1);
    };
    expect(listen(HEARING.gunshot - 20)).toMatchObject({ visible: false });
    expect(listen(HEARING.gunshot + 20)).toBeUndefined();
  });
});

describe('motor limits', () => {
  it('reacts after a delay that depends on difficulty and turns at a limited rate', () => {
    const engage = (difficulty: BotOptions['difficulty']) => {
      const sim = makeSim({ count: 2 });
      const me = sim.actor(0);
      sim.placeActor(me, v3(0, 0, 0), 0);
      // 45 degrees to the right: in view, but needing a turn.
      sim.placeActor(sim.actor(1), v3(5.6, 0, -5.6), 0);
      giveContent(sim, me, weaponStack('carbine'));
      const ai = botsFor(sim, [0], { difficulty });
      // Held still until it has noticed, then let loose.
      let noticedAt = Infinity;
      for (let i = 0; i < 120 && noticedAt === Infinity; i++) {
        tick(sim, ai, { apply: [] });
        if (contact(ai, 1)) noticedAt = sim.match.time;
      }
      let shotAt = Infinity;
      let turn = 0;
      for (let i = 0; i < 300 && shotAt === Infinity; i++) {
        const before = me.yaw;
        const { events } = tick(sim, ai, { apply: [0] });
        turn = Math.max(turn, Math.abs(wrapAngle(me.yaw - before)));
        if (events.some((e) => e.type === 'shot' && e.actor === 0)) shotAt = sim.match.time;
      }
      return { noticedAt, shotAt, turn };
    };
    const easy = engage('easy');
    const hard = engage('hard');
    for (const [name, run] of [['easy', easy], ['hard', hard]] as const) {
      expect(run.noticedAt).toBeGreaterThanOrEqual(SKILLS[name].reaction);
      expect(run.noticedAt).toBeLessThan(1.5);
      expect(run.shotAt).toBeLessThan(5);
      // Bringing the gun round takes several ticks: no personality turns faster than 6.5 rad/s.
      expect(run.turn).toBeLessThanOrEqual(6.5 * SIM_DT + 1e-9);
      expect(run.shotAt - run.noticedAt).toBeGreaterThan(0.1);
    }
    expect(easy.noticedAt).toBeGreaterThan(hard.noticedAt);
  });

  it('neither puts off a heal nor shies from loot for a noise it has not yet reacted to', () => {
    const sim = makeSim({ count: 2 });
    const me = sim.actor(0);
    sim.placeActor(me, v3(0, 0, 0), 0);
    giveContent(sim, me, weaponStack('carbine'));
    giveContent(sim, me, { kind: 'consumable', id: 'mend', count: 2 });
    me.health = 60;
    // Two guns lie about: the nearer to the north, the farther to the south.
    sim.loot.add(v3(0, 0, -14), weaponStack('scattergun'), 'spawn');
    sim.loot.add(v3(0, 0, 20), weaponStack('scattergun'), 'spawn');
    const bot = new Bot(sim, 0, SKILLS.easy, new Rng(1), v3());
    const frame = { sim, tick: sim.tick, time: sim.match.time, arena: null, paths: 1 };
    const later = { ...frame, time: frame.time + SKILLS.easy.reaction };
    const heal = () => new HealGoal().score(bot, frame);
    const loot = (at: typeof frame) => new LootGoal().score(bot, at);
    const quiet = loot(frame);
    // A footstep by the nearer gun, heard this very tick; then one close at hand.
    const step = (pos: Vec3) => bot.observe([{ type: 'footstep', actor: 1, pos, surface: 'grass', kind: 'run' }], frame.time);
    step(v3(0, 0, -14));
    expect(loot(frame)).toBe(quiet);
    expect(loot(later)).toBeLessThan(quiet);
    step(v3(4, 0, 4));
    expect(heal()).toBeGreaterThan(0);
    expect(new HealGoal().score(bot, later)).toBe(0);
  });
});

describe('moving and fighting', () => {
  it('finds its way round a wall to a supply point and arms itself', () => {
    const spot = { x: 0, y: 0, z: -14, landmark: null, role: 'weapon' as const };
    const sim = makeSim({ map: flatMap({ colliders: [wall(-8, 8, -8)], extra: { lootSpots: [spot] } }) });
    const me = sim.actor(0);
    sim.placeActor(me, v3(0, 0, 0), 0);
    sim.loot.add(v3(0, 0, -14), weaponStack('carbine'), 'spawn');
    const ai = botsFor(sim, [0]);
    let widest = 0;
    const armed = () => me.inventory.slots.some((s) => s?.kind === 'weapon');
    for (let i = 0; i < 15 / SIM_DT && !armed(); i++) {
      tick(sim, ai);
      widest = Math.max(widest, Math.abs(me.pos.x));
    }
    expect(armed()).toBe(true);
    expect(widest).toBeGreaterThan(8);
    expect(distXZ(me.pos, spot)).toBeLessThan(3);
  });

  it('still asks for a new route when the search for one had to wait', () => {
    const sim = makeSim({ map: flatMap() });
    const me = sim.actor(0);
    sim.placeActor(me, v3(0, 0, 0), 0);
    const travel = new Travel();
    const go = (paths: number) => travel.go({ sim, tick: sim.tick, time: sim.match.time, arena: null, paths }, me, newIntent(), v3(0, 0, -24));
    go(1);
    sim.world.add(wall(-6, 6, -12));
    for (let i = 0; i < 20; i++) sim.step([null]);
    // Every search this tick is spoken for; the next tick has one spare.
    go(0);
    go(1);
    expect(travel.path.some((p) => Math.abs(p.x) > 6)).toBe(true);
  });

  it('skirts a long drop when it makes straight for a goal with no route', () => {
    // The east lip of the gorge: a stride and a half further west is nine metres down.
    const sim = makeSim({ map: island });
    const me = sim.actor(0);
    sim.placeActor(me, v3(9.25, 12, -30), Math.PI / 2);
    const ground = (x: number, z: number) => sim.world.groundAt(x, z, me.pos.y + 1, 0.35).y;
    expect(me.pos.y - ground(me.pos.x - 1.5, me.pos.z)).toBeGreaterThan(8);
    const intent = newIntent();
    const frame = { sim, tick: sim.tick, time: sim.match.time, arena: null, paths: 1 };
    // Only reached when a search finds no way at all, so it is called directly.
    (new Travel() as unknown as { scramble(...args: unknown[]): unknown }).scramble(frame, me, intent, v3(-40, 12, -30));
    expect(Math.hypot(intent.moveX, intent.moveZ)).toBeCloseTo(1, 5);
    expect(me.pos.y - ground(me.pos.x + intent.moveX * 1.5, me.pos.z + intent.moveZ * 1.5)).toBeLessThanOrEqual(8);
  });

  it('replans at once when a wall appears across its route', () => {
    const spot = { x: 0, y: 0, z: -24, landmark: null, role: 'weapon' as const };
    const sim = makeSim({ map: flatMap({ extra: { lootSpots: [spot] } }) });
    const me = sim.actor(0);
    sim.placeActor(me, v3(0, 0, 0), 0);
    sim.loot.add(v3(0, 0, -24), weaponStack('carbine'), 'spawn');
    const ai = botsFor(sim, [0]);
    const armed = () => me.inventory.slots.some((s) => s?.kind === 'weapon');
    for (let i = 0; i < 1 / SIM_DT; i++) tick(sim, ai);
    expect(me.pos.z).toBeGreaterThan(-12);

    sim.world.add(wall(-6, 6, -12));
    for (let i = 0; i < 0.5 / SIM_DT; i++) tick(sim, ai);
    expect(ai.debug(0)!.path.some((p) => Math.abs(p.x) > 6)).toBe(true);
    for (let i = 0; i < 15 / SIM_DT && !armed(); i++) tick(sim, ai);
    expect(armed()).toBe(true);
  });

  it.each([
    // Between the two braces on the mast's west face, the wind rising just south of them.
    ['walks round a brace to the lift instead of pushing into it', v3(62.7, 12, -41.5)],
    // Up on the deck the way in is off its edge.
    ['steps off the deck into the lift to leave', v3(62.3, 34, -41.2)],
  ])('%s', (_, start) => {
    const tower = island.towers[1]!;
    const sim = makeSim({ map: island });
    const me = sim.actor(0);
    sim.placeActor(me, start, 0);
    const bot = new Bot(sim, 0, SKILLS.normal, new Rng(1), v3());
    for (let i = 0; i < 10 / SIM_DT && !me.inUpdraft; i++) {
      const frame = { sim, tick: sim.tick, time: sim.match.time, arena: null, paths: 1 };
      const intent = newIntent();
      rideLift(bot, frame, intent, tower, v3(40, 12, -20), tower.updraft.y1 - 8, true);
      sim.step([drive(bot, frame, intent)]);
    }
    expect(me.inUpdraft).toBe(true);
  });

  it('opens the wingsuit when the tower it is riding or perched on gives way', () => {
    const tower = island.towers[0]!;
    const deck = makeSim({ map: island }).env.liftInfo().find((l) => l.tower === tower.id)!.perch!;
    const riding = v3(tower.updraft.x, tower.updraft.y0 + 12, tower.updraft.z);
    for (const start of [riding, deck]) {
      const sim = makeSim({ map: island, count: 2 });
      const bot = sim.actor(1);
      sim.placeActor(bot, start, 0);
      sim.placeActor(sim.actor(0), v3(-60, 12, -60), 0);
      const ai = botsFor(sim, [1]);
      let glided = false;
      for (let i = 0; i < 14 / SIM_DT; i++) {
        if (i === 60) {
          const brace = [...sim.world.all()].find((c) => c.owner.kind === 'tower' && c.owner.id === tower.id && c.owner.part === 0)!;
          sim.damageCollider(brace, 1000, 0, v3(brace.def.x, brace.def.y0, brace.def.z));
        }
        tick(sim, ai, { apply: [1] });
        glided ||= bot.move === 'glide';
      }
      expect(sim.env.towers[0]!.phase).toBe('fallen');
      expect(glided).toBe(true);
      expect(bot.health).toBe(100);
    }
  }, 30_000);

  it('presses again when a heal did not start, say during a swing of the pick', () => {
    const sim = makeSim();
    const me = sim.actor(0);
    giveContent(sim, me, { kind: 'consumable', id: 'mend', count: 2 });
    me.health = 40;
    sim.step([cmd(sim, 0, { meleePressed: true })]);
    const ai = botsFor(sim, [0]);
    for (let i = 0; i < 10 / SIM_DT; i++) tick(sim, ai);
    expect(me.health).toBeGreaterThan(40);
  });

  it('fights a duel inside the arena until one side is down', () => {
    const sim = makeSim({ map: flatMap({ colliders: [wall(-6, -2, 0, 2), wall(2, 6, 0, 2)] }), count: 2, mode: 'drill' });
    sim.placeActor(sim.actor(0), v3(0, 0, 12), 0);
    sim.placeActor(sim.actor(1), v3(0, 0, -12), Math.PI);
    const loadout: LootContent[] = [
      weaponStack('carbine'),
      weaponStack('scattergun'),
      { kind: 'ammo', ammo: 'light', count: 120 },
      { kind: 'ammo', ammo: 'shells', count: 24 },
    ];
    for (const a of sim.actors) for (const item of loadout) giveContent(sim, a, item);
    const ai = botsFor(sim, [0, 1], { style: 'duel', arena: { x: 0, z: 0, radius: 30 } });
    let farthest = 0;
    while (sim.match.phase !== 'ended' && sim.match.time < 90) {
      tick(sim, ai);
      for (const a of sim.actors) farthest = Math.max(farthest, Math.hypot(a.pos.x, a.pos.z));
    }
    expect(sim.match.phase).toBe('ended');
    expect(sim.actors.reduce((sum, a) => sum + a.stats.damageDealt, 0)).toBeGreaterThanOrEqual(100);
    expect(farthest).toBeLessThan(33);
  }, 30_000);
});

/** A headless solo match on the island with bots in every seat. */
function match(ruleset: Ruleset, seconds: number, seed = 1) {
  const players = Array.from({ length: 16 }, (_, i) => ({ name: `B${i}`, isBot: true, variant: i }));
  const sim = new Sim({ map: island, ruleset, seed, mode: 'solo', players, storm: true, drop: true, loot: true });
  const ai = botsFor(sim, sim.actors.map((a) => a.id), { seed, style: 'solo' });
  const events: GameEvent[] = [];
  let buildCommands = 0;
  while (sim.match.phase !== 'ended' && sim.match.time < seconds) {
    const step = tick(sim, ai);
    events.push(...step.events);
    for (const c of step.out) {
      if (!c) continue;
      const builds =
        c.buildTogglePressed || c.buildHold !== null || c.selectPiece !== null || c.rotatePressed || c.repairPressed || c.dismantlePressed;
      const edits = c.editPressed || c.editSelectPressed || c.editSelectHeld || c.editConfirmPressed || c.editResetPressed;
      if (builds || edits) buildCommands++;
    }
  }
  return { sim, ai, events, buildCommands };
}

const state = (sim: Sim) => sim.actors.map((a) => [a.pos.x, a.pos.y, a.pos.z, a.yaw, a.health, a.armor, a.alive, a.stats.damageDealt]);

describe('patience', () => {
  it('waits for a new quarry, but not again straight away for the next one', () => {
    const sim = makeSim();
    giveContent(sim, sim.actor(0), weaponStack('carbine'));
    const bot = new Bot(sim, 0, SKILLS.normal, new Rng(1), v3());
    Object.assign(bot.personality, { patience: 0.9, aggression: 0.9 });
    const hunt = new HuntGoal();
    /** Scores and acts once with a lone unseen contact 25 m off; true if the bot settles to wait. */
    const waits = (id: number, time: number): boolean => {
      bot.senses.contacts.clear();
      const pos = v3(sim.actor(0).pos.x + 25, 0, 0);
      bot.senses.contacts.set(id, { id, pos, vel: v3(), height: 1.8, visible: false, seenAt: -Infinity, updatedAt: time, noise: 0, searched: false, knownAt: time, hurtMeAt: -Infinity, dealt: 0 });
      const frame = { sim, tick: 0, time, arena: null, paths: 1 };
      expect(hunt.score(bot, frame)).toBeGreaterThan(0);
      const intent = newIntent();
      hunt.act(bot, frame, intent);
      return intent.crouch;
    };
    expect(waits(1, 10)).toBe(true);
    expect(waits(2, 17)).toBe(false); // the first wait has just run out
    expect(waits(3, 30)).toBe(true); // long enough since
  });
});

describe('storm routes', () => {
  it('sends the cautious round by the permanent way even when one search is all a tick allows', () => {
    // A channel with a bridge that can be shot away straight ahead, and a permanent one beside it.
    const bridge = (x: number): ColliderDef => ({ shape: 'box', x, z: 0, y0: 0.3, y1: 0.6, hx: 1.5, hz: 9, surface: 'wood', visual: 'walkway' });
    const map = flatMap({ height: (_x, z) => (Math.abs(z) < 8 ? -3 : 0.6), waterLevel: 0, colliders: [bridge(18)] });
    const sim = makeSim({ map });
    sim.world.add(bridge(14), { kind: 'tower', id: 0, part: 20 });
    const home = v3(14, 0.6, -14);
    const planned = (risk: number) => {
      sim.placeActor(sim.actor(0), v3(14, 0.6, 14), 0);
      const bot = new Bot(sim, 0, SKILLS.normal, new Rng(1), home);
      bot.personality.risk = risk;
      return new StormGoal()['plan'](bot, { sim, tick: 0, time: 0, arena: null, paths: 1 }, home).kind;
    };
    expect(planned(0.2)).toBe('trail');
    expect(planned(0.8)).toBe('direct');
  });
});

describe('solo matches', () => {
  it('lands, loots and fights in the opening, and builds only in Build', () => {
    const { sim, ai, events, buildCommands } = match('build', STORM.lootTime + 60);
    const of = <T extends GameEvent['type']>(type: T) => events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);
    expect(new Set(of('land').map((e) => e.actor)).size).toBeGreaterThanOrEqual(15);
    const armed = new Set(of('pickup').filter((e) => e.content.kind === 'weapon').map((e) => e.actor));
    expect(armed.size).toBeGreaterThanOrEqual(12);
    expect(of('hit').filter((e) => e.attacker !== null && e.attacker !== e.actor).length).toBeGreaterThan(10);
    expect(of('eliminated').length).toBeGreaterThan(0);
    expect(of('build').length).toBeGreaterThan(0);
    expect(buildCommands).toBeGreaterThan(0);

    const view = ai.debug(sim.alive()[0]!.id)!;
    expect(view.goal).not.toBe('');
    expect(view.reason).not.toBe('');
    expect(Array.isArray(view.threats) && Array.isArray(view.path)).toBe(true);
    expect(ai.debug(99)).toBeNull();
    expect(ai.stats().thinkMs).toBeGreaterThanOrEqual(0);
  }, 60_000);

  it('never issues a build or edit command under Zero Build', () => {
    const { events, buildCommands } = match('zero', 100);
    expect(events.some((e) => e.type === 'hit')).toBe(true);
    expect(buildCommands).toBe(0);
  }, 60_000);

  it('spreads its drops by a deal made up front, not by watching what the others do', () => {
    /** Where each contestant first touches down, or only the last one if the rest never come. */
    const landings = (alone: boolean) => {
      const players = Array.from({ length: 16 }, (_, i) => ({ name: `B${i}`, isBot: true, variant: i }));
      // Practice never declares a winner, so one jumper alone can still make the drop.
      const sim = new Sim({ map: island, ruleset: 'build', seed: 3, mode: 'practice', players, storm: false, drop: true, loot: true });
      const ai = botsFor(sim, sim.actors.map((a) => a.id), { seed: 3, style: 'solo' });
      const jumpers = alone ? [sim.actor(15)] : sim.actors;
      for (const a of sim.actors) a.alive = jumpers.includes(a);
      const down = new Map<number, { x: number; y: number; z: number }>();
      for (let i = 0; i < 90 / SIM_DT && down.size < jumpers.length; i++) {
        tick(sim, ai);
        for (const a of jumpers) if (!down.has(a.id) && (a.grounded || a.move === 'swim')) down.set(a.id, { ...a.pos });
      }
      return down;
    };
    const lobby = landings(false);
    expect(lobby.size).toBe(16);
    expect(landings(true).get(15)).toEqual(lobby.get(15));
    const spots = [...lobby.values()];
    const room = spots.map((p) => Math.min(...spots.filter((q) => q !== p).map((q) => distXZ(p, q)))).sort((a, b) => a - b);
    expect(room[8]).toBeGreaterThan(20);
  }, 60_000);

  it('leaves the quiet landing mostly to the player', () => {
    const sim = makeSim({ map: island });
    const at = (id: string, p: Vec3) => {
      const l = island.landmarks.find((m) => m.id === id)!;
      return distXZ(p, l) <= l.radius ? 1 : 0;
    };
    const drops = Array.from({ length: 400 }, (_, seed) => dealDrops(sim, 15, new Rng(seed))).flat();
    const per = (id: string) => drops.reduce((n, p) => n + at(id, p), 0) / 400;
    for (const other of ['gorge', 'quay', 'sunspire']) expect(per('mossbank')).toBeLessThan(per(other) * 0.75);
    expect(per('mossbank')).toBeGreaterThan(0.2); // still contested now and then
  }, 30_000);

  it('does not drop two controllers that share a seed on the same spot', () => {
    const players = [0, 1].map((i) => ({ name: `B${i}`, isBot: true, variant: i }));
    const sim = new Sim({ map: island, ruleset: 'build', seed: 3, mode: 'practice', players, storm: false, drop: true, loot: true });
    // As the match runner does, playing seat 0 beside the mode's own controller.
    const controllers = [0, 1].map((id) => botsFor(sim, [id], { seed: 3, style: 'solo' }));
    const down = new Map<number, Vec3>();
    for (let i = 0; i < 90 / SIM_DT && down.size < 2; i++) {
      const out: (ActorCommand | null)[] = [null, null];
      for (const ai of controllers) ai.commands(out);
      sim.step(out);
      const events = sim.takeEvents();
      for (const ai of controllers) ai.observe(events);
      for (const a of sim.actors) if (!down.has(a.id) && (a.grounded || a.move === 'swim')) down.set(a.id, { ...a.pos });
    }
    expect(distXZ(down.get(0)!, down.get(1)!)).toBeGreaterThan(20);
  }, 30_000);

  it('replays identically from the same seed', () => {
    const first = match('build', 60, 9);
    const second = match('build', 60, 9);
    expect(state(second.sim)).toEqual(state(first.sim));
    expect(second.events.length).toBe(first.events.length);
  }, 60_000);
});
