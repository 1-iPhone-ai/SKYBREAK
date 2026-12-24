# How the simulation is put together

The game is split so that the rules run without a browser. That is what the
headless tests and seeded bot matches use, and it is the seam a
server-authoritative version would be built on. No online service exists and the
offline game depends on none.

## The simulation

`Sim` (`src/sim/sim.ts`) owns the match: world, actors, loot, building, the
towers and destructibles, the storm and the result. Nothing it decides depends
on the DOM, the clock or `Math.random` (path search reads the clock only to
time itself).

- **Fixed step.** `step(commands)` advances exactly 1/60 s. The renderer
  interpolates between `prevPos` and `pos`.
- **One input shape.** Every contestant, human or bot, is driven by one
  `ActorCommand` per tick (`src/sim/types.ts`). Only practice resets and the
  `?bench=late` timing fight change actors some other way.
- **Seeded.** Loot, storm, flight path, combat spread and misc each have their
  own stream forked from the match seed, so one system's choices do not disturb
  another's. The same map, options and command stream give the same match.
- **Stable order.** Actors are processed starting from a different one each
  tick, so no id always goes first when two ask for the same thing.
- **Damage is resolved once per tick**, after movement, combat, the towers and
  the storm. Contestants who fall on the same tick are eliminated together; if
  none is left the match is a draw.
- **Events out.** `takeEvents()` returns what happened (`src/sim/events.ts`):
  shots, hits, footsteps, build and edit changes, tower warnings, eliminations.
  Rendering, sound, HUD cues and bot hearing all consume these.

`ModeController` (`src/modes/types.ts`) wraps a `Sim` for one kind of play: it
supplies the commands of everyone but the local player and reads the events
afterwards. `BotController` (`src/bots/types.ts`) drives the Solo and drill
bots; `src/modes/puppets.ts` scripts the practice targets and sparring rival.

## What a server-authoritative version would need

| Concern | What exists | What would be added |
| --- | --- | --- |
| Input | `ActorCommand` is a small plain object with absolute view angles | A tick number and sequence id on each command; validation of rates and ranges on the server |
| Authority | In a match, all damage, resources, edits, destruction and results are decided inside `Sim.step` (practice resets act outside it) | Run `Sim` on the server only; clients send commands and receive state |
| State out | Actors, pieces, loot, towers and storm are plain data; events are serialisable | Snapshot and delta encoding, and interest management (send only what a player could see or hear) |
| Prediction | Movement depends only on the actor, the command, the world and a small per-actor memory (`src/sim/movement/memory.ts`), which a predicting client would have to carry too | Client-side prediction and reconciliation for the local actor; interpolation for others |
| Shooting | Shots are traced from the camera and verified from the muzzle against current positions | Lag compensation: keep a short history of hitboxes and rewind to the shooter's view |
| Building | Edits carry the piece version, and stale edits are rejected | Server acknowledgement of each request so a client can roll back a rejected preview |
| Determinism | Holds for one JavaScript engine | Do not rely on it across machines: send state, not only inputs |

Matchmaking, ranked play, replay sharing and a map editor are future work and
have no code here.
