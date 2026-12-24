/**
 * SKYBREAK gameplay tuning. Speeds in m/s, times in seconds, distances in metres,
 * angles in degrees where the name ends in `Deg`, otherwise radians.
 * All gameplay numbers live here so they can be playtested in one place.
 */

export const SIM_HZ = 60;
export const SIM_DT = 1 / SIM_HZ;

export const MOVEMENT = {
  radius: 0.38,
  standHeight: 1.8,
  crouchHeight: 1.2,
  slideHeight: 1.0,
  standView: 1.62,
  crouchView: 1.05,
  slideView: 0.85,
  /** Eye height smoothing speed (m/s) — visual and physical, never delays input. */
  viewSpeed: 5.5,
  /** Ledges at or below this height are stepped onto without jumping. */
  stepHeight: 0.45,
  /** Keeps feet on the ground when walking down slopes and steps. */
  groundSnap: 0.5,
  maxWalkSlopeDeg: 50,

  walkSpeed: 2.6,
  runSpeed: 5.4,
  sprintSpeed: 8.0,
  crouchSpeed: 2.6,
  adsSpeedScale: 0.6,
  consumableSpeedScale: 0.45,
  buildSpeedScale: 1.0,
  groundAccel: 55,
  groundDecel: 45,
  backpedalScale: 0.85,
  strafeScale: 0.92,

  staminaMax: 100,
  sprintDrain: 14,
  staminaRegen: 22,
  staminaRegenDelay: 0.8,
  /** Stamina needed to start sprinting again after running out. */
  sprintResumeAt: 18,

  gravity: 19,
  jumpVelocity: 6.6,
  jumpBuffer: 0.12,
  coyoteTime: 0.11,
  airAccel: 7,
  maxAirSpeed: 9.5,
  terminalVelocity: 55,
  /** Impact speed (downward m/s) above which falls hurt. */
  fallSafeSpeed: 14.5,
  fallDamagePerSpeed: 6.5,

  slideMinSpeed: 5.0,
  slideBoost: 1.6,
  slideMaxSpeed: 11.5,
  slideFriction: 5.0,
  /** Friction once the ground falls by `slideDownhillGrade` (rise per metre); it eases in from flat. */
  slideDownhillFriction: 1.2,
  slideDownhillGrade: 0.08,
  /** Multiplier on gravity's along-slope component while sliding. */
  slideSlopeFactor: 0.9,
  slideEndSpeed: 2.9,
  slideMaxTime: 2.2,
  slideCooldown: 0.6,
  slideSteerRate: 1.1, // rad/s
  slideJumpMaxSpeed: 10.5,

  vaultMaxHeight: 1.25,
  vaultMaxDepth: 1.3,
  mantleMaxHeight: 2.45,
  mantleReach: 0.85,
  vaultDuration: 0.34,
  mantleDuration: 0.55,
  /** Capsule height used to check the swept path of a vault (tucked body). */
  vaultClearHeight: 0.85,

  wadeDepth: 0.35,
  swimDepth: 1.15,
  wadeSpeedScale: 0.65,
  swimSpeed: 3.4,
  swimFloatDepth: 1.3,

  /** Skydive before the wingsuit opens. */
  freefallSpeed: 14,
  freefallDiveSpeed: 34,
  freefallFallSpeed: 24,
  freefallDiveFallSpeed: 42,
  glideSpeed: 17,
  glideDiveSpeed: 26,
  glideSink: 5.5,
  glideDiveSink: 13,
  glideTurnAccel: 30,
  /** Height above terrain at which the wingsuit opens automatically. */
  autoDeployAgl: 45,
  minDeployAgl: 6,
  /** Seconds after leaving an updraft during which the wingsuit can still open. */
  updraftDeployWindow: 2.5,
  updraftLiftSpeed: 11,
  updraftAccel: 35,
  updraftAirAccel: 18,
  /** Outside a lift, a jump press this close to the ground is buffered instead of deploying. */
  updraftMinDeployAgl: 1.5,

  /** Stick deflection below this is ignored. */
  moveDeadzone: 0.05,
  /** Ledge height an airborne capsule can still slip onto. */
  airStepHeight: 0.15,
  /** Downhill speed on terrain or ramps steeper than maxWalkSlopeDeg. */
  steepSlideSpeed: 7,
  jumpMinHeadroom: 0.1,
  /** Impact speed (downward m/s) above which a landing is reported. */
  landEventSpeed: 3.5,
  /** Share of horizontal speed kept after a damaging landing. */
  hardLandingSpeedScale: 0.5,
  /** A vault lands on ground at most this far below the take-off, otherwise it ends airborne. */
  vaultMaxDrop: 1.0,
  /** Forward speed kept after a vault. */
  vaultExitSpeed: 4.0,
  /** An airborne actor catches a ledge only once it rises no faster than this. */
  ledgeCatchMaxRise: 4.5,
  freefallAccel: 22,
  /** Look-down angle (radians) for a full dive. */
  divePitch: 1.1,
  glideSinkAccel: 30,
  /** Speed share while holding back in the wingsuit. */
  glideBrakeScale: 0.7,
  swimAccel: 14,
  swimRiseSpeed: 3,
  /** A falling actor enters deep water once its feet are this far under the surface. */
  splashDepth: 0.45,
  swimStrokeInterval: 0.9,
  footstepMinSpeed: 0.6,
  strideWalk: 1.5,
  strideRun: 2.2,
  strideSprint: 2.6,
  strideCrouch: 1.2,
} as const;

