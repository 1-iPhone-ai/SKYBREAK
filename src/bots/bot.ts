/**
 * One bot: it looks and listens, scores its goals when it thinks, and acts on
 * the best one every tick.
 */
import { clone, dist, distXZ, type Vec3 } from '../shared/math';
import type { Rng } from '../shared/rng';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import type { Actor, ActorCommand } from '../sim/types';
import { drive } from './body';
import { Construction } from './construct';
import { newIntent, type Engage, type Frame, type Intent } from './frame';
import { DropGoal, EvadeGoal } from './goals/airborne';
import { AvoidGoal, FightGoal, HealGoal, HuntGoal } from './goals/combat';
import type { Goal } from './goals/goal';
import { LootGoal } from './goals/loot';
import { RoamGoal, StormGoal } from './goals/rotate';
import { TowerGoal } from './goals/towers';
import { Senses, type Contact } from './perception';
import { rollPersonality, type Personality, type Skill } from './profile';
import { Trigger } from './arms';
import { Travel } from './travel';
import { View } from './view';

/** When a contact last showed itself, by being seen or by hitting. */
export const lastThreat = (c: Contact): number => Math.max(c.seenAt, c.hurtMeAt);

/** Ticks between looks: often while something is going on. */
const LOOK_ALERT = 3;
const LOOK_CALM = 10;
/** The goal in hand keeps this much of an edge, so plans do not flicker. */
const COMMITMENT = 6;

export class Bot {
  readonly personality: Personality;
  readonly senses: Senses;
  readonly travel = new Travel();
  readonly view = new View();
  readonly trigger = new Trigger();
  readonly builder = new Construction();
  /** The enemy currently being dealt with, if any is in sight. */
  target: Contact | null = null;
  /** Where the crosshair is meant to be (developer view). */
  aimAt: Vec3 | null = null;
  /** Where a glide off a tower is headed, when the bot rode up for that. */
  glideTo: Vec3 | null = null;
  private readonly goals: Goal[];
  readonly roam = new RoamGoal();
  goal: Goal = this.roam;
  private nextThink = 0;
  private noticed = '';
  private last: Vec3 | null = null;
  private wasAlive = true;

  constructor(
    readonly sim: Sim,
    readonly id: number,
    readonly skill: Skill,
    readonly rng: Rng,
    /** Landing spots already spoken for: shared, as wingsuits are there for all to see. */
    readonly claims: Vec3[],
  ) {
    this.personality = rollPersonality(rng);
    this.senses = new Senses(sim, id, skill, rng.fork('senses'), 10 + this.personality.patience * 15);
    this.goals = [
      new DropGoal(),
      new EvadeGoal(),
      new StormGoal(),
      new HealGoal(),
      new FightGoal(),
      new AvoidGoal(),
      new HuntGoal(),
      new LootGoal(),
      new TowerGoal(),
      this.roam,
    ];
  }

  get actor(): Actor {
    return this.sim.actor(this.id);
  }

  /** The enemy in sight, or else the one most recently seen (or felt) within `maxAge` seconds. */
  foe(time: number, maxAge = 4): Contact | null {
    if (this.target) return this.target;
    let best: Contact | null = null;
    for (const c of this.senses.contacts.values()) {
      if (c.knownAt > time || time - lastThreat(c) > maxAge) continue;
      if (!best || lastThreat(c) > lastThreat(best)) best = c;
    }
    return best;
  }

  /** The target, if the goal wants to shoot at enemies like it. */
  engaged(frame: Frame, engage: Engage): Contact | null {
    const t = this.target;
    if (!t || engage === 'none') return null;
    if (engage === 'close' && dist(this.actor.pos, t.pos) > 12 && frame.time - t.hurtMeAt > 3) return null;
    return t;
  }

  update(frame: Frame): ActorCommand | null {
    const actor = this.actor;
    if (!actor.alive) {
      this.wasAlive = false;
      return null;
    }
    // A respawn or a teleport (practice and drill resets) starts afresh.
    const jumped = this.last && actor.move !== 'transport' && distXZ(actor.pos, this.last) > 12;
    if (!this.wasAlive || jumped) this.reset();
    this.wasAlive = true;
    this.last = clone(actor.pos);

    const { time, tick } = frame;
    const period = this.senses.alert ? LOOK_ALERT : LOOK_CALM;
    if ((tick + this.id) % period === 0) {
      this.senses.look(time);
      this.target = this.choose(time);
    } else if (this.target && !this.senses.contacts.has(this.target.id)) {
      this.target = null;
    }

    const noticed = `${this.target?.id}|${this.senses.hurtAt}|${actor.grounded && actor.move !== 'ground'}|${this.sim.storm?.state.stage}`;
    if (time >= this.nextThink || noticed !== this.noticed) {
      this.noticed = noticed;
      this.think(frame);
    }

    const intent: Intent = newIntent();
    this.goal.act(this, frame, intent);
    const delay = actor.mode === 'edit' ? this.skill.editDelay : this.skill.buildDelay;
    this.builder.step(this.sim, actor, intent, time, delay);
    return drive(this, frame, intent);
  }

  observe(events: readonly GameEvent[], time: number): void {
    if (this.actor.alive) this.senses.hear(events, time);
  }

  private choose(time: number): Contact | null {
    const me = this.actor;
    let best: Contact | null = null;
    let bestScore = -Infinity;
    for (const c of this.senses.contacts.values()) {
      if (!c.visible || c.knownAt > time) continue;
      let score = -dist(me.pos, c.pos) / 12 + Math.min(2, c.dealt / 60);
      if (time - c.hurtMeAt < 3) score += 3;
      if (c.id === this.target?.id) score += 1.5;
      if (score > bestScore) {
        best = c;
        bestScore = score;
      }
    }
    return best;
  }

  private think(frame: Frame): void {
    const calm = this.senses.contacts.size === 0;
    this.nextThink = frame.time + this.skill.planInterval * (calm ? 1.6 : 1) * this.rng.float(0.85, 1.15);
    this.senses.forget(frame.time);
    let best: Goal = this.roam;
    let bestScore = 0;
    for (const goal of this.goals) {
      let score = goal.score(this, frame);
      if (goal === this.goal && score > 0) score += COMMITMENT;
      if (score > bestScore) {
        best = goal;
        bestScore = score;
      }
    }
    this.goal = best;
  }

  private reset(): void {
    this.senses.reset();
    this.travel.clear();
    this.builder.cancel();
    this.target = null;
    this.goal = this.roam;
    this.nextThink = 0;
  }
}
