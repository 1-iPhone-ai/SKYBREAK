/**
 * Controller aim slowdown: how strongly to slow the look stick when an enemy is
 * near the reticle. Only slows — never snaps — and never works through cover.
 */
import { dot, normalize, sub } from '../shared/math';
import { cameraPose, muzzlePoint } from '../sim/combat/aim';
import { chestPoint } from '../sim/combat/hitbox';
import type { Sim } from '../sim/sim';
import type { Actor } from '../sim/types';

const MAX_RANGE = 70;

export function aimFriction(sim: Sim, me: Actor, look: { yaw: number; pitch: number }, strength: number): number {
  if (!me.alive || me.mode !== 'combat' || strength <= 0) return 0;
  const cam = cameraPose(sim.world, me, me.pos, me.viewHeight, look);
  const muzzle = muzzlePoint(me);
  let best = 0;
  for (const a of sim.actors) {
    if (!a.alive || a.id === me.id || a.move === 'transport') continue;
    const target = chestPoint(a);
    const to = sub(target, cam.origin);
    const d = Math.hypot(to.x, to.y, to.z);
    if (d > MAX_RANGE) continue;
    const angle = Math.acos(Math.min(1, dot(normalize(to), cam.dir)));
    // Window slightly wider than the target's apparent size.
    const window = Math.min(0.12, Math.max(0.025, Math.atan(1.1 / d)));
    if (angle >= window) continue;
    if (!sim.world.segmentClear(cam.pivot, target, 'sight') || !sim.world.segmentClear(muzzle, target, 'shots')) continue;
    best = Math.max(best, strength * (1 - angle / window));
  }
  return best;
}
