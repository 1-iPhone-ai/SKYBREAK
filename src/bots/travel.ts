/** Following navigation routes with ordinary movement, and noticing when that fails. */
import { distXZ, v3, wrapAngle, yawFromDir, type Vec3 } from '../shared/math';
import { findInteraction } from '../sim/loot/loot';
import type { NavStep } from '../sim/nav/nav';
import type { Sim } from '../sim/sim';
import { MOVEMENT } from '../sim/tuning';
import type { Actor } from '../sim/types';
import type { Frame, Intent } from './frame';
import { canStep } from './spatial';

export type TravelState = 'moving' | 'arrived' | 'waiting' | 'failed';

export interface TravelOptions {
  /** How close counts as there (metres). */
  radius?: number;
  sprint?: boolean;
  /** Stay off anything players can destroy. */
  permanentOnly?: boolean;
}

/** A drop onto terrain that costs little health (metres). */
const MAX_JUMP_DOWN = 8;
/** How far ahead a bot making straight for its goal looks before stepping (metres). */
const EDGE_LOOK = 1.5;
/** Turns (radians) tried when straight ahead is a long way down. */
const DETOURS = [0, 0.8, -0.8, 1.6, -1.6];
/** Searches this long (cells) cover the island. */
const MAX_NODES = 20000;

export class Travel {
  private steps: NavStep[] = [];
  private index = 0;
  private to: Vec3 | null = null;
  private from = v3();
  private permanent = false;
  private partial = false;
  private climbed = false;
  private version = -1;
  private plannedAt = -Infinity;
  private calledAt = -Infinity;
  private mark = v3();
  private markAt = 0;
  private stalls = 0;
  private detour: { x: number; z: number; until: number } | null = null;
  private duckUntil = 0;
  /** A spot that proved impassable; routes keep clear of it for a while. */
  private avoid: { x: number; z: number; until: number } | null = null;

  /** The points still ahead. */
  get path(): Vec3[] {
    return this.steps.slice(this.index).map((s) => v3(s.x, s.y, s.z));
  }

  clear(): void {
    this.steps = [];
    this.index = 0;
    this.to = null;
    this.stalls = 0;
    this.detour = null;
  }

  /** Heads for `to`, planning when needed and filling in the movement part of `intent`. */
  go(frame: Frame, actor: Actor, intent: Intent, to: Vec3, options: TravelOptions = {}): TravelState {
    const radius = options.radius ?? 1.2;
    const { sim, time } = frame;
    const flat = distXZ(actor.pos, to);
    if (flat <= radius && (Math.abs(actor.pos.y - to.y) < 1.6 || actor.move === 'swim')) return 'arrived';
    if (time - this.calledAt > 0.3) {
      this.mark = v3(actor.pos.x, actor.pos.y, actor.pos.z);
      this.markAt = time;
    }
    this.calledAt = time;
    // The last couple of metres over open ground need no route.
    const dy = Math.abs(actor.pos.y - to.y);
    if (flat < 2.5 && dy < 0.6 && canStep(sim, actor.pos, to.x - actor.pos.x, to.z - actor.pos.z, flat)) {
      const speed = Math.min(1, Math.max(0.35, flat)) / flat;
      intent.moveX = (to.x - actor.pos.x) * speed;
      intent.moveZ = (to.z - actor.pos.z) * speed;
      return 'moving';
    }

    const permanent = options.permanentOnly === true;
    let stale =
      !this.to ||
      permanent !== this.permanent ||
      distXZ(this.to, to) > Math.max(1.5, flat * 0.15) ||
      Math.abs(this.to.y - to.y) > 2 ||
      this.index >= this.steps.length;
    // Fallen off the route (off a bridge, say): the old plan leads nowhere from down here.
    const ahead = this.steps[this.index];
    if (ahead && actor.grounded && actor.pos.y < Math.min(this.from.y, ahead.y) - 2) stale = true;
    // Replan at once when the route is no longer there.
    if (!stale && sim.world.version !== this.version && actor.grounded) {
      // A broken route is left unrecorded: a search put off this tick is asked for again.
      if (sim.nav.pathValid(actor.pos, this.steps.slice(this.index), { permanentOnly: permanent })) this.version = sim.world.version;
      else stale = true;
    }
    if (stale) {
      if (frame.paths > 0 && time - this.plannedAt > 0.25) {
        frame.paths--;
        if (!this.plan(frame, actor, to, permanent)) return 'failed';
      } else if (this.index >= this.steps.length) {
        return 'waiting';
      }
    }
    // Somewhere the grid sees no way out of (say, on someone's ramp): make for the goal regardless.
    if (this.sealed(sim, actor)) return this.scramble(frame, actor, intent, to);
    return this.follow(frame, actor, intent, radius, options.sprint === true);
  }

