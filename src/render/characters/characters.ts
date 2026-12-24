/**
 * Draws every contestant with one InstancedMesh per body part and weapon, so
 * a full lobby costs a fixed handful of draw calls. Distant actors collapse to
 * a single low-poly instance each.
 */
import {
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Euler,
  Frustum,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Sphere,
  Vector3,
  type BufferGeometry,
  type Material,
} from 'three';
import { smoothstep } from '../../shared/math';
import { headCenter } from '../../sim/combat/hitbox';
import type { Sim } from '../../sim/sim';
import type { Actor } from '../../sim/types';
import { characterMaterial } from '../materials';
import { FABRIC, LOCAL_ACCENT, LOCAL_SUIT, col } from '../palette';
import { buildParts, WEAPON_POINTS, type PartSet } from './models';
import { createAnim, poseActor, Solved, solve, type AnimState, type PoseResult } from './rig';

export const MAX_ACTORS = 128;

/** Outfit colours by variant; none of them match the island's greens and sands. */
const OUTFITS: { suit: Color; accent: Color }[] = (
  [
    ['#e0604a', '#ffe3bd'],
    ['#e8892c', '#2f4858'],
    ['#7d5bb0', '#f5c451'],
    ['#b52d4c', '#efe0c4'],
    ['#d8ab24', '#35495a'],
    ['#2f63b8', '#ffa04d'],
    ['#c4449c', '#a5ecdf'],
    ['#1696a3', '#ffd75e'],
  ] as const
).map(([suit, accent]) => ({ suit: col(suit), accent: col(accent) }));

/** The local player: pale suit with a cyan accent, unmistakable among rivals. */
const LOCAL = { suit: LOCAL_SUIT, accent: LOCAL_ACCENT };
const WHITE = new Color(1, 1, 1);

export interface CharacterFrame {
  dt: number;
  time: number;
  alpha: number;
  camera: Vector3;
  frustum: Frustum;
  /** The followed actor, whose aim uses the newest view angles. */
  viewedId: number | null;
  viewYaw: number;
  viewPitch: number;
  /** Distance beyond which actors are drawn as a single low-detail instance. */
  detail: number;
  /** Set while looking through a scope, so the viewer's own body is not drawn. */
  hideViewed: boolean;
}

class PartMesh {
  readonly mesh: InstancedMesh;
  private readonly color2: InstancedBufferAttribute;
  private readonly fade: InstancedBufferAttribute;
  private count = 0;

  constructor(geometry: BufferGeometry, material: Material, capacity: number, shadows: boolean) {
    this.color2 = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.fade = new InstancedBufferAttribute(new Float32Array(capacity), 1);
    this.color2.setUsage(DynamicDrawUsage);
    this.fade.setUsage(DynamicDrawUsage);
    geometry.setAttribute('aColor2', this.color2);
    geometry.setAttribute('aFade', this.fade);
    this.mesh = new InstancedMesh(geometry, material, capacity);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.setColorAt(0, WHITE);
    this.mesh.instanceColor!.setUsage(DynamicDrawUsage);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = shadows;
    this.mesh.receiveShadow = false;
  }

  begin(): void {
    this.count = 0;
  }

  push(matrix: Matrix4, color: Color, accent: Color, fade: number): void {
    const i = this.count;
    if (i >= this.mesh.instanceMatrix.count) return;
    this.count++;
    this.mesh.setMatrixAt(i, matrix);
    this.mesh.setColorAt(i, color);
    this.color2.setXYZ(i, accent.r, accent.g, accent.b);
    this.fade.setX(i, fade);
  }

  end(): void {
    const n = this.count;
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (!n) return;
    for (const [attr, size] of [
      [this.mesh.instanceMatrix, 16],
      [this.mesh.instanceColor!, 3],
      [this.color2, 3],
      [this.fade, 1],
    ] as const) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(0, n * size);
      attr.needsUpdate = true;
    }
  }
}

type Parts = ReturnType<CharacterView['createMeshes']>;

export class CharacterView {
  readonly group = new Group();
  private readonly geometry: PartSet = buildParts();
  private readonly material = characterMaterial();
  private readonly wingMaterial = characterMaterial({ side: DoubleSide });
  private readonly parts: Parts;
  private readonly anims = new Map<number, AnimState>();
  private readonly muzzles = new Map<number, Vector3>();
  private sim: Sim | null = null;
  private localId: number | null = null;

  constructor() {
    this.parts = this.createMeshes();
  }

