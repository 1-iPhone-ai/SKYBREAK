# Sound

SKYBREAK ships its own sound effects. There is no music.

## Source and rights

Every file in `public/audio/` is synthesized by `scripts/generate-audio.mjs`
in this repository, from seeded noise, filtered bursts, decaying resonances and
simple FM. No recordings, samples or third-party assets are used. The clips are
original work of this project and are dedicated to the public domain
([CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)).

The files are local: the game fetches `audio/manifest.json` and the WAVs
relative to the page (works with Vite `base: './'`) and never downloads from
anywhere else. The engine refuses manifest entries that point outside `audio/`.

Format: mono 16-bit PCM WAV at 22050 Hz, about 1.7 MB in total.

```sh
npm run audio        # regenerate public/audio (deterministic)
```

## Verification status

- **Checked programmatically:** every clip decodes, is audible, starts and ends
  without clicks, and matches the generator byte for byte (`tests/audio.test.ts`).
  `node scripts/test-audio.mjs` renders the real engine through an
  `OfflineAudioContext` in headless Chromium and checks left/right placement
  before and after turning, muffling behind walls, distance falloff, own versus
  enemy voicing, mute and volume levels, no doubled or leftover sounds after a
  restart, that loops stop, and that clips loaded before any gesture play
  through a real context after a click (strict autoplay policy).
- **Not yet auditioned by human ears.** Timbre, balance and whether cues are
  easy to tell apart in play are untested.

## Replacing clips

Put your own WAV (or any format the browser can decode) in `public/audio/` and
either keep the same file name or list it in `manifest.json`. A clip may have
any number of variants; they play in turn. Use clips you have the rights to,
and record their source here. Note that `npm run audio` overwrites the files
and manifest it generates.

If a clip is missing or will not decode, the game keeps running: that sound is
silent, `load()` returns the missing names (the app logs them), visual cues and
bot hearing are unaffected, and playback should be treated as untested.

## Clips

Durations are approximate. "Event" is the simulation event that plays the clip.

