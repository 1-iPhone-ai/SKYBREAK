/**
 * Events emitted by the simulation. Audio, visual effects, HUD indicators and
 * bot hearing all consume these, so anything the player can perceive is here.
 */
import type { Vec3 } from '../shared/math';
import type { ConsumableId, DamageCause, LootContent, PieceType, Surface, WeaponId } from './types';

export type FootstepKind = 'walk' | 'run' | 'sprint' | 'crouch';

export type GameEvent =
  | { type: 'footstep'; actor: number; pos: Vec3; surface: Surface; kind: FootstepKind }
  | { type: 'jump'; actor: number; pos: Vec3 }
  | { type: 'land'; actor: number; pos: Vec3; surface: Surface; speed: number }
  | { type: 'slide'; actor: number; pos: Vec3; surface: Surface }
  | { type: 'mantle'; actor: number; pos: Vec3; kind: 'vault' | 'mantle' }
  | { type: 'splash'; actor: number; pos: Vec3 }
  | { type: 'swim'; actor: number; pos: Vec3 }
  | { type: 'deploy'; actor: number; pos: Vec3 }
  | { type: 'shot'; actor: number; pos: Vec3; weapon: WeaponId; tracers: { from: Vec3; to: Vec3 }[]; blocked: boolean }
  | { type: 'impact'; pos: Vec3; normal: Vec3; surface: Surface | 'flesh' }
  | {
      type: 'hit';
      actor: number; // victim
      attacker: number | null;
      pos: Vec3;
      amount: number;
      layer: 'overshield' | 'armor' | 'health';
      headshot: boolean;
      cause: DamageCause;
    }
  | { type: 'armorBreak'; actor: number; pos: Vec3; layer: 'armor' | 'overshield' }
  | {
      type: 'eliminated';
      actor: number;
      by: number | null;
      cause: DamageCause;
      weapon: WeaponId | null;
      pos: Vec3;
      headshot: boolean;
    }
  | { type: 'reload'; actor: number; pos: Vec3; weapon: WeaponId; done: boolean }
  | { type: 'equip'; actor: number; pos: Vec3 }
  | { type: 'dryfire'; actor: number; pos: Vec3 }
  | { type: 'melee'; actor: number; pos: Vec3 }
  | { type: 'meleeHit'; actor: number; pos: Vec3; surface: Surface | 'flesh' }
  | { type: 'useStart'; actor: number; pos: Vec3; item: ConsumableId }
  | { type: 'useCancel'; actor: number; pos: Vec3; item: ConsumableId; reason: string }
  | { type: 'useDone'; actor: number; pos: Vec3; item: ConsumableId }
  | { type: 'pickup'; actor: number; pos: Vec3; content: LootContent; auto: boolean }
  | { type: 'drop'; actor: number; pos: Vec3 }
  | { type: 'cacheOpen'; actor: number; pos: Vec3 }
  | { type: 'harvest'; actor: number; pos: Vec3; amount: number }
  | { type: 'notice'; actor: number; text: string }
  | { type: 'build'; actor: number; pos: Vec3; piece: PieceType; pieceId: number }
  | { type: 'buildReject'; actor: number; reason: string }
  | { type: 'pieceDamage'; pos: Vec3; pieceId: number; by: number | null }
  | { type: 'pieceDestroyed'; pos: Vec3; pieceId: number; piece: PieceType; by: number | null; collapse: boolean }
  | { type: 'collapseWarning'; pos: Vec3; pieceId: number }
  | { type: 'edit'; actor: number; pos: Vec3; pieceId: number }
  | { type: 'door'; actor: number; pos: Vec3; open: boolean }
  | { type: 'repair'; actor: number; pos: Vec3; pieceId: number }
  | { type: 'destructibleDamage'; pos: Vec3; id: number; by: number | null }
  | { type: 'destructibleDestroyed'; pos: Vec3; id: number; by: number | null; collapse: boolean }
  | { type: 'braceHit'; pos: Vec3; tower: number; brace: 0 | 1; by: number | null }
  | { type: 'towerWarning'; pos: Vec3; tower: number; direction: 0 | 1; by: number | null }
  | { type: 'towerFallen'; pos: Vec3; tower: number; direction: 0 | 1 }
  | { type: 'stormPhase'; stage: 'warn' | 'close' | 'final' | 'closed'; cycle: number }
  | { type: 'matchEnd'; winner: number | null; draw: boolean }
  /** Practice only: an actor used a ruleset switch (`map.practice.switches[index]`). */
  | { type: 'switch'; actor: number; index: number; pos: Vec3 };

export type GameEventType = GameEvent['type'];
