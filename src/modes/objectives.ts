/**
 * The practice course objectives. Each one is read off sim events and the
 * player's own state and ticks by itself, so any of them can be drilled alone.
 */
import type { InputAction } from '../input/types';
import { add, normalize, scale, sub, type Vec3 } from '../shared/math';
import { isWindowPattern } from '../sim/build/patterns';
import { equippedWeapon } from '../sim/combat/handling';
import { chestPoint } from '../sim/combat/hitbox';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import { BUILD, WEAPONS } from '../sim/tuning';
import type { Actor, Piece, Ruleset } from '../sim/types';
import { inZone, LOCAL_ID } from './common';
import type { ObjectiveView } from './types';

export type ObjectiveId =
  | 'slide'
  | 'beam'
  | 'stand'
  | 'mantle'
  | 'harvest'
  | 'wall'
  | 'ramp'
  | 'window'
  | 'scattergun'
  | 'fire'
  | 'reset'
  | 'cover'
  | 'vault'
  | 'shoulder'
  | 'brace'
  | 'lift'
  | 'glide'
  | 'fight';

const ORDER: Record<Ruleset, readonly ObjectiveId[]> = {
  build: ['slide', 'beam', 'stand', 'mantle', 'harvest', 'wall', 'ramp', 'window', 'scattergun', 'fire', 'reset', 'cover'],
  zero: ['slide', 'beam', 'stand', 'mantle', 'vault', 'shoulder', 'brace', 'lift', 'glide', 'fight'],
};

/** How close a closed wall must be to count as cover. */
const COVER_REACH = 3.5;
/** Height above the lift's foot that counts as having ridden it. */
const LIFT_RIDE = 4;

function copyFor(sim: Sim): Record<ObjectiveId, [string, InputAction[]]> {
  const { towers, practice } = sim.map;
  const mast = towers[practice.breakTower]?.name ?? 'the first mast';
  const lift = towers[practice.liftTower]?.name ?? 'the second mast';
  return {
    slide: ['Sprint, then crouch into a slide', ['sprint', 'crouch']],
    beam: ['Slide under the low beam', ['crouch']],
    stand: ['Stand up once you are clear', ['crouch']],
    mantle: ['Mantle onto the deck', ['jump']],
    harvest: ['Swing your pick at the scrap pile for salvage', ['melee']],
    wall: ['Place a wall on the deck', ['buildToggle', 'wall']],
    ramp: ['Place a ramp on the deck', ['buildToggle', 'ramp']],
    window: ['Edit a firing window into your wall', ['edit', 'editSelect', 'editConfirm']],
    scattergun: [`Switch to the ${WEAPONS.scattergun.name}`, ['slot2', 'nextSlot']],
    fire: ['Fire through your window', ['aim', 'fire']],
    reset: ['Reset the wall', ['edit', 'editReset']],
    cover: ['Crouch back into cover behind it', ['crouch']],
    vault: ['Vault the deck rail', ['jump']],
    shoulder: ['Behind the turbine, swap shoulders to peek', ['swapShoulder']],
    brace: [`Shoot out a brace of ${mast}`, ['aim', 'fire']],
    lift: [`Ride the ${lift} lift`, ['moveForward']],
    glide: ['Wingsuit back onto the fallen span', ['jump', 'moveForward']],
    fight: ['Fight from the rocks past the span: land a hit', ['crouch', 'aim', 'fire']],
  };
}

/** Whether a segment crosses a wall through one of its removed tiles. */
function throughOpening(wall: Piece, from: Vec3, to: Vec3): boolean {
  const alongX = wall.axis === 'x';
  const plane = (alongX ? wall.gz : wall.gx) * BUILD.cell;
  const a = (alongX ? from.z : from.x) - plane;
  const b = (alongX ? to.z : to.x) - plane;
  if (a * b >= 0) return false;
  const t = a / (a - b);
  const along = alongX ? from.x + (to.x - from.x) * t : from.z + (to.z - from.z) * t;
  const u = along - (alongX ? wall.gx : wall.gz) * BUILD.cell;
  const v = from.y + (to.y - from.y) * t - wall.y;
  if (u < 0 || u >= BUILD.cell || v < 0 || v >= BUILD.level) return false;
  const col = Math.floor(u / (BUILD.cell / 3));
  const row = 2 - Math.floor(v / (BUILD.level / 3));
  return (wall.removed & (1 << (row * 3 + col))) !== 0;
}

export class Objectives {
  readonly views: ObjectiveView[];
  private underBeam = false;
  private pastBeam = false;
  private climbing = false;
  private gliding = false;
  private shoulder: Actor['shoulder'];
  /** Walls the player has opened and not yet restored. */
  private readonly opened = new Set<number>();
  /** Index the guidance starts from; moved by jumping to a section. */
  private from = 0;

  constructor(private readonly sim: Sim) {
    const text = copyFor(sim);
    this.views = ORDER[sim.ruleset].map((id) => ({ id, text: text[id][0], actions: text[id][1], done: false }));
    this.shoulder = sim.actor(LOCAL_ID).shoulder;
  }

  /** The next unfinished objective from where the player last started, or -1. */
  get current(): number {
    const ahead = this.views.findIndex((v, i) => i >= this.from && !v.done);
    return ahead >= 0 ? ahead : this.views.findIndex((v) => !v.done);
  }