  /** Whether the last plan led nowhere at all, and not from too high up to simply walk on. */
  private sealed(sim: Sim, actor: Actor): boolean {
    if (!this.partial || this.steps.length !== 1 || distXZ(this.steps[0]!, this.from) > 1) return false;
    return actor.grounded && this.from.y - sim.world.terrain.heightAt(this.from.x, this.from.z) < MAX_JUMP_DOWN;
  }

  /** Heads straight for `to`, taking whatever hop or drop lies between. */
  private scramble(frame: Frame, actor: Actor, intent: Intent, to: Vec3): TravelState {
    const dx = to.x - actor.pos.x;
    const dz = to.z - actor.pos.z;
    const d = Math.max(1e-6, Math.hypot(dx, dz));
    // Round the edge of a long drop where there is a way to; straight on where there is none.
    const turn =
      DETOURS.find((a) => {
        const x = (dx * Math.cos(a) - dz * Math.sin(a)) / d;
        const z = (dx * Math.sin(a) + dz * Math.cos(a)) / d;
        const below = frame.sim.world.groundAt(actor.pos.x + x * EDGE_LOOK, actor.pos.z + z * EDGE_LOOK, actor.pos.y + 1, MOVEMENT.radius).y;
        return actor.pos.y - below <= MAX_JUMP_DOWN;
      }) ?? 0;
    intent.moveX = (dx * Math.cos(turn) - dz * Math.sin(turn)) / d;
    intent.moveZ = (dx * Math.sin(turn) + dz * Math.cos(turn)) / d;
    // Clear of the spot: plan afresh from wherever this has led.
    if (distXZ(actor.pos, this.from) > 2 || Math.abs(actor.pos.y - this.from.y) > 1.5) this.to = null;
    return this.unstick(frame, actor, intent);
  }

  private plan(frame: Frame, actor: Actor, to: Vec3, permanentOnly: boolean): boolean {
    const nav = frame.sim.nav;
    const avoid = this.avoid && frame.time < this.avoid.until ? this.avoid : null;
    const cost = avoid ? (x: number, z: number) => (Math.hypot(x - avoid.x, z - avoid.z) < 2.5 ? 25 : 0) : undefined;
    const path = nav.findPath(actor.pos, to, { permanentOnly, maxNodes: MAX_NODES, allowPartial: true, cost });
    this.plannedAt = frame.time;
    this.version = frame.sim.world.version;
    this.permanent = permanentOnly;
    this.to = v3(to.x, to.y, to.z);
    this.steps = path ?? [];
    this.index = 0;
    this.from = v3(actor.pos.x, actor.pos.y, actor.pos.z);
    this.climbed = false;
    const end = this.steps[this.steps.length - 1];
    this.partial = !end || distXZ(end, to) > 3;
    return this.steps.length > 0;
  }

