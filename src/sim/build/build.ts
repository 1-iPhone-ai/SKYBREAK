/**
 * Player construction: grid placement, support and collapse, damage, repair,
 * dismantling, doors and edit patterns. Disabled entirely under zero build.
 *
 * OWNER: build subsystem.
 */
import { dist, forwardXZ, type Vec3 } from '../../shared/math';
import { chestPoint } from '../combat/hitbox';
import type { Sim } from '../sim';
import { BUILD, INVENTORY } from '../tuning';
import type { Actor, ActorCommand, Piece, PieceType } from '../types';
import type { Collider, ColliderDef } from '../world/collider';
import { hullOf, hullsOverlap } from './convex';
import { startEdit, stepEdit } from './edit';
import {
  cellOf,
  DOOR_PART,
  distanceToPiece,
  doorCenter,
  facingDir,
  footprint,
  pieceParts,
  slotCenter,
  turn,
  type PieceShape,
} from './geometry';
import { canBuild, cancelHold, setMode } from './mode';
import { isAllowedPattern, isDoorPattern } from './patterns';
import { contactsOf, isAnchored, SupportGraph } from './support';
import { aimSlot, cellAhead, rayPiece, reticleRay, snapHeight, type Slot } from './targeting';
import {
  anyoneInside,
  BUILD_REASONS,
  buriedShare,
  EDIT_REASONS,
  inProtectedZone,
  outOfReach,
  staticOverlapShare,
  tooHigh,
} from './validate';