  /** Reopens some objectives so they can be practised again, and guides from the first. */
  reopen(ids: readonly ObjectiveId[]): void {
    const wanted = (v: ObjectiveView) => (ids as readonly string[]).includes(v.id);
    for (const v of this.views) if (wanted(v)) v.done = false;
    this.from = Math.max(0, this.views.findIndex(wanted));
    this.underBeam = this.pastBeam = this.climbing = this.gliding = false;
    this.opened.clear();
  }

  /** Call after each sim step. */
  update(events: readonly GameEvent[]): void {
    const me = this.sim.actor(LOCAL_ID);
    for (const e of events) this.onEvent(e, me);
    if (me.alive) this.watch(me);
  }

  private done(id: ObjectiveId): void {
    const view = this.views.find((v) => v.id === id);
    if (view) view.done = true;
  }

  private pending(id: ObjectiveId): boolean {
    return this.views.some((v) => v.id === id && !v.done);
  }

  private onEvent(e: GameEvent, me: Actor): void {
    const { zones, breakTower } = this.sim.map.practice;
    switch (e.type) {
      case 'slide':
        if (e.actor === me.id) this.done('slide');
        break;
      case 'mantle':
        if (e.actor !== me.id) break;
        if (e.kind === 'mantle') this.climbing = true;
        else if (inZone(zones.rail, e.pos)) this.done('vault');
        break;
      case 'harvest':
        if (e.actor === me.id) this.done('harvest');
        break;
      case 'build':
        if (e.actor !== me.id || !inZone(zones.deck, e.pos)) break;
        if (e.piece === 'wall') this.done('wall');
        if (e.piece === 'ramp') this.done('ramp');
        break;
      case 'edit':
        if (e.actor === me.id) this.onEdit(e.pieceId);
        break;
      case 'shot':
        if (e.actor === me.id && e.tracers.some((t) => this.firedThrough(me, t.from, t.to))) this.done('fire');
        break;
      case 'towerWarning':
        if (e.tower === breakTower && e.by === me.id) this.done('brace');
        break;
      case 'hit':
        if (e.attacker === me.id && e.actor !== me.id && inZone(zones.cover, me.pos)) this.done('fight');
        break;
    }
  }

  private onEdit(pieceId: number): void {
    const piece = this.sim.build.pieces.get(pieceId);
    if (piece?.type !== 'wall') return;
    if (piece.removed !== 0) {
      this.opened.add(pieceId);
      if (isWindowPattern(piece.removed)) this.done('window');
    } else if (this.opened.delete(pieceId)) this.done('reset');
  }

  /** The eye-to-muzzle leg counts too: the barrel may already poke into the opening. */
  private firedThrough(me: Actor, muzzle: Vec3, end: Vec3): boolean {
    const eye = { x: me.pos.x, y: me.pos.y + me.viewHeight, z: me.pos.z };
    for (const id of this.opened) {
      const wall = this.sim.build.pieces.get(id);
      if (wall && (throughOpening(wall, eye, muzzle) || throughOpening(wall, muzzle, end))) return true;
    }
    return false;
  }

  /** Objectives read from where the player is and what they are doing. */
  private watch(me: Actor): void {
    const { zones, breakTower } = this.sim.map.practice;

    const low = me.crouched || me.move === 'slide';
    if (low && inZone(zones.beam, me.pos)) this.underBeam = true;
    if (this.underBeam && inZone(zones.beyondBeam, me.pos)) {
      this.underBeam = false;
      this.pastBeam = true;
      this.done('beam');
    }
    if (this.pastBeam && me.move === 'ground' && !me.crouched) this.done('stand');

    if (this.climbing && me.move !== 'mantle') {
      this.climbing = false;
      if (inZone(zones.deck, me.pos)) this.done('mantle');
    }

    if (me.mode === 'combat' && equippedWeapon(me)?.id === 'scattergun') this.done('scattergun');
    if (this.pending('cover') && this.inCover(me)) this.done('cover');

    if (me.shoulder !== this.shoulder && inZone(zones.turbine, me.pos)) this.done('shoulder');
    this.shoulder = me.shoulder;

    if (me.inUpdraft && inZone(zones.lift, me.pos) && me.pos.y > zones.lift.minY + LIFT_RIDE) this.done('lift');
    if (me.move === 'glide') this.gliding = true;
    else if (this.gliding && me.move !== 'air' && me.move !== 'mantle') {
      this.gliding = false;
      const fallen = this.sim.env.towers[breakTower]?.phase === 'fallen';
      if (fallen && me.grounded && inZone(zones.span, me.pos)) this.done('glide');
    }
  }

  /** Crouched with one of your own closed walls between you and an opponent. */
  private inCover(me: Actor): boolean {
    if (!me.crouched || me.move !== 'ground') return false;
    const eye = { x: me.pos.x, y: me.pos.y + me.viewHeight, z: me.pos.z };
    return this.sim.actors.some((other) => {
      if (other === me || !other.alive) return false;
      const dir = normalize(sub(chestPoint(other), eye));
      const owner = this.sim.world.raycast(add(eye, scale(dir, 0.1)), dir, COVER_REACH, 'shots')?.collider?.owner;
      if (owner?.kind !== 'piece') return false;
      const piece = this.sim.build.pieces.get(owner.id);
      return piece?.owner === me.id && piece.type === 'wall' && piece.removed === 0;
    });
  }
}