| Clip | Variants | Seconds | Event | Sound |
| --- | --- | --- | --- | --- |
| `step_stone` | 3 | 0.10 | `footstep` | heel click and dull contact |
| `step_grass` | 3 | 0.20 | `footstep` | soft rustle |
| `step_sand` | 3 | 0.20 | `footstep` | low hiss |
| `step_metal` | 3 | 0.24 | `footstep` | ringing deck clank |
| `step_wood` | 3 | 0.16 | `footstep` | hollow knock |
| `step_gravel` | 3 | 0.13 | `footstep` | crunch |
| `step_water` | 3 | 0.30 | `footstep` | wading splash with bubbles |
| `slide` | 1 | 0.75 | `slide` | gritty scrape |
| `jump` | 1 | 0.19 | `jump` | push-off and cloth |
| `land_soft` | 1 | 0.22 | `land` (below 10 m/s) | soft thump |
| `land_hard` | 1 | 0.41 | `land` (10 m/s or more) | heavy thud and grit |
| `mantle` | 1 | 0.46 | `mantle` (vaults pitched up) | scrape, grip, foot |
| `splash` | 1 | 0.61 | `splash` | water entry |
| `swim` | 2 | 0.42 | `swim` | stroke |
| `deploy` | 1 | 0.77 | `deploy` | wingsuit snap and flutter |
| `shot_carbine` | 3 | 0.40 | `shot` | crack and punch |
| `shot_scattergun` | 2 | 0.65 | `shot` | heavy blast |
| `shot_longrifle` | 2 | 0.85 | `shot` | sharp crack with echoes |
| `shot_carbine_far` | 1 | 0.55 | enemy `shot` over 38 m | muffled report |
| `shot_scattergun_far` | 1 | 0.70 | enemy `shot` over 38 m | distant boom |
| `shot_longrifle_far` | 1 | 0.89 | enemy `shot` over 55 m | rolling crack |
| `dry_fire` | 1 | 0.06 | `dryfire` | empty click |
| `reload_carbine_start` | 1 | 0.28 | `reload` (start) | magazine out |
| `reload_carbine_end` | 1 | 0.33 | `reload` (done) | magazine in, charge |
| `reload_scattergun_start` | 1 | 0.26 | `reload` (start) | break open |
| `reload_scattergun_end` | 1 | 0.39 | `reload` (done) | shells and pump |
| `reload_longrifle_start` | 1 | 0.29 | `reload` (start) | bolt back |
| `reload_longrifle_end` | 1 | 0.33 | `reload` (done) | bolt home |
| `equip` | 1 | 0.20 | `equip` | cloth and latch |
| `melee_swing` | 2 | 0.27 | `melee` | whoosh |
| `melee_hit` | 2 | 0.20 | `meleeHit` on a fighter | dull strike |
| `impact_stone` | 2 | 0.12 | `impact`, `meleeHit` | chip and debris |
| `impact_grass` | 1 | 0.11 | `impact`, `meleeHit` | earthy thup |
| `impact_sand` | 1 | 0.18 | `impact`, `meleeHit` | puff |
| `impact_metal` | 2 | 0.18 | `impact`, `meleeHit` | ping |
| `impact_wood` | 2 | 0.15 | `impact`, `meleeHit` | splintering knock |
| `impact_water` | 1 | 0.18 | `impact` | plip |
| `impact_gravel` | 1 | 0.09 | `impact`, `meleeHit` | scatter |
| `impact_flesh` | 1 | 0.14 | `impact` on a fighter | muted slap |
| `shield_hit` | 1 | 0.22 | `hit` on armor or overshield | electric zap |
| `armor_break` | 1 | 0.41 | `armorBreak` | glassy shatter |
| `headshot` | 1 | 0.34 | your `hit` with `headshot` | bright ping |
| `hitmarker` | 1 | 0.07 | your `hit` | tick |
| `elimination` | 1 | 0.56 | `eliminated` | falling tone |
| `elim_confirm` | 1 | 0.28 | your elimination | two rising blips |
| `hurt` | 1 | 0.21 | `hit` to your health | thump |
| `storm_tick` | 1 | 0.28 | your storm damage | crackle |
| `pickup` | 1 | 0.18 | `pickup` (pitch varies by item) | two-note blip |
| `cache_open` | 1 | 0.80 | `cacheOpen` | latch, creak, shimmer |
| `drop` | 1 | 0.18 | `drop` | soft thud |
| `use_start` | 1 | 0.29 | `useStart` | seal hiss |
| `heal_loop` | 1 | 0.80 loop | while a consumable is used | gentle hum (pitched up for Aegis Cell) |
| `heal_done` | 1 | 0.50 | `useDone` (Mend Gel) | warm rise |
| `armor_done` | 1 | 0.50 | `useDone` (Aegis Cell) | energize and latch |
| `harvest` | 2 | 0.26 | `harvest` | scrap clank |
| `build_place` | 1 | 0.29 | `build` | thunk and lock |
| `piece_hit` | 2 | 0.20 | `pieceDamage`, `destructibleDamage` | structural knock |
| `piece_break` | 2 | 0.50 | `pieceDestroyed`, `destructibleDestroyed` | breaking and debris |
| `edit_confirm` | 1 | 0.18 | `edit`, `switch` (pitched down) | double latch |
| `door` | 1 | 0.45 | `door` (closing pitched down) | creak and latch |
| `repair` | 1 | 0.36 | `repair` | ratchet |
| `collapse_warning` | 1 | 0.75 | `collapseWarning` | creaking groan |
| `brace_hit` | 1 | 0.59 | `braceHit` | heavy clang |
| `tower_warning` | 1 | 2.60 | `towerWarning` | siren over groaning steel |
| `tower_crash` | 1 | 1.90 | `towerFallen` | crash and clatter |
| `storm_warning` | 1 | 1.06 | `stormPhase` warn, closed | alarm pulses |
| `storm_closing` | 1 | 1.47 | `stormPhase` close, final | wind swell and beeps |
| `match_end` | 1 | 0.99 | `matchEnd` | two falling notes |
| `match_win` | 1 | 1.07 | `matchEnd` won | three rising notes |
| `ui_move` | 1 | 0.04 | menu focus | tick |
| `ui_accept` | 1 | 0.14 | menu confirm | rising blip |
| `ui_back` | 1 | 0.14 | menu back | falling blip |
| `ui_error` | 1 | 0.19 | menu error, `buildReject` | buzz |

`match_end` and `match_win` are short notification notes, not music.

## Mixing

`src/audio/mix.ts` holds the positional math as pure functions; `cues.ts` maps
game events to clips; `engine.ts` plays them.

- **Range** comes from `HEARING` in `src/sim/tuning.ts`, the same distances bots
  hear with. Bullet impacts, eliminations, breaking armor, weapon switches, a
  piece about to collapse and a tower's alarm and crash are sounds only the
  player gets. Gain falls to zero at the range; far sounds lose treble.
- **Direction** is relative to the listener's head and yaw: stereo pan, with a
  duller, slightly quieter voice from behind.
- **Cover:** if a ray from the listener's head to the source is blocked for
  bullets (`sim.world.raycast(..., 'shots')`), the sound is low-passed at 900 Hz
  and halved. It keeps its full range. Cover also shortens gunshots and
  contestants' own sounds for bots and for the on-screen direction markers, but
  not the noise of structures or towers.
- **Your own actions** are centred, never occluded, and quieter and duller for
  movement, so enemy steps stand out.
- **Buses:** effects and interface (hit, headshot and elimination confirms,
  pickups, menu sounds) have separate levels; mute silences both.
- **Limits:** per-source rate limits, per-group and total voice caps (lower
  priority voices are stolen first), and a limiter on the output.
