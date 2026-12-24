/** Gear: weapons first, then ammo, healing and armour, from the ground, caches and (in Build) salvage piles. */
import { distXZ, v3, type Vec3 } from '../../shared/math';
import { pickupPreview } from '../../sim/combat/inventory';
import { findInteraction } from '../../sim/loot/loot';
import { CONSUMABLES, WEAPONS } from '../../sim/tuning';
import type { Actor, LootContent } from '../../sim/types';
import { armed, slotOf, weapons } from '../arms';
import type { Bot } from '../bot';
import type { Frame, Intent } from '../frame';
import { eyeOf } from '../perception';
import type { Goal } from './goal';
import { comingCircle } from './rotate';

interface Want {
  key: string;
  kind: 'item' | 'cache' | 'spot' | 'node';
  /** Loot id, cache index or node id. */
  ref: number;
  pos: Vec3;
  value: number;
}

/** How much a pickup is worth to someone carrying what `actor` carries. */
function worth(actor: Actor, content: LootContent, build: boolean): number {
  const held = weapons(actor);
  switch (content.kind) {
    case 'weapon': {
      const same = held.find((w) => w.stack.id === content.id);
      if (same) return content.rarity > same.stack.rarity ? 32 + content.rarity * 6 : 0;
      return held.length === 0 ? 100 : held.length === 1 ? 62 : held.length === 2 ? 40 : 0;
    }
    case 'ammo': {
      const gun = held.find((w) => WEAPONS[w.stack.id].ammo === content.ammo);
      if (!gun) return 0;
      const spare = actor.inventory.ammo[content.ammo];
      return spare < WEAPONS[gun.stack.id].magazine * 2 ? 46 : spare < WEAPONS[gun.stack.id].magazine * 5 ? 14 : 0;
    }
    case 'consumable': {
      const slot = slotOf(actor, content.id);
      const stack = slot >= 0 ? actor.inventory.slots[slot] : null;
      const count = stack?.kind === 'consumable' ? stack.count : 0;
      if (count >= Math.min(3, CONSUMABLES[content.id].maxStack)) return 0;
      if (slot < 0 && !actor.inventory.slots.includes(null)) return 0;
      // Healing is wanted badly by the hurt, plates by the unprotected.
      const need = content.id === 'mend' ? (actor.health < 60 ? 34 : 0) : actor.armor < 40 ? 10 : 0;
      return (content.id === 'mend' ? 46 : 40) - count * 9 + need;
    }
    case 'salvage':
      return build && actor.inventory.salvage < 150 ? 18 : 0;
  }
}

/** Value falls off with the walk. */
const discounted = (value: number, d: number): number => value / (1 + d / 28);

export class LootGoal implements Goal {
  readonly name = 'loot';
  reason = '';
  private want: Want | null = null;
  private since = 0;
  private nextPress = 0;
  private blocked: { key: string; since: number } | null = null;
  private readonly skip = new Set<string>();
  /** Loose items spotted so far. */
  private readonly seen = new Set<number>();
  private readonly visited = new Set<number>();

  score(bot: Bot, frame: Frame): number {
    if (frame.arena) return 0;
    const best = this.pick(bot, frame);
    if (best?.key !== this.want?.key) this.since = frame.time;
    this.want = best;
    if (!best) return 0;
    const d = distXZ(bot.actor.pos, best.pos);
    this.reason =
      best.kind === 'node' ? 'gathering salvage' : best.kind === 'cache' ? 'opening a cache' : best.kind === 'spot' ? 'searching for supplies' : 'picking up gear';
    // Unarmed, a weapon within a few steps even beats running.
    if (!armed(bot.actor)) return d < 7 && best.value >= 90 ? 86 : 78;
    return Math.min(52, discounted(best.value, d) * 1.2);
  }

