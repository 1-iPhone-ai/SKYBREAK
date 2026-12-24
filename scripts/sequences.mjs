/**
 * Plays both Practice sequences in a real browser through input events only, on
 * keyboard and mouse and on a simulated DualSense, and records pass or fail for
 * every step. For Build it also checks that the closed wall stops a shot, the
 * window lets it through and the reset wall stops it again (ammo and health).
 *
 *   npm run sequences                     all four runs
 *   npm run sequences -- --device kbm --ruleset zero
 *
 * Writes artifacts/sequences.json, artifacts/sequences.md and screenshots.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildIsland } from '../src/map/island.ts';
import { Sim } from '../src/sim/sim.ts';
import { anglesTo, cameraOrigin, dist, DualSense, KeyboardMouse } from './lib/drive.mjs';
import { ARTIFACTS, BTN, clickButton, lateShaders, openGame, pad, screenshot, sleep, snapshot, startServer, until } from './lib/harness.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const DEVICES = arg('device', 'kbm,gamepad').split(',');
const RULESETS = arg('ruleset', 'build,zero').split(',');
/** Which Splitwater brace each device breaks, so both collapse directions are exercised. */
const BRACE = { kbm: 1, gamepad: 0 };

const map = buildIsland();
const P = map.practice;
const Z = P.spawn.z;
const node = map.salvageNodes.find((n) => n.id === P.salvageNodeId);
const tower = map.towers[P.breakTower];
const lift = map.towers[P.liftTower].updraft;
const EAST = -Math.PI / 2;
const NORTH = 0;

/** Brace position, fallen path and the walk from the shooting spot to the second lift, per direction. */
function survey(brace) {
  const sim = new Sim({ map, ruleset: 'zero', seed: 1, mode: 'practice', players: [{ name: 'You', isBot: false, variant: 0 }], storm: false, drop: false, loot: false });
  const post = { ...sim.env.braceInfo(P.breakTower, brace).pos };
  sim.env.damageCollider({ owner: { kind: 'tower', id: P.breakTower, part: brace } }, 1e6, null, post);
  for (let i = 0; i < 600; i++) sim.step([null]);
  const path = sim.env.fallenPaths()[0].path.map((p) => ({ ...p }));
  const from = { x: -32.4, y: 12, z: brace === 1 ? -3.4 : -9.3 };
  const route = sim.nav.findPath(from, { x: lift.x, y: 12, z: lift.z }).map((s) => ({ x: s.x, z: s.z }));
  return { post, path, route };
}

const chest = (s, id) => ({ x: s.actors[id].x, y: s.actors[id].y + 1.1, z: s.actors[id].z });
/** Where the window shots aim: high enough to clear the deck rail on the way. */
const upperBody = (s, id) => ({ ...chest(s, id), y: s.actors[id].y + 1.45 });
const vitality = (s, id) => s.actors[id].health + s.actors[id].armor + s.actors[id].overshield;
const magazine = (s) => s.me.inventory.slots[s.me.inventory.active]?.mag ?? null;
const objective = (s, id) => s.hud?.objectives.find((o) => o.id === id)?.done === true;

/** Centre of a wall's middle tile (the window). */
function wallMiddle(w) {
  const along = (w.axis === 'x' ? w.gx : w.gz) * 4 + 2;
  return w.axis === 'x' ? { x: along, y: w.y + 1.5, z: w.gz * 4 } : { x: w.gx * 4, y: w.y + 1.5, z: along };
}

/** Stands behind `wall` so the over-the-shoulder camera sees `target` through its middle tile. */
async function lineUp(d, wall, target) {
  const c = wallMiddle(wall);
  const len = Math.hypot(c.x - target.x, c.z - target.z);
  const spot = { x: c.x + ((c.x - target.x) / len) * 2.5, z: c.z + ((c.z - target.z) / len) * 2.5 };
  await d.nudgeTo(spot, 0.2);
  for (let pass = 0; pass < 3; pass++) {
    const s = await d.state();
    const a = anglesTo(s.me, s.look, target);
    const o = cameraOrigin(s.me, a.yaw, a.pitch);
    const t = (c.x - o.x) / (target.x - o.x);
    const crossing = o.z + (target.z - o.z) * t;
    if (Math.abs(crossing - c.z) < 0.3) break;
    await d.nudgeTo({ x: s.me.pos.x, z: s.me.pos.z + c.z - crossing }, 0.15);
  }
}

