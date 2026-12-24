/**
 * Hitscan shots. The reticle (camera ray) picks the aim point; the projectiles
 * leave the muzzle toward it, so cover in front of the gun stops them even when
 * the camera can see past it.
 */
import { addScaled, clone, dot, length, normalize, sub, type Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import { WEAPONS } from '../tuning';
import type { Actor, Surface, WeaponStack } from '../types';
import type { Collider } from '../world/collider';
import type { RayHit } from '../world/world';
import { cameraPose, muzzlePoint } from './aim';
import { deflect, pelletDamage, roundDamage, spreadPattern } from './ballistics';
import { chestPoint, rayActor } from './hitbox';

/** How far ahead of the eye the muzzle sits; actors inside that gap can still be hit. */
const MUZZLE_BACK = 0.55;

export interface ActorRayHit {
  actor: Actor;
  t: number;
  head: boolean;
}

/** The nearest other living actor along a ray (drop-ship riders cannot be hit). */
export function raycastActors(
  sim: Sim,
  shooter: Actor,
  origin: Vec3,
  dir: Vec3,
  maxDist: number,
  accept: (a: Actor, t: number) => boolean = () => true,
): ActorRayHit | null {
  let best: ActorRayHit | null = null;
  for (const a of sim.actors) {
    if (a === shooter || !a.alive || a.move === 'transport') continue;
    const h = rayActor(origin, dir, best ? best.t : maxDist, a);
    if (h && (!best || h.t < best.t) && accept(a, h.t)) best = { actor: a, t: h.t, head: h.head };
  }
  return best;
}

export interface AimSolution {
  muzzle: Vec3;
  /** What the reticle is on. */
  aimPoint: Vec3;
  /** Muzzle direction the shot is fired along, before spread. */
  dir: Vec3;
  /** Where cover stops the shot short of the aim point, or null if clear. */
  blockedAt: Vec3 | null;
  /** Set when the gun itself pokes into a wall: every projectile hits it. */
  obstruction: RayHit | null;
  /** Actor under the reticle, if any. */
  targetId: number | null;
}

/** Aims from the camera and verifies the path from the muzzle. */
export function solveAim(sim: Sim, actor: Actor, range: number): AimSolution {
  const world = sim.world;
  const cam = cameraPose(world, actor);
  // Ignore anything between the camera and the shooter's own head.
  const skip = Math.max(0, dot(sub(cam.pivot, cam.origin), cam.dir));
  const start = addScaled(cam.origin, cam.dir, skip);
  const wall = world.raycast(start, cam.dir, range, 'shots');
  const body = raycastActors(sim, actor, start, cam.dir, wall?.t ?? range);
  let aimPoint = addScaled(start, cam.dir, body?.t ?? wall?.t ?? range);

  const muzzle = muzzlePoint(actor);
  let toAim = sub(aimPoint, muzzle);
  let dir = cam.dir;
  // An aim point beside or behind the muzzle (point blank) would fire backwards.
  if (dot(toAim, cam.dir) > 0.5) dir = normalize(toAim);
  else {
    aimPoint = addScaled(muzzle, cam.dir, 0.5);
    toAim = sub(aimPoint, muzzle);
  }

  const gap = sub(muzzle, cam.pivot);
  const gapLength = length(gap);
  const obstruction = gapLength > 1e-6 ? world.raycast(cam.pivot, normalize(gap), gapLength, 'shots') : null;
  let blockedAt: Vec3 | null = obstruction?.point ?? null;
  if (!blockedAt) {
    const distance = length(toAim);
    const margin = Math.max(0.15, distance * 0.005);
    blockedAt = world.raycast(muzzle, dir, distance - margin, 'shots')?.point ?? null;
  }
  return { muzzle, aimPoint, dir, blockedAt, obstruction, targetId: body?.actor.id ?? null };
}

interface Projectile {
  end: Vec3;
  impact: { normal: Vec3; surface: Surface | 'flesh' } | null;
  distance: number;
  actor: Actor | null;
  head: boolean;
  collider: Collider | null;
}

function traceProjectile(sim: Sim, shooter: Actor, muzzle: Vec3, dir: Vec3, range: number): Projectile {
  const wall = sim.world.raycast(muzzle, dir, range, 'shots');
  const limit = wall?.t ?? range;
  // Start slightly behind the muzzle so a point-blank enemy is not skipped over.
  const back = addScaled(muzzle, dir, -MUZZLE_BACK);
  const inFront = (a: Actor) => dot(sub(chestPoint(a), shooter.pos), dir) > 0;
  const body = raycastActors(sim, shooter, back, dir, limit + MUZZLE_BACK, (a, t) => t >= MUZZLE_BACK || inFront(a));
  if (body) {
    const distance = Math.max(0, body.t - MUZZLE_BACK);
    const end = addScaled(muzzle, dir, distance);
    const impact = { normal: { x: -dir.x, y: -dir.y, z: -dir.z }, surface: 'flesh' as const };
    return { end, impact, distance, actor: body.actor, head: body.head, collider: null };
  }
  if (wall) return wallProjectile(wall, wall.t);
  return { end: addScaled(muzzle, dir, range), impact: null, distance: range, actor: null, head: false, collider: null };
}

function wallProjectile(hit: RayHit, distance: number): Projectile {
  const impact = { normal: hit.normal, surface: hit.surface };
  return { end: hit.point, impact, distance, actor: null, head: false, collider: hit.collider };
}

/** Fires one trigger pull: traces every projectile, then applies damage once per target. */
export function fireShot(sim: Sim, shooter: Actor, stack: WeaponStack, spread: number): void {
  const w = WEAPONS[stack.id];
  const aim = solveAim(sim, shooter, w.range);
  const muzzle = aim.muzzle;
  const tracers: { from: Vec3; to: Vec3 }[] = [];
  const impacts: { pos: Vec3; normal: Vec3; surface: Surface | 'flesh' }[] = [];
  const victims = new Map<number, { amount: number; head: boolean; pos: Vec3 }>();
  const structures = new Map<number, { collider: Collider; amount: number; pos: Vec3 }>();

  for (const offset of spreadPattern(sim.rng.combat, w.pellets, spread)) {
    const p = aim.obstruction
      ? wallProjectile(aim.obstruction, 0)
      : traceProjectile(sim, shooter, muzzle, deflect(aim.dir, offset), w.range);
    tracers.push({ from: clone(muzzle), to: clone(p.end) });
    if (!p.impact) continue;
    impacts.push({ pos: clone(p.end), normal: clone(p.impact.normal), surface: p.impact.surface });
    if (p.actor) {
      const v = victims.get(p.actor.id) ?? { amount: 0, head: false, pos: clone(p.end) };
      v.amount += pelletDamage(w, stack.rarity, p.distance, p.head);
      if (p.head && !v.head) {
        v.head = true;
        v.pos = clone(p.end);
      }
      victims.set(p.actor.id, v);
    } else if (p.collider) {
      const s = structures.get(p.collider.id) ?? { collider: p.collider, amount: 0, pos: clone(p.end) };
      s.amount += pelletDamage(w, stack.rarity, p.distance, false);
      structures.set(p.collider.id, s);
    }
  }

  sim.emit({ type: 'shot', actor: shooter.id, pos: clone(muzzle), weapon: w.id, tracers, blocked: aim.blockedAt !== null });
  for (const i of impacts) sim.emit({ type: 'impact', pos: i.pos, normal: i.normal, surface: i.surface });

  shooter.stats.shotsFired++;
  if (victims.size > 0) shooter.stats.shotsHit++;
  for (const [target, v] of victims) {
    sim.queueDamage({
      target,
      amount: roundDamage(v.amount),
      source: shooter.id,
      cause: 'weapon',
      weapon: w.id,
      headshot: v.head,
      pos: v.pos,
      sourcePos: clone(muzzle),
    });
  }
  for (const s of structures.values()) sim.damageCollider(s.collider, roundDamage(s.amount), shooter.id, s.pos);
}
