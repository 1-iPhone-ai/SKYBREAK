/** Dropping from the ship, steering the wingsuit and getting out from under a falling tower. */
import { clamp, distXZ, forwardXZ, v3, yawFromDir, type Vec3 } from '../../shared/math';
import type { Rng } from '../../shared/rng';
import { canExitFlight } from '../../sim/match/flight';
import type { Sim } from '../../sim/sim';
import type { Bot } from '../bot';
import type { Frame, Intent } from '../frame';
import { footing } from '../spatial';
import type { Goal } from './goal';

/** Share of the candidate spots at a quiet landmark that are still considered. */
const QUIET_SHARE = 0.1;

/**
 * Where each bot of a lobby means to drop, dealt before anyone acts: supply
 * points with room between them, so no bot needs to learn another's plans.
 */
export function dealDrops(sim: Sim, count: number, rng: Rng): Vec3[] {
  const supplies = [...sim.map.caches, ...sim.map.lootSpots];
  const quiet = sim.map.landmarks.filter((l) => l.quiet);
  const dealt: Vec3[] = [];
  while (dealt.length < count) {
    // A few points across the landmarks and the wilds; take the one with the most room.
    let goal = v3(rng.float(-60, 60), sim.world.terrain.heightAt(0, 0), rng.float(-60, 60));
    let room = -1;
    for (let i = 0; i < 14 && supplies.length > 0; i++) {
      const mark = sim.map.landmarks.length > 0 && rng.chance(0.45) ? rng.pick(sim.map.landmarks) : null;
      const near = mark ? supplies.filter((s) => distXZ(s, mark) <= mark.radius) : supplies;
      const spot = rng.pick(near.length > 0 ? near : supplies);
      // It is out of the way, so room alone would favour it: pass most of it over.
      if (quiet.some((l) => distXZ(spot, l) <= l.radius) && !rng.chance(QUIET_SHARE)) continue;
      const space = Math.min(170, ...dealt.map((d) => distXZ(spot, d))) + rng.float(0, 30);
      if (space <= room) continue;
      room = space;
      goal = v3(spot.x, spot.y, spot.z);
    }
    dealt.push(goal);
  }
  return dealt;
}

/** Ship jump, freefall and glide, including glides off a tower. */
export class DropGoal implements Goal {
  readonly name = 'drop';
  reason = '';
  private target: Vec3 | null = null;
  private jumpAt = 0;
  private dropping = false;

  score(bot: Bot, frame: Frame): number {
    const move = bot.actor.move;
    if (move === 'transport' || move === 'freefall' || move === 'glide') return 1000;
    // Down: the next glide gets a fresh landing spot.
    if (this.dropping && bot.actor.grounded) {
      this.dropping = false;
      this.target = null;
    }
    return 0;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const actor = bot.actor;
    this.dropping = true;
    const target = (this.target ??= this.choose(bot, frame));
    const dx = target.x - actor.pos.x;
    const dz = target.z - actor.pos.z;
    const d = Math.hypot(dx, dz);
    const yaw = yawFromDir(dx, dz);
    const height = Math.max(1, actor.pos.y - target.y);
    intent.engage = 'none';

    if (actor.move === 'transport') {
      const flight = frame.sim.flight;
      intent.view = { yaw, pitch: -0.3 };
      if (flight && flight.t >= this.jumpAt && canExitFlight(frame.sim)) intent.buttons.jumpPressed = true;
      return;
    }
    if (actor.move === 'freefall') {
      // Too far to reach by falling: open the wingsuit now.
      if (d > height * 0.9 && frame.tick % 6 === 0) intent.buttons.jumpPressed = true;
      const push = clamp((d - 3) / 30, 0, 1);
      if (d > 1) {
        intent.moveX = (dx / d) * push;
        intent.moveZ = (dz / d) * push;
      }
      intent.view = { yaw, pitch: d < height * 0.45 ? -1.2 : -0.6 };
      return;
    }
    // Gliding: heading follows the view; spiral or dive away spare height.
    const spiral = d < 12 && height > 10;
    const heading = spiral ? yaw + Math.PI / 2 : yaw;
    const dive = !spiral && height > d * 0.6 + 8;
    const brake = spiral || (d < 20 && height < 8);
    const forward = forwardXZ(heading);
    const push = dive ? 1 : brake ? -1 : 0;
    intent.moveX = forward.x * push;
    intent.moveZ = forward.z * push;
    intent.view = { yaw: heading, pitch: dive ? -1.15 : -0.15 };
  }

