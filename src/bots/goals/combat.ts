/** Fighting, patching up and running down what was seen or heard. */
import { clamp, dist, distXZ, length, scale, sub, v3, yawFromDir, type Vec3 } from '../../shared/math';
import { canUseHands, equippedWeapon } from '../../sim/combat/handling';
import { BUILD } from '../../sim/tuning';
import type { Actor } from '../../sim/types';
import { armed, MAX_RANGE, PREFERRED_RANGE, slotOf, totalRounds, weapons } from '../arms';
import { aimPoint } from '../body';
import { lastThreat, type Bot } from '../bot';
import { endgame, looting, pickingRange, standoff, type Arena, type Frame, type Intent } from '../frame';
import { eyeOf, type Contact } from '../perception';
import { canStep, exposed, findCover, inArena, steer } from '../spatial';
import type { Goal } from './goal';
import { deckUnder } from './towers';

/** Aggression above which a bot goes looking for trouble even early on. */
const KEEN = 0.55;
/** Aggression below which a bot walks away from strangers in the early circles. */
const SHY = 0.5;
/** Seconds of walking away after last noticing a stranger. */
const AVOID_FOR = 8;
/** Seconds after a patient wait before another. */
const PATIENCE_REST = 8;

/** Where a contact's eyes would be. */
const eyeAt = (c: Contact): Vec3 => v3(c.pos.x, c.pos.y + c.height - 0.2, c.pos.z);

/** The farthest any carried weapon is worth firing. */
const reach = (a: Actor): number => Math.max(0, ...weapons(a).map((w) => MAX_RANGE[w.stack.id]));

/** Health and protection together, as a measure of how much punishment is left. */
const stamina = (a: Actor): number => a.health + (a.armor + a.overshield) * 0.6;

/** Hurt enough to break off, by temperament; sooner while the match is young. */
const weak = (bot: Bot, frame: Frame): boolean =>
  stamina(bot.actor) < 30 + (1 - bot.personality.risk) * 40 + (endgame(frame.sim) ? 0 : 15);

/**
 * Break off only if it buys something: room to leave (early in a match) or a
 * way to recover. Cornered with neither, fight on.
 */
function breaksOff(bot: Bot, frame: Frame): boolean {
  if (!weak(bot, frame)) return false;
  const a = bot.actor;
  if (!endgame(frame.sim) && !frame.arena) return true;
  if (frame.sim.ruleset === 'zero') return true;
  return (a.health < 100 && slotOf(a, 'mend') >= 0) || (a.armor < 100 && slotOf(a, 'cell') >= 0);
}

/** What fighting footwork stays inside: the arena, or the storm's edge. */
function bounds(frame: Frame): Arena | null {
  const storm = frame.sim.storm;
  if (frame.arena || !storm) return frame.arena;
  return { x: storm.state.center.x, z: storm.state.center.z, radius: storm.state.radius };
}

function head(frame: Frame, bot: Bot, intent: Intent, x: number, z: number): boolean {
  const pos = bot.actor.pos;
  const bound = bounds(frame);
  if (bound) {
    // A step that would cross out is bent back along the edge; one taken outside is bent towards it.
    const d = Math.hypot(x, z) || 1;
    const ahead = v3(pos.x + (x / d) * 3, pos.y, pos.z + (z / d) * 3);
    const held = inArena(bound, ahead);
    if (held !== ahead) {
      x = held.x - pos.x;
      z = held.z - pos.z;
    }
  }
  const way = steer(frame.sim, pos, x, z);
  if (!way) return false;
  intent.moveX = way.x;
  intent.moveZ = way.z;
  return true;
}

/** Walkable ground a good run away from `foe`, inside the circle. */
function wayOut(bot: Bot, frame: Frame, foe: Contact): Vec3 | null {
  const pos = bot.actor.pos;
  const away = Math.atan2(pos.z - foe.pos.z, pos.x - foe.pos.x);
  for (const turn of [0, 0.6, -0.6, 1.2, -1.2]) {
    const x = pos.x + Math.cos(away + turn) * 40;
    const z = pos.z + Math.sin(away + turn) * 40;
    if (frame.sim.storm?.isOutside(x, z)) continue;
    const spot = frame.sim.nav.nearest(v3(x, frame.sim.world.terrain.heightAt(x, z), z));
    if (spot) return spot;
  }
  return null;
}

type Tactic = 'strafe' | 'push' | 'back' | 'cover' | 'crouch' | 'jump';
type Pursuit = 'push' | 'flank' | 'hold';

