/**
 * A Solo match in each ruleset (easy bots) played through input events in the
 * real browser: leave the ship, land near Splitwater Gorge, pick up a weapon,
 * try to bring the mast down, fight, spectate after being eliminated, then
 * restart twice.
 *
 * It fails on console errors, external requests, a shader compiled during play,
 * a match that does not reset cleanly or listeners that pile up across
 * restarts, and on a run that never picked up a weapon, landed a hit, brought
 * the mast down or spectated. Bots can get in the way of those four, so try
 * another seed before reading one of them as a defect.
 *
 *   npm run playthrough [-- --ruleset build|zero|both --seed 7]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIsland } from '../src/map/island.ts';
import { createSolo } from '../src/modes/index.ts';
import { flightPosition } from '../src/sim/match/flight.ts';
import { KeyboardMouse, dist } from './lib/drive.mjs';
import { ARTIFACTS, clickButton, frames, lateShaders, openGame, screenshot, sleep, snapshot, startServer, until } from './lib/harness.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const seed = Number(arg('seed', 7));
const rulesets = arg('ruleset', 'both') === 'both' ? ['build', 'zero'] : [arg('ruleset')];
const map = buildIsland();
const tower = map.towers[map.practice.breakTower];
const BRACE = { x: tower.braces[1].collider.x, y: tower.base.y + 1.5, z: tower.braces[1].collider.z };
/** Roughly where the near-bank firing spot is; `viewSpot` finds one with a clear line. */
const NEAR = { x: tower.base.x - 24, z: tower.base.z };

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
const yawTo = (from, to) => Math.atan2(-(to.x - from.x), -(to.z - from.z));
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** A standing spot on the near bank with nothing between it and the brace. */
function viewSpot(sim) {
  for (const reach of [20, 24, 16, 28]) {
    for (let i = 0; i < 24; i++) {
      const angle = (i / 24) * Math.PI * 2;
      const x = BRACE.x + Math.cos(angle) * reach;
      const z = BRACE.z + Math.sin(angle) * reach;
      const y = sim.world.groundAt(x, z, tower.base.y + 1, 0.4).y;
      if (x > tower.base.x - 8 || Math.abs(y - tower.base.y) > 0.6) continue;
      const eye = { x, y: y + 1.6, z };
      // Stop just short of the brace, which would otherwise block the test itself.
      const k = 0.8 / dist(eye, BRACE);
      const short = { x: BRACE.x + (x - BRACE.x) * k, y: BRACE.y + (eye.y - BRACE.y) * k, z: BRACE.z + (z - BRACE.z) * k };
      if (sim.world.segmentClear(eye, short, 'shots')) return { x, z };
    }
  }
  throw new Error('no clear firing spot at the mast');
}

