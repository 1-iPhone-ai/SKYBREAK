# What was run

Everything here was run in a Linux container: 4 vCPU Intel Xeon at 2.10 GHz,
Node 22.24, headless Chromium 159 (software WebGL) through Playwright. There was
no GPU, no physical controller and no touch device.

## Automated checks

| Command | Result |
| --- | --- |
| `npm run typecheck` | Passes, browser and headless configurations |
| `npm test` | 800 tests in 23 files pass |
| `npm run build` | Passes |
| `npm run smoke` | 17/17 steps: every mode in both rulesets, landing, restarts, taking a weapon from the rack, starting and pausing a match from the controller, controller loss, a lost and restored graphics context, settings at 1024×640 and 1920×1080, a browser without WebGL 2, and the touch controls on an emulated phone; no shader compiled during play, no console errors and no requests off the machine |
| `npm run menus` | 4/4 runs (keyboard and simulated DualSense at 1024×640 and 1920×1080): every control on the home, practice, five settings, touch layout, pause and drill results screens is reached with the arrows or d-pad and is on screen when focused, a slider adjusts and is saved, back and resume work, and a rematch starts from the results |
| `npm run sequences` | See the next section |
| `npm run playthrough` | Both rulesets (seed 7, easy bots): landed, picked up a weapon, felled the mast, hit a bot, spectated another contestant, restarted twice (player, inventory, pieces, masts and contestant count all reset); no console errors and no growth in the listeners on the window, document and canvases |
| `npm run screenshots` | The gorge before and after the collapse in both rulesets, and a live duel in each |
| `npm run test:audio` | 20/20 checks: one decodes every clip, 16 render sound offline, one runs in a live audio context, two watch for page errors and outside requests |

## Practice sequences by device

Automated runs send browser key and mouse events to the production build, and
move the buttons and sticks of a stand-in for `navigator.getGamepads`. They
show the steps can be done with those bindings, not how they feel.

| Sequence | Keyboard and mouse (scripted) | DualSense (simulated) | Keyboard and mouse (by hand) | Controller (by hand) | Phone or tablet |
| --- | --- | --- | --- | --- | --- |
| Build (12 objectives) | Pass, 12/12 | Pass, 12/12 | Untested | Untested | Untested |
| Zero Build (10 objectives) | Pass, 10/10 | Pass, 10/10 | Untested | Untested | Untested |

The Build run checks ammunition and target health at three points: the closed
wall stops the shot, the edited window lets it through, and the reset wall stops
the next one. The touch controls have a shorter check in an emulated phone (one
step of `npm run smoke`); neither sequence has been run by touch.

## Seeded bot matches

`npm run matches`: ten seeds per ruleset, 16 bots, no player.

| | Build | Zero Build |
| --- | --- | --- |
| Resolved / draws / not over in time | 10 of 10 / 0 / 0 | 10 of 10 / 0 / 0 |
| Duration (minimum, median, maximum) | 5:58, 6:17, 6:33 | 6:23, 6:36, 7:03 |
| Inside the 6–9 minute aim | 9 of 10 | 10 of 10 |
| Eliminations by cause | scattergun 77, carbine 69, long rifle 3, storm 1 | carbine 78, scattergun 62, long rifle 7, fall 2, storm 1 |
| Eliminated while unarmed | 2 of 150 | 2 of 150 |
| First weapon after landing (median) | 2.4 s | 2.4 s |
| First fight (median match time) | 122 s | 106 s |
| Time without contact, per player (median, 90th percentile) | 17%, 40% | 17%, 37% |
| Longest quiet stretch, one player | 151 s | 119 s |
| Stuck bots | 0 | 0 |
| Matches with a fallen tower | 7 of 10 | 6 of 10 |
| Pieces built / edits / pieces shot out | 252 / 32 / 28 | none |

`npm run matches -- --ruleset build --seed 4 --log` replays one seed.

### Larger matches

Two seeds per ruleset at each size (`npm run matches -- --matches 2
--population 100`). This shows they finish; it is not a pacing pass.

