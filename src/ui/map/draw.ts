/** Draws a north-up view of the island with the live match layer on top. */
import type { Vec3 } from '../../shared/math';
import { flightPosition } from '../../sim/match/flight';
import type { Sim } from '../../sim/sim';
import type { Actor } from '../../sim/types';
import { mapImage, paintDynamic, worldCanvas, type MapImage } from './image';

export interface MapView {
  /** World point at the centre of the canvas. */
  cx: number;
  cz: number;
  /** CSS pixels per metre. */
  scale: number;
  w: number;
  h: number;
}

export interface MapContent {
  sim: Sim;
  viewer: Actor;
  viewYaw: number;
  waypoint: Vec3 | null;
  time: number;
  /** Show the drop ship's route. */
  flight: boolean;
  reduced: boolean;
}

export const worldToView = (v: MapView, x: number, z: number) => ({ x: v.w / 2 + (x - v.cx) * v.scale, y: v.h / 2 + (z - v.cz) * v.scale });
export const viewToWorld = (v: MapView, x: number, y: number) => ({ x: v.cx + (x - v.w / 2) / v.scale, z: v.cz + (y - v.h / 2) / v.scale });

/** Matches the canvas backing store to its CSS size; returns the context in CSS pixels. */
export function fitCanvas(canvas: HTMLCanvasElement, w: number, h: number): CanvasRenderingContext2D {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const pw = Math.max(1, Math.round(w * dpr));
  const ph = Math.max(1, Math.round(h * dpr));
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

/** Keeps the destructible/tower layer current for one match. */
export class MapLayers {
  private image: MapImage | null = null;
  private dynamic: HTMLCanvasElement | null = null;
  private sim: Sim | null = null;
  private version = -1;

  get(sim: Sim): { base: MapImage; dynamic: HTMLCanvasElement } {
    const base = mapImage(sim.map);
    if (sim !== this.sim || base !== this.image || sim.env.version !== this.version || !this.dynamic) {
      const { canvas, ctx } = worldCanvas(base.bounds);
      paintDynamic(ctx, sim);
      this.dynamic = canvas;
      this.image = base;
      this.sim = sim;
      this.version = sim.env.version;
    }
    return { base, dynamic: this.dynamic };
  }
}

function circle(ctx: CanvasRenderingContext2D, x: number, z: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, z, Math.max(0, r), 0, Math.PI * 2);
}

/** A player arrow pointing along the view yaw (yaw 0 = north = up). */
export function drawArrow(ctx: CanvasRenderingContext2D, x: number, y: number, yaw: number, size: number, fill: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-yaw);
  ctx.beginPath();
  ctx.moveTo(0, -size);
  ctx.lineTo(size * 0.68, size * 0.75);
  ctx.lineTo(0, size * 0.35);
  ctx.lineTo(-size * 0.68, size * 0.75);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.strokeStyle = '#04181e';
  ctx.lineWidth = Math.max(1, size * 0.18);
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

export function drawPin(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-size * 0.3, -size * 0.7, -size * 0.8, -size * 0.9, -size * 0.8, -size * 1.45);
  ctx.arc(0, -size * 1.45, size * 0.8, Math.PI, 0);
  ctx.bezierCurveTo(size * 0.8, -size * 0.9, size * 0.3, -size * 0.7, 0, 0);
  ctx.fillStyle = '#ffe08a';
  ctx.strokeStyle = '#04181e';
  ctx.lineWidth = Math.max(1, size * 0.16);
  ctx.stroke();
  ctx.fill();
  circle(ctx, 0, -size * 1.45, size * 0.3);
  ctx.fillStyle = '#04181e';
  ctx.fill();
  ctx.restore();
}