/** One aimed shot at `target`; returns ammo, target vitality and wall health before and after. */
async function aimedShot(d, target) {
  await d.aimDown(true);
  await sleep(500);
  await d.aimAt(target);
  const before = await d.state();
  await d.fire();
  await sleep(600);
  const after = await d.state();
  await d.aimDown(false);
  await sleep(300);
  const wall = (s) => s.pieces.find((p) => p.type === 'wall')?.hp ?? 0;
  return { ammo: [magazine(before), magazine(after)], target: [vitality(before, 3), vitality(after, 3)], wall: [wall(before), wall(after)] };
}

/** A closed wall must take the hit itself and leave the target alone. */
function assertBlocked({ ammo, target, wall }, result) {
  if (!(ammo[1] < ammo[0]) || target[1] !== target[0] || !(wall[1] < wall[0])) throw new Error(JSON.stringify(result));
}

/** Holds fire in bursts on a moving or fixed point until `done(snapshot)`. */
async function burstUntil(d, targetOf, done, timeout = 40_000) {
  await d.aimDown(true);
  await sleep(400);
  const start = Date.now();
  try {
    while (Date.now() - start < timeout) {
      let s = await d.aimAt(targetOf(await d.state()), 0.012);
      if (done(s)) return s;
      await d.fireHeld(true);
      await sleep(350);
      await d.fireHeld(false);
      await sleep(150);
      s = await d.state();
      if (done(s)) return s;
      if (magazine(s) === 0) await sleep(2500);
    }
    throw new Error('did not finish shooting');
  } finally {
    await d.aimDown(false);
  }
}

/**
 * Walks to a point in short, re-aimed steps. The fallen mast is two metres
 * wide, and on a loaded machine a held key steers far too late for that.
 */
async function walkTo(d, point, tolerance = 0.6) {
  const from = (await d.state()).me.pos;
  const n = Math.max(1, Math.ceil(dist(from, point) / 3));
  for (let i = 1; i <= n; i++) {
    await d.nudgeTo({ x: from.x + ((point.x - from.x) * i) / n, z: from.z + ((point.z - from.z) * i) / n }, i < n ? 1 : tolerance);
  }
}

/** The first four objectives are the same in both rulesets. */
function courseSteps(d, shot) {
  return [
    {
      name: 'sprint into a slide and pass under the beam',
      objectives: ['slide', 'beam'],
      async run() {
        // A slow frame can start the slide too late, so allow three run-ups.
        for (let i = 0; i < 3; i++) {
          if (i) {
            await d.crouchOff();
            // Back to the start, round the outside of the beam's fences.
            if ((await d.state()).me.pos.x > -56) await d.follow([{ x: -53, z: Z - 5 }, { x: -63, z: Z - 5 }]);
            await d.follow([{ x: P.spawn.x, z: Z }]);
          }
          await d.face(EAST);
          await d.forward(true, true);
          try {
            await until(d.page, (s) => s.me.pos.x > -62, { label: 'slide point', every: 40 });
            await d.crouchOn();
            await until(d.page, (s) => s.me.move !== 'slide' && s.me.pos.x > -54.6, { label: 'clear of the beam', every: 40, timeout: 15_000 });
          } catch (err) {
            if (i === 2) throw err;
          } finally {
            await d.forward(false, true);
          }
          const s = await d.state();
          if (objective(s, 'slide') && objective(s, 'beam')) break;
        }
        await shot('slide');
      },
    },
    {
      name: 'stand after clearing it',
      objectives: ['stand'],
      async run() {
        await d.crouchOff();
        await sleep(600);
      },
    },
    {
      name: 'mantle onto the deck',
      objectives: ['mantle'],
      async run() {
        for (let i = 0; i < 3; i++) {
          await d.nudgeTo({ x: P.zones.deck.minX - 0.8, z: Z }, 0.3);
          await d.face(EAST);
          await d.forward(true, false);
          await sleep(120);
          await d.jump();
          await sleep(1200);
          await d.forward(false, false);
          if (objective(await d.state(), 'mantle')) return;
        }
      },
    },
  ];
}

