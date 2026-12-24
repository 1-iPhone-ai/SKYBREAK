/**
 * Breakable map structures: discrete damage states, rubble cover, and supports
 * whose loss brings down whatever rested on them. Only pending collapses cost
 * simulation time; debris is the renderer's business.
 */
import type { DestructibleDef } from '../../map/types';
import { clone, v3, type Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import { DESTRUCTIBLE } from '../tuning';
import type { DestructibleState } from '../types';
import { makeCollider, type Collider } from '../world/collider';
import { blocksWalkway } from './geometry';
import { evacuate } from './relocate';

/** 0 intact, 1 cracked, 2 badly damaged, 3 destroyed. */
export type DamageStage = 0 | 1 | 2 | 3;

export function damageStage(hp: number, maxHp: number): DamageStage {
  if (hp <= 0) return 3;
  const [cracked, failing] = DESTRUCTIBLE.damageStages;
  const health = hp / maxHp;
  return health > cracked ? 0 : health > failing ? 1 : 2;
}

export interface DestructionHost {
  /** Something visible changed. */
  changed(): void;
  /** Landed bridge sections that rubble must not clutter. */
  walkways(): readonly Collider[];
}

function centreOf(def: DestructibleDef): Vec3 {
  const sum = v3();
  for (const c of def.colliders) {
    sum.x += c.x;
    sum.y += (c.y0 + c.y1) / 2;
    sum.z += c.z;
  }
  const n = Math.max(1, def.colliders.length);
  return v3(sum.x / n, sum.y / n, sum.z / n);
}

export class Destruction {
  readonly states = new Map<number, DestructibleState>();
  private readonly defs = new Map<number, DestructibleDef>();
  private readonly pending: { id: number; timer: number; by: number | null }[] = [];

  constructor(
    private readonly sim: Sim,
    private readonly host: DestructionHost,
  ) {
    for (const def of sim.map.destructibles) {
      const colliderIds = def.colliders.map((c) => sim.world.add(c, { kind: 'destructible', id: def.id }).id);
      this.defs.set(def.id, def);
      this.states.set(def.id, { id: def.id, hp: def.hp, destroyed: false, colliderIds });
    }
  }

  damage(id: number, amount: number, by: number | null, pos: Vec3): void {
    const s = this.states.get(id);
    const def = this.defs.get(id);
    if (!s || !def || s.destroyed) return;
    const before = damageStage(s.hp, def.hp);
    s.hp = Math.max(0, s.hp - amount);
    this.sim.emit({ type: 'destructibleDamage', pos: clone(pos), id, by });
    if (s.hp <= 0) this.destroy(id, by, false);
    else if (damageStage(s.hp, def.hp) !== before) this.host.changed();
  }

  /** Removes a structure, leaves its rubble and starts anything it held up falling. */
  destroy(id: number, by: number | null, collapse: boolean): void {
    const s = this.states.get(id);
    const def = this.defs.get(id);
    if (!s || !def || s.destroyed) return;
    s.destroyed = true;
    s.hp = 0;
    for (const colliderId of s.colliderIds) this.sim.world.remove(colliderId);
    s.colliderIds = [];
    this.sim.emit({ type: 'destructibleDestroyed', pos: centreOf(def), id, by, collapse });
    const bridge = this.host.walkways();
    const rubble = (def.rubble ?? [])
      .filter((r) => !blocksWalkway(makeCollider(0, r, { kind: 'static', id: 0 }), bridge))
      .map((r) => this.sim.world.add(r, { kind: 'static', id: 0 }));
    evacuate(this.sim, rubble);
    this.undermine(id, by);
    this.host.changed();
  }

  step(dt: number): void {
    const due: typeof this.pending = [];
    for (let i = 0; i < this.pending.length; ) {
      const p = this.pending[i]!;
      p.timer -= dt;
      if (p.timer > 1e-6) {
        i++;
        continue;
      }
      due.push(p);
      this.pending.splice(i, 1);
    }
    for (const p of due) this.destroy(p.id, p.by, true);
  }

  /** Schedules the collapse of anything that lost too many supports with `lost`. */
  private undermine(lost: number, by: number | null): void {
    for (const def of this.defs.values()) {
      const need = def.requires;
      if (!need?.ids.includes(lost) || this.states.get(def.id)?.destroyed) continue;
      if (this.pending.some((p) => p.id === def.id)) continue;
      const standing = need.ids.filter((i) => this.states.get(i)?.destroyed === false).length;
      if (standing < need.min) this.pending.push({ id: def.id, timer: DESTRUCTIBLE.collapseDelay, by });
    }
  }
}
