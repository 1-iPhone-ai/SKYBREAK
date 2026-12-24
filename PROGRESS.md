# Progress

Delivery steps 1–3 of the brief are built and pass their automated checks; see
[docs/TESTING.md](docs/TESTING.md). Step 4 has not been started.

## Next task: a hands-on pass on a machine with a GPU

Nothing has been played by a person yet, so feel and frame rate are unknown.

1. `npm install`, `npm run build`, `npm run preview`, open the address in Chrome.
2. Play both practice courses with keyboard and mouse, then with a controller,
   then on a phone held sideways (`npm run preview -- --host 0.0.0.0`, then
   open port 4173 at the computer's address on the same network). Note anything
   that feels late, floaty, too fast or unclear: slide, mantle, camera height
   changes, aiming, placing and editing.
3. Press `P` for the performance panel and record frame times at 1080p in a
   Solo match and with `?bench=late` added to the address.
4. Tune from those notes. Movement, weapon and camera numbers (distances,
   aim and shoulder-swap speed: `CAMERA`) are in `src/sim/tuning.ts`;
   controller aim slowdown is in `src/app/aimFriction.ts`.
5. Record the results in the "by hand" columns of `docs/TESTING.md`.

## After that

- Duos, Trios and Squads against bots (step 4): a team on `PlayerSpec` and
  `Actor`, a team win condition in `src/sim/sim.ts`, no friendly fire, downed
  and revive states, pings, team-aware bot goals and teammate spectating.
- Pacing at 32, 64 and 100 contestants, which is untuned.
- Firefox, Safari, Edge and a real phone or tablet.
