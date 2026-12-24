/** Developer overlays: performance numbers and the spectated bot's thinking. */
import { dist } from '../../shared/math';
import { h, setText, show } from '../dom';
import type { Frame } from './frame';

export class PerfPanel {
  readonly el = h('pre', { class: 'sb-perf', attrs: { 'aria-label': 'Performance' } });
  private nextAt = 0;

  constructor() {
    show(this.el, false);
  }

  update(f: Frame): void {
    const p = f.ctx.perf;
    show(this.el, !!p);
    if (!p || f.time < this.nextAt) return;
    this.nextAt = f.time + 0.25;
    const tris = p.render.triangles >= 10_000 ? `${Math.round(p.render.triangles / 1000)}k` : String(p.render.triangles);
    setText(
      this.el,
      [
        `${p.fps.toFixed(0)} fps   frame ${p.frameMs.toFixed(1)} ms  p95 ${p.frameP95.toFixed(1)}`,
        `sim ${p.simMs.toFixed(2)} ms   bots ${p.botMs.toFixed(2)} ms`,
        `paths ${p.pathMs.toFixed(2)} ms   queries ${p.pathQueries}`,
        `bots ${p.bots}   alive ${p.alive}`,
        `draw calls ${p.render.drawCalls}   triangles ${tris}`,
      ].join('\n'),
    );
  }
}

export class BotPanel {
  readonly el = h('pre', { class: 'sb-botdebug', attrs: { 'aria-label': 'Bot debug' } });
  private nextAt = 0;

  constructor() {
    show(this.el, false);
  }

  update(f: Frame): void {
    const b = f.ctx.botDebug;
    show(this.el, !!b);
    if (!b || f.time < this.nextAt) return;
    this.nextAt = f.time + 0.2;
    let route = 0;
    for (let i = 1; i < b.path.length; i++) route += dist(b.path[i - 1]!, b.path[i]!);
    const threats = b.threats.slice(0, 4).map((t) => {
      const who = t.actorId === null ? 'sound' : (f.sim.actors[t.actorId]?.name ?? `#${t.actorId}`);
      const state = t.visible ? 'seen' : `${t.age.toFixed(1)} s ago, ±${Math.round(t.uncertainty)} m`;
      return `  ${who}: ${state}`;
    });
    setText(
      this.el,
      [
        `bot    ${f.viewer.name}`,
        `goal   ${b.goal}`,
        `why    ${b.reason}`,
        `route  ${b.path.length} points, ${Math.round(route)} m`,
        `threats ${b.threats.length}`,
        ...threats,
      ].join('\n'),
    );
  }
}
