/**
 * Contextual text around the reticle: the interaction prompt, the collapse
 * preview card, tower-fall warnings, travel hints, mode banners and toasts.
 */
import { describePrompt, type InteractionPrompt } from '../../sim/loot/loot';
import { canExitFlight } from '../../sim/match/flight';
import { heightAboveGround } from '../../sim/movement/physics';
import { MOVEMENT, RARITY, TOWER } from '../../sim/tuning';
import { wrapAngle, yawFromDir } from '../../shared/math';
import type { InputAction } from '../../input/types';
import { h, icon, pulse, setClass, setStyle, setText, show } from '../dom';
import { glyphFor } from '../env';
import { arrowIcon, towerIcon, warnIcon } from '../icons';
import { footprintExit, interactControl } from '../logic';
import { glyph } from '../widgets';
import type { Frame } from './frame';

const TOAST_TIME = 2.6;

const VERB: Record<InteractionPrompt['action'], string> = {
  take: 'Take',
  stack: 'Stack',
  replace: 'Swap for',
  full: 'Stack full',
  open: 'Open',
  door: '',
  switch: '',
};

/** Height over the ground or water below, in 5 m steps so the line is not rewritten every frame. */
const altitude = (f: Frame) => Math.max(0, Math.round(heightAboveGround(f.sim.world, f.viewer.pos) / 5) * 5);

/** Where to stand relative to a heading, as a CSS rotation. */
const rotation = (viewYaw: number, dx: number, dz: number) => `rotate(${wrapAngle(viewYaw - yawFromDir(dx, dz)).toFixed(3)}rad)`;

export class Prompts {
  /** Under the reticle. */
  readonly interact: HTMLElement;
  /** Collapse preview while aiming at a brace. */
  readonly brace: HTMLElement;
  /** Tower fall warning. */
  readonly tower: HTMLElement;
  readonly banner = h('div', { class: 'sb-banner', attrs: { role: 'status' } });
  readonly hint = h('div', 'sb-hint-line');
  readonly toasts = h('div', { class: 'sb-toasts', attrs: { role: 'status', 'aria-live': 'polite' } });

  private readonly key = glyph('', 'sb-interact-key');
  private readonly verb = h('span', 'sb-interact-verb');
  private readonly name = h('b', 'sb-interact-name');
  private readonly tag = h('span', 'sb-rarity-tag');
  private readonly count = h('span', 'sb-interact-count');
  private readonly replace = h('div', 'sb-interact-replace');

  private readonly braceSymbol = h('span', 'sb-brace-symbol');
  private readonly braceTitle = h('b', 'sb-brace-title');
  private readonly braceName = h('span', 'sb-brace-name');
  private readonly braceHint = h('p', 'sb-brace-hint');
  private readonly braceHp = h('span', 'sb-brace-fill');
  private readonly braceArrow = h('span', 'sb-arrow', icon(arrowIcon()));

  private readonly towerText = h('span', 'sb-tower-text');
  private readonly towerArrow = h('span', 'sb-arrow', icon(arrowIcon()));

  private entries: { el: HTMLElement; until: number; text: string }[] = [];
  private lastHint = '';
  /** Pickup preview for the current frame (the hotbar highlights its slot). */
  prompt: InteractionPrompt | null = null;

  constructor() {
    this.interact = h(
      'div',
      { class: 'sb-interact', attrs: { role: 'status' } },
      h('div', 'sb-interact-row', this.key, this.verb, this.name, this.tag, this.count),
      this.replace,
    );
    this.brace = h(
      'div',
      'sb-brace',
      h('div', 'sb-brace-head', this.braceSymbol, h('div', 'sb-brace-titles', this.braceTitle, this.braceName), this.braceArrow),
      h('div', 'sb-brace-bar', this.braceHp),
      this.braceHint,
    );
    this.tower = h(
      'div',
      { class: 'sb-tower-warning', attrs: { role: 'alert' } },
      icon(towerIcon(), 'sb-tower-icon'),
      h('div', 'sb-tower-body', h('b', 'sb-tower-title', 'Tower falling'), this.towerText),
      this.towerArrow,
    );
    for (const el of [this.interact, this.brace, this.tower, this.banner, this.hint]) show(el, false);
  }

  toast(text: string, time: number, tone: 'info' | 'warn' = 'info'): void {
    const same = this.entries.find((e) => e.text === text);
    if (same) {
      same.until = time + TOAST_TIME;
      pulse(same.el, 'sb-pop');
      return;
    }
    const el = h('div', `sb-toast is-${tone}`, tone === 'warn' ? icon(warnIcon()) : null, text);
    this.toasts.append(el);
    pulse(el, 'sb-pop');
    this.entries.push({ el, text, until: time + TOAST_TIME });
    while (this.entries.length > 3) this.entries.shift()!.el.remove();
  }

  reset(): void {
    this.entries = [];
    this.toasts.replaceChildren();
    this.lastHint = '';
    this.prompt = null;
  }

  update(f: Frame): void {
    this.updateInteract(f);
    this.updateBrace(f);
    this.updateTower(f);
    show(this.banner, !!f.ctx.mode.banner && f.overlay === null);
    setText(this.banner, f.ctx.mode.banner ?? '');
    this.updateHint(f);
    while (this.entries.length && f.time > this.entries[0]!.until) this.entries.shift()!.el.remove();
  }

