/** Solo: one human and a lobby of bots, from the drop ship to the last one standing. */
import type { MapData } from '../map/types';
import { clamp } from '../shared/math';
import { Rng } from '../shared/rng';
import { Sim, type PlayerSpec } from '../sim/sim';
import { BotMode } from './botMode';
import { LOCAL_NAME } from './common';
import { CALLSIGNS } from './names';
import type { ModeController, ModeHud, ModeOptions } from './types';

const DEFAULT_POPULATION = 16;
const MAX_POPULATION = 100;

/** The human first, then bots with shuffled callsigns and outfits. */
export function roster(seed: number, size: number): PlayerSpec[] {
  const rng = new Rng(`roster:${seed}`);
  const names = rng.shuffle([...CALLSIGNS]);
  const outfits = rng.shuffle(Array.from({ length: size - 1 }, (_, i) => i + 1));
  const bots = outfits.map((variant, i) => ({ name: names[i]!, isBot: true, variant }));
  return [{ name: LOCAL_NAME, isBot: false, variant: 0 }, ...bots];
}

class SoloMode extends BotMode implements ModeController {
  readonly kind = 'solo';
  private readonly view: ModeHud = { kind: 'solo', objectives: [], current: -1, drill: null, banner: null };

  hud(): ModeHud {
    return this.view;
  }
}

export function createSolo(map: MapData, opts: ModeOptions): ModeController {
  const size = clamp(Math.round(opts.population ?? DEFAULT_POPULATION), 2, MAX_POPULATION);
  const sim = new Sim({
    map,
    ruleset: opts.ruleset,
    seed: opts.seed,
    mode: 'solo',
    players: roster(opts.seed, size),
    storm: true,
    drop: true,
    loot: true,
  });
  return new SoloMode(sim, { difficulty: opts.difficulty, style: 'solo' });
}