export { DOOR_PART, slotCenter, tileQuad, type PieceShape } from './geometry';
export { doorColumn, isAllowedPattern, isDoorPattern, isFiringPort, isWindowPattern, patternName, TILE_GRID, tilesFor } from './patterns';
export { BUILD_REASONS, EDIT_REASONS } from './validate';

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

  private nextId = 1;
  private readonly graph = new SupportGraph();
  /** Pieces resting on terrain or static geometry. */
  private readonly anchored = new Set<number>();
  /** Pieces near outside world changes whose anchoring must be re-checked. */
  private readonly unsettled = new Set<number>();
  /** World version up to which outside changes have been noted. */
  private worldSeq = 0;
  /** Match time of each actor's last placement. */
  private readonly lastPlaced = new Map<number, number>();

  constructor(readonly sim: Sim) {}

  // -------------------------------------------------------------- placement

  /** The placement `actor` would get for `type` right now, with validity. */
  target(actor: Actor, type: PieceType): Placement {
    const aim = aimSlot(actor, type);
    const snapped = (slot: Slot) => snapHeight(this.sim.world, this.graph, slot, aim.ref, aim.feet);
    const y = snapped(aim.slot);
    const first = this.evaluate(actor, aim.slot, y);
    if ((type !== 'ramp' && type !== 'floor') || !anyoneInside([actor], pieceParts({ ...aim.slot, y }, 0, false))) return first;
    return this.sidestep(actor, aim.slot, y, snapped) ?? first;
  }

  /**
   * Slopes and cell boundaries can put the builder inside the slot ahead. A floor
   * then goes underfoot (there, or in their own cell); failing that, or for a
   * ramp, one cell further on. When none of those is valid the first of them is
   * returned, so the reason shown is about the world rather than the builder.
   */
  private sidestep(actor: Actor, slot: Slot, y: number, snapped: (slot: Slot) => number): Placement | null {
    const tries: (() => Placement)[] = [];
    const attemptAt = (s: Slot, at: number) => tries.push(() => this.evaluate(actor, s, at));
    if (slot.type === 'floor') {
      const step = BUILD.heightStep;
      const underfoot = Math.floor((actor.pos.y + BUILD.footTolerance) / step) * step + 0;
      const own = { ...slot, gx: cellOf(actor.pos.x), gz: cellOf(actor.pos.z) };
      attemptAt(slot, Math.min(y, underfoot));
      attemptAt(own, Math.min(snapped(own), underfoot));
    }
    // Looking straight down asks for a floor here, not one further away.
    if (slot.type === 'ramp' || actor.pitch >= -BUILD.steepPitch) {
      const on = cellAhead(slot, facingDir(actor.yaw));
      attemptAt(on, snapped(on));
    }
    let fallback: Placement | null = null;
    for (const attempt of tries) {
      const p = attempt();
      if (p.valid) return p;
      fallback ??= p;
    }
    return fallback;
  }

  /**
   * Evaluates a chosen slot (for bots). The base height snaps to neighbours or
   * ground as close to `yHint` as possible; the default is the actor's level
   * (one level up for roofs).
   */
  placementAt(actor: Actor, type: PieceType, gx: number, gz: number, axis: 'x' | 'z', rot: number, yHint?: number): Placement {
    const slot: Slot = {
      type,
      gx,
      gz,
      axis: type === 'wall' ? axis : 'x',
      rot: type === 'ramp' || type === 'roof' ? turn(rot, 0) : 0,
    };
    // Snapping works in floor levels; a roof sits one level above its reference.
    const lift = type === 'roof' ? BUILD.level : 0;
    const ref = yHint === undefined ? actor.pos.y : yHint - lift;
    return this.evaluate(actor, slot, snapHeight(this.sim.world, this.graph, slot, ref));
  }

  /** Re-checks a placement against the current state without moving it. */
  validate(actor: Actor, p: Placement): Placement {
    const slot: Slot = { type: p.type, gx: p.gx, gz: p.gz, axis: p.type === 'wall' ? p.axis : 'x', rot: p.rot };
    return this.evaluate(actor, slot, Math.round(p.y / BUILD.heightStep) * BUILD.heightStep);
  }

  place(actor: Actor, type: PieceType): Piece | null {
    return this.placeAt(actor, this.target(actor, type));
  }

  /** Places a previously evaluated slot, applying every check and cost again. */
  placeAt(actor: Actor, placement: Placement): Piece | null {
    // Bots are held to the same rate as a held place button.
    const last = this.lastPlaced.get(actor.id) ?? -Infinity;
    if (actor.isBot && this.sim.match.time - last < BUILD.repeatInterval - 1e-6) return null;
    const p = this.validate(actor, placement);
    if (!p.valid) return null;
    const piece: Piece = {
      id: this.nextId++,
      type: p.type,
      owner: actor.id,
      gx: p.gx,
      gz: p.gz,
      axis: p.axis,
      y: p.y,
      rot: p.rot,
      hp: BUILD.hp[p.type],
      maxHp: BUILD.hp[p.type],
      removed: 0,
      doorOpen: false,
      colliderIds: [],
      collapseTimer: null,
      version: 1,
      placedAt: this.sim.match.time,
    };
    if (!this.sim.options.unlimitedSalvage) actor.inventory.salvage -= BUILD.cost[p.type];
    this.lastPlaced.set(actor.id, this.sim.match.time);
    this.pieces.set(piece.id, piece);
    this.rebuild(piece);
    this.sim.emit({ type: 'build', actor: actor.id, pos: slotCenter(piece), piece: piece.type, pieceId: piece.id });
    this.refreshSupport();
    return piece;
  }

  private evaluate(actor: Actor, slot: Slot, y: number): Placement {
    const reason = this.invalidReason(actor, { ...slot, y });
    return { type: slot.type, gx: slot.gx, gz: slot.gz, axis: slot.axis, y, rot: slot.rot, valid: reason === '', reason };
  }

  private invalidReason(actor: Actor, p: PieceShape): string {
    const { sim } = this;
    if (sim.ruleset === 'zero') return BUILD_REASONS.disabled;
    if (!canBuild(actor)) return BUILD_REASONS.busy;
    if (!sim.options.unlimitedSalvage && actor.inventory.salvage < BUILD.cost[p.type]) return BUILD_REASONS.salvage;
    if (this.slotTaken(p)) return BUILD_REASONS.duplicate;
    if (tooHigh(sim.world, p)) return BUILD_REASONS.high;
    if (outOfReach(actor, p)) return BUILD_REASONS.far;
    if (inProtectedZone(sim.map.protectedZones, p)) return BUILD_REASONS.protected;
    if (buriedShare(sim.world, p) > BUILD.buriedLimit) return BUILD_REASONS.terrain;
    if (staticOverlapShare(sim.world, p) > BUILD.overlapLimit) return BUILD_REASONS.blocked;
    if (anyoneInside(sim.actors, pieceParts(p, 0, false))) return BUILD_REASONS.occupied;
    const joined = () => this.graph.neighbours(contactsOf(p, 0)).some((id) => this.pieces.get(id)!.collapseTimer === null);
    if (!isAnchored(sim.world, p, 0) && !joined()) return BUILD_REASONS.support;
    return '';
  }

  private slotTaken(p: PieceShape): boolean {
    for (const q of this.pieces.values()) {
      if (q.type !== p.type || q.gx !== p.gx || q.gz !== p.gz || (p.type === 'wall' && q.axis !== p.axis)) continue;
      if (Math.abs(q.y - p.y) < BUILD.slotSpacing) return true;
    }
    return false;
  }

  // -------------------------------------------------------------- targeting

  /** The piece under the actor's crosshair within `maxDist` of the actor. */
  aimed(actor: Actor, maxDist: number): Piece | null {
    const ray = reticleRay(this.sim.world, actor);
    const owner = this.sim.world.raycast(ray.origin, ray.dir, maxDist + 6)?.collider?.owner;
    const piece = owner?.kind === 'piece' ? this.pieces.get(owner.id) : undefined;
    return piece && distanceToPiece(chestPoint(actor), piece) <= maxDist ? piece : null;
  }

  /**
   * The piece that edit, repair and dismantle act on: the nearest of the actor's
   * own pieces under the crosshair (openings included), else whatever is hit.
   */
  pickOwned(actor: Actor): Piece | null {
    const range = BUILD.editReach + 6;
    const ray = reticleRay(this.sim.world, actor);
    const hit = this.sim.world.raycast(ray.origin, ray.dir, range);
    let best: Piece | null = null;
    let bestT = (hit?.t ?? range) + 0.15;
    for (const piece of this.pieces.values()) {
      if (piece.owner !== actor.id || distanceToPiece(ray.origin, piece) > bestT) continue;
      const t = rayPiece(ray, piece, bestT);
      if (t !== null && t < bestT) {
        best = piece;
        bestT = t;
      }
    }
    if (best) return best;
    const owner = hit?.collider?.owner;
    return owner?.kind === 'piece' ? (this.pieces.get(owner.id) ?? null) : null;
  }

  /** Why `actor` may not work on `piece`, or null. */
  accessReason(actor: Actor, piece: Piece, reach: number = BUILD.editReach): string | null {
    if (piece.owner !== actor.id) return EDIT_REASONS.owner;
    if (piece.collapseTimer !== null) return EDIT_REASONS.collapsing;
    if (distanceToPiece(chestPoint(actor), piece) > reach) return EDIT_REASONS.far;
    return null;
  }

  /** Collision shapes of a piece or placement with a given removal pattern. */
  shapes(p: PieceShape, removed: number, doorOpen: boolean): ColliderDef[] {
    return pieceParts(p, removed, doorOpen).map((s) => s.def);
  }

  // -------------------------------------------------------------- editing

  /** Why changing `piece` to `removed` would be refused, or null. Also used for previews. */
  checkEdit(actor: Actor, piece: Piece, removed: number): string | null {
    const { sim } = this;
    if (sim.ruleset === 'zero') return BUILD_REASONS.disabled;
    const access = this.accessReason(actor, piece, BUILD.editReach + BUILD.editSlack);
    if (access) return access;
    if (!isAllowedPattern(piece.type, removed)) return EDIT_REASONS.pattern;
    if (removed === piece.removed) return null;
    if (anyoneInside(sim.actors, pieceParts(piece, removed, false))) return EDIT_REASONS.occupied;
    // Reversing a ramp moves it, possibly into a hillside or a building.
    if (piece.type === 'ramp') {
      if (buriedShare(sim.world, piece, removed) > BUILD.buriedLimit) return EDIT_REASONS.terrain;
      if (staticOverlapShare(sim.world, piece, removed) > BUILD.overlapLimit) return EDIT_REASONS.blocked;
    }
    const override = { id: piece.id, contacts: contactsOf(piece, removed) };
    const seeds = [...this.anchored].filter((id) => id !== piece.id);
    if (isAnchored(sim.world, piece, removed)) seeds.push(piece.id);
    return this.graph.reachable(seeds, override).has(piece.id) ? null : EDIT_REASONS.support;
  }

  /** Applies an edit after the same checks as the edit overlay. Returns why not, or null. */
  tryEdit(actor: Actor, pieceId: number, removed: number): string | null {
    const piece = this.pieces.get(pieceId);
    if (!piece) return EDIT_REASONS.gone;
    const reason = this.checkEdit(actor, piece, removed);
    if (reason || removed === piece.removed) return reason;
    piece.removed = removed;
    piece.doorOpen = false;
    piece.version++;
    this.rebuild(piece);
    this.sim.emit({ type: 'edit', actor: actor.id, pos: slotCenter(piece), pieceId });
    this.refreshSupport();
    return null;
  }

  applyEdit(actor: Actor, pieceId: number, removed: number): boolean {
    return this.tryEdit(actor, pieceId, removed) === null;
  }

  // -------------------------------------------------------------- doors

  /** The door the actor would open or close: the one under the crosshair, else one just ahead. */
  doorTarget(actor: Actor, maxDist: number = INVENTORY.interactReach): Piece | null {
    const chest = chestPoint(actor);
    const near = [...this.pieces.values()]
      .filter((p) => p.type === 'wall' && isDoorPattern(p.removed))
      .map((piece) => ({ piece, centre: doorCenter(piece, piece.removed) }))
      .filter((d) => dist(chest, d.centre) <= maxDist);
    if (near.length === 0) return null;
    const ray = reticleRay(this.sim.world, actor);
    let best: Piece | null = null;
    let bestT = Infinity;
    for (const { piece } of near) {
      const t = rayPiece(ray, piece, maxDist + 6);
      if (t !== null && t < bestT) {
        best = piece;
        bestT = t;
      }
    }
    if (best) return best;
    const f = forwardXZ(actor.yaw);
    const ahead = near
      .filter(({ centre }) => {
        const dx = centre.x - actor.pos.x;
        const dz = centre.z - actor.pos.z;
        const flat = Math.hypot(dx, dz);
        return flat < 1 || (dx * f.x + dz * f.z) / flat > 0.4;
      })
      .sort((a, b) => dist(chest, a.centre) - dist(chest, b.centre));
    return ahead[0]?.piece ?? null;
  }

  /** Anyone may open or close a door, from either side. */
  toggleDoor(actor: Actor, pieceId: number): void {
    const piece = this.pieces.get(pieceId);
    if (this.sim.ruleset === 'zero' || !actor.alive || !piece || piece.type !== 'wall' || !isDoorPattern(piece.removed)) return;
    const centre: Vec3 = doorCenter(piece, piece.removed);
    if (dist(chestPoint(actor), centre) > INVENTORY.interactReach + 0.5) return;
    const open = !piece.doorOpen;
    const panel = () => pieceParts(piece, piece.removed, false).filter((s) => s.part === DOOR_PART);
    if (!open && anyoneInside(this.sim.actors, panel())) {
      this.notice(actor, BUILD_REASONS.occupied);
      return;
    }
    piece.doorOpen = open;
    this.rebuild(piece);
    this.sim.emit({ type: 'door', actor: actor.id, pos: centre, open });
    this.refreshSupport();
  }

  // -------------------------------------------------------------- upkeep

  /** Restores missing durability for salvage, up to one repair action's worth. */
  repair(actor: Actor, pieceId: number): boolean {
    const piece = this.pieces.get(pieceId);
    if (this.sim.ruleset === 'zero' || !actor.alive || !piece) return false;
    const reason = this.accessReason(actor, piece);
    const missing = piece.maxHp - piece.hp;
    if (reason || missing <= 1e-6) {
      this.notice(actor, reason ?? 'Already intact');
      return false;
    }
    let restore = Math.min(missing, BUILD.repairAmount);
    if (!this.sim.options.unlimitedSalvage) {
      restore = Math.min(restore, actor.inventory.salvage * BUILD.repairPerSalvage);
      if (restore <= 0) {
        this.notice(actor, BUILD_REASONS.salvage);
        return false;
      }
      actor.inventory.salvage -= Math.ceil(restore / BUILD.repairPerSalvage - 1e-6);
    }
    piece.hp = Math.min(piece.maxHp, piece.hp + restore);
    this.version++;
    this.sim.emit({ type: 'repair', actor: actor.id, pos: slotCenter(piece), pieceId });
    return true;
  }

  /** Owner removal, without refund. */
  dismantle(actor: Actor, pieceId: number): boolean {
    const piece = this.pieces.get(pieceId);
    if (this.sim.ruleset === 'zero' || !actor.alive || !piece) return false;
    const reason = this.accessReason(actor, piece);
    if (reason) {
      this.notice(actor, reason);
      return false;
    }
    this.destroy(piece, actor.id);
    return true;
  }

  damage(pieceId: number, amount: number, by: number | null): void {
    const piece = this.pieces.get(pieceId);
    if (!piece || !(amount > 0)) return;
    piece.hp = Math.max(0, piece.hp - amount);
    this.version++;
    this.sim.emit({ type: 'pieceDamage', pos: slotCenter(piece), pieceId, by });
    if (piece.hp <= 1e-6) this.destroy(piece, by);
  }

  /** Advances collapse warnings; unsupported pieces come down when theirs runs out. */
  step(dt: number): void {
    // Static geometry may have changed (a destroyed support, a fallen tower).
    if (this.noteWorldChanges()) this.refreshSupport();
    let fell = false;
    for (const piece of [...this.pieces.values()]) {
      if (piece.collapseTimer === null) continue;
      piece.collapseTimer -= dt;
      if (piece.collapseTimer > 1e-6) continue;
      this.remove(piece);
      this.sim.emit({ type: 'pieceDestroyed', pos: slotCenter(piece), pieceId: piece.id, piece: piece.type, by: null, collapse: true });
      fell = true;
    }
    if (fell) this.refreshSupport();
  }

  /** Removes player pieces intersecting any of `shapes` (e.g. a fallen tower); returns how many. */
  destroyOverlapping(shapes: ColliderDef[], by: number | null): number {
    const { world } = this.sim;
    const hulls = shapes.map(hullOf);
    const hits = (c: Collider) => {
      const hull = hullOf(c.def);
      return hulls.some((h) => hullsOverlap(h, hull));
    };
    const doomed = [...this.pieces.values()].filter((p) => p.colliderIds.some((id) => hits(world.get(id)!)));
    for (const piece of doomed) {
      this.remove(piece);
      this.sim.emit({ type: 'pieceDestroyed', pos: slotCenter(piece), pieceId: piece.id, piece: piece.type, by, collapse: false });
    }
    if (doomed.length > 0) this.refreshSupport();
    return doomed.length;
  }

  // -------------------------------------------------------------- internals

  private notice(actor: Actor, text: string): void {
    this.sim.emit({ type: 'notice', actor: actor.id, text });
  }

  private destroy(piece: Piece, by: number | null): void {
    this.remove(piece);
    this.sim.emit({ type: 'pieceDestroyed', pos: slotCenter(piece), pieceId: piece.id, piece: piece.type, by, collapse: false });
    this.refreshSupport();
  }

  /** Replaces a piece's colliders and structural contacts after any shape change. */
  private rebuild(piece: Piece): void {
    this.noteWorldChanges();
    const { world } = this.sim;
    for (const id of piece.colliderIds) world.remove(id);
    piece.colliderIds = pieceParts(piece, piece.removed, piece.doorOpen).map(
      ({ def, part }) => world.add(def, { kind: 'piece', id: piece.id, part }).id,
    );
    this.worldSeq = world.version;
    this.graph.set(piece.id, contactsOf(piece, piece.removed));
    if (isAnchored(world, piece, piece.removed)) this.anchored.add(piece.id);
    else this.anchored.delete(piece.id);
    this.version++;
  }

  private remove(piece: Piece): void {
    this.noteWorldChanges();
    for (const id of piece.colliderIds) this.sim.world.remove(id);
    this.worldSeq = this.sim.world.version;
    piece.colliderIds = [];
    this.pieces.delete(piece.id);
    this.graph.delete(piece.id);
    this.anchored.delete(piece.id);
    this.unsettled.delete(piece.id);
    this.version++;
  }

  /** Marks pieces near world changes made by others for re-anchoring; true if any were. */
  private noteWorldChanges(): boolean {
    const { world } = this.sim;
    if (world.version === this.worldSeq) return false;
    const { regions, seq } = world.changesSince(this.worldSeq);
    this.worldSeq = seq;
    let any = false;
    for (const piece of this.pieces.values()) {
      const f = footprint(piece);
      const near = regions.some(
        (r) => r.minX <= f.maxX + 0.5 && r.maxX >= f.minX - 0.5 && r.minZ <= f.maxZ + 0.5 && r.maxZ >= f.minZ - 0.5,
      );
      if (!near) continue;
      this.unsettled.add(piece.id);
      any = true;
    }
    return any;
  }

  /** Starts or cancels collapse warnings according to what still reaches the ground. */
  private refreshSupport(): void {
    this.noteWorldChanges();
    for (const id of this.unsettled) {
      const piece = this.pieces.get(id)!;
      if (isAnchored(this.sim.world, piece, piece.removed)) this.anchored.add(id);
      else this.anchored.delete(id);
    }
    this.unsettled.clear();
    const supported = this.graph.reachable(this.anchored);
    for (const piece of this.pieces.values()) {
      if (supported.has(piece.id)) {
        if (piece.collapseTimer === null) continue;
        piece.collapseTimer = null;
      } else {
        if (piece.collapseTimer !== null) continue;
        piece.collapseTimer = BUILD.collapseWarning;
        this.sim.emit({ type: 'collapseWarning', pos: slotCenter(piece), pieceId: piece.id });
      }
      this.version++;
    }
  }
}

