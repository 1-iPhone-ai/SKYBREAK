/**
 * Seeded all-bot matches, headless: outcomes, pacing per match and per player,
 * eliminations by cause, survivors by storm phase, stuck bots, towers and
 * building, and tick times. Exits non-zero if any match stalls, times out or
 * throws. Results also go to artifacts/matches-<ruleset>.json.
 *
 *   npm run matches                                    10 seeds in each ruleset, 16 bots
 *   npm run matches -- --ruleset zero --seeds 3,7
 *   npm run matches -- --matches 20 --population 32 --difficulty hard
 *   npm run matches -- --ruleset build --seed 4 --log  replay one seed with its key events
 *   npm run matches -- --perf                          tick times at 16, 32, 64 and 100
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus, loadavg } from 'node:os';
import { parseArgs } from 'node:util';
import { createBots, type BotController } from '../src/bots';
import { buildIsland } from '../src/map/island';
import { createLateFight, createSolo, type ModeController } from '../src/modes';
import { distXZ, type Vec3 } from '../src/shared/math';
import type { GameEvent } from '../src/sim/events';
import { stormDuration } from '../src/sim/match/storm';
import { SIM_HZ, WEAPONS } from '../src/sim/tuning';
import type { Actor, ActorCommand, Difficulty, MoveState, Ruleset } from '../src/sim/types';

/** A match still running this long after the last circle closed has failed. */
const TIME_LIMIT = stormDuration() + 90;
/** "Contact": damage to or from another player, or an enemy in view, this recently. */
const CONTACT_WINDOW = 8;
/** Stuck: within this radius for this long on foot, neither in contact nor healing. */
const STUCK_RADIUS = 3;
const STUCK_AFTER = 20;

/** Movement states of someone who has not yet come down from the drop. */
const ALOFT: MoveState[] = ['transport', 'freefall', 'glide', 'air'];

const map = buildIsland();

interface PlayerRecord {
  id: number;
  name: string;
  placement: number;
  landedAt: number | null;
  /** Seconds from landing to the first weapon. */
  firstWeapon: number | null;
  firstFight: number | null;
  diedAt: number | null;
  cause: string | null;
  killer: string | null;
  distance: number | null;
  phase: string | null;
  /** Without a loaded or loadable gun when eliminated. */
  unarmed: boolean;
  goalAtDeath: string | null;
  /** Seconds on the ground out of contact, and the longest single stretch. */
  quiet: number;
  longestQuiet: number;
  kills: number;
  damage: number;
}

interface Stuck {
  player: string;
  from: number;
  seconds: number;
  /** Share of those ticks spent trying to move: high means wedged, low means holding still. */
  pushing: number;
  goal: string;
  reason: string;
  at: string;
}

interface MatchRecord {
  seed: number;
  duration: number;
  winner: string | null;
  draw: boolean;
  failure: string | null;
  causes: Record<string, number>;
  survivors: { phase: string; time: number; alive: number }[];
  firstElimination: number | null;
  /** Longest time after the first landing with no damage between any two players. */
  longestSilence: number;
  towersFallen: number;
  braceHits: number;
  built: Record<string, number>;
  edits: number;
  piecesDestroyed: number;
  stuck: Stuck[];
  tickMs: { median: number; p95: number };
  players: PlayerRecord[];
}

interface Watch {
  lastContact: number;
  quietRun: number;
  armed: boolean;
  anchor: Vec3;
  anchoredAt: number;
  pushTicks: number;
  ticks: number;
  stuck: Stuck | null;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

/** The middle value, or the mean of the two middle values of an even count. */
function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}
const round = (v: number, places = 1): number => Math.round(v * 10 ** places) / 10 ** places;

const armed = (a: Actor): boolean =>
  a.inventory.slots.some((s) => s?.kind === 'weapon' && (s.mag > 0 || a.inventory.ammo[WEAPONS[s.id].ammo] > 0));

