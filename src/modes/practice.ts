/**
 * The resettable practice course: rack, moving targets, a rival on the lift,
 * the ruleset switches and the guided objectives. Nothing here bends the rules
 * of the sim except the optional free materials in Build.
 */
import type { MapData, Zone } from '../map/types';
import { v3, yawFromDir } from '../shared/math';
import type { BotDebug } from '../bots/types';
import { giveContent, weaponStack } from '../sim/combat/inventory';
import type { GameEvent } from '../sim/events';
import { Sim } from '../sim/sim';
import { INVENTORY, PRACTICE, SIM_DT } from '../sim/tuning';
import type { ActorCommand, LootContent, Ruleset } from '../sim/types';
import { LOCAL_ID, LOCAL_NAME, revive } from './common';
import { Objectives, type ObjectiveId } from './objectives';
import { Patrol, Rival } from './puppets';
import type { ModeController, ModeHud, ModeOptions, ModeRequest, PracticeSection } from './types';

/** Seconds the "course complete" banner stays up. */
const COMPLETE_BANNER = 6;

/** What the player starts (and comes back) with; the rack holds the rest. */
function loadout(): LootContent[] {
  return [
    weaponStack('carbine'),
    weaponStack('scattergun'),
    { kind: 'ammo', ammo: 'light', count: INVENTORY.ammoPickup.light * 2 },
    { kind: 'ammo', ammo: 'shells', count: INVENTORY.ammoPickup.shells * 2 },
  ];
}

interface Section extends PracticeSection {
  x: number;
  z: number;
  /** The floor searched for lies below this height. */
  below: number;
  yaw: number;
  salvage: number;
  objectives: ObjectiveId[];
}

const EAST = yawFromDir(1, 0);

/** The course's repeatable stretches, placed from the map's own zones. */
function sectionsFor(map: MapData, ruleset: Ruleset): Section[] {
  const { zones, spawn, spawnYaw } = map.practice;
  const at = (zone: Zone, id: string, label: string, objectives: ObjectiveId[], salvage = 0): Section => ({
    id,
    label,
    objectives,
    salvage,
    x: (zone.minX + zone.maxX) / 2,
    z: (zone.minZ + zone.maxZ) / 2,
    below: zone.minY + 2.5,
    yaw: EAST,
  });
  const start: Section = { id: 'start', label: 'Start: slide, beam and mantle', x: spawn.x, z: spawn.z, below: spawn.y + 1, yaw: spawnYaw, salvage: 0, objectives: ['slide', 'beam', 'stand', 'mantle'] };
  const fight = (id: ObjectiveId[]) => at(zones.cover, 'far', 'Far bank: fight from cover', id);
  if (ruleset === 'build') {
    return [start, at(zones.buildArea, 'deck', 'Deck: harvest, build and edit', ['harvest', 'wall', 'ramp', 'window', 'scattergun', 'fire', 'reset', 'cover'], 100), fight([])];
  }
  return [
    start,
    at(zones.turbine, 'turbine', 'Turbine: peek and break a brace', ['shoulder', 'brace']),
    // Beside the lift rather than in it, so the player walks into the updraft.
    { ...at(zones.lift, 'lift', 'Lift: ride it and glide', ['lift', 'glide']), x: zones.lift.minX - 3 },
    fight(['fight']),
  ];
}

class PracticeMode implements ModeController {
  readonly kind = 'practice';
  readonly localId = LOCAL_ID;
  readonly ruleset: Ruleset;
  readonly seed: number;
  readonly setUnlimited?: (on: boolean) => void;
  private readonly objectives: Objectives;
  private readonly patrols: Patrol[];
  private readonly rival: Rival;
  /** Downed actors and the time each gets back up. */
  private readonly downed = new Map<number, number>();
  private readonly view: ModeHud;
  private request: ModeRequest | null = null;
  private completedAt: number | null = null;
  readonly sections: readonly Section[];

  constructor(readonly sim: Sim) {
    this.ruleset = sim.ruleset;
    this.seed = sim.options.seed;
    const { targets } = sim.map.practice;
    this.patrols = targets.map((lane, i) => new Patrol(sim.actor(1 + i), lane));
    this.rival = new Rival(sim, sim.actor(1 + targets.length));
    this.equip();
    this.objectives = new Objectives(sim);
    this.sections = sectionsFor(sim.map, sim.ruleset);
    this.view = { kind: 'practice', objectives: this.objectives.views, current: 0, drill: null, banner: null };
    if (this.ruleset === 'build') this.setUnlimited = (on) => void (sim.options.unlimitedSalvage = on);
  }

  get unlimited(): boolean | undefined {
    return this.ruleset === 'build' ? this.sim.options.unlimitedSalvage === true : undefined;
  }