export class FightGoal implements Goal {
  readonly name = 'fight';
  reason = '';
  private tactic: Tactic = 'strafe';
  private until = 0;
  private side = 1;
  private cover: Vec3 | null = null;
  private pursuit: Pursuit = 'push';
  private lostSince: number | null = null;
  private flankAt: Vec3 | null = null;
  private escape: Vec3 | null = null;
  private nextWall = 0;
  private nextRamp = 0;
  private window: { pieceId: number; open: boolean; at: number } | null = null;

  score(bot: Bot, frame: Frame): number {
    const foe = bot.foe(frame.time);
    if (!foe) return 0;
    const actor = bot.actor;
    const d = dist(actor.pos, foe.pos);
    if (!armed(actor)) {
      if (d > 28 || !foe.visible) return 0;
      this.reason = 'getting away without a weapon';
      return 80;
    }
    // Nobody can shoot while swimming: whatever else moves them will get them ashore.
    if (actor.move === 'swim' && !breaksOff(bot, frame)) return 0;
    const p = bot.personality;
    let score = 56 + p.aggression * 14;
    // Before the circles get small only the keen chase someone who has slipped away; the hurt still flee.
    if (!foe.visible && !frame.arena && !endgame(frame.sim) && d > 8 && p.aggression < KEEN && !breaksOff(bot, frame)) return 0;
    const provoked = frame.time - foe.hurtMeAt < 6 || d < 9;
    if (!provoked) {
      // Nothing carried reaches that far, or this is no time to pick a fight.
      if (d > reach(actor) || (standoff(frame.sim) && foe.dealt === 0 && d > 14)) return 0;
      if (foe.dealt === 0 && d > pickingRange(frame.sim) + Math.max(0, p.aggression - 0.5) * 40) return 0;
      if (!endgame(frame.sim)) score -= (1 - p.aggression) * (d > 30 ? 25 : 8);
    }
    if (!foe.visible) score -= (frame.time - lastThreat(foe)) * 4;
    this.reason = foe.visible ? `fighting an enemy ${Math.round(d)} m away` : 'pressing where an enemy was last seen';
    return score;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const foe = bot.foe(frame.time);
    if (!foe) return;
    intent.engage = 'any';
    const actor = bot.actor;
    const { time } = frame;
    const dx = foe.pos.x - actor.pos.x;
    const dz = foe.pos.z - actor.pos.z;
    const d = Math.max(0.1, Math.hypot(dx, dz));
    intent.look = aimPoint(foe, time);
    if (frame.sim.ruleset === 'build') this.construct(bot, frame, foe, d);

    if (!foe.visible) {
      this.lostSince ??= time;
      if (breaksOff(bot, frame)) this.retreat(bot, frame, intent, foe);
      else {
        this.pursue(bot, frame, intent, foe, d);
        this.breach(bot, frame, intent, foe);
      }
      return;
    }
    this.lostSince = null;
    this.flankAt = null;
    if (breaksOff(bot, frame)) {
      this.retreat(bot, frame, intent, foe);
      return;
    }

    if (!armed(actor)) {
      this.retreat(bot, frame, intent, foe);
      intent.sprint = true;
      return;
    }

    const held = equippedWeapon(actor);
    const preferred = (held ? PREFERRED_RANGE[held.id] : 1.5) * (1.35 - bot.personality.aggression * 0.6);
    const hurt = time - bot.senses.hurtAt < 0.6;
    if (time >= this.until || (hurt && this.tactic === 'crouch')) this.choose(bot, frame, foe, d, preferred, hurt);
    const ux = dx / d;
    const uz = dz / d;
    const sx = -uz * this.side;
    const sz = ux * this.side;
    let moved = true;
    switch (this.tactic) {
      case 'strafe': {
        const lean = d > preferred ? 0.45 : -0.25;
        moved = head(frame, bot, intent, sx + ux * lean, sz + uz * lean);
        break;
      }
      case 'push':
        moved = head(frame, bot, intent, ux + sx * 0.35, uz + sz * 0.35);
        intent.sprint = d > Math.max(40, preferred * 2);
        intent.slide = d < 14 && actor.sprinting;
        break;
      case 'back':
        moved = head(frame, bot, intent, -ux + sx * 0.6, -uz + sz * 0.6);
        break;
      case 'cover':
        if (this.cover && distXZ(actor.pos, this.cover) > 0.7) {
          head(frame, bot, intent, this.cover.x - actor.pos.x, this.cover.z - actor.pos.z);
        } else {
          intent.crouch = true;
        }
        break;
      case 'crouch':
        intent.crouch = true;
        break;
      case 'jump':
        moved = head(frame, bot, intent, sx, sz);
        intent.jump = actor.grounded && frame.tick % 30 === 0;
        break;
    }
    if (!moved) this.side = -this.side;
  }

