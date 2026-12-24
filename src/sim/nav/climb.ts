/**
 * Climbs and vaults, confirmed with the movement controller's own ledge planner
 * so that bots are only sent where a player could go, and the spot to jump from.
 */
import { v3 } from '../../shared/math';
import { planLedge, type LedgeLimits } from '../movement/ledge';
import { MOVEMENT } from '../tuning';
import type { NavLayer } from './layer';

/** Distances short of the ledge face to try jumping from, the most forgiving first. */
const TAKEOFFS = [0.6, 0.72, 0.45];

/** The limits the controller applies when reaching from the floor or from a swim. */
function limits(layer: NavLayer, feet: number, swimming: boolean): LedgeLimits {
  const maxRise = MOVEMENT.mantleMaxHeight;
  if (!swimming) return { minRise: MOVEMENT.stepHeight, maxRise };
  const surface = layer.waterLevel - feet;
  return { minRise: Math.max(MOVEMENT.airStepHeight, surface - 0.2), maxRise: surface + maxRise };
}

/**
 * How far along a -> b to walk (or swim) before jumping, for a climb onto the
 * ledge at b or a vault toward it; -1 if it cannot be done. `ay` is the floor,
 * or the water surface when `fromWater`.
 */
export function takeoff(
  layer: NavLayer,
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
  vault: boolean,
  fromWater: boolean,
): number {
  const probe = layer.probe;
  const possible = vault ? probe.vault(ax, ay, az, bx, by, bz) : probe.mantle(ax, ay, az, bx, by, bz, fromWater);
  if (!possible) return -1;
  const face = probe.faceAt;
  // The planner sees the whole world, including what permanent routes ignore.
  if (layer.permanent) return Math.max(0, face - TAKEOFFS[0]!);

  const length = Math.hypot(bx - ax, bz - az);
  const ux = (bx - ax) / length;
  const uz = (bz - az) / length;
  const float = layer.waterLevel - MOVEMENT.swimFloatDepth;
  const start = fromWater ? Math.max(float, layer.terrain.heightAt(ax, az)) : ay;
  for (const back of TAKEOFFS) {
    const t = Math.max(0, face - back);
    const x = ax + ux * t;
    const z = az + uz * t;
    let feet = start;
    if (t > 0) {
      const reach = fromWater ? probe.swim(ax, start, az, x, NaN, z) : probe.walk(ax, start, az, x, NaN, z);
      if (!reach) continue;
      feet = probe.endY;
    }
    const spot = v3(x, feet, z);
    const usable = (swimming: boolean): boolean => {
      const plan = planLedge(layer.world, spot, ux, uz, limits(layer, feet, swimming));
      if (!plan) return false;
      return vault ? plan.kind === 'vault' : plan.kind === 'mantle' && Math.abs(plan.to.y - by) <= 0.35;
    };
    // In water about as deep as swimming depth a body may be standing or afloat.
    const either = !fromWater && layer.waterLevel - feet > MOVEMENT.swimDepth - 0.1;
    if (usable(fromWater) && (!either || usable(true))) return t;
  }
  return -1;
}
