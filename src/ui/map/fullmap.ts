/**
 * Full island map: flight path, safe zones, storm timer, heading, landmarks and
 * a removable waypoint with its distance. Mouse, keyboard and controller work.
 */
import type { UiAction } from '../../input/types';
import { distXZ } from '../../shared/math';
import type { MapData } from '../../map/types';
import { h, icon, setText, show } from '../dom';
import { glyphFor, type UiEnv } from '../env';
import { closeIcon, pinIcon, stormIcon } from '../icons';
import { formatClock, stormSummary } from '../logic';
import { button, glyph } from '../widgets';
import type { Frame } from '../hud/frame';
import { fitCanvas, MapLayers, renderMap, viewToWorld, worldToView, type MapView } from './draw';

/** Cursor step per direction press, as a share of the view. */
const STEP = 0.05;
const REMOVE_PX = 16;

export class FullMap {
  readonly el: HTMLElement;
  private readonly canvas = document.createElement('canvas');
  private readonly stage = h('div', 'sb-map-stage', this.canvas);
  private readonly storm = h('span', 'sb-map-storm-text');
  private readonly distance = h('b', 'sb-map-distance');
  private readonly under = h('span', 'sb-map-under');
  private readonly landmarks = h('div', 'sb-map-landmarks');
  private readonly hints = h('div', 'sb-hints');
  private readonly setButton: HTMLButtonElement;
  private readonly removeButton: HTMLButtonElement;
  private view: MapView = { cx: 0, cz: 0, scale: 1, w: 1, h: 1 };
  private cursor = { x: 0, z: 0 };
  private landmarkIndex = -1;
  private frame: Frame | null = null;
  private list: { el: HTMLElement; dist: HTMLElement }[] = [];
  private listMap: MapData | null = null;
  private opened = true;
  private hintKey = '';

