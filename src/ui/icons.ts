/** Original inline SVG icons. All shapes use currentColor. */
import type { AmmoType, ConsumableId, PieceType, WeaponId } from '../sim/types';
import type { ReasonSymbol } from './logic';

function svg(viewBox: string, body: string, cls: string): string {
  return `<svg class="sb-icon ${cls}" viewBox="${viewBox}" fill="currentColor" aria-hidden="true" focusable="false">${body}</svg>`;
}
const i24 = (body: string, cls = '') => svg('0 0 24 24', body, cls);

const WEAPON_PATHS: Record<WeaponId, string> = {
  carbine:
    '<path d="M1 9.5l8-2h6V6h15v1.5h16v2H35v2h-9.5l-1.8 6.5h-4.4l1-6h-4l-2.6 3H11l1.2-3H9l-6 3.5H1z"/>' +
    '<path d="M19 3h8v2h-2v1h-4V5h-2z"/>',
  scattergun:
    '<path d="M1 11.5l9-3.5h6V6.5h30v3H31v1.2h11v3H27v-3h-4l-3 5.5h-5.5l1.5-4.5h-4L4 15H1z"/>' +
    '<rect x="32" y="11.6" width="8" height="1.4"/>',
  longrifle:
    '<path d="M1 11l10-2.5h7V8h29v2H30v1.5h-9L19.5 17H16l.5-5h-3L10 14.5H2z"/>' +
    '<path d="M15 3.5h15a1.6 1.6 0 010 3.2H15a1.6 1.6 0 010-3.2z"/><rect x="19" y="6.4" width="1.6" height="2"/><rect x="25" y="6.4" width="1.6" height="2"/>',
};

export function weaponIcon(id: WeaponId): string {
  return svg('0 0 48 20', WEAPON_PATHS[id], 'sb-icon-weapon');
}

export function consumableIcon(id: ConsumableId): string {
  if (id === 'mend') {
    return i24('<path fill-rule="evenodd" d="M9 2h6v3h1.5A2.5 2.5 0 0119 7.5v12a2.5 2.5 0 01-2.5 2.5h-9A2.5 2.5 0 015 19.5v-12A2.5 2.5 0 017.5 5H9zm1.7 8.5v2.7H8v2.6h2.7v2.7h2.6v-2.7H16v-2.6h-2.7v-2.7z"/>', 'sb-icon-mend');
  }
  return i24('<path fill-rule="evenodd" d="M12 1.8l8.8 5.1v10.2L12 22.2l-8.8-5.1V6.9zm1.4 4.7L8.2 13h3.3l-1.1 4.8 5.4-6.8h-3.4z"/>', 'sb-icon-cell');
}

export function ammoIcon(type: AmmoType): string {
  if (type === 'light') {
    return i24('<path d="M4 9.5C4 7 5 5 6 4c1 1 2 3 2 5.5V19H4zM10 9.5C10 7 11 5 12 4c1 1 2 3 2 5.5V19h-4zM16 9.5C16 7 17 5 18 4c1 1 2 3 2 5.5V19h-4z"/>', 'sb-icon-ammo');
  }
  if (type === 'shells') {
    return i24('<path d="M5 4h6v12H5zM13 4h6v12h-6z"/><path d="M4 17h8v3H4zM12 17h8v3h-8z" opacity=".7"/>', 'sb-icon-ammo');
  }
  return i24('<path d="M9 9c0-3 1.5-6 3-8 1.5 2 3 5 3 8v2H9z"/><path d="M8 12h8v8H8z"/><path d="M7 21h10v2H7z"/>', 'sb-icon-ammo');
}

export const salvageIcon = () =>
  i24('<path fill-rule="evenodd" d="M12 2l8.7 5v10L12 22l-8.7-5V7zm0 6a4 4 0 100 8 4 4 0 000-8z"/>', 'sb-icon-salvage');

export function pieceIcon(type: PieceType): string {
  const body: Record<PieceType, string> = {
    wall: '<path d="M3 4h18v16H3zm2 2v4h6V6zm8 0v4h6V6zm-8 6v6h9v-6zm11 0v6h3v-6z" fill-rule="evenodd"/>',
    floor: '<path d="M12 7l10 5-10 5-10-5z"/><path d="M2 13.6l10 5 10-5V16l-10 5-10-5z" opacity=".6"/>',
    ramp: '<path d="M3 20L21 5v15z"/><path d="M3 20h18v1.6H3z" opacity=".6"/>',
    roof: '<path d="M12 3l10 12H2z"/><path d="M4 17h16v4H4z" opacity=".6"/>',
  };
  return i24(body[type], 'sb-icon-piece');
}