| | 32 | 64 | 100 |
| --- | --- | --- | --- |
| Build: resolved, duration | 2 of 2, 6:20 and 6:38 | 2 of 2, 6:01 and 6:07 | 2 of 2, 6:21 and 6:25 |
| Zero Build: resolved, duration | 2 of 2, 6:30 and 6:40 | 2 of 2, 6:21 and 6:24 | 2 of 2, 6:35 and 6:35 |
| Draws | 0 | 0 | 0 |
| Stuck bots | 0 | 0 | 0 |
| Eliminated while unarmed (Build, Zero Build) | 3 and 4 of 62 | 5 and 6 of 126 | 14 and 11 of 198 |

An earlier run had one bot at 64 contestants (Build, seed 1) wait on one spot
for 23 s, because its patience started again with each new quarry. That is fixed
and the seed was re-run.

## Performance

**The browser numbers are from software rendering: they say nothing about frame
rate on a GPU, so the 60 FPS target is unmeasured.**

### Browser

`npm run perf`: seed 4242, low quality, headless Chromium 159 with SwiftShader.
Frame and work are milliseconds, median / 95th percentile. "Work" is the time
inside the game's frame callback (simulation ticks, bots, HUD and draw
submission); at these frame rates each frame runs five ticks. "Sim" and "bots"
are mean milliseconds per 1/60 s tick over the last 600 ticks (10 s of game
time), or over every tick since the match began where fewer had run (9 of these
16 rows): bot decisions count as "bots", the rest of the tick as "sim".

Two scenarios. **Drop** is the start of an ordinary match; the game runs slower
than real time here, so 30 s only reaches the drop ship and the first jumps.
**Late** is a crowded fight with walls up and both masts coming down; at
1920×1080 it is timed over 60 s so that the collapse falls inside the window.

| 1920×1080 | Contestants | Frame | Work | Sim | Bots |
| --- | --- | --- | --- | --- | --- |
| Drop | 16 | 450 / 717 | 5.4 / 12.2 | 0.18 | 0.17 |
| Drop | 32 | 400 / 767 | 4.7 / 11.8 | 0.13 | 0.25 |
| Drop | 64 | 433 / 933 | 6.6 / 14.8 | 0.18 | 0.37 |
| Drop | 100 | 433 / 533 | 7.4 / 13.8 | 0.22 | 0.49 |
| Late | 16 | 333 / 567 | 7.8 / 18.8 | 0.23 | 0.46 |
| Late | 32 | 367 / 667 | 13.3 / 29.4 | 0.41 | 1.08 |
| Late | 64 | 417 / 850 | 24.8 / 48.5 | 1.04 | 2.13 |
| Late | 100 | 433 / 1067 | 35.1 / 68.0 | 1.67 | 3.69 |

| 1280×720 | Contestants | Frame | Work | Sim | Bots |
| --- | --- | --- | --- | --- | --- |
| Drop | 16 | 217 / 400 | 4.4 / 11.2 | 0.11 | 0.14 |
| Drop | 32 | 250 / 467 | 4.7 / 10.7 | 0.12 | 0.21 |
| Drop | 64 | 250 / 517 | 5.8 / 13.1 | 0.18 | 0.40 |
| Drop | 100 | 283 / 483 | 7.8 / 16.5 | 0.24 | 0.59 |
| Late | 16 | 200 / 350 | 8.2 / 21.5 | 0.25 | 0.53 |
| Late | 32 | 233 / 833 | 14.6 / 35.9 | 0.56 | 1.47 |
| Late | 64 | 233 / 433 | 25.6 / 52.9 | 1.07 | 2.43 |
| Late | 100 | 267 / 483 | 39.7 / 78.2 | 1.90 | 4.21 |

Draw calls 78–113 and 188,000–415,000 triangles across these rows, with
no console errors. A row covers only about 60 to 180 frames, so the 95th
percentile frame time swings widely from one run to the next.

### Headless, no rendering

`npm run matches -- --perf`: Node 22, seed 1. Milliseconds per tick for
simulation and bots together, median / 95th percentile, with the single worst
tick in brackets.

