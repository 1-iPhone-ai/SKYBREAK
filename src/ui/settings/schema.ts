/** The settings screen as data: every user-editable setting appears exactly once. */
import type { PerDevice, HoldMode, Settings } from '../../app/settings';

export type TabId = 'controls' | 'aim' | 'gameplay' | 'display' | 'audio';

type KeysOf<T> = { [K in keyof Settings]: Settings[K] extends T ? K : never }[keyof Settings];

export type NumberKey = Exclude<KeysOf<number>, 'version' | 'population'>;
export type BoolKey = KeysOf<boolean>;
export type PerDeviceBoolKey = KeysOf<PerDevice<boolean>>;
export type PerDeviceHoldKey = KeysOf<PerDevice<HoldMode>>;
export type ChoiceKey = 'difficulty' | 'population' | 'quality' | 'controllerLayout';

export type NumberFormat = 'multiplier' | 'degrees' | 'degreesPerSecond' | 'percent' | 'curve' | 'scale';

export type SettingRow =
  | { type: 'slider'; key: NumberKey; label: string; help?: string; min: number; max: number; step: number; format: NumberFormat }
  | { type: 'toggle'; key: BoolKey; label: string; help?: string }
  | { type: 'choice'; key: ChoiceKey; label: string; help?: string; options: { value: string | number; label: string; note?: string }[] }
  | { type: 'deviceToggle'; key: PerDeviceBoolKey; label: string; help?: string }
  | { type: 'deviceHold'; key: PerDeviceHoldKey; label: string; help?: string };

export interface SettingGroup {
  title: string;
  rows: SettingRow[];
  /** Spans the whole panel instead of one column. */
  wide?: boolean;
}

export interface SettingsTab {
  id: TabId;
  label: string;
  groups: SettingGroup[];
}

/** Keys edited elsewhere (bindings, touch layout) or not at all. */
export const UNEDITED_KEYS = ['version', 'keyBindings', 'padBindings', 'touchLayout'] as const;

const sens = (key: NumberKey, label: string, max: number, help?: string): SettingRow => ({
  type: 'slider',
  key,
  label,
  min: 0.1,
  max,
  step: 0.05,
  format: 'multiplier',
  ...(help ? { help } : {}),
});