  private updateInteract(f: Frame): void {
    const a = f.viewer;
    const p = f.self && a.alive && f.overlay === null ? describePrompt(f.sim, a) : null;
    show(this.interact, !!p);
    this.prompt = null;
    if (!p) return;
    const control = interactControl(a.mode, f.ctx.input);
    // The hotbar previews the pickup only when a button would actually do it.
    if (!control.blocked) this.prompt = p;
    const item = p.target.kind === 'loot' ? f.sim.loot.items.get(p.target.id)?.content : undefined;
    const full = p.action === 'full';
    show(this.key, !full && control.key !== '');
    setText(this.key, control.key);
    setClass(this.interact, 'is-full', full);
    setText(this.verb, VERB[p.action]);
    show(this.verb, VERB[p.action] !== '');
    setText(this.name, p.name);
    const rarity = p.rarity;
    show(this.tag, rarity !== null);
    if (rarity !== null) setText(this.tag, RARITY[rarity].name);
    for (let r = 0; r < 3; r++) setClass(this.interact, `rarity-${r}`, rarity === r);
    const countText =
      p.count === null ? '' : item?.kind === 'weapon' ? `${p.count} loaded` : item?.kind === 'consumable' ? `×${p.count}` : `${p.count}`;
    setText(this.count, countText);
    let replace = '';
    if (full) replace = 'Use or drop one first';
    else if (control.blocked) replace = control.blocked;
    else if (p.action === 'replace' && p.replacing) replace = `Drops ${p.replacing} from slot ${p.slot + 1}`;
    else if (p.action === 'take' && p.slot >= 0) replace = `Goes into slot ${p.slot + 1}`;
    else if (p.action === 'stack' && p.slot >= 0) replace = `Adds to slot ${p.slot + 1}`;
    setText(this.replace, replace);
    show(this.replace, replace !== '');
  }

  private updateBrace(f: Frame): void {
    const a = f.viewer;
    const env = f.sim.env;
    const aim = f.self && a.alive && f.overlay === null && a.mode !== 'edit' ? env.aimedBrace(a) : null;
    const info = aim ? env.braceInfo(aim.tower, aim.brace) : null;
    const state = aim ? env.towers.find((t) => t.id === aim.tower) : undefined;
    const visible = !!info && state?.phase === 'standing';
    show(this.brace, visible);
    if (!visible || !info || !state) return;
    setText(this.braceSymbol, info.symbol);
    this.braceSymbol.dataset.brace = String(info.brace);
    setText(this.braceTitle, info.label);
    setText(this.braceName, `Break it: mast falls to form the ${info.name}`);
    setText(this.braceHint, info.hint);
    setStyle(this.braceHp, 'transform', `scaleX(${Math.max(0, state.braceHp[info.brace] / TOWER.braceHp).toFixed(3)})`);
    const start = info.path[0];
    const end = info.path[info.path.length - 1];
    show(this.braceArrow, !!start && !!end);
    if (start && end) setStyle(this.braceArrow, 'transform', rotation(f.ctx.viewYaw, end.x - start.x, end.z - start.z));
  }

  private updateTower(f: Frame): void {
    const a = f.viewer;
    // Shown over the map and inventory too.
    const warning = a.alive ? f.sim.env.fallWarning(a.pos) : null;
    show(this.tower, !!warning);
    if (!warning) return;
    const info = f.sim.env.braceInfo(warning.tower, warning.direction);
    const exit = info ? footprintExit(a.pos.x, a.pos.z, info.footprint) : null;
    const time = Math.max(0, warning.timeLeft).toFixed(1);
    setText(this.towerText, exit ? `${time} s · ${Math.ceil(exit.distance)} m to clear ground` : `${time} s · move clear`);
    show(this.towerArrow, !!exit);
    if (exit) setStyle(this.towerArrow, 'transform', rotation(f.ctx.viewYaw, exit.dx, exit.dz));
  }

  private updateHint(f: Frame): void {
    const a = f.viewer;
    const input = f.ctx.input;
    const key = (action: InputAction) => glyphFor(input, action, 'combat');
    let parts: [string, string][] = [];
    if (f.self && a.alive && f.overlay === null) {
      if (a.move === 'transport') {
        parts.push(canExitFlight(f.sim) ? [key('jump'), 'Drop'] : ['', 'The drop door opens shortly']);
        parts.push([key('map'), 'Map and waypoint']);
      } else if (a.move === 'freefall') {
        parts = [
          ['', `${altitude(f)} m up · wingsuit opens itself at ${MOVEMENT.autoDeployAgl} m`],
          [key('jump'), 'Deploy wingsuit'],
          ['', 'Look down and push forward to dive'],
        ];
      } else if (a.move === 'glide') {
        parts = [
          ['', `${altitude(f)} m up`],
          ['', 'Push forward and look down to dive · pull back to brake'],
        ];
      } else if (a.move === 'air' && a.deployWindow > 0 && a.inUpdraft) {
        parts = [[key('jump'), 'Open wingsuit']];
      } else if (a.move === 'swim') {
        parts = [['', 'Swimming · weapons stowed']];
      }
    }
    const signature = parts.map((p) => p.join(':')).join('|');
    show(this.hint, parts.length > 0);
    if (signature === this.lastHint) return;
    this.lastHint = signature;
    this.hint.replaceChildren(...parts.map(([k, text]) => h('span', 'sb-hint', k && input.device() !== 'touch' ? glyph(k) : null, text)));
  }
}
