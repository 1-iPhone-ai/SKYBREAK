/** Staying ahead of the storm, and otherwise moving about looking for trouble or supplies. */
import { dist, distXZ, v3, type Vec3 } from '../../shared/math';
import type { TowerDef } from '../../map/types';
import { MOVEMENT, WEAPONS } from '../../sim/tuning';
import { canUseHands, equippedWeapon } from '../../sim/combat/handling';
import type { Sim } from '../../sim/sim';
import type { Actor } from '../../sim/types';
import { totalRounds } from '../arms';
import type { Bot } from '../bot';
import { endgame, type Frame, type Intent } from '../frame';
import { footing, inArena } from '../spatial';
import type { Goal } from './goal';
import { canHit, deckUnder, rideLift, standing } from './towers';

interface Route {
  kind: 'direct' | 'trail' | 'lift' | 'bridge';
  seconds: number;
  tower?: TowerDef;
  brace?: 0 | 1;
}

/** The safe circle the storm is closing to (or holding), if there is a storm. */
export function comingCircle(sim: Sim): { x: number; z: number; radius: number } | null {
  const s = sim.storm?.state;
  return s ? (s.next ?? { x: s.center.x, z: s.center.z, radius: s.radius }) : null;
}

/** Fair running pace over real ground, detours included. */
const PACE = MOVEMENT.runSpeed * 0.85;

/** The tower whose deck the actor is on, or whose lift is carrying it. */
function aloft(sim: Sim, actor: Actor): TowerDef | null {
  if (!actor.inUpdraft) return deckUnder(sim, actor);
  return sim.map.towers.find((t) => distXZ(actor.pos, t.updraft) <= t.updraft.radius + 1) ?? null;
}

export class StormGoal implements Goal {
  readonly name = 'storm';
  reason = '';
  private home: Vec3 | null = null;
  private cycle = -1;
  private route: Route | null = null;
  private routedAt = 0;
  private version = -1;

  score(bot: Bot, frame: Frame): number {
    const storm = frame.sim.storm;
    if (!storm || frame.arena) return 0;
    const s = storm.state;
    const pos = bot.actor.pos;
    const circle = comingCircle(frame.sim)!;
    // Once on the way, carry on well inside: stopping at the line invites straying back over it.
    const short = distXZ(pos, circle) - circle.radius * (bot.goal === this ? 0.65 : 0.85);
    const outside = storm.isOutside(pos.x, pos.z);
    if (!outside && short <= 0) return 0;

    // Seconds until the edge stops moving.
    const phase = storm.schedule[Math.max(0, s.cycle - 1)]!;
    const available =
      s.stage === 'loot' ? s.timeLeft + phase.warn + phase.close : s.stage === 'warn' ? s.timeLeft + phase.close : s.timeLeft;
    const need = Math.max(0, short) / PACE;
    const margin = 6 + (1 - bot.personality.risk) * 24;
    if (outside) {
      this.reason = 'caught in the storm';
      return 90;
    }
    this.reason = 'getting ahead of the storm';
    if (need + margin >= available) return 74;
    if (s.stage !== 'loot' && need + margin * 2 >= available) return 42;
    return s.stage === 'loot' ? 0 : 20;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const { sim, time } = frame;
    const storm = sim.storm;
    if (!storm) return;
    const actor = bot.actor;
    const home = this.destination(bot, frame);
    const changed = sim.world.version !== this.version;
    // Aloft (on a deck or in a lift) only the wind leads anywhere: an older plan made on foot is no use.
    const stranded = this.route !== null && this.route.kind !== 'lift' && aloft(sim, actor) !== null;
    if (!this.route || stranded || time - this.routedAt > 12 || (changed && time - this.routedAt > 1)) {
      if (frame.paths > 0) {
        this.route = this.plan(bot, frame, home);
        this.routedAt = time;
        this.version = sim.world.version;
      }
    }
    const route = this.route;
    this.reason = `${storm.isOutside(actor.pos.x, actor.pos.z) ? 'caught in the storm' : 'beating the storm'}, ${route ? this.describe(route) : 'on foot'}`;
    if (route?.kind === 'lift' && route.tower && standing(sim, route.tower.id)) {
      bot.glideTo = home;
      rideLift(bot, frame, intent, route.tower, home, route.tower.updraft.y1 - 8, true);
      return;
    }
    if (route?.kind === 'bridge' && route.tower && standing(sim, route.tower.id) && this.breakBridge(bot, frame, intent, route)) return;
    const state = bot.travel.go(frame, actor, intent, home, { radius: 3, sprint: true, permanentOnly: route?.kind === 'trail' });
    if (state === 'arrived' || state === 'failed') {
      this.home = null;
      this.route = null;
    }
  }

