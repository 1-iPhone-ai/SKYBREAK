/**
 * Build ruleset HUD: the BUILD / EDIT mode badge, piece selector, placement
 * failures with a symbol and reason, edit instructions with a tile preview and
 * the health and owner of the targeted piece.
 */
import type { InputAction, BindingContext } from '../../input/types';
import { isAllowedPattern, TILE_GRID } from '../../sim/build/patterns';
import { BUILD } from '../../sim/tuning';
import type { Actor, PieceType } from '../../sim/types';
import { h, icon, pulse, setClass, setHtml, setStyle, setText, show } from '../dom';
import { glyphFor } from '../env';
import { pieceIcon, reasonIcon, salvageIcon, warnIcon } from '../icons';
import { editGridOrder, facingQuadrant, reasonSymbol } from '../logic';
import { PIECE_NAME } from '../text';
import { glyph } from '../widgets';
import type { Frame } from './frame';

const PIECES: PieceType[] = ['wall', 'floor', 'ramp', 'roof'];

interface Card {
  el: HTMLElement;
  key: HTMLElement;
}

export class BuildHud {
  /** Mode badge and piece selector (bottom centre). */
  readonly el: HTMLElement;
  /** Placement failure under the reticle. */
  readonly failure: HTMLElement;
  /** Targeted piece health and owner. */
  readonly target: HTMLElement;

  private readonly mode = h('div', { class: 'sb-build-mode', attrs: { role: 'status' } });
  private readonly cards: Record<PieceType, Card>;
  private readonly pieces: HTMLElement;
  private readonly salvage = h('b');
  private readonly cost = h('span', 'sb-build-cost');
  private readonly actions = h('div', 'sb-build-actions');
  private readonly grid = h('div', 'sb-edit-grid');
  private readonly cells: HTMLElement[] = Array.from({ length: 9 }, () => h('span', 'sb-edit-cell'));
  private readonly patternNote = h('span', 'sb-edit-note');
  private readonly editBox: HTMLElement;
  private readonly failIcon = h('span', 'sb-fail-icon');
  private readonly failText = h('span', 'sb-fail-text');
  private readonly targetName = h('b', 'sb-target-name');
  private readonly targetOwner = h('span', 'sb-target-owner');
  private readonly targetHp = h('span', 'sb-target-fill');
  private readonly targetValue = h('span', 'sb-target-value');
  private readonly targetWarn = h('span', 'sb-target-warn', icon(warnIcon()), 'Collapsing');
  private actionsKey = '';
  private rejected = '';
  private rejectedUntil = 0;

  constructor() {
    const card = (type: PieceType): Card => {
      const key = glyph('', 'sb-piece-key');
      const el = h(
        'div',
        'sb-piece',
        key,
        icon(pieceIcon(type), 'sb-piece-icon'),
        h('span', 'sb-piece-name', PIECE_NAME[type]),
        h('span', 'sb-piece-cost', String(BUILD.cost[type])),
      );
      return { el, key };
    };
    this.cards = { wall: card('wall'), floor: card('floor'), ramp: card('ramp'), roof: card('roof') };
    this.grid.append(...this.cells);
    this.pieces = h('div', 'sb-pieces', ...PIECES.map((t) => this.cards[t].el));
    this.editBox = h('div', 'sb-edit-box', this.grid, this.patternNote);
    this.el = h(
      'div',
      'sb-build',
      this.mode,
      this.editBox,
      this.pieces,
      h('div', 'sb-build-meta', icon(salvageIcon()), this.salvage, this.cost),
      this.actions,
    );
    this.failure = h('div', { class: 'sb-fail', attrs: { role: 'status' } }, this.failIcon, this.failText);
    this.target = h(
      'div',
      'sb-target',
      h('div', 'sb-target-row', this.targetName, this.targetOwner),
      h('div', 'sb-target-bar', this.targetHp),
      h('div', 'sb-target-row', this.targetValue, this.targetWarn),
    );
    show(this.el, false);
    show(this.failure, false);
    show(this.target, false);
  }

  /** A placement or edit the sim refused (flashes near the reticle). */
  reject(reason: string, time: number): void {
    this.rejected = reason;
    this.rejectedUntil = time + 1.2;
    pulse(this.failure, 'sb-shake');
  }

  reset(): void {
    this.rejectedUntil = 0;
    this.actionsKey = '';
  }

  update(f: Frame): void {
    const a = f.viewer;
    const building = f.sim.ruleset === 'build' && f.self && a.alive && f.overlay === null;
    const mode = building ? a.mode : 'combat';
    show(this.el, mode !== 'combat');
    if (mode !== 'combat') {
      setText(this.mode, mode === 'build' ? 'Build mode' : 'Edit mode');
      this.mode.dataset.mode = mode;
      show(this.pieces, mode === 'build');
      show(this.editBox, mode === 'edit');
      if (mode === 'build') this.updatePieces(f);
      else this.updateEdit(f);
      const salvage = f.sim.options.unlimitedSalvage ? '∞' : String(a.inventory.salvage);
      setText(this.salvage, salvage);
      setText(this.cost, mode === 'build' ? `salvage · ${PIECE_NAME[a.build.piece]} costs ${BUILD.cost[a.build.piece]}` : 'salvage');
      this.updateActions(f, mode);
    }
    this.updateFailure(f, mode);
    this.updateTarget(f, building);
  }

