/**
 * Wind towers (Towerfall), destructible island structures and salvage nodes.
 *
 * OWNER: environment subsystem.
 */
import type { Vec3 } from '../../shared/math';
import type { Sim } from '../sim';
import type { Actor, DestructibleState, SalvageNodeState, TowerState } from '../types';
import type { Collider } from '../world/collider';

export class Environment {
  readonly towers: TowerState[] = [];
  readonly destructibles = new Map<number, DestructibleState>();
  readonly nodes = new Map<number, SalvageNodeState>();
  /** Bumped on any visible change (renderer refresh). */
  version = 0;

  constructor(readonly sim: Sim) {}

  /** Bullet or melee damage against a tower, destructible or node collider. */
  damageCollider(_c: Collider, _amount: number, _by: number | null, _pos: Vec3): void {
    // TODO
  }

  /** Melee contact with an environment collider (harvesting marked nodes). */
  meleeHit(_c: Collider, _actor: Actor): void {
    // TODO
  }

  /** True when `pos` is inside a working tower lift. */
  updraftAt(_pos: Vec3): boolean {
    return false;
  }

  /** The brace under the actor's crosshair, for collapse previews. */
  aimedBrace(_actor: Actor): { tower: number; brace: 0 | 1 } | null {
    return null;
  }

  step(_dt: number): void {
    // TODO
  }
}
