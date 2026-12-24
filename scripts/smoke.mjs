/**
 * Browser smoke test of the production build, with external network blocked:
 * every mode in both rulesets, drop and landing, pause and restart, the menus
 * on a controller, and a compact and a wide desktop size.
 *
 *   npm run smoke            (writes artifacts/smoke/)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { KeyboardMouse } from './lib/drive.mjs';
import { ARTIFACTS, BTN, clickButton, openGame, pad, screenshot, sleep, snapshot, startServer, until } from './lib/harness.mjs';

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