function buildSteps(d, shot, proof) {
  const piece = (s, type) => s.pieces.find((p) => p.type === type);
  return [
    ...courseSteps(d, shot),
    {
      name: 'harvest salvage',
      objectives: ['harvest'],
      async run() {
        await d.follow([{ x: node.x, z: node.z - 3.4 }]);
        await d.nudgeTo({ x: node.x, z: node.z - 1.8 }, 0.3);
        await d.aimAt({ x: node.x, y: node.y + 0.55, z: node.z });
        for (let i = 0; i < 6 && (await d.state()).me.inventory.salvage < 90; i++) {
          await d.melee();
          await sleep(750);
        }
        const s = await d.state();
        if (s.me.inventory.salvage < 60) throw new Error(`only ${s.me.inventory.salvage} salvage`);
      },
    },
    {
      name: 'place a wall',
      objectives: ['wall'],
      async run() {
        await d.nudgeTo({ x: -42, z: Z }, 0.25);
        await d.face(EAST);
        await d.buildToggle();
        await until(d.page, (s) => s.me.mode === 'build', { label: 'build mode', timeout: 5000 });
        await d.wall();
        await until(d.page, (s) => piece(s, 'wall'), { label: 'wall', timeout: 5000 });
      },
    },
    {
      name: 'place a ramp',
      objectives: ['ramp'],
      async run() {
        await d.face(NORTH);
        await d.ramp();
        await until(d.page, (s) => piece(s, 'ramp'), { label: 'ramp', timeout: 5000 });
        await shot('built');
        await d.buildToggle();
        await until(d.page, (s) => s.me.mode === 'combat', { label: 'combat mode', timeout: 5000 });
      },
    },
    {
      name: 'closed wall blocks the shot (carbine)',
      async run() {
        const wall = piece(await d.state(), 'wall');
        await lineUp(d, wall, upperBody(await d.state(), 3));
        // The carbine is automatic: a press held over a slow frame may fire twice.
        proof.closed = await aimedShot(d, upperBody(await d.state(), 3));
        assertBlocked(proof.closed, proof.closed);
      },
    },
    {
      name: 'edit a firing window',
      objectives: ['window'],
      async run() {
        await d.nudgeTo({ x: -42, z: Z }, 0.3);
        const wall = piece(await d.state(), 'wall');
        await d.aimAt(wallMiddle(wall));
        await d.edit();
        await until(d.page, (s) => s.me.mode === 'edit', { label: 'edit mode', timeout: 5000 });
        await d.aimAt(wallMiddle(wall));
        await d.editSelect();
        await sleep(200);
        await d.editConfirm();
        await until(d.page, (s) => s.me.mode === 'combat' && piece(s, 'wall').removed === 16, { label: 'window', timeout: 5000 });
        await shot('window');
      },
    },
    {
      name: 'switch to the scattergun',
      objectives: ['scattergun'],
      async run() {
        await d.nextItem();
        await until(d.page, (s) => s.me.inventory.slots[s.me.inventory.active]?.id === 'scattergun', { label: 'scattergun', timeout: 5000 });
        await sleep(600);
      },
    },
    {
      name: 'fire through the opening',
      objectives: ['fire'],
      async run() {
        const wall = piece(await d.state(), 'wall');
        await lineUp(d, wall, upperBody(await d.state(), 3));
        // Scattergun pellets spread widely at this range: allow up to three blasts.
        proof.open = [];
        for (let i = 0; i < 3; i++) {
          const shot = await aimedShot(d, upperBody(await d.state(), 3));
          proof.open.push(shot);
          if (shot.ammo[1] !== shot.ammo[0] - 1) throw new Error(JSON.stringify(shot));
          if (shot.target[1] < shot.target[0]) return;
          await sleep(700);
        }
        throw new Error(`no damage through the window: ${JSON.stringify(proof.open)}`);
      },
    },
    {
      name: 'reset the wall',
      objectives: ['reset'],
      async run() {
        await d.nudgeTo({ x: -42, z: Z }, 0.3);
        const wall = piece(await d.state(), 'wall');
        await d.aimAt(wallMiddle(wall));
        await d.edit();
        await until(d.page, (s) => s.me.mode === 'edit', { label: 'edit mode', timeout: 5000 });
        await d.editReset();
        await until(d.page, (s) => s.me.mode === 'combat' && piece(s, 'wall').removed === 0, { label: 'reset', timeout: 5000 });
      },
    },
    {
      name: 'reset wall blocks the next shot',
      async run() {
        const wall = piece(await d.state(), 'wall');
        await lineUp(d, wall, upperBody(await d.state(), 3));
        proof.reset = await aimedShot(d, upperBody(await d.state(), 3));
        assertBlocked(proof.reset, proof.reset);
      },
    },
    {
      name: 'return to cover',
      objectives: ['cover'],
      async run() {
        await d.crouchOn();
        await sleep(800);
        await shot('cover');
        await d.crouchOff();
      },
    },
  ];
}

