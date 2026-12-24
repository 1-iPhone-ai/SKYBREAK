/**
 * The 1v1 drill: matched loadouts behind cover, a fixed seed, no storm, and a
 * log of who hit whom. The sim ends it when one side falls.
 */
import type { MapData } from '../map/types';
import { AMMO_TYPES, giveContent, weaponStack } from '../sim/combat/inventory';
import type { GameEvent } from '../sim/events';
import { Sim } from '../sim/sim';
import { DRILL, MELEE, WEAPONS, type WeaponId } from '../sim/tuning';
import type { LootContent } from '../sim/types';
import { BotMode } from './botMode';
import { LOCAL_ID, LOCAL_NAME } from './common';
import type { DrillStats, ModeController, ModeHud, ModeOptions } from './types';

const RIVAL_ID = 1;
const RIVAL_NAME = 'Rival';
/** Damage events kept for the HUD and the results screen. */
const LOG_LENGTH = 8;

type Hit = Extract<GameEvent, { type: 'hit' }>;

/** Both sides get exactly this; salvage only takes under the build ruleset. */
function loadout(): LootContent[] {
  return [
    weaponStack('carbine'),
    weaponStack('scattergun'),
    weaponStack('longrifle'),
    { kind: 'consumable', id: 'mend', count: DRILL.mend },
    { kind: 'consumable', id: 'cell', count: DRILL.cell },
    ...AMMO_TYPES.map((ammo): LootContent => ({ kind: 'ammo', ammo, count: DRILL.ammo[ammo] })),
    { kind: 'salvage', count: DRILL.salvage },
  ];
}

/** One readable line about a hit; the amount is shown beside it. */
function describe(hit: Hit, weapon: WeaponId | undefined): string {
  const dealt = hit.attacker === LOCAL_ID && hit.actor !== LOCAL_ID;
  // The rival's own falls have no attacker and are not logged.
  if (hit.cause === 'fall') return 'You took a fall';
  const tool = hit.cause === 'melee' ? MELEE.name : weapon ? WEAPONS[weapon].name : 'a shot';
  const what = `${tool}${hit.headshot ? ' headshot' : ''}`;
  return dealt ? `${what} on ${RIVAL_NAME}` : `${RIVAL_NAME}'s ${what} on you`;
}

class DrillMode extends BotMode implements ModeController {
  readonly kind = 'drill';
  private readonly stats: DrillStats;
  private readonly view: ModeHud;

  constructor(sim: Sim, opts: ModeOptions) {
    const { playerSpawn, botSpawn, radius } = sim.map.drill;
    const arena = { x: (playerSpawn.x + botSpawn.x) / 2, z: (playerSpawn.z + botSpawn.z) / 2, radius };
    super(sim, { difficulty: opts.difficulty, style: 'duel', arena });
    this.stats = { seed: this.seed, damageDealt: 0, damageTaken: 0, timeToFirstHit: null, recent: [], result: 'ongoing' };
    this.view = { kind: 'drill', objectives: [], current: -1, drill: this.stats, banner: null };
  }

  override afterStep(events: GameEvent[]): void {
    super.afterStep(events);
    // A hit does not say which gun it came from; the shot fired this tick does.
    const fired = new Map<number, WeaponId>();
    for (const e of events) {
      if (e.type === 'shot') fired.set(e.actor, e.weapon);
      else if (e.type === 'hit') this.record(e, e.attacker === null ? undefined : fired.get(e.attacker));
    }
    const { stats, sim } = this;
    stats.damageDealt = sim.actor(LOCAL_ID).stats.damageDealt;
    stats.damageTaken = sim.actor(LOCAL_ID).stats.damageTaken;
    if (sim.match.phase !== 'ended') return;
    stats.result = sim.match.winner === null ? 'draw' : sim.match.winner === LOCAL_ID ? 'won' : 'lost';
  }

  hud(): ModeHud {
    return this.view;
  }

  private record(hit: Hit, weapon: WeaponId | undefined): void {
    const dealt = hit.attacker === LOCAL_ID && hit.actor !== LOCAL_ID;
    if (!dealt && hit.actor !== LOCAL_ID) return;
    const { time } = this.sim.match;
    if (dealt) this.stats.timeToFirstHit ??= time;
    this.stats.recent.push({ time, text: describe(hit, weapon), dealt, amount: hit.amount });
    if (this.stats.recent.length > LOG_LENGTH) this.stats.recent.shift();
  }
}

export function createDrill(map: MapData, opts: ModeOptions): ModeController {
  const sim = new Sim({
    map,
    ruleset: opts.ruleset,
    seed: opts.seed,
    mode: 'drill',
    players: [
      { name: LOCAL_NAME, isBot: false, variant: 0 },
      { name: RIVAL_NAME, isBot: true, variant: 5 },
    ],
    storm: false,
    drop: false,
    loot: false,
  });
  const { playerSpawn, playerYaw, botSpawn, botYaw } = map.drill;
  sim.placeActor(sim.actor(LOCAL_ID), playerSpawn, playerYaw);
  sim.placeActor(sim.actor(RIVAL_ID), botSpawn, botYaw);
  for (const actor of sim.actors) for (const item of loadout()) giveContent(sim, actor, item);
  return new DrillMode(sim, opts);
}
