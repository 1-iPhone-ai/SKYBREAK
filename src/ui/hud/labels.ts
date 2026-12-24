/**
 * World-anchored labels: landmarks and the first safe zone while dropping in,
 * and the distance to the player's waypoint.
 */
import { distXZ } from '../../shared/math';
import { h, setStyle, setText, show } from '../dom';
import { pinIcon, stormIcon } from '../icons';
import type { Frame } from './frame';

interface Label {
  el: HTMLElement;
  title: HTMLElement;
  sub: HTMLElement;
}

interface Placed {
  x: number;
  y: number;
  w: number;
  h: number;
}

function makeLabel(cls: string, iconMarkup = ''): Label {
  const title = h('b', 'sb-world-title');
  const sub = h('span', 'sb-world-sub');
  const el = h('div', `sb-world ${cls}`, iconMarkup ? h('span', { class: 'sb-world-icon', html: iconMarkup }) : null, title, sub);
  show(el, false);
  return { el, title, sub };
}

export class Labels {
  readonly el = h('div', 'sb-labels');
  private landmarks: Label[] = [];
  private mapId = '';
  private readonly zone = makeLabel('sb-world-zone', stormIcon());
  private readonly pin = makeLabel('sb-world-pin', pinIcon());

  constructor() {
    this.el.append(this.zone.el, this.pin.el);
  }

  update(f: Frame): void {
    const map = f.sim.map;
    const key = map.landmarks.map((l) => l.id).join(',');
    if (key !== this.mapId) {
      this.mapId = key;
      for (const l of this.landmarks) l.el.remove();
      this.landmarks = map.landmarks.map(() => makeLabel('sb-world-landmark'));
      this.el.prepend(...this.landmarks.map((l) => l.el));
    }
    const a = f.viewer;
    const travelling = a.alive && (a.move === 'transport' || a.move === 'freefall' || a.move === 'glide') && f.overlay === null;
    const placed: Placed[] = [];
    const ground = (x: number, z: number) => Math.max(map.terrain.heightAt(x, z), map.waterLevel);

    const place = (label: Label, x: number, y: number, z: number, title: string, sub: string, avoidCentre: boolean): boolean => {
      const p = f.ctx.project({ x, y, z });
      const margin = f.u * 4;
      if (!p || p.x < margin || p.x > f.width - margin || p.y < margin || p.y > f.height - margin) return false;
      if (avoidCentre && Math.hypot(p.x - f.width / 2, p.y - f.height / 2) < f.u * 5) return false;
      const w = Math.max(title.length * 0.62, sub.length * 0.48) * f.u + f.u;
      const box = { x: p.x - w / 2, y: p.y - f.u * 3, w, h: f.u * 3 };
      if (placed.some((o) => box.x < o.x + o.w && o.x < box.x + box.w && box.y < o.y + o.h && o.y < box.y + box.h)) return false;
      placed.push(box);
      setText(label.title, title);
      setText(label.sub, sub);
      setStyle(label.el, 'transform', `translate(${p.x.toFixed(0)}px, ${p.y.toFixed(0)}px) translate(-50%, -100%)`);
      return true;
    };

    const storm = f.sim.storm;
    const next = storm && (storm.state.stage === 'loot' || storm.state.cycle === 1) ? storm.state.next : null;
    let zoneShown = false;
    if (travelling && next) {
      zoneShown = place(this.zone, next.x, ground(next.x, next.z) + 6, next.z, 'First safe zone', `${Math.round(next.radius)} m radius`, false);
    }
    show(this.zone.el, zoneShown);

    const order = map.landmarks.map((l, i) => ({ l, i, d: distXZ(a.pos, l) })).sort((p, q) => p.d - q.d);
    for (const { l, i, d } of order) {
      const label = this.landmarks[i]!;
      const visible = travelling && place(label, l.x, ground(l.x, l.z) + 14, l.z, l.name, `${Math.round(d)} m`, false);
      show(label.el, visible);
    }

    const wp = f.ctx.waypoint;
    const pinShown =
      !!wp && f.overlay === null && place(this.pin, wp.x, wp.y + 2.5, wp.z, `${Math.round(distXZ(a.pos, wp))} m`, '', true);
    show(this.pin.el, pinShown);
  }
}
