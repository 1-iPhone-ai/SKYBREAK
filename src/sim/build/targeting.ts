/**
 * Turns an actor's view into a build slot (cell or edge) and snaps its height
 * to neighbouring pieces or the ground; also the crosshair ray used to pick
 * existing pieces.
 */
import { addScaled, clamp, dot, forwardXZ, sub, type Vec2, type Vec3 } from '../../shared/math';
import { cameraPose } from '../combat/aim';
import { BUILD, MOVEMENT } from '../tuning';
import type { Actor, Piece, PieceType } from '../types';
import type { World } from '../world/world';
import { probe, rayShape } from './convex';
import { cellOf, edgeOfCell, facingDir, frameParts, turn, wallPoint, type Dir, type PieceShape } from './geometry';
import { contactsOf, type SupportGraph } from './support';
import { buriedShare } from './validate';

export interface Slot {
  type: PieceType;
  gx: number;
  gz: number;
  axis: 'x' | 'z';
  rot: Dir;
}

/** The slot an actor is looking at and the heights to snap it by. */
export interface AimedSlot {
  slot: Slot;
  /** Preferred level among neighbouring pieces: the feet, biased by look pitch. */
  ref: number;
  /** Ground is looked up near this height, so looking up or down never floats or buries a piece. */
  feet: number;
}

const DIR_X = [0, 1, 0, -1] as const;
const DIR_Z = [-1, 0, 1, 0] as const;

/** A wall closer than this to the builder would slice through them. */
const WALL_CLEARANCE = MOVEMENT.radius + BUILD.wallThickness / 2 + 0.05;

export const cellAhead = (slot: Slot, dir: Dir): Slot => ({ ...slot, gx: slot.gx + DIR_X[dir], gz: slot.gz + DIR_Z[dir] });

function pitchBias(pitch: number): number {
  return Math.sign(pitch) * Math.max(0, Math.abs(pitch) - BUILD.pitchDeadzone) * BUILD.pitchBias;
}

/**
 * Walls go on the grid line across the view nearest the point ahead. Rotation
 * walks the other sides of the cell beyond that line: near, right, far, left.
 */
function wallSlot(a: Actor, front: Vec2, facing: Dir): Slot {
  const c = BUILD.cell;
  const acrossZ = DIR_Z[facing] !== 0;
  const sign = DIR_X[facing] + DIR_Z[facing];
  const here = acrossZ ? a.pos.z : a.pos.x;
  let line = Math.round((acrossZ ? front.z : front.x) / c) + 0;
  if ((line * c - here) * sign < WALL_CLEARANCE) line += sign;
  const beyond = sign > 0 ? line : line - 1;
  const lateral = cellOf(acrossZ ? front.x : front.z);
  const side = turn(facing, 2 - a.build.rotation);
  const edge = acrossZ ? edgeOfCell(lateral, beyond, side) : edgeOfCell(beyond, lateral, side);
  return { type: 'wall', ...edge, rot: 0 };
}

export function aimSlot(a: Actor, type: PieceType): AimedSlot {
  const forward = forwardXZ(a.yaw);
  const facing = facingDir(a.yaw);
  const front = { x: a.pos.x + forward.x * BUILD.frontDistance, z: a.pos.z + forward.z * BUILD.frontDistance };
  const own = (type === 'floor' && a.pitch < -BUILD.steepPitch) || (type === 'roof' && a.pitch > BUILD.steepPitch);
  const feet = a.pos.y;
  const ref = own ? feet : feet + pitchBias(a.pitch);
  if (type === 'wall') return { slot: wallSlot(a, front, facing), ref, feet };
  const at = own ? a.pos : front;
  const rot = type === 'floor' ? 0 : turn(facing, a.build.rotation);
  return { slot: { type, gx: cellOf(at.x), gz: cellOf(at.z), axis: 'x', rot }, ref, feet };
}

/** How far below the builder's feet a wall will reach down to find ground. */
const WALL_DROP = 1.25;