  private createMeshes() {
    const g = this.geometry;
    const make = (geometry: BufferGeometry, per: number, shadows: boolean, material: Material = this.material) => {
      const part = new PartMesh(geometry, material, MAX_ACTORS * per, shadows);
      this.group.add(part.mesh);
      return part;
    };
    const parts = {
      pelvis: make(g.pelvis, 1, false),
      torso: make(g.torso, 1, true),
      head: make(g.head, 1, true),
      helmets: g.helmets.map((h) => make(h, 1, false)),
      packs: g.packs.map((p) => make(p, 1, false)),
      upperArm: make(g.upperArm, 2, true),
      forearm: make(g.forearm, 2, false),
      thigh: make(g.thigh, 2, true),
      shin: make(g.shin, 2, true),
      boot: make(g.boot, 2, false),
      wing: make(g.wing, 3, true, this.wingMaterial),
      impostor: make(g.impostor, 1, true),
      weapons: {
        carbine: make(g.weapons.carbine, 2, false),
        scattergun: make(g.weapons.scattergun, 2, false),
        longrifle: make(g.weapons.longrifle, 2, false),
        pick: make(g.weapons.pick, 1, false),
        mend: make(g.weapons.mend, 1, false),
        cell: make(g.weapons.cell, 1, false),
        tool: make(g.weapons.tool, 1, false),
      },
    };
    return parts;
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.anims.clear();
    this.muzzles.clear();
    this.localId = sim?.actors.find((a) => !a.isBot)?.id ?? null;
    this.begin();
    this.end();
  }

  /** World position of an actor's weapon muzzle from the last drawn pose. */
  muzzle(actorId: number): Vector3 | null {
    return this.muzzles.get(actorId) ?? null;
  }

  private all(): PartMesh[] {
    const p = this.parts;
    return [
      p.pelvis, p.torso, p.head, ...p.helmets, ...p.packs, p.upperArm, p.forearm, p.thigh, p.shin, p.boot, p.wing, p.impostor,
      ...Object.values(p.weapons),
    ];
  }

  private begin(): void {
    for (const p of this.all()) p.begin();
  }

  private end(): void {
    for (const p of this.all()) p.end();
  }

  update(frame: CharacterFrame): void {
    const sim = this.sim;
    this.muzzles.clear();
    this.begin();
    if (sim) for (const actor of sim.actors) this.draw(actor, frame);
    this.end();
  }

  private draw(actor: Actor, f: CharacterFrame): void {
    let anim = this.anims.get(actor.id);
    if (!anim) {
      anim = createAnim(actor);
      this.anims.set(actor.id, anim);
    }
    if (actor.move === 'transport' && actor.alive) {
      anim.initialised = false;
      return;
    }
    const a = f.alpha;
    pos.set(
      actor.prevPos.x + (actor.pos.x - actor.prevPos.x) * a,
      actor.prevPos.y + (actor.pos.y - actor.prevPos.y) * a,
      actor.prevPos.z + (actor.pos.z - actor.prevPos.z) * a,
    );
    const distance = f.camera.distanceTo(pos);
    const viewed = actor.id === f.viewedId;
    sphere.center.copy(pos).y += 0.9;
    sphere.radius = actor.move === 'glide' || actor.move === 'freefall' ? 2 : 1.6;
    // Keep shadows of actors just outside the view.
    if (!viewed && distance > 12 && !f.frustum.intersectsSphere(sphere)) return;

    const outfit = actor.id === this.localId ? LOCAL : OUTFITS[((actor.variant % OUTFITS.length) + OUTFITS.length) % OUTFITS.length]!;
    const fabric = actor.id === this.localId ? LOCAL.accent : FABRIC[Math.abs(actor.variant) % FABRIC.length]!;

    if (!viewed && distance > f.detail) {
      this.drawImpostor(actor, f, anim, outfit, fabric);
      return;
    }

    const world = this.sim!.world;
    result.root = rootMatrix;
    const skel = poseActor(
      anim,
      {
        actor,
        time: f.time,
        dt: f.dt,
        pos,
        aimYaw: viewed && actor.alive ? f.viewYaw : actor.yaw,
        aimPitch: viewed && actor.alive ? f.viewPitch : actor.pitch,
        groundAt: distance < 45 && actor.grounded ? (x, z, maxY) => world.groundAt(x, z, maxY, 0.08).y : undefined,
      },
      result,
    );
    if (!result.visible) return;
    let fade = result.fade;
    if (viewed) {
      if (f.hideViewed) return;
      // Dissolve when the camera is pulled in against the character.
      const d = Math.hypot(f.camera.x - pos.x, f.camera.z - pos.z, f.camera.y - (pos.y + actor.viewHeight));
      fade *= smoothstep(0.45, 1.15, d);
      if (fade <= 0.01) return;
    }
    solve(skel, result.held, solved);

    const c = outfit.suit;
    const c2 = outfit.accent;
    const p = this.parts;
    const root = rootMatrix;
    const put = (part: PartMesh, m: Matrix4, color = c, accent = c2) => part.push(world_.multiplyMatrices(root, m), color, accent, fade);
    put(p.pelvis, solved.pelvis);
    put(p.torso, solved.torso);
    put(p.head, solved.head);
    put(p.helmets[Math.abs(actor.variant) % p.helmets.length]!, solved.head);
    put(p.packs[(Math.floor(Math.abs(actor.variant) / 4) + Math.abs(actor.variant)) % p.packs.length]!, solved.torso);
    for (let i = 0; i < 2; i++) {
      put(p.upperArm, solved.upperArm[i]!);
      put(p.forearm, solved.forearm[i]!);
      put(p.thigh, solved.thigh[i]!);
      put(p.shin, solved.shin[i]!);
      put(p.boot, solved.boot[i]!);
    }
    if (result.wings > 0) for (const w of solved.wings) put(p.wing, w, fabric, c2);
    const held = result.held;
    if (held) {
      put(p.weapons[held], solved.item, WHITE, WHITE);
      if (held === 'carbine' || held === 'scattergun' || held === 'longrifle') {
        const muzzle = WEAPON_POINTS[held].muzzle;
        this.muzzles.set(actor.id, new Vector3(muzzle[0], muzzle[1], muzzle[2]).applyMatrix4(solved.item).applyMatrix4(root));
      }
    }
    if (result.back && result.back !== held) put(p.weapons[result.back], solved.back, WHITE, WHITE);
  }