export const pickIcon = () =>
  i24('<path d="M3.5 6.5C7 3.6 12.3 3 17 4.7l1.6-1.5 2.2 2.2-1.6 1.6c1.7 4.7 1.1 10-1.8 13.5-.3-3.9-1.5-7.4-3.6-10.1L5.3 19.9l-1.6-1.6 9.5-8.5C10.6 7.6 7.3 6.4 3.5 6.5z"/>', 'sb-icon-pick');

export const healthIcon = () => i24('<path d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>', 'sb-icon-health');
export const armorIcon = () => i24('<path d="M12 2l8 3v6c0 5.2-3.3 9.2-8 11-4.7-1.8-8-5.8-8-11V5z"/>', 'sb-icon-armor');
export const overshieldIcon = () =>
  i24('<path fill-rule="evenodd" d="M12 1.5l9.1 5.25v10.5L12 22.5l-9.1-5.25V6.75zm0 3.4L5.9 8.4v7.2l6.1 3.5 6.1-3.5V8.4z"/><path d="M12 8l3.5 2v4L12 16l-3.5-2v-4z"/>', 'sb-icon-over');
export const staminaIcon = () => i24('<path d="M13 2L4 14h6l-1 8 9-12h-6z"/>', 'sb-icon-stamina');

export const aliveIcon = () =>
  i24('<circle cx="9" cy="7" r="3.5"/><path d="M2 21c0-4 3-7.5 7-7.5s7 3.5 7 7.5z"/><circle cx="17" cy="8" r="2.6" opacity=".6"/><path d="M16.5 13c3 0 5.5 2.8 5.5 6h-4.3c-.3-2.4-1.3-4.3-2.8-5.6.5-.3 1-.4 1.6-.4z" opacity=".6"/>');
export const elimIcon = () =>
  i24('<path fill-rule="evenodd" d="M12 3a9 9 0 110 18 9 9 0 010-18zm0 2.4a6.6 6.6 0 100 13.2 6.6 6.6 0 000-13.2z"/><path d="M8.2 6.8L12 10.6l3.8-3.8 1.4 1.4-3.8 3.8 3.8 3.8-1.4 1.4-3.8-3.8-3.8 3.8-1.4-1.4 3.8-3.8-3.8-3.8z"/>');
export const stormIcon = () =>
  i24('<path fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" d="M20 7.5C17.5 3.7 12 2.6 8 5.2 3.6 8 3 13.8 6 17c2.6 2.9 7.4 3 9.7.4 2-2.2 1.9-5.6-.4-7.2-1.9-1.4-4.7-1-5.7 1-.7 1.5 0 3.2 1.6 3.6"/>', 'sb-icon-storm');
export const shotIcon = () => i24('<path d="M12 1l2.3 6.6L20.8 5l-2.9 6.2L24 14l-6.6 1.3 2.1 6.6-5.7-3.8L12 23l-1.8-4.9L4.5 22l2.1-6.7L0 14l6.1-2.8L3.2 5l6.5 2.6z"/>');
export const stepsIcon = () =>
  i24('<path d="M7.5 2c2 0 3.2 2.2 3 5.2-.2 2.4-.9 4.3-1.2 5.8H5.6C5.3 11 4.4 9 4.5 6.8 4.6 4 5.6 2 7.5 2zM5.7 14.5h3.6v2a1.8 1.8 0 01-3.6 0zM16.5 8c1.9 0 2.9 2 3 4.8.1 2.2-.8 4.2-1.1 6.2h-3.7c-.3-1.5-1-3.4-1.2-5.8-.2-3 1-5.2 3-5.2zM14.7 20.5h3.6V22a1.8 1.8 0 01-3.6 0z"/>');