  /** Puts the player at a section with a fresh loadout, their own pieces cleared. */
  startSection(id: string): void {
    const section = this.sections.find((s) => s.id === id);
    if (!section) return;
    const { sim } = this;
    // A fallen mast cannot be stood back up, so a drill that needs one restarts the course.
    const { breakTower, liftTower } = sim.map.practice;
    const needs = section.objectives.includes('brace') ? breakTower : section.objectives.includes('lift') ? liftTower : null;
    if (needs !== null && sim.env.towers.find((t) => t.id === sim.map.towers[needs]?.id)?.phase !== 'standing') {
      this.request = { type: 'restart', newSeed: false, section: id };
      return;
    }
    if (section.objectives.includes('harvest')) sim.env.restoreNodes();
    for (const piece of [...sim.build.pieces.values()]) if (piece.owner === LOCAL_ID) sim.build.damage(piece.id, piece.maxHp, null);
    const me = sim.actor(LOCAL_ID);
    const floor = sim.world.groundAt(section.x, section.z, section.below, 0.4).y;
    revive(sim, me, v3(section.x, floor, section.z), section.yaw);
    this.equip();
    if (this.ruleset === 'build') me.inventory.salvage = section.salvage;
    this.downed.delete(LOCAL_ID);
    this.objectives.reopen(section.objectives);
    this.completedAt = null;
    this.view.current = this.objectives.current;
    this.view.banner = null;
  }

  commands(out: (ActorCommand | null)[]): void {
    for (const p of this.patrols) out[p.actor.id] = p.command();
    out[this.rival.actor.id] = this.rival.command(SIM_DT);
  }

  afterStep(events: GameEvent[]): void {
    this.objectives.update(events);
    for (const e of events) {
      if (e.type === 'switch' && e.actor === LOCAL_ID) {
        this.request = { type: 'switchRuleset', ruleset: this.sim.map.practice.switches[e.index]!.ruleset };
      } else if (e.type === 'eliminated') this.down(e.actor);
    }
    this.restore();
    this.view.current = this.objectives.current;
    this.view.banner = this.banner();
  }

  hud(): ModeHud {
    return this.view;
  }

  takeRequest(): ModeRequest | null {
    const request = this.request;
    this.request = null;
    return request;
  }

  botDebug(): BotDebug | null {
    return null;
  }

  botStats(): { thinkMs: number; pathQueries: number; pathMs: number } {
    return { thinkMs: 0, pathQueries: 0, pathMs: 0 };
  }

  private equip(): void {
    const me = this.sim.actor(LOCAL_ID);
    for (const item of loadout()) giveContent(this.sim, me, item);
  }

  /** Practice drops nothing: what spills from the fallen is swept up. */
  private down(actorId: number): void {
    this.downed.set(actorId, this.sim.match.time + PRACTICE.respawnDelay);
    for (const item of this.sim.loot.items.values()) if (item.source === 'elimination') this.sim.loot.remove(item.id);
  }

  private restore(): void {
    const { sim, rival } = this;
    // A rival that ends up in the gorge would never climb back to its routine.
    const lost = rival.actor.alive && rival.actor.pos.y < sim.map.practice.rival.spawn.y - 4;
    if (lost && !this.downed.has(rival.actor.id)) this.downed.set(rival.actor.id, sim.match.time);
    for (const [id, when] of this.downed) {
      if (sim.match.time < when) continue;
      this.downed.delete(id);
      const actor = sim.actor(id);
      if (id === LOCAL_ID) {
        revive(sim, actor, sim.map.practice.spawn, sim.map.practice.spawnYaw);
        this.equip();
        continue;
      }
      const puppet = id === rival.actor.id ? rival : this.patrols.find((p) => p.actor.id === id)!;
      revive(sim, actor, puppet.home, puppet.homeYaw);
      puppet.reset();
    }
  }

  private banner(): string | null {
    if (this.downed.has(LOCAL_ID)) return 'Down. Back to the start in a moment.';
    if (this.objectives.current >= 0) return null;
    this.completedAt ??= this.sim.match.time;
    return this.sim.match.time - this.completedAt < COMPLETE_BANNER ? 'Course complete. Keep practising, or restart.' : null;
  }
}

export function createPractice(map: MapData, opts: ModeOptions): ModeController {
  const { targets, rack, spawn, spawnYaw, rival } = map.practice;
  const puppets = [...targets.map((_, i) => `Target ${i + 1}`), 'Rival'];
  const sim = new Sim({
    map,
    ruleset: opts.ruleset,
    seed: opts.seed,
    mode: 'practice',
    players: [
      { name: LOCAL_NAME, isBot: false, variant: 0 },
      ...puppets.map((name, i) => ({ name, isBot: true, variant: i + 1 })),
    ],
    storm: false,
    drop: false,
    loot: false,
  });
  sim.placeActor(sim.actor(LOCAL_ID), spawn, spawnYaw);
  targets.forEach((lane, i) => sim.placeActor(sim.actor(1 + i), lane.a, 0));
  sim.placeActor(sim.actor(1 + targets.length), rival.spawn, rival.spawnYaw);
  for (const item of rack) sim.loot.add(item.pos, { ...item.content }, 'practice');
  return new PracticeMode(sim);
}