export const HEALTH = {
  max: 100,
  armorMax: 100,
  overshieldMax: 50,
  overshieldDelay: 6,
  overshieldRate: 14,
} as const;

export type WeaponId = 'carbine' | 'scattergun' | 'longrifle';
export type ConsumableId = 'mend' | 'cell';
export type AmmoType = 'light' | 'shells' | 'rifle';
/** 0 Standard, 1 Tuned, 2 Prime. */
export type Rarity = 0 | 1 | 2;

export const RARITY = [
  { name: 'Standard', color: '#c9ced6', damageScale: 1.0, reloadScale: 1.0 },
  { name: 'Tuned', color: '#4db8ff', damageScale: 1.07, reloadScale: 0.93 },
  { name: 'Prime', color: '#ffc444', damageScale: 1.14, reloadScale: 0.86 },
] as const;

export interface WeaponTuning {
  id: WeaponId;
  name: string;
  ammo: AmmoType;
  auto: boolean;
  damage: number; // per bullet or per pellet
  pellets: number;
  headshot: number;
  fireInterval: number;
  magazine: number;
  reload: number;
  equip: number;
  hipSpreadDeg: number;
  adsSpreadDeg: number;
  bloomPerShotDeg: number;
  bloomMaxDeg: number;
  bloomRecoverDeg: number; // per second
  recoilPitchDeg: number;
  recoilYawDeg: number;
  recoilRecoverDeg: number; // per second
  adsZoomFov: number;
  falloffStart: number;
  falloffEnd: number;
  falloffScale: number; // damage multiplier at and beyond falloffEnd
  range: number;
  moveSpreadDeg: number;
}

export const WEAPONS: Record<WeaponId, WeaponTuning> = {
  carbine: {
    id: 'carbine',
    name: 'Tern Carbine',
    ammo: 'light',
    auto: true,
    damage: 19,
    pellets: 1,
    headshot: 1.5,
    fireInterval: 0.135,
    magazine: 30,
    reload: 2.1,
    equip: 0.4,
    hipSpreadDeg: 2.1,
    adsSpreadDeg: 0.45,
    bloomPerShotDeg: 0.28,
    bloomMaxDeg: 2.4,
    bloomRecoverDeg: 6,
    recoilPitchDeg: 0.55,
    recoilYawDeg: 0.25,
    recoilRecoverDeg: 7,
    adsZoomFov: 48,
    falloffStart: 40,
    falloffEnd: 90,
    falloffScale: 0.7,
    range: 220,
    moveSpreadDeg: 0.9,
  },
  scattergun: {
    id: 'scattergun',
    name: 'Breaker Scattergun',
    ammo: 'shells',
    auto: false,
    damage: 11,
    pellets: 9,
    headshot: 1.35,
    fireInterval: 0.65,
    magazine: 6,
    reload: 2.6,
    equip: 0.45,
    hipSpreadDeg: 4.2,
    adsSpreadDeg: 3.3,
    bloomPerShotDeg: 0,
    bloomMaxDeg: 0,
    bloomRecoverDeg: 0,
    recoilPitchDeg: 2.6,
    recoilYawDeg: 0.4,
    recoilRecoverDeg: 9,
    adsZoomFov: 58,
    falloffStart: 7,
    falloffEnd: 24,
    falloffScale: 0.35,
    range: 45,
    moveSpreadDeg: 0.4,
  },
  longrifle: {
    id: 'longrifle',
    name: 'Longwatch Rifle',
    ammo: 'rifle',
    auto: false,
    damage: 86,
    pellets: 1,
    headshot: 2.0,
    fireInterval: 1.35,
    magazine: 5,
    reload: 2.8,
    equip: 0.6,
    hipSpreadDeg: 5.5,
    adsSpreadDeg: 0.04,
    bloomPerShotDeg: 0,
    bloomMaxDeg: 0,
    bloomRecoverDeg: 0,
    recoilPitchDeg: 2.2,
    recoilYawDeg: 0.3,
    recoilRecoverDeg: 5,
    adsZoomFov: 24,
    falloffStart: 140,
    falloffEnd: 300,
    falloffScale: 0.85,
    range: 400,
    moveSpreadDeg: 2.0,
  },
};

