/**
 * Building and editing as a player does it: look, press, wait. One task at a
 * time, with the difficulty's delay between actions.
 */
import { v3, type Vec3 } from '../shared/math';
import { slotCenter, tileQuad } from '../sim/build/geometry';
import type { Sim } from '../sim/sim';
import type { Actor, PieceType } from '../sim/types';
import type { Intent } from './frame';
import { angleBetween, anglesTo, type Angles } from './view';

export type Task =
  | { kind: 'place'; piece: PieceType; yaw: number; pitch: number }
  | { kind: 'open'; pieceId: number; tile: number }
  | { kind: 'reset'; pieceId: number };

/** A task that has not finished by then is dropped. */
const TIMEOUT = 3;

export class Construction {
  private task: Task | null = null;
  private phase = 0;
  private readyAt = 0;
  private deadline = 0;

  get busy(): boolean {
    return this.task !== null;
  }

  start(task: Task, time: number, delay: number): void {
    this.task = task;
    this.phase = 0;
    this.readyAt = time + delay;
    this.deadline = time + TIMEOUT;
  }

  cancel(): void {
    this.task = null;
  }

  /** Overrides view and buttons for the current task. */
  step(sim: Sim, actor: Actor, intent: Intent, time: number, delay: number): void {
    const task = this.task;
    if (!task) return;
    if (time > this.deadline || sim.ruleset !== 'build') {
      // Leave no mode behind.
      if (actor.mode !== 'combat') intent.buttons.buildTogglePressed = true;
      this.task = null;
      return;
    }
    intent.engage = 'none';
    intent.shoot = null;
    intent.use = null;
    intent.sprint = false;
    if (task.kind === 'place') this.place(sim, actor, intent, task, time, delay);
    else this.edit(sim, actor, intent, task, time, delay);
  }

  private place(sim: Sim, actor: Actor, intent: Intent, task: Task & { kind: 'place' }, time: number, delay: number): void {
    intent.view = { yaw: task.yaw, pitch: task.pitch };
    if (actor.mode !== 'build') {
      if (this.phase === 2) {
        this.task = null;
        return;
      }
      intent.buttons.buildTogglePressed = true;
      return;
    }
    if (this.phase === 2) {
      // Placed (or refused): back to the weapon.
      intent.buttons.buildTogglePressed = true;
      this.task = null;
      return;
    }
    if (time < this.readyAt || !aimed(actor, intent.view)) return;
    if (sim.build.target(actor, task.piece).valid) {
      intent.buttons.buildHold = task.piece;
      intent.buttons.quickBuild = true;
    }
    this.phase = 2;
    this.readyAt = time + delay;
  }

  private edit(sim: Sim, actor: Actor, intent: Intent, task: Task & { kind: 'open' | 'reset' }, time: number, delay: number): void {
    const piece = sim.build.pieces.get(task.pieceId);
    if (!piece || piece.removed === undefined) {
      this.task = null;
      return;
    }
    const tile = task.kind === 'open' ? task.tile : 4;
    const point = piece.type === 'wall' ? centre(tileQuad(piece, tile, piece.removed)) : slotCenter(piece);
    intent.view = anglesTo(actor, point);
    if (time < this.readyAt || !aimed(actor, intent.view)) return;
    if (actor.mode !== 'edit') {
      if (this.phase > 0) {
        this.task = null;
        return;
      }
      intent.buttons.editPressed = true;
      this.readyAt = time + delay;
      return;
    }
    if (task.kind === 'reset') {
      intent.buttons.editResetPressed = true;
      this.phase = 3;
    } else if (this.phase === 0 || this.phase === 1) {
      if (actor.edit?.hover !== task.tile) return;
      intent.buttons.editSelectPressed = true;
      intent.buttons.editSelectHeld = true;
      this.phase = 2;
      this.readyAt = time + delay;
    } else {
      intent.buttons.editConfirmPressed = true;
      this.phase = 3;
    }
    if (this.phase === 3) this.task = null;
  }
}

const aimed = (actor: Actor, want: Angles): boolean => angleBetween({ yaw: actor.yaw, pitch: actor.pitch }, want) < 0.08;

function centre(quad: Vec3[]): Vec3 {
  const sum = v3();
  for (const p of quad) {
    sum.x += p.x / quad.length;
    sum.y += p.y / quad.length;
    sum.z += p.z / quad.length;
  }
  return sum;
}
