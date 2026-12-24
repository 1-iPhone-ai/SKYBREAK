/**
 * Bot AI entry point. Bots play through ActorCommand like anyone else: they see
 * and hear (perception.ts), score goals (goals/), and drive a body with a
 * limited turn rate and imperfect aim.
 */
import { clone } from '../shared/math';
import { Rng } from '../shared/rng';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import type { ActorCommand } from '../sim/types';
import { Bot } from './bot';
import type { Arena, Frame } from './frame';
import { dealDrops } from './goals/airborne';
import { SKILLS } from './profile';
import type { BotController, BotDebug, BotOptions } from './types';

export type { BotController, BotDebug, BotOptions } from './types';

/** Stats cover this many ticks (one second). */
const WINDOW = 60;

/** Wall clock for `stats()` only; behaviour never reads it. */
const clock = (): number => (globalThis as { performance?: { now(): number } }).performance?.now() ?? 0;

interface Sample {
  ms: number;
  queries: number;
  pathMs: number;
}

function arenaOf(sim: Sim, options: BotOptions): Arena | null {
  if (options.style !== 'duel') return null;
  if (options.arena) return options.arena;
  const { playerSpawn, botSpawn, radius } = sim.map.drill;
  return { x: (playerSpawn.x + botSpawn.x) / 2, z: (playerSpawn.z + botSpawn.z) / 2, radius };
}

export function createBots(sim: Sim, options: BotOptions): BotController {
  const root = new Rng(options.seed);
  const skill = SKILLS[options.difficulty];
  // Labelled by who it is for: two controllers sharing a seed must not deal the same spots.
  const drops = dealDrops(sim, options.botIds.length, root.fork(`drops-${options.botIds.join()}`));
  const bots = options.botIds.map((id, i) => new Bot(sim, id, skill, root.fork(`bot-${id}`), drops[i]!));
  const byId = new Map(bots.map((b) => [b.id, b]));
  const arena = arenaOf(sim, options);
  /** Route searches allowed per tick. */
  const budget = Math.max(1, Math.ceil(bots.length / 40));
  const samples: Sample[] = [];
  let pending = 0;

  return {
    commands(out: (ActorCommand | null)[]): void {
      const started = clock();
      const nav = sim.nav.stats;
      const queries = nav.queries;
      const pathMs = nav.ms;
      const frame: Frame = { sim, tick: sim.tick, time: sim.match.time, arena, paths: budget };
      // Take turns at being first, so none always gets the route search.
      for (let i = 0; i < bots.length; i++) {
        const bot = bots[(i + sim.tick) % bots.length]!;
        out[bot.id] = bot.update(frame);
      }
      samples.push({ ms: pending + clock() - started, queries: nav.queries - queries, pathMs: nav.ms - pathMs });
      if (samples.length > WINDOW) samples.shift();
      pending = 0;
    },

    observe(events: GameEvent[]): void {
      const started = clock();
      if (events.length > 0) for (const bot of bots) bot.observe(events, sim.match.time);
      pending += clock() - started;
    },

    debug(actorId: number): BotDebug | null {
      const bot = byId.get(actorId);
      if (!bot) return null;
      const time = sim.match.time;
      return {
        goal: bot.goal.name,
        reason: bot.goal.reason,
        threats: [...bot.senses.contacts.values()].map((c) => ({
          pos: clone(c.pos),
          age: time - c.updatedAt,
          uncertainty: bot.senses.uncertainty(c, time),
          visible: c.visible,
          actorId: c.id,
        })),
        path: bot.travel.path,
        aimAt: bot.aimAt ? clone(bot.aimAt) : null,
      };
    },

    stats() {
      const total = samples.reduce(
        (sum, s) => ({ ms: sum.ms + s.ms, queries: sum.queries + s.queries, pathMs: sum.pathMs + s.pathMs }),
        { ms: 0, queries: 0, pathMs: 0 },
      );
      return { thinkMs: samples.length > 0 ? total.ms / samples.length : 0, pathQueries: total.queries, pathMs: total.pathMs };
    },
  };
}
