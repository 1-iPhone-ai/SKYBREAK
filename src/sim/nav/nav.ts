/**
 * Layered grid navigation shared by bots and storm-zone validation. Built from
 * the collision world and updated when structures change.
 *
 * OWNER: navigation subsystem.
 */
import type { Vec3 } from '../../shared/math';
import type { Sim } from '../sim';

/** How a path step is traversed. */
export type NavLink = 'walk' | 'mantle' | 'drop' | 'swim';

export interface NavStep {
  x: number;
  y: number;
  z: number;
  link: NavLink;
}

export interface PathOptions {
  /** Search budget in expanded nodes. */
  maxNodes?: number;
  /** Extra cost per node, e.g. to avoid storm or danger. */
  cost?: (x: number, z: number) => number;
  /** Only use geometry that cannot be destroyed or built by players. */
  permanentOnly?: boolean;
}

export class NavGrid {
  constructor(readonly sim: Sim) {}

  /** Folds in world changes since the last call. */
  refresh(): void {
    // TODO
  }

  findPath(_from: Vec3, _to: Vec3, _opts: PathOptions = {}): NavStep[] | null {
    return null; // TODO
  }

  /** Walking distance, or null if unreachable. */
  pathLength(from: Vec3, to: Vec3, opts: PathOptions = {}): number | null {
    const p = this.findPath(from, to, opts);
    if (!p) return null;
    let d = 0;
    let prev = from;
    for (const s of p) {
      d += Math.hypot(s.x - prev.x, s.z - prev.z);
      prev = s;
    }
    return d;
  }

  /** Closest walkable point to `pos` within a few metres. */
  nearest(_pos: Vec3): Vec3 | null {
    return null; // TODO
  }
}
