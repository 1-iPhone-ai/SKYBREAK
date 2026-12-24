/**
 * A Solo match in each ruleset played through input events in the real browser:
 * leave the ship, land near Splitwater Gorge, pick up a weapon, fight, try to
 * bring the mast down, spectate after being eliminated, then restart twice.
 *
 * It fails on console errors, external requests, a match that does not reset
 * cleanly or listeners that pile up across restarts. Picking up, fighting and
 * felling the mast depend on the bots, so they are reported rather than required.
 *
 *   npm run playthrough [-- --ruleset build|zero|both --seed 7]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIsland } from '../src/map/island.ts';
import { createSolo } from '../src/modes/index.ts';
import { flightPosition } from '../src/sim/match/flight.ts';
import { KeyboardMouse, dist } from './lib/drive.mjs';
import { ARTIFACTS, clickButton, openGame, screenshot, sleep, snapshot, startServer, until } from './lib/harness.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const seed = Number(arg('seed', 7));
const rulesets = arg('ruleset', 'both') === 'both' ? ['build', 'zero'] : [arg('ruleset')];
const map = buildIsland();
const tower = map.towers[map.practice.breakTower];
/** A spot on the near bank with a clear line to a brace. */
const VIEW = { x: tower.base.x - 30, z: tower.base.z + 6 };
const BRACE = { x: tower.braces[1].collider.x, y: tower.base.y + 1.5, z: tower.braces[1].collider.z };

/** Counts the live listeners on the page's long-lived targets. */
const LISTENER_COUNTER = `(() => {
  const live = new Map();
  const { addEventListener: add, removeEventListener: remove } = EventTarget.prototype;
  const tracked = (t) => t === window || t === document || t instanceof HTMLCanvasElement;
  const key = (t, type, o) => (t === window ? 'window' : t === document ? 'document' : 'canvas') + ':' + type + ':' + !!(typeof o === 'boolean' ? o : o?.capture);
  EventTarget.prototype.addEventListener = function (type, fn, o) {
    if (tracked(this) && fn && !o?.once) {
      const k = key(this, type, o);
      if (!live.has(k)) live.set(k, new Set());
      live.get(k).add(fn);
      if (o?.signal) add.call(o.signal, 'abort', () => live.get(k)?.delete(fn));
    }
    return add.call(this, type, fn, o);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, o) {
    if (tracked(this)) live.get(key(this, type, o))?.delete(fn);
    return remove.call(this, type, fn, o);
  };
  window.__listeners = () => [...live.values()].reduce((n, s) => n + s.size, 0);
})();`;

const listeners = (page) => page.evaluate(() => window.__listeners());
const weaponHeld = (s) => s.me.inventory.slots.some((slot) => slot?.kind === 'weapon');
const toughness = (a) => a.health + a.armor + a.overshield;
const yawTo = (from, to) => Math.atan2(-(to.x - from.x), -(to.z - from.z));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** The same match the browser will run, for its flight path, loot and geometry. */
function survey(ruleset) {
  const mode = createSolo(map, { ruleset, seed, difficulty: 'normal', population: 16 });
  const { sim } = mode;
  const weapons = [...sim.loot.items.values()].filter((i) => i.content.kind === 'weapon' && i.pos.x < tower.base.x - 8);
  weapons.sort((a, b) => dist(a.pos, VIEW) - dist(b.pos, VIEW));
  const target = weapons[0]?.pos ?? { ...VIEW, y: tower.base.y };
  // Bots may take the first one: keep a few more spots to try.
  const spots = [target, ...weapons.slice(1).filter((w) => dist(w.pos, target) > 4).map((w) => w.pos)].slice(0, 4);
  let jumpAt = 6;
  let best = Infinity;
  for (let t = 4; t < sim.flight.duration; t += 0.25) {
    const d = dist(flightPosition(sim.flight, t), target);
    if (d < best) [best, jumpAt] = [d, t];
  }
  return { sim, target, spots, jumpAt };
}