  private pick(bot: Bot, frame: Frame): Want | null {
    const actor = bot.actor;
    const { sim } = frame;
    const build = sim.ruleset === 'build';
    const eye = eyeOf(actor);
    // Once the circle is moving, nothing beyond it is worth the trip.
    const circle = sim.storm && sim.storm.state.stage !== 'loot' ? comingCircle(sim) : null;
    const reachable = (p: Vec3) => !circle || distXZ(p, circle) < circle.radius;
    const wants: Want[] = [];
    // Cautious bots do not rummage next to someone they know about.
    const caution = 1 - bot.personality.risk;
    const threats = [...bot.senses.contacts.values()].filter((c) => c.knownAt <= frame.time && frame.time - c.updatedAt < 8);
    const appeal = (w: Want) =>
      discounted(w.value, distXZ(actor.pos, w.pos)) * (threats.some((c) => distXZ(c.pos, w.pos) < 20) ? 1 - caution * 0.7 : 1);

    for (const item of sim.loot.near(actor.pos, 34)) {
      const value = worth(actor, item.content, build);
      if (value > 0) wants.push({ key: `i${item.id}`, kind: 'item', ref: item.id, pos: item.pos, value });
    }
    const unarmed = !armed(actor);
    const hungry = unarmed || weapons(actor).length < 2 || (slotOf(actor, 'mend') < 0 && actor.health < 90);
    sim.loot.caches.forEach((c, index) => {
      if (!c.opened && distXZ(c.pos, actor.pos) < 55) {
        wants.push({ key: `c${index}`, kind: 'cache', ref: index, pos: c.pos, value: unarmed ? 90 : hungry ? 52 : 26 });
      }
    });
    if (build && actor.inventory.salvage < 100) {
      for (const node of sim.map.salvageNodes) {
        const state = sim.env.nodes.get(node.id);
        if (state?.destroyed || distXZ(node, actor.pos) > 45) continue;
        wants.push({ key: `n${node.id}`, kind: 'node', ref: node.id, pos: v3(node.x, node.y, node.z), value: 26 });
      }
    }

    // What was chosen stays on the list while it lasts, so the edge of a search radius cannot flicker it away.
    const held = this.want && !wants.some((w) => w.key === this.want!.key) ? this.still(this.want, bot, frame) : null;
    if (held) wants.push(held);

    let best: Want | null = null;
    let bestScore = 0;
    let checks = 0;
    wants.sort((a, b) => appeal(b) - appeal(a));
    for (const want of wants) {
      if (this.skip.has(want.key) || !reachable(want.pos)) continue;
      // Loose items have to be seen (or be underfoot) once; after that they are remembered.
      if (want.kind === 'item' && !this.seen.has(want.ref) && distXZ(actor.pos, want.pos) > 4) {
        if (checks++ >= 6) continue;
        if (!sim.world.segmentClear(eye, v3(want.pos.x, want.pos.y + 0.35, want.pos.z), 'sight')) continue;
      }
      if (want.kind === 'item') this.seen.add(want.ref);
      best = want;
      bestScore = appeal(want);
      break;
    }

    // Nothing obvious: walk the island's known supply points. A point once chosen is walked to,
    // so neither a nearer point nor, for the armed, something only just worth a detour can turn
    // the walk into going back and forth.
    const kept = this.want?.kind === 'spot' && !this.visited.has(this.want.ref) && reachable(this.want.pos) ? this.want : null;
    if ((unarmed || hungry) && (!best || bestScore < (unarmed ? 40 : kept ? 18 : 12))) {
      if (kept) return { ...kept, value: unarmed ? 70 : 20 };
      const spots = sim.map.lootSpots;
      let near: Want | null = null;
      let nearest = unarmed ? Infinity : 70;
      for (let i = 0; i < spots.length; i++) {
        const s = spots[i]!;
        const d = distXZ(s, actor.pos);
        if (d >= nearest || this.visited.has(i) || !reachable(v3(s.x, s.y, s.z))) continue;
        if (d < 3) {
          this.visited.add(i);
          continue;
        }
        near = { key: `s${i}`, kind: 'spot', ref: i, pos: v3(s.x, s.y, s.z), value: unarmed ? 70 : 20 };
        nearest = d;
      }
      if (near) return near;
    }
    return best;
  }

  /** The wanted thing as it stands now, or null if it is gone or no longer of use. */
  private still(want: Want, bot: Bot, frame: Frame): Want | null {
    const { sim } = frame;
    const actor = bot.actor;
    const build = sim.ruleset === 'build';
    if (want.kind === 'item') {
      const item = sim.loot.items.get(want.ref);
      const value = item ? worth(actor, item.content, build) : 0;
      return value > 0 ? { ...want, value } : null;
    }
    if (want.kind === 'cache') return sim.loot.caches[want.ref]!.opened ? null : want;
    if (want.kind === 'node') return actor.inventory.salvage < 100 && !sim.env.nodes.get(want.ref)?.destroyed ? want : null;
    return null;
  }

