/**
 * Player settings: stored per browser, validated on load, and safe to use when
 * storage is missing or corrupt.
 */
import { STORAGE_PREFIX } from '../config';
import type { Difficulty } from '../sim/types';

export type HoldMode = 'hold' | 'toggle';
export type Quality = 'low' | 'medium' | 'high';
export type ControllerLayout = 'default' | 'alternate';
export interface PerDevice<T> {
  kbm: T;
  gamepad: T;
}

export interface TouchControlPlacement {
  /** Centre as a fraction of the screen (0..1). */
  x: number;
  y: number;
  /** Size multiplier. */
  scale: number;
}

export interface Settings {
  version: number;
  sprintMode: PerDevice<HoldMode>;
  crouchMode: PerDevice<HoldMode>;
  autoSprint: boolean;
  quickBuild: PerDevice<boolean>;
  confirmOnRelease: PerDevice<boolean>;
  invertY: PerDevice<boolean>;

  mouseSensitivity: number;
  mouseAdsScale: number;
  mouseBuildScale: number;
  mouseEditScale: number;

  /** Stick look speed at full deflection (degrees per second). */
  padSensitivity: number;
  padAdsScale: number;
  padBuildScale: number;
  padEditScale: number;
  padDeadzoneLeft: number;
  padDeadzoneRight: number;
  /** Response exponent: 1 linear, higher gives finer control near centre. */
  padCurve: number;
  aimSlowdown: boolean;
  aimSlowdownStrength: number;

  fov: number;
  reducedMotion: boolean;
  cameraShake: number;
  hudScale: number;

  audioMute: boolean;
  effectsVolume: number;
  uiVolume: number;

  quality: Quality;
  showPerf: boolean;
  controllerLayout: ControllerLayout;
  difficulty: Difficulty;
  population: number;

  /** Binding overrides keyed "context.action"; defaults live in the input module. */
  keyBindings: Record<string, string[]>;
  padBindings: Record<string, number[]>;
  touchLayout: Record<string, TouchControlPlacement>;
}

export const SETTINGS_KEY = `${STORAGE_PREFIX}.settings.v1`;

export function defaultSettings(): Settings {
  return {
    version: 1,
    sprintMode: { kbm: 'hold', gamepad: 'toggle' },
    crouchMode: { kbm: 'hold', gamepad: 'toggle' },
    autoSprint: false,
    quickBuild: { kbm: false, gamepad: false },
    confirmOnRelease: { kbm: false, gamepad: false },
    invertY: { kbm: false, gamepad: false },
    mouseSensitivity: 1,
    mouseAdsScale: 0.6,
    mouseBuildScale: 1,
    mouseEditScale: 0.8,
    padSensitivity: 200,
    padAdsScale: 0.55,
    padBuildScale: 1,
    padEditScale: 0.8,
    padDeadzoneLeft: 0.14,
    padDeadzoneRight: 0.12,
    padCurve: 1.7,
    aimSlowdown: true,
    aimSlowdownStrength: 0.45,
    fov: 75,
    reducedMotion: false,
    cameraShake: 1,
    hudScale: 1,
    audioMute: false,
    effectsVolume: 0.8,
    uiVolume: 0.6,
    quality: 'medium',
    showPerf: false,
    controllerLayout: 'default',
    difficulty: 'normal',
    population: 16,
    keyBindings: {},
    padBindings: {},
    touchLayout: {},
  };
}

const clampNum = (v: unknown, lo: number, hi: number, d: number) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
const oneOf = <T extends string | number>(v: unknown, options: readonly T[], d: T): T =>
  options.includes(v as T) ? (v as T) : d;
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const perDevice = <T>(v: unknown, d: PerDevice<T>, check: (x: unknown, d: T) => T): PerDevice<T> => ({
  kbm: check(isRecord(v) ? v.kbm : undefined, d.kbm),
  gamepad: check(isRecord(v) ? v.gamepad : undefined, d.gamepad),
});
function bindingMap<T>(v: unknown, itemOk: (x: unknown) => x is T): Record<string, T[]> {
  const out: Record<string, T[]> = {};
  if (!isRecord(v)) return out;
  for (const [k, list] of Object.entries(v)) {
    if (Array.isArray(list) && list.every(itemOk)) out[k] = list.slice(0, 4) as T[];
  }
  return out;
}

