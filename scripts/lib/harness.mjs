/**
 * Shared browser-test harness: builds the game, serves the production build on
 * localhost, launches headless Chromium with every other host blocked, and
 * provides helpers for menus, snapshots and a simulated DualSense.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
export const ARTIFACTS = join(ROOT, 'artifacts');
export const PAD_ID = 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)';
export const BTN = { cross: 0, circle: 1, square: 2, triangle: 3, l1: 4, r1: 5, l2: 6, r2: 7, create: 8, options: 9, l3: 10, r3: 11, up: 12, down: 13, left: 14, right: 15 };

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`${cmd} ${args.join(' ')} failed:\n${out}`))));
  });
}

/** Builds (unless `build` is false) and serves dist/ with `vite preview`. */
export async function startServer({ port = 4179, build = true } = {}) {
  if (build) await run('npx', ['vite', 'build']);
  // --bypass-lock: a preview the developer already has open must not fail the run.
  const server = spawn('npx', ['vite', 'preview', '--port', String(port), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(url)).ok) return { url, stop: () => stopServer(server) };
    } catch {
      await sleep(100);
    }
  }
  stopServer(server);
  throw new Error('preview server did not start');
}

function stopServer(server) {
  try {
    process.kill(-server.pid); // the whole npx/vite process group
  } catch {
    server.kill();
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * A page on the game with external requests refused and errors recorded.
 * `settings` are merged into the stored settings before the game starts, and
 * `init` is an extra script run in the page before the game's own. `scale`
 * below 1 renders fewer pixels for the same layout. `screen` is the one to wait
 * for before returning, and `touch` emulates a phone's touch screen.
 */
export async function openGame(url, { width = 1280, height = 720, scale = 1, settings = { quality: 'low' }, query = '', init, screen = 'home', touch = false } = {}) {
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, hasTouch: touch, isMobile: touch });
  const external = [];
  await context.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1' || u.protocol === 'data:' || u.protocol === 'blob:') return route.continue();
    external.push(u.href);
    return route.abort();
  });
  await context.addInitScript(
    ({ settings, padId }) => {
      localStorage.setItem('skybreak.settings.v1', JSON.stringify({ version: 1, ...settings }));
      const pad = {
        id: padId,
        index: 0,
        mapping: 'standard',
        connected: false,
        timestamp: 0,
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
      };
      window.__pad = pad;
      navigator.getGamepads = () => (pad.connected ? [pad] : []);
      // Shader programs linked while a match is being played: each can stall a frame.
      window.__lateShaders = 0;
      const gl = WebGL2RenderingContext.prototype;
      const link = gl.linkProgram;
      gl.linkProgram = function (program) {
        if (window.__skybreak?.snapshot().state === 'playing') window.__lateShaders++;
        return link.call(this, program);
      };
    },
    { settings, padId: PAD_ID },
  );
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  await page.goto(url + query);
  await page.waitForFunction((screen) => window.__skybreak?.snapshot().screen === screen, screen, { timeout: 120_000 });
  return { browser, context, page, errors, external, close: () => browser.close() };
}

export const snapshot = (page) => page.evaluate(() => window.__skybreak.snapshot());
export const lateShaders = (page) => page.evaluate(() => window.__lateShaders);
/** Two animation frames: by then the game has read the latest input and drawn once. */
export const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

/** Waits until the snapshot satisfies `test` (a function of the snapshot, run in Node). */
export async function until(page, test, { timeout = 60_000, every = 100, label = 'condition' } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await snapshot(page);
    if (test(last)) return last;
    await sleep(every);
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify({ state: last?.state, time: last?.time, me: last?.me && { pos: last.me.pos, move: last.me.move, mode: last.me.mode } })}`);
}

export async function clickButton(page, text) {
  await page.locator('button:visible', { hasText: text }).first().click({ timeout: 10_000 });
}

export async function screenshot(page, name, dir = 'smoke') {
  mkdirSync(join(ARTIFACTS, dir), { recursive: true });
  const path = join(ARTIFACTS, dir, `${name}.png`);
  await page.screenshot({ path });
  return path;
}

// ------------------------------------------------------------ simulated pad

export const pad = {
  connect: (page) => page.evaluate(() => (window.__pad.connected = true)),
  disconnect: (page) => page.evaluate(() => (window.__pad.connected = false)),
  button: (page, index, value) =>
    page.evaluate(
      ([i, v]) => {
        window.__pad.buttons[i] = { pressed: v > 0.5, touched: v > 0, value: v };
        window.__pad.timestamp = performance.now();
      },
      [index, value ? 1 : 0],
    ),
  stick: (page, stick, x, y) =>
    page.evaluate(
      ([s, x, y]) => {
        const o = s === 'left' ? 0 : 2;
        window.__pad.axes[o] = x;
        window.__pad.axes[o + 1] = y;
        window.__pad.timestamp = performance.now();
      },
      [stick, x, y],
    ),
  async tap(page, index, ms = 80) {
    await pad.button(page, index, true);
    await sleep(ms);
    await pad.button(page, index, false);
  },
};