/** The same match the browser will run, for its flight path, loot and geometry. */
function survey(ruleset) {
  const mode = createSolo(map, { ruleset, seed, difficulty: 'easy', population: 16 });
  const { sim } = mode;
  const view = viewSpot(sim);
  const weapons = [...sim.loot.items.values()].filter((i) => i.content.kind === 'weapon' && i.pos.x < tower.base.x - 8);
  weapons.sort((a, b) => dist(a.pos, NEAR) - dist(b.pos, NEAR));
  const target = weapons[0]?.pos ?? { ...view, y: tower.base.y };
  let jumpAt = 6;
  let best = Infinity;
  for (let t = 4; t < sim.flight.duration; t += 0.25) {
    const d = dist(flightPosition(sim.flight, t), target);
    if (d < best) [best, jumpAt] = [d, t];
  }
  return { sim, target, view, jumpAt };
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
async function travel(d, sim, to, stop = () => false) {
  const s = await d.state();
  const route = sim.nav.findPath(s.me.pos, { x: to.x, y: to.y ?? s.me.pos.y, z: to.z }).map((p) => ({ x: p.x, z: p.z }));
  for (const point of route.length ? route : [to]) {
    await d.moveTo(point, { sprint: true, tolerance: 1, until: (now) => !now.me.alive || stop(now) }).catch(() => {});
    const now = await d.state();
    if (!now.me.alive) return false;
    if (stop(now)) break;
  }
  return true;
}

/** The living bots within shooting range of a snapshot with a clear line to them, nearest first. */
function inSight(sim, s, range = 70) {
  const eye = { x: s.me.pos.x, y: s.me.pos.y + s.me.viewHeight, z: s.me.pos.z };
  return s.actors
    .filter((a) => a.id !== 0 && a.alive && dist(a, s.me.pos) < range)
    .map((a) => ({ a, chest: { x: a.x, y: a.y + 1.1, z: a.z } }))
    .filter(({ chest }) => sim.world.segmentClear(eye, chest, 'shots'))
    .sort((p, q) => dist(p.a, s.me.pos) - dist(q.a, s.me.pos));
}

/** Shoots at whoever is in sight until a hit lands, the player falls or time runs out. */
async function fight(page, d, sim, seconds) {
  const end = Date.now() + seconds * 1000;
  // The game's own tally for the player, so that damage from anyone else does not count.
  const before = (await d.state()).me.damageDealt;
  let dealt = 0;
  let turns = 0;
  while (Date.now() < end && dealt === 0) {
    const s = await d.state();
    if (!s.me.alive || s.state !== 'playing') break;
    const seen = inSight(sim, s);
    if (!seen.length) {
      // A full turn with nobody in view: go to the nearest one until somebody is.
      if (++turns < 6) await d.turn(1.2, -s.look.pitch);
      else {
        turns = 0;
        const foe = s.actors.filter((a) => a.id !== 0 && a.alive).sort((a, b) => dist(a, s.me.pos) - dist(b, s.me.pos))[0];
        if (foe) await travel(d, sim, foe, (now) => inSight(sim, now, 40).length > 0);
      }
      continue;
    }
    turns = 0;
    const { chest } = seen[0];
    await d.aimAt(chest, 0.015);
    await d.aimDown(true);
    await d.fireHeld(true);
    await sleep(500);
    await d.fireHeld(false);
    await d.aimDown(false);
    dealt = (await d.state()).me.damageDealt - before;
    const mag = (await d.state()).me.inventory.slots[s.me.inventory.active]?.mag;
    if (mag === 0) await d.press('KeyR');
  }
  return dealt;
}

async function fellMast(d, sim, view) {
  if (!(await travel(d, sim, view))) return false;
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

/** After elimination: watch a survivor. A player still standing walks up to the others. */
async function finishOrSpectate(page, d, sim, ruleset) {
  // Software rendering runs the match in slow motion, so the fight is brought to the player.
  const deadline = Date.now() + 300_000;
  let now = await d.state();
  while (now.state === 'playing' && now.me.alive && Date.now() < deadline) {
    const foe = now.actors.filter((a) => a.id !== 0 && a.alive).sort((a, b) => dist(a, now.me.pos) - dist(b, now.me.pos))[0];
    if (foe && dist(foe, now.me.pos) > 6) await travel(d, sim, foe);
    else await sleep(2000);
    now = await d.state();
  }
  const s = await until(page, (x) => x.state === 'results' || x.state === 'spectating', { timeout: 30_000, every: 500, label: 'elimination or victory' }).catch(() => null);
  if (!s) return 'still alive';
  if (s.state === 'results') {
    await screenshot(page, `${ruleset}-results`, 'playthrough');
    const watch = page.locator('button:visible', { hasText: 'Spectate' }).first();
    if ((await watch.count()) === 0) return 'match finished';
    await watch.click();
  }
  // The game moves on by itself once the one being watched is out, which would prove
  // nothing: only a change away from someone still in the match counts.
  const alive = (x, id) => x.actors.find((a) => a.id === id)?.alive === true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const from = await until(page, (x) => x.state === 'spectating' && x.viewedId !== 0 && alive(x, x.viewedId), { label: 'spectating' });
    // With one survivor left there is nobody to switch to.
    if (from.alive < 2) return 'spectated';
    // The controls follow the new state on the next frame.
    await frames(page);
    await d.press('KeyD');
    const after = await until(page, (x) => x.viewedId !== from.viewedId, { timeout: 15_000, label: 'next contestant' }).catch(() => null);
    if (!after) break;
    if (alive(after, from.viewedId)) {
      await screenshot(page, `${ruleset}-spectating`, 'playthrough');
      return 'spectated';
    }
  }
  return 'spectating, but cannot switch contestant';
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
  const game = await openGame(server.url, { width: 640, height: 360, query: `?seed=${seed}`, init: LISTENER_COUNTER, settings: { quality: 'low', difficulty: 'easy' } });
  const { page } = game;
  const d = new KeyboardMouse(page);
  try {
    const match = survey(ruleset);
    await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
    await clickButton(page, 'Play');
    await until(page, (s) => s.state === 'playing' && s.ruleset === ruleset, { label: 'match' });
    report.listeners.push(await listeners(page));
    await drop(page, d, match);
    if (!(await d.state()).me.alive) report.problems.push('eliminated before landing');
    await screenshot(page, `${ruleset}-landed`, 'playthrough');
    // Bots take weapons too: head for whichever is nearest right now.
    const tried = [];
    // Latched as it happens: being eliminated empties the inventory.
    let armed = false;
    for (let attempt = 0; attempt < 6; attempt++) {
      const now = await d.state();
      armed ||= weaponHeld(now);
      if (!now.me.alive || armed) break;
      const spot = now.weaponsOnGround
        .filter((w) => Math.abs(w.y - now.me.pos.y) < 4 && tried.every((t) => dist(t, w) > 3))
        .sort((a, b) => dist(a, now.me.pos) - dist(b, now.me.pos))[0];
      if (!spot) break;
      tried.push(spot);
      await travel(d, match.sim, spot);
      for (let i = 0; i < 3 && !armed; i++) {
        await d.press('KeyE', 200);
        armed ||= weaponHeld(await d.state());
      }
    }
    report.weapon = armed || weaponHeld(await d.state());
    report.attempts = tried.length;
    if (report.weapon) {
      if ((await d.state()).me.alive) report.mastFelled = await fellMast(d, match.sim, match.view);
      if (report.mastFelled) await screenshot(page, `${ruleset}-mast`, 'playthrough');
      report.damageDealt = Math.round(await fight(page, d, match.sim, 180));
      await screenshot(page, `${ruleset}-fight`, 'playthrough');
    }
    if (!report.weapon) report.problems.push('never picked up a weapon');
    else {
      if (!report.mastFelled) report.problems.push('the mast was not brought down');
      if (!report.damageDealt) report.problems.push('no damage was dealt');
    }
    report.end = await finishOrSpectate(page, d, match.sim, ruleset);
    if (report.end !== 'spectated') report.problems.push(`spectating was not shown: ${report.end}`);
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
    report.lateShaders = await lateShaders(page).catch(() => null);
    if (report.lateShaders) report.problems.push(`${report.lateShaders} shaders compiled during play`);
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