  private follow(frame: Frame, actor: Actor, intent: Intent, radius: number, sprint: boolean): TravelState {
    const pos = actor.pos;
    this.climbed ||= actor.move === 'mantle';
    let step = this.steps[this.index];
    while (step) {
      const next = this.steps[this.index + 1];
      const dx = step.x - pos.x;
      const dz = step.z - pos.z;
      const d = Math.hypot(dx, dz);
      const level = actor.move === 'swim' || (actor.grounded && Math.abs(pos.y - step.y) < 0.6);
      // Climbs and drops have to start from the right spot; elsewhere corners can be cut a little.
      const precise = next !== undefined && next.link !== 'walk' && next.link !== 'swim';
      const passed = !precise && d < 1 && (step.x - this.from.x) * dx + (step.z - this.from.z) * dz <= 0;
      if (!level || (d >= (precise ? 0.22 : next ? 0.45 : 0.3) && !passed)) break;
      // Nor on the way onto a ramp or stair: cut that corner and the way up can run into its side.
      if (next && d >= 0.22 && Math.abs(next.y - step.y) > 0.6 && !frame.sim.nav.pathValid(pos, [next], { permanentOnly: this.permanent })) break;
      this.from = v3(step.x, step.y, step.z);
      this.index++;
      this.climbed = false;
      step = this.steps[this.index];
    }
    if (!step) return this.partial && this.to && distXZ(pos, this.to) > radius + 2.5 ? 'failed' : 'arrived';

    const next = this.steps[this.index + 1];
    const dx = step.x - pos.x;
    const dz = step.z - pos.z;
    const d = Math.max(1e-6, Math.hypot(dx, dz));
    const amount = Math.min(1, Math.max(0.35, d));
    intent.moveX = (dx / d) * amount;
    intent.moveZ = (dz / d) * amount;
    intent.crouch ||= step.crouch === true;
    intent.sprint = sprint && step.link === 'walk' && (d > 3 || (next?.link === 'walk' && !step.crouch));
    if (step.link === 'mantle') {
      intent.faceMove = true;
      // A ledge is only caught by someone looking roughly at it.
      const aligned = Math.abs(wrapAngle(yawFromDir(dx, dz) - actor.yaw)) < 0.7;
      intent.jump = !this.climbed && actor.move !== 'mantle' && aligned && frame.tick % 8 === 0;
    }
    return this.unstick(frame, actor, intent);
  }

  /** Escalates when the body stops making headway: hop and sidestep, reroute, give up. */
  private unstick(frame: Frame, actor: Actor, intent: Intent): TravelState {
    const time = frame.time;
    if (time - this.markAt >= 1.2) {
      const moved = distXZ(actor.pos, this.mark) + Math.abs(actor.pos.y - this.mark.y);
      this.mark = v3(actor.pos.x, actor.pos.y, actor.pos.z);
      this.markAt = time;
      if (moved > 2.5) {
        this.stalls = 0;
      } else if (moved < 0.7 && actor.move !== 'mantle' && !actor.use) {
        this.stalls++;
        if (this.stalls >= 4) {
          this.clear();
          return 'failed';
        }
        const side = this.stalls % 2 === 0 ? 1 : -1;
        this.detour = { x: -intent.moveZ * side, z: intent.moveX * side, until: time + 0.45 };
        intent.jump = true;
        if (findInteraction(frame.sim, actor)?.kind === 'door') intent.buttons.interactPressed = true;
        if (this.stalls >= 2) {
          // Not something to hop over, then: perhaps something overhead, or a wall built across the way.
          this.duckUntil = time + 1.2;
          this.avoid = { x: actor.pos.x + intent.moveX, z: actor.pos.z + intent.moveZ, until: time + 30 };
          this.to = null;
        }
      }
    }
    if (time < this.duckUntil) {
      intent.crouch = true;
      intent.faceMove = true;
      if (frame.tick % 36 === 0) intent.buttons.meleePressed = true;
    }
    if (this.detour && time < this.detour.until) {
      intent.moveX = this.detour.x;
      intent.moveZ = this.detour.z;
      intent.sprint = false;
    }
    return 'moving';
  }
}