async function drop(page, d, { target, jumpAt }) {
  await until(page, (s) => s.me.move === 'transport' && s.time >= jumpAt, { timeout: 180_000, label: 'jump point' });
  await d.press('Space');
  let throttle = 0;
  for (let i = 0; i < 900; i++) {
    const s = await d.state();
    if (!['freefall', 'glide', 'air', 'transport'].includes(s.me.move) || !s.me.alive) break;
    const flat = dist(s.me.pos, target);
    const pitch = s.me.move === 'freefall' && flat < s.me.pos.y - target.y ? -1.2 : s.me.move === 'freefall' ? -0.4 : 0;
    const turn = wrap(yawTo(s.me.pos, target) - s.look.yaw);
    if (Math.abs(turn) > 0.05 || Math.abs(pitch - s.look.pitch) > 0.1) await d.turn(turn, pitch - s.look.pitch);
    else await sleep(80);
    const want = flat < 8 ? 0 : 1;
    if (want !== throttle) await d.steer((throttle = want));
  }
  await d.steer(0);
  return until(page, (s) => ['ground', 'slide', 'swim'].includes(s.me.move) || !s.me.alive, { label: 'landing' });
}

/** Walks a navigation route, giving up quietly if the player is eliminated on the way. */
async function travel(d, sim, to) {
  const s = await d.state();
  const route = sim.nav.findPath(s.me.pos, { x: to.x, y: to.y ?? s.me.pos.y, z: to.z }).map((p) => ({ x: p.x, z: p.z }));
  for (const point of route.length ? route : [to]) {
    await d.moveTo(point, { sprint: true, tolerance: 1, until: (now) => !now.me.alive }).catch(() => {});
    if (!(await d.state()).me.alive) return false;
  }
  return true;
}

/** Shoots at whoever is in sight until something takes damage, the player falls or time runs out. */
async function fight(page, d, sim, seconds) {
  const end = Date.now() + seconds * 1000;
  let dealt = 0;
  while (Date.now() < end && dealt === 0) {
    const s = await d.state();
    if (!s.me.alive || s.state !== 'playing') break;
    const eye = { x: s.me.pos.x, y: s.me.pos.y + s.me.viewHeight, z: s.me.pos.z };
    const seen = s.actors
      .filter((a) => a.id !== 0 && a.alive && dist(a, s.me.pos) < 70)
      .map((a) => ({ a, chest: { x: a.x, y: a.y + 1.1, z: a.z } }))
      .filter(({ chest }) => sim.world.segmentClear(eye, chest, 'shots'))
      .sort((p, q) => dist(p.a, s.me.pos) - dist(q.a, s.me.pos));
    if (!seen.length) {
      await d.turn(1.2, -s.look.pitch); // look around
      continue;
    }
    const { a, chest } = seen[0];
    await d.aimAt(chest, 0.015);
    await d.aimDown(true);
    await d.fireHeld(true);
    await sleep(500);
    await d.fireHeld(false);
    await d.aimDown(false);
    const after = (await d.state()).actors[a.id];
    dealt = Math.max(0, toughness(a) - toughness(after));
    const mag = (await d.state()).me.inventory.slots[s.me.inventory.active]?.mag;
    if (mag === 0) await d.press('KeyR');
  }
  return dealt;
}

async function fellMast(d, sim) {
  if (!(await travel(d, sim, VIEW))) return false;
  await d.aimDown(true);
  for (let i = 0; i < 40; i++) {
    const s = await d.state();
    if (!s.me.alive || s.towers[tower.id].phase !== 'standing') break;
    await d.aimAt(BRACE, 0.012);
    await d.fireHeld(true);
    await sleep(500);
    await d.fireHeld(false);
    if ((await d.state()).me.inventory.slots[s.me.inventory.active]?.mag === 0) await d.press('KeyR');
    if (i % 8 === 7 && (await d.state()).me.inventory.slots.every((slot) => !slot?.mag)) break;
  }
  await d.aimDown(false);
  return (await d.state()).towers[tower.id].phase !== 'standing';
}