export interface ConsumableTuning {
  id: ConsumableId;
  name: string;
  useTime: number;
  amount: number;
  maxStack: number;
}

export const CONSUMABLES: Record<ConsumableId, ConsumableTuning> = {
  mend: { id: 'mend', name: 'Mend Gel', useTime: 3.2, amount: 50, maxStack: 4 },
  cell: { id: 'cell', name: 'Aegis Cell', useTime: 2.4, amount: 50, maxStack: 6 },
};

export const INVENTORY = {
  slots: 5,
  ammoMax: { light: 180, shells: 36, rifle: 30 } as Record<AmmoType, number>,
  /** Ammo granted by one world pickup. */
  ammoPickup: { light: 45, shells: 9, rifle: 8 } as Record<AmmoType, number>,
  salvageMax: 500,
  interactReach: 2.6,
  autoCollectReach: 1.3,
} as const;

export const MELEE = {
  name: 'Rigger Pick',
  damage: 20,
  structureDamage: 55,
  range: 2.3,
  coneDeg: 55,
  cooldown: 0.55,
  /** Time after the swing starts when the hit is applied. */
  hitDelay: 0.14,
  equipNeeded: 0,
} as const;

export type PieceType = 'wall' | 'floor' | 'ramp' | 'roof';

export const BUILD = {
  cell: 4,
  level: 3,
  cost: { wall: 30, floor: 30, ramp: 30, roof: 30 } as Record<PieceType, number>,
  hp: { wall: 200, floor: 170, ramp: 170, roof: 150 } as Record<PieceType, number>,
  reach: 8.5,
  /** Maximum height of a piece base above the terrain under it. */
  maxHeight: 24,
  /** Edit and repair reach measured from the actor to the piece. */
  editReach: 6.5,
  repairPerSalvage: 5, // hp restored per 1 salvage
  repairAmount: 60, // max hp restored per repair action
  repeatInterval: 0.14,
  /** Hold time before a preview-first piece button starts repeating. */
  repeatDelay: 0.3,
  collapseWarning: 0.7,
  wallThickness: 0.24,
  floorThickness: 0.24,
  rampThickness: 0.3,
  roofRise: 1.7,

  // Targeting and grid snapping.
  /** Distance ahead of the feet that picks the targeted cell or edge. */
  frontDistance: 2.2,
  /** Looking this far down/up (radians) targets your own cell for floors/roofs. */
  steepPitch: 0.9,
  /** Look pitch below this does not bias the snapping height. */
  pitchDeadzone: 0.35,
  /** Metres of height bias per radian of pitch beyond the dead zone. */
  pitchBias: 6,
  /** How strongly snapping prefers joining a neighbouring piece over bare ground (m). */
  snapBonus: 1.75,
  /** Piece base heights are snapped to this step (m). */
  heightStep: 0.25,
  /** Two pieces of one kind in one slot closer than this in height conflict. */
  slotSpacing: 2,

  // Support and validity.
  /** Neighbouring pieces whose height ranges come this close are connected. */
  joinTolerance: 0.35,
  /** Ground this far below a base point still anchors it... */
  anchorBelow: 0.35,
  /** ...as does ground this far above it (slightly buried is fine). */
  anchorAbove: 1.5,
  /** Reject when more than this share of a piece is under the terrain. */
  buriedLimit: 0.5,
  /** Reject when more than this share of a piece is inside solid static geometry. */
  overlapLimit: 0.35,
  /** Pieces may rise this far above a player's feet inside their capsule (they step up). */
  footTolerance: 0.4,
  /** An open edit is abandoned when the piece is this much beyond edit reach. */
  editSlack: 1,
  /** Height of a doorway opening. */
  doorHeight: 2,
  doorThickness: 0.12,
} as const;