// ---------------------------------------------------------------- commands

function selectPiece(actor: Actor, type: PieceType): void {
  if (actor.build.piece !== type) actor.build.rotation = 0;
  actor.build.piece = type;
}

/** Tries to place where the actor is looking. Repeats skip the slot just filled and stay quiet. */
function attempt(sim: Sim, actor: Actor, type: PieceType, explicit: boolean): boolean {
  const p = sim.build.target(actor, type);
  const key = `${p.type}:${p.gx}:${p.gz}:${p.axis}:${p.y}`;
  if (!explicit && key === actor.build.lastPlacedKey) return false;
  if (!p.valid) {
    if (explicit) sim.emit({ type: 'buildReject', actor: actor.id, reason: p.reason });
    return false;
  }
  if (!sim.build.placeAt(actor, p)) return false;
  actor.build.placedThisHold = true;
  actor.build.lastPlacedKey = key;
  return true;
}

/**
 * The place buttons. Quick build places on press; otherwise the press previews
 * and the release places. Holding repeats along new cells at a fixed rate.
 */
function stepPlacing(sim: Sim, actor: Actor, cmd: ActorCommand, dt: number): void {
  const b = actor.build;
  const held = cmd.buildHold;
  if (cmd.buildCancel) {
    cancelHold(b);
    b.armed = false;
  }
  const pressed = held !== null && held !== b.holdPiece;
  if (pressed) selectPiece(actor, held);
  if (cmd.rotatePressed) b.rotation = (b.rotation + 1) % 4;
  if (!b.armed) {
    // A button already down when building started does nothing until released.
    if (held === null) b.armed = true;
    return;
  }
  if (held === null) {
    // Preview-first: the release places, unless the hold already has.
    if (b.holdPiece !== null && !b.placedThisHold) attempt(sim, actor, b.holdPiece, true);
    cancelHold(b);
    return;
  }
  if (pressed) {
    b.holdPiece = held;
    b.holdTime = 0;
    // A quick press is this hold's placement even if refused: its release never places.
    b.placedThisHold = cmd.quickBuild;
    b.lastPlacedKey = null;
    // The same pause before repeating either way, so one tap is one piece.
    b.repeatTimer = BUILD.repeatDelay;
    if (cmd.quickBuild) attempt(sim, actor, held, true);
    return;
  }
  b.holdTime += dt;
  b.repeatTimer -= dt;
  if (b.repeatTimer <= 1e-6 && attempt(sim, actor, held, false)) b.repeatTimer = BUILD.repeatInterval;
}

