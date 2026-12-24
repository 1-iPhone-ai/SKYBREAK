/**
 * Web Audio playback of the game's sound effects: buses and mute, positional
 * mixing with cover muffling, looping heal hum, polyphony and rate limits.
 * Clips are local files listed in audio/manifest.json; anything missing is
 * reported and simply stays silent.
 */
import type { Settings } from '../app/settings';
import type { Vec3 } from '../shared/math';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import type { Collider } from '../sim/world/collider';
import { CLIP_NAMES, type ClipName } from './clips';
import { cuesForEvent, healLoopCue, loopStopFor, uiCue, type ColliderRef, type Cue, type VoiceGroup } from './cues';
import { busGain, computeMix, type MixInput } from './mix';
import type { AudioEngine, Listener, UiSound } from './types';

export interface AudioOptions {
  /** Folder that holds `audio/`; defaults to the document base (vite base './'). */
  baseUrl?: string;
  /** Use this context instead of creating one on unlock (tests, offline rendering). */
  context?: BaseAudioContext;
  fetch?: typeof fetch;
}

export interface AudioStatus {
  context: AudioContextState | 'none';
  /** Clips with at least one decoded variant. */
  loaded: number;
  missing: string[];
  voices: number;
  loops: number;
}

export interface SkybreakAudio extends AudioEngine {
  status(): AudioStatus;
}

export const MAX_VOICES = 40;
export const GROUP_CAPS: Record<VoiceGroup, number> = {
  step: 10,
  foley: 10,
  shot: 12,
  impact: 8,
  structure: 8,
  alert: 4,
  feedback: 8,
  loop: 4,
};
/** How long after a resume() request a suspended context may still queue sounds. */
const RESUME_GRACE_MS = 500;
/** Longer positional sounds follow the listener while they play. */
const TRACK_SECONDS = 0.35;
const DECODE_RATE = 22050;

interface Voice {
  cue: Cue;
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  panner: StereoPannerNode | null;
  /** Current mix gain, used to decide which voice to steal. */
  level: number;
  startedAt: number;
  endsAt: number;
  occluded: boolean;
  checkedAt: number;
}

interface Manifest {
  clips?: Record<string, unknown>;
}

const isOffline = (ctx: BaseAudioContext) => 'startRendering' in ctx;