/** Salvage yield per melee hit on a marked salvage node, and node hit points. */
export const SALVAGE = {
  nodeHits: 6,
  perHit: 15,
  eliminationBonus: 40,
  /** Collision box of a salvage node (width x, height y, depth z). */
  nodeSize: { x: 1.6, y: 1.1, z: 1.2 },
} as const;

export const TOWER = {
  braceHp: 160,
  warnTime: 3.0,
  fallTime: 1.6,
  riderGrace: 5,
  updraftRadius: 2.3,
  /** Players cannot build within this radius of a tower hinge. */
  protectedRadius: 6,
  /** Airborne actors within this horizontal distance of a falling tower get rider grace. */
  riderRadius: 10,
  /** How far the mast creaks over during the warning, before it drops (radians). */
  leanAngle: 0.07,
  /** Maximum distance at which aiming at a brace previews the collapse. */
  previewRange: 200,
} as const;

/** Map walls, roofs and supports that players can break. */
export const DESTRUCTIBLE = {
  /** Delay before a structure that lost its support comes down. */
  collapseDelay: 0.5,
  /** Health fractions at which the visible damage state advances. */
  damageStages: [2 / 3, 1 / 3],
} as const;

/** Hit points of the island's breakable structures, by destructible kind. */
export const STRUCTURE_HP = {
  wall: 300,
  panel: 160,
  roof: 220,
  support: 200,
  crate: 90,
} as const;

/** Storm schedule: an initial looting window, then warn+close cycles, then the final squeeze. */
export const STORM = {
  lootTime: 120,
  cycles: [
    { warn: 40, close: 45, radius: 190, dps: 1.5 },
    { warn: 35, close: 40, radius: 110, dps: 3 },
    { warn: 30, close: 35, radius: 62, dps: 5 },
    { warn: 25, close: 35, radius: 26, dps: 7 },
  ],
  finalClose: 45,
  finalDps: 10,
  /** After the zone closes completely, damage grows by this much each second. */
  overtimeRampPerSecond: 1.2,
  initialRadius: 310,
  /** Seconds between damage ticks outside the safe zone (each deals dps * interval). */
  damageInterval: 0.5,
  /** Share of run speed assumed when checking that a zone transition can be walked in time. */
  routeSpeedFactor: 0.85,
  /** Share of sampled positions that must reach the next circle in time for a transition to pass. */
  feasibleShare: 0.95,
  /** Ground must stand at least this far above the water to count as dry land. */
  dryMargin: 0.3,
  /** The final circle's centre keeps this far from buildings when possible. */
  finalClearance: 8,
  /** Preferred share of dry walkable ground inside each closing circle. */
  zoneDryShare: 0.55,
} as const;

export const FLIGHT = {
  altitude: 150,
  speed: 34,
  /** Exit is allowed once the ship is over the island. */
  exitOpenDistance: 30,
  length: 640,
  /** The seeded flight line passes at most this far from the island centre. */
  maxCentreOffset: 80,
  /** Riders leave this far below the ship... */
  exitDrop: 3,
  /** ...spread within this radius so people jumping together do not overlap... */
  exitSpread: 4,
  /** ...keeping this share of the ship's horizontal speed. */
  exitMomentum: 0.5,
} as const;