/** After elimination: watch a survivor; a player still standing waits to be found. */
async function finishOrSpectate(page, d) {
  const s = await until(page, (x) => x.state === 'results' || x.state === 'spectating', { timeout: 420_000, every: 500, label: 'elimination or victory' });
  if (s.state === 'spectating') return 'spectated';
  const watch = page.locator('button:visible', { hasText: 'Spectate' }).first();
  if ((await watch.count()) === 0) return 'match finished';
  await watch.click();
  await until(page, (x) => x.state === 'spectating' && x.viewedId !== 0, { label: 'spectating' });
  const before = (await snapshot(page)).viewedId;
  await d.press('KeyD');
  await until(page, (x) => x.viewedId !== before, { timeout: 15_000, label: 'next contestant' }).catch(() => {});
  return 'spectated';
}

async function restart(page, d) {
  const s = await snapshot(page);
  if (s.state === 'spectating') {
    await sleep(1200); // restarting is ignored for a moment after being eliminated
    await d.press('KeyR');
  }
  else if (s.state === 'results') await clickButton(page, 'Play again');
  else {
    await d.press('Escape');
    await until(page, (x) => x.state === 'paused', { label: 'pause' });
    await clickButton(page, 'New match');
  }
  const fresh = await until(page, (x) => x.state === 'playing' && x.tick < 600, { label: 'a fresh match' });
  const problems = [];
  if (!fresh.me.alive || fresh.me.health !== 100) problems.push('player not restored');
  if (fresh.pieces.length) problems.push(`${fresh.pieces.length} pieces left over`);
  if (fresh.towers.some((t) => t.phase !== 'standing')) problems.push('a tower is still down');
  if (fresh.alive !== 16) problems.push(`${fresh.alive} contestants`);
  if (fresh.me.inventory.slots.some(Boolean)) problems.push('inventory carried over');
  return problems;
}

const server = await startServer();
const results = [];
for (const ruleset of rulesets) {
  const report = { ruleset, seed, weapon: false, damageDealt: 0, mastFelled: false, end: null, restarts: 0, listeners: [], problems: [] };
  const game = await openGame(server.url, { width: 640, height: 360, query: `?seed=${seed}`, init: LISTENER_COUNTER });
  const { page } = game;
  const d = new KeyboardMouse(page);
  try {
    const match = survey(ruleset);
    await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
    await clickButton(page, 'Play');
    await until(page, (s) => s.state === 'playing' && s.ruleset === ruleset, { label: 'match' });
    report.listeners.push(await listeners(page));
    await drop(page, d, match);
    await screenshot(page, `${ruleset}-landed`, 'playthrough');
    for (const spot of match.spots) {
      const now = await d.state();
      if (!now.me.alive || weaponHeld(now)) break;
      await travel(d, match.sim, spot);
      for (let i = 0; i < 3 && !weaponHeld(await d.state()); i++) await d.press('KeyE', 200);
    }
    report.weapon = weaponHeld(await d.state());
    if (report.weapon) {
      report.damageDealt = Math.round(await fight(page, d, match.sim, 60));
      await screenshot(page, `${ruleset}-fight`, 'playthrough');
      if ((await d.state()).me.alive) report.mastFelled = await fellMast(d, match.sim);
      if (report.mastFelled) await screenshot(page, `${ruleset}-mast`, 'playthrough');
    }
    report.end = await finishOrSpectate(page, d);
    for (let i = 0; i < 2; i++) {
      report.problems.push(...(await restart(page, d)).map((p) => `restart ${i + 1}: ${p}`));
      report.restarts++;
      report.listeners.push(await listeners(page));
    }
    if (new Set(report.listeners).size > 1) report.problems.push(`listeners grew: ${report.listeners.join(', ')}`);
  } catch (err) {
    report.problems.push(err.message.split('\n')[0]);
    await screenshot(page, `${ruleset}-failure`, 'playthrough').catch(() => {});
  } finally {
    report.problems.push(...game.errors, ...game.external.map((u) => `external request: ${u}`));
    await game.close();
  }
  results.push(report);
  console.log(report);
}
server.stop();
mkdirSync(ARTIFACTS, { recursive: true });
writeFileSync(join(ARTIFACTS, 'playthrough.json'), JSON.stringify(results, null, 2));
process.exit(results.some((r) => r.problems.length) ? 1 : 0);