export function renderMap(
  ctx: CanvasRenderingContext2D,
  view: MapView,
  layers: MapLayers,
  c: MapContent,
): void {
  const { sim } = c;
  const { base, dynamic } = layers.get(sim);
  const { minX, minZ, size } = base.bounds;
  const px = 1 / view.scale;
  ctx.save();
  ctx.fillStyle = '#0a323f';
  ctx.fillRect(0, 0, view.w, view.h);
  ctx.translate(view.w / 2, view.h / 2);
  ctx.scale(view.scale, view.scale);
  ctx.translate(-view.cx, -view.cz);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(base.canvas, minX, minZ, size, size);
  ctx.drawImage(dynamic, minX, minZ, size, size);

  for (const tower of sim.env.towers) {
    if (tower.phase !== 'falling' || tower.direction === null) continue;
    const def = sim.map.towers.find((t) => t.id === tower.id);
    const poly = def?.falls[tower.direction]!.footprint ?? [];
    ctx.beginPath();
    poly.forEach((p, i) => (i ? ctx.lineTo(p.x, p.z) : ctx.moveTo(p.x, p.z)));
    ctx.closePath();
    const flash = c.reduced || Math.floor(c.time * 6) % 2 === 0;
    ctx.fillStyle = flash ? 'rgba(255, 111, 94, 0.75)' : 'rgba(255, 189, 74, 0.55)';
    ctx.fill();
  }

  const storm = sim.storm?.state;
  if (storm) {
    ctx.beginPath();
    const halfW = view.w / 2 / view.scale + size;
    const halfH = view.h / 2 / view.scale + size;
    ctx.rect(view.cx - halfW, view.cz - halfH, halfW * 2, halfH * 2);
    if (storm.stage !== 'closed') ctx.arc(storm.center.x, storm.center.z, Math.max(0, storm.radius), 0, Math.PI * 2, true);
    ctx.fillStyle = 'rgba(130, 76, 196, 0.38)';
    ctx.fill('evenodd');
    if (storm.stage !== 'closed') {
      circle(ctx, storm.center.x, storm.center.z, storm.radius);
      ctx.strokeStyle = '#c9a2ff';
      ctx.lineWidth = 2.5 * px;
      ctx.stroke();
    }
    if (storm.next && storm.stage !== 'closed' && storm.next.radius > 0.5) {
      circle(ctx, storm.next.x, storm.next.z, storm.next.radius);
      ctx.setLineDash([7 * px, 5 * px]);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 2 * px;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  const flight = sim.flight;
  if (c.flight && flight) {
    const { from, to } = flight;
    const yaw = Math.atan2(-(to.x - from.x), -(to.z - from.z));
    ctx.beginPath();
    ctx.moveTo(from.x, from.z);
    ctx.lineTo(to.x, to.z);
    ctx.setLineDash([10 * px, 7 * px]);
    ctx.strokeStyle = flight.active ? '#ffbd4a' : 'rgba(255, 189, 74, 0.45)';
    ctx.lineWidth = 2.5 * px;
    ctx.stroke();
    ctx.setLineDash([]);
    const mid = 0.72;
    drawArrow(ctx, from.x + (to.x - from.x) * mid, from.z + (to.z - from.z) * mid, yaw, 8 * px, '#ffbd4a');
    if (flight.active) {
      const ship = flightPosition(flight);
      circle(ctx, ship.x, ship.z, 6 * px);
      ctx.fillStyle = '#ece3cf';
      ctx.strokeStyle = '#c9763e';
      ctx.lineWidth = 3 * px;
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();

  if (c.waypoint) {
    const p = worldToView(view, c.waypoint.x, c.waypoint.z);
    const margin = 14;
    const x = Math.max(margin, Math.min(view.w - margin, p.x));
    const y = Math.max(margin + 10, Math.min(view.h - margin / 2, p.y));
    drawPin(ctx, x, y, 7);
  }
  const me = c.viewer;
  if (me.alive) {
    const p = worldToView(view, me.pos.x, me.pos.z);
    drawArrow(ctx, p.x, p.y, c.viewYaw, 9, '#ffffff');
  }
}
