/**
 * The authoritative match simulation. Deterministic for a given map, options and
 * command sequence; runs identically in the browser and headless in Node.
 */
import type { MapData } from '../map/types';
import { clamp, clone, copy, v3, wrapAngle, type Vec3 } from '../shared/math';
import { Rng } from '../shared/rng';
import { createActor } from './actor';
import { BuildSystem, stepBuild } from './build/build';
import { applyDamageRequest, type DamageRequest, type Elimination } from './combat/damage';
import { dropOnElimination, stepInventory } from './combat/inventory';
import { stepCombat } from './combat/weapons';
import { Environment } from './env/environment';
import type { GameEvent } from './events';
import { LootStore, spawnMapLoot } from './loot/loot';
import { stepFlight, createFlight } from './match/flight';
import { StormController } from './match/storm';
import { stepMovement } from './movement/controller';
import { NavGrid } from './nav/nav';
import { SIM_DT } from './tuning';
import { idleCommand, type Actor, type ActorCommand, type FlightState, type GameModeKind, type MatchState, type Ruleset } from './types';
import type { Collider } from './world/collider';
import { World } from './world/world';

export interface PlayerSpec {
  name: string;
  isBot: boolean;
  variant: number;
}

export interface SimOptions {
  map: MapData;
  ruleset: Ruleset;
  seed: number;
  mode: GameModeKind;
  players: PlayerSpec[];
  storm: boolean;
  /** Start everyone aboard the drop ship. */
  drop: boolean;
  /** Spawn map loot and caches. */
  loot: boolean;
  /** Practice only: placing pieces never consumes salvage. */
  unlimitedSalvage?: boolean;
}

/** A match that has not resolved by this time is treated as a failure. */
export const STALL_LIMIT = 15 * 60;

export class Sim {
  readonly options: SimOptions;
  readonly map: MapData;
  readonly ruleset: Ruleset;
  readonly world: World;
  /** Independent random streams so one system's choices do not perturb another's. */
  readonly rng: { loot: Rng; storm: Rng; flight: Rng; combat: Rng; misc: Rng };
  readonly actors: Actor[] = [];
  readonly loot = new LootStore();
  readonly env: Environment;
  readonly build: BuildSystem;
  readonly storm: StormController | null;
  flight: FlightState | null = null;
  readonly match: MatchState = { phase: 'active', time: 0, winner: null, draw: false, aliveCount: 0, stalled: false };
  tick = 0;
  private events: GameEvent[] = [];
  private readonly damageQueue: DamageRequest[] = [];
  private navGrid: NavGrid | null = null;

  constructor(options: SimOptions) {
    this.options = options;
    this.map = options.map;
    this.ruleset = options.ruleset;
    this.world = new World(options.map.terrain, options.map.waterLevel);
    const root = new Rng(options.seed);
    this.rng = {
      loot: root.fork('loot'),
      storm: root.fork('storm'),
      flight: root.fork('flight'),
      combat: root.fork('combat'),
      misc: root.fork('misc'),
    };
    for (const def of options.map.colliders) this.world.add(def, { kind: 'static', id: 0 });
    this.env = new Environment(this);
    this.build = new BuildSystem(this);
    options.players.forEach((p, id) => {
      this.actors.push(createActor(id, p, options.ruleset));
    });
    this.match.aliveCount = this.actors.length;
    if (options.loot) spawnMapLoot(this);
    if (options.drop) this.flight = createFlight(this);
    this.storm = options.storm ? new StormController(this) : null;
  }

  /** Navigation is built on first use (bots, storm validation). */
  get nav(): NavGrid {
    return (this.navGrid ??= new NavGrid(this));
  }

  actor(id: number): Actor {
    const a = this.actors[id];
    if (!a) throw new Error(`no actor ${id}`);
    return a;
  }

  alive(): Actor[] {
    return this.actors.filter((a) => a.alive);
  }

  /** Places an actor on foot (practice, drill, resets). */
  placeActor(a: Actor, pos: Vec3, yaw: number): void {
    copy(a.pos, pos);
    copy(a.prevPos, pos);
    copy(a.spawn, pos);
    a.vel = v3();
    a.yaw = yaw;
    a.pitch = 0;
    a.stepLag = 0;
    a.move = 'ground';
    a.grounded = true;
    a.autoDeploy = false;
  }

