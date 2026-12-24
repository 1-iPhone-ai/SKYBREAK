/**
 * Camera rig. Follow mode uses the simulation's `cameraPose`, so the reticle
 * shows exactly what a shot verifies; this adds smoothing that never delays
 * look input (step ups, height, shoulder swap, easing out of obstructions),
 * the drop ship and air views, shake, and the cinematic orbit.
 */
import { PerspectiveCamera, Vector3 } from 'three';
import type { Settings } from '../app/settings';
import type { MapData } from '../map/types';
import type { Vec3 } from '../shared/math';
import { cameraPose } from '../sim/combat/aim';
import { equippedWeapon } from '../sim/combat/handling';
import { flightPosition } from '../sim/match/flight';
import type { Sim } from '../sim/sim';
import { SIM_DT, WEAPONS } from '../sim/tuning';
import type { Actor } from '../sim/types';
import type { ViewState } from './types';

const eye = new Vector3();
const look = new Vector3();
const right = new Vector3();
const lift = new Vector3();

export class CameraRig {
  readonly camera = new PerspectiveCamera(75, 16 / 9, 0.12, 4000);
  /** Where shadows are centred: the followed actor or what the camera looks at. */
  readonly focus = new Vector3();
  /** The followed actor is looking through a scope. */
  scoped = false;

  private followId = -1;
  private viewHeight = 1.6;
  private shoulder = 1;
  private stepOffset = 0;
  private readonly last = new Vector3();
  private distance = -1;
  private pull = 0;
  private trauma = 0;
  private clock = 0;
  private orbitAngle = 0.9;

  reset(): void {
    this.followId = -1;
    this.trauma = 0;
  }

  /** Adds camera trauma, fading with distance from `pos` when given. */
  addShake(amount: number, pos?: Vec3): void {
    let a = amount;
    if (pos) {
      const d = Math.hypot(pos.x - this.camera.position.x, pos.y - this.camera.position.y, pos.z - this.camera.position.z);
      a *= Math.max(0, Math.min(1, 1 - (d - 8) / 60));
    }
    this.trauma = Math.min(1, this.trauma + a);
  }