  /** A spot well inside the coming circle, kept for the whole cycle. */
  private destination(bot: Bot, frame: Frame): Vec3 {
    const s = frame.sim.storm!.state;
    const circle = comingCircle(frame.sim)!;
    if (this.home && this.cycle === s.cycle) return this.home;
    this.cycle = s.cycle;
    this.route = null;
    const nav = frame.sim.nav;
    for (let i = 0; i < 6; i++) {
      // Lean toward the near side of the circle.
      const inward = Math.atan2(bot.actor.pos.z - circle.z, bot.actor.pos.x - circle.x) + bot.rng.float(-1.2, 1.2);
      const range = circle.radius * bot.rng.float(0.1, 0.7);
      const x = circle.x + Math.cos(inward) * range;
      const z = circle.z + Math.sin(inward) * range;
      const spot = nav.nearest(v3(x, frame.sim.world.terrain.heightAt(x, z), z));
      if (spot) return (this.home = spot);
    }
    return (this.home = v3(circle.x, frame.sim.world.terrain.heightAt(circle.x, circle.z), circle.z));
  }

  /** Compares running, the permanent trail, a lift and glide, and bringing a tower down as a bridge. */
  private plan(bot: Bot, frame: Frame, home: Vec3): Route {
    const { sim } = frame;
    const actor = bot.actor;
    const pos = actor.pos;
    // Up on a perch the way out is through the wind, however near or far home is.
    const up = aloft(sim, actor);
    if (up) return { kind: 'lift', seconds: 5 + distXZ(up.updraft, home) / MOVEMENT.glideSpeed, tower: up };
    frame.paths--;
    const path = sim.nav.findPath(pos, home, { maxNodes: 20000, allowPartial: true });
    const end = path?.[path.length - 1];
    const complete = end !== undefined && distXZ(end, home) < 4;
    const direct: Route = { kind: 'direct', seconds: complete ? sim.nav.pathTime(pos, path!) : Infinity };
    let best = direct;

    for (const tower of sim.map.towers) {
      if (!standing(sim, tower.id)) continue;
      const toLift = distXZ(pos, tower.updraft);
      const glide = distXZ(tower.updraft, home);
      if (toLift > 45 || glide > 120 || glide < 25) continue;
      const seconds = toLift / PACE + 5 + glide / MOVEMENT.glideSpeed;
      if (seconds < best.seconds - 3) best = { kind: 'lift', seconds, tower };
    }

    const bridge = this.bridgeRoute(bot, frame, home);
    if (bridge && bridge.seconds < best.seconds - 8) best = bridge;

    // Bridges that can be shot away are not for the cautious. This second search does not wait
    // for the tick's allowance: below forty bots it is a single one, spent on the first.
    if (best === direct && (!complete || bot.personality.risk < 0.35)) {
      frame.paths--;
      const trail = sim.nav.findPath(pos, home, { maxNodes: 20000, permanentOnly: true });
      if (trail) {
        const seconds = sim.nav.pathTime(pos, trail);
        if (seconds <= direct.seconds * 1.25) best = { kind: 'trail', seconds };
      }
    }
    return best;
  }

  private bridgeRoute(bot: Bot, frame: Frame, home: Vec3): Route | null {
    const { sim } = frame;
    const actor = bot.actor;
    if (totalRounds(actor) < 15) return null;
    let best: Route | null = null;
    for (const tower of sim.map.towers) {
      if (!standing(sim, tower.id) || distXZ(actor.pos, tower.base) > 90) continue;
      for (const brace of [0, 1] as const) {
        const path = tower.falls[brace].path;
        const a = path[0];
        const b = path[path.length - 1];
        if (!a || !b) continue;
        const [entry, exit] = dist(actor.pos, a) < dist(actor.pos, b) ? [a, b] : [b, a];
        // Time to shoot the brace out, wait for the fall and cross.
        const weapon = equippedWeapon(actor);
        const shooting = weapon ? (160 / WEAPONS[weapon.id].damage) * WEAPONS[weapon.id].fireInterval + 1.5 : 4;
        const seconds = shooting + 5 + (distXZ(actor.pos, entry) + distXZ(entry, exit) + distXZ(exit, home)) / PACE;
        if (!best || seconds < best.seconds) best = { kind: 'bridge', seconds, tower, brace };
      }
    }
    return best;
  }