  private updatePieces(f: Frame): void {
    const a = f.viewer;
    const free = f.sim.options.unlimitedSalvage === true;
    for (const type of PIECES) {
      const card = this.cards[type];
      setText(card.key, glyphFor(f.ctx.input, type, 'build'));
      show(card.key, f.ctx.input.device() !== 'touch');
      setClass(card.el, 'is-selected', a.build.piece === type);
      setClass(card.el, 'is-poor', !free && a.inventory.salvage < BUILD.cost[type]);
    }
  }

  private updateEdit(f: Frame): void {
    const a = f.viewer;
    const edit = a.edit;
    const piece = edit ? f.sim.build.pieces.get(edit.pieceId) : undefined;
    show(this.grid, !!piece);
    if (!edit || !piece) {
      setText(this.patternNote, '');
      return;
    }
    const { cols, rows } = TILE_GRID[piece.type];
    const mirrored =
      piece.type === 'wall' && (piece.axis === 'x' ? a.pos.z < piece.gz * BUILD.cell : a.pos.x > piece.gx * BUILD.cell);
    const order = editGridOrder(piece.type, facingQuadrant(a.yaw), mirrored);
    setStyle(this.grid, '--sb-cols', String(cols));
    setStyle(this.grid, '--sb-rows', String(rows));
    this.cells.forEach((cell, i) => {
      const bit = order[i];
      show(cell, bit !== undefined);
      if (bit === undefined) return;
      setClass(cell, 'is-removed', (edit.selection & (1 << bit)) !== 0);
      setClass(cell, 'is-hover', edit.hover === bit);
    });
    const allowed = isAllowedPattern(piece.type, edit.selection);
    setClass(this.grid, 'is-invalid', !allowed);
    const note =
      piece.type === 'ramp'
        ? edit.selection
          ? 'Ramp direction reversed'
          : 'Select to reverse the ramp'
        : !allowed
          ? 'Unsupported pattern'
          : edit.selection
            ? 'Shaded tiles will be removed'
            : 'Full piece';
    setText(this.patternNote, note);
  }

  private updateActions(f: Frame, mode: 'build' | 'edit'): void {
    const input = f.ctx.input;
    const touch = input.device() === 'touch';
    const g = (action: InputAction, context: BindingContext) => (touch ? '' : glyphFor(input, action, context));
    const rows: [string, string][] =
      mode === 'build'
        ? [
            [g('place', 'build'), 'Place'],
            [g('rotate', 'build'), 'Rotate'],
            [g('repair', 'build'), 'Repair'],
            [g('dismantle', 'build'), 'Dismantle (hold)'],
            [g('edit', 'build'), 'Edit'],
            [g('buildToggle', 'build'), 'Exit'],
          ]
        : [
            [g('editSelect', 'edit'), 'Select tiles (hold to drag)'],
            [g('editConfirm', 'edit'), f.ctx.settings.confirmOnRelease ? 'Confirm (or release)' : 'Confirm'],
            [g('editReset', 'edit'), 'Reset'],
            [g('editCancel', 'edit'), 'Cancel'],
          ];
    const key = rows.map((r) => r.join(':')).join('|');
    if (key === this.actionsKey) return;
    this.actionsKey = key;
    this.actions.replaceChildren(...rows.map(([k, label]) => h('span', 'sb-hint', k ? glyph(k) : null, label)));
  }

  private updateFailure(f: Frame, mode: 'combat' | 'build' | 'edit'): void {
    let reason = '';
    if (f.self && this.rejectedUntil > f.time) reason = this.rejected;
    else if (mode === 'build') {
      const p = f.sim.build.target(f.viewer, f.viewer.build.piece);
      if (!p.valid) reason = p.reason;
    }
    show(this.failure, reason !== '' && f.overlay === null);
    if (!reason) return;
    setHtml(this.failIcon, reasonIcon(reasonSymbol(reason)));
    setText(this.failText, reason);
  }

  private updateTarget(f: Frame, building: boolean): void {
    const a: Actor = f.viewer;
    const piece = building && a.mode !== 'edit' ? f.sim.build.aimed(a, 30) : null;
    show(this.target, !!piece);
    if (!piece) return;
    setText(this.targetName, PIECE_NAME[piece.type]);
    const own = piece.owner === f.ctx.localId;
    setText(this.targetOwner, own ? 'Yours' : `${f.sim.actors[piece.owner]?.name ?? 'Unknown'}’s`);
    setClass(this.target, 'is-own', own);
    setStyle(this.targetHp, 'transform', `scaleX(${Math.max(0, piece.hp / piece.maxHp).toFixed(3)})`);
    setText(this.targetValue, `${Math.ceil(piece.hp)} / ${piece.maxHp}`);
    show(this.targetWarn, piece.collapseTimer !== null);
  }
}
