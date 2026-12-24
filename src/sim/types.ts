/**
 * Core simulation types. The simulation is authoritative over damage, resources,
 * edits, destruction and results; rendering, UI and audio only read this state.
 * Humans and bots drive actors through the same ActorCommand interface.
 */
import type { Vec3 } from '../shared/math';
import type { AmmoType, ConsumableId, PieceType, Rarity, WeaponId } from './tuning';

export type { AmmoType, ConsumableId, PieceType, Rarity, WeaponId };

export type Ruleset = 'build' | 'zero';
export type GameModeKind = 'solo' | 'practice' | 'drill';
export type Difficulty = 'easy' | 'normal' | 'hard';

export type Surface = 'stone' | 'grass' | 'sand' | 'metal' | 'wood' | 'water' | 'gravel';

// ---------------------------------------------------------------------------
// Items, inventory, loot
// ---------------------------------------------------------------------------

export interface WeaponStack {
  kind: 'weapon';
  id: WeaponId;
  rarity: Rarity;
  /** Rounds in the magazine. */
  mag: number;
}

export interface ConsumableStack {
  kind: 'consumable';
  id: ConsumableId;
  count: number;
}

export type ItemStack = WeaponStack | ConsumableStack;

/** What a world pickup contains. Ammo and salvage go to counters, not slots. */
export type LootContent =
  | ItemStack
  | { kind: 'ammo'; ammo: AmmoType; count: number }
  | { kind: 'salvage'; count: number };

export interface LootItem {
  id: number;
  pos: Vec3;
  content: LootContent;
  source: 'spawn' | 'drop' | 'elimination' | 'cache' | 'practice';
}

export interface Cache {
  id: number;
  pos: Vec3;
  yaw: number;
  opened: boolean;
}

export interface Inventory {
  slots: (ItemStack | null)[];
  active: number;
  ammo: Record<AmmoType, number>;
  salvage: number;
}

export type InventoryOp =
  | { op: 'drop'; slot: number; count?: number }
  | { op: 'swap'; a: number; b: number }
  /** Splits `count` items from a stack into the first empty slot. */
  | { op: 'split'; slot: number; count: number };

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/**
 * One tick of intent from a human or a bot. `...Pressed` fields are true for
 * exactly the tick on which a fresh press happened; `...Held` while held.
 * The input layer only reports presses that started in the current context.
 */
export interface ActorCommand {
  /** Local movement relative to view yaw: x = strafe right, y = forward. |v| <= 1 allows analog walking. */
  moveX: number;
  moveY: number;
  /** Absolute view angles. */
  yaw: number;
  pitch: number;

  walk: boolean;
  sprintPressed: boolean;
  sprintHeld: boolean;
  sprintToggle: boolean;
  autoSprint: boolean;
  crouchPressed: boolean;
  crouchHeld: boolean;
  crouchToggle: boolean;
  jumpPressed: boolean;
  jumpHeld: boolean;

  aim: boolean;
  fire: boolean;
  firePressed: boolean;
  reloadPressed: boolean;
  interactPressed: boolean;
  meleePressed: boolean;
  selectSlot: number | null;
  cycleSlot: -1 | 0 | 1;
  shoulderPressed: boolean;
  inventoryOps: InventoryOp[];

  // Build and edit (ignored entirely under the zero-build ruleset).
  buildTogglePressed: boolean;
  /** Choose the previewed piece (does not place). */
  selectPiece: PieceType | null;
  /** The piece whose place button is currently held, if any. */
  buildHold: PieceType | null;
  /** Quick build places on press; otherwise press previews and release places. */
  quickBuild: boolean;
  /** A held place button was cancelled (menu, pause, focus loss) rather than released. */
  buildCancel?: boolean;
  rotatePressed: boolean;
  repairPressed: boolean;
  /** Sent once when a hold-to-dismantle completes. */
  dismantlePressed: boolean;
  editPressed: boolean;
  editSelectPressed: boolean;
  editSelectHeld: boolean;
  editConfirmPressed: boolean;
  editCancelPressed: boolean;
  editResetPressed: boolean;
  confirmOnRelease: boolean;
}

