#!/usr/bin/env node
/**
 * Menu navigation with the keyboard and with a simulated DualSense at a compact
 * and a wide desktop size: every control on the home, practice, settings (each
 * tab), touch layout, pause and results screens can be reached with the arrows
 * or d-pad and is on screen when focused, a slider adjusts, accept and back
 * work, and a rematch starts from the results.
 *
 * The page is rendered at a quarter of the resolution so that software WebGL
 * keeps up; the layout, which is what is under test, is the same.
 *
 *   npm run menus [-- --size 1024x640|1920x1080 --device keyboard|dualsense]
 *
 * Writes artifacts/menus.json and exits non-zero on any failure.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACTS, BTN, frames, openGame, pad, sleep, startServer, until } from './lib/harness.mjs';

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : null;
};
const TABS = ['controls', 'aim', 'gameplay', 'display', 'audio'];
const SIZES = [[1024, 640], [1920, 1080]].filter(([w, h]) => !arg('size') || arg('size') === `${w}x${h}`);
const DEVICES = ['keyboard', 'DualSense'].filter((d) => !arg('device') || arg('device').toLowerCase() === d.toLowerCase());
const KEYS = { up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', accept: 'Enter', back: 'Escape', tabNext: 'KeyE', pause: 'Escape' };
const PAD = { up: BTN.up, down: BTN.down, left: BTN.left, right: BTN.right, accept: BTN.cross, back: BTN.circle, tabNext: BTN.r1, pause: BTN.options };

/** One press of a menu action, held on the pad until the game has seen it. */
async function send(page, device, action, seen) {
  if (device === 'keyboard') await page.keyboard.press(KEYS[action]);
  else {
    await pad.button(page, PAD[action], 1);
    if (seen) await seen();
    else await frames(page);
    await pad.button(page, PAD[action], 0);
  }
  await frames(page);
}

/** The visible controls, which of them has focus and whether it can be seen. */
const scan = (page) =>
  page.evaluate(() => {
    const visible = (el) => !el.disabled && !el.closest('[hidden]') && el.getClientRects().length > 0;
    const controls = [...document.querySelectorAll('.sb-ui [data-nav]')].filter(visible);
    for (const el of controls) el.dataset.walk ??= String((window.__walk = (window.__walk ?? 0) + 1));
    const focus = controls.find((el) => el.classList.contains('is-focus'));
    let onScreen = false;
    if (focus) {
      const r = focus.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      onScreen = !!hit && focus.contains(hit);
    }
    const name = (el) => (el.getAttribute('aria-label') || el.textContent).trim().replace(/\s+/g, ' ').slice(0, 40);
    return {
      controls: controls.map((el) => ({ id: el.dataset.walk, name: name(el), adjusts: el.classList.contains('sb-ctl'), slider: el.getAttribute('role') === 'slider' })),
      focus: focus?.dataset.walk ?? null,
      onScreen,
    };
  });

/** A direction press; waits for the focus to move so a held d-pad does not repeat. */
async function move(page, device, dir, from) {
  await send(page, device, dir, async () => {
    for (let i = 0; i < 100 && (await scan(page)).focus === from; i++) await sleep(15);
  });
}

/** Directions to the nearest known control that still has an untried direction. */
function toUntried(edges, start, directions) {
  const queue = [[start, []]];
  const seen = new Set([start]);
  while (queue.length) {
    const [id, path] = queue.shift();
    const known = edges.get(id) ?? new Map();
    const untried = directions(id).find((d) => !known.has(d));
    if (untried) return [...path, untried];
    for (const [dir, next] of known) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push([next, [...path, dir]]);
      }
    }
  }
  return null;
}

/**
 * Moves the focus every way it can go until nothing new turns up, or until it
 * lands on the control named `target` (a name, or a pattern for one). Left and
 * right are not pressed on sliders, switches and choices, where they change the
 * value.
 */
