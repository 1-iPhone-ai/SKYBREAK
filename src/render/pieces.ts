/**
 * Player-built pieces drawn from their exact collision shapes, with a short
 * build pop, discrete damage cracks, door panels and collapse warning flashes.
 */
import { Group } from 'three';
import { damageStage } from '../sim/env/environment';
import { DOOR_PART, pieceParts, type PiecePart } from '../sim/build/geometry';
import { doorColumn, isDoorPattern } from '../sim/build/patterns';
import type { Sim } from '../sim/sim';
import { BUILD } from '../sim/tuning';
import type { Piece } from '../sim/types';
import type { ColliderDef } from '../sim/world/collider';
import { ShapePools } from './shapes';

const DAMAGE = [0, 0.55, 1, 1] as const;
const POP = 0.22;

interface Entry {
  signature: string;
  parts: ColliderDef[];
}

export class PieceView {
  readonly group = new Group();
  private readonly pools = new ShapePools();
  private readonly cache = new Map<number, Entry>();
  private readonly flashes = new Map<number, number>();
  private sim: Sim | null = null;
  private version = -1;

  constructor() {
    this.group.add(this.pools.group);
  }

  setSim(sim: Sim | null): void {
    this.sim = sim;
    this.version = -1;
    this.cache.clear();
    this.flashes.clear();
    this.pools.begin();
    this.pools.end();
  }

  hit(pieceId: number): void {
    this.flashes.set(pieceId, 0.12);
  }

  update(dt: number): void {
    const sim = this.sim;
    if (!sim) return;
    const build = sim.build;
    let dirty = build.version !== this.version || this.flashes.size > 0;
    const now = sim.match.time;
    if (!dirty) {
      for (const piece of build.pieces.values()) {
        if (now - piece.placedAt < POP + 0.05 || piece.collapseTimer !== null) {
          dirty = true;
          break;
        }
      }
    }
    for (const [id, t] of this.flashes) {
      if (t - dt <= 0) this.flashes.delete(id);
      else this.flashes.set(id, t - dt);
    }
    if (!dirty) return;
    this.version = build.version;
    this.pools.begin();
    const seen = new Set<number>();
    for (const piece of build.pieces.values()) {
      seen.add(piece.id);
      const signature = `${piece.removed}:${piece.doorOpen}:${piece.y}:${piece.gx}:${piece.gz}`;
      let entry = this.cache.get(piece.id);
      if (!entry || entry.signature !== signature) {
        entry = { signature, parts: visualParts(piece) };
        this.cache.set(piece.id, entry);
      }
      const age = now - piece.placedAt;
      const k = age < POP ? Math.max(0, age / POP) : 1;
      // Ease-out with a slight overshoot.
      const scaleY = k < 1 ? 0.35 + 0.65 * (1 + 2.2 * (k - 1) ** 3 + 1.2 * (k - 1) ** 2) : 1;
      const flash = Math.max(k < 1 ? 1 - k : 0, (this.flashes.get(piece.id) ?? 0) * 4);
      const warn = piece.collapseTimer !== null ? 1 : 0;
      const damage = DAMAGE[damageStage(piece.hp, piece.maxHp)];
      for (const def of entry.parts) this.pools.add(def, { damage, flash, warn, scaleY });
    }
    this.pools.end();
    for (const id of this.cache.keys()) if (!seen.has(id)) this.cache.delete(id);
  }

  dispose(): void {
    this.pools.dispose();
    this.group.removeFromParent();
  }
}

/** Collision parts plus the look of doors (closed panel, or swung open). */
function visualParts(piece: Piece): ColliderDef[] {
  const parts: PiecePart[] = pieceParts(piece, piece.removed, piece.doorOpen);
  // A floor's top is flush with level ground; draw it a hair higher so the terrain cannot show through.
  const lift = piece.type === 'floor' ? 0.03 : 0;
  const out = parts.map(({ def, part }) => {
    const shown = lift ? { ...def, y0: def.y0 + lift, y1: def.y1 + lift } : def;
    return part === DOOR_PART ? { ...shown, visual: 'walkway' as const } : shown;
  });
  if (piece.type === 'wall' && piece.doorOpen && isDoorPattern(piece.removed)) {
    const closed = pieceParts(piece, piece.removed, false).find((s) => s.part === DOOR_PART)?.def;
    if (closed) {
      const width = BUILD.cell / 3;
      const along = doorColumn(piece.removed) * width;
      const thin = BUILD.doorThickness / 2;
      const x0 = piece.gx * BUILD.cell;
      const z0 = piece.gz * BUILD.cell;
      const open: ColliderDef =
        piece.axis === 'x'
          ? { ...closed, x: x0 + along + thin, z: z0 + width / 2, hx: thin, hz: width / 2, visual: 'walkway' }
          : { ...closed, x: x0 + width / 2, z: z0 + along + thin, hx: width / 2, hz: thin, visual: 'walkway' };
      out.push(open);
    }
  }
  return out;
}
