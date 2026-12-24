/**
 * Storm schedule, zone selection and outside damage.
 *
 * Every circle is chosen when the match starts (see zones.ts), so the next one
 * can always be shown. The stages are: looting, a warning and a closing for each
 * cycle, the final squeeze, then "closed", where nowhere is safe and damage keeps
 * climbing until the match resolves. Time only passes through `step`.
 *
 * OWNER: match subsystem.
 */
import { clamp, clone, lerp, yawFromDir } from '../../shared/math';
import type { Sim } from '../sim';
import { STORM } from '../tuning';
import type { StormState } from '../types';
import { planZones, type ZoneCircle, type ZonePlan } from './zones';

export type { ZoneCircle, ZonePlan } from './zones';

export interface StormPhasePlan {
  /** 1..n for the warning/closing cycles, n+1 for the final squeeze. */
  cycle: number;
  /** Seconds the next circle is shown before the zone starts to move (0 for the final squeeze). */
  warn: number;
  close: number;
  /** Damage per second outside the safe zone while this phase runs. */
  dps: number;
  from: ZoneCircle;
  to: ZoneCircle;
}

/** What the HUD arrow and bots need to head for a circle. */
export interface ZoneDirection {
  /** Already inside the circle. */
  inside: boolean;
  /** Metres in a straight line to reach the circle; 0 when inside. */
  distance: number;
  /** World yaw toward the circle's centre (see shared/math). */
  yaw: number;
}

export function directionToCircle(circle: ZoneCircle, x: number, z: number): ZoneDirection {
  const dx = circle.x - x;
  const dz = circle.z - z;
  const d = Math.hypot(dx, dz);
  return { inside: d <= circle.radius, distance: Math.max(0, d - circle.radius), yaw: d > 1e-9 ? yawFromDir(dx, dz) : 0 };
}

/** Direction into the current safe zone, or null once there is none left. */
export function directionToSafety(state: StormState, x: number, z: number): ZoneDirection | null {
  if (state.stage === 'closed' || state.radius <= 0) return null;
  return directionToCircle({ x: state.center.x, z: state.center.z, radius: state.radius }, x, z);
}

/** Seconds from the start of the match until no safe area remains. */
export function stormDuration(): number {
  return STORM.cycles.reduce((t, c) => t + c.warn + c.close, STORM.lootTime + STORM.finalClose);
}

const EPS = 1e-6;

export class StormController {
  readonly state: StormState;
  /** [0] is the opening circle, [i] where cycle i closes to, and the last the final point. */
  readonly circles: readonly ZoneCircle[];
  /** Every cycle followed by the final squeeze, for the map screen. */
  readonly schedule: readonly StormPhasePlan[];
  /** How the circles were chosen, for diagnostics and tests. */
  readonly plan: ZonePlan;
  private closedTime = 0;
  private damageClock = 0;

  constructor(readonly sim: Sim) {
    this.plan = planZones(sim);
    const circles = this.plan.circles;
    this.circles = circles;
    const n = STORM.cycles.length;
    this.schedule = [
      ...STORM.cycles.map((c, i) => ({ cycle: i + 1, warn: c.warn, close: c.close, dps: c.dps, from: circles[i]!, to: circles[i + 1]! })),
      { cycle: n + 1, warn: 0, close: STORM.finalClose, dps: STORM.finalDps, from: circles[n]!, to: circles[n + 1]! },
    ];
    const opening = circles[0]!;
    this.state = {
      cycle: 0,
      stage: 'loot',
      timeLeft: STORM.lootTime,
      center: { x: opening.x, z: opening.z },
      radius: opening.radius,
      next: { ...circles[1]! },
      from: { ...opening },
      dps: 0,
    };
  }

  step(dt: number): void {
    if (this.sim.match.phase === 'ended') return;
    this.advance(dt);
    this.updateZone();
    this.damageClock += dt;
    while (this.damageClock >= STORM.damageInterval - EPS) {
      this.damageClock -= STORM.damageInterval;
      this.damageOutside();
    }
  }

  isOutside(x: number, z: number): boolean {
    if (this.state.stage === 'closed') return true;
    return Math.hypot(x - this.state.center.x, z - this.state.center.z) > this.state.radius;
  }

  directionToSafety(x: number, z: number): ZoneDirection | null {
    return directionToSafety(this.state, x, z);
  }

  private advance(dt: number): void {
    if (this.state.stage === 'closed') {
      this.closedTime += dt;
      return;
    }
    this.state.timeLeft -= dt;
    // Carry any overshoot into the next stage so the schedule never drifts.
    while (this.state.timeLeft <= EPS) {
      const overshoot = Math.max(0, -this.state.timeLeft);
      if (this.enterNextStage() === 'closed') {
        this.closedTime = overshoot;
        return;
      }
      this.state.timeLeft -= overshoot;
    }
  }

  private enterNextStage(): StormState['stage'] {
    const { stage, cycle } = this.state;
    const cycles = STORM.cycles.length;
    if (stage === 'loot') return this.beginStage('warn', 1);
    if (stage === 'warn') return this.beginStage('close', cycle);
    if (stage === 'close') return cycle < cycles ? this.beginStage('warn', cycle + 1) : this.beginStage('final', cycles + 1);
    return this.closeCompletely();
  }

  private beginStage(stage: 'warn' | 'close' | 'final', cycle: number): StormState['stage'] {
    const phase = this.schedule[cycle - 1]!;
    const s = this.state;
    s.stage = stage;
    s.cycle = cycle;
    s.timeLeft = stage === 'warn' ? phase.warn : phase.close;
    s.from = { ...phase.from };
    s.next = { ...phase.to };
    this.sim.emit({ type: 'stormPhase', stage, cycle });
    return stage;
  }

  private closeCompletely(): StormState['stage'] {
    const s = this.state;
    s.stage = 'closed';
    s.timeLeft = 0;
    s.from = { ...this.circles[this.circles.length - 1]! };
    s.next = null;
    this.sim.emit({ type: 'stormPhase', stage: 'closed', cycle: s.cycle });
    return s.stage;
  }

  /** Recomputes the circle and damage rate from the stage and the time left in it. */
  private updateZone(): void {
    const s = this.state;
    if ((s.stage === 'close' || s.stage === 'final') && s.next) {
      const k = clamp(1 - s.timeLeft / this.schedule[s.cycle - 1]!.close, 0, 1);
      s.center.x = lerp(s.from.x, s.next.x, k);
      s.center.z = lerp(s.from.z, s.next.z, k);
      s.radius = lerp(s.from.radius, s.next.radius, k);
    } else {
      s.center.x = s.from.x;
      s.center.z = s.from.z;
      s.radius = s.from.radius;
    }
    if (s.stage === 'closed') s.dps = STORM.finalDps + STORM.overtimeRampPerSecond * this.closedTime;
    else s.dps = s.stage === 'loot' ? 0 : this.schedule[s.cycle - 1]!.dps;
  }

  /** Queues one tick of storm damage; it ignores shields and credits nobody. */
  private damageOutside(): void {
    const amount = this.state.dps * STORM.damageInterval;
    if (amount <= 0) return;
    for (const a of this.sim.actors) {
      if (!a.alive || a.move === 'transport' || !this.isOutside(a.pos.x, a.pos.z)) continue;
      this.sim.queueDamage({
        target: a.id,
        amount,
        source: null,
        cause: 'storm',
        weapon: null,
        headshot: false,
        pos: clone(a.pos),
        sourcePos: clone(a.pos),
      });
    }
  }
}
