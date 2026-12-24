/**
 * The screenshots the brief asks for, taken through normal play:
 * the same view of Splitwater Gorge before and after the mast comes down, and a
 * live duel against the drill bot in each ruleset.
 *
 *   npm run screenshots        (writes artifacts/screenshots/)
 */
import { buildIsland } from '../src/map/island.ts';
import { KeyboardMouse } from './lib/drive.mjs';
import { clickButton, openGame, screenshot, sleep, startServer, until } from './lib/harness.mjs';

const map = buildIsland();
const P = map.practice;
const tower = map.towers[P.breakTower];
/** A spot on the near bank that looks across the gorge along the fall line. */
const VIEW = { x: tower.base.x - 6, z: tower.base.z + 5 };
const BRACE = { x: tower.braces[1].collider.x, y: tower.base.y + 1.5, z: tower.braces[1].collider.z };
const EAST = -Math.PI / 2;

const server = await startServer();
let failures = 0;

async function withGame(label, fn) {
  const game = await openGame(server.url, { width: 1600, height: 900, settings: { quality: 'medium' } });
  try {
    await fn(game.page, new KeyboardMouse(game.page));
    if (game.errors.length) throw new Error(game.errors.join(' | '));
    console.log(`PASS ${label}`);
  } catch (err) {
    failures++;
    console.log(`FAIL ${label}: ${err.message}`);
  } finally {
    await game.close();
  }
}

const gorgeShot = async (page, d, name) => {
  await d.nudgeTo(VIEW, 0.5);
  await d.face(EAST, -0.12);
  await sleep(800);
  await screenshot(page, name, 'screenshots');
};

for (const ruleset of ['zero', 'build']) await withGame(`gorge before and after the collapse, ${ruleset}`, async (page, d) => {
  await clickButton(page, 'Practice');
  await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
  await clickButton(page, 'Practice course');
  await until(page, (s) => s.state === 'playing' && s.mode === 'practice' && s.ruleset === ruleset);
  await d.follow([{ x: -60, z: -16 }, { x: -34, z: -18 }]);
  await gorgeShot(page, d, `gorge-before-${ruleset}`);
  await d.follow([{ x: -30, z: -3 }]);
  await d.nudgeTo({ x: -30, z: -4 }, 0.6);
  await d.aimDown(true);
  await sleep(500);
  for (let i = 0; i < 40 && (await d.state()).towers[P.breakTower].phase === 'standing'; i++) {
    const s = await d.aimAt(BRACE, 0.012);
    await d.fireHeld(true);
    await sleep(400);
    await d.fireHeld(false);
    if (s.me.inventory.slots[s.me.inventory.active]?.mag === 0) await sleep(2500);
  }
  await d.aimDown(false);
  await until(page, (s) => s.towers[P.breakTower].phase === 'fallen', { timeout: 40_000, label: 'fallen mast' });
  await gorgeShot(page, d, `gorge-after-${ruleset}`);
});

for (const ruleset of ['build', 'zero']) {
  await withGame(`live fight, ${ruleset}`, async (page, d) => {
    await clickButton(page, 'Practice');
    await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
    await clickButton(page, 'duel');
    await until(page, (s) => s.state === 'playing' && s.mode === 'drill');
    // Step out from the spawn cover and wait for the rival to engage.
    await d.follow([{ x: map.drill.playerSpawn.x + 5, z: map.drill.playerSpawn.z - 8 }]);
    const fighting = (s) => s.actors[1].alive && s.me.alive && (s.hud.drill.damageTaken > 0 || s.hud.drill.damageDealt > 0);
    await d.aimDown(true);
    for (let i = 0; i < 60; i++) {
      const s = await d.state();
      if (fighting(s)) break;
      await d.aimAt({ x: s.actors[1].x, y: s.actors[1].y + 1.1, z: s.actors[1].z }, 0.02);
      await d.fireHeld(true);
      await sleep(400);
      await d.fireHeld(false);
    }
    await screenshot(page, `fight-${ruleset}`, 'screenshots');
    await d.aimDown(false);
    await until(page, fighting, { timeout: 5_000, label: 'an exchange of fire' });
  });
}

server.stop();
console.log('Screenshots in artifacts/screenshots/.');
process.exit(failures ? 1 : 0);