/** Build-mode and edit-mode commands for one actor. */
export function stepBuild(sim: Sim, actor: Actor, cmd: ActorCommand, dt: number): void {
  if (sim.ruleset === 'zero' || !canBuild(actor)) {
    if (actor.mode !== 'combat') setMode(actor, 'combat');
    return;
  }
  if (actor.mode === 'edit') {
    stepEdit(sim, actor, cmd);
    return;
  }
  if (cmd.buildTogglePressed) setMode(actor, actor.mode === 'build' ? 'combat' : 'build');
  // Picking a weapon leaves build mode so it is in hand straight away.
  else if (actor.mode === 'build' && (cmd.selectSlot !== null || cmd.cycleSlot !== 0)) setMode(actor, 'combat');
  if (cmd.editPressed) {
    // Reaching for edit abandons a previewed placement, whether or not there is something to edit.
    cancelHold(actor.build);
    if (startEdit(sim, actor)) return;
  }
  if (cmd.selectPiece) selectPiece(actor, cmd.selectPiece);
  if (actor.mode === 'build') stepPlacing(sim, actor, cmd, dt);
  if (cmd.repairPressed || cmd.dismantlePressed) {
    const piece = sim.build.pickOwned(actor);
    if (piece && cmd.repairPressed) sim.build.repair(actor, piece.id);
    else if (piece && cmd.dismantlePressed) sim.build.dismantle(actor, piece.id);
  }
}
