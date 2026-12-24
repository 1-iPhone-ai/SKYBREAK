/**
 * Damage is queued during a tick and applied together at the end of it, so two
 * fighters can eliminate each other on the same tick (a draw).
 */
import { clone, type Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import type { Actor, DamageCause, WeaponId } from '../types';

export interface DamageRequest {
  target: number;
  amount: number;
  source: number | null;
  cause: DamageCause;
  weapon: WeaponId | null;
  headshot: boolean;
  /** Where the hit landed. */
  pos: Vec3;
  /** Where it came from (for directional indicators). */
  sourcePos: Vec3;
}

export interface Elimination {
  victim: Actor;
  by: number | null;
  cause: DamageCause;
  weapon: WeaponId | null;
  headshot: boolean;
}

/** Storm and falls go straight to health; weapons chew through overshield and armor first. */
const BYPASSES_SHIELDS: Record<DamageCause, boolean> = {
  weapon: false,
  melee: false,
  storm: true,
  fall: true,
  crush: true,
};

export function applyDamageRequest(sim: Sim, req: DamageRequest): Elimination | null {
  const target = sim.actors[req.target];
  if (!target || !target.alive || req.amount <= 0 || target.health <= 0) return null;
  const source = req.source !== null ? sim.actors[req.source] : undefined;
  let remaining = req.amount;
  let layer: 'overshield' | 'armor' | 'health' = 'health';
  const before = target.health + target.armor + target.overshield;

  if (!BYPASSES_SHIELDS[req.cause]) {
    if (target.overshield > 0) {
      const absorbed = Math.min(target.overshield, remaining);
      target.overshield -= absorbed;
      remaining -= absorbed;
      layer = 'overshield';
      if (target.overshield <= 0) sim.emit({ type: 'armorBreak', actor: target.id, pos: clone(req.pos), layer: 'overshield' });
    }
    if (remaining > 0 && target.armor > 0) {
      const absorbed = Math.min(target.armor, remaining);
      target.armor -= absorbed;
      remaining -= absorbed;
      layer = 'armor';
      if (target.armor <= 0) sim.emit({ type: 'armorBreak', actor: target.id, pos: clone(req.pos), layer: 'armor' });
    }
  }
  if (remaining > 0) {
    target.health = Math.max(0, target.health - remaining);
    layer = 'health';
  }
  const applied = before - (target.health + target.armor + target.overshield);
  target.sinceDamage = 0;
  target.stats.damageTaken += applied;
  if (source && source.id !== target.id) {
    source.stats.damageDealt += applied;
    if (source.stats.firstFightTime < 0) source.stats.firstFightTime = sim.match.time;
    if (target.stats.firstFightTime < 0) target.stats.firstFightTime = sim.match.time;
    sim.noteCombat(source.id, target.id);
  }
  target.lastHits.push({
    time: sim.match.time,
    from: req.source,
    cause: req.cause,
    weapon: req.weapon,
    amount: applied,
    headshot: req.headshot,
    sourcePos: clone(req.sourcePos),
  });
  if (target.lastHits.length > 8) target.lastHits.shift();

  if (target.use) {
    sim.emit({ type: 'useCancel', actor: target.id, pos: clone(target.pos), item: target.use.item, reason: 'damaged' });
    target.use = null;
  }

  sim.emit({
    type: 'hit',
    actor: target.id,
    attacker: req.source,
    pos: clone(req.pos),
    amount: applied,
    layer,
    headshot: req.headshot,
    cause: req.cause,
  });

  if (target.health <= 0) {
    let by = req.source;
    if (by === null || by === target.id) {
      // Credit a recent attacker when the storm or a fall finishes the job.
      for (let i = target.lastHits.length - 1; i >= 0; i--) {
        const h = target.lastHits[i]!;
        if (h.from !== null && h.from !== target.id && sim.match.time - h.time < 8) {
          by = h.from;
          break;
        }
      }
    }
    return { victim: target, by, cause: req.cause, weapon: req.weapon, headshot: req.headshot };
  }
  return null;
}