/** createSolo, with a bot in the human's seat as well. */
function lobby(ruleset: Ruleset, seed: number, population: number, difficulty: Difficulty) {
  const mode = createSolo(map, { ruleset, seed, difficulty, population });
  const { sim } = mode;
  const you = sim.actor(mode.localId);
  you.isBot = true;
  you.name = 'Seat0';
  const extra = createBots(sim, { difficulty, seed, botIds: [you.id], style: 'solo' });
  return { mode, extra };
}

/** One tick of a mode (plus an optional bot for the local seat); returns events and the time spent. */
function tick(mode: ModeController, extra: BotController | null, out: (ActorCommand | null)[]) {
  out.fill(null);
  const t0 = performance.now();
  mode.commands(out);
  extra?.commands(out);
  const t1 = performance.now();
  mode.sim.step(out);
  const t2 = performance.now();
  const events = mode.sim.takeEvents();
  mode.afterStep(events);
  extra?.observe(events);
  const t3 = performance.now();
  return { events, botMs: t1 - t0 + (t3 - t2), simMs: t2 - t1 };
}

function playMatch(ruleset: Ruleset, seed: number, population: number, difficulty: Difficulty, log: boolean): MatchRecord {
  const { mode, extra } = lobby(ruleset, seed, population, difficulty);
  const { sim } = mode;
  const debug = (id: number) => (id === mode.localId ? extra.debug(id) : mode.botDebug(id));
  const name = (id: number | null) => (id === null ? null : sim.actor(id).name);
  const stage = () => `${sim.storm!.state.stage}${sim.storm!.state.cycle || ''}`;
  const say = (text: string) => {
    if (log) console.log(`  ${sim.match.time.toFixed(1).padStart(6)} s  ${text}`);
  };

  const players: PlayerRecord[] = sim.actors.map((a) => ({
    id: a.id,
    name: a.name,
    placement: 0,
    landedAt: null,
    firstWeapon: null,
    firstFight: null,
    diedAt: null,
    cause: null,
    killer: null,
    distance: null,
    phase: null,
    unarmed: false,
    goalAtDeath: null,
    quiet: 0,
    longestQuiet: 0,
    kills: 0,
    damage: 0,
  }));
  const watches: Watch[] = sim.actors.map((a) => ({
    lastContact: -Infinity,
    quietRun: 0,
    armed: false,
    anchor: { ...a.pos },
    anchoredAt: 0,
    pushTicks: 0,
    ticks: 0,
    stuck: null,
  }));
  const record: MatchRecord = {
    seed,
    duration: 0,
    winner: null,
    draw: false,
    failure: null,
    causes: {},
    survivors: [],
    firstElimination: null,
    longestSilence: 0,
    towersFallen: 0,
    braceHits: 0,
    built: {},
    edits: 0,
    piecesDestroyed: 0,
    stuck: [],
    tickMs: { median: 0, p95: 0 },
    players,
  };
  let lastDamage = Infinity;
  const times: number[] = [];
  const out: (ActorCommand | null)[] = sim.actors.map(() => null);

  const handle = (e: GameEvent) => {
    const now = sim.match.time;
    switch (e.type) {
      case 'hit':
        if (e.attacker !== null && e.attacker !== e.actor) {
          watches[e.actor]!.lastContact = now;
          watches[e.attacker]!.lastContact = now;
          record.longestSilence = Math.max(record.longestSilence, now - lastDamage);
          lastDamage = now;
        }
        break;
      case 'eliminated': {
        const p = players[e.actor]!;
        const victim = sim.actor(e.actor);
        p.diedAt = now;
        p.cause = e.cause === 'weapon' ? e.weapon! : e.cause;
        p.killer = name(e.by);
        p.distance = e.by === null ? null : Math.round(distXZ(sim.actor(e.by).pos, victim.pos));
        p.phase = stage();
        p.unarmed = !watches[e.actor]!.armed;
        const d = debug(e.actor);
        p.goalAtDeath = d ? `${d.goal}: ${d.reason}` : null;
        record.causes[p.cause] = (record.causes[p.cause] ?? 0) + 1;
        record.firstElimination ??= now;
        say(
          `${p.name} out (${p.cause}${p.killer ? ` by ${p.killer}, ${p.distance} m` : ''}), ${p.unarmed ? 'unarmed, ' : ''}` +
            `${sim.match.aliveCount} left, was ${p.goalAtDeath}`,
        );
        break;
      }
      case 'pickup':
        if (e.content.kind === 'weapon' && players[e.actor]!.firstWeapon === null) {
          say(`${players[e.actor]!.name} takes a ${e.content.id}`);
          players[e.actor]!.firstWeapon = now - (players[e.actor]!.landedAt ?? now);
        }
        break;
      case 'stormPhase':
        record.survivors.push({ phase: stage(), time: round(now), alive: sim.match.aliveCount });
        say(`storm ${stage()}, ${sim.match.aliveCount} alive, radius ${sim.storm!.state.radius.toFixed(0)} m`);
        break;
      case 'build':
        record.built[e.piece] = (record.built[e.piece] ?? 0) + 1;
        break;
      case 'edit':
        record.edits++;
        break;
      case 'pieceDestroyed':
        if (e.by !== null) record.piecesDestroyed++;
        break;
      case 'braceHit':
        record.braceHits++;
        break;
      case 'towerWarning':
        say(`tower ${e.tower} brace broken by ${name(e.by)}`);
        break;
      case 'towerFallen':
        record.towersFallen++;
        say(`tower ${e.tower} down`);
        break;
    }
  };

  /** Once a second: who is out of contact, and who has stopped getting anywhere. */
  const sample = () => {
    const now = sim.match.time;
    for (const a of sim.alive()) {
      const w = watches[a.id]!;
      const p = players[a.id]!;
      const afoot = p.landedAt !== null && a.move !== 'glide' && a.move !== 'freefall';
      const d = debug(a.id);
      if (d?.threats.some((t) => t.visible)) w.lastContact = now;
      const contact = now - w.lastContact <= CONTACT_WINDOW;
      if (afoot && !contact) {
        p.quiet++;
        p.longestQuiet = Math.max(p.longestQuiet, ++w.quietRun);
      } else {
        w.quietRun = 0;
      }
      if (!afoot || contact || a.use !== null || distXZ(a.pos, w.anchor) > STUCK_RADIUS) {
        w.anchor = { ...a.pos };
        w.anchoredAt = now;
        w.pushTicks = 0;
        w.ticks = 0;
        w.stuck = null;
      } else if (now - w.anchoredAt >= STUCK_AFTER) {
        if (!w.stuck) {
          w.stuck = {
            player: p.name,
            from: round(w.anchoredAt),
            seconds: 0,
            pushing: 0,
            goal: d?.goal ?? '?',
            reason: d?.reason ?? '?',
            at: `${a.pos.x.toFixed(1)},${a.pos.y.toFixed(1)},${a.pos.z.toFixed(1)}`,
          };
          record.stuck.push(w.stuck);
          say(`${p.name} has barely moved for ${STUCK_AFTER} s at ${w.stuck.at}: ${w.stuck.goal}: ${w.stuck.reason}`);
        }
        w.stuck.seconds = Math.round(now - w.anchoredAt);
        w.stuck.pushing = round(w.pushTicks / Math.max(1, w.ticks), 2);
      }
    }
  };

  while (sim.match.phase !== 'ended' && sim.match.time < TIME_LIMIT) {
    for (const a of sim.actors) if (a.alive) watches[a.id]!.armed = armed(a);
    const step = tick(mode, extra, out);
    times.push(step.botMs + step.simMs);
    for (const e of step.events) handle(e);
    for (const a of sim.actors) {
      if (!a.alive) continue;
      // Down on land or in the water, however the drop ended.
      const p = players[a.id]!;
      if (p.landedAt === null && !ALOFT.includes(a.move)) {
        p.landedAt = sim.match.time;
        lastDamage = Math.min(lastDamage, sim.match.time);
        say(`${p.name} is down at ${a.pos.x.toFixed(0)},${a.pos.z.toFixed(0)}`);
      }
      const c = out[a.id];
      const w = watches[a.id]!;
      w.ticks++;
      if (c && Math.hypot(c.moveX, c.moveY) > 0.5) w.pushTicks++;
    }
    if (sim.tick % SIM_HZ === 0) sample();
  }

  record.duration = round(sim.match.time);
  record.winner = name(sim.match.winner);
  record.draw = sim.match.draw;
  if (sim.match.stalled) record.failure = 'stalled';
  else if (sim.match.phase !== 'ended') record.failure = `not over after ${Math.round(TIME_LIMIT)} s`;
  record.longestSilence = round(record.longestSilence);
  record.tickMs = { median: round(median(times), 2), p95: round(percentile(times, 0.95), 2) };
  for (const a of sim.actors) {
    const p = players[a.id]!;
    p.placement = a.stats.placement;
    p.firstFight = a.stats.firstFightTime < 0 ? null : round(a.stats.firstFightTime);
    p.kills = a.stats.eliminations;
    p.damage = Math.round(a.stats.damageDealt);
    if (p.firstWeapon !== null) p.firstWeapon = round(p.firstWeapon);
    if (p.landedAt !== null) p.landedAt = round(p.landedAt);
    if (p.diedAt !== null) p.diedAt = round(p.diedAt);
  }
  say(record.draw ? 'draw' : `${record.winner} wins`);
  return record;
}