/** Unchanged up to 0.8, then easing toward full scale. Expects its input halved. */
function softClipCurve() {
  const curve = new Float32Array(2049);
  for (let i = 0; i < curve.length; i++) {
    const level = (i / 1024 - 1) * 2;
    const a = Math.abs(level);
    curve[i] = Math.sign(level) * (a <= 0.8 ? a : 0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
  }
  return curve;
}

/** Whether anything solid to bullets lies between the listener's head and the sound. */
function blocked(sim: Sim, ear: Vec3, to: Vec3, ignore: ColliderRef | null): boolean {
  const dx = to.x - ear.x;
  const dy = to.y - ear.y;
  const dz = to.z - ear.z;
  const len = Math.hypot(dx, dy, dz);
  if (len < 1) return false;
  const skip = ignore ? (c: Collider) => c.owner.kind === ignore.kind && c.owner.id === ignore.id : undefined;
  try {
    return sim.world.raycast(ear, { x: dx / len, y: dy / len, z: dz / len }, len - 0.35, 'shots', skip) !== null;
  } catch {
    return false;
  }
}

class Engine implements SkybreakAudio {
  private settings: Settings;
  private ctx: BaseAudioContext | null = null;
  private ownsContext = false;
  private fx: GainNode | null = null;
  private uiBus: GainNode | null = null;
  private readonly buffers = new Map<ClipName, AudioBuffer[]>();
  private readonly cursor = new Map<ClipName, number>();
  private voices: Voice[] = [];
  private readonly loops = new Map<number, Voice>();
  private readonly recent = new Map<string, number>();
  private missing: string[] = [];
  private loading: Promise<{ missing: string[] }> | null = null;
  private resumingUntil = 0;
  private seed = 1;
  private disposed = false;

  constructor(
    settings: Settings,
    private readonly options: AudioOptions,
  ) {
    this.settings = settings;
    if (options.context) {
      this.ctx = options.context;
      this.buildGraph();
    }
  }

  // ---------------------------------------------------------------- lifecycle

  unlock(): void {
    if (this.disposed) return;
    if (!this.ctx) {
      const Ctor =
        typeof AudioContext !== 'undefined'
          ? AudioContext
          : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return;
      try {
        this.ctx = new Ctor();
        this.ownsContext = true;
        this.buildGraph();
        this.prime();
      } catch (err) {
        console.warn('Audio is unavailable', err);
        return;
      }
    }
    const ctx = this.ctx!;
    if (isOffline(ctx) || ctx.state === 'running' || ctx.state === 'closed' || !('resume' in ctx)) return;
    this.resumingUntil = performance.now() + RESUME_GRACE_MS;
    (ctx as AudioContext).resume().catch(() => {});
  }

  load(): Promise<{ missing: string[] }> {
    this.loading ??= this.loadClips().then((missing) => {
      this.missing = missing;
      // Nothing at all arrived: let a later call try again.
      if (this.buffers.size === 0) this.loading = null;
      return { missing: [...missing] };
    });
    return this.loading;
  }

  applySettings(s: Settings): void {
    this.settings = s;
    this.setBus(this.fx, busGain(s, 'effects'));
    this.setBus(this.uiBus, busGain(s, 'ui'));
  }

  stopAll(): void {
    for (const v of [...this.voices]) this.stopVoice(v);
    this.loops.clear();
    this.recent.clear();
  }

  dispose(): void {
    this.stopAll();
    this.disposed = true;
    this.buffers.clear();
    if (this.ownsContext && this.ctx) (this.ctx as AudioContext).close().catch(() => {});
    this.ctx = null;
    this.fx = null;
    this.uiBus = null;
  }

  status(): AudioStatus {
    return {
      context: this.ctx ? this.ctx.state : 'none',
      loaded: this.buffers.size,
      missing: [...this.missing],
      voices: this.voices.length,
      loops: this.loops.size,
    };
  }

  // ---------------------------------------------------------------- playback

  handle(events: GameEvent[], listener: Listener, sim: Sim | null): void {
    if (this.disposed) return;
    const playable = this.canPlay();
    if (playable) this.prune();
    // Actors the listener damaged in this batch (their armor breaking is confirmed).
    const me = listener.actorId;
    const victims = new Set<number>();
    for (const e of events) {
      if (e.type === 'hit' && me !== null && e.attacker === me && e.actor !== me) victims.add(e.actor);
    }
    for (const e of events) {
      const stop = loopStopFor(e);
      if (stop !== null) this.stopLoop(stop);
      if (!playable) continue;
      // A round that dives under the water is heard striking the surface, not the bed.
      const heard: GameEvent =
        sim && e.type === 'impact' && e.pos.y < sim.world.waterLevel ? { ...e, surface: 'water', pos: { ...e.pos, y: sim.world.waterLevel } } : e;
      for (const c of cuesForEvent(heard, listener, victims)) this.play(c, listener, sim);
    }
    if (sim) this.syncLoops(listener, sim);
    if (playable) this.track(listener, sim);
  }

  ui(sound: UiSound): void {
    if (this.disposed || !this.canPlay()) return;
    this.prune();
    this.play(uiCue(sound), null, null);
  }

  private canPlay(): boolean {
    const ctx = this.ctx;
    if (!ctx || !this.fx) return false;
    // While suspended, scheduled sounds would pile up and burst on resume, so drop them.
    return isOffline(ctx) || ctx.state === 'running' || performance.now() < this.resumingUntil;
  }

  private play(c: Cue, listener: Listener | null, sim: Sim | null): void {
    const ctx = this.ctx!;
    const clips = this.buffers.get(c.clip);
    if (!clips?.length) return;
    const now = ctx.currentTime;
    const last = this.recent.get(c.key);
    if (last !== undefined && now - last < c.minInterval) return;
    if (c.loop && c.actor !== null && this.loops.has(c.actor)) return;

    const input: MixInput = {
      listener: listener ?? { pos: { x: 0, y: 0, z: 0 }, yaw: 0 },
      source: c.pos,
      own: c.own,
      gain: c.gain,
      range: c.range,
      ref: c.ref,
      ownCutoff: c.cutoff,
    };
    let mix = computeMix(input);
    if (!mix.audible) return;
    let occluded = false;
    if (!c.own && c.probe && listener && sim && blocked(sim, listener.pos, c.probe, c.ignore)) {
      occluded = true;
      mix = computeMix({ ...input, occluded });
      if (!mix.audible) return;
    }
    if (!this.makeRoom(c, mix.gain)) return;
    this.recent.set(c.key, now);

    const buffer = this.variant(c.clip, clips);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = c.loop;
    const rate = c.rate * (1 + (this.random() - 0.5) * c.jitter);
    source.playbackRate.value = rate;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = -3; // dB: flat, no resonant peak
    filter.frequency.value = mix.cutoff;
    const gain = ctx.createGain();
    gain.gain.value = mix.gain;
    const bus = c.bus === 'ui' ? this.uiBus! : this.fx!;
    source.connect(filter);
    filter.connect(gain);
    let panner: StereoPannerNode | null = null;
    if (typeof ctx.createStereoPanner === 'function') {
      panner = ctx.createStereoPanner();
      panner.pan.value = mix.pan;
      gain.connect(panner);
      panner.connect(bus);
    } else gain.connect(bus);

    const voice: Voice = {
      cue: c,
      source,
      filter,
      gain,
      panner,
      level: mix.gain,
      startedAt: now,
      endsAt: now + (c.loop ? c.maxDuration : buffer.duration / rate + 0.05),
      occluded,
      checkedAt: now,
    };
    this.voices.push(voice);
    if (c.loop && c.actor !== null) this.loops.set(c.actor, voice);
    source.onended = () => this.release(voice);
    source.start(now);
    if (c.loop) source.stop(now + c.maxDuration);
  }

  /** Enforces the group and total limits, stealing the least important voice. */
  private makeRoom(c: Cue, level: number): boolean {
    let pool = this.voices.filter((v) => v.cue.group === c.group);
    if (pool.length < GROUP_CAPS[c.group]) {
      if (this.voices.length < MAX_VOICES) return true;
      pool = this.voices;
    }
    let weakest = pool[0]!;
    for (const v of pool) {
      if (v.cue.priority < weakest.cue.priority || (v.cue.priority === weakest.cue.priority && v.level < weakest.level)) weakest = v;
    }
    const beats = c.priority > weakest.cue.priority || (c.priority === weakest.cue.priority && level >= weakest.level);
    if (beats) this.stopVoice(weakest);
    return beats;
  }

  private variant(name: ClipName, clips: AudioBuffer[]): AudioBuffer {
    const i = this.cursor.get(name) ?? 0;
    this.cursor.set(name, i + 1);
    return clips[i % clips.length]!;
  }

  /** Small deterministic generator for playback-rate variation. */
  private random(): number {
    this.seed = (this.seed * 48271) % 2147483647;
    return this.seed / 2147483647;
  }

  // ---------------------------------------------------------------- live voices

  private stopLoop(actor: number): void {
    const v = this.loops.get(actor);
    if (!v) return;
    this.loops.delete(actor);
    const now = this.ctx!.currentTime;
    v.gain.gain.setTargetAtTime(0, now, 0.025);
    try {
      v.source.stop(now + 0.1);
    } catch {
      this.stopVoice(v);
    }
    v.endsAt = now + 0.1;
  }

  /** Loops follow the sim: end them when the use ends, restart them after a pause. */
  private syncLoops(listener: Listener, sim: Sim): void {
    for (const actor of [...this.loops.keys()]) {
      const a = sim.actors[actor];
      if (a && (!a.alive || a.use === null)) this.stopLoop(actor);
    }
    if (!this.canPlay()) return;
    for (const a of sim.actors) {
      if (!a.alive || !a.use || this.loops.has(a.id)) continue;
      this.play(healLoopCue(a.id, a.pos, a.use.item, listener.actorId), listener, sim);
    }
  }

  /** Re-pans loops and long sounds as the listener turns or moves. */
  private track(listener: Listener, sim: Sim | null): void {
    const now = this.ctx!.currentTime;
    for (const v of this.voices) {
      const c = v.cue;
      if (c.own || !c.pos || v.startedAt === now) continue;
      if (!c.loop && v.endsAt - now < TRACK_SECONDS) continue;
      if (c.loop && this.loops.get(c.actor!) !== v) continue;
      const body = c.loop && c.actor !== null ? sim?.actors[c.actor] : undefined;
      const pos = body ? body.pos : c.pos;
      const probe = body ? { x: pos.x, y: pos.y + 1, z: pos.z } : c.probe;
      if (sim && probe && now - v.checkedAt > 0.2) {
        v.occluded = blocked(sim, listener.pos, probe, c.ignore);
        v.checkedAt = now;
      }
      const mix = computeMix({ listener, source: pos, own: false, gain: c.gain, range: c.range, ref: c.ref, occluded: v.occluded });
      v.level = mix.gain;
      v.gain.gain.setTargetAtTime(mix.gain, now, 0.04);
      v.filter.frequency.setTargetAtTime(mix.cutoff, now, 0.04);
      v.panner?.pan.setTargetAtTime(mix.pan, now, 0.04);
    }
  }

  private prune(): void {
    const now = this.ctx!.currentTime;
    for (const v of [...this.voices]) if (v.endsAt <= now) this.release(v);
    // Rate-limit stamps older than any interval are no longer needed.
    if (this.recent.size > 256) for (const [key, t] of this.recent) if (now - t > 2) this.recent.delete(key);
  }

  private stopVoice(v: Voice): void {
    try {
      v.source.stop();
    } catch {
      // Already stopped.
    }
    this.release(v);
  }

  private release(v: Voice): void {
    const i = this.voices.indexOf(v);
    if (i < 0) return;
    this.voices.splice(i, 1);
    if (v.cue.actor !== null && this.loops.get(v.cue.actor) === v) this.loops.delete(v.cue.actor);
    v.source.onended = null;
    v.source.disconnect();
    v.filter.disconnect();
    v.gain.disconnect();
    v.panner?.disconnect();
  }

  // ---------------------------------------------------------------- graph and loading

  private buildGraph(): void {
    const ctx = this.ctx!;
    let out: AudioNode = ctx.destination;
    if (typeof ctx.createWaveShaper === 'function') {
      // Safety net: peaks that slip past the compressor bend instead of clipping.
      const trim = ctx.createGain();
      trim.gain.value = 0.5;
      const shaper = ctx.createWaveShaper();
      shaper.curve = softClipCurve();
      trim.connect(shaper);
      shaper.connect(out);
      out = trim;
    }
    if (typeof ctx.createDynamicsCompressor === 'function') {
      // Keeps a busy firefight from clipping.
      const limiter = ctx.createDynamicsCompressor();
      limiter.threshold.value = -3;
      limiter.knee.value = 3;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.2;
      limiter.connect(out);
      out = limiter;
    }
    this.fx = ctx.createGain();
    this.uiBus = ctx.createGain();
    this.fx.gain.value = busGain(this.settings, 'effects');
    this.uiBus.gain.value = busGain(this.settings, 'ui');
    this.fx.connect(out);
    this.uiBus.connect(out);
  }

  private setBus(node: GainNode | null, value: number): void {
    if (!node || !this.ctx) return;
    const now = this.ctx.currentTime;
    node.gain.cancelScheduledValues(now);
    if (now === 0) node.gain.value = value;
    else {
      node.gain.setValueAtTime(node.gain.value, now);
      node.gain.linearRampToValueAtTime(value, now + 0.03);
    }
  }

  /** iOS only unlocks output once something has been started inside a gesture. */
  private prime(): void {
    try {
      const ctx = this.ctx!;
      const source = ctx.createBufferSource();
      source.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      source.connect(ctx.destination);
      source.start();
    } catch {
      // Not needed elsewhere.
    }
  }

  private async loadClips(): Promise<string[]> {
    const fetcher = this.options.fetch;
    const get = async (url: string) => {
      const res = await (fetcher ? fetcher(url) : fetch(url));
      if (!res.ok) throw new Error(`${res.status} for ${url}`);
      return res;
    };
    let base: string;
    let manifest: Manifest;
    try {
      const root = this.options.baseUrl ?? './';
      const documentBase = typeof document !== 'undefined' ? document.baseURI : undefined;
      base = new URL('audio/', new URL(root.endsWith('/') ? root : `${root}/`, documentBase)).href;
      manifest = (await (await get(`${base}manifest.json`)).json()) as Manifest;
    } catch (err) {
      console.warn('Sound manifest could not be loaded', err);
      return [...CLIP_NAMES];
    }
    const decoder =
      this.ctx ?? (typeof OfflineAudioContext !== 'undefined' ? new OfflineAudioContext(1, 1, DECODE_RATE) : null);
    const missing: string[] = [];
    await Promise.all(
      CLIP_NAMES.map(async (name) => {
        const files = manifest.clips?.[name];
        if (!decoder || !Array.isArray(files) || files.length === 0) {
          missing.push(name);
          return;
        }
        const decoded = await Promise.all(
          files.map(async (file: unknown) => {
            try {
              // Only files inside the local audio folder: never a download from elsewhere.
              const url = new URL(String(file), base).href;
              if (!url.startsWith(base)) throw new Error(`${url} is outside ${base}`);
              const data = await (await get(url)).arrayBuffer();
              return await decoder.decodeAudioData(data);
            } catch {
              missing.push(String(file));
              return null;
            }
          }),
        );
        const ok = decoded.filter((b): b is AudioBuffer => b !== null);
        if (ok.length) this.buffers.set(name, ok);
        else missing.push(name);
      }),
    );
    return missing.sort();
  }
}

export function createAudioEngine(settings: Settings, options: AudioOptions = {}): SkybreakAudio {
  return new Engine(settings, options);
}
