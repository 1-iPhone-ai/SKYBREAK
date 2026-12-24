/** The wind towers: riding a lift to the perch, and shooting out a brace to deny it. */
import { dist, distXZ, normalize, sub, v3, type Vec3 } from '../../shared/math';
import type { TowerDef } from '../../map/types';
import { canUseHands } from '../../sim/combat/handling';
import type { Sim } from '../../sim/sim';
import type { Actor } from '../../sim/types';
import { armed, rounds, totalRounds, weapons } from '../arms';
import type { Bot } from '../bot';
import type { Frame, Intent } from '../frame';
import { eyeOf } from '../perception';
import { canStep, footing } from '../spatial';
import type { Goal } from './goal';

export const standing = (sim: Sim, id: number): boolean => sim.env.towers.some((t) => t.id === id && t.phase === 'standing');

export const perchOf = (sim: Sim, id: number): Vec3 | null => sim.env.liftInfo().find((l) => l.tower === id)?.perch ?? null;

/** The tower whose deck the actor is standing on, if any. There are no stairs down from one. */
export function deckUnder(sim: Sim, actor: Actor): TowerDef | null {
  const on = (t: TowerDef): boolean => {
    const deck = perchOf(sim, t.id);
    return deck !== null && actor.grounded && Math.abs(actor.pos.y - deck.y) < 2 && distXZ(actor.pos, deck) < 5;
  };
  return sim.map.towers.find(on) ?? null;
}

/**
 * Walk into a lift, climb to `height` in the column, then steer for `exit`.
 * With `glide` the wingsuit is opened once clear; otherwise the body lands.
 */
export function rideLift(
  bot: Bot,
  frame: Frame,
  intent: Intent,
  tower: TowerDef,
  exit: Vec3,
  height: number,
  glide: boolean,
): void {
  const actor = bot.actor;
  const up = tower.updraft;
  const toward = (x: number, z: number) => {
    const dx = x - actor.pos.x;
    const dz = z - actor.pos.z;
    const d = Math.hypot(dx, dz);
    const k = Math.min(1, d) / (d || 1);
    intent.moveX = dx * k;
    intent.moveZ = dz * k;
  };
  intent.faceMove = true;
  if (actor.inUpdraft) {
    if (actor.pos.y >= height) toward(exit.x, exit.z);
    else toward(up.x, up.z);
    return;
  }
  if (actor.grounded || actor.move === 'swim') {
    const at = v3(up.x, tower.base.y, up.z);
    const off = distXZ(actor.pos, up);
    // At the foot a brace can stand in the way; up on a deck the way in is simply off its edge.
    const barred = actor.pos.y < at.y + 2 && !canStep(frame.sim, actor.pos, up.x - actor.pos.x, up.z - actor.pos.z, off);
    // Near in plan view may still be far below, in the gorge: that needs a route too.
    if (off > 6 || actor.pos.y < at.y - 2 || barred) {
      intent.faceMove = false;
      bot.travel.go(frame, actor, intent, at, { radius: 1, sprint: true });
    } else {
      toward(up.x, up.z);
    }
    return;
  }
  toward(exit.x, exit.z);
  if (glide && actor.deployWindow > 0) intent.jump = frame.tick % 4 === 0;
}

type Plan =
  | { kind: 'perch'; tower: number; arrived: boolean; leaveAt: number; leaving: boolean; started: number }
  | { kind: 'brace'; tower: number; brace: 0 | 1; spot: Vec3 | null; started: number };

export class TowerGoal implements Goal {
  readonly name = 'tower';
  reason = '';
  private plan: Plan | null = null;
  private restUntil = 0;
  private nextChance = 0;
  /** Per tower: a chance already turned down stays turned down for a while. */
  private readonly passed = new Map<number, number>();

