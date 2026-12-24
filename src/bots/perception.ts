/**
 * What a bot knows about the others. This is the only bot code that reads other
 * actors: it records what was seen (field of view plus 'sight' rays) or heard
 * (game events within HEARING ranges, blurred by distance and cover), and
 * everything else works from these memories.
 */
import { addScaled, clamp, clone, copy, dist, distXZ, dot, sub, v3, wrapAngle, yawFromDir, type Vec3 } from '../shared/math';
import type { Rng } from '../shared/rng';
import { chestPoint, headCenter } from '../sim/combat/hitbox';
import type { FootstepKind, GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import { HEARING, MOVEMENT } from '../sim/tuning';
import type { Actor } from '../sim/types';
import type { Skill } from './profile';
import { noDrop } from './spatial';

export interface Contact {
  /** The actor, as a key only: it says nothing about where they are now. */
  id: number;
  /** Feet position when last seen or heard. */
  pos: Vec3;
  /** Velocity when last seen (zero after a sound). */
  vel: Vec3;
  /** Body height when last seen. */
  height: number;
  /** In sight at the last look. */
  visible: boolean;
  /** Match time of the last sighting (-Infinity if only ever heard). */
  seenAt: number;
  /** Match time of the last information of any kind. */
  updatedAt: number;
  /** Position error when it was last updated (metres). */
  noise: number;
  /** A second spot has been tried since then. */
  searched: boolean;
  /** Behaviour may act on this contact from this time (reaction delay). */
  knownAt: number;
  hurtMeAt: number;
  /** Damage I know I have done to it. */
  dealt: number;
}

const SIGHT_RANGE = 180;
/** A second look at a lost target goes at least this far from the first spot, and at most that far. */
const SEARCH_MIN = 6;
const SEARCH_MAX = 12;
/*
 * Half-angles of the view, matched to the player's camera at its default field
 * of view (75 degrees tall, so about 54 to each side at 16:9).
 */
const HALF_FOV = 0.94;
const HALF_FOV_VERTICAL = 0.7;
/** Close by it is wider: the camera sits behind the shoulder and sees past the sides. */
const CLOSE_RANGE = 5;
const CLOSE_HALF_FOV = 1.75;
/** Sight rays per look, not counting contacts already in view. */
const MAX_CHECKS = 8;
/** A contact lost for less than this is picked up again at once. */
const REACQUIRE = 1.5;

const FOOTSTEP_RANGE: Record<FootstepKind, number> = {
  walk: HEARING.footstepWalk,
  run: HEARING.footstepRun,
  sprint: HEARING.footstepSprint,
  crouch: HEARING.footstepCrouch,
};

export const eyeOf = (a: Actor): Vec3 => v3(a.pos.x, a.pos.y + a.viewHeight, a.pos.z);

function segmentDistance(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const length2 = dot(ab, ab);
  const t = length2 > 0 ? clamp(dot(sub(p, a), ab) / length2, 0, 1) : 0;
  return dist(p, addScaled(a, ab, t));
}

export class Senses {
  readonly contacts = new Map<number, Contact>();
  /** Since when each not-yet-noticed actor has been in view. */
  private readonly pending = new Map<number, number>();
  /** Last time another actor damaged me. */
  hurtAt = -Infinity;
  /** Last time a shot passed close by. */
  shotAtAt = -Infinity;
  /** The latest structure noise (something being shot, broken or built). */
  racket: { pos: Vec3; time: number } | null = null;

  constructor(
    private readonly sim: Sim,
    private readonly selfId: number,
    private readonly skill: Skill,
    private readonly rng: Rng,
    /** Seconds a sighting is remembered. */
    private readonly memory: number,
  ) {}

  /** Someone is in view but not yet noticed, or in view now: look again soon. */
  get alert(): boolean {
    return this.pending.size > 0 || [...this.contacts.values()].some((c) => c.visible);
  }

  /** How far off a remembered position may be by now (metres). */
  uncertainty(c: Contact, time: number): number {
    return c.visible ? 0 : Math.min(40, c.noise + (time - c.updatedAt) * 4);
  }

  reset(): void {
    this.contacts.clear();
    this.pending.clear();
    this.hurtAt = -Infinity;
    this.shotAtAt = -Infinity;
    this.racket = null;
  }

  /** One vision pass: field of view, then sight rays to head and chest. */
  look(time: number): void {
    const me = this.sim.actor(this.selfId);
    const eye = eyeOf(me);
    const inView: { a: Actor; d: number; off: number }[] = [];
    for (const a of this.sim.actors) {
      if (a === me || !a.alive || a.move === 'transport') continue;
      const dx = a.pos.x - eye.x;
      const dz = a.pos.z - eye.z;
      const dy = a.pos.y + a.height * 0.62 - eye.y;
      const flat = Math.hypot(dx, dz);
      const d = Math.hypot(flat, dy);
      if (d > SIGHT_RANGE) continue;
      const off = Math.abs(wrapAngle(yawFromDir(dx, dz) - me.yaw));
      if (off > (d < CLOSE_RANGE ? CLOSE_HALF_FOV : HALF_FOV)) continue;
      if (d >= CLOSE_RANGE && Math.abs(Math.atan2(dy, flat) - me.pitch) > HALF_FOV_VERTICAL) continue;
      inView.push({ a, d, off });
    }
    inView.sort((p, q) => p.d - q.d || p.a.id - q.a.id);

    const seen = new Set<number>();
    let checks = 0;
    const world = this.sim.world;
    for (const { a, d, off } of inView) {
      if (!this.contacts.get(a.id)?.visible && checks++ >= MAX_CHECKS) continue;
      if (!world.segmentClear(eye, headCenter(a), 'sight') && !world.segmentClear(eye, chestPoint(a), 'sight')) continue;
      seen.add(a.id);
      this.spot(a, d, off, time);
    }
    for (const id of this.pending.keys()) if (!seen.has(id)) this.pending.delete(id);
    for (const c of this.contacts.values()) {
      if (c.visible && !seen.has(c.id)) c.visible = false;
      // Standing where it should be and seeing nobody.
      if (!c.visible && time - c.updatedAt > 1.5 && distXZ(me.pos, c.pos) < 3 && Math.abs(me.pos.y - c.pos.y) < 2) {
        this.cold(c.id, time);
      }
    }
  }

  /**
   * A remembered spot has been checked and nobody is there. Whoever it was has had time
   * to move, so try once somewhere they could have got to; after that the trail is cold.
   */
  cold(id: number, time: number): void {
    const c = this.contacts.get(id);
    if (!c) return;
    const spread = Math.min(SEARCH_MAX, this.uncertainty(c, time));
    if (!c.searched && spread >= SEARCH_MIN) {
      const angle = this.rng.float(0, Math.PI * 2);
      // Never short of the minimum (with a metre to spare for snapping to walkable ground).
      const far = Math.max(SEARCH_MIN + 1, spread * this.rng.float(0.75, 1));
      const spot = this.sim.nav.nearest(v3(c.pos.x + Math.cos(angle) * far, c.pos.y, c.pos.z + Math.sin(angle) * far));
      // Not across a ravine, where getting there would mean a long way round.
      if (spot && distXZ(spot, c.pos) >= SEARCH_MIN && Math.abs(spot.y - c.pos.y) < 3 && noDrop(this.sim, c.pos, spot)) {
        copy(c.pos, spot);
        c.searched = true;
        return;
      }
    }
    this.contacts.delete(id);
  }

  /** Records a clear sight of `a`, once the reaction time has passed. */
  private spot(a: Actor, d: number, off: number, time: number): void {
    let c = this.contacts.get(a.id);
    if (!c || (!c.visible && time - c.seenAt > REACQUIRE)) {
      const since = this.pending.get(a.id);
      if (since === undefined) {
        this.pending.set(a.id, time);
        return;
      }
      const delay = this.skill.reaction * (1 + d / 150) * (off > 0.7 ? 1.25 : 1);
      if (time - since < delay - 1e-6) return;
    }
    this.pending.delete(a.id);
    c ??= this.add(a.id, time);
    copy(c.pos, a.pos);
    copy(c.vel, a.vel);
    c.height = a.height;
    c.visible = true;
    c.seenAt = time;
    c.updatedAt = time;
    c.noise = 0;
    c.searched = false;
    c.knownAt = Math.min(c.knownAt, time);
  }

  private add(id: number, knownAt: number): Contact {
    const c: Contact = {
      id,
      pos: v3(),
      vel: v3(),
      height: MOVEMENT.standHeight,
      visible: false,
      seenAt: -Infinity,
      updatedAt: knownAt,
      noise: 0,
      searched: false,
      knownAt,
      hurtMeAt: -Infinity,
      dealt: 0,
    };
    this.contacts.set(id, c);
    return c;
  }

  /** Hearing and felt damage from one tick's events. */
  hear(events: readonly GameEvent[], time: number): void {
    const me = this.sim.actor(this.selfId);
    const ear = eyeOf(me);
    for (const e of events) {
      switch (e.type) {
        case 'eliminated':
          this.contacts.delete(e.actor);
          this.pending.delete(e.actor);
          break;
        case 'hit': {
          if (e.actor === me.id) this.wounded(me, e.attacker, time);
          else if (e.attacker === me.id) {
            const c = this.contacts.get(e.actor);
            if (c) c.dealt += e.amount;
          }
          break;
        }
        case 'shot':
          if (e.actor !== me.id) this.shot(me, ear, e, time);
          break;
        case 'footstep':
          this.sound(ear, e.actor, e.pos, FOOTSTEP_RANGE[e.kind], time);
          break;
        case 'jump':
          this.sound(ear, e.actor, e.pos, HEARING.footstepRun, time);
          break;
        case 'land':
        case 'deploy':
          this.sound(ear, e.actor, e.pos, HEARING.land, time);
          break;
        case 'slide':
          this.sound(ear, e.actor, e.pos, HEARING.slide, time);
          break;
        case 'mantle':
        case 'cacheOpen':
          this.sound(ear, e.actor, e.pos, HEARING.mantle, time);
          break;
        case 'splash':
        case 'swim':
          this.sound(ear, e.actor, e.pos, HEARING.swim, time);
          break;
        case 'reload':
        case 'dryfire':
          this.sound(ear, e.actor, e.pos, HEARING.reload, time);
          break;
        case 'melee':
        case 'meleeHit':
        case 'harvest':
          this.sound(ear, e.actor, e.pos, HEARING.melee, time);
          break;
        case 'useStart':
        case 'useDone':
          this.sound(ear, e.actor, e.pos, HEARING.heal, time);
          break;
        case 'pickup':
        case 'drop':
          this.sound(ear, e.actor, e.pos, HEARING.pickup, time);
          break;
        case 'build':
          this.sound(ear, e.actor, e.pos, HEARING.build, time);
          break;
        case 'edit':
        case 'door':
        case 'repair':
          this.sound(ear, e.actor, e.pos, HEARING.edit, time);
          break;
        case 'pieceDestroyed':
        case 'destructibleDestroyed':
          if (e.by !== me.id) this.clatter(ear, e.pos, HEARING.structureBreak, time);
          break;
        case 'pieceDamage':
        case 'destructibleDamage':
        case 'braceHit':
          if (e.by !== me.id) this.clatter(ear, e.pos, HEARING.structureHit, time);
          break;
      }
    }
  }

  /** Drops memories that have gone stale. */
  forget(time: number): void {
    for (const c of this.contacts.values()) {
      const span = c.seenAt > -Infinity ? this.memory : this.memory * 0.6;
      if (!c.visible && time - c.updatedAt > span) this.contacts.delete(c.id);
    }
  }

  private wounded(me: Actor, attacker: number | null, time: number): void {
    // Falls and the storm are not someone to hide from.
    if (attacker === null || attacker === me.id) return;
    this.hurtAt = time;
    // The direction indicator: where the last hit came from.
    const hit = [...me.lastHits].reverse().find((h) => h.from === attacker);
    if (!hit) return;
    if (!this.contacts.get(attacker)?.visible) {
      const feet = v3(hit.sourcePos.x, hit.sourcePos.y - MOVEMENT.standView, hit.sourcePos.z);
      const noise = 0.5 + dist(me.pos, feet) * 0.08;
      this.place(attacker, feet, noise, time);
    }
    const c = this.contacts.get(attacker);
    if (c) c.hurtMeAt = time;
  }

  private shot(me: Actor, ear: Vec3, e: Extract<GameEvent, { type: 'shot' }>, time: number): void {
    const chest = chestPoint(me);
    // A round cracking past says "shot at", not where from: that takes hearing the shot.
    if (e.tracers.some((t) => segmentDistance(chest, t.from, t.to) < 2.5)) this.shotAtAt = time;
    const d = dist(ear, e.pos);
    const range = e.weapon === 'longrifle' ? HEARING.longshot : HEARING.gunshot;
    if (d > range || this.contacts.get(e.actor)?.visible) return;
    const muffled = !this.sim.world.segmentClear(ear, e.pos, 'sight');
    if (muffled && d > range * 0.7) return;
    const feet = v3(e.pos.x, e.pos.y - MOVEMENT.standView + 0.22, e.pos.z);
    this.place(e.actor, feet, (0.5 + d * 0.04) * (muffled ? 1.8 : 1), time);
  }

  private sound(ear: Vec3, id: number, pos: Vec3, range: number, time: number): void {
    if (id === this.selfId || this.contacts.get(id)?.visible) return;
    const d = dist(ear, pos);
    if (d > range) return;
    const muffled = !this.sim.world.segmentClear(ear, v3(pos.x, pos.y + 0.8, pos.z), 'sight');
    if (muffled && d > range * 0.6) return;
    this.place(id, pos, (0.5 + d * 0.08) * (muffled ? 1.8 : 1), time);
  }

  private clatter(ear: Vec3, pos: Vec3, range: number, time: number): void {
    if (dist(ear, pos) <= range) this.racket = { pos: clone(pos), time };
  }

  /** Puts a contact somewhere within `noise` of `pos`. A sighting outranks a fresher sound. */
  private place(id: number, pos: Vec3, noise: number, time: number): void {
    let c = this.contacts.get(id);
    if (c && time - c.seenAt < 0.5) return;
    c ??= this.add(id, time + this.skill.reaction);
    const angle = this.rng.float(0, Math.PI * 2);
    const radius = noise * Math.sqrt(this.rng.next());
    c.pos.x = pos.x + Math.cos(angle) * radius;
    c.pos.y = pos.y;
    c.pos.z = pos.z + Math.sin(angle) * radius;
    c.vel.x = c.vel.y = c.vel.z = 0;
    c.noise = noise;
    c.searched = false;
    c.updatedAt = time;
    c.visible = false;
  }
}