/** Sample points under a slot: the whole edge for walls, the low edge for ramps, else the cell. */
function groundPoints(p: PieceShape): Vec2[] {
  const c = BUILD.cell;
  if (p.type === 'wall') return [0, 0.25, 0.5, 0.75, 1].map((t) => wallPoint(p, t * c, 0));
  const across = [0.1, 0.5, 0.9];
  const at = (u: number, v: number) => ({ x: (p.gx + u) * c, z: (p.gz + v) * c });
  if (p.type === 'ramp') {
    const low = turn(p.rot, 2);
    return across.map((t) => (low === 0 ? at(t, 0.02) : low === 1 ? at(0.98, t) : low === 2 ? at(t, 0.98) : at(0.02, t)));
  }
  return across.flatMap((u) => across.map((v) => at(u, v)));
}

/** Points round a cell's outline, where a floor can meet a ledge beside it. */
function borderPoints(p: PieceShape): Vec2[] {
  const along = [0, 0.5, 1];
  return along.flatMap((u) => along.map((v) => ({ x: (p.gx + u) * BUILD.cell, z: (p.gz + v) * BUILD.cell })));
}

/** The base height the terrain and static geometry under a slot suggest. */
function groundHeight(world: World, p: PieceShape, feet: number): number {
  const sample = (pt: Vec2) => world.groundAt(pt.x, pt.z, feet + BUILD.anchorAbove, 0.2, (c) => c.owner.kind === 'piece').y;
  const heights = groundPoints(p)
    .map(sample)
    .sort((a, b) => a - b);
  const median = heights[heights.length >> 1]!;
  const top = heights[heights.length - 1]!;
  let y: number;
  if (p.type === 'wall') y = heights.find((h) => h >= feet - WALL_DROP) ?? top;
  else if (p.type === 'ramp') y = Math.max(median, feet - BUILD.level);
  // A floor carries on level from a roof or ledge it touches, over any drop.
  else y = clamp(feet, median, Math.max(top, ...borderPoints(p).map(sample)));
  y = Math.min(y, feet + BUILD.anchorAbove);
  const step = BUILD.heightStep;
  // Floors round up so ground does not poke through them.
  return (p.type === 'floor' ? Math.ceil((y - 0.1) / step) : Math.round(y / step)) * step + 0;
}

/**
 * Base height for a slot: join a neighbouring piece (flush with its base, top or
 * ramp edges) when one is near `ref`, otherwise sit on the ground.
 */
export function snapHeight(world: World, graph: SupportGraph, slot: Slot, ref: number, feet: number = ref): number {
  const roof = slot.type === 'roof';
  // A roof sits one level above where a floor in the same cell would go.
  const base: PieceShape = { ...slot, type: roof ? 'floor' : slot.type, y: 0 };
  const lift = roof ? BUILD.level : 0;
  let best = groundHeight(world, base, feet);
  let bestScore = Math.abs(best - ref);
  for (const own of contactsOf(base, 0)) {
    for (const other of graph.at(own.key)) {
      for (const level of other.levels) {
        for (const rel of own.levels) {
          const y = (roof && other.type === 'roof' ? level - BUILD.level : level) - rel;
          const score = Math.abs(y - ref) - BUILD.snapBonus;
          // Ties go to the higher candidate: looking ahead while climbing.
          if (score > bestScore + 1e-6 || (score > bestScore - 1e-6 && y <= best)) continue;
          if (buriedShare(world, { ...slot, y: y + lift }) > BUILD.buriedLimit) continue;
          best = y;
          bestScore = score;
        }
      }
    }
  }
  return best + lift;
}

export interface Ray {
  origin: Vec3;
  dir: Vec3;
}

/** The crosshair ray, starting level with the actor so nothing behind them is picked. */
export function reticleRay(world: World, a: Actor): Ray {
  const pose = cameraPose(world, a);
  const skip = Math.max(0, dot(sub(pose.pivot, pose.origin), pose.dir) - 0.25);
  return { origin: addScaled(pose.origin, pose.dir, skip), dir: pose.dir };
}

/** Where the ray enters a piece's outline (openings included), or null. */
export function rayPiece(ray: Ray, piece: Piece, maxDist: number): number | null {
  let best: number | null = null;
  for (const part of frameParts(piece, piece.removed)) {
    const t = rayShape(ray.origin, ray.dir, maxDist, probe(part.def));
    if (t !== null && (best === null || t < best)) best = t;
  }
  return best;
}