  private choose(bot: Bot, frame: Frame, foe: Contact, d: number, preferred: number, hurt: boolean): void {
    const rng = bot.rng;
    const p = bot.personality;
    this.side = rng.chance(0.5) ? 1 : -1;
    this.tactic = rng.weighted<Tactic>([
      { value: 'strafe', weight: 4 },
      { value: 'push', weight: d > preferred * 1.25 ? 2 + p.aggression * 4 : 0.2 },
      { value: 'back', weight: d < preferred * 0.6 ? 2 : 0.1 },
      { value: 'cover', weight: (hurt ? 6 : 1.6) * (1.2 - p.aggression) },
      { value: 'crouch', weight: d > 18 && !hurt ? 0.5 + p.patience * 1.5 : 0 },
      { value: 'jump', weight: d < 10 ? 0.8 : 0 },
    ]);
    this.cover = this.tactic === 'cover' ? findCover(frame.sim, bot.actor.pos, eyeAt(foe), bounds(frame)) : null;
    if (this.tactic === 'cover' && !this.cover) this.tactic = 'strafe';
    this.until = frame.time + (this.tactic === 'cover' ? rng.float(0.8, 2) : rng.float(0.3, 1.1));
  }

  /** Break line of sight and get away; only someone close is worth turning to shoot. */
  private retreat(bot: Bot, frame: Frame, intent: Intent, foe: Contact): void {
    const actor = bot.actor;
    const d = distXZ(actor.pos, foe.pos);
    this.reason = 'breaking off, badly hurt';
    // Early on there is room to simply leave.
    if (!endgame(frame.sim) && !frame.arena && d < 55) this.escape ??= wayOut(bot, frame, foe);
    else this.escape = null;
    if (this.escape) {
      const state = bot.travel.go(frame, actor, intent, this.escape, { radius: 4, sprint: true });
      if (state === 'arrived' || state === 'failed') this.escape = null;
    } else {
      if (frame.time >= this.until || !this.cover || !exposed(frame.sim, this.cover, eyeAt(foe))) {
        this.cover = findCover(frame.sim, actor.pos, eyeAt(foe), bounds(frame));
        this.until = frame.time + 1.2;
      }
      if (this.cover) {
        if (distXZ(actor.pos, this.cover) > 0.7) head(frame, bot, intent, this.cover.x - actor.pos.x, this.cover.z - actor.pos.z);
        else intent.crouch = true;
      } else {
        head(frame, bot, intent, actor.pos.x - foe.pos.x, actor.pos.z - foe.pos.z);
      }
    }
    // Turn the back and run unless they are right there.
    if (d > 8 && (intent.moveX !== 0 || intent.moveZ !== 0)) {
      intent.faceMove = true;
      intent.sprint = true;
      intent.slide = actor.sprinting && frame.time - bot.senses.hurtAt < 0.3;
    }
  }

  /** The enemy slipped out of sight: push, swing round or wait for them. */
  private pursue(bot: Bot, frame: Frame, intent: Intent, foe: Contact, d: number): void {
    const actor = bot.actor;
    const p = bot.personality;
    const lost = frame.time - (this.lostSince ?? frame.time);
    if (lost < 0.05) {
      this.pursuit = bot.rng.weighted<Pursuit>([
        { value: 'push', weight: p.aggression * 2 },
        { value: 'flank', weight: 1 },
        { value: 'hold', weight: p.patience },
      ]);
      this.flankAt = null;
    }
    if (this.pursuit === 'hold' && lost < 1.5 + p.patience * 3) {
      intent.crouch = d > 10;
      this.reason = 'holding the angle they vanished from';
      return;
    }
    let to = foe.pos;
    if (this.pursuit === 'flank' && d > 8) {
      if (!this.flankAt) {
        const angle = Math.atan2(actor.pos.z - foe.pos.z, actor.pos.x - foe.pos.x) + this.side * 1.2;
        const range = clamp(d * 0.6, 8, 25);
        this.flankAt = v3(foe.pos.x + Math.cos(angle) * range, foe.pos.y, foe.pos.z + Math.sin(angle) * range);
        this.flankAt = frame.sim.nav.nearest(this.flankAt) ?? foe.pos;
      }
      to = this.flankAt;
      this.reason = 'flanking their last known position';
    }
    const state = bot.travel.go(frame, actor, intent, inArena(frame.arena, to), { radius: 2.5, sprint: d > 14 });
    if (state === 'arrived' || state === 'failed') this.pursuit = 'push';
  }

