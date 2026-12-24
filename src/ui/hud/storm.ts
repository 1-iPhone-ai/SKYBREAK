/** Storm phase, countdown, damage rate and the way back to safety. */
import { directionToCircle } from '../../sim/match/storm';
import { wrapAngle } from '../../shared/math';
import { h, icon, setClass, setStyle, setText, show } from '../dom';
import { arrowIcon, stormIcon, warnIcon } from '../icons';
import { formatClock, formatDps, stormSummary } from '../logic';
import type { Frame } from './frame';

export class StormPanel {
  /** Panel under the minimap. */
  readonly el: HTMLElement;
  /** Central warning while the viewer is taking storm damage. */
  readonly warning: HTMLElement;
  private readonly title = h('span', 'sb-storm-title');
  private readonly label = h('span', 'sb-storm-label');
  private readonly time = h('b', 'sb-storm-time');
  private readonly dps = h('span', 'sb-storm-dps');
  private readonly arrow = h('span', 'sb-arrow', icon(arrowIcon()));
  private readonly where = h('span', 'sb-storm-where');
  private readonly direction: HTMLElement;
  private readonly warnArrow = h('span', 'sb-arrow', icon(arrowIcon()));
  private readonly warnText = h('span', 'sb-outside-text');
  private readonly warnSub = h('span', 'sb-outside-sub');

  constructor() {
    this.direction = h('div', 'sb-storm-dir', this.arrow, this.where);
    this.el = h(
      'div',
      { class: 'sb-storm', attrs: { 'aria-label': 'Storm' } },
      h('div', 'sb-storm-head', icon(stormIcon()), this.title),
      h('div', 'sb-storm-timer', this.label, this.time),
      this.dps,
      this.direction,
    );
    this.warning = h(
      'div',
      { class: 'sb-outside', attrs: { role: 'alert' } },
      icon(warnIcon(), 'sb-outside-icon'),
      h('div', 'sb-outside-body', this.warnText, this.warnSub),
      this.warnArrow,
    );
    show(this.warning, false);
  }

  update(f: Frame): void {
    const storm = f.sim.storm;
    show(this.el, !!storm);
    if (!storm) {
      show(this.warning, false);
      return;
    }
    const st = storm.state;
    const a = f.viewer;
    const summary = stormSummary(st);
    setText(this.title, summary.title);
    setText(this.label, summary.timerLabel);
    setText(this.time, summary.time === null ? '—' : formatClock(summary.time));
    setClass(this.el, 'is-moving', st.stage === 'close' || st.stage === 'final' || st.stage === 'closed');
    setClass(this.el, 'is-soon', st.stage === 'warn' && st.timeLeft <= 10);
    show(this.dps, st.dps > 0);
    setText(this.dps, `${formatDps(st.dps)} outside the zone`);

    const travelling = a.move === 'transport';
    const current = storm.directionToSafety(a.pos.x, a.pos.z);
    const next = st.next ? directionToCircle(st.next, a.pos.x, a.pos.z) : null;
    const outside = !travelling && storm.isOutside(a.pos.x, a.pos.z);
    let target: { distance: number; yaw: number } | null = null;
    let text = '';
    if (st.stage === 'closed') text = 'No safe ground left';
    else if (outside && current) {
      target = current;
      text = `Safe zone ${Math.round(current.distance)}\u00a0m`;
    } else if (next && !next.inside) {
      target = next;
      text = `Next zone ${Math.round(next.distance)}\u00a0m`;
    } else text = next ? 'Inside the next zone' : 'Inside the safe zone';
    setText(this.where, text);
    show(this.arrow, !!target);
    if (target) setStyle(this.arrow, 'transform', `rotate(${wrapAngle(f.ctx.viewYaw - target.yaw).toFixed(3)}rad)`);
    setClass(this.direction, 'is-outside', outside);

    // Shown over the map and inventory too.
    const damaging = outside && a.alive && (st.dps > 0 || st.stage === 'closed');
    show(this.warning, damaging);
    if (!damaging) return;
    setText(this.warnText, st.stage === 'closed' ? 'The storm has closed' : 'Outside the safe zone');
    const rate = formatDps(st.dps);
    setText(this.warnSub, current && st.stage !== 'closed' ? `${Math.round(current.distance)} m to safety · ${rate}` : rate);
    show(this.warnArrow, !!current);
    if (current) setStyle(this.warnArrow, 'transform', `rotate(${wrapAngle(f.ctx.viewYaw - current.yaw).toFixed(3)}rad)`);
  }
}