async function walk(page, device, target = null) {
  let state = await scan(page);
  if (!state.focus) {
    await move(page, device, 'down', null);
    state = await scan(page);
  }
  const controls = new Map(state.controls.map((c) => [c.id, c]));
  const directions = (id) => (controls.get(id)?.adjusts ? ['up', 'down'] : ['up', 'down', 'left', 'right']);
  const edges = new Map();
  const reached = new Set([state.focus]);
  const offScreen = new Set();
  const note = (s) => {
    for (const c of s.controls) controls.set(c.id, c);
    if (s.focus && !s.onScreen) offScreen.add(controls.get(s.focus).name);
  };
  note(state);
  let at = state.focus;
  const named = (name = '') => (target instanceof RegExp ? target.test(name) : name === target);
  const found = () => target !== null && named(controls.get(at)?.name);
  for (let presses = 0; presses < 2000 && !found(); ) {
    const path = toUntried(edges, at, directions);
    if (!path) break;
    for (const dir of path) {
      const from = at;
      await move(page, device, dir, from);
      const s = await scan(page);
      note(s);
      at = s.focus;
      reached.add(at);
      if (!edges.has(from)) edges.set(from, new Map());
      edges.get(from).set(dir, at);
      presses++;
      if (found()) break;
    }
  }
  const missed = state.controls.filter((c) => !reached.has(c.id)).map((c) => c.name);
  return { count: state.controls.length, missed, offScreen: [...offScreen], found: found(), focus: at, controls };
}

/** Focuses the control called `name` and accepts it. */
async function choose(page, device, name) {
  const w = await walk(page, device, name);
  if (!w.found) throw new Error(`cannot reach "${name}"`);
  await send(page, device, 'accept');
}

const screenIs = (page, screen) => until(page, (s) => s.screen === screen, { label: `${screen} screen` });

/** Moves the first slider on the screen one step and back, checking that each move is saved. */
async function adjustSlider(page, device) {
  const stored = () => page.evaluate(() => localStorage.getItem('skybreak.settings.v1'));
  const slider = (await scan(page)).controls.find((c) => c.slider);
  if (!slider) return null;
  const w = await walk(page, device, slider.name);
  if (!w.found) return `cannot reach the slider "${slider.name}"`;
  const read = (attribute) => page.evaluate((a) => Number(document.querySelector('.sb-ui .is-focus')?.getAttribute(a)), attribute);
  const start = await read('aria-valuenow');
  const directions = start < (await read('aria-valuemax')) ? ['right', 'left'] : ['left', 'right'];
  let value = start;
  for (const dir of directions) {
    const before = await stored();
    // Held until the value moves, so that a slow frame cannot turn one press into two.
    await send(page, device, dir, async () => {
      for (let i = 0; i < 100 && (await read('aria-valuenow')) === value; i++) await sleep(15);
    });
    const now = await read('aria-valuenow');
    if (now === value) return `"${slider.name}" did not move ${dir}`;
    if ((await stored()) === before) return `"${slider.name}" moved ${dir} but was not saved`;
    value = now;
  }
  return Math.abs(value - start) < 1e-6 ? null : `"${slider.name}" did not come back to ${start}, but to ${value}`;
}

async function checkScreen(page, device, label, problems, rows) {
  const w = await walk(page, device);
  rows.push({ screen: label, controls: w.count, missed: w.missed.length, offScreen: w.offScreen.length });
  console.log(`${label}: ${w.count} controls, ${w.missed.length} unreachable, ${w.offScreen.length} out of sight`);
  if (w.missed.length) problems.push(`${label}: cannot reach ${w.missed.join(', ')}`);
  if (w.offScreen.length) problems.push(`${label}: focused out of sight ${w.offScreen.join(', ')}`);
}

