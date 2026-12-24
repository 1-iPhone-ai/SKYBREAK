/**
 * The practice course's other contestants. They are ordinary actors driven by
 * commands: targets walk their lanes, and a rival works the first mast's lift.
 */
import type { PracticeLayout } from '../map/types';
import { distXZ, v3, yawFromDir, type Vec3 } from '../shared/math';
import type { Sim } from '../sim/sim';
import { MOVEMENT, PRACTICE } from '../sim/tuning';
import { idleCommand, type Actor, type ActorCommand } from '../sim/types';

const EAST = yawFromDir(1, 0);
const WEST = yawFromDir(-1, 0);
/** Height below the perch at which the rival starts steering out of the lift. */
const BOARD_LEAD = 9;
type Point = { x: number; z: number };

/** Heads for a point at a fraction of running speed. */
function headFor(actor: Actor, to: Point, throttle = 1): ActorCommand {
  const cmd = idleCommand(yawFromDir(to.x - actor.pos.x, to.z - actor.pos.z), 0);
  cmd.moveY = throttle;
  return cmd;
}

/** Wingsuit with the brake held, turning toward a point: it spirals down onto it. */
function glideTo(actor: Actor, to: Point): ActorCommand {
  return headFor(actor, to, -1);
}

const jump = (actor: Actor): ActorCommand => ({ ...idleCommand(actor.yaw, 0), jumpPressed: true, jumpHeld: true });

/** Air-steers onto a spot, pushing back against the drift once over it. */
function approach(actor: Actor, to: Point): ActorCommand {
  if (distXZ(actor.pos, to) > 1.2) return headFor(actor, to);
  const { vel, pos } = actor;
  if (Math.hypot(vel.x, vel.z) < 0.5) return idleCommand(actor.yaw, 0);
  return headFor(actor, { x: pos.x - vel.x, z: pos.z - vel.z });
}

/** A moving (or standing) target. */
export class Patrol {
  private outbound = true;
  readonly homeYaw = WEST;

  constructor(
    readonly actor: Actor,
    private readonly lane: PracticeLayout['targets'][number],
  ) {}

  get home(): Vec3 {
    return this.lane.a;
  }

  reset(): void {
    this.outbound = true;
  }

  command(): ActorCommand {
    const { a, b, speed } = this.lane;
    if (speed === 0) return idleCommand(WEST, 0);
    if (distXZ(this.actor.pos, this.outbound ? b : a) < 0.3) this.outbound = !this.outbound;
    return headFor(this.actor, this.outbound ? b : a, speed / MOVEMENT.runSpeed);
  }
}

type Stage = 'walk' | 'ride' | 'board' | 'perch' | 'step' | 'glide' | 'rest' | 'bail' | 'post';

/**
 * Rides the lift to the perch, waits, glides down and goes again. When the mast
 * gives way it takes to the wingsuit (or walks the new bridge) and holds a spot
 * among the rocks on the far bank, strafing in and out of cover.
 */
export class Rival {
  private stage: Stage = 'walk';
  private timer = 0;
  /** Next point of the fallen span to walk to. */
  private leg = 0;

  constructor(
    private readonly sim: Sim,
    readonly actor: Actor,
  ) {}

  private get standing(): boolean {
    return this.sim.env.towers[this.sim.map.practice.breakTower]!.phase === 'standing';
  }

  /** Where it is put back after being downed. */
  get home(): Vec3 {
    return this.standing ? this.sim.map.practice.rival.spawn : this.post();
  }

  get homeYaw(): number {
    return this.standing ? this.sim.map.practice.rival.spawnYaw : WEST;
  }

  reset(): void {
    this.stage = this.standing ? 'walk' : 'post';
    this.timer = 0;
  }

  command(dt: number): ActorCommand {
    if (!this.standing && this.stage !== 'post') this.stage = 'bail';
    const actor = this.actor;
    const tower = this.sim.map.towers[this.sim.map.practice.breakTower]!;
    const lift = tower.updraft;
    const perch = this.sim.env.liftInfo()[tower.id]?.perch;
    this.timer -= dt;

    switch (this.stage) {
      case 'walk':
        if (actor.inUpdraft) this.stage = 'ride';
        return headFor(actor, lift);
      case 'ride':
        // Leaving the column takes a moment, so start while still below the deck.
        if (!perch || actor.pos.y > perch.y - BOARD_LEAD) this.stage = 'board';
        return idleCommand(EAST, 0);
      case 'board':
        if (!perch) break;
        if (actor.move === 'ground' && actor.pos.y > perch.y - 0.5) {
          this.stage = 'perch';
          this.timer = PRACTICE.perchTime;
        } else if (!actor.inUpdraft && actor.vel.y < 0 && actor.pos.y < perch.y - 2) {
          // Missed the deck: open the suit rather than fall.
          this.stage = actor.move === 'ground' ? 'rest' : 'glide';
          return jump(actor);
        }
        return approach(actor, perch);
      case 'perch':
        if (this.timer <= 0) this.stage = 'step';
        return idleCommand(EAST, 0);
      case 'step':
        if (actor.move === 'glide') this.stage = 'glide';
        else if (actor.move === 'air' && actor.inUpdraft) return jump(actor);
        return headFor(actor, lift);
      case 'glide':
        if (actor.move === 'ground') {
          this.stage = 'rest';
          this.timer = PRACTICE.restTime;
        }
        return glideTo(actor, this.sim.map.practice.rival.spawn);
      case 'rest':
        if (this.timer <= 0) this.stage = 'walk';
        return idleCommand(actor.yaw, 0);
      case 'bail':
        return this.bail(tower.base.y);
      case 'post': {
        if (distXZ(actor.pos, this.post()) > 5) {
          this.stage = 'bail';
          break;
        }
        const cmd = idleCommand(WEST, 0);
        cmd.moveX = Math.floor(this.sim.match.time / 1.5) % 2 === 0 ? 0.3 : -0.3;
        return cmd;
      }
    }
    return idleCommand(actor.yaw, 0);
  }

  /** A spot among the far bank's rocks, just south of where the span lands. */
  private post(): Vec3 {
    const { breakTower, zones } = this.sim.map.practice;
    const tower = this.sim.map.towers[breakTower]!;
    const end = tower.falls[this.sim.env.towers[breakTower]!.direction ?? 0].path.at(-1)!;
    return v3(zones.cover.maxX - 1.5, tower.base.y, end.z + 2);
  }

  private bail(ground: number): ActorCommand {
    const actor = this.actor;
    const post = this.post();
    if (actor.move === 'glide') return glideTo(actor, post);
    // High up: one press leaves the perch, the next opens the suit.
    if (actor.pos.y > ground + 4) return jump(actor);
    if (actor.move !== 'ground') return idleCommand(actor.yaw, 0);
    if (distXZ(actor.pos, post) < 1) {
      this.stage = 'post';
      return idleCommand(WEST, 0);
    }
    const { breakTower } = this.sim.map.practice;
    const path = this.sim.env.fallenPaths().find((p) => p.tower === breakTower)?.path;
    const farBank = this.sim.map.towers[breakTower]!.falls[this.sim.env.towers[breakTower]!.direction ?? 0].path.at(-1)!.x - 1;
    if (actor.pos.x >= farBank) return headFor(actor, post);
    // Still on the near bank: wait for the mast to land, then walk it.
    if (!path) return idleCommand(EAST, 0);
    if (this.leg < path.length - 1 && distXZ(actor.pos, path[this.leg]!) < 1) this.leg++;
    return headFor(actor, path[this.leg]!);
  }
}