  emit(e: GameEvent): void {
    this.events.push(e);
  }

  /** Returns and clears the events produced since the last call. */
  takeEvents(): GameEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  queueDamage(req: DamageRequest): void {
    if (this.match.phase === 'ended') return;
    this.damageQueue.push(req);
  }

  private readonly fighting = new Map<number, number>();
  /** Records that two actors exchanged damage (for pacing statistics). */
  noteCombat(a: number, b: number): void {
    this.fighting.set(a, this.match.time);
    this.fighting.set(b, this.match.time);
  }

  /** Routes structural damage from bullets or melee to pieces or the environment. */
  damageCollider(c: Collider, amount: number, by: number | null, pos: Vec3): void {
    if (this.match.phase === 'ended') return;
    if (c.owner.kind === 'piece') this.build.damage(c.owner.id, amount, by);
    else if (c.owner.kind !== 'static') this.env.damageCollider(c, amount, by, clone(pos));
  }

  /** Advances one fixed tick. `commands` is indexed by actor id. */
  step(commands: ReadonlyArray<ActorCommand | null | undefined>): void {
    if (this.match.phase === 'ended') return;
    this.tick++;
    this.match.time += SIM_DT;
    const n = this.actors.length;
    for (const a of this.actors) copy(a.prevPos, a.pos);
    if (this.flight?.active) stepFlight(this, SIM_DT);
    // Rotate the processing order so simultaneous requests are not biased to one id.
    const start = n > 0 ? this.tick % n : 0;
    for (let k = 0; k < n; k++) {
      const a = this.actors[(start + k) % n]!;
      if (!a.alive) continue;
      const cmd = commands[a.id] ?? idleCommand(a.yaw, a.pitch);
      a.yaw = wrapAngle(cmd.yaw);
      a.pitch = clamp(cmd.pitch, -1.45, 1.45);
      a.sinceDamage += SIM_DT;
      stepBuild(this, a, cmd, SIM_DT);
      stepMovement(this, a, cmd, SIM_DT);
      stepInventory(this, a, cmd, SIM_DT);
      stepCombat(this, a, cmd, SIM_DT);
      a.stats.survivalTime = this.match.time;
      if (this.match.time - (this.fighting.get(a.id) ?? -Infinity) > 1) a.stats.quietTime += SIM_DT;
    }
    this.env.step(SIM_DT);
    this.build.step(SIM_DT);
    this.storm?.step(SIM_DT);
    this.resolveDamage();
  }

  private resolveDamage(): void {
    const elims: Elimination[] = [];
    for (const req of this.damageQueue) {
      const e = applyDamageRequest(this, req);
      if (e) elims.push(e);
    }
    this.damageQueue.length = 0;
    if (elims.length > 0) {
      const aliveBefore = this.alive().length;
      for (const e of elims) {
        const v = e.victim;
        v.alive = false;
        v.mode = 'combat';
        v.edit = null;
        v.use = null;
        v.mantle = null;
        v.stats.placement = aliveBefore - elims.length + 1;
        if (e.by !== null && e.by !== v.id) this.actors[e.by]!.stats.eliminations++;
        this.emit({ type: 'eliminated', actor: v.id, by: e.by, cause: e.cause, weapon: e.weapon, pos: clone(v.pos), headshot: e.headshot });
        dropOnElimination(this, v);
      }
    }
    const alive = this.alive();
    this.match.aliveCount = alive.length;
    if (this.options.mode === 'practice') return;
    if (alive.length <= 1) this.finish(alive[0]?.id ?? null);
    else if (this.match.time > STALL_LIMIT) {
      this.match.stalled = true;
      this.finish(null);
    }
  }

  private finish(winner: number | null): void {
    this.match.phase = 'ended';
    this.match.winner = winner;
    this.match.draw = winner === null;
    if (winner !== null) this.actors[winner]!.stats.placement = 1;
    else for (const a of this.alive()) a.stats.placement = 1;
    this.emit({ type: 'matchEnd', winner, draw: winner === null });
  }
}