export function idleCommand(yaw = 0, pitch = 0): ActorCommand {
  return {
    moveX: 0,
    moveY: 0,
    yaw,
    pitch,
    walk: false,
    sprintPressed: false,
    sprintHeld: false,
    sprintToggle: false,
    autoSprint: false,
    crouchPressed: false,
    crouchHeld: false,
    crouchToggle: false,
    jumpPressed: false,
    jumpHeld: false,
    aim: false,
    fire: false,
    firePressed: false,
    reloadPressed: false,
    interactPressed: false,
    meleePressed: false,
    selectSlot: null,
    cycleSlot: 0,
    shoulderPressed: false,
    inventoryOps: [],
    buildTogglePressed: false,
    selectPiece: null,
    buildHold: null,
    quickBuild: false,
    rotatePressed: false,
    repairPressed: false,
    dismantlePressed: false,
    editPressed: false,
    editSelectPressed: false,
    editSelectHeld: false,
    editConfirmPressed: false,
    editCancelPressed: false,
    editResetPressed: false,
    confirmOnRelease: false,
  };
}

// ---------------------------------------------------------------------------
// Actors
// ---------------------------------------------------------------------------

/**
 * transport: aboard the drop ship. freefall/glide: wingsuit phases.
 * ground/air/slide/swim/mantle: on-foot locomotion.
 */
export type MoveState = 'transport' | 'freefall' | 'glide' | 'ground' | 'air' | 'slide' | 'mantle' | 'swim';

export type ActorMode = 'combat' | 'build' | 'edit';

export interface MantleState {
  kind: 'vault' | 'mantle';
  from: Vec3;
  /** Highest point of the path (over the lip). */
  over: Vec3;
  to: Vec3;
  t: number;
  duration: number;
  /** Collider being climbed; if it disappears the actor drops into 'air'. */
  ledgeId: number | null;
  /** Newest collider the path has been checked against; a later one may block it. */
  checkedId: number;
  /** Whether the landing spot only fits a crouched capsule. */
  endCrouched: boolean;
}

export interface WeaponRuntime {
  /** Remaining time of the equip animation before the weapon can fire. */
  equipTimer: number;
  /** Time until the next shot is allowed (shared across weapon swaps). */
  cooldown: number;
  reloading: boolean;
  reloadTimer: number;
  /** Extra spread from sustained fire (radians). */
  bloom: number;
  /** Current recoil offset added to aim; recovers over time (radians). */
  recoilPitch: number;
  recoilYaw: number;
  /** Time since the last shot (for animation and HUD). */
  sinceShot: number;
}

export interface UseState {
  slot: number;
  item: ConsumableId;
  timer: number;
  duration: number;
}

export interface MeleeState {
  cooldown: number;
  /** Time since the swing started; Infinity when idle. */
  swing: number;
  hitApplied: boolean;
}

export interface BuildRuntime {
  piece: PieceType;
  /** Quarter turns added to the default facing of ramps/roofs. */
  rotation: number;
  holdPiece: PieceType | null;
  holdTime: number;
  repeatTimer: number;
  placedThisHold: boolean;
  lastPlacedKey: string | null;
  /** Set after entering build mode until the place control has been released. */
  armed: boolean;
}

export interface EditRuntime {
  pieceId: number;
  /** Version of the piece when editing started; stale edits are rejected. */
  version: number;
  /** Bitmask of tiles selected for removal (pattern preview). */
  selection: number;
  /** Tile currently under the reticle, or -1. */
  hover: number;
  /** While select is held: the value being painted onto tiles. */
  paint: boolean | null;
  painted: number;
  /** A select press that started in this edit session is still held. */
  dragging: boolean;
  /** Context to restore on confirm or cancel. */
  returnMode: 'combat' | 'build';
}

export type DamageCause = 'weapon' | 'melee' | 'storm' | 'fall' | 'crush';

export interface DamageRecord {
  time: number;
  from: number | null;
  cause: DamageCause;
  weapon: WeaponId | null;
  amount: number;
  headshot: boolean;
  sourcePos: Vec3;
}

export interface ActorStats {
  eliminations: number;
  damageDealt: number;
  damageTaken: number;
  shotsFired: number;
  shotsHit: number;
  survivalTime: number;
  placement: number;
  /** Match time of first weapon acquired / first damage exchanged, or -1. */
  firstWeaponTime: number;
  firstFightTime: number;
  /** Total time with no damage dealt or received since the drop. */
  quietTime: number;
}

export interface Actor {
  id: number;
  name: string;
  isBot: boolean;
  /** Outfit/silhouette variant for rendering. */
  variant: number;
  alive: boolean;

  pos: Vec3;
  prevPos: Vec3;
  vel: Vec3;
  yaw: number;
  pitch: number;