  score(bot: Bot, frame: Frame): number {
    const { sim, time } = frame;
    const actor = bot.actor;
    if (frame.arena) return 0;
    if (this.plan && !standing(sim, this.plan.tower)) this.plan = null;
    const deck = deckUnder(sim, actor);
    if (deck && !(this.plan?.kind === 'perch' && this.plan.tower === deck.id)) {
      // Up here without a plan for it (something else interrupted): time to go.
      this.plan = { kind: 'perch', tower: deck.id, arrived: true, leaveAt: time, leaving: true, started: time };
      this.reason = `leaving the ${deck.name} perch`;
    }
    // Once up, only a fight or a wound outranks seeing the perch through.
    if (deck) return 58;
    if (!armed(actor) || totalRounds(actor) < 12) return 0;

    // A brace that will not give way (bad angle, poor aim) is not shot at for ever.
    if (this.plan?.kind === 'brace' && time - this.plan.started > 12) {
      this.passed.set(this.plan.tower, time + 45);
      this.plan = null;
    }
    const brace = this.chance(bot, frame);
    if (brace) return brace;
    if (this.plan?.kind === 'brace') return 55;
    if (this.plan?.kind === 'perch') {
      // Near as the crow flies can be a long way round the gorge: not worth it.
      if (this.plan.arrived || time - this.plan.started < 30) return 36;
      this.plan = null;
      this.restUntil = time + 90;
    }
    if (time < this.restUntil || bot.personality.sniper < 0.4) return 0;
    if (!weapons(actor).some((w) => w.stack.id === 'longrifle')) return 0;
    for (const tower of sim.map.towers) {
      const perch = perchOf(sim, tower.id);
      if (!perch || distXZ(actor.pos, tower.updraft) > 70 || sim.storm?.isOutside(perch.x, perch.z)) continue;
      this.plan = { kind: 'perch', tower: tower.id, arrived: false, leaveAt: 0, leaving: false, started: time };
      this.reason = `climbing ${tower.name} for a sniping perch`;
      return 30 + bot.personality.sniper * 8;
    }
    return 0;
  }

  /** A rival on a tower, or under one, is sometimes worth a brace. */
  private chance(bot: Bot, frame: Frame): number {
    const { sim, time } = frame;
    const actor = bot.actor;
    if (time < this.nextChance) return 0;
    const { aggression } = bot.personality;
    for (const tower of sim.map.towers) {
      if (!standing(sim, tower.id) || distXZ(actor.pos, tower.base) > 100 || time < (this.passed.get(tower.id) ?? 0)) continue;
      for (const c of bot.senses.contacts.values()) {
        // Someone within a few steps is shot at, not the scenery, and a mast is not dropped on a guess.
        if (c.knownAt > time || c.searched || time - c.updatedAt > 5 || dist(actor.pos, c.pos) < 12) continue;
        const riding = distXZ(c.pos, tower.updraft) < 6 && c.pos.y > tower.base.y + 6;
        const perched = distXZ(c.pos, tower.base) < 9 && c.pos.y > tower.base.y + 15;
        const under = tower.falls.findIndex((f) => inside(c.pos, f.footprint));
        if (!riding && !perched && under < 0) continue;
        let brace: 0 | 1 = riding || perched ? (bot.id % 2 === 0 ? 0 : 1) : (under as 0 | 1);
        if (inside(actor.pos, tower.falls[brace].footprint)) brace = (1 - brace) as 0 | 1;
        if (this.plan?.kind !== 'brace' || this.plan.tower !== tower.id) {
          // Decided once: most let it be.
          if (!bot.rng.chance(aggression * (riding || perched ? 0.55 : 0.2))) {
            this.passed.set(tower.id, time + 45);
            break;
          }
          this.plan = { kind: 'brace', tower: tower.id, brace, spot: null, started: time };
        }
        this.reason = riding || perched ? `cutting the wind from under a rival on ${tower.name}` : `dropping ${tower.name} on a rival`;
        return 64 + aggression * 10;
      }
    }
    return 0;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const plan = this.plan;
    if (!plan) return;
    const tower = frame.sim.map.towers.find((t) => t.id === plan.tower)!;
    if (plan.kind === 'brace') this.shootBrace(bot, frame, intent, tower, plan);
    else this.perch(bot, frame, intent, tower, plan);
  }

  private shootBrace(bot: Bot, frame: Frame, intent: Intent, tower: TowerDef, plan: Plan & { kind: 'brace' }): void {
    const { sim } = frame;
    const actor = bot.actor;
    const info = sim.env.braceInfo(tower.id, plan.brace);
    if (!info) {
      this.plan = null;
      return;
    }
    if (canUseHands(actor) && canHit(sim, actor, info.pos, tower.id, plan.brace) && !inside(actor.pos, info.footprint)) {
      intent.shoot = info.pos;
      intent.crouch = true;
      return;
    }
    if (!plan.spot) plan.spot = this.vantage(bot, frame, tower, info.pos, plan.brace);
    if (!plan.spot || bot.travel.go(frame, actor, intent, plan.spot, { radius: 1.5, sprint: true }) !== 'moving') {
      if (plan.spot && distXZ(actor.pos, plan.spot) > 2) return;
      this.plan = null;
      this.nextChance = frame.time + 15;
    }
  }