/** Any parsed value becomes a complete, in-range settings object. */
export function sanitizeSettings(raw: unknown): Settings {
  const d = defaultSettings();
  if (!isRecord(raw) || raw.version !== d.version) return d;
  const hold = (x: unknown, def: HoldMode) => oneOf<HoldMode>(x, ['hold', 'toggle'], def);
  const touch: Settings['touchLayout'] = {};
  if (isRecord(raw.touchLayout)) {
    for (const [k, p] of Object.entries(raw.touchLayout)) {
      if (isRecord(p)) touch[k] = { x: clampNum(p.x, 0, 1, 0.5), y: clampNum(p.y, 0, 1, 0.5), scale: clampNum(p.scale, 0.5, 2, 1) };
    }
  }
  return {
    version: d.version,
    sprintMode: perDevice(raw.sprintMode, d.sprintMode, hold),
    crouchMode: perDevice(raw.crouchMode, d.crouchMode, hold),
    autoSprint: bool(raw.autoSprint, d.autoSprint),
    quickBuild: perDevice(raw.quickBuild, d.quickBuild, bool),
    confirmOnRelease: perDevice(raw.confirmOnRelease, d.confirmOnRelease, bool),
    invertY: perDevice(raw.invertY, d.invertY, bool),
    mouseSensitivity: clampNum(raw.mouseSensitivity, 0.1, 5, d.mouseSensitivity),
    mouseAdsScale: clampNum(raw.mouseAdsScale, 0.1, 2, d.mouseAdsScale),
    mouseBuildScale: clampNum(raw.mouseBuildScale, 0.1, 3, d.mouseBuildScale),
    mouseEditScale: clampNum(raw.mouseEditScale, 0.1, 3, d.mouseEditScale),
    padSensitivity: clampNum(raw.padSensitivity, 40, 500, d.padSensitivity),
    padAdsScale: clampNum(raw.padAdsScale, 0.1, 2, d.padAdsScale),
    padBuildScale: clampNum(raw.padBuildScale, 0.1, 3, d.padBuildScale),
    padEditScale: clampNum(raw.padEditScale, 0.1, 3, d.padEditScale),
    padDeadzoneLeft: clampNum(raw.padDeadzoneLeft, 0, 0.5, d.padDeadzoneLeft),
    padDeadzoneRight: clampNum(raw.padDeadzoneRight, 0, 0.5, d.padDeadzoneRight),
    padCurve: clampNum(raw.padCurve, 1, 3, d.padCurve),
    aimSlowdown: bool(raw.aimSlowdown, d.aimSlowdown),
    aimSlowdownStrength: clampNum(raw.aimSlowdownStrength, 0, 0.8, d.aimSlowdownStrength),
    fov: clampNum(raw.fov, 55, 100, d.fov),
    reducedMotion: bool(raw.reducedMotion, d.reducedMotion),
    cameraShake: clampNum(raw.cameraShake, 0, 1, d.cameraShake),
    hudScale: clampNum(raw.hudScale, 0.7, 1.5, d.hudScale),
    audioMute: bool(raw.audioMute, d.audioMute),
    effectsVolume: clampNum(raw.effectsVolume, 0, 1, d.effectsVolume),
    uiVolume: clampNum(raw.uiVolume, 0, 1, d.uiVolume),
    quality: oneOf<Quality>(raw.quality, ['low', 'medium', 'high'], d.quality),
    showPerf: bool(raw.showPerf, d.showPerf),
    controllerLayout: oneOf<ControllerLayout>(raw.controllerLayout, ['default', 'alternate'], d.controllerLayout),
    difficulty: oneOf<Difficulty>(raw.difficulty, ['easy', 'normal', 'hard'], d.difficulty),
    population: oneOf<number>(raw.population, [16, 32, 64, 100], d.population),
    keyBindings: bindingMap<string>(raw.keyBindings, (x): x is string => typeof x === 'string'),
    padBindings: bindingMap<number>(raw.padBindings, (x): x is number => typeof x === 'number' && x >= 0 && x < 32),
    touchLayout: touch,
  };
}

/** The part of the Web Storage API this file needs, so it also compiles without DOM types. */
export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function loadSettings(storage: Pick<KeyValueStore, 'getItem'> | null = safeStorage()): Settings {
  try {
    const text = storage?.getItem(SETTINGS_KEY);
    return text ? sanitizeSettings(JSON.parse(text)) : defaultSettings();
  } catch {
    return defaultSettings();
  }
}

export function saveSettings(s: Settings, storage: Pick<KeyValueStore, 'setItem'> | null = safeStorage()): boolean {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(s));
    return storage !== null;
  } catch {
    return false;
  }
}

function safeStorage(): KeyValueStore | null {
  try {
    // Reading the property itself can throw when storage is blocked.
    return (globalThis as { localStorage?: KeyValueStore }).localStorage ?? null;
  } catch {
    return null;
  }
}