/** Event ranges bots hear and the player's directional indicators use (metres). */
export const HEARING = {
  footstepSprint: 30,
  footstepRun: 22,
  footstepWalk: 9,
  footstepCrouch: 5,
  slide: 20,
  land: 22,
  mantle: 14,
  swim: 16,
  reload: 16,
  gunshot: 100,
  longshot: 150,
  melee: 18,
  structureHit: 40,
  structureBreak: 60,
  build: 30,
  edit: 22,
  pickup: 8,
  towerWarning: 260,
  towerFall: 320,
  heal: 10,
} as const;

export const CAMERA = {
  distance: 3.1,
  adsDistance: 1.55,
  shoulder: 0.62,
  adsShoulder: 0.5,
  lift: 0.22,
  fov: 75,
  /** Distance the lens keeps from any surface it is pulled in against. */
  clearance: 0.2,
  adsTime: 0.14,
  /** How fast (1/s) the view crosses to the other shoulder and settles after a step. */
  swapRate: 13,
  stepRate: 12,
} as const;

/** Weapon handling shared by every gun (per-weapon values live in WEAPONS). */
export const COMBAT = {
  /** Seconds before a selected heal or armor cell can be used. */
  consumableEquip: 0.2,
  /** While an automatic keeps firing, recoil and bloom recover this much slower. */
  sustainedRecoveryScale: 0.25,
  /** An automatic counts as still firing for this long past its fire interval. */
  sustainedGrace: 0.05,
  maxRecoilPitchDeg: 4.5,
  maxRecoilYawDeg: 2,
  /** Recoil recovery rate (deg/s) once the gun has been put away. */
  unarmedRecoverDeg: 8,
  /** Movement spread is moveSpreadDeg x (speed / run speed), up to this factor. */
  maxMoveSpreadFactor: 1.4,
  /** Movement spread factor while airborne. */
  airSpreadFactor: 1.6,
} as const;

/** World loot: what spawns where, and in what quantities. Weights are relative. */
export const LOOT = {
  weaponWeights: { carbine: 45, scattergun: 33, longrifle: 22 } as Record<WeaponId, number>,
  /** Chance weights for [Standard, Tuned, Prime]. */
  rarityWeights: [70, 23, 7],
  cacheRarityWeights: [40, 40, 20],
  /** Contents of an 'any' spot (salvage only under the build ruleset). */
  anyWeights: { weapon: 30, ammo: 26, heal: 20, armor: 18, salvage: 6 },
  /** Inclusive [min, max] per spawned pickup. */
  mendCount: [1, 2],
  cellCount: [1, 2],
  salvageCount: [20, 40],
  /** Items in an opened cache: always a weapon and its ammo, then extras. */
  cacheItems: [2, 4],
  /** Radius of the ring an eliminated player's items spill into. */
  spillRadius: 0.9,
  /** Contestants the authored spots supply; larger fields get extra piles beside them. */
  authoredFor: 32,
} as const;

/** Navigation grid shared by bots and storm-zone validation. */
export const NAV = {
  cellSize: 2,
  /** Floors tracked per cell: ground, decks, roofs, stacked builds (at most 15). */
  maxLevels: 8,
  /** Surfaces narrower than twice this are never stood on (walls, rails). */
  minSurfaceHalf: 0.2,
  /** Largest one-way descent a route may take. */
  maxDrop: 7,
  /** Route penalties in metres of running: for any drop, and per point of fall damage. */
  dropCost: 0.5,
  fallDamageCost: 0.8,
  /** Highest bank or deck above the water that can be climbed from a swim. */
  bankClimbMax: 2,
  /** Furthest a vault may land below its take-off. */
  vaultMaxFall: 1.5,
  /** Default search budget in expanded nodes. */
  maxNodes: 60000,
  /** Longest straight segment route smoothing will merge. */
  maxShortcut: 120,
} as const;

/** What both sides of the 1v1 drill start with (salvage under the build ruleset only). */
export const DRILL = {
  ammo: { light: 120, shells: 24, rifle: 15 } as Record<AmmoType, number>,
  mend: 2,
  cell: 3,
  salvage: 180,
} as const;

/** The practice course and the helpers that populate it. */
export const PRACTICE = {
  /** Seconds before a downed player, target or rival is put back. */
  respawnDelay: 2,
  /** Seconds the rival holds its perch, and rests at the bottom. */
  perchTime: 6,
  restTime: 4,
} as const;