  act(bot: Bot, frame: Frame, intent: Intent): void {
    const want = this.want;
    if (!want) return;
    const actor = bot.actor;
    const { sim, time } = frame;
    this.tidy(actor, intent);
    const d = distXZ(actor.pos, want.pos);
    if (time - this.since > 14 + d / 4) return this.giveUp(want);
    if (want.kind === 'item' && !sim.loot.items.has(want.ref)) {
      this.want = null;
      return;
    }

    const item = want.kind === 'item' ? sim.loot.items.get(want.ref)! : null;
    // Ammo and salvage are swept up by walking over them.
    const swept = item?.content.kind === 'ammo' || item?.content.kind === 'salvage' || want.kind === 'spot';
    const reach = swept ? 0.8 : want.kind === 'node' ? 1.9 : 1.6;
    if (d > reach || Math.abs(actor.pos.y - want.pos.y) > 2) {
      const state = bot.travel.go(frame, actor, intent, want.pos, { radius: reach * 0.8, sprint: d > 10 });
      if (state === 'failed') this.giveUp(want);
      if (d > 4) return;
    }
    intent.look = v3(want.pos.x, want.pos.y + (want.kind === 'item' ? 0.3 : 0.8), want.pos.z);
    if (want.kind === 'spot') {
      if (d <= reach) {
        this.visited.add(want.ref);
        this.want = null;
      }
      return;
    }
    if (d > 2.3 || time < this.nextPress) return;
    if (want.kind === 'node') {
      intent.engage = 'none';
      intent.buttons.meleePressed = true;
      this.nextPress = time + 0.6;
      if (sim.env.nodes.get(want.ref)?.destroyed || actor.inventory.salvage >= 150) this.want = null;
      return;
    }

    // Take whatever useful thing the hands reach first; a pile is emptied one by one.
    const found = findInteraction(sim, actor);
    const lying = found?.kind === 'loot' ? sim.loot.items.get(found.id) : undefined;
    const useful = lying ? worth(actor, lying.content, sim.ruleset === 'build') > 0 : found?.kind === 'cache';
    if (!useful) {
      // Something else is closer to hand: face the one wanted, and give up if that is not enough.
      if (this.blocked?.key !== want.key) this.blocked = { key: want.key, since: time };
      else if (time - this.blocked.since > 1.5) this.giveUp(want);
      return;
    }
    this.blocked = null;
    if (lying && this.makeRoom(actor, lying.id, frame, intent)) return;
    intent.buttons.interactPressed = true;
    this.nextPress = time + 0.45;
  }

  /** When taking it would swap out the weapon in hand, hold the one worth losing first. */
  private makeRoom(actor: Actor, lootId: number, frame: Frame, intent: Intent): boolean {
    if (pickupPreview(frame.sim, actor, lootId)?.action !== 'replace') return false;
    const content = frame.sim.loot.items.get(lootId)!.content;
    const held = weapons(actor);
    const lose =
      held.find((w) => content.kind === 'weapon' && w.stack.id === content.id) ??
      held.sort((a, b) => a.stack.rarity - b.stack.rarity)[0];
    if (!lose) {
      this.giveUp(this.want!);
      return true;
    }
    if (actor.inventory.active === lose.slot) return false;
    intent.buttons.selectSlot = lose.slot;
    return true;
  }

  /** Throws away what only clutters: a duplicate weapon of lower rarity, or a second stack crowding out a third gun. */
  private tidy(actor: Actor, intent: Intent): void {
    const held = weapons(actor);
    const worse = held.find((w) =>
      held.some((o) => o !== w && o.stack.id === w.stack.id && (o.stack.rarity > w.stack.rarity || (o.stack.rarity === w.stack.rarity && o.slot < w.slot))),
    );
    let drop = worse?.slot;
    const { slots } = actor.inventory;
    if (drop === undefined && held.length < 3 && !slots.includes(null)) {
      const stacks = slots.flatMap((s, slot) => (s?.kind === 'consumable' ? [{ id: s.id, count: s.count, slot }] : []));
      drop = stacks.find((a) => stacks.some((b) => b.id === a.id && (b.count > a.count || (b.count === a.count && b.slot < a.slot))))?.slot;
    }
    if (drop !== undefined) intent.buttons.inventoryOps = [{ op: 'drop', slot: drop }];
  }

  private giveUp(want: Want): void {
    this.skip.add(want.key);
    if (want.kind === 'spot') this.visited.add(want.ref);
    this.want = null;
  }
}
