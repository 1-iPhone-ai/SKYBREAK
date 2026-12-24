/**
 * Weapon maths shared by the simulation and the balance report: damage per
 * shot, range falloff, spread patterns and time to eliminate.
 */
import { normalize, type Vec3 } from '../../shared/math';
import type { Rng } from '../../shared/rng';
import { RARITY, WEAPONS, type Rarity, type WeaponId, type WeaponTuning } from '../tuning';

const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** Damage multiplier at `distance`: full up to falloffStart, then linear down to falloffScale. */
export function falloffAt(w: WeaponTuning, distance: number): number {
  if (distance <= w.falloffStart) return 1;
  if (distance >= w.falloffEnd) return w.falloffScale;
  const t = (distance - w.falloffStart) / (w.falloffEnd - w.falloffStart);
  return 1 + (w.falloffScale - 1) * t;
}

/** One bullet or pellet, before rounding. */
export function pelletDamage(w: WeaponTuning, rarity: Rarity, distance: number, head: boolean): number {
  return w.damage * RARITY[rarity].damageScale * falloffAt(w, distance) * (head ? w.headshot : 1);
}

/** Damage applied to one target (all pellets summed): whole numbers, at least 1. */
export function roundDamage(total: number): number {
  return total > 0 ? Math.max(1, Math.round(total)) : 0;
}

export function reloadDuration(weapon: WeaponId, rarity: Rarity): number {
  return WEAPONS[weapon].reload * RARITY[rarity].reloadScale;
}

export interface SpreadOffset {
  /** Tangent-plane offsets (tan of the deviation angle) to the right and up. */
  x: number;
  y: number;
}

/**
 * Offsets for `count` projectiles inside a cone of `halfAngle` radians. Pellets
 * are stratified (one per ring, golden-angle spaced) so a scattergun blast never
 * clumps entirely to one side, while still varying from shot to shot.
 */
export function spreadPattern(rng: Rng, count: number, halfAngle: number): SpreadOffset[] {
  const base = rng.float(0, Math.PI * 2);
  const radius = Math.tan(halfAngle);
  const out: SpreadOffset[] = [];
  for (let i = 0; i < count; i++) {
    const r = radius * Math.sqrt((i + rng.next()) / count);
    const phi = base + i * GOLDEN_ANGLE + rng.float(-0.3, 0.3);
    out.push({ x: r * Math.cos(phi), y: r * Math.sin(phi) });
  }
  return out;
}

/** The unit direction `dir` tilted by a tangent-plane offset. */
export function deflect(dir: Vec3, off: SpreadOffset): Vec3 {
  // right = dir x up, up' = right x dir.
  let rx = -dir.z;
  let rz = dir.x;
  const rl = Math.hypot(rx, rz);
  if (rl < 1e-6) {
    rx = 1;
    rz = 0;
  } else {
    rx /= rl;
    rz /= rl;
  }
  const ux = -rz * dir.y;
  const uy = rz * dir.x - rx * dir.z;
  const uz = rx * dir.y;
  return normalize({
    x: dir.x + rx * off.x + ux * off.y,
    y: dir.y + uy * off.y,
    z: dir.z + rz * off.x + uz * off.y,
  });
}

export interface TtkQuery {
  weapon: WeaponId;
  rarity?: Rarity;
  /** Muzzle-to-target distance in metres. */
  distance: number;
  /** Health plus armor plus overshield. */
  pool: number;
  headshot?: boolean;
  /** Projectiles that hit per shot (all of them by default; may be an average). */
  hits?: number;
  /** Share of trigger pulls that connect (1 by default), for single-bullet weapons under spread. */
  accuracy?: number;
  /** Rounds in the magazine when the fight starts (full by default). */
  loaded?: number;
}

export interface TtkResult {
  damagePerShot: number;
  /** Trigger pulls needed, including expected misses. */
  shots: number;
  reloads: number;
  /** Seconds from the first shot to the eliminating one; Infinity if out of range. */
  time: number;
}

/**
 * Time to eliminate: fire cadence plus reloads (the reload starts as the magazine
 * runs dry, overlapping the final fire interval). Equip and aim-down-sights time
 * are not included.
 */
export function timeToEliminate(q: TtkQuery): TtkResult {
  const w = WEAPONS[q.weapon];
  const rarity = q.rarity ?? 0;
  const perShot = roundDamage(pelletDamage(w, rarity, q.distance, q.headshot ?? false) * (q.hits ?? w.pellets));
  const accuracy = q.accuracy ?? 1;
  if (perShot <= 0 || accuracy <= 0 || q.distance > w.range) {
    return { damagePerShot: 0, shots: Infinity, reloads: 0, time: Infinity };
  }
  const shots = Math.max(1, Math.ceil(Math.ceil(q.pool / perShot - 1e-9) / accuracy - 1e-9));
  const loaded = Math.min(w.magazine, Math.max(1, q.loaded ?? w.magazine));
  const reloads = shots > loaded ? 1 + Math.floor((shots - loaded - 1) / w.magazine) : 0;
  const reload = reloadDuration(q.weapon, rarity);
  const time = (shots - 1) * w.fireInterval + reloads * Math.max(0, reload - w.fireInterval);
  return { damagePerShot: perShot, shots, reloads, time };
}
