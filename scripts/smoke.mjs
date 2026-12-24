/**
 * Browser smoke test of the production build, with external network blocked:
 * every mode in both rulesets, drop and landing, pause and restart, a match
 * started from a controller, a lost and restored graphics context, the
 * settings screen at a compact and a wide desktop size, a browser without
 * WebGL 2, touch controls on an emulated phone, and no shader compiled during
 * play.
 *
 *   npm run smoke            (writes artifacts/smoke/)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KeyboardMouse } from './lib/drive.mjs';
import { ARTIFACTS, BTN, clickButton, frames, lateShaders, openGame, pad, screenshot, sleep, snapshot, startServer, until } from './lib/harness.mjs';

const results = [];
async function step(name, fn) {
  const t = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, seconds: (Date.now() - t) / 1000, detail });
    console.log(`PASS ${name}${detail ? ` (${detail})` : ''}`);
  } catch (err) {
    results.push({ name, ok: false, seconds: (Date.now() - t) / 1000, error: String(err.message ?? err) });
    console.log(`FAIL ${name}: ${err.message ?? err}`);
  }
}

const server = await startServer();
let game;
try {
  game = await openGame(server.url);
  const { page } = game;
  await step('home screen renders', async () => {
    await screenshot(page, 'home');
  });

  for (const ruleset of ['build', 'zero']) {
    await step(`solo ${ruleset}: launch, exit the drop ship and land`, async () => {
      await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
      await clickButton(page, 'Play');
      await until(page, (s) => s.state === 'playing' && s.me?.move === 'transport', { label: 'transport' });
      await screenshot(page, `solo-${ruleset}-ship`);
      // The exit opens a few seconds into the flight.
      await sleep(1500);
      for (let i = 0; i < 40 && (await snapshot(page)).me.move === 'transport'; i++) {
        await page.keyboard.press('Space');
        await sleep(400);
      }
      const s = await until(page, (s) => ['ground', 'swim', 'slide'].includes(s.me.move) || !s.me.alive, { timeout: 240_000, every: 500, label: 'landing' });
      await screenshot(page, `solo-${ruleset}-landed`);
      if (!s.me.alive) throw new Error('eliminated before landing');
      return `landed at y=${s.me.pos.y.toFixed(1)}, health ${s.me.health}, ${s.alive} alive`;
    });

    await step(`solo ${ruleset}: restart twice from the pause menu`, async () => {
      for (let i = 0; i < 2; i++) {
        const before = await snapshot(page);
        await page.keyboard.press('Escape');
        await until(page, (s) => s.screen === 'pause', { label: 'pause menu' });
        await clickButton(page, 'New match');
        await until(page, (s) => s.state === 'playing' && s.time < Math.max(2, before.time) && s.seed !== before.seed, { label: 'fresh match' });
      }
      await page.keyboard.press('Escape');
      await until(page, (s) => s.screen === 'pause', { label: 'pause menu' });
      await clickButton(page, 'Quit to menu');
      await until(page, (s) => s.screen === 'home' && s.mode === null, { label: 'home' });
    });

    await step(`practice ${ruleset}: course loads with its objectives`, async () => {
      await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
      await clickButton(page, 'Practice');
      await until(page, (s) => s.screen === 'practice', { label: 'practice menu' });
      await screenshot(page, 'practice-menu');
      await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
      await clickButton(page, 'Practice course');
      const s = await until(page, (s) => s.state === 'playing' && s.mode === 'practice' && s.ruleset === ruleset, { label: 'practice' });
      await screenshot(page, `practice-${ruleset}`);
      // Walk to the rack beside the start pad and take the long rifle.
      const d = new KeyboardMouse(page);
      await d.nudgeTo({ x: -80.2, z: -2 }, 0.9);
      await d.press('KeyE', 150);
      await until(page, (s) => s.me.inventory.slots.some((i) => i?.id === 'longrifle'), { timeout: 10_000, label: 'the long rifle picked up' });
      await page.keyboard.press('Escape');
      await until(page, (s) => s.screen === 'pause', { label: 'pause' });
      await clickButton(page, 'Quit to menu');
      return `${s.hud.objectives.length} objectives, long rifle picked up`;
    });

    await step(`drill ${ruleset}: duel starts, stats shown`, async () => {
      await clickButton(page, 'Practice');
      await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
      await clickButton(page, 'duel');
      const s = await until(page, (s) => s.state === 'playing' && s.mode === 'drill', { label: 'drill' });
      await sleep(3000);
      await screenshot(page, `drill-${ruleset}`);
      await page.keyboard.press('Escape');
      await until(page, (s) => s.screen === 'pause', { label: 'pause' });
      await clickButton(page, 'Quit to menu');
      return `seed ${s.seed}`;
    });
  }

  await step('controller: navigate menus and start a match without a mouse', async () => {
    await pad.connect(page);
    await sleep(300);
    await pad.tap(page, BTN.down);
    await sleep(200);
    await pad.tap(page, BTN.up);
    await sleep(200);
    await pad.tap(page, BTN.cross);
    const s = await until(page, (s) => s.state === 'playing', { label: 'match from pad' });
    await screenshot(page, 'pad-match');
    await pad.tap(page, BTN.options);
    await until(page, (s) => s.screen === 'pause', { label: 'pause from pad' });
    await pad.disconnect(page);
    await pad.connect(page);
    await sleep(300);
    await pad.tap(page, BTN.options);
    await until(page, (s) => s.state === 'playing', { label: 'resume from pad' });
    return `mode ${s.mode}`;
  });
  await pad.disconnect(page);
  await sleep(300);

  await step('losing the controller pauses the game', async () => {
    await pad.connect(page);
    await sleep(300);
    await pad.tap(page, BTN.r3);
    await sleep(200);
    await pad.disconnect(page);
    await until(page, (s) => s.screen === 'pause', { label: 'pause on disconnect' });
    const t = (await snapshot(page)).time;
    await sleep(1500);
    const after = (await snapshot(page)).time;
    if (after !== t) throw new Error(`simulation ran while paused: ${t} -> ${after}`);
  });

  await step('a lost graphics context pauses, recovers when restored, and nothing compiled during play', async () => {
    // In a practice course: nothing has shown a build preview since this context was
    // made, so the preview would compile in play if the restore had not compiled it.
    await clickButton(page, 'Quit to menu');
    await page.locator('button[data-ruleset="build"]:visible').click();
    await clickButton(page, 'Practice');
    await until(page, (s) => s.screen === 'practice', { label: 'practice menu' });
    await page.locator('button[data-ruleset="build"]:visible').click();
    await clickButton(page, 'Practice course');
    await until(page, (s) => s.state === 'playing' && s.mode === 'practice', { label: 'practice' });
    await page.evaluate(() => {
      window.__lose = document.getElementById('game').getContext('webgl2').getExtension('WEBGL_lose_context');
      window.__lose.loseContext();
    });
    await until(page, (s) => s.screen === 'pause', { label: 'pause on context loss' });
    await page.evaluate(() => window.__lose.restoreContext());
    await sleep(2000);
    await clickButton(page, 'Unlimited materials');
    await clickButton(page, 'Resume');
    const s = await until(page, (s) => s.state === 'playing', { label: 'resume after restore' });
    await until(page, (x) => x.time > s.time + 0.5 && x.perf.render.drawCalls > 0, { timeout: 60_000, label: 'drawing again' });
    // A build preview, a placed wall and a shot, all first seen since the restore.
    const d = new KeyboardMouse(page);
    await d.buildToggle();
    await d.wall();
    await until(page, (x) => x.pieces.length > s.pieces.length, { timeout: 30_000, label: 'a wall built' });
    await d.buildToggle();
    await d.click('left');
    await frames(page);
    await screenshot(page, 'context-restored');
    // Counted since the page loaded: every mode above, and this course.
    const late = await lateShaders(page);
    if (late) throw new Error(`${late} shaders compiled during play`);
  });

  for (const [width, height] of [[1024, 640], [1920, 1080]]) {
    await step(`settings screen at ${width}x${height}`, async () => {
      await page.setViewportSize({ width, height });
      await page.reload();
      await until(page, (s) => s.screen === 'home', { timeout: 120_000, label: 'home' });
      await clickButton(page, 'Settings');
      await until(page, (s) => s.screen === 'settings', { label: 'settings' });
      await screenshot(page, `settings-${width}x${height}`);
      await page.keyboard.press('Escape');
      await until(page, (s) => s.screen === 'home', { label: 'back home' });
    });
  }

  await step('without WebGL 2 the game says why and offers a way back', async () => {
    const noWebGL2 = () => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
        return type === 'webgl2' ? null : real.call(this, type, ...rest);
      };
    };
    const blank = await openGame(server.url, { init: noWebGL2, screen: 'error' });
    try {
      const shown = await blank.page.locator('button:visible').allInnerTexts();
      if (!(await blank.page.locator('text=WebGL 2').first().isVisible())) throw new Error('the reason is not shown');
      if (!shown.length) throw new Error('no recovery action');
      // The keyboard reaches the way back as well.
      await Promise.all([blank.page.waitForEvent('load', { timeout: 30_000 }), blank.page.keyboard.press('Enter')]);
      await blank.page.waitForFunction(() => window.__skybreak?.snapshot().screen === 'error', null, { timeout: 60_000 });
      // The failure itself is logged on purpose; nothing may be thrown or fetched from outside.
      const wrong = [...blank.errors.filter((e) => e.startsWith('pageerror')), ...blank.external];
      if (wrong.length) throw new Error(wrong.slice(0, 3).join(' | '));
      return `error screen with ${shown.join(', ')}; Enter reloads`;
    } finally {
      await blank.close();
    }
  });

  await step('touch, emulating a phone held sideways: look, walk, jump, switch item, build', async () => {
    const phone = await openGame(server.url, { width: 844, height: 390, touch: true });
    const { page } = phone;
    try {
      const button = (text) => page.locator('button:visible', { hasText: text }).first();
      await button('Practice').tap();
      await until(page, (s) => s.screen === 'practice', { label: 'practice menu' });
      await page.locator('button[data-ruleset="build"]:visible').tap();
      await button('Practice course').tap();
      const start = await until(page, (s) => s.state === 'playing' && s.mode === 'practice', { timeout: 120_000, label: 'practice' });

      // One finger at a time, held for long enough that the game sees it.
      const cdp = await page.context().newCDPSession(page);
      const finger = async (type, x, y) => {
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x === undefined ? [] : [{ x, y }] });
        await frames(page);
      };
      const middle = async (selector) => {
        const box = await page.locator(selector).boundingBox();
        if (!box) throw new Error(`${selector} is not on screen`);
        return { x: box.x + box.width / 2, y: box.y + box.height / 2, width: box.width };
      };
      const tap = async (selector) => {
        const m = await middle(selector);
        await finger('touchStart', m.x, m.y);
        await finger('touchEnd');
      };

      await finger('touchStart', 500, 130);
      await finger('touchMove', 620, 130);
      await finger('touchEnd');
      await until(page, (s) => Math.abs(s.look.yaw - start.look.yaw) > 0.1, { label: 'a drag turning the camera' });

      // The layout editor has copies of these buttons: take the ones over the match.
      const stick = await middle('.sb-touch > .sb-touch-stick');
      await finger('touchStart', stick.x, stick.y);
      await finger('touchMove', stick.x, stick.y - stick.width * 0.35);
      const walked = await until(page, (s) => Math.hypot(s.me.pos.x - start.me.pos.x, s.me.pos.z - start.me.pos.z) > 1.5, { label: 'walking with the stick' });
      await finger('touchEnd');
      await until(page, (s) => s.me.move === 'ground' && Math.hypot(s.me.vel.x, s.me.vel.z) < 0.1, { label: 'standing still' });

      // A jump can be over before the next poll, so the page watches every frame for it.
      await page.evaluate(() => {
        const watch = () => {
          if (window.__skybreak.snapshot().me.move === 'air') window.__jumped = true;
          else requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      });
      await tap('.sb-touch > .sb-touch-jump');
      await page.waitForFunction(() => window.__jumped, null, { timeout: 30_000 });
      await until(page, (s) => s.me.move === 'ground', { label: 'landing' });

      await tap('[data-slot="slot2"]');
      await until(page, (s) => s.me.inventory.active === 1, { label: 'the second hotbar slot' });

      await tap('.sb-touch > .sb-touch-pause');
      await until(page, (s) => s.screen === 'pause', { label: 'pause by touch' });
      await button('Unlimited materials').tap();
      await button('Resume').tap();
      await until(page, (s) => s.state === 'playing', { label: 'resume by touch' });
      await tap('.sb-touch > .sb-touch-buildToggle');
      await until(page, (s) => s.me.mode === 'build', { label: 'build mode' });
      // Lifting off a piece button places it; after turning, Place puts down another.
      let pieces = (await snapshot(page)).pieces.length;
      await tap('.sb-touch > .sb-touch-wall');
      await until(page, (s) => s.pieces.length > pieces, { label: 'a wall placed by its button' });
      await finger('touchStart', 520, 130);
      await finger('touchMove', 800, 130);
      await finger('touchEnd');
      pieces = (await snapshot(page)).pieces.length;
      await tap('.sb-touch > .sb-touch-place');
      await until(page, (s) => s.pieces.length > pieces, { label: 'a second wall placed by Place' });
      await screenshot(page, 'touch-build');

      const late = await lateShaders(page);
      if (late) throw new Error(`${late} shaders compiled during play`);
      if (phone.errors.length || phone.external.length) throw new Error([...phone.errors, ...phone.external].slice(0, 3).join(' | '));
      return `walked ${Math.hypot(walked.me.pos.x - start.me.pos.x, walked.me.pos.z - start.me.pos.z).toFixed(1)} m`;
    } finally {
      await phone.close();
    }
  });

  await step('no console errors and no external requests', async () => {
    if (game.errors.length) throw new Error(game.errors.slice(0, 5).join(' | '));
    if (game.external.length) throw new Error(`external requests: ${game.external.join(', ')}`);
  });
} finally {
  await game?.close();
  server.stop();
}

mkdirSync(ARTIFACTS, { recursive: true });
writeFileSync(join(ARTIFACTS, 'smoke.json'), JSON.stringify({ browser: 'headless Chromium (software WebGL)', results }, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} steps passed. Screenshots in artifacts/smoke/.`);
process.exit(failed ? 1 : 0);