  /** Shoots out the brace from where it can be seen. False once it is done or cannot be. */
  private breakBridge(bot: Bot, frame: Frame, intent: Intent, route: Route): boolean {
    const info = frame.sim.env.braceInfo(route.tower!.id, route.brace!);
    if (!info) return false;
    const actor = bot.actor;
    // A swimmer cannot shoot, however clear the line: waiting there for it would never end.
    if (canUseHands(actor) && canHit(frame.sim, actor, info.pos, route.tower!.id, route.brace!)) {
      intent.shoot = info.pos;
      return true;
    }
    // Close in until the brace shows.
    const state = bot.travel.go(frame, actor, intent, v3(info.pos.x, route.tower!.base.y, info.pos.z), { radius: 8, sprint: true });
    if (state === 'arrived' || state === 'failed') {
      this.route = { kind: 'direct', seconds: 0 };
      return false;
    }
    return true;
  }

  private describe(route: Route): string {
    const name = { direct: 'running it', trail: 'by the permanent trail', lift: 'by lift and glide', bridge: 'by bringing a tower down' }[route.kind];
    return Number.isFinite(route.seconds) && route.seconds > 0 ? `${name} (${Math.round(route.seconds)} s)` : name;
  }
}

/** Nothing pressing: keep moving, toward people late on. */
export class RoamGoal implements Goal {
  readonly name = 'roam';
  reason = 'looking around';
  private to: Vec3 | null = null;
  private pauseUntil = 0;

  score(): number {
    return 6;
  }

  /** Drops the destination, so that the next stroll sets off somewhere new. */
  forget(): void {
    this.to = null;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const actor = bot.actor;
    const { time } = frame;
    if (time < this.pauseUntil && !endgame(frame.sim)) {
      intent.view = { yaw: actor.yaw + 0.025, pitch: -0.05 };
      return;
    }
    // A plan made before the circle moved may now lead out of it.
    const circle = comingCircle(frame.sim);
    if (this.to && circle && distXZ(this.to, circle) > circle.radius) this.to = null;
    this.to ??= this.next(bot, frame);
    const to = this.to;
    if (!to) return;
    const state = bot.travel.go(frame, actor, intent, to, { radius: 3, sprint: distXZ(actor.pos, to) > 35 });
    if (state === 'arrived' || state === 'failed') {
      this.to = null;
      // Patient bots hole up a while before moving on.
      this.pauseUntil = time + (state === 'arrived' ? bot.personality.patience * 16 : 0);
    } else if (frame.tick % 120 < 30) {
      // A glance to one side on the way.
      intent.look = v3(actor.pos.x + Math.cos(bot.id + frame.tick / 90) * 20, actor.pos.y + 1.5, actor.pos.z + Math.sin(bot.id + frame.tick / 90) * 20);
      intent.faceMove = false;
    }
  }

  private next(bot: Bot, frame: Frame): Vec3 | null {
    const { sim } = frame;
    const rng = bot.rng;
    const pos = bot.actor.pos;
    const arena = frame.arena;
    this.reason = 'looking around';
    if (arena) {
      this.reason = 'searching the arena';
      const angle = rng.float(0, Math.PI * 2);
      const range = arena.radius * rng.float(0.1, 0.8);
      const spot = footing(sim, arena.x + Math.cos(angle) * range, arena.z + Math.sin(angle) * range, pos.y);
      return inArena(arena, spot ?? v3(arena.x, pos.y, arena.z));
    }
    const circle = comingCircle(sim);
    if (circle && endgame(sim)) {
      this.reason = 'sweeping the last circle';
      const angle = rng.float(0, Math.PI * 2);
      const range = circle.radius * rng.float(0, 0.6);
      const x = circle.x + Math.cos(angle) * range;
      const z = circle.z + Math.sin(angle) * range;
      return sim.nav.nearest(v3(x, sim.world.terrain.heightAt(x, z), z));
    }
    // A supply point some way off, inside the circle.
    const spots = sim.map.lootSpots.filter((s) => {
      const d = distXZ(pos, s);
      return d > 25 && d < 140 && (!circle || distXZ(s, circle) < circle.radius);
    });
    if (spots.length > 0) {
      const s = rng.pick(spots);
      return v3(s.x, s.y, s.z);
    }
    const angle = rng.float(0, Math.PI * 2);
    const x = circle ? circle.x : pos.x + Math.cos(angle) * 30;
    const z = circle ? circle.z : pos.z + Math.sin(angle) * 30;
    return sim.nav.nearest(v3(x, sim.world.terrain.heightAt(x, z), z));
  }
}