  /** A firm spot with a line on the brace, outside where the mast will land. */
  private vantage(bot: Bot, frame: Frame, tower: TowerDef, brace: Vec3, index: 0 | 1): Vec3 | null {
    const { sim } = frame;
    const actor = bot.actor;
    const bearing = Math.atan2(actor.pos.z - brace.z, actor.pos.x - brace.x);
    for (const turn of [0, 0.5, -0.5, 1.1, -1.1, 1.9, -1.9, Math.PI]) {
      for (const range of [18, 30]) {
        const spot = footing(sim, brace.x + Math.cos(bearing + turn) * range, brace.z + Math.sin(bearing + turn) * range, tower.base.y);
        if (!spot || tower.falls.some((f) => inside(spot, f.footprint))) continue;
        if (inSight(sim, v3(spot.x, spot.y + 1.6, spot.z), brace, tower.id, index, 35)) return spot;
      }
    }
    return null;
  }

  private perch(bot: Bot, frame: Frame, intent: Intent, tower: TowerDef, plan: Plan & { kind: 'perch' }): void {
    const { sim, time } = frame;
    const actor = bot.actor;
    const deck = perchOf(sim, tower.id);
    if (!deck) return;
    const up = actor.grounded && actor.pos.y > deck.y - 1.5 && distXZ(actor.pos, deck) < 4;
    if (up && !plan.arrived) {
      plan.arrived = true;
      plan.leaveAt = time + 8 + bot.personality.patience * 18;
    }
    const threatened = plan.arrived && (time - bot.senses.hurtAt < 0.5 || sim.storm?.isOutside(deck.x, deck.z) === true);
    plan.leaving ||= plan.arrived && (time > plan.leaveAt || threatened);
    if (plan.leaving) {
      // Back into the column, up, and glide away.
      const away = v3(tower.updraft.x + (tower.updraft.x - deck.x) * 6, tower.base.y, tower.updraft.z + (tower.updraft.z - deck.z) * 6);
      if (up) {
        const step = normalize(v3(tower.updraft.x - actor.pos.x, 0, tower.updraft.z - actor.pos.z));
        intent.moveX = step.x;
        intent.moveZ = step.z;
        intent.faceMove = true;
        return;
      }
      rideLift(bot, frame, intent, tower, away, deck.y + 2, true);
      if (actor.move === 'glide' || (actor.grounded && actor.pos.y < deck.y - 6)) {
        this.plan = null;
        this.restUntil = time + 40;
      }
      return;
    }
    if (plan.arrived && up) {
      intent.engage = 'any';
      intent.crouch = true;
      intent.view = { yaw: actor.yaw + 0.012, pitch: -0.25 };
      if (bot.target) intent.view = null;
      this.reason = 'watching from the perch';
      return;
    }
    if (plan.arrived) {
      // Fell off: start again another time.
      this.plan = null;
      this.restUntil = time + 30;
      return;
    }
    // Step out well below the deck: the column's momentum carries the body the rest of the way.
    rideLift(bot, frame, intent, tower, deck, deck.y - 6.5, false);
  }
}

function inside(p: { x: number; z: number }, polygon: readonly { x: number; z: number }[]): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.z > p.z !== b.z > p.z && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) hit = !hit;
  }
  return hit;
}

/** Whether a shot from `eye` would strike that brace first, from no farther than `range`. */
function inSight(sim: Sim, eye: Vec3, brace: Vec3, tower: number, index: 0 | 1, range: number): boolean {
  const d = dist(eye, brace);
  if (d > range) return false;
  const hit = sim.world.raycast(eye, normalize(sub(brace, eye)), d + 1, 'shots');
  const owner = hit?.collider?.owner;
  return owner?.kind === 'tower' && owner.id === tower && owner.part === index;
}

/** Whether the actor can reliably hit that brace from here with something it carries. */
export function canHit(sim: Sim, actor: Actor, brace: Vec3, tower: number, index: 0 | 1): boolean {
  // Far enough that most shots land: a scoped rifle reaches much farther than the rest.
  const range = weapons(actor).some((w) => w.stack.id === 'longrifle' && rounds(actor, w.stack) > 0) ? 90 : 40;
  return inSight(sim, eyeOf(actor), brace, tower, index, range);
}