| Scenario | Contestants | Build | Zero Build |
| --- | --- | --- | --- |
| First 150 s | 16 | 0.21 / 0.80 (13) | 0.22 / 0.67 (17) |
| First 150 s | 32 | 0.39 / 1.10 (12) | 0.68 / 1.46 (23) |
| First 150 s | 64 | 1.08 / 3.15 (20) | 1.42 / 3.32 (32) |
| First 150 s | 100 | 1.77 / 4.58 (38) | 1.91 / 5.29 (25) |
| Late fight, 30 s | 16 | 0.22 / 0.82 (12) | 0.23 / 0.57 (18) |
| Late fight, 30 s | 32 | 0.93 / 4.03 (19) | 1.13 / 2.94 (23) |
| Late fight, 30 s | 64 | 1.39 / 5.39 (19) | 1.34 / 3.54 (16) |
| Late fight, 30 s | 100 | 1.72 / 7.70 (30) | 2.34 / 6.47 (26) |

Some single ticks take longer than the 16.7 ms a 60 FPS frame has. Building
the navigation grid takes about 1 s for each new match, behind the loading
screen.

## Screenshots

From `npm run screenshots`, in software rendering. The same view of the gorge
before and after the mast comes down:

| Before | After |
| --- | --- |
| ![The gorge with the mast standing](screenshots/gorge-before-zero.jpg) | ![The gorge with the fallen span across it](screenshots/gorge-after-zero.jpg) |

A live duel in each ruleset:

| Build | Zero Build |
| --- | --- |
| ![A duel in Build](screenshots/fight-build.jpg) | ![A duel in Zero Build](screenshots/fight-zero.jpg) |

## Where each completion check lives

| Check from the brief | Tests |
| --- | --- |
| Beam clearance, downhill and uphill slides, slide-jump, stamina, blocked vault, ledge broken mid-mantle, swimming exits, fall damage, same result at different render rates | `tests/movement.test.ts`, `tests/proof-movement.test.ts` |
| Duplicate and contested placements, occupied door reset, enemy edit, edit during collapse, repair without salvage | `tests/build.test.ts`, `tests/proof-building.test.ts` |
| No accidental shots, stuck movement or lost items across inventory, edits, disconnects and device changes; interrupted heal, empty magazine, shoulder peek, target behind a wall | `tests/proof-handoffs.test.ts`, `tests/handoffs.test.ts`, `tests/combat.test.ts` |
| Tower states, two braces hit on one tick, rider losing the lift, bridge crossing, cover changes, bots leaving a cut route | `tests/env.test.ts`, `tests/proof-building.test.ts`, `tests/bots.test.ts` |
| Collapse onto players and builds; nothing trapped, floating or invisible; no stale paths | `tests/proof-building.test.ts`, `tests/nav.test.ts`, `tests/render.test.ts` |
| Costs, permissions, support collapse, Zero Build refusing every build action | `tests/build.test.ts`, `tests/proof-building.test.ts`, `tests/bots.test.ts` |
| Held-trigger handoffs in both placement presets and both controller layouts, with exact ammunition and salvage | `tests/proof-handoffs.test.ts` |
| Drill in both rulesets, same seed and input repeating, bot losing and regaining sight, sound direction, occlusion, mute and restarts | `tests/drill-pressure.test.ts`, `tests/modes.test.ts`, `tests/bots.test.ts`, `tests/audio.test.ts`, `scripts/test-audio.mjs` |
| Contested pickup, last two falling together, final circle with both towers down, pausing mid-storm | `tests/proof-match.test.ts`, `tests/match.test.ts`, `tests/inventory.test.ts` |
| Each mode in a browser, Towerfall, spectating, two restarts, screenshots | `scripts/smoke.mjs`, `scripts/playthrough.mjs`, `scripts/screenshots.mjs`, `tests/proof-match.test.ts` |
| Pause on a hidden tab or a lost controller with nothing simulated meanwhile; lost or missing graphics | `tests/proof-match.test.ts`, `scripts/smoke.mjs` |
| Touch controls and their layout | `tests/touch.test.ts`, `scripts/smoke.mjs` |
| Keyboard and controller menu navigation at compact and wide sizes, settings included | `scripts/menus.mjs`, `tests/ui.test.ts` |

## Still needs a person

- How movement, aiming, editing and the camera feel, with keyboard and mouse and
  with a real controller.
- Controller dead zones, response curve and aim slowdown on real sticks.
- The touch layout on a real phone or tablet.
- Frame rate on real graphics hardware at 1080p.
- Firefox, Safari and Edge.
- Listening to the sounds, and whether cues are easy to tell apart.