// ---------------------------------------------------------------------------
// Reporting
// ---------------------------------------------------------------------------

function table(head: string[], rows: (string | number | null)[][]): string {
  const cells = [head, ...rows.map((r) => r.map((v) => (v === null ? '-' : String(v))))];
  const width = head.map((_, i) => Math.max(...cells.map((r) => r[i]!.length)));
  return cells.map((r) => r.map((v, i) => v.padEnd(width[i]!)).join('  ').trimEnd()).join('\n');
}

const clockTime = (s: number): string => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const tally = (counts: Record<string, number>): string =>
  Object.entries(counts)
    .sort((a, b) => b[1] - a[1])
    .map(([k, v]) => `${k} ${v}`)
    .join(', ');

function playerTable(m: MatchRecord): string {
  const rows = [...m.players]
    .sort((a, b) => a.placement - b.placement)
    .map((p) => [
      p.placement,
      p.name,
      p.diedAt,
      p.cause,
      p.killer,
      p.distance,
      p.phase,
      p.firstWeapon,
      p.firstFight,
      p.quiet,
      p.longestQuiet,
      p.kills,
      p.damage,
      p.unarmed ? 'unarmed' : '',
    ]);
  const head = ['#', 'name', 'out at', 'cause', 'by', 'm', 'phase', 'gun after', 'fight at', 'quiet', 'longest', 'kills', 'damage', ''];
  return table(head, rows);
}