  constructor(
    private readonly env: UiEnv,
    private readonly layers: MapLayers,
    close: () => void,
  ) {
    this.canvas.className = 'sb-map-canvas';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Island map');
    this.setButton = button([icon(pinIcon()), 'Waypoint at cursor'], () => this.setWaypoint(this.cursor), { class: 'sb-btn sb-btn-small' });
    this.removeButton = button('Remove waypoint', () => this.setWaypoint(null), { class: 'sb-btn sb-btn-small sb-btn-quiet' });
    const closeButton = button([icon(closeIcon()), 'Close map'], close, { class: 'sb-btn sb-btn-small sb-map-close', sound: 'back' });
    this.el = h(
      'div',
      { class: 'sb-overlay sb-map sb-dim', attrs: { role: 'dialog', 'aria-label': 'Map' } },
      h(
        'div',
        'sb-map-panel sb-panel',
        h('div', 'sb-map-head', h('h2', 'sb-heading', 'Island map'), h('div', 'sb-map-storm', icon(stormIcon()), this.storm), closeButton),
        h(
          'div',
          'sb-map-body',
          this.stage,
          h(
            'div',
            'sb-map-side',
            h('div', 'sb-map-waypoint', h('span', 'sb-label', 'Waypoint'), this.distance, this.under),
            h('div', 'sb-map-buttons', this.setButton, this.removeButton),
            this.landmarks,
            this.hints,
          ),
        ),
      ),
    );
    this.canvas.addEventListener('mousemove', (e) => this.pointer(e));
    this.canvas.addEventListener('click', (e) => {
      this.pointer(e);
      this.toggleAtCursor();
    });
    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.setWaypoint(null);
    });
    show(this.el, false);
  }

  open(): void {
    this.opened = true;
    this.landmarkIndex = -1;
  }

  navigate(a: UiAction): boolean {
    const step = this.view.w * STEP;
    const move = (dx: number, dy: number) => {
      const p = worldToView(this.view, this.cursor.x, this.cursor.z);
      const next = viewToWorld(this.view, Math.max(0, Math.min(this.view.w, p.x + dx)), Math.max(0, Math.min(this.view.h, p.y + dy)));
      this.cursor = next;
      this.env.callbacks.sound('move');
    };
    switch (a.type) {
      case 'up':
        move(0, -step);
        return true;
      case 'down':
        move(0, step);
        return true;
      case 'left':
        move(-step, 0);
        return true;
      case 'right':
        move(step, 0);
        return true;
      case 'accept':
      case 'waypoint':
        this.toggleAtCursor();
        return true;
      case 'tabNext':
      case 'tabPrev': {
        const marks = this.frame?.sim.map.landmarks ?? [];
        if (!marks.length) return true;
        this.landmarkIndex = (this.landmarkIndex + (a.type === 'tabNext' ? 1 : marks.length - 1) + marks.length) % marks.length;
        const l = marks[this.landmarkIndex]!;
        this.cursor = { x: l.x, z: l.z };
        this.env.callbacks.sound('move');
        return true;
      }
      default:
        return false;
    }
  }

  private pointer(e: MouseEvent): void {
    this.cursor = viewToWorld(this.view, e.offsetX, e.offsetY);
  }

  private toggleAtCursor(): void {
    const wp = this.frame?.ctx.waypoint;
    if (wp) {
      const a = worldToView(this.view, wp.x, wp.z);
      const b = worldToView(this.view, this.cursor.x, this.cursor.z);
      if (Math.hypot(a.x - b.x, a.y - b.y) <= REMOVE_PX) {
        this.setWaypoint(null);
        return;
      }
    }
    this.setWaypoint(this.cursor);
  }

  private setWaypoint(at: { x: number; z: number } | null): void {
    const map = this.frame?.sim.map;
    if (at && !map) return;
    const pos = at && map ? { x: at.x, y: Math.max(map.terrain.heightAt(at.x, at.z), map.waterLevel), z: at.z } : null;
    this.env.callbacks.setWaypoint?.(pos);
    if (this.frame) this.frame.ctx.waypoint = pos;
    this.env.callbacks.sound(pos ? 'accept' : 'back');
  }

  private buildList(map: MapData): void {
    this.listMap = map;
    this.list = [];
    this.landmarks.replaceChildren(
      ...map.landmarks.map((l) => {
        const d = h('span', 'sb-landmark-dist');
        const el = button(
          [h('span', 'sb-landmark-head', h('b', {}, l.name), d), h('span', 'sb-landmark-purpose', l.purpose)],
          () => {
            this.cursor = { x: l.x, z: l.z };
            this.setWaypoint(this.cursor);
          },
          { class: 'sb-landmark' },
        );
        this.list.push({ el, dist: d });
        return el;
      }),
    );
  }

  update(f: Frame): void {
    this.frame = f;
    const map = f.sim.map;
    if (map !== this.listMap) this.buildList(map);
    const size = Math.floor(Math.min(this.stage.clientWidth, this.stage.clientHeight));
    if (size < 32) return;
    const layer = this.layers.get(f.sim);
    const { minX, minZ, size: span } = layer.base.bounds;
    this.view = { cx: minX + span / 2, cz: minZ + span / 2, scale: size / span, w: size, h: size };
    if (this.opened) {
      this.opened = false;
      const at = f.ctx.waypoint ?? f.viewer.pos;
      this.cursor = { x: at.x, z: at.z };
    }
    this.canvas.style.width = this.canvas.style.height = `${size}px`;
    const ctx = fitCanvas(this.canvas, size, size);
    renderMap(ctx, this.view, this.layers, {
      sim: f.sim,
      viewer: f.viewer,
      viewYaw: f.ctx.viewYaw,
      waypoint: f.ctx.waypoint,
      time: f.time,
      flight: true,
      reduced: f.reduced,
    });
    this.drawLabels(ctx, f);
    this.drawCursor(ctx);
    this.updateText(f);
  }

  private drawLabels(ctx: CanvasRenderingContext2D, f: Frame): void {
    const size = Math.max(11, Math.min(18, this.view.w / 46));
    ctx.save();
    ctx.font = `700 ${size}px "Bahnschrift", "DIN Alternate", "Roboto Condensed", "Arial Narrow", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = size * 0.28;
    ctx.strokeStyle = 'rgba(4, 24, 30, 0.85)';
    ctx.fillStyle = '#f4ecd8';
    f.sim.map.landmarks.forEach((l, i) => {
      const p = worldToView(this.view, l.x, l.z);
      const text = l.name.toUpperCase();
      const half = ctx.measureText(text).width / 2 + 4;
      const x = Math.max(half, Math.min(this.view.w - half, p.x));
      ctx.fillStyle = i === this.landmarkIndex ? '#ffe08a' : '#f4ecd8';
      ctx.strokeText(text, x, p.y);
      ctx.fillText(text, x, p.y);
    });
    ctx.restore();
  }

  private drawCursor(ctx: CanvasRenderingContext2D): void {
    const p = worldToView(this.view, this.cursor.x, this.cursor.z);
    ctx.save();
    ctx.translate(p.x, p.y);
    for (const [width, color] of [
      [4, 'rgba(4, 24, 30, 0.8)'],
      [1.8, '#ffe08a'],
    ] as const) {
      ctx.lineWidth = width;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.arc(0, 0, 9, 0, Math.PI * 2);
      for (const [dx, dy] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ]) {
        ctx.moveTo(dx! * 6, dy! * 6);
        ctx.lineTo(dx! * 15, dy! * 15);
      }
      ctx.stroke();
    }
    ctx.restore();
  }

  private updateText(f: Frame): void {
    const storm = f.sim.storm?.state;
    if (storm) {
      const s = stormSummary(storm);
      const time = s.time === null ? '' : ` ${formatClock(s.time)}`;
      setText(this.storm, `${s.title} · ${s.timerLabel}${time}${storm.dps > 0 ? ` · ${storm.dps} dmg/s outside` : ''}`);
    } else setText(this.storm, 'No storm in this mode');
    const me = f.viewer.pos;
    const wp = f.ctx.waypoint;
    setText(this.distance, wp ? `${Math.round(distXZ(me, wp))} m` : 'Not set');
    show(this.removeButton, !!wp);
    setText(this.under, `Cursor ${Math.round(distXZ(me, this.cursor))} m away`);
    f.sim.map.landmarks.forEach((l, i) => {
      const item = this.list[i];
      if (item) setText(item.dist, `${Math.round(distXZ(me, l))} m`);
    });
    const input = f.ctx.input;
    const device = input.device();
    const key = `${device}:${input.padKind() ?? ''}`;
    if (key === this.hintKey) return;
    this.hintKey = key;
    const hint = (keys: string[], text: string) => h('span', 'sb-hint', ...keys.filter(Boolean).map((k) => glyph(k)), text);
    const rows =
      device === 'gamepad'
        ? [
            hint([glyphFor(input, 'uiUp'), glyphFor(input, 'uiLeft')], 'Move cursor'),
            hint([glyphFor(input, 'uiAccept')], 'Set or remove'),
            hint([glyphFor(input, 'uiTabPrev'), glyphFor(input, 'uiTabNext')], 'Landmarks'),
            hint([glyphFor(input, 'uiBack')], 'Close'),
          ]
        : device === 'touch'
          ? [hint([], 'Tap the map to set or remove the waypoint')]
          : [hint([], 'Click sets the waypoint · right-click removes it'), hint([glyphFor(input, 'map', 'combat')], 'Close')];
    this.hints.replaceChildren(...rows);
  }
}
