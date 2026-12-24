/**
 * World loot and interaction targeting.
 *
 * OWNER: combat/inventory subsystem.
 */
import type { Vec3 } from '../../shared/math';
import { clone } from '../../shared/math';
import type { Sim } from '../sim';
import type { Actor, Cache, LootContent, LootItem } from '../types';

export class LootStore {
  readonly items = new Map<number, LootItem>();
  readonly caches: Cache[] = [];
  private nextId = 1;
  /** Bumped on every change so views can refresh cheaply. */
  version = 0;

  add(pos: Vec3, content: LootContent, source: LootItem['source']): LootItem {
    const item: LootItem = { id: this.nextId++, pos: clone(pos), content, source };
    this.items.set(item.id, item);
    this.version++;
    return item;
  }

  remove(id: number): boolean {
    this.version++;
    return this.items.delete(id);
  }

  near(pos: Vec3, radius: number): LootItem[] {
    const out: LootItem[] = [];
    const r2 = radius * radius;
    for (const it of this.items.values()) {
      const dx = it.pos.x - pos.x;
      const dz = it.pos.z - pos.z;
      if (dx * dx + dz * dz <= r2 && Math.abs(it.pos.y - pos.y) < 2.5) out.push(it);
    }
    return out;
  }
}

export type Interaction =
  | { kind: 'loot'; id: number }
  | { kind: 'cache'; index: number }
  | { kind: 'door'; pieceId: number }
  | { kind: 'switch'; index: number };

/** The thing the actor would interact with right now (drives the prompt and input). */
export function findInteraction(_sim: Sim, _actor: Actor): Interaction | null {
  return null; // TODO
}

/** Seeds map loot and caches, honouring the per-landmark guarantees. */
export function spawnMapLoot(_sim: Sim): void {
  // TODO
}
