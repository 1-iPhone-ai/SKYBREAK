/** In-match HUD: lays out the parts and routes sim events to their visible cues. */
import { distXZ } from '../../shared/math';
import { WEAPONS } from '../../sim/tuning';
import type { GameEvent } from '../../sim/events';
import { h, setClass, show } from '../dom';
import type { UiEnv } from '../env';
import { itemName } from '../text';
import type { MapLayers } from '../map/draw';
import { Minimap } from '../map/minimap';
import { BuildHud } from './build';
import { Compass } from './compass';
import { Cues } from './cues';
import { BotPanel, PerfPanel } from './dev';
import type { Frame } from './frame';
import { AmmoPanel, Hotbar } from './hotbar';
import { Labels } from './labels';
import { MatchInfo } from './match';
import { Prompts } from './prompts';
import { Reticle } from './reticle';
import { DrillPanel, Objectives, SpectateBar } from './side';
import { StormPanel } from './storm';
import { Vitals } from './vitals';

const CANCEL_REASON: Record<string, string> = {
  sprint: 'you started sprinting',
  switched: 'you switched items',
  melee: 'you swung the pick',
  movement: 'you moved into an action',
  full: 'already full',
  damaged: 'you were hit',
};

const PHASE_TEXT: Record<string, string> = {
  warn: 'New safe zone marked',
  close: 'The storm is closing in',
  final: 'Final squeeze: the zone is collapsing',
  closed: 'The storm has closed',
};

export class Hud {
  readonly el: HTMLElement;
  private readonly minimap: Minimap;
  private readonly storm = new StormPanel();
  private readonly compass = new Compass();
  private readonly match = new MatchInfo();
  private readonly vitals = new Vitals();
  private readonly hotbar = new Hotbar();
  private readonly ammo = new AmmoPanel();
  private readonly reticle = new Reticle();
  private readonly cues = new Cues();
  private readonly prompts = new Prompts();
  private readonly build = new BuildHud();
  private readonly labels = new Labels();
  private readonly objectives = new Objectives();
  private readonly drill = new DrillPanel();
  private readonly spectate: SpectateBar;
  private readonly perf = new PerfPanel();
  private readonly bot = new BotPanel();
  private readonly combat: HTMLElement;
  private readonly bottom: HTMLElement;
  private readonly bottomLeft: HTMLElement;
  private readonly bottomRight: HTMLElement;
  /** On touch the thumbs cover the bottom corners, so health and ammo sit above the hotbar. */
  private readonly status = h('div', 'sb-status');
  private promptStacked = false;
  private touch = false;

  constructor(env: UiEnv, layers: MapLayers) {
    this.minimap = new Minimap(layers);
    this.spectate = new SpectateBar(env);
    this.combat = h('div', 'sb-hud-combat', this.reticle.el, this.build.failure, this.build.target, this.prompts.interact, this.prompts.brace);
    this.bottom = h('div', 'sb-bc', this.prompts.toasts, this.prompts.hint, this.spectate.el, this.build.el, this.hotbar.el);
    this.bottomLeft = h('div', 'sb-bl', this.vitals.el);
    this.bottomRight = h('div', 'sb-br', this.ammo.el);
    this.el = h(
      'div',
      { class: 'sb-hud', attrs: { 'aria-label': 'Match display' } },
      this.cues.edges,
      this.labels.el,
      this.combat,
      // Outside the combat layer: damage and sound cues stay up over the map and inventory.
      this.cues.el,
      h('div', 'sb-tl', this.minimap.el, this.storm.el, this.bot.el),
      h('div', 'sb-tc', this.compass.el, this.prompts.tower, this.storm.warning, this.prompts.banner),
      h('div', 'sb-tr', this.match.el, this.objectives.el, this.drill.el, this.perf.el),
      this.bottomLeft,
      this.bottom,
      this.bottomRight,
    );
  }

  reset(): void {
    this.match.reset();
    this.cues.reset();
    this.reticle.reset();
    this.prompts.reset();
    this.build.reset();
    this.minimap.reset();
  }

  handleEvents(events: GameEvent[], f: Frame): void {
    const me = f.viewer.id;
    const struck = new Set<number>();
    for (const e of events) if (e.type === 'hit' && e.attacker === me && e.actor !== me) struck.add(e.actor);
    for (const e of events) this.handleEvent(e, f, struck);
  }