export const crackIcon = () => i24('<path d="M11 1l-3 8 4 2-5 12 3-8-4-2 3-12zm4 2l3 6-3 2 4 8-6-7 3-2z"/>');
export const towerIcon = () => i24('<path d="M11 8h2l3 14h-2.2l-.6-3h-2.4l-.6 3H8zm.2 9h1.6L12 13z"/><path d="M12 1l1.2 5.2 4.6 2.8-5 -1.1L8 11l2.2-4.6z"/>');
export const pinIcon = () => i24('<path fill-rule="evenodd" d="M12 1.5a7.5 7.5 0 017.5 7.5c0 5.5-7.5 13.5-7.5 13.5S4.5 14.5 4.5 9A7.5 7.5 0 0112 1.5zm0 4.8a2.8 2.8 0 100 5.6 2.8 2.8 0 000-5.6z"/>', 'sb-icon-pin');
export const warnIcon = () => i24('<path fill-rule="evenodd" d="M12 2l11 19.5H1zm-1.2 7v6h2.4V9zm0 7.6v2.4h2.4v-2.4z"/>', 'sb-icon-warn');
export const lockIcon = () => i24('<path fill-rule="evenodd" d="M7 10V7a5 5 0 0110 0v3h2v12H5V10zm2.2 0h5.6V7a2.8 2.8 0 00-5.6 0z"/>');
export const rangeIcon = () => i24('<path d="M2 7h2v10H2zM20 7h2v10h-2zM7 9l-3 3 3 3v-2h10v2l3-3-3-3v2H7z"/>');
export const supportIcon = () => i24('<path d="M3 3h18v4H3zM5 9h3v4H5zm11 0h3v4h-3zM5 16h3v5H5zm11 0h3v5h-3zM10.5 11l3 6h-3z"/>');
export const heightIcon = () => i24('<path d="M11 2h2l4 5h-3v10h3l-4 5h-2l-4-5h3V7H7z"/>');
export const blockedIcon = () =>
  i24('<path fill-rule="evenodd" d="M12 2a10 10 0 110 20 10 10 0 010-20zm0 2.6a7.4 7.4 0 00-5.9 11.8L16.4 6.1A7.3 7.3 0 0012 4.6zm5.9 3L7.6 17.9A7.4 7.4 0 0017.9 7.6z"/>');
export const checkIcon = () => i24('<path d="M9 16.6L4.4 12 2.6 13.8 9 20.2 21.8 7.4 20 5.6z"/>', 'sb-icon-check');
export const arrowIcon = () => i24('<path d="M12 2l8 10h-5v10H9V12H4z"/>', 'sb-icon-arrow');
export const chevronLeft = () => i24('<path d="M15.5 4l2 2-6 6 6 6-2 2-8-8z"/>');
export const chevronRight = () => i24('<path d="M8.5 4l-2 2 6 6-6 6 2 2 8-8z"/>');
export const pauseIcon = () => i24('<path d="M6 4h4.5v16H6zM13.5 4H18v16h-4.5z"/>');
export const closeIcon = () => i24('<path d="M5.6 4L12 10.4 18.4 4 20 5.6 13.6 12l6.4 6.4-1.6 1.6-6.4-6.4L5.6 20 4 18.4l6.4-6.4L4 5.6z"/>');

export function reasonIcon(sym: ReasonSymbol): string {
  switch (sym) {
    case 'salvage':
      return salvageIcon();
    case 'range':
      return rangeIcon();
    case 'locked':
      return lockIcon();
    case 'support':
      return supportIcon();
    case 'height':
      return heightIcon();
    case 'blocked':
      return blockedIcon();
    default:
      return warnIcon();
  }
}

/** The SKYBREAK emblem: a wind turbine mast breaking over the sea. */
export function emblem(cls = ''): string {
  return `<svg class="sb-emblem ${cls}" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
    <circle cx="32" cy="32" r="30" fill="none" stroke="var(--sb-copper)" stroke-width="2.5"/>
    <g class="sb-emblem-rotor" style="transform-origin:32px 23px">
      <path d="M32 23 L29.6 6.5 Q32 4.5 34.4 6.5 Z" fill="var(--sb-limestone)"/>
      <path d="M32 23 L47.5 29.2 Q47.8 32.3 45.2 33 Z" fill="var(--sb-limestone)"/>
      <path d="M32 23 L18.8 33.2 Q16 32 16.6 28.9 Z" fill="var(--sb-limestone)"/>
    </g>
    <circle cx="32" cy="23" r="3.2" fill="var(--sb-copper)"/>
    <path d="M30.4 27 h3.2 l2.4 21 h-8z" fill="var(--sb-copper)"/>
    <path d="M9 48 q5.8 -4.6 11.5 0 t11.5 0 t11.5 0 t11.5 0" fill="none" stroke="var(--sb-lagoon)" stroke-width="3" stroke-linecap="round"/>
    <path d="M15 55 q4.3 -3.2 8.5 0 t8.5 0 t8.5 0 t8.5 0" fill="none" stroke="var(--sb-lagoon)" stroke-width="2" stroke-linecap="round" opacity=".55"/>
  </svg>`;
}
