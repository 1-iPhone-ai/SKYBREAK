/** Bounded cosmetic debris: tumbling chunks that bounce on the terrain and shrink away. */
import { BoxGeometry, Color, DynamicDrawUsage, Euler, InstancedMesh, Matrix4, MeshLambertMaterial, Quaternion, Vector3 } from 'three';
import type { Terrain } from '../../sim/world/terrain';

interface Chunk {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  wx: number;
  wz: number;
  sx: number;
  sy: number;
  sz: number;
  age: number;
  life: number;
  floor: number;
}

const m = new Matrix4();
const q = new Quaternion();
const e = new Euler();
const p = new Vector3();
const s = new Vector3();

export class Debris {
  readonly mesh: InstancedMesh;
  private readonly chunks: (Chunk | null)[];
  private next = 0;
  private terrain: Terrain | null = null;
  private live = 0;

  constructor(private readonly capacity: number) {
    this.mesh = new InstancedMesh(new BoxGeometry(1, 1, 1), new MeshLambertMaterial(), capacity);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.setColorAt(0, new Color(1, 1, 1));
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.chunks = new Array<Chunk | null>(capacity).fill(null);
  }

  setTerrain(terrain: Terrain): void {
    this.terrain = terrain;
  }

  spawn(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    sx: number,
    sy: number,
    sz: number,
    color: Color,
    life = 1.8,
    floor?: number,
  ): void {
    const i = this.next;
    this.next = (this.next + 1) % this.capacity;
    const r = Math.random;
    this.chunks[i] = {
      x, y, z, vx, vy, vz,
      rx: r() * 6, ry: r() * 6, rz: r() * 6,
      wx: (r() - 0.5) * 12,
      wz: (r() - 0.5) * 12,
      sx, sy, sz,
      age: 0,
      life: life * (0.8 + r() * 0.4),
      floor: floor ?? -Infinity,
    };
    this.mesh.setColorAt(i, color);
    this.mesh.instanceColor!.needsUpdate = true;
    this.live = Math.max(this.live, i + 1);
  }

  update(dt: number): void {
    if (this.live === 0) return;
    let alive = false;
    for (let i = 0; i < this.live; i++) {
      const c = this.chunks[i];
      if (!c) {
        this.mesh.setMatrixAt(i, m.makeScale(0, 0, 0));
        continue;
      }
      c.age += dt;
      if (c.age >= c.life) {
        this.chunks[i] = null;
        this.mesh.setMatrixAt(i, m.makeScale(0, 0, 0));
        continue;
      }
      alive = true;
      c.vy -= 16 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.z += c.vz * dt;
      const ground = Math.max(c.floor, this.terrain ? this.terrain.heightAt(c.x, c.z) : 0) + c.sy / 2;
      if (c.y < ground) {
        c.y = ground;
        c.vy = Math.abs(c.vy) * 0.28;
        c.vx *= 0.6;
        c.vz *= 0.6;
        c.wx *= 0.5;
        c.wz *= 0.5;
        if (c.vy < 1) c.vy = 0;
      }
      c.rx += c.wx * dt;
      c.rz += c.wz * dt;
      const shrink = c.age > c.life - 0.4 ? (c.life - c.age) / 0.4 : 1;
      q.setFromEuler(e.set(c.rx, c.ry, c.rz));
      m.compose(p.set(c.x, c.y, c.z), q, s.set(c.sx * shrink, c.sy * shrink, c.sz * shrink));
      this.mesh.setMatrixAt(i, m);
    }
    this.mesh.count = alive ? this.live : 0;
    if (!alive) this.live = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  clear(): void {
    this.chunks.fill(null);
    this.live = 0;
    this.next = 0;
    this.mesh.count = 0;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as MeshLambertMaterial).dispose();
    this.mesh.dispose();
    this.mesh.removeFromParent();
  }
}