  private handleEvent(e: GameEvent, f: Frame, struck: Set<number>): void {
    const me = f.viewer.id;
    switch (e.type) {
      case 'hit': {
        if (e.attacker === me && e.actor !== me) {
          this.reticle.hit(e.headshot ? 'head' : e.layer, e.amount, f.time);
        }
        if (e.actor === me) {
          const record = f.viewer.lastHits[f.viewer.lastHits.length - 1];
          const directional = e.cause === 'weapon' || e.cause === 'melee';
          const source = directional ? (record?.from === e.attacker ? record.sourcePos : (e.attacker !== null ? f.sim.actors[e.attacker]?.pos : null)) : null;
          this.cues.damaged(source ?? null, f.time);
        }
        break;
      }
      case 'armorBreak':
        if (e.actor === me) {
          this.vitals.armorBroken(e.layer, f.time);
          this.cues.shieldBroken(e.layer);
        } else if (struck.has(e.actor)) this.reticle.hit('break', 0, f.time);
        break;
      case 'eliminated':
        this.match.push(e, f.sim, f.ctx.localId, f.time);
        if (e.by === me && e.actor !== me) {
          this.reticle.hit('elim', 0, f.time);
          this.reticle.eliminated(f.sim.actors[e.actor]?.name ?? 'opponent', f.time);
        }
        break;
      case 'shot':
      case 'footstep':
      case 'land':
      case 'slide':
      case 'mantle':
      case 'swim':
      case 'splash':
      case 'pieceDestroyed':
      case 'destructibleDestroyed':
        this.cues.hear(e, f);
        break;
      case 'towerWarning': {
        this.cues.hear(e, f);
        const tower = f.sim.map.towers.find((t) => t.id === e.tower);
        if (tower) this.prompts.toast(`${tower.name} is falling`, f.time, 'warn');
        break;
      }
      case 'towerFallen': {
        this.cues.hear(e, f);
        const fall = f.sim.map.towers.find((t) => t.id === e.tower)?.falls[e.direction];
        if (fall && distXZ(f.viewer.pos, e.pos) < 220) this.prompts.toast(`${fall.name} is now crossable`, f.time);
        break;
      }
      case 'pickup': {
        if (e.actor !== me) break;
        const c = e.content;
        if (c.kind === 'ammo' || c.kind === 'salvage') this.ammo.gained(`+${c.count} ${itemName(c).toLowerCase()}`, f.time);
        break;
      }
      case 'harvest':
        if (e.actor === me) this.ammo.gained(`+${e.amount} salvage`, f.time);
        break;
      case 'notice':
        if (e.actor === me) this.prompts.toast(e.text, f.time);
        break;
      case 'useCancel':
        if (e.actor === me) this.prompts.toast(`Item use cancelled: ${CANCEL_REASON[e.reason] ?? e.reason}`, f.time, 'warn');
        break;
      case 'dryfire': {
        if (e.actor !== me) break;
        const item = f.viewer.inventory.slots[f.viewer.inventory.active];
        const empty = item?.kind === 'weapon' && f.viewer.inventory.ammo[WEAPONS[item.id].ammo] === 0;
        this.prompts.toast(empty ? 'Out of ammo for this weapon' : 'Magazine empty', f.time, 'warn');
        break;
      }
      case 'buildReject':
        if (e.actor === me) this.build.reject(e.reason, f.time);
        break;
      case 'stormPhase':
        this.prompts.toast(PHASE_TEXT[e.stage] ?? 'Storm update', f.time, e.stage === 'warn' ? 'info' : 'warn');
        break;
    }
  }

  /** Touch moves health and ammo up beside each other and restyles the HUD. */
  private arrange(touch: boolean): void {
    if (touch === this.touch) return;
    this.touch = touch;
    setClass(this.el, 'is-touch', touch);
    if (touch) {
      this.status.append(this.vitals.el, this.ammo.el);
      this.bottom.insertBefore(this.status, this.hotbar.el);
    } else {
      this.status.remove();
      this.bottomLeft.append(this.vitals.el);
      this.bottomRight.append(this.ammo.el);
    }
  }

  /** A tall bottom stack reaches up to the crosshair, so the pickup prompt joins it. */
  private stackPrompt(stacked: boolean): void {
    if (stacked === this.promptStacked) return;
    this.promptStacked = stacked;
    if (stacked) this.bottom.insertBefore(this.prompts.interact, this.build.el);
    else this.combat.insertBefore(this.prompts.interact, this.prompts.brace);
  }

  update(f: Frame): void {
    const a = f.viewer;
    setClass(this.el, 'is-spectating', f.ctx.spectating);
    setClass(this.el, 'is-overlay', f.overlay !== null);
    setClass(this.el, 'is-dead', !a.alive);
    show(this.combat, f.overlay === null);
    const touch = f.ctx.input.device() === 'touch';
    const building = a.mode === 'build' || a.mode === 'edit';
    setClass(this.el, 'is-building', building);
    this.arrange(touch);
    this.stackPrompt(touch || building);
    this.vitals.update(f);
    this.prompts.update(f);
    const p = this.prompts.prompt;
    const replace = p?.action === 'replace' ? p.slot : null;
    const target = p && (p.action === 'take' || p.action === 'stack') && p.slot >= 0 ? p.slot : null;
    this.hotbar.update(f, replace, target);
    this.ammo.update(f);
    this.build.update(f);
    this.reticle.update(f);
    this.cues.update(f);
    this.compass.update(f);
    this.storm.update(f);
    this.match.update(f);
    this.minimap.update(f);
    this.labels.update(f);
    this.objectives.update(f, f.ctx.mode);
    this.drill.update(f, f.ctx.mode.drill);
    this.spectate.update(f);
    this.perf.update(f);
    this.bot.update(f);
  }
}