  private drawImpostor(actor: Actor, f: CharacterFrame, anim: AnimState, outfit: { suit: Color; accent: Color }, fabric: Color): void {
    let fade = 1;
    euler.set(0, actor.yaw, 0, 'YXZ');
    let height = actor.height / 1.8;
    if (!actor.alive) {
      if (anim.deadAt < 0) anim.deadAt = f.time;
      const t = f.time - anim.deadAt;
      fade = t > 3.2 ? Math.max(0, 1 - (t - 3.2) / 1.2) : 1;
      if (fade <= 0) return;
      euler.x = Math.min(1, t / 0.55) * 1.45;
      height = 1;
    }
    const gliding = actor.alive && (actor.move === 'glide' || actor.move === 'freefall');
    if (gliding) {
      euler.x = -1.25;
      height = 1;
    }
    q.setFromEuler(euler);
    const offset = gliding ? v.set(0, 1, 0).applyQuaternion(q).multiplyScalar(-1).add(up1) : v.set(0, actor.alive ? 0 : 0.12, 0);
    rootMatrix.compose(temp.copy(pos).add(offset), q, scale.set(1, height, 1));
    if (actor.alive && !gliding) {
      // Stooped and climbing poses: lean the silhouette so its head is on the head hitbox.
      const head = headCenter(actor, pos);
      v.set(head.x, head.y, head.z).sub(pos).divideScalar(IMPOSTOR_HEAD);
      rootMatrix.elements[4] = v.x;
      rootMatrix.elements[5] = v.y;
      rootMatrix.elements[6] = v.z;
    }
    this.parts.impostor.push(rootMatrix, outfit.suit, outfit.accent, fade);
    if (gliding) {
      for (let s = -1; s <= 1; s += 2) {
        wingMatrix.makeBasis(temp.set(s * 0.62, -0.1, 0), v.set(s * 0.05, -1.3, 0), axisZ);
        wingMatrix.setPosition(s * 0.2, 1.38, 0.05);
        this.parts.wing.push(world_.multiplyMatrices(rootMatrix, wingMatrix), fabric, outfit.accent, fade);
      }
    }
    anim.initialised = false;
  }

  dispose(): void {
    for (const p of this.all()) {
      p.mesh.geometry.dispose();
      p.mesh.dispose();
    }
    this.material.dispose();
    this.wingMaterial.dispose();
    this.group.removeFromParent();
  }
}

/** Height of the head on the low-detail silhouette model. */
const IMPOSTOR_HEAD = 1.64;
const pos = new Vector3();
const temp = new Vector3();
const v = new Vector3();
const up1 = new Vector3(0, 1, 0);
const axisZ = new Vector3(0, 0, 1);
const scale = new Vector3();
const q = new Quaternion();
const euler = new Euler();
const sphere = new Sphere();
const rootMatrix = new Matrix4();
const world_ = new Matrix4();
const wingMatrix = new Matrix4();
const solved = new Solved();
const result: PoseResult = { root: rootMatrix, held: null, back: null, wings: 0, visible: true, fade: 1 };
