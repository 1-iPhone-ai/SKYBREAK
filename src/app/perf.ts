/** Rolling frame and simulation timings for the developer panel and benchmarks. */
import type { ModeController } from '../modes/types';
import type { RenderStats } from '../render/types';
import type { PerfInfo } from '../ui/types';

class Ring {
  private readonly data: Float64Array;
  private i = 0;
  private n = 0;
  constructor(size: number) {
    this.data = new Float64Array(size);
  }
  clear(): void {
    this.i = 0;
    this.n = 0;
  }
  push(v: number): void {
    this.data[this.i] = v;
    this.i = (this.i + 1) % this.data.length;
    this.n = Math.min(this.n + 1, this.data.length);
  }
  mean(): number {
    let s = 0;
    for (let k = 0; k < this.n; k++) s += this.data[k]!;
    return this.n ? s / this.n : 0;
  }
  percentile(p: number): number {
    if (!this.n) return 0;
    const sorted = Array.from(this.data.subarray(0, this.n)).sort((a, b) => a - b);
    return sorted[Math.min(this.n - 1, Math.floor(p * this.n))]!;
  }
}

export class PerfMeter {
  private readonly frames = new Ring(600);
  private readonly sims = new Ring(600);
  private readonly bots = new Ring(600);

  /** A new match starts its own record: menu frames say nothing about it. */
  reset(): void {
    this.frames.clear();
    this.sims.clear();
    this.bots.clear();
  }

  frame(dtSeconds: number): void {
    this.frames.push(dtSeconds * 1000);
  }

  sim(simMs: number, botMs: number): void {
    this.sims.push(simMs);
    this.bots.push(botMs);
  }

  info(mode: ModeController, render: RenderStats): PerfInfo {
    const median = this.frames.percentile(0.5);
    const stats = mode.botStats();
    return {
      fps: median > 0 ? 1000 / median : 0,
      frameMs: median,
      frameP95: this.frames.percentile(0.95),
      simMs: this.sims.mean(),
      botMs: this.bots.mean(),
      pathMs: stats.pathMs,
      pathQueries: stats.pathQueries,
      bots: mode.sim.actors.filter((a) => a.isBot).length,
      alive: mode.sim.match.aliveCount,
      render,
    };
  }
}
