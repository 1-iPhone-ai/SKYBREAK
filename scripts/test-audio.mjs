#!/usr/bin/env node
/**
 * Renders the real audio engine through an OfflineAudioContext in headless
 * Chromium and checks stereo placement, cover, distance, own-vs-enemy voicing,
 * mute and volumes, restarts and loops. Serves the source with Vite.
 *
 * Usage: node scripts/test-audio.mjs [--port 5204]
 */
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const flag = process.argv.indexOf('--port');
const port = flag > 0 ? Number(process.argv[flag + 1]) : 5204;
const origin = `http://127.0.0.1:${port}`;

/** Runs inside the page. */
async function scenarios() {
  const { createAudioEngine } = await import('/src/audio/engine.ts');
  const { CLIP_NAMES } = await import('/src/audio/clips.ts');
  const { defaultSettings } = await import('/src/app/settings.ts');
  const { World } = await import('/src/sim/world/world.ts');
  const { Terrain } = await import('/src/sim/world/terrain.ts');

  const RATE = 44100;
  const results = [];
  const check = (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail });
  const n = (v) => Number(v.toPrecision(3));

  const listener = (yaw = 0) => ({ pos: { x: 0, y: 1.6, z: 0 }, yaw, actorId: 0 });
  const step = (x, z = 0, actor = 1) => ({ type: 'footstep', actor, pos: { x, y: 0, z }, surface: 'gravel', kind: 'run' });
  const shot = (x, weapon = 'carbine') => ({ type: 'shot', actor: 1, pos: { x, y: 1.4, z: 0 }, weapon, tracers: [], blocked: false });
  const siren = (x) => ({ type: 'towerWarning', pos: { x, y: 1, z: 0 }, tower: 0, direction: 0, by: 1 });

  /** Renders `seconds` of whatever `play` triggers and returns a measuring function. */
  async function render(seconds, play, settings = defaultSettings()) {
    const context = new OfflineAudioContext(2, Math.ceil(RATE * seconds), RATE);
    const audio = createAudioEngine(settings, { context });
    const { missing } = await audio.load();
    if (missing.length) throw new Error(`missing clips: ${missing.join(', ')}`);
    play(audio, context);
    const buffer = await context.startRendering();
    const L = buffer.getChannelData(0);
    const R = buffer.getChannelData(1);
    return (from = 0, to = seconds) => {
      let l = 0;
      let r = 0;
      let peak = 0;
      let mono = 0;
      let change = 0;
      const end = Math.min(L.length, Math.floor(to * RATE));
      for (let i = Math.floor(from * RATE); i < end; i++) {
        l += L[i] * L[i];
        r += R[i] * R[i];
        peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
        const m = L[i] + R[i];
        mono += m * m;
        change += (m - (i ? L[i - 1] + R[i - 1] : 0)) ** 2;
      }
      // "brightness": share of fast sample-to-sample change, a stand-in for treble.
      return { l, r, energy: l + r, peak, brightness: mono ? change / mono : 0 };
    };
  }
  const hear = async (events, { yaw = 0, sim = null, settings, seconds = 1 } = {}) =>
    (await render(seconds, (audio) => audio.handle(events, listener(yaw), sim), settings))();

  const probe = createAudioEngine(defaultSettings(), { context: new OfflineAudioContext(2, 128, RATE) });
  const loaded = await probe.load();
  check('every clip decodes', loaded.missing.length === 0 && probe.status().loaded === CLIP_NAMES.length, {
    loaded: probe.status().loaded,
    missing: loaded.missing,
  });

  const right = await hear([step(4)]);
  check('enemy step on the right is louder on the right', right.peak > 0.01 && right.r > right.l * 4, { peak: n(right.peak), RtoL: n(right.r / right.l) });
  const turned = await hear([step(4)], { yaw: Math.PI });
  check('after turning 180 degrees it is louder on the left', turned.l > turned.r * 4, { LtoR: n(turned.l / turned.r) });
  const facing = await hear([step(4)], { yaw: -Math.PI / 2 });
  check('facing it centres it', Math.abs(facing.l - facing.r) < 0.02 * facing.energy, { LtoR: n(facing.l / facing.r) });
  const behind = await hear([step(4)], { yaw: Math.PI / 2 });
  check('from behind it is centred and duller', Math.abs(behind.l - behind.r) < 0.02 * behind.energy && behind.brightness < facing.brightness * 0.8, {
    brightnessVsFacing: n(behind.brightness / facing.brightness),
  });

  const world = new World(new Terrain(32, 1, () => 0, () => 'grass'), -5);
  world.add({ shape: 'box', x: 2, z: 0, y0: 0, y1: 4, hx: 0.2, hz: 3, surface: 'stone', visual: 'stone' });
  const covered = await hear([step(4)], { sim: { world, actors: [] } });
  check('a wall in between muffles and quiets it', covered.peak > 0 && covered.energy < right.energy * 0.35 && covered.brightness < right.brightness * 0.5, {
    energyVsOpen: n(covered.energy / right.energy),
    brightnessVsOpen: n(covered.brightness / right.brightness),
  });

  const [near, mid, far, beyond] = await Promise.all([3, 10, 18, 25].map((d) => hear([step(d)])));
  check('quieter with distance, silent beyond the run range (22 m)', near.energy > mid.energy && mid.energy > far.energy && far.peak > 0 && beyond.peak === 0, {
    energyAt3_10_18_25m: [near, mid, far, beyond].map((m) => n(m.energy)),
  });

  const own = await hear([step(0.3, 0, 0)]);
  const enemy = await hear([step(3)]);
  check('own step is centred, quieter and duller than an enemy step', Math.abs(own.l - own.r) < 0.01 * own.energy && own.energy < enemy.energy * 0.5 && own.brightness < enemy.brightness, {
    energyVsEnemy: n(own.energy / enemy.energy),
    brightnessVsEnemy: n(own.brightness / enemy.brightness),
  });

  const everything = [step(4), shot(6), siren(-20), { type: 'stormPhase', stage: 'warn', cycle: 1 }, { type: 'reload', actor: 0, pos: { x: 0, y: 0, z: 0 }, weapon: 'carbine', done: false }];
  const loud = await hear(everything);
  const muted = await render(1, (audio) => {
    audio.handle(everything, listener(), null);
    audio.ui('accept');
  }, { ...defaultSettings(), audioMute: true });
  check('mute renders silence', loud.peak > 0.05 && muted().peak === 0, { unmutedPeak: n(loud.peak), mutedPeak: muted().peak });

  const both = (settings) =>
    render(1, (audio, context) => {
      audio.handle([step(4)], listener(), null);
      context.suspend(0.5).then(() => {
        audio.ui('accept');
        context.resume();
      });
    }, settings);
  const fxOff = await both({ ...defaultSettings(), effectsVolume: 0 });
  const uiOff = await both({ ...defaultSettings(), uiVolume: 0 });
  check('effects and interface levels are separate', fxOff(0, 0.5).peak === 0 && fxOff(0.5, 1).peak > 0.01 && uiOff(0, 0.5).peak > 0.01 && uiOff(0.5, 1).peak === 0, {
    effectsOff: [n(fxOff(0, 0.5).peak), n(fxOff(0.5, 1).peak)],
    interfaceOff: [n(uiOff(0, 0.5).peak), n(uiOff(0.5, 1).peak)],
  });

  const live = await render(1.4, (audio, context) => {
    audio.handle([siren(10)], listener(), null);
    context.suspend(0.5).then(() => {
      audio.applySettings({ ...defaultSettings(), audioMute: true });
      context.resume();
    });
  });
  check('muting during a sound silences it', live(0, 0.5).peak > 0.05 && live(0.7, 1.4).peak < 1e-4, { before: n(live(0, 0.5).peak), after: n(live(0.7, 1.4).peak) });

  const twice = await render(1, (audio) => {
    audio.handle([step(4), step(4)], listener(), null);
    audio.handle([step(4)], listener(), null);
  });
  check('a repeated event is not doubled', Math.abs(twice().energy / right.energy - 1) < 0.02, { energyVsSingle: n(twice().energy / right.energy) });

  const stopped = await render(1, (audio) => {
    audio.handle([step(4), shot(6), siren(-20)], listener(), null);
    audio.stopAll();
  });
  // Both measured from 0.5 s: the output limiter needs a moment after start-up.
  const atHalf = (play) =>
    render(1, (audio, context) => {
      context.suspend(0.5).then(() => {
        play(audio);
        context.resume();
      });
    });
  const restarted = await atHalf((audio) => {
    audio.handle([step(4)], listener(), null);
    audio.stopAll();
    audio.handle([step(4)], listener(), null);
  });
  // The reference plays the same second variant, on its own once the first has ended.
  const later = await render(1, (audio, context) => {
    audio.handle([step(4)], listener(), null);
    context.suspend(0.5).then(() => {
      audio.handle([step(4)], listener(), null);
      context.resume();
    });
  });
  const ratio = restarted(0.5, 1).energy / later(0.5, 1).energy;
  check('after stopAll nothing lingers and a restart plays once', stopped().peak === 0 && Math.abs(ratio - 1) < 0.02, {
    stoppedPeak: stopped().peak,
    restartVsSingle: n(ratio),
  });

  const use = { type: 'useStart', actor: 0, pos: { x: 0, y: 0, z: 0 }, item: 'mend' };
  const hum = await render(3, (audio, context) => {
    audio.handle([use], listener(), null);
    context.suspend(1.5).then(() => {
      audio.handle([{ ...use, type: 'useCancel', reason: 'moved' }], listener(), null);
      context.resume();
    });
  });
  check('the heal loop runs until the use is cancelled', hum(1.1, 1.5).peak > 0.02 && hum(1.8, 3).peak < 1e-4, {
    whileUsing: n(hum(1.1, 1.5).peak),
    afterCancel: n(hum(1.8, 3).peak),
  });

  const panned = await render(2.4, (audio, context) => {
    audio.handle([siren(30)], listener(), null);
    context.suspend(1).then(() => {
      audio.handle([], listener(Math.PI), null);
      context.resume();
    });
  });
  check('a long sound follows the listener turning', panned(0.3, 1).r > panned(0.3, 1).l * 4 && panned(1.3, 2.3).l > panned(1.3, 2.3).r * 4, {
    before_RtoL: n(panned(0.3, 1).r / panned(0.3, 1).l),
    after_LtoR: n(panned(1.3, 2.3).l / panned(1.3, 2.3).r),
  });

  const [at60, at120, rifle120, siren200] = await Promise.all([hear([shot(60)]), hear([shot(120)]), hear([shot(120, 'longrifle')]), hear([siren(-200)], { seconds: 2 })]);
  check('gunfire and the tower siren carry their hearing ranges', at60.peak > 0.001 && at120.peak === 0 && rifle120.peak > 0.001 && siren200.peak > 0.001 && siren200.l > siren200.r * 4, {
    carbine60m: n(at60.peak),
    carbine120m: at120.peak,
    longrifle120m: n(rifle120.peak),
    siren200mLeft: n(siren200.peak),
  });

  const burst = await hear([
    ...Array.from({ length: 30 }, (_, i) => ({ ...shot(3 + i * 0.2), actor: i + 1 })),
    ...Array.from({ length: 30 }, (_, i) => step(2 + i * 0.1, 1, i + 1)),
  ]);
  check('a burst of sixty sounds stays under full scale', burst.peak > 0.2 && burst.peak <= 1, { peak: n(burst.peak) });

  return results;
}

