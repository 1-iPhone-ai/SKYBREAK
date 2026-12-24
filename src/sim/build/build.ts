/**
 * Player construction: grid placement, support and collapse, damage, repair,
 * dismantling, doors and edit patterns. Disabled entirely under zero build.
 *
 * OWNER: build subsystem.
 */
import type { Sim } from '../sim';
import type { Actor, ActorCommand, Piece, PieceType } from '../types';
import type { ColliderDef } from '../world/collider';

export interface Placement {
  type: PieceType;
  gx: number;
  gz: number;
  axis: 'x' | 'z';
  y: number;
  rot: 0 | 1 | 2 | 3;
  valid: boolean;
  /** Short player-facing explanation when invalid. */
  reason: string;
}

export class BuildSystem {
  readonly pieces = new Map<number, Piece>();
  /** Bumped on any change to pieces (renderer refresh). */
  version = 0;

  constructor(readonly sim: Sim) {}

  /** The placement `actor` would get for `type` right now, with validity. */
  target(_actor: Actor, type: PieceType): Placement {
    return { type, gx: 0, gz: 0, axis: 'x', y: 0, rot: 0, valid: false, reason: 'not implemented' };
  }

  place(_actor: Actor, _type: PieceType): Piece | null {
    return null;
  }

  damage(_pieceId: number, _amount: number, _by: number | null): void {
    // TODO
  }

  /** The piece under the actor's crosshair within `maxDist` of the actor. */
  aimed(_actor: Actor, _maxDist: number): Piece | null {
    return null;
  }

  /** Collision shapes of a piece or placement with a given removal pattern. */
  shapes(_p: Pick<Piece, 'type' | 'gx' | 'gz' | 'axis' | 'y' | 'rot'>, _removed: number, _doorOpen: boolean): ColliderDef[] {
    return [];
  }

  toggleDoor(_actor: Actor, _pieceId: number): void {
    // TODO
  }

  step(_dt: number): void {
    // TODO: support checks and collapse timers
  }
}

/** Build-mode and edit-mode commands for one actor. */
export function stepBuild(_sim: Sim, _actor: Actor, _cmd: ActorCommand, _dt: number): void {
  // TODO
}