  /** Shoots out a structure the enemy has just put between us. */
  private breach(bot: Bot, frame: Frame, intent: Intent, foe: Contact): void {
    const actor = bot.actor;
    // A spot being searched is a guess, not where they went: nothing to shoot through to.
    if (bot.builder.busy || foe.searched || frame.time - foe.seenAt > 5 || frame.time - (this.lostSince ?? frame.time) < bot.skill.reaction) return;
    if (bot.personality.aggression < 0.35 || totalRounds(actor) < 25) return;
    const eye = eyeOf(actor);
    const to = sub(v3(foe.pos.x, foe.pos.y + 1, foe.pos.z), eye);
    const d = length(to);
    if (d > 30 || d < 1) return;
    const hit = frame.sim.world.raycast(eye, scale(to, 1 / d), d, 'shots');
    const owner = hit?.collider?.owner;
    if (!hit || owner?.kind !== 'piece' || frame.sim.build.pieces.get(owner.id)?.owner === actor.id) return;
    intent.shoot = hit.point;
    this.reason = 'breaching their cover';
  }

  /** Build-mode tactics: throw up cover, ramp to high ground, shoot through an opened window. */
  private construct(bot: Bot, frame: Frame, foe: Contact, d: number): void {
    const actor = bot.actor;
    const { sim, time } = frame;
    if (bot.builder.busy || actor.move !== 'ground') return;
    const p = bot.personality;
    const delay = bot.skill.buildDelay;
    const yaw = yawFromDir(foe.pos.x - actor.pos.x, foe.pos.z - actor.pos.z);

    if (this.window) {
      const piece = sim.build.pieces.get(this.window.pieceId);
      if (!piece || distXZ(actor.pos, foe.pos) < 4) this.window = null;
      else if (time >= this.window.at) {
        if (!this.window.open) {
          bot.builder.start({ kind: 'open', pieceId: piece.id, tile: 4 }, time, bot.skill.editDelay);
          this.window = { pieceId: piece.id, open: true, at: time + 1.5 + p.patience * 2 };
        } else {
          bot.builder.start({ kind: 'reset', pieceId: piece.id }, time, bot.skill.editDelay);
          this.window = null;
        }
        return;
      }
    }
    if (actor.inventory.salvage < BUILD.cost.wall) return;

    if (foe.pos.y - actor.pos.y > 2.5 && d < 22 && d > 4 && p.builder > 0.4 && time >= this.nextRamp) {
      this.nextRamp = time + 5;
      bot.builder.start({ kind: 'place', piece: 'ramp', yaw, pitch: -0.2 }, time, delay);
      this.tactic = 'push';
      this.until = time + 2;
      return;
    }
    const pressed = time - bot.senses.hurtAt < 0.4 || time - bot.senses.shotAtAt < 0.3;
    if (pressed && d > 9 && time >= this.nextWall && canStep(sim, actor.pos, foe.pos.x - actor.pos.x, foe.pos.z - actor.pos.z)) {
      this.nextWall = time + 7 - p.builder * 4;
      if (bot.rng.chance(0.35 + p.builder * 0.6)) {
        bot.builder.start({ kind: 'place', piece: 'wall', yaw, pitch: 0 }, time, delay);
        this.tactic = 'crouch';
        this.until = time + 1;
      }
      return;
    }
    // A fresh wall of my own between us: cut a window in it.
    if (!this.window && foe.seenAt < time - 0.5 && d > 8 && p.builder > 0.55 && totalRounds(actor) > 0) {
      for (const piece of sim.build.pieces.values()) {
        if (piece.owner !== actor.id || piece.type !== 'wall' || piece.removed !== 0 || time - piece.placedAt > 6) continue;
        this.window = { pieceId: piece.id, open: false, at: time + 0.4 + p.patience };
        break;
      }
    }
  }
}

/** Early in a match the less keen give a stranger a wide berth instead of meeting them. */
export class AvoidGoal implements Goal {
  readonly name = 'avoid';
  reason = '';
  private from: Contact | null = null;
  private to: Vec3 | null = null;
  private until = 0;

