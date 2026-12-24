/** Top-left minimap: nearby terrain, structures, storm, waypoint and heading. */
import { h, setText } from '../dom';
import type { Frame } from '../hud/frame';
import { fitCanvas, MapLayers, renderMap, type MapView } from './draw';

/** Metres from the centre to the edge on foot and while dropping in. */
const RADIUS_FOOT = 75;
const RADIUS_DROP = 190;

export class Minimap {
  readonly el: HTMLElement;
  private readonly canvas = document.createElement('canvas');
  private readonly north = h('span', 'sb-minimap-north', 'N');
  private readonly place = h('span', 'sb-minimap-place');
  private radius = RADIUS_FOOT;
  private nextAt = 0;

  constructor(private readonly layers: MapLayers) {
    this.canvas.className = 'sb-minimap-canvas';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Minimap');
    this.el = h('div', 'sb-minimap', h('div', 'sb-minimap-frame', this.canvas, this.north), this.place);
  }

  reset(): void {
    this.nextAt = 0;
  }

  update(f: Frame): void {
    if (f.time < this.nextAt) return;
    this.nextAt = f.time + 0.05;
    const size = Math.round(f.u * 12);
    const a = f.viewer;
    const dropping = a.move === 'transport' || a.move === 'freefall' || a.move === 'glide';
    const target = dropping ? RADIUS_DROP : RADIUS_FOOT;
    this.radius = f.reduced ? target : this.radius + (target - this.radius) * 0.2;
    const ctx = fitCanvas(this.canvas, size, size);
    const view: MapView = { cx: a.pos.x, cz: a.pos.z, scale: size / (this.radius * 2), w: size, h: size };
    renderMap(ctx, view, this.layers, {
      sim: f.sim,
      viewer: a,
      viewYaw: f.ctx.viewYaw,
      waypoint: f.ctx.waypoint,
      time: f.time,
      flight: dropping,
      reduced: f.reduced,
    });
    const here = f.sim.map.landmarks.find((l) => Math.hypot(a.pos.x - l.x, a.pos.z - l.z) <= l.radius);
    setText(this.place, here ? here.name : '');
  }
}
