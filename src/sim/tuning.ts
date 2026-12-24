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
    fireInterval: 0.95,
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
} as const;

/** Salvage yield per melee hit on a marked salvage node, and node hit points. */
export const SALVAGE = {
  nodeHits: 6,
  perHit: 15,
  eliminationBonus: 40,
} as const;

export const TOWER = {
  braceHp: 160,
  warnTime: 3.0,
  fallTime: 1.6,
  riderGrace: 5,
  updraftRadius: 2.3,
} as const;

/** Storm schedule: an initial looting window, then warn+close cycles, then the final squeeze. */
export const STORM = {
  lootTime: 105,
  cycles: [
    { warn: 38, close: 42, radius: 190, dps: 1.5 },
    { warn: 30, close: 35, radius: 110, dps: 3 },
    { warn: 24, close: 30, radius: 62, dps: 5 },
    { warn: 20, close: 30, radius: 26, dps: 7 },
  ],
  finalClose: 40,
  finalDps: 10,
  /** After the zone closes completely, damage grows by this much each second. */
  overtimeRampPerSecond: 1.2,
  initialRadius: 310,
} as const;

export const FLIGHT = {
  altitude: 150,
  speed: 34,
  /** Exit is allowed once the ship is over the island. */
  exitOpenDistance: 30,
  length: 640,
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
  minDistance: 0.35,
  adsTime: 0.14,
} as const;