  score(bot: Bot, frame: Frame): number {
    const cycle = frame.sim.storm?.state.cycle;
    if (cycle === undefined || cycle > 3 || frame.arena || !armed(bot.actor)) return 0;
    if (bot.personality.aggression >= SHY) return 0;
    const pos = bot.actor.pos;
    let near = 30;
    let stranger: Contact | null = null;
    for (const c of bot.senses.contacts.values()) {
      if (c.knownAt > frame.time || frame.time - c.updatedAt > 4) continue;
      // Too close or already shooting: that is a fight, not something to walk away from.
      const d = distXZ(pos, c.pos);
      if (d < 9 || frame.time - c.hurtMeAt < 4) return 0;
      if (d < near) {
        near = d;
        stranger = c;
      }
    }
    // Once on the way, keep going: turning back as soon as they drop out of mind gets nowhere.
    if (stranger) {
      this.from = stranger;
      this.until = frame.time + AVOID_FOR;
    } else if (frame.time >= this.until) return 0;
    this.reason = 'keeping clear of a stranger';
    return 54;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const foe = this.from;
    if (!foe) return;
    const actor = bot.actor;
    // Wherever the stroll was heading may lie beyond them.
    bot.roam.forget();
    if (!this.to || distXZ(this.to, foe.pos) < distXZ(actor.pos, foe.pos) + 10) this.to = wayOut(bot, frame, foe);
    if (!this.to) return;
    const state = bot.travel.go(frame, actor, intent, this.to, { radius: 4, sprint: true });
    if (state === 'arrived' || state === 'failed') {
      this.to = null;
      this.until = 0;
    }
  }
}

export class HealGoal implements Goal {
  readonly name = 'heal';
  reason = '';
  private cover: Vec3 | null = null;
  private nextBox = 0;

  private want(bot: Bot, frame: Frame): { slot: number; score: number } | null {
    const actor = bot.actor;
    const inSight = [...bot.senses.contacts.values()].filter((c) => c.visible);
    // Nobody patches up with a gun in their face, or with someone just round the corner.
    if (inSight.some((c) => distXZ(actor.pos, c.pos) < 18)) return null;
    const lately = (c: Contact) => c.knownAt <= frame.time && frame.time - c.updatedAt < 3;
    if ([...bot.senses.contacts.values()].some((c) => lately(c) && distXZ(actor.pos, c.pos) < 12)) return null;
    const threatened = frame.time - bot.senses.hurtAt < 2.5 || inSight.length > 0;
    // Nothing can be used mid-swim or mid-climb.
    const hands = canUseHands(actor);
    const mend = hands ? slotOf(actor, 'mend') : -1;
    if (mend >= 0 && actor.health < (threatened ? 40 + (1 - bot.personality.risk) * 25 : 80)) {
      return { slot: mend, score: actor.health < 40 ? 75 : threatened ? 62 : 50 };
    }
    const cell = hands ? slotOf(actor, 'cell') : -1;
    if (cell >= 0 && actor.armor < 55 && !threatened) return { slot: cell, score: 47 };
    // Zero Build: a spent shield comes back on its own for anyone who stays out of sight.
    if (frame.sim.ruleset === 'zero' && actor.overshield < 15 && frame.time - bot.senses.hurtAt < 8) return { slot: -1, score: 58 };
    return null;
  }

  score(bot: Bot, frame: Frame): number {
    const want = this.want(bot, frame);
    if (!want) return 0;
    this.reason = want.slot < 0 ? 'letting the shield recover' : bot.actor.health < 80 ? 'patching up' : 'fitting armour';
    return want.score;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const actor = bot.actor;
    const want = this.want(bot, frame);
    if (!want) return;
    const foe = bot.foe(frame.time, 6);
    const inView = foe !== null && (foe.visible || exposed(frame.sim, actor.pos, eyeAt(foe)));
    if (foe && inView) {
      // Out of sight first; behind a fresh wall when that is quicker.
      intent.engage = 'any';
      if (!this.cover || !actor.grounded || exposed(frame.sim, this.cover, eyeAt(foe))) this.cover = findCover(frame.sim, actor.pos, eyeAt(foe), bounds(frame));
      if (this.cover && distXZ(actor.pos, this.cover) > 0.7) {
        head(frame, bot, intent, this.cover.x - actor.pos.x, this.cover.z - actor.pos.z);
        intent.sprint = true;
        return;
      }
      const build = frame.sim.ruleset === 'build' && actor.inventory.salvage >= BUILD.cost.wall;
      if (build && !bot.builder.busy && frame.time >= this.nextBox) {
        this.nextBox = frame.time + 4;
        const yaw = yawFromDir(foe.pos.x - actor.pos.x, foe.pos.z - actor.pos.z);
        bot.builder.start({ kind: 'place', piece: 'wall', yaw, pitch: 0 }, frame.time, bot.skill.buildDelay);
        return;
      }
      if (!this.cover) {
        head(frame, bot, intent, actor.pos.x - foe.pos.x, actor.pos.z - foe.pos.z);
        intent.sprint = true;
        return;
      }
    }
    intent.engage = 'none';
    intent.crouch = true;
    if (want.slot >= 0) intent.use = want.slot;
    else if (foe) intent.look = eyeAt(foe);
  }
}

