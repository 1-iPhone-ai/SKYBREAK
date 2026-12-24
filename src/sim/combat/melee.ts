/**
 * The permanent melee tool. A swing lands once, after a short windup: on the
 * nearest enemy in front, otherwise on the first object in reach.
 */
import { addScaled, clone, dirFromYawPitch, dist, dot, forwardXZ, sub, type Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import { MELEE } from '../tuning';
import type { Actor, ActorCommand } from '../types';
import type { RayHit } from '../world/world';
import { cameraPose } from './aim';
import { canUseHands, DEG, TIME_EPS } from './handling';
import { chestPoint, headCenter } from './hitbox';

/** Starts a swing when requested and ready, and lands it. Returns true if a swing started. */
export function stepMelee(sim: Sim, actor: Actor, cmd: ActorCommand): boolean {
  const m = actor.melee;
  let started = false;
  if (cmd.meleePressed && m.cooldown <= 0 && canUseHands(actor)) {
    m.cooldown = MELEE.cooldown;
    m.swing = 0;
    m.hitApplied = false;
    started = true;
    sim.emit({ type: 'melee', actor: actor.id, pos: clone(actor.pos) });
  }
  if (!m.hitApplied && m.swing >= MELEE.hitDelay - TIME_EPS) {
    m.hitApplied = true;
    // A mantle or swim started mid-swing interrupts it.
    if (canUseHands(actor)) landSwing(sim, actor);
  }
  return started;
}

function landSwing(sim: Sim, actor: Actor): void {
  const eye = { x: actor.pos.x, y: actor.pos.y + actor.viewHeight, z: actor.pos.z };
  const enemy = meleeTarget(sim, actor, eye);
  if (enemy) {
    const pos = chestPoint(enemy);
    sim.queueDamage({
      target: enemy.id,
      amount: MELEE.damage,
      source: actor.id,
      cause: 'melee',
      weapon: null,
      headshot: false,
      pos,
      sourcePos: eye,
    });
    sim.emit({ type: 'meleeHit', actor: actor.id, pos: clone(pos), surface: 'flesh' });
    return;
  }
  const hit = meleeSurface(sim, actor, eye);
  if (!hit?.collider) return;
  sim.damageCollider(hit.collider, MELEE.structureDamage, actor.id, hit.point);
  sim.env.meleeHit(hit.collider, actor);
  sim.emit({ type: 'meleeHit', actor: actor.id, pos: clone(hit.point), surface: hit.surface });
}

/** Nearest enemy within reach, inside the swing cone and not behind cover. */
function meleeTarget(sim: Sim, actor: Actor, eye: Vec3): Actor | null {
  const forward = forwardXZ(actor.yaw);
  const minCos = Math.cos(MELEE.coneDeg * DEG);
  let best: Actor | null = null;
  let bestDistance = Infinity;
  for (const a of sim.actors) {
    if (a === actor || !a.alive || a.move === 'transport') continue;
    const dx = a.pos.x - actor.pos.x;
    const dz = a.pos.z - actor.pos.z;
    const h = Math.hypot(dx, dz);
    if (h > MELEE.range || h >= bestDistance) continue;
    // The bodies must overlap vertically.
    if (a.pos.y > actor.pos.y + actor.height || a.pos.y + a.height < actor.pos.y) continue;
    if (h > 0.4 && (dx * forward.x + dz * forward.z) / h < minCos) continue;
    if (!sim.world.segmentClear(eye, chestPoint(a), 'shots') && !sim.world.segmentClear(eye, headCenter(a), 'shots')) continue;
    best = a;
    bestDistance = h;
  }
  return best;
}

/**
 * The object the swing strikes: whatever is under the reticle if within reach,
 * then straight ahead at eye, chest and knee height. Breakable things win over
 * solid scenery.
 */
function meleeSurface(sim: Sim, actor: Actor, eye: Vec3): RayHit | null {
  const world = sim.world;
  let scenery: RayHit | null = null;
  const probe = (hit: RayHit | null): RayHit | null => {
    if (!hit?.collider || dist(eye, hit.point) > MELEE.range + TIME_EPS) return null;
    if (hit.collider.owner.kind !== 'static') return hit;
    scenery ??= hit;
    return null;
  };

  const cam = cameraPose(world, actor);
  const start = addScaled(cam.origin, cam.dir, Math.max(0, dot(sub(cam.pivot, cam.origin), cam.dir)));
  const reticle = probe(world.raycast(start, cam.dir, MELEE.range + 1, 'shots'));
  if (reticle) return reticle;

  const ahead = probe(world.raycast(eye, dirFromYawPitch(actor.yaw, actor.pitch), MELEE.range, 'shots'));
  if (ahead) return ahead;

  for (const [height, turn] of [
    [0.6, 0],
    [0.6, 0.45],
    [0.6, -0.45],
    [0.25, 0],
  ] as const) {
    const from = { x: actor.pos.x, y: actor.pos.y + actor.height * height, z: actor.pos.z };
    const hit = probe(world.raycast(from, forwardXZ(actor.yaw + turn), MELEE.range, 'shots'));
    if (hit) return hit;
  }
  return scenery;
}
