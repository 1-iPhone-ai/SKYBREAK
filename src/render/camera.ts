/**
 * Camera rig. Follow mode uses the simulation's `cameraPose`, so the reticle
 * shows exactly what a shot verifies. Step ups, height and shoulder swaps are
 * smoothed there; this interpolates them between ticks, eases out of
 * obstructions along the view (never off the line shots are aimed along), and
 * adds the drop ship and air views, shake, and the cinematic orbit.
 */
import { PerspectiveCamera, Vector3 } from 'three';
import type { Settings } from '../app/settings';
import type { MapData } from '../map/types';
import type { Vec3 } from '../shared/math';
import { cameraPose, lensFloor } from '../sim/combat/aim';
import { equippedWeapon } from '../sim/combat/handling';
import { flightPosition } from '../sim/match/flight';
import type { Sim } from '../sim/sim';
import { SIM_DT, WEAPONS } from '../sim/tuning';
import type { Actor } from '../sim/types';
import type { ViewState } from './types';

interface Eye {
  viewHeight: number;
  stepLag: number;
  side: number;
}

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
  /** Eye height, step lag and shoulder side now and a tick ago, to draw between them. */
  private tick = -1;
  private was: Eye = { viewHeight: 1.6, stepLag: 0, side: 1 };
  private now: Eye = this.was;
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
    const latest = { viewHeight: actor.viewHeight, stepLag: actor.stepLag, side: actor.shoulder * (1 - 2 * actor.shoulderSwap) };
    if (jumped) {
      this.followId = actor.id;
      this.now = latest;
      this.distance = -1;
      this.pull = 0;
    }
    if (jumped || sim.tick !== this.tick) this.was = this.now;
    this.tick = sim.tick;
    this.now = latest;
    this.last.set(x, y, z);
    const between = (k: keyof Eye) => this.was[k] + (this.now[k] - this.was[k]) * alpha;

    const proxy = Object.create(actor) as Actor;
    proxy.stepLag = between('stepLag');
    proxy.shoulderSwap = (1 - between('side') * actor.shoulder) / 2;
    const pose = cameraPose(world, proxy, { x, y, z }, between('viewHeight'), { yaw, pitch });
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
      // Pull in at once when something is in the way, ease back out afterwards.
      if (this.distance < 0 || pose.boom < this.distance) this.distance = pose.boom;
      else this.distance += (pose.boom - this.distance) * ease(6);
      // The lag is along the view, so the crosshair stays on the line shots are aimed along.
      eye.set(pose.origin.x, pose.origin.y, pose.origin.z).addScaledVector(look.set(dir.x, dir.y, dir.z), pose.boom - this.distance);

      const target = actor.move === 'freefall' ? 5.5 : actor.move === 'glide' ? 4.5 : 0;
      this.pull += (target - this.pull) * ease(2.5);
      if (this.pull > 0.02) {
        const hit = world.raycast(eye, { x: -dir.x, y: -dir.y, z: -dir.z }, this.pull + 0.3, 'solid');
        const d = hit ? Math.max(0, hit.t - 0.3) : this.pull;
        // The extra rise is off the aim line: it goes before the feet (and the weapon) are down.
        const height = y - world.groundAt(x, z, y + 0.1, 0.1).y;
        eye.x -= dir.x * d;
        eye.y -= dir.y * d - d * 0.12 * Math.max(0, Math.min(1, (height - 1) / 8));
        eye.z -= dir.z * d;
      }
    }

    eye.y = Math.max(eye.y, lensFloor(world, actor, eye.x, eye.z));

    this.camera.position.copy(eye);
    this.camera.lookAt(eye.x + dir.x, eye.y + dir.y, eye.z + dir.z);
    return fov;
  }
}