export class HuntGoal implements Goal {
  readonly name = 'hunt';
  reason = '';
  private at: Vec3 | null = null;
  private waitUntil = -Infinity;
  private quarry: number | null = null;

  score(bot: Bot, frame: Frame): number {
    this.at = null;
    const actor = bot.actor;
    // Nothing can be run down from a tower deck: the fight goal shoots from it, the tower goal leaves it.
    if (!armed(actor) || standoff(frame.sim) || deckUnder(frame.sim, actor)) return 0;
    const p = bot.personality;
    // Early on only the keen go looking for trouble, and nobody else while looting.
    if (looting(frame.sim) && p.aggression < KEEN) return 0;
    const late = endgame(frame.sim) ? 34 : (frame.sim.storm?.state.cycle ?? 3) <= 2 ? -8 : 0;
    const base = p.aggression * 36 - 6 + late - (weak(bot, frame) ? 20 : 0);
    let best = 0;
    let quarry: number | null = null;
    for (const c of bot.senses.contacts.values()) {
      // Seen but out of range counts too: close the distance.
      if (c.knownAt > frame.time || (c.visible && distXZ(actor.pos, c.pos) <= reach(actor))) continue;
      const score = base + (c.dealt > 0 ? 10 : 0) - (frame.time - c.updatedAt) * 1.2 - distXZ(actor.pos, c.pos) * 0.12;
      if (score <= best) continue;
      best = score;
      this.at = c.pos;
      quarry = c.id;
      this.reason = c.seenAt > -Infinity ? 'going after where I last saw someone' : 'investigating a noise';
    }
    // A new quarry, judged once all have been weighed, is worth a wait, but not straight after
    // the last one: in a crowd, fresh noises would keep a patient bot crouched in one spot.
    if (quarry !== null && quarry !== this.quarry) {
      this.quarry = quarry;
      if (frame.time > this.waitUntil + PATIENCE_REST) this.waitUntil = p.patience > 0.6 ? frame.time + p.patience * 6 : -Infinity;
    }
    const racket = bot.senses.racket;
    if (racket && frame.time - racket.time < 6) {
      const score = base - 4 - distXZ(actor.pos, racket.pos) * 0.12;
      if (score > best) {
        best = score;
        this.at = racket.pos;
        this.reason = 'heading for the sound of breaking cover';
      }
    }
    return best;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const to = this.at;
    if (!to) return;
    intent.engage = 'any';
    const actor = bot.actor;
    intent.look = v3(to.x, to.y + 1.2, to.z);
    const d = distXZ(actor.pos, to);
    // Patient bots let a sound come to them for a while.
    if (frame.time < this.waitUntil && d > 12 && d < 45 && canUseHands(actor)) {
      intent.crouch = true;
      this.reason = 'waiting for them to show';
      return;
    }
    const state = bot.travel.go(frame, actor, intent, inArena(frame.arena, to), { radius: 3, sprint: d > 40 });
    if (state === 'arrived') {
      // Nothing here: look around.
      intent.look = null;
      intent.view = { yaw: actor.yaw + 0.08, pitch: 0 };
      // Only the quarry's own spot counts as checking on it, not a noise looked into.
      if (this.quarry !== null && bot.senses.contacts.get(this.quarry)?.pos === to) bot.senses.cold(this.quarry, frame.time);
      if (bot.senses.racket?.pos === to) bot.senses.racket = null;
      this.at = null;
    } else if (state === 'failed' && this.quarry !== null) {
      bot.senses.contacts.delete(this.quarry);
      this.at = null;
    }
  }
}