function matchRow(m: MatchRecord): (string | number | null)[] {
  const all = Object.values(m.causes).reduce((a, b) => a + b, 0);
  const at = (phase: string) => m.survivors.find((s) => s.phase === phase)?.alive ?? null;
  return [
    m.seed,
    m.failure ?? (m.draw ? 'draw' : m.winner),
    clockTime(m.duration),
    m.firstElimination === null ? null : Math.round(m.firstElimination),
    ['warn1', 'warn2', 'warn3', 'warn4', 'final5'].map((p) => at(p) ?? '.').join('/'),
    `${m.causes['storm'] ?? 0}/${all}`,
    m.players.filter((p) => p.unarmed).length,
    Math.round(median(m.players.map((p) => p.firstWeapon ?? Infinity).filter(Number.isFinite))),
    Math.round(m.longestSilence),
    m.stuck.length,
    m.towersFallen,
    Object.values(m.built).reduce((a, b) => a + b, 0),
    m.edits,
    `${m.tickMs.median}/${m.tickMs.p95}`,
  ];
}

const MATCH_HEAD = [
  'seed', 'result', 'time', '1st out', 'alive w1/w2/w3/w4/final', 'storm', 'unarmed', 'gun s', 'silence', 'stuck', 'towers', 'built', 'edits', 'ms med/p95',
];