function zeroSteps(d, shot, brace) {
  const { post, path, route } = survey(brace);
  const cover = path[Math.floor(path.length / 2)];
  // The wingsuit cannot shed the lift's height over the near end, so land well along the mast.
  const landing = path[3];
  return [
    ...courseSteps(d, shot),
    {
      name: 'vault the rail',
      objectives: ['vault'],
      async run() {
        for (let i = 0; i < 3; i++) {
          await d.nudgeTo({ x: -38.1, z: Z }, 0.3);
          await d.face(EAST);
          await d.forward(true, false);
          await sleep(120);
          await d.jump();
          await sleep(1000);
          await d.forward(false, false);
          if (objective(await d.state(), 'vault')) return;
        }
      },
    },
    {
      name: 'shoulder-swap behind the turbine',
      objectives: ['shoulder'],
      async run() {
        await d.follow([{ x: -34, z: Z }]);
        await d.nudgeTo({ x: -32.2, z: -9.3 }, 0.3);
        await d.face(EAST);
        await d.swapShoulder();
        await sleep(300);
        await shot('peek');
      },
    },
    {
      name: 'break a tower brace',
      objectives: ['brace'],
      async run() {
        if (brace === 1) await d.nudgeTo({ x: -32.4, z: -3.4 }, 0.3);
        await d.aimAt(post);
        await shot('brace');
        await burstUntil(d, () => post, (s) => s.towers[P.breakTower].phase !== 'standing');
        const s = await d.state();
        if (s.towers[P.breakTower].direction !== brace) throw new Error(`fell ${s.towers[P.breakTower].direction}`);
        await d.face(EAST);
        await sleep(1500);
        await shot('falling');
        await until(d.page, (s) => s.towers[P.breakTower].phase === 'fallen', { label: 'mast down', timeout: 30_000 });
        await shot('fallen');
      },
    },
    {
      name: `use the second tower's lift`,
      objectives: ['lift'],
      async run() {
        for (const p of route.slice(0, -1)) {
          // Careful over the span, at a run on the far bank.
          if (p.x <= 20) await walkTo(d, p);
          else await d.follow([p], { tolerance: 1.2 });
        }
        // Short timed steps into the column: a held key could carry the rider out of the far side.
        await d.nudgeTo(lift, 1);
        // Turn toward the span on the way up, so there is nothing left to do at the top.
        await d.faceTowards(path[3]);
        await until(d.page, (s) => objective(s, 'lift'), { label: 'lift ride', timeout: 30_000 });
      },
    },
    {
      name: 'glide to the fallen span',
      objectives: ['glide'],
      async run() {
        // Line up while still in the lift, so a slow first turn cannot carry the glide away.
        await d.faceTowards(landing);
        const west = path[0];
        const length = dist(west, path.at(-1));
        const line = { x: (path.at(-1).x - west.x) / length, z: (path.at(-1).z - west.z) / length };
        // From the top of the lift the wingsuit would sail past the span, so step out and
        // fall a little first; it stays available for a moment after leaving.
        await d.forward(true);
        await until(d.page, (s) => s.me.pos.y < 43, { label: 'height to glide from', timeout: 30_000, every: 40 });
        await d.jump();
        await d.forward(false);
        await until(d.page, (s) => s.me.move === 'glide', { label: 'wingsuit', timeout: 5000 });
        let steering = 0;
        const start = Date.now();
        while (Date.now() - start < 60_000) {
          const s = await d.state();
          if (!['glide', 'air'].includes(s.me.move)) break;
          if (arg('trace', '')) console.log('glide', s.time.toFixed(2), s.me.pos.x.toFixed(1), s.me.pos.y.toFixed(1), s.me.pos.z.toFixed(1), 'yaw', s.look.yaw.toFixed(2), s.me.move);
          // Come in along the span: aim 10 m further down it than the point abreast of us, so
          // that wherever the deck is reached is on the deck.
          const along = (s.me.pos.x - west.x) * line.x + (s.me.pos.z - west.z) * line.z;
          const ahead = Math.min(length - 6, along - 10);
          const aim = { x: west.x + line.x * ahead, z: west.z + line.z * ahead };
          // Braking drops a metre in two and gliding one in three.
          const reach = dist(s.me.pos, landing) / Math.max(1, s.me.pos.y - landing.y);
          const yaw = Math.atan2(-(aim.x - s.me.pos.x), -(aim.z - s.me.pos.z));
          const error = Math.atan2(Math.sin(yaw - s.look.yaw), Math.cos(yaw - s.look.yaw));
          // Past the end, hold the heading: turning back only circles.
          await d.bank(Math.abs(error) > Math.PI / 2 ? 0 : error);
          const want = reach > 2.5 ? 1 : -1;
          if (want !== steering) await d.steer((steering = want));
        }
        await d.bank(0);
        await d.steer(0);
        await sleep(500);
        await shot('landed');
      },
    },
    {
      name: 'fight from natural cover',
      objectives: ['fight'],
      async run() {
        // Back along the mast to its end, then down behind the cover there.
        const from = (await d.state()).me.pos.x;
        for (const p of path.slice(0, -1).filter((p) => p.x > from + 3 && p.x < 14)) await walkTo(d, p, 1);
        await walkTo(d, { x: 18, z: cover.z }, 1);
        await burstUntil(d, (s) => chest(s, 4), (s) => objective(s, 'fight'));
        await shot('fight');
      },
    },
    {
      name: 'no construction inputs or salvage',
      async run() {
        await d.buildToggle();
        await sleep(300);
        await d.wall();
        await sleep(500);
        const s = await d.state();
        const salvageShown = await d.page.locator('.sb-salvage:visible, .sb-build:visible').count();
        if (s.me.mode !== 'combat' || s.pieces.length || s.me.inventory.salvage || salvageShown) {
          throw new Error(JSON.stringify({ mode: s.me.mode, pieces: s.pieces.length, salvage: s.me.inventory.salvage, salvageShown }));
        }
      },
    },
  ];
}

