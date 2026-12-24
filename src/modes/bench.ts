/**
 * The crowded late fight used for timing runs (`?bench=late`): a whole lobby
 * armed and packed around the gorge, walls already up, and both wind towers
 * brought down on the same tick. The player is an observer who cannot be hurt.
 */
import type { MapData } from '../map/types';
import { yawFromDir } from '../shared/math';
import { giveContent, weaponStack } from '../sim/combat/inventory';
import type { GameEvent } from '../sim/events';
import { Sim } from '../sim/sim';
import { HEALTH, INVENTORY, TOWER } from '../sim/tuning';
import type { Actor } from '../sim/types';
import { BotMode } from './botMode';
import { LOCAL_ID } from './common';
import { roster } from './solo';
import type { ModeController, ModeHud, ModeOptions } from './types';

/** Seconds after the start at which the braces give way. */
export const BENCH_FALL_AT = 2;
const INNER_RADIUS = 10;
const OUTER_RADIUS = 70;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

class LateFight extends BotMode implements ModeController {
  readonly kind = 'solo';
  private readonly view: ModeHud = { kind: 'solo', objectives: [], current: -1, drill: null, banner: null };
  private fallen = false;

  hud(): ModeHud {
    return this.view;
  }

  override afterStep(events: GameEvent[]): void {
    super.afterStep(events);
    this.sim.actor(LOCAL_ID).health = HEALTH.max;
    if (!this.fallen && this.sim.match.time >= BENCH_FALL_AT) {
      this.fallen = true;
      dropTowers(this.sim);
    }
  }
}

function dropTowers(sim: Sim): void {
  const braces = [...sim.world.all()].filter((c) => c.owner.kind === 'tower' && c.owner.part === 0);
  for (const c of braces) sim.env.damageCollider(c, TOWER.braceHp, null, { x: c.def.x, y: c.def.y0, z: c.def.z });
}

/** Dry, unobstructed spots on an outward spiral around the gorge tower. */
function spots(sim: Sim, count: number): { x: number; y: number; z: number }[] {
  const centre = sim.map.towers[sim.map.practice.breakTower]!.base;
  const out: { x: number; y: number; z: number }[] = [];
  for (let i = 0; out.length < count && i < count * 30; i++) {
    const radius = INNER_RADIUS + (OUTER_RADIUS - INNER_RADIUS) * Math.sqrt((i % count) / count);
    const angle = i * GOLDEN_ANGLE;
    const x = centre.x + Math.cos(angle) * radius;
    const z = centre.z + Math.sin(angle) * radius;
    const ground = sim.world.groundAt(x, z, 60, 0.4).y;
    if (ground < sim.world.waterLevel + 0.6) continue;
    if (out.some((p) => Math.hypot(p.x - x, p.z - z) < 1.5)) continue;
    out.push({ x, y: ground, z });
  }
  return out;
}

function arm(sim: Sim, actor: Actor): void {
  giveContent(sim, actor, weaponStack('carbine'));
  giveContent(sim, actor, weaponStack('scattergun'));
  giveContent(sim, actor, { kind: 'ammo', ammo: 'light', count: 240 });
  giveContent(sim, actor, { kind: 'ammo', ammo: 'shells', count: 60 });
  giveContent(sim, actor, { kind: 'consumable', id: 'mend', count: 3 });
  if (sim.ruleset === 'build') actor.inventory.salvage = INVENTORY.salvageMax;
}

export function createLateFight(map: MapData, opts: ModeOptions): ModeController {
  const size = Math.max(2, Math.min(100, Math.round(opts.population ?? 16)));
  const sim = new Sim({
    map,
    ruleset: opts.ruleset,
    seed: opts.seed,
    mode: 'solo',
    players: roster(opts.seed, size),
    storm: false,
    drop: false,
    loot: false,
  });
  const centre = map.towers[map.practice.breakTower]!.base;
  const places = spots(sim, size);
  sim.actors.forEach((actor, i) => {
    const p = places[i % places.length]!;
    const yaw = yawFromDir(centre.x - p.x, centre.z - p.z);
    sim.placeActor(actor, p, yaw);
    arm(sim, actor);
    if (actor.id !== LOCAL_ID) sim.build.place(actor, 'wall');
  });
  return new LateFight(sim, { difficulty: opts.difficulty, style: 'solo' });
}
