/**
 * Frame and simulation timings in the browser for identical seeded matches at
 * each population step. Headless Chromium renders in software, so frame times
 * measure this machine's CPU, not a GPU; simulation and bot times are real CPU
 * costs. "Work" is the time spent inside the game's own frame callback:
 * simulation, bots, HUD and draw submission, with rasterising outside it. At
 * low frame rates each frame runs up to five simulation ticks.
 *
 * Two seeded scenarios: `drop` is the opening of an ordinary match, `late` is a
 * crowded fight with walls up and both wind towers coming down.
 *
 *   npm run perf                       16, 32, 64 and 100 at 1920x1080, low quality
 *   npm run perf -- --width 1280 --height 720 --quality medium --seconds 30 --scenarios late
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { ARTIFACTS, clickButton, openGame, sleep, snapshot, startServer, until } from './lib/harness.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const width = Number(arg('width', 1920));
const height = Number(arg('height', 1080));
const quality = arg('quality', 'low');
const seconds = Number(arg('seconds', 30));
const seed = Number(arg('seed', 4242));
const populations = String(arg('populations', '16,32,64,100')).split(',').map(Number);
const scenarios = String(arg('scenarios', 'drop,late')).split(',');

const WORK_TIMER = `(() => {
  const raf = window.requestAnimationFrame.bind(window);
  window.__work = [];
  window.requestAnimationFrame = (cb) => raf((t) => { const s = performance.now(); cb(t); window.__work.push(performance.now() - s); });
})();`;

const server = await startServer();
const rows = [];
try {
  for (const { scenario, population } of scenarios.flatMap((scenario) => populations.map((population) => ({ scenario, population })))) {
    const query = `?seed=${seed}${scenario === 'late' ? '&bench=late' : ''}`;
    const game = await openGame(server.url, { width, height, settings: { quality, population, showPerf: true }, query, init: WORK_TIMER });
    const { page } = game;
    const version = game.browser.version();
    await clickButton(page, 'Play');
    await until(page, (s) => s.state === 'playing', { label: 'match' });
    await page.evaluate(() => (window.__work.length = 0));
    await sleep(seconds * 1000);
    const work = await page.evaluate(() => window.__work.slice().sort((a, b) => a - b));
    const workAt = (p) => Number((work[Math.min(work.length - 1, Math.floor(p * work.length))] ?? 0).toFixed(1));
    const s = await snapshot(page);
    rows.push({
      scenario,
      population,
      simSeconds: Number(s.time.toFixed(1)),
      alive: s.alive,
      pieces: s.pieces.length,
      towersDown: s.towers.filter((t) => t.phase === 'fallen').length,
      medianFrameMs: Number(s.perf.frameMs.toFixed(1)),
      p95FrameMs: Number(s.perf.frameP95.toFixed(1)),
      medianWorkMs: workAt(0.5),
      p95WorkMs: workAt(0.95),
      simMsPerTick: Number(s.perf.simMs.toFixed(2)),
      botMsPerTick: Number(s.perf.botMs.toFixed(2)),
      pathQueriesPerSecond: s.perf.pathQueries,
      drawCalls: s.perf.render.drawCalls,
      triangles: s.perf.render.triangles,
      errors: game.errors.length,
      browser: `headless Chromium ${version}`,
    });
    console.log(rows.at(-1));
    await game.close();
  }
} finally {
  server.stop();
}

const report = {
  environment: `${cpus()[0]?.model ?? 'unknown CPU'} x${cpus().length}, headless Chromium, software WebGL (SwiftShader)`,
  resolution: `${width}x${height}`,
  quality,
  seed,
  wallSeconds: seconds,
  rows,
};
mkdirSync(ARTIFACTS, { recursive: true });
writeFileSync(join(ARTIFACTS, 'perf-browser.json'), JSON.stringify(report, null, 2));
console.table(rows);