/** Presses the d-pad until the wanted menu item has focus, then Cross. */
async function padSelect(page, selector, text = '') {
  for (let i = 0; i < 40; i++) {
    const info = await page.evaluate(
      ([selector, text]) => {
        const items = [...document.querySelectorAll('[data-nav]')].filter((el) => el.getClientRects().length && !el.closest('[hidden]'));
        const current = items.find((el) => el.classList.contains('is-focus'));
        const wanted = items.find((el) => el.matches(selector) && (el.textContent ?? '').includes(text));
        if (!wanted) return null;
        const centre = (el) => {
          const r = el.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        };
        return { done: current === wanted, current: current ? centre(current) : null, wanted: centre(wanted) };
      },
      [selector, text],
    );
    if (!info) throw new Error(`no menu item ${selector} ${text}`);
    if (info.done) return pad.tap(page, BTN.cross, 150);
    let dir = BTN.down;
    if (info.current) {
      const dx = info.wanted.x - info.current.x;
      const dy = info.wanted.y - info.current.y;
      dir = Math.abs(dy) > 10 ? (dy > 0 ? BTN.down : BTN.up) : dx > 0 ? BTN.right : BTN.left;
    }
    await pad.tap(page, dir, 150);
    await sleep(150);
  }
  throw new Error(`could not focus ${selector} ${text}`);
}

async function openCourse(page, device, ruleset) {
  if (device === 'gamepad') {
    await pad.connect(page);
    await sleep(500);
    await padSelect(page, 'button', 'PRACTICE').catch(() => padSelect(page, 'button', 'Practice'));
    await until(page, (s) => s.screen === 'practice', { label: 'practice menu' });
    await sleep(400);
    await padSelect(page, `[data-ruleset="${ruleset}"]`);
    await sleep(300);
    await padSelect(page, 'button', 'Practice course');
  } else {
    await clickButton(page, 'Practice');
    await page.locator(`button[data-ruleset="${ruleset}"]:visible`).click();
    await clickButton(page, 'Practice course');
  }
  await until(page, (s) => s.state === 'playing' && s.mode === 'practice' && s.ruleset === ruleset, { label: 'course' });
  await sleep(1500);
}

