/** Heading strip with waypoint and safe-zone bearings (top centre). */
import { directionToCircle } from '../../sim/match/storm';
import { clamp, distXZ, wrapAngle } from '../../shared/math';
import { h, icon, setClass, setStyle, setText, show } from '../dom';
import { pinIcon, stormIcon } from '../icons';
import { cardinal, headingDeg, relativeAngle } from '../logic';
import type { Frame } from './frame';

/** Degrees visible across the strip. */
const SPAN = 150;
/** Markers stop short of the ends so their labels are not clipped. */
const EDGE = SPAN / 2 - 9;
/** Minimum separation that keeps the waypoint and zone labels apart. */
const GAP = 22;

interface Mark {
  el: HTMLElement;
  deg: number;
}

export class Compass {
  readonly el: HTMLElement;
  private readonly marks: Mark[] = [];
  private readonly heading = h('div', 'sb-heading-read');
  private readonly waypointText = h('span', 'sb-compass-dist');
  private readonly waypoint = h('div', 'sb-compass-pin', icon(pinIcon()), this.waypointText);
  private readonly zoneText = h('span', 'sb-compass-dist');
  private readonly zone = h('div', 'sb-compass-zone', icon(stormIcon()), this.zoneText);

  constructor() {
    for (let deg = 0; deg < 360; deg += 15) {
      const label = deg % 45 === 0 ? cardinal(deg) : String(deg);
      const kind = deg % 90 === 0 ? 'is-major' : deg % 45 === 0 ? 'is-mid' : 'is-minor';
      this.marks.push({ el: h('span', `sb-compass-mark ${kind}`, label), deg });
    }
    const strip = h('div', 'sb-compass-strip', ...this.marks.map((m) => m.el), this.zone, this.waypoint);
    this.el = h('div', 'sb-compass', strip, this.heading);
  }

  private place(el: HTMLElement, delta: number): void {
    setStyle(el, 'left', `${(50 + (delta / SPAN) * 100).toFixed(2)}%`);
  }

  update(f: Frame): void {
    const view = f.ctx.viewYaw;
    const heading = headingDeg(view);
    for (const m of this.marks) {
      const delta = ((((m.deg - heading) % 360) + 540) % 360) - 180;
      const visible = Math.abs(delta) <= SPAN / 2 - 4;
      show(m.el, visible);
      if (visible) this.place(m.el, delta);
    }
    setText(this.heading, `${cardinal(heading)} ${String(Math.round(heading) % 360).padStart(3, '0')}°`);

    const from = f.viewer.pos;
    const wp = f.ctx.waypoint;
    let pinAt: number | null = null;
    show(this.waypoint, !!wp);
    if (wp) {
      const delta = (relativeAngle(view, from, wp) * 180) / Math.PI;
      pinAt = clamp(delta, -EDGE, EDGE);
      this.place(this.waypoint, pinAt);
      setClass(this.waypoint, 'is-edge', Math.abs(delta) > EDGE);
      setText(this.waypointText, `${Math.round(distXZ(from, wp))} m`);
    }

    // Bearing to the circle that matters: the current one when outside it, else the next.
    const storm = f.sim.storm;
    let target: { distance: number; yaw: number } | null = null;
    if (storm && storm.state.stage !== 'closed') {
      const current = storm.directionToSafety(from.x, from.z);
      if (current && !current.inside) target = current;
      else if (storm.state.next) {
        const next = directionToCircle(storm.state.next, from.x, from.z);
        if (!next.inside) target = next;
      }
    }
    show(this.zone, !!target);
    if (target) {
      const delta = (wrapAngle(view - target.yaw) * 180) / Math.PI;
      let at = clamp(delta, -EDGE, EDGE);
      if (pinAt !== null && Math.abs(at - pinAt) < GAP) {
        const side = at >= pinAt ? 1 : -1;
        at = Math.abs(pinAt + side * GAP) <= EDGE ? pinAt + side * GAP : pinAt - side * GAP;
      }
      this.place(this.zone, at);
      setClass(this.zone, 'is-edge', Math.abs(delta) > EDGE);
      setText(this.zoneText, `${Math.round(target.distance)} m`);
    }
  }
}