/** The game's own path: clips load before any gesture, then a click unlocks a real context. */
async function liveScenario(page) {
  await page.evaluate(async () => {
    const { createAudioEngine } = await import('/src/audio/engine.ts');
    const { defaultSettings } = await import('/src/app/settings.ts');
    const audio = createAudioEngine(defaultSettings());
    const { missing } = await audio.load();
    const before = audio.status().context;
    const step = { type: 'footstep', actor: 1, pos: { x: 4, y: 0, z: 0 }, surface: 'stone', kind: 'run' };
    const button = document.body.appendChild(document.createElement('button'));
    button.textContent = 'sound';
    button.onclick = () => {
      audio.unlock();
      audio.unlock();
      audio.ui('accept');
      audio.handle([step], { pos: { x: 0, y: 1.6, z: 0 }, yaw: 0, actorId: 0 }, null);
      window.live.clicked = audio.status();
    };
    window.live = { audio, missing, before };
  });
  await page.click('button');
  await page.waitForTimeout(900);
  const live = await page.evaluate(() => {
    // Any later call prunes finished voices.
    window.live.audio.handle([], { pos: { x: 0, y: 0, z: 0 }, yaw: 0, actorId: 0 }, null);
    const { missing, before, clicked, audio } = window.live;
    const later = audio.status();
    audio.dispose();
    return { missing: missing.length, before, clicked, later };
  });
  return {
    name: 'loads before any gesture, then plays through a real context after a click',
    ok: live.missing === 0 && live.before === 'none' && live.clicked.context === 'running' && live.clicked.voices === 2 && live.later.voices === 0,
    detail: { before: live.before, onClick: [live.clicked.context, live.clicked.voices], after900ms: live.later.voices },
  };
}

const root = fileURLToPath(new URL('..', import.meta.url));
const server = await createServer({
  root,
  configFile: false,
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { host: '127.0.0.1', port, strictPort: true, hmr: false, watch: null },
});
let browser;
let failed = true;
try {
  await server.listen();
  browser = await chromium.launch({ args: ['--autoplay-policy=user-gesture-required'] });
  const page = await browser.newPage();
  const external = [];
  const errors = [];
  page.on('request', (r) => !r.url().startsWith(origin) && !r.url().startsWith('data:') && external.push(r.url()));
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => (m.type() === 'error' || m.type() === 'warning') && errors.push(m.text()));
  await page.route(`${origin}/__audio_test__`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><title>audio test</title>' }),
  );
  await page.goto(`${origin}/__audio_test__`);
  const results = await page.evaluate(scenarios);
  results.push(await liveScenario(page));
  results.push({ name: 'no requests leave this machine', ok: external.length === 0, detail: { external } });
  results.push({ name: 'no page errors or warnings', ok: errors.length === 0, detail: { errors } });
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  ${JSON.stringify(r.detail)}`);
  const failures = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failures}/${results.length} checks passed. Not auditioned by human ears.`);
  failed = failures > 0;
} finally {
  await browser?.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