const server = await startServer();
const runs = [];
try {
  for (const device of DEVICES) {
    for (const ruleset of RULESETS) {
      console.log(`\n== ${ruleset} on ${device}`);
      const game = await openGame(server.url, { width: 640, height: 360 });
      const { page } = game;
      const d = device === 'gamepad' ? new DualSense(page) : new KeyboardMouse(page);
      const shot = (name) => screenshot(page, `${ruleset}-${device}-${name}`, 'sequences');
      const proof = {};
      const steps = [];
      const run = { device: d.name, ruleset, steps, proof };
      runs.push(run);
      try {
        await openCourse(page, device, ruleset);
        const plan = ruleset === 'build' ? buildSteps(d, shot, proof) : zeroSteps(d, shot, BRACE[device]);
        for (const step of plan.slice(0, Number(arg('steps', plan.length)))) {
          const started = Date.now();
          let error = null;
          try {
            await step.run();
            if (step.objectives) {
              await until(page, (s) => step.objectives.every((id) => objective(s, id)), { label: `objective ${step.objectives.join(', ')}`, timeout: 5000 });
            }
          } catch (err) {
            error = String(err.message ?? err).split('\n')[0];
            const s = await snapshot(page);
            console.log(JSON.stringify({ look: s.look, pos: s.me.pos, mode: s.me.mode, edit: s.me.edit, pieces: s.pieces }));
            await shot(`fail-${steps.length + 1}`).catch(() => {});
          }
          steps.push({ name: step.name, objectives: step.objectives ?? [], result: error ? 'FAIL' : 'PASS', error, seconds: (Date.now() - started) / 1000 });
          console.log(`${error ? 'FAIL' : 'PASS'} ${step.name}${error ? `: ${error}` : ''}`);
        }
        const s = await snapshot(page);
        run.objectives = `${s.hud.objectives.filter((o) => o.done).length}/${s.hud.objectives.length}`;
      } catch (err) {
        console.log(`FAIL setup: ${err.message}`);
        steps.push({ name: 'open the course', objectives: [], result: 'FAIL', error: String(err.message), seconds: 0 });
      }
      run.errors = game.errors;
      run.lateShaders = await lateShaders(page).catch(() => null);
      await game.close();
    }
  }
} finally {
  server.stop();
}

mkdirSync(ARTIFACTS, { recursive: true });
const environment = 'headless Chromium with software WebGL; inputs are browser events and a simulated gamepad, not physical devices';
writeFileSync(join(ARTIFACTS, 'sequences.json'), JSON.stringify({ environment, runs }, null, 2));
const table = ['| Sequence | Device | Step | Result |', '| --- | --- | --- | --- |'];
for (const r of runs) for (const s of r.steps) table.push(`| ${r.ruleset} | ${r.device} | ${s.name} | ${s.result}${s.error ? ` (${s.error.slice(0, 80)})` : ''} |`);
// What no script can judge, kept apart from the automated results above.
const handsOn = ['| Sequence | Device | How it feels and responds, played by hand |', '| --- | --- | --- |'];
for (const ruleset of ['build', 'zero']) {
  for (const device of ['physical keyboard and mouse', 'physical DualSense or other controller', 'phone or tablet']) handsOn.push(`| ${ruleset} | ${device} | UNTESTED |`);
}
writeFileSync(join(ARTIFACTS, 'sequences.md'), `# Practice sequences\n\n## Automated\n\n${environment}\n\n${table.join('\n')}\n\n## Hands-on\n\n${handsOn.join('\n')}\n`);
const failed = runs.flatMap((r) => r.steps).filter((s) => s.result !== 'PASS').length + runs.filter((r) => r.lateShaders).length;
console.log(`\n${runs.map((r) => `${r.ruleset}/${r.device}: ${r.objectives ?? '?'} objectives, ${r.errors.length} console errors, ${r.lateShaders} shaders compiled during play`).join('\n')}`);
process.exit(failed ? 1 : 0);
