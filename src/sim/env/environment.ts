/**
 * Wind towers (Towerfall), destructible island structures and salvage nodes.
 *
 * OWNER: environment subsystem.
 *
 * Everything here behaves identically in both rulesets except salvage nodes,
 * which exist only where players can build.
 */
import type { BraceDef, TowerDef } from '../../map/types';
import { addScaled, clone, dot, lerp3, sub, v3, type Vec3 } from '../../shared/math';
import { cameraPose } from '../combat/aim';
import type { Sim } from '../sim';
import { INVENTORY, SALVAGE, TOWER } from '../tuning';
import type { MapData } from '../../map/types';
import type { Actor, DestructibleState, SalvageNodeState, TowerPhase, TowerState } from '../types';
import type { Collider } from '../world/collider';
import { Destruction } from './destruction';
import { blocksWalkway, pointInPolygon } from './geometry';
import { evacuate, liftBuriedLoot } from './relocate';
import { Towerfall } from './towerfall';

export { damageStage, type DamageStage } from './destruction';
export { fallAngle } from './towerfall';

/** What the HUD and bots need to know about shooting one brace. */
export interface BraceInfo {
  tower: number;
  brace: 0 | 1;
  symbol: BraceDef['symbol'];
  /** The brace itself, e.g. "North brace". */
  label: string;
  /** The crossing it creates, e.g. "North bridge". */
  name: string;
  hint: string;
  /** Ground area the mast will land on. */
  footprint: readonly { x: number; z: number }[];
  /** Walkable line of the landed mast, hinge end first. */
  path: readonly Vec3[];
  /** Centre of the brace, for aiming at it. */
  pos: Vec3;
}

export interface LiftInfo {
  tower: number;
  name: string;
  phase: TowerPhase;
  /** Null once the wind has stopped for good. */
  updraft: TowerDef['updraft'] | null;
  /** Centre of the sniper perch (at deck height), or null once the tower is falling. */
  perch: Vec3 | null;
}

export interface FallWarning {
  tower: number;
  direction: 0 | 1;
  /** Seconds until the mast lands. */
  timeLeft: number;
}

export interface FallenPath {
  tower: number;
  name: string;
  path: Vec3[];
}

export class Environment {
  readonly towers: TowerState[] = [];
  readonly destructibles: Map<number, DestructibleState>;
  readonly nodes = new Map<number, SalvageNodeState>();
  /**
   * Bumped on any visible change (renderer refresh). A falling tower's `angle`
   * additionally changes every tick.
   */
  version = 0;

  private readonly falls = new Map<number, Towerfall>();
  private readonly destruction: Destruction;
  private readonly nodeColliders = new Map<number, number>();

  constructor(readonly sim: Sim) {
    const changed = (): void => {
      this.version++;
    };
    this.destruction = new Destruction(sim, { changed, walkways: () => this.walkways() });
    this.destructibles = this.destruction.states;
    for (const def of sim.map.towers) {
      const tower = new Towerfall(sim, def, changed);
      this.falls.set(def.id, tower);
      this.towers.push(tower.state);
    }
    if (sim.ruleset !== 'build') return;
    for (const n of sim.map.salvageNodes) {
      this.nodes.set(n.id, { id: n.id, hits: 0, destroyed: false });
      this.nodeColliders.set(n.id, this.addNodeCollider(n));
    }
  }

  /** Practice only: every harvested pile is stacked up again. */
  restoreNodes(): void {
    for (const n of this.sim.map.salvageNodes) {
      const state = this.nodes.get(n.id);
      if (!state) continue;
      if (state.destroyed) this.nodeColliders.set(n.id, this.addNodeCollider(n));
      state.destroyed = false;
      state.hits = 0;
    }
    this.version++;
  }

  private addNodeCollider(n: MapData['salvageNodes'][number]): number {
    const size = SALVAGE.nodeSize;
    return this.sim.world.add(
      {
        shape: 'box',
        x: n.x,
        z: n.z,
        y0: n.y,
        y1: n.y + size.y,
        hx: size.x / 2,
        hz: size.z / 2,
        yaw: n.yaw,
        surface: 'metal',
        visual: 'invisible',
      },
      { kind: 'node', id: n.id },
    ).id;
  }

  /** Bullet or melee damage against a tower, destructible or node collider. */
  damageCollider(c: Collider, amount: number, by: number | null, pos: Vec3): void {
    if (!(amount > 0)) return;
    const { kind, id, part } = c.owner;
    if (kind === 'destructible') this.destruction.damage(id, amount, by, pos);
    else if (kind === 'tower' && (part === 0 || part === 1)) this.falls.get(id)?.hitBrace(part, amount, by, pos);
    // Nodes only yield to the pick, and mast sections never break: a landed bridge stays.
  }