function summary(ruleset: Ruleset, matches: MatchRecord[]): string {
  const done = matches.filter((m) => !m.failure);
  const players = done.flatMap((m) => m.players);
  const causes: Record<string, number> = {};
  for (const m of done) for (const [k, v] of Object.entries(m.causes)) causes[k] = (causes[k] ?? 0) + v;
  const durations = done.map((m) => m.duration);
  const gun = players.map((p) => p.firstWeapon).filter((v): v is number => v !== null);
  const fight = players.map((p) => p.firstFight).filter((v): v is number => v !== null);
  const phases = ['warn1', 'close1', 'warn2', 'close2', 'warn3', 'close3', 'warn4', 'close4', 'final5', 'closed5'];
  const survivors = phases
    .map((phase) => {
      const counts = done.flatMap((m) => m.survivors.filter((s) => s.phase === phase).map((s) => s.alive));
      return counts.length === 0 ? null : `${phase} ${median(counts)} (${counts.length})`;
    })
    .filter((v) => v !== null);
  /** Each player's share of their time on the island spent out of contact. */
  const quietShares = done.flatMap((m) =>
    m.players.filter((p) => p.landedAt !== null).map((p) => p.quiet / Math.max(1, (p.diedAt ?? m.duration) - p.landedAt!)),
  );
  const lines = [
    `${ruleset}: ${done.length}/${matches.length} matches resolved, ${done.filter((m) => m.draw).length} draws`,
    `  duration     min ${clockTime(Math.min(...durations))}  median ${clockTime(median(durations))}  max ${clockTime(Math.max(...durations))}` +
      `  (6-9 min: ${durations.filter((d) => d >= 360 && d <= 540).length}/${done.length})`,
    `  eliminations ${tally(causes)}`,
    `  unarmed      ${players.filter((p) => p.unarmed).length}/${players.filter((p) => p.diedAt !== null).length} eliminations`,
    `  first gun    median ${round(median(gun))} s after landing, p90 ${round(percentile(gun, 0.9))} s, max ${round(Math.max(...gun))} s, never ${players.length - gun.length}`,
    `  first fight  median ${round(median(fight))} s, p10 ${round(percentile(fight, 0.1))} s`,
    `  quiet share  median ${Math.round(median(quietShares) * 100)}%, p90 ${Math.round(percentile(quietShares, 0.9) * 100)}%` +
      `; longest stretch per player median ${round(median(players.map((p) => p.longestQuiet)))} s, max ${Math.max(...players.map((p) => p.longestQuiet))} s`,
    `  silence      longest per match median ${Math.round(median(done.map((m) => m.longestSilence)))} s, max ${Math.round(Math.max(...done.map((m) => m.longestSilence)))} s`,
    `  alive at     ${survivors.join(', ')}  (median over matches that got there)`,
    `  stuck        ${done.reduce((n, m) => n + m.stuck.length, 0)} episodes (${done.reduce((n, m) => n + m.stuck.filter((s) => s.pushing > 0.5).length, 0)} while trying to move)`,
    `  towers       ${done.reduce((n, m) => n + m.towersFallen, 0)} felled, in ${done.filter((m) => m.towersFallen > 0).length}/${done.length} matches; ${done.reduce((n, m) => n + m.braceHits, 0)} brace hits`,
    `  building     ${tally(done.reduce<Record<string, number>>((sum, m) => (Object.entries(m.built).forEach(([k, v]) => (sum[k] = (sum[k] ?? 0) + v)), sum), {})) || 'none'}; ` +
      `${done.reduce((n, m) => n + m.edits, 0)} edits, ${done.reduce((n, m) => n + m.piecesDestroyed, 0)} pieces shot out`,
  ];
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// Tick times
// ---------------------------------------------------------------------------

/** Times every tick of `seconds` of play, from tick `from` on. */
function time(mode: ModeController, extra: BotController | null, seconds: number) {
  // Building the navigation grid is a one-off loading cost, not part of a tick.
  mode.sim.nav.refresh();
  const out: (ActorCommand | null)[] = mode.sim.actors.map(() => null);
  const sim: number[] = [];
  const bots: number[] = [];
  for (let i = 0; i < seconds * SIM_HZ && mode.sim.match.phase !== 'ended'; i++) {
    const step = tick(mode, extra, out);
    sim.push(step.simMs);
    bots.push(step.botMs);
  }
  const total = sim.map((v, i) => v + bots[i]!);
  const pair = (v: number[]) => `${median(v).toFixed(2)}/${percentile(v, 0.95).toFixed(2)}`;
  return [pair(total), pair(sim), pair(bots), Math.max(...total).toFixed(0), mode.sim.match.aliveCount, mode.sim.build.pieces.size];
}

function perf(seed: number, ruleset: Ruleset, difficulty: Difficulty): void {
  const probe = createLateFight(map, { ruleset, seed, difficulty }).sim;
  const t0 = performance.now();
  probe.nav.refresh();
  const grid = Math.round(performance.now() - t0);
  console.log(
    `Headless Node ${process.version} on ${cpus().length} x ${cpus()[0]!.model}, load ${loadavg()[0]!.toFixed(1)}; seed ${seed}, ${ruleset}; ` +
      `navigation grid ${grid} ms once; ms per 60 Hz tick (median/p95).`,
  );
  const rows: (string | number)[][] = [];
  for (const population of [16, 32, 64, 100]) {
    const { mode, extra } = lobby(ruleset, seed, population, difficulty);
    rows.push(['match, first 150 s', population, ...time(mode, extra, 150)]);
    // The crowded late fight of modes/bench.ts: walls up, both towers falling at 2 s.
    rows.push(['late fight, 30 s', population, ...time(createLateFight(map, { ruleset, seed, difficulty, population }), null, 30)]);
  }
  console.log(table(['scenario', 'players', 'total', 'sim', 'bots', 'max', 'alive after', 'pieces after'], rows));
}

// ---------------------------------------------------------------------------

const { values: args } = parseArgs({
  options: {
    ruleset: { type: 'string', default: 'both' },
    matches: { type: 'string', default: '10' },
    seeds: { type: 'string' },
    seed: { type: 'string' },
    population: { type: 'string', default: '16' },
    difficulty: { type: 'string', default: 'normal' },
    log: { type: 'boolean', default: false },
    perf: { type: 'boolean', default: false },
  },
});
const rulesets: Ruleset[] = args.ruleset === 'both' ? ['build', 'zero'] : [args.ruleset as Ruleset];
const difficulty = args.difficulty as Difficulty;
const population = Number(args.population);
const seeds = args.seed
  ? [Number(args.seed)]
  : args.seeds
    ? args.seeds.split(',').map(Number)
    : Array.from({ length: Number(args.matches) }, (_, i) => i + 1);

if (args.perf) {
  for (const ruleset of rulesets) perf(seeds[0]!, ruleset, difficulty);
  process.exit(0);
}

let failures = 0;
for (const ruleset of rulesets) {
  const records: MatchRecord[] = [];
  for (const seed of seeds) {
    if (args.log) console.log(`\n${ruleset} seed ${seed}`);
    try {
      records.push(playMatch(ruleset, seed, population, difficulty, args.log));
    } catch (error) {
      console.error(`${ruleset} seed ${seed} crashed:`, error);
      failures++;
      continue;
    }
    const m = records.at(-1)!;
    console.log(`\n${ruleset} seed ${seed}: ${m.failure ?? (m.draw ? 'draw' : `${m.winner} wins`)} at ${clockTime(m.duration)}; ${tally(m.causes)}`);
    console.log(playerTable(m));
    for (const s of m.stuck) console.log(`  stuck: ${s.player} from ${s.from} s for ${s.seconds} s at ${s.at}, trying to move ${Math.round(s.pushing * 100)}% (${s.goal}: ${s.reason})`);
  }
  failures += records.filter((m) => m.failure).length;
  console.log(`\n${table(MATCH_HEAD, records.map(matchRow))}`);
  if (records.some((m) => !m.failure)) console.log(`\n${summary(ruleset, records)}`);
  mkdirSync('artifacts', { recursive: true });
  writeFileSync(`artifacts/matches-${ruleset}.json`, `${JSON.stringify({ ruleset, population, difficulty, matches: records }, null, 1)}\n`);
}
if (failures > 0) console.error(`\n${failures} match(es) stalled, timed out or crashed.`);
process.exit(failures > 0 ? 1 : 0);
