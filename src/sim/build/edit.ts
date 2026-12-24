/**
 * Edit mode: pick tiles on an owned piece with the crosshair, preview the
 * pattern, then confirm, reset or cancel, returning to the previous context.
 * A rejected confirm keeps the old shape and stays in edit mode.
 */
import { addScaled } from '../../shared/math';
import { chestPoint } from '../combat/hitbox';
import type { Sim } from '../sim';
import { BUILD } from '../tuning';
import type { Actor, ActorCommand, EditRuntime, Piece } from '../types';
import type { World } from '../world/world';
import { distanceToPiece, tileAt } from './geometry';
import { setMode } from './mode';
import { rayPiece, reticleRay } from './targeting';
import { EDIT_REASONS } from './validate';

const notice = (sim: Sim, actor: Actor, text: string) => sim.emit({ type: 'notice', actor: actor.id, text });

/** The tile of `piece` under the crosshair, or -1. Openings count: they can be re-filled. */
export function hoverTile(world: World, actor: Actor, piece: Piece): number {
  const ray = reticleRay(world, actor);
  const t = rayPiece(ray, piece, BUILD.editReach + 6);
  return t === null ? -1 : tileAt(piece, addScaled(ray.origin, ray.dir, t + 1e-3));
}

/** Enters edit mode on the owned piece under the crosshair; explains why not otherwise. */
export function startEdit(sim: Sim, actor: Actor): boolean {
  const piece = sim.build.pickOwned(actor);
  const reason = piece ? sim.build.accessReason(actor, piece) : EDIT_REASONS.nothing;
  if (!piece || reason) {
    notice(sim, actor, reason ?? EDIT_REASONS.nothing);
    return false;
  }
  const returnMode = actor.mode === 'build' ? 'build' : 'combat';
  setMode(actor, 'edit');
  actor.edit = {
    pieceId: piece.id,
    version: piece.version,
    selection: piece.removed,
    hover: hoverTile(sim.world, actor, piece),
    paint: null,
    painted: 0,
    dragging: false,
    returnMode,
  };
  return true;
}

function endDrag(edit: EditRuntime): void {
  edit.dragging = false;
  edit.paint = null;
  edit.painted = 0;
}

/** The first tile of a drag decides whether it selects or clears. */
function paintTile(edit: EditRuntime, tile: number): void {
  const bit = 1 << tile;
  if (edit.painted & bit) return;
  edit.paint ??= (edit.selection & bit) === 0;
  edit.selection = edit.paint ? edit.selection | bit : edit.selection & ~bit;
  edit.painted |= bit;
}

function commit(sim: Sim, actor: Actor, edit: EditRuntime, removed: number): void {
  const reason = sim.build.tryEdit(actor, edit.pieceId, removed);
  if (reason) notice(sim, actor, reason);
  else setMode(actor, edit.returnMode);
}

export function stepEdit(sim: Sim, actor: Actor, cmd: ActorCommand): void {
  const edit = actor.edit;
  if (!edit) {
    setMode(actor, 'combat');
    return;
  }
  const piece = sim.build.pieces.get(edit.pieceId);
  let lost: string | null = null;
  if (!piece) lost = EDIT_REASONS.gone;
  else if (piece.owner !== actor.id || piece.version !== edit.version) lost = EDIT_REASONS.stale;
  else if (distanceToPiece(chestPoint(actor), piece) > BUILD.editReach + BUILD.editSlack) lost = EDIT_REASONS.far;
  if (!piece || lost) {
    notice(sim, actor, lost ?? EDIT_REASONS.gone);
    setMode(actor, edit.returnMode);
    return;
  }
  if (cmd.editCancelPressed || cmd.buildTogglePressed) {
    setMode(actor, edit.returnMode);
    return;
  }
  if (cmd.selectSlot !== null || cmd.cycleSlot !== 0) {
    setMode(actor, 'combat');
    return;
  }
  if (cmd.editResetPressed) {
    endDrag(edit);
    commit(sim, actor, edit, 0);
    return;
  }
  edit.hover = hoverTile(sim.world, actor, piece);
  // Confirm wins over a select on the same tick, and ends any drag.
  if (cmd.editConfirmPressed) {
    endDrag(edit);
    commit(sim, actor, edit, edit.selection);
    return;
  }
  if (cmd.editSelectPressed) {
    endDrag(edit);
    edit.dragging = true;
  }
  if (!edit.dragging) return;
  if (edit.hover >= 0 && (cmd.editSelectPressed || cmd.editSelectHeld)) paintTile(edit, edit.hover);
  if (!cmd.editSelectHeld) {
    const selected = edit.painted !== 0;
    endDrag(edit);
    if (selected && cmd.confirmOnRelease) commit(sim, actor, edit, edit.selection);
  }
}