  /** Melee contact with an environment collider (harvesting marked nodes). */
  meleeHit(c: Collider, actor: Actor): void {
    if (this.sim.ruleset !== 'build' || c.owner.kind !== 'node' || !actor.alive) return;
    const node = this.nodes.get(c.owner.id);
    if (!node || node.destroyed) return;
    const inventory = actor.inventory;
    const amount = Math.max(0, Math.min(SALVAGE.perHit, INVENTORY.salvageMax - inventory.salvage));
    inventory.salvage += amount;
    node.hits++;
    this.sim.emit({ type: 'harvest', actor: actor.id, pos: v3(c.def.x, (c.def.y0 + c.def.y1) / 2, c.def.z), amount });
    if (node.hits >= SALVAGE.nodeHits) this.removeNode(node);
    this.version++;
  }

  /** True when `pos` is inside a working tower lift. */
  updraftAt(pos: Vec3): boolean {
    for (const tower of this.falls.values()) if (tower.inLift(pos)) return true;
    return false;
  }

  /** The brace under the actor's crosshair, for collapse previews. */
  aimedBrace(actor: Actor): { tower: number; brace: 0 | 1 } | null {
    if (!actor.alive) return null;
    const ray = cameraPose(this.sim.world, actor);
    // Start level with the actor, so nothing between the camera and their back counts.
    const behind = Math.max(0, dot(sub(ray.pivot, ray.origin), ray.dir));
    const hit = this.sim.world.raycast(addScaled(ray.origin, ray.dir, behind), ray.dir, TOWER.previewRange, 'shots');
    const owner = hit?.collider?.owner;
    if (owner?.kind !== 'tower' || (owner.part !== 0 && owner.part !== 1)) return null;
    return { tower: owner.id, brace: owner.part };
  }

  braceInfo(tower: number, brace: 0 | 1): BraceInfo | null {
    const def = this.falls.get(tower)?.def;
    if (!def) return null;
    const { symbol, label, collider: c } = def.braces[brace];
    const { name, hint, footprint, path } = def.falls[brace];
    return { tower, brace, symbol, label, name, hint, footprint, path, pos: v3(c.x, (c.y0 + c.y1) / 2, c.z) };
  }

  /** Every tower's lift and perch as they are right now. */
  liftInfo(): LiftInfo[] {
    return [...this.falls.values()].map(({ def, state, perch }) => {
      const standing = state.phase === 'standing';
      return {
        tower: def.id,
        name: def.name,
        phase: state.phase,
        updraft: standing ? def.updraft : null,
        perch: standing ? clone(perch) : null,
      };
    });
  }

  /** Set while `pos` is in the landing footprint of a tower that is coming down. */
  fallWarning(pos: Vec3): FallWarning | null {
    for (const tower of this.falls.values()) {
      const { id, phase, direction } = tower.state;
      const fall = tower.fall;
      if (phase !== 'falling' || direction === null || !fall) continue;
      if (pointInPolygon(pos.x, pos.z, fall.footprint)) return { tower: id, direction, timeLeft: tower.timeLeft };
    }
    return null;
  }

  /** Walkable bridges made by fallen towers (navigation, bots, storm checks, minimap). */
  fallenPaths(): FallenPath[] {
    const out: FallenPath[] = [];
    for (const { def, state, fall } of this.falls.values()) {
      if (state.phase === 'fallen' && fall) out.push({ tower: def.id, name: fall.name, path: fall.path.map(clone) });
    }
    return out;
  }

  step(dt: number): void {
    this.destruction.step(dt);
    for (const tower of this.falls.values()) {
      const landed = tower.step(dt);
      if (landed) this.settle(tower, landed);
    }
  }

  /** Everything a landed mast changes happens within this one tick. */
  private settle(tower: Towerfall, landed: Collider[]): void {
    const { id, direction, brokenBy } = tower.state;
    const fall = tower.fall;
    if (direction === null || !fall) return;
    this.sim.build.destroyOverlapping(fall.colliders, brokenBy);
    this.crushObstructions(landed, brokenBy);
    evacuate(this.sim, landed, fall.path);
    liftBuriedLoot(this.sim, landed);
    const pos = lerp3(fall.path[0] ?? tower.def.base, fall.path[fall.path.length - 1] ?? tower.def.base, 0.5);
    this.sim.emit({ type: 'towerFallen', pos, tower: id, direction });
  }

  /** Map structures and nodes poking through the new walkway are smashed. */
  private crushObstructions(deck: readonly Collider[], by: number | null): void {
    const blocks = (colliderId: number): boolean => {
      const c = this.sim.world.get(colliderId);
      return c !== undefined && blocksWalkway(c, deck);
    };
    for (const s of this.destructibles.values()) {
      if (!s.destroyed && s.colliderIds.some(blocks)) this.destruction.destroy(s.id, by, true);
    }
    for (const node of this.nodes.values()) {
      if (!node.destroyed && blocks(this.nodeColliders.get(node.id)!)) this.removeNode(node);
    }
  }

  private removeNode(node: SalvageNodeState): void {
    node.destroyed = true;
    this.sim.world.remove(this.nodeColliders.get(node.id)!);
    this.version++;
  }

  private walkways(): Collider[] {
    return [...this.falls.values()].flatMap((tower) => tower.fallen);
  }
}