  private choose(bot: Bot, frame: Frame): Vec3 {
    const { sim } = frame;
    const rng = bot.rng;
    const actor = bot.actor;
    const flight = sim.flight;
    if (actor.move !== 'transport' || !flight) {
      // A glide from a tower: where the ride was for, else somewhere open a short way ahead.
      if (bot.glideTo) {
        const to = bot.glideTo;
        bot.glideTo = null;
        return to;
      }
      for (let i = 0; i < 12; i++) {
        const angle = rng.float(0, Math.PI * 2);
        const range = rng.float(30, 70);
        const spot = footing(sim, actor.pos.x + Math.cos(angle) * range, actor.pos.z + Math.sin(angle) * range, 20);
        if (spot && !sim.env.fallWarning(spot) && !sim.storm?.isOutside(spot.x, spot.z)) return spot;
      }
      return v3(actor.pos.x, sim.world.terrain.heightAt(actor.pos.x, actor.pos.z), actor.pos.z);
    }

    const goal = bot.dropSpot;
    const mark = sim.map.landmarks.find((m) => distXZ(goal, m) <= m.radius);
    this.reason = `dropping at ${mark?.name ?? 'the wilds'}`;

    // Jump a little before the ship passes closest to it.
    const vx = (flight.to.x - flight.from.x) / flight.duration;
    const vz = (flight.to.z - flight.from.z) / flight.duration;
    const closest = ((goal.x - flight.from.x) * vx + (goal.z - flight.from.z) * vz) / (vx * vx + vz * vz);
    this.jumpAt = clamp(closest - rng.float(0.2, 2.5), 0, flight.duration);
    return goal;
  }
}

/** Gets out of a warned fall footprint and off a tower that is going down. */
export class EvadeGoal implements Goal {
  readonly name = 'evade';
  reason = '';
  private escape: Vec3 | null = null;

  score(bot: Bot, frame: Frame): number {
    const actor = bot.actor;
    if (actor.autoDeploy && (actor.grounded || actor.move === 'air')) {
      this.reason = 'the tower under me is going down';
      return 900;
    }
    if (frame.sim.env.fallWarning(actor.pos)) {
      this.reason = 'a tower is falling here';
      return 900;
    }
    this.escape = null;
    return 0;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const actor = bot.actor;
    const { sim } = frame;
    intent.engage = 'none';
    if (actor.autoDeploy) {
      // Off the mast and open the wingsuit.
      const tower = sim.map.towers
        .map((t) => ({ t, d: distXZ(t.base, actor.pos) }))
        .sort((a, b) => a.d - b.d)[0]?.t;
      if (tower) {
        const dx = actor.pos.x - tower.base.x;
        const dz = actor.pos.z - tower.base.z;
        const d = Math.hypot(dx, dz) || 1;
        intent.moveX = dx / d;
        intent.moveZ = dz / d;
      }
      intent.faceMove = true;
      intent.jump = frame.tick % 10 === 0;
      return;
    }
    if (!this.escape || sim.env.fallWarning(this.escape)) this.escape = this.wayOut(bot, frame);
    if (!this.escape) return;
    const dx = this.escape.x - actor.pos.x;
    const dz = this.escape.z - actor.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    intent.moveX = dx / d;
    intent.moveZ = dz / d;
    intent.sprint = true;
    intent.faceMove = true;
  }

  private wayOut(bot: Bot, frame: Frame): Vec3 | null {
    const pos = bot.actor.pos;
    for (const range of [7, 12, 18, 26]) {
      for (let i = 0; i < 8; i++) {
        const angle = (i / 8) * Math.PI * 2 + bot.id;
        const spot = footing(frame.sim, pos.x + Math.cos(angle) * range, pos.z + Math.sin(angle) * range, pos.y);
        if (spot && !frame.sim.env.fallWarning(spot)) return spot;
      }
    }
    return null;
  }
}