export const SETTINGS_TABS: SettingsTab[] = [
  {
    id: 'controls',
    label: 'Controls',
    groups: [
      {
        title: 'Controller layout',
        rows: [
          {
            type: 'choice',
            key: 'controllerLayout',
            label: 'Preset',
            help: 'Alternate gives editing its own button (D-pad left) and picks build pieces with the bumpers.',
            options: [
              { value: 'default', label: 'Default' },
              { value: 'alternate', label: 'Alternate' },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'aim',
    label: 'Look & Aim',
    groups: [
      {
        title: 'Look',
        wide: true,
        rows: [{ type: 'deviceToggle', key: 'invertY', label: 'Invert vertical look' }],
      },
      {
        title: 'Mouse',
        rows: [
          sens('mouseSensitivity', 'Look sensitivity', 5),
          sens('mouseAdsScale', 'Aim-down-sights multiplier', 2),
          sens('mouseBuildScale', 'Build multiplier', 3),
          sens('mouseEditScale', 'Edit multiplier', 3),
        ],
      },
      {
        title: 'Controller',
        rows: [
          { type: 'slider', key: 'padSensitivity', label: 'Look speed', min: 40, max: 500, step: 10, format: 'degreesPerSecond' },
          sens('padAdsScale', 'Aim-down-sights multiplier', 2),
          sens('padBuildScale', 'Build multiplier', 3),
          sens('padEditScale', 'Edit multiplier', 3),
          { type: 'slider', key: 'padDeadzoneLeft', label: 'Left stick dead zone', min: 0, max: 0.5, step: 0.01, format: 'percent' },
          { type: 'slider', key: 'padDeadzoneRight', label: 'Right stick dead zone', min: 0, max: 0.5, step: 0.01, format: 'percent' },
          { type: 'slider', key: 'padCurve', label: 'Response curve', help: 'Higher gives finer control near the centre.', min: 1, max: 3, step: 0.1, format: 'curve' },
          { type: 'toggle', key: 'aimSlowdown', label: 'Aim slowdown', help: 'Slows the stick slightly over a visible enemy.' },
          { type: 'slider', key: 'aimSlowdownStrength', label: 'Slowdown strength', min: 0, max: 0.8, step: 0.05, format: 'percent' },
        ],
      },
    ],
  },
  {
    id: 'gameplay',
    label: 'Gameplay',
    groups: [
      {
        title: 'Movement',
        rows: [
          { type: 'deviceHold', key: 'sprintMode', label: 'Sprint' },
          { type: 'deviceHold', key: 'crouchMode', label: 'Crouch' },
          { type: 'toggle', key: 'autoSprint', label: 'Auto-sprint', help: 'Sprint whenever you push fully forward.' },
        ],
      },
      {
        title: 'Building and editing',
        rows: [
          { type: 'deviceToggle', key: 'quickBuild', label: 'Quick build', help: 'Piece buttons place immediately.' },
          { type: 'deviceToggle', key: 'confirmOnRelease', label: 'Confirm edit on release', help: 'Releasing select applies the edit.' },
        ],
      },
      {
        title: 'Match (next match)',
        rows: [
          {
            type: 'choice',
            key: 'difficulty',
            label: 'Bot difficulty',
            options: [
              { value: 'easy', label: 'Easy' },
              { value: 'normal', label: 'Normal' },
              { value: 'hard', label: 'Hard' },
            ],
          },
          {
            type: 'choice',
            key: 'population',
            label: 'Contestants',
            help: 'Above 16 is experimental and may run slowly.',
            options: [
              { value: 16, label: '16', note: 'default' },
              { value: 32, label: '32', note: 'experimental' },
              { value: 64, label: '64', note: 'experimental' },
              { value: 100, label: '100', note: 'experimental' },
            ],
          },
        ],
      },
    ],
  },
  {
    id: 'display',
    label: 'Display',
    groups: [
      {
        title: 'View',
        rows: [
          { type: 'slider', key: 'fov', label: 'Field of view', min: 55, max: 100, step: 1, format: 'degrees' },
          { type: 'slider', key: 'hudScale', label: 'HUD scale', min: 0.7, max: 1.5, step: 0.05, format: 'scale' },
          { type: 'slider', key: 'cameraShake', label: 'Camera shake', min: 0, max: 1, step: 0.1, format: 'percent' },
          { type: 'toggle', key: 'reducedMotion', label: 'Reduced motion', help: 'Calms animations, flashes and camera effects.' },
        ],
      },
      {
        title: 'Performance',
        rows: [
          {
            type: 'choice',
            key: 'quality',
            label: 'Graphics quality',
            options: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
          },
          { type: 'toggle', key: 'showPerf', label: 'Performance panel', help: 'Frame, simulation and bot timings.' },
        ],
      },
    ],
  },
  {
    id: 'audio',
    label: 'Audio',
    groups: [
      {
        title: 'Sound',
        rows: [
          { type: 'toggle', key: 'audioMute', label: 'Mute all' },
          { type: 'slider', key: 'effectsVolume', label: 'Effects volume', min: 0, max: 1, step: 0.05, format: 'percent' },
          { type: 'slider', key: 'uiVolume', label: 'Interface volume', min: 0, max: 1, step: 0.05, format: 'percent' },
        ],
      },
    ],
  },
];

export function formatNumber(format: NumberFormat, v: number): string {
  switch (format) {
    case 'multiplier':
      return `${v.toFixed(2)}×`;
    case 'degrees':
      return `${Math.round(v)}°`;
    case 'degreesPerSecond':
      return `${Math.round(v)}°/s`;
    case 'percent':
      return `${Math.round(v * 100)}%`;
    case 'curve':
      return v === 1 ? 'Linear' : v.toFixed(1);
    case 'scale':
      return `${Math.round(v * 100)}%`;
  }
}

/** Restores the settings shown on one tab to their defaults. */
export function resetTab(target: Settings, defaults: Settings, tab: SettingsTab): void {
  const t = target as unknown as Record<string, unknown>;
  const d = defaults as unknown as Record<string, unknown>;
  for (const g of tab.groups) {
    for (const row of g.rows) t[row.key] = structuredClone(d[row.key]);
  }
}
