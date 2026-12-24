/**
 * One wind tower: its lift, its two braces, the committed collapse and landing.
 *
 * The collapse runs standing -> falling -> fallen exactly once. Braces vanish
 * the moment one breaks; mast and perch hold through the warning and give way
 * when the mast starts to drop; the landed sections appear in a single tick.
 */
import type { FallDef, TowerDef } from '../../map/types';
import { clone, distXZ, v3, type Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import { MOVEMENT, TOWER } from '../tuning';
import type { Actor, TowerState } from '../types';
import type { Collider } from '../world/collider';
import { damageStage } from './destruction';
import { pointInPolygon } from './geometry';

const STANDING_PART = 10;
const FALLEN_PART = 20;

/** Tilt from vertical: a slow creak through the warning, then an accelerating drop. */
export function fallAngle(clock: number, final: number): number {
  const lean = Math.min(TOWER.leanAngle, final);
  if (clock <= TOWER.warnTime) return lean * (clock / TOWER.warnTime) ** 2;
  const k = Math.min(1, (clock - TOWER.warnTime) / TOWER.fallTime);
  return lean + (final - lean) * k * k;
}

/** Centre of the perch deck: the widest thin platform in the upper half of the mast. */
function findPerch(def: TowerDef): Vec3 {
  let perch = v3(def.updraft.x, def.updraft.y1, def.updraft.z);
  let widest = 0;
  for (const c of def.standing) {
    const top = Math.max(c.y0, c.y1);
    const platform = Math.abs(c.y1 - c.y0) <= 1.5;
    if (!platform || top < def.base.y + def.height * 0.5 || c.hx * c.hz <= widest) continue;
    widest = c.hx * c.hz;
    perch = v3(c.x, top, c.z);
  }
  return perch;
}

export class Towerfall {
  readonly state: TowerState;
  /** Landed mast sections; empty until the tower has settled. */
  fallen: Collider[] = [];
  readonly perch: Vec3;
  private readonly braceIds: number[];
  private standingIds: number[];

  constructor(
    private readonly sim: Sim,
    readonly def: TowerDef,
    private readonly changed: () => void,
  ) {
    this.state = {
      id: def.id,
      phase: 'standing',
      braceHp: [TOWER.braceHp, TOWER.braceHp],
      direction: null,
      fallClock: 0,
      angle: 0,
      brokenBy: null,
    };
    this.perch = findPerch(def);
    this.standingIds = def.standing.map((c, i) => sim.world.add(c, { kind: 'tower', id: def.id, part: STANDING_PART + i }).id);
    this.braceIds = def.braces.map((b, i) => sim.world.add(b.collider, { kind: 'tower', id: def.id, part: i }).id);
  }

  /** The committed collapse, or null while the tower stands. */
  get fall(): FallDef | null {
    return this.state.direction === null ? null : this.def.falls[this.state.direction];
  }

  /** Seconds until the mast lands (0 when it is not falling). */
  get timeLeft(): number {
    return this.state.phase === 'falling' ? Math.max(0, TOWER.warnTime + TOWER.fallTime - this.state.fallClock) : 0;
  }

  inLift(pos: Vec3): boolean {
    return this.state.phase === 'standing' && this.inColumn(pos);
  }

  /** Damage to one brace. The first brace to break commits its direction for good. */
  hitBrace(brace: 0 | 1, amount: number, by: number | null, pos: Vec3): void {
    const s = this.state;
    if (s.phase !== 'standing') return;
    const before = damageStage(s.braceHp[brace], TOWER.braceHp);
    s.braceHp[brace] = Math.max(0, s.braceHp[brace] - amount);
    this.sim.emit({ type: 'braceHit', pos: clone(pos), tower: s.id, brace, by });
    if (s.braceHp[brace] <= 0) this.commit(brace, by);
    else if (damageStage(s.braceHp[brace], TOWER.braceHp) !== before) this.changed();
  }

  /** Advances the collapse; returns the landed colliders on the tick the mast settles. */
  step(dt: number): Collider[] | null {
    const s = this.state;
    const fall = this.fall;
    if (s.phase !== 'falling' || !fall) return null;
    s.fallClock += dt;
    // The tolerance keeps accumulated float error from adding a tick.
    if (s.fallClock >= TOWER.warnTime + TOWER.fallTime - 1e-6) return this.land(fall);
    s.angle = fallAngle(s.fallClock, fall.angle);
    if (s.fallClock >= TOWER.warnTime - 1e-6 && this.standingIds.length > 0) this.release();
    return null;
  }

  private commit(brace: 0 | 1, by: number | null): void {
    const s = this.state;
    // Lift queries require a standing tower, so the wind dies with this change.
    s.phase = 'falling';
    s.direction = brace;
    s.brokenBy = by;
    s.fallClock = 0;
    for (const a of this.riders()) this.grantGrace(a);
    for (const id of this.braceIds) this.sim.world.remove(id);
    this.sim.emit({ type: 'towerWarning', pos: clone(this.def.base), tower: s.id, direction: brace, by });
    const footprint = this.def.falls[brace].footprint;
    for (const a of this.sim.actors) {
      if (a.alive && a.move !== 'transport' && pointInPolygon(a.pos.x, a.pos.z, footprint)) {
        this.sim.emit({ type: 'notice', actor: a.id, text: 'Tower falling! Clear the landing zone' });
      }
    }
    this.changed();
  }

  /** Mast and perch give way: anyone still up there drops with a fresh glide window. */
  private release(): void {
    const riders = this.riders().map((a) => ({ a, perched: this.standsOnMast(a) }));
    for (const id of this.standingIds) this.sim.world.remove(id);
    this.standingIds = [];
    for (const { a, perched } of riders) {
      this.grantGrace(a);
      if (!perched) continue;
      a.grounded = false;
      a.move = 'air';
    }
    this.changed();
  }

  private land(fall: FallDef): Collider[] {
    if (this.standingIds.length > 0) this.release();
    const s = this.state;
    s.phase = 'fallen';
    s.fallClock = TOWER.warnTime + TOWER.fallTime;
    s.angle = fall.angle;
    this.fallen = fall.colliders.map((c, i) => this.sim.world.add(c, { kind: 'tower', id: s.id, part: FALLEN_PART + i }));
    this.changed();
    return this.fallen;
  }

  private inColumn(pos: Vec3): boolean {
    const u = this.def.updraft;
    return pos.y >= u.y0 - 0.1 && pos.y <= u.y1 && distXZ(pos, u) <= u.radius;
  }

  private standsOnMast(a: Actor): boolean {
    if (a.move !== 'ground' && a.move !== 'slide') return false;
    const ground = this.sim.world.groundAt(a.pos.x, a.pos.z, a.pos.y + 0.1, MOVEMENT.radius);
    return ground.collider !== null && this.standingIds.includes(ground.collider.id) && Math.abs(ground.y - a.pos.y) < 0.2;
  }

  /** Everyone the collapse could drop: in the lift, on the mast, or airborne nearby. */
  private riders(): Actor[] {
    return this.sim.actors.filter((a) => {
      if (!a.alive || a.move === 'transport') return false;
      if (this.inColumn(a.pos) || this.standsOnMast(a)) return true;
      const airborne = a.move === 'air' || a.move === 'freefall' || a.move === 'glide' || a.move === 'mantle';
      return airborne && Math.min(distXZ(a.pos, this.def.base), distXZ(a.pos, this.def.updraft)) <= TOWER.riderRadius;
    });
  }

  private grantGrace(a: Actor): void {
    a.deployWindow = Math.max(a.deployWindow, TOWER.riderGrace);
    a.autoDeploy = true;
  }
}
