/**
 * Screen-space warnings around the centre: damage direction arcs, coarse sound
 * indicators (as far as bots would hear; never exact positions) and edge flashes
 * for damage, broken shields, low health and the storm.
 */
import type { Vec3 } from '../../shared/math';
import type { GameEvent } from '../../sim/events';
import { h, pulse, setClass, setStyle, show } from '../dom';
import { crackIcon, shotIcon, stepsIcon, towerIcon } from '../icons';
import { relativeAngle, sectorAngle, soundCue, type CueKind, type XZ } from '../logic';
import type { Frame } from './frame';

const ARC_TIME = 1.4;
const CUE_TIME: Record<CueKind, number> = { step: 0.9, shot: 1.2, break: 1.8, tower: 3 };
const CUE_ICON: Record<CueKind, () => string> = { step: stepsIcon, shot: shotIcon, break: crackIcon, tower: towerIcon };

interface Arc {
  el: HTMLElement;
  source: XZ;
  until: number;
}

interface Cue {
  el: HTMLElement;
  kind: CueKind;
  sector: number;
  pos: Vec3;
  strength: number;
  until: number;
}

export class Cues {
  readonly el: HTMLElement;
  readonly edges: HTMLElement;
  private readonly arcBox = h('div', 'sb-arcs');
  private readonly ringBox = h('div', 'sb-sounds');
  private readonly hurt = h('div', 'sb-edge sb-edge-hurt');
  private readonly shield = h('div', 'sb-edge sb-edge-shield');
  private readonly low = h('div', 'sb-edge sb-edge-low');
  private readonly storm = h('div', 'sb-edge sb-edge-storm');
  private arcs: Arc[] = [];
  private cues: Cue[] = [];

  constructor() {
    this.el = h('div', 'sb-cues', this.ringBox, this.arcBox);
    this.edges = h('div', 'sb-edges', this.storm, this.low, this.hurt, this.shield);
  }

  /** Damage from a direction; storm and falls only flash. */
  damaged(source: Vec3 | null, time: number): void {
    pulse(this.hurt, 'sb-flash');
    if (!source) return;
    let arc = this.arcs.find((a) => Math.hypot(a.source.x - source.x, a.source.z - source.z) < 3);
    if (!arc) {
      arc = { el: h('div', 'sb-arc'), source: { x: source.x, z: source.z }, until: 0 };
      this.arcs.push(arc);
      this.arcBox.append(arc.el);
      if (this.arcs.length > 6) this.arcs.shift()!.el.remove();
    }
    arc.source = { x: source.x, z: source.z };
    arc.until = time + ARC_TIME;
  }

  shieldBroken(layer: 'armor' | 'overshield'): void {
    this.shield.dataset.layer = layer;
    pulse(this.shield, 'sb-flash');
  }

  /** Adds or refreshes a directional sound indicator for an audible event. */
  hear(e: GameEvent, f: Frame): void {
    const cue = soundCue(e, f.viewer, (a, b) => f.sim.world.segmentClear(a, b, 'sight'));
    if (!cue) return;
    const sector = sectorAngle(relativeAngle(0, f.viewer.pos, cue.pos));
    let c = this.cues.find((x) => x.kind === cue.kind && Math.abs(x.sector - sector) < 0.01);
    if (!c) {
      const el = h('div', `sb-sound sb-sound-${cue.kind}`, h('span', 'sb-sound-arc'), h('span', { class: 'sb-sound-icon', html: CUE_ICON[cue.kind]() }));
      el.dataset.kind = cue.kind;
      c = { el, kind: cue.kind, sector, pos: cue.pos, strength: 0, until: 0 };
      this.cues.push(c);
      this.ringBox.append(el);
      if (this.cues.length > 8) this.cues.shift()!.el.remove();
    }
    c.pos = cue.pos;
    c.strength = Math.max(c.strength, cue.strength);
    c.until = f.time + CUE_TIME[cue.kind];
    pulse(c.el, 'sb-pop');
  }

  reset(): void {
    this.arcBox.replaceChildren();
    this.ringBox.replaceChildren();
    this.arcs = [];
    this.cues = [];
  }

  update(f: Frame): void {
    const from = f.viewer.pos;
    this.arcs = this.arcs.filter((a) => {
      if (f.time > a.until) {
        a.el.remove();
        return false;
      }
      const angle = relativeAngle(f.ctx.viewYaw, from, a.source);
      setStyle(a.el, 'transform', `translate(-50%, -50%) rotate(${angle.toFixed(3)}rad)`);
      setStyle(a.el, 'opacity', Math.min(1, (a.until - f.time) / (ARC_TIME * 0.6)).toFixed(2));
      return true;
    });
    this.cues = this.cues.filter((c) => {
      if (f.time > c.until) {
        c.el.remove();
        return false;
      }
      // Coarse direction only: snap to one of sixteen sectors.
      const angle = sectorAngle(relativeAngle(f.ctx.viewYaw, from, c.pos));
      setStyle(c.el, '--sb-angle', `${angle.toFixed(3)}rad`);
      const fade = Math.min(1, (c.until - f.time) / 0.4);
      setStyle(c.el, 'opacity', (fade * (0.45 + 0.55 * c.strength)).toFixed(2));
      setClass(c.el, 'is-near', c.strength > 0.6);
      return true;
    });
    const a = f.viewer;
    show(this.low, a.alive && a.health <= 30);
    const stormy = !!f.sim.storm && a.alive && a.move !== 'transport' && f.sim.storm.isOutside(a.pos.x, a.pos.z);
    show(this.storm, stormy);
  }
}
