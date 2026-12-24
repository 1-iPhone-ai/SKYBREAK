/** Bot AI: what bots may know, how fast they act, and whole headless matches. */
import { describe, expect, it } from 'vitest';
import { createBots, type BotController, type BotOptions } from '../src/bots';
import { SKILLS } from '../src/bots/profile';
import { buildIsland } from '../src/map/island';
import { distXZ, v3, wrapAngle } from '../src/shared/math';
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
});

describe('motor limits', () => {
  it('reacts after a delay that depends on difficulty and turns at a limited rate', () => {
    const engage = (difficulty: BotOptions['difficulty']) => {
      const sim = makeSim({ count: 2 });
      const me = sim.actor(0);
      sim.placeActor(me, v3(0, 0, 0), 0);
      // 55 degrees to the right: in view, but needing a turn.
      sim.placeActor(sim.actor(1), v3(6.5, 0, -4.6), 0);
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

describe('solo matches', () => {
  it('lands, loots and fights over the looting window, and builds only in Build', () => {
    const { sim, ai, events, buildCommands } = match('build', STORM.lootTime);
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

  it('replays identically from the same seed', () => {
    const first = match('build', 60, 9);
    const second = match('build', 60, 9);
    expect(state(second.sim)).toEqual(state(first.sim));
    expect(second.events.length).toBe(first.events.length);
  }, 60_000);
});