const server = await startServer();
const results = [];
try {
  for (const [width, height] of SIZES) {
    for (const device of DEVICES) {
      const run = { size: `${width}x${height}`, device, screens: [], problems: [] };
      results.push(run);
      console.log(`\n== ${device} at ${run.size}`);
      const game = await openGame(server.url, { width, height, scale: 0.25 });
      const { page } = game;
      try {
        if (device === 'DualSense') {
          await pad.connect(page);
          await sleep(300);
        }
        await checkScreen(page, device, 'home', run.problems, run.screens);
        await choose(page, device, 'Settings');
        await screenIs(page, 'settings');
        const tab = () => page.evaluate(() => document.querySelector('.sb-settings [data-tab]')?.dataset.tab);
        const visited = new Set();
        let sliderChecked = false;
        for (let name = await tab(); !visited.has(name); name = await tab()) {
          visited.add(name);
          await checkScreen(page, device, `settings/${name}`, run.problems, run.screens);
          if (!sliderChecked && (await scan(page)).controls.some((c) => c.slider)) {
            const problem = await adjustSlider(page, device);
            if (problem) run.problems.push(`settings/${name}: ${problem}`);
            sliderChecked = true;
          }
          await send(page, device, 'tabNext');
          if ((await tab()) === name) run.problems.push(`settings/${name}: the next tab does not open`);
        }
        const unseen = TABS.filter((t) => !visited.has(t));
        if (unseen.length) run.problems.push(`settings: never showed ${unseen.join(', ')}`);
        if (!sliderChecked) run.problems.push('no slider found to adjust');
        // Back round on the first tab, which also holds the way into the touch layout.
        await choose(page, device, 'Edit layout');
        await screenIs(page, 'touchLayout');
        await checkScreen(page, device, 'touch layout', run.problems, run.screens);
        await send(page, device, 'back');
        await screenIs(page, 'settings');
        await send(page, device, 'back');
        await screenIs(page, 'home');
        await choose(page, device, 'Practice');
        await screenIs(page, 'practice');
        await checkScreen(page, device, 'practice', run.problems, run.screens);
        await send(page, device, 'back');
        await screenIs(page, 'home');
        await choose(page, device, 'Play');
        await until(page, (s) => s.state === 'playing', { timeout: 120_000, label: 'match' });
        await sleep(500);
        await send(page, device, 'pause');
        await screenIs(page, 'pause');
        await checkScreen(page, device, 'pause', run.problems, run.screens);
        await choose(page, device, 'Resume');
        await until(page, (s) => s.state === 'playing', { label: 'resume' });
        // The results, reached by leaving the drill's rival to win.
        await send(page, device, 'pause');
        await screenIs(page, 'pause');
        await choose(page, device, 'Quit to menu');
        await screenIs(page, 'home');
        await choose(page, device, 'Practice');
        await screenIs(page, 'practice');
        await choose(page, device, /^1v1 drill/i);
        await until(page, (s) => s.screen === 'results', { timeout: 420_000, every: 1000, label: 'the drill to end' });
        await checkScreen(page, device, 'results', run.problems, run.screens);
        // The button's name ends with its key on whichever device is in use.
        await choose(page, device, /^Rematch/);
        await until(page, (s) => s.state === 'playing' && s.mode === 'drill', { timeout: 60_000, label: 'a rematch from the results' });
      } catch (err) {
        run.problems.push(err.message.split('\n')[0]);
      } finally {
        run.problems.push(...game.errors, ...game.external.map((u) => `external request: ${u}`));
        await game.close();
      }
      for (const p of run.problems) console.log(`FAIL ${p}`);
    }
  }
} finally {
  server.stop();
}

if (!results.length) throw new Error('nothing matches --size and --device');
mkdirSync(ARTIFACTS, { recursive: true });
writeFileSync(join(ARTIFACTS, 'menus.json'), JSON.stringify({ browser: 'headless Chromium (software WebGL)', results }, null, 2));
const failed = results.filter((r) => r.problems.length).length;
console.log(`\n${results.length - failed}/${results.length} runs passed.`);
process.exit(failed ? 1 : 0);