  update(view: ViewState, sim: Sim | null, map: MapData, settings: Settings): void {
    const dt = view.dt;
    const camera = this.camera;
    const cam = view.camera;
    this.clock += dt;
    this.scoped = false;
    let fov = 55;
    const actor = cam.mode === 'follow' ? sim?.actors[cam.actorId] : undefined;

    if (cam.mode === 'follow' && sim && actor) {
      fov = this.follow(dt, view.alpha, cam.yaw, cam.pitch, sim, actor, settings);
    } else if (cam.mode === 'free') {
      camera.position.set(cam.pos.x, cam.pos.y, cam.pos.z);
      camera.lookAt(cam.target.x, cam.target.y, cam.target.z);
      this.focus.set(cam.target.x, cam.target.y, cam.target.z);
      this.followId = -1;
      fov = 60;
    } else {
      // A slow cinematic circuit that keeps the whole island in frame.
      this.orbitAngle += dt * (settings.reducedMotion ? 0.012 : 0.04);
      const half = map.terrain.half;
      // Narrow windows see less to the sides, so stand further off.
      const fit = Math.max(1, 1.6 / camera.aspect) ** 0.8;
      const radius = (half * 1.42 + Math.sin(this.orbitAngle * 1.7) * half * 0.05) * fit;
      const cos = Math.cos(this.orbitAngle);
      const sin = Math.sin(this.orbitAngle);
      camera.position.set(cos * radius, (half * 0.8 + 40) * fit, sin * radius);
      // Aim a little short of the centre so the near coast stays in frame.
      camera.lookAt(cos * half * 0.2, -6, sin * half * 0.2);
      this.focus.set(0, 8, 0);
      this.followId = -1;
      fov = 48;
    }

    if (Math.abs(camera.fov - fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }

    // Shake: positional jitter and a little roll, never changing where shots go.
    this.trauma = Math.max(0, this.trauma - dt * 1.8);
    const amp = settings.reducedMotion ? 0 : this.trauma * this.trauma * settings.cameraShake;
    if (amp > 1e-4 && cam.mode === 'follow') {
      const t = this.clock;
      camera.updateMatrixWorld();
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      lift.setFromMatrixColumn(camera.matrixWorld, 1);
      camera.position.addScaledVector(right, (Math.sin(t * 37.1) + Math.sin(t * 23.3)) * 0.06 * amp);
      camera.position.addScaledVector(lift, (Math.sin(t * 29.7) + Math.sin(t * 41.9)) * 0.05 * amp);
      camera.rotateZ(Math.sin(t * 31.3) * 0.03 * amp);
    }
    camera.updateMatrixWorld();
  }

  /** Returns the field of view to use. */
  private follow(dt: number, alpha: number, yaw: number, pitch: number, sim: Sim, actor: Actor, settings: Settings): number {
    const world = sim.world;
    const x = actor.prevPos.x + (actor.pos.x - actor.prevPos.x) * alpha;
    const y = actor.prevPos.y + (actor.pos.y - actor.prevPos.y) * alpha;
    const z = actor.prevPos.z + (actor.pos.z - actor.prevPos.z) * alpha;
    const ease = (rate: number) => 1 - Math.exp(-rate * dt);

    const jumped = this.followId !== actor.id || this.last.distanceToSquared(eye.set(x, y, z)) > 36;
    if (jumped) {
      this.followId = actor.id;
      this.viewHeight = actor.viewHeight;
      this.shoulder = actor.shoulder;
      this.stepOffset = 0;
      this.distance = -1;
      this.pull = 0;
    } else if (actor.grounded) {
      // Kerbs and stair steps move the body at once; let the camera catch up.
      const run = Math.hypot(x - this.last.x, z - this.last.z);
      const rise = y - this.last.y;
      if (Math.abs(rise) > run * 1.25 + 0.04 && Math.abs(rise) < 1.5) this.stepOffset -= rise;
    }
    this.last.set(x, y, z);
    this.stepOffset = Math.max(-1, Math.min(1, this.stepOffset * Math.exp(-12 * dt)));
    this.viewHeight += (actor.viewHeight - this.viewHeight) * ease(18);
    this.shoulder += (actor.shoulder - this.shoulder) * ease(13);
    // Never exactly zero: the sim camera needs a side to step toward.
    if (Math.abs(this.shoulder) < 0.03) this.shoulder = actor.shoulder * 0.03;

    const proxy = Object.create(actor) as Actor;
    proxy.shoulder = this.shoulder as Actor['shoulder'];
    const pose = cameraPose(world, proxy, { x, y: y + this.stepOffset, z }, this.viewHeight, { yaw, pitch });
    const dir = pose.dir;
    this.focus.set(x, y, z);

    const stack = equippedWeapon(actor);
    let fov = settings.fov;
    if (stack) fov += (WEAPONS[stack.id].adsZoomFov - settings.fov) * actor.aimBlend;
    this.scoped = actor.alive && actor.mode === 'combat' && stack?.id === 'longrifle' && actor.aimBlend > 0.7;

    if (actor.move === 'transport' && actor.alive && sim.flight) {
      const ship = flightPosition(sim.flight, Math.max(0, sim.flight.t - SIM_DT * (1 - alpha)));
      const p = Math.max(-1.1, Math.min(0.45, pitch));
      const c = Math.cos(p);
      look.set(-Math.sin(yaw) * c, Math.sin(p), -Math.cos(yaw) * c);
      eye.set(ship.x, ship.y + 6, ship.z).addScaledVector(look, -34);
      this.camera.position.copy(eye);
      this.camera.lookAt(look.add(eye));
      this.focus.set(ship.x, 0, ship.z);
      this.distance = -1;
      return settings.fov;
    }

    if (!actor.alive) {
      // Stay with the body; the viewer may still look around it.
      const pivot = { x, y: y + 1.1, z };
      const want = 4.2;
      const hit = world.raycast(pivot, { x: -dir.x, y: -dir.y, z: -dir.z }, want + 0.3, 'solid');
      const d = hit ? Math.max(0.35, hit.t - 0.25) : want;
      eye.set(pivot.x - dir.x * d, pivot.y - dir.y * d, pivot.z - dir.z * d);
    } else {
      const pivot = pose.pivot;
      eye.set(pose.origin.x - pivot.x, pose.origin.y - pivot.y, pose.origin.z - pivot.z);
      const len = eye.length();
      // Pull in at once when something is in the way, ease back out afterwards.
      if (this.distance < 0 || len < this.distance) this.distance = len;
      else this.distance += (len - this.distance) * ease(6);
      if (len > 1e-4) eye.multiplyScalar(this.distance / len);
      eye.x += pivot.x;
      eye.y += pivot.y;
      eye.z += pivot.z;

      const target = actor.move === 'freefall' ? 5.5 : actor.move === 'glide' ? 4.5 : 0;
      this.pull += (target - this.pull) * ease(2.5);
      if (this.pull > 0.02) {
        const hit = world.raycast(eye, { x: -dir.x, y: -dir.y, z: -dir.z }, this.pull + 0.3, 'solid');
        const d = hit ? Math.max(0, hit.t - 0.3) : this.pull;
        eye.x -= dir.x * d;
        eye.y -= dir.y * d - d * 0.12;
        eye.z -= dir.z * d;
      }
    }

    // Keep the lens above the ground, and above the surface while swimming.
    let floor = world.terrain.heightAt(eye.x, eye.z) + 0.15;
    if (actor.move === 'swim') floor = Math.max(floor, world.waterLevel + 0.22);
    if (eye.y < floor) eye.y = floor;

    this.camera.position.copy(eye);
    this.camera.lookAt(eye.x + dir.x, eye.y + dir.y, eye.z + dir.z);
    return fov;
  }
}
