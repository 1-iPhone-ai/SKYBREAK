/** Top right: contestants left, eliminations, ruleset badge and the elimination feed. */
import { MELEE } from '../../sim/tuning';
import type { GameEvent } from '../../sim/events';
import type { Sim } from '../../sim/sim';
import type { WeaponId } from '../../sim/types';
import { h, icon, setClass, setText, show } from '../dom';
import { aliveIcon, elimIcon, pickIcon, stormIcon, towerIcon, warnIcon, weaponIcon } from '../icons';
import { causeText } from '../text';
import type { Frame } from './frame';

const FEED_TIME = 6;
const FEED_MAX = 5;

type Elimination = Extract<GameEvent, { type: 'eliminated' }>;

function causeMarkup(cause: Elimination['cause'], weapon: WeaponId | null): string {
  if (weapon && cause === 'weapon') return weaponIcon(weapon);
  if (cause === 'melee') return pickIcon();
  if (cause === 'storm') return stormIcon();
  if (cause === 'crush') return towerIcon();
  return warnIcon();
}

export class MatchInfo {
  readonly el: HTMLElement;
  private readonly alive = h('b', 'sb-count-value');
  private readonly elims = h('b', 'sb-count-value');
  private readonly mode = h('span', 'sb-mode-badge');
  private readonly feed = h('ol', { class: 'sb-feed', attrs: { 'aria-label': 'Elimination feed' } });
  private readonly entries: { el: HTMLElement; until: number }[] = [];
  private readonly counts: HTMLElement;

  constructor() {
    this.counts = h(
      'div',
      'sb-counts',
      h('span', { class: 'sb-count sb-count-alive', attrs: { title: 'Contestants left' } }, icon(aliveIcon()), this.alive, h('span', 'sb-count-label', 'alive')),
      h('span', { class: 'sb-count sb-count-elims', attrs: { title: 'Your eliminations' } }, icon(elimIcon()), this.elims, h('span', 'sb-count-label', 'elims')),
    );
    this.el = h('div', 'sb-match', h('div', 'sb-match-row', this.counts, this.mode), this.feed);
  }

  push(e: Elimination, sim: Sim, localId: number, time: number): void {
    const name = (id: number) => (id === localId ? 'You' : (sim.actors[id]?.name ?? 'Unknown'));
    const victim = name(e.actor);
    const killer = e.by !== null && e.by !== e.actor ? name(e.by) : null;
    const el = h(
      'li',
      'sb-feed-item',
      killer ? h('span', 'sb-feed-killer', killer) : null,
      h('span', { class: 'sb-feed-cause', attrs: { title: causeText(e.cause, e.weapon), 'aria-label': causeText(e.cause, e.weapon) } }, icon(causeMarkup(e.cause, e.weapon))),
      e.headshot ? h('span', 'sb-feed-head', 'Head') : null,
      h('span', 'sb-feed-victim', victim),
      killer ? null : h('span', 'sb-feed-note', causeNote(e.cause)),
    );
    setClass(el, 'is-own', e.by === localId);
    setClass(el, 'is-loss', e.actor === localId);
    this.feed.append(el);
    this.entries.push({ el, until: time + FEED_TIME });
    while (this.entries.length > FEED_MAX) this.entries.shift()!.el.remove();
  }

  reset(): void {
    this.entries.length = 0;
    this.feed.replaceChildren();
  }

  update(f: Frame): void {
    const drill = f.sim.options.mode === 'drill';
    const practice = f.sim.options.mode === 'practice';
    show(this.counts, !practice);
    setText(this.alive, String(f.sim.match.aliveCount));
    setText(this.elims, String(f.viewer.stats.eliminations));
    setText(this.mode, `${f.sim.ruleset === 'build' ? 'Build' : 'Zero Build'}${practice ? ' · Practice' : drill ? ' · 1v1' : ''}`);
    this.mode.dataset.ruleset = f.sim.ruleset;
    while (this.entries.length && f.time > this.entries[0]!.until) this.entries.shift()!.el.remove();
  }
}

function causeNote(cause: Elimination['cause']): string {
  if (cause === 'storm') return 'lost to the storm';
  if (cause === 'fall') return 'fell';
  if (cause === 'crush') return 'was crushed';
  if (cause === 'melee') return MELEE.name;
  return '';
}