  move: MoveState;
  crouched: boolean;
  crouchLatched: boolean;
  sprinting: boolean;
  sprintLatched: boolean;
  stamina: number;
  staminaDelay: number;
  exhausted: boolean;
  grounded: boolean;
  groundSurface: Surface;
  airTime: number;
  coyote: number;
  jumpBuffer: number;
  jumpUsed: boolean;
  slideTime: number;
  slideCooldown: number;
  mantle: MantleState | null;
  /** Seconds remaining during which the wingsuit may be deployed mid-air. */
  deployWindow: number;
  /** Set for riders a falling tower drops: the wingsuit opens by itself before a hard fall. */
  autoDeploy: boolean;
  inUpdraft: boolean;
  /** Water depth at the feet (0 on dry land). */
  wading: number;
  /** Smoothed eye height above feet; drives camera, muzzle and hitbox. */
  viewHeight: number;
  /** Current collision capsule height. */
  height: number;
  shoulder: 1 | -1;
  /** Share of a shoulder swap the camera has still to cross (1 just pressed, 0 settled). */
  shoulderSwap: number;
  /** What a kerb or stair step has not yet moved the eye, so the view does not jolt. */
  stepLag: number;
  aiming: boolean;
  /** 0..1 blend toward aim-down-sights. */
  aimBlend: number;

  health: number;
  armor: number;
  overshield: number;
  sinceDamage: number;

  inventory: Inventory;
  weapon: WeaponRuntime;
  use: UseState | null;
  melee: MeleeState;
  /** False until the fire control has been released after a context change. */
  fireArmed: boolean;

  mode: ActorMode;
  build: BuildRuntime;
  edit: EditRuntime | null;

  stats: ActorStats;
  lastHits: DamageRecord[];
  /** Fixed spawn/landing info, used by practice and drill resets. */
  spawn: Vec3;
}

// ---------------------------------------------------------------------------
// Player-built structures
// ---------------------------------------------------------------------------

export interface Piece {
  id: number;
  type: PieceType;
  owner: number;
  /** Grid column (x) and row (z) in BUILD.cell units. For walls: the start of the edge. */
  gx: number;
  gz: number;
  /** Walls only: 'x' runs along +X from (gx,gz); 'z' runs along +Z from (gx,gz). */
  axis: 'x' | 'z';
  /** Base height of the piece in metres (snapped to the supporting surface). */
  y: number;
  /** Ramp ascent / roof facing: 0 = -Z, 1 = +X, 2 = +Z, 3 = -X. */
  rot: 0 | 1 | 2 | 3;
  hp: number;
  maxHp: number;
  /** Edit pattern: bitmask of removed tiles (ramps: bit 0 = reversed). */
  removed: number;
  doorOpen: boolean;
  colliderIds: number[];
  /** Non-null while the unsupported piece is warning before collapse. */
  collapseTimer: number | null;
  /** Bumped on any edit or ownership change so stale edits are rejected. */
  version: number;
  placedAt: number;
}

// ---------------------------------------------------------------------------
// Environment state
// ---------------------------------------------------------------------------

export type TowerPhase = 'standing' | 'falling' | 'fallen';

export interface TowerState {
  id: number;
  phase: TowerPhase;
  braceHp: [number, number];
  /** Index of the broken brace (collapse direction) once committed. */
  direction: 0 | 1 | null;
  /** Seconds since the brace broke. */
  fallClock: number;
  /** Current tilt from vertical (radians), for rendering and collision preview. */
  angle: number;
  brokenBy: number | null;
}

export interface DestructibleState {
  id: number;
  hp: number;
  destroyed: boolean;
  colliderIds: number[];
}

export interface SalvageNodeState {
  id: number;
  hits: number;
  destroyed: boolean;
}

export interface StormState {
  /** 0 during looting, 1..n for warn/close cycles, n+1 during the final squeeze. */
  cycle: number;
  stage: 'loot' | 'warn' | 'close' | 'final' | 'closed';
  timeLeft: number;
  center: { x: number; z: number };
  radius: number;
  next: { x: number; z: number; radius: number } | null;
  from: { x: number; z: number; radius: number };
  dps: number;
}

export interface MatchState {
  phase: 'warmup' | 'active' | 'ended';
  time: number;
  winner: number | null;
  draw: boolean;
  aliveCount: number;
  /** Set when a match exceeds its safety limit: treated as a test failure. */
  stalled: boolean;
}

export interface FlightState {
  from: Vec3;
  to: Vec3;
  duration: number;
  t: number;
  active: boolean;
  /** When anyone still aboard is put off: the last pass over dry land. */
  putOffAt?: number;
}
