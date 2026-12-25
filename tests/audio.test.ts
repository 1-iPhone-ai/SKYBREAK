/** Positional sound: pure mixing, event mapping, engine behaviour (fake Web Audio) and assets. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { defaultSettings, type Settings } from '../src/app/settings';
import { CLIP_NAMES } from '../src/audio/clips';
import { cuesForEvent, loopStopFor, uiCue } from '../src/audio/cues';
import { createAudioEngine, GROUP_CAPS, MAX_VOICES } from '../src/audio/engine';
import { bearing, busGain, computeMix, distanceGain, MIX, positionalMix } from '../src/audio/mix';
import type { Listener } from '../src/audio/types';
import { v3, type Vec3 } from '../src/shared/math';
import type { GameEvent, GameEventType } from '../src/sim/events';
import type { Sim } from '../src/sim/sim';
import { HEARING } from '../src/sim/tuning';
import { Terrain } from '../src/sim/world/terrain';
import { World } from '../src/sim/world/world';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const AUDIO = join(ROOT, 'public', 'audio');
const EAR = v3(0, 1.6, 0);
const listener = (yaw = 0): Listener => ({ pos: { ...EAR }, yaw, actorId: 0 });

// ---------------------------------------------------------------- fake Web Audio

class Param {
  constructor(public value = 0) {}
  setValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  linearRampToValueAtTime(v: number) {
    this.value = v;
    return this;
  }
  setTargetAtTime(v: number) {
    this.value = v;
    return this;
  }
  cancelScheduledValues() {
    return this;
  }
}

class FakeNode {
  out: FakeNode[] = [];
  connect<T>(node: T): T {
    this.out.push(node as FakeNode);
    return node;
  }
  disconnect() {
    this.out = [];
  }
}
class FakeGain extends FakeNode {
  gain = new Param(1);
}
class FakeFilter extends FakeNode {
  type = 'lowpass';
  Q = new Param(1);
  frequency = new Param(350);
}
class FakePanner extends FakeNode {
  pan = new Param(0);
}
class FakeSource extends FakeNode {
  buffer: { duration: number } | null = null;
  loop = false;
  playbackRate = new Param(1);
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stopAt = Infinity;
  /** The chain as built, kept after disconnect. */
  chain: { filter: FakeFilter; gain: FakeGain; pan: FakePanner } | null = null;
  constructor(private readonly ctx: FakeContext) {
    super();
  }
  start(t = this.ctx.currentTime) {
    this.startedAt = t;
    const filter = this.out[0] as FakeFilter | undefined;
    const gain = filter?.out[0] as FakeGain | undefined;
    const pan = gain?.out[0] as FakePanner | undefined;
    if (filter && gain && pan) this.chain = { filter, gain, pan };
  }
  stop(t = this.ctx.currentTime) {
    this.stopAt = t;
  }
}

class FakeContext {
  currentTime = 0;
  state: AudioContextState = 'running';
  sampleRate = 44100;
  destination = new FakeNode();
  sources: FakeSource[] = [];
  gains: FakeGain[] = [];
  createGain() {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createBufferSource() {
    const s = new FakeSource(this);
    this.sources.push(s);
    return s;
  }
  createBiquadFilter() {
    return new FakeFilter();
  }
  createStereoPanner() {
    return new FakePanner();
  }
  decodeAudioData(data: ArrayBuffer) {
    const view = new DataView(data);
    const rate = view.getUint32(24, true);
    return Promise.resolve({ duration: view.getUint32(40, true) / 2 / rate, sampleRate: rate });
  }
  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
  /** Sources that are still sounding. */
  playing() {
    return this.sources.filter((s) => s.startedAt !== null && s.stopAt > this.currentTime);
  }
  /** [effects bus, UI bus] */
  buses() {
    return this.gains.filter((g) => g.out.includes(this.destination));
  }
}

const diskFetch = (async (input: string | URL | Request) => {
  const file = join(ROOT, 'public', new URL(String(input)).pathname);
  return existsSync(file) ? new Response(readFileSync(file)) : new Response('', { status: 404 });
}) as typeof fetch;

async function setup(settings: Settings = defaultSettings(), fetcher: typeof fetch = diskFetch) {
  const ctx = new FakeContext();
  const audio = createAudioEngine(settings, {
    context: ctx as unknown as BaseAudioContext,
    fetch: fetcher,
    baseUrl: 'http://skybreak.test/',
  });
  const { missing } = await audio.load();
  return { ctx, audio, missing };
}

const chain = (s: FakeSource) => ({ cutoff: s.chain!.filter.frequency.value, gain: s.chain!.gain.gain.value, pan: s.chain!.pan.pan.value });

const step = (pos: Vec3, actor = 1, kind: 'walk' | 'run' | 'sprint' | 'crouch' = 'run'): GameEvent => ({
  type: 'footstep',
  actor,
  pos,
  surface: 'gravel',
  kind,
});

// ---------------------------------------------------------------- mixing

describe('positional mix', () => {
  const at = v3(5, 1.6, 0);

  it('keeps left and right straight as the listener turns', () => {
    // Facing north (-Z), a source to the east is on the right.
    expect(bearing(EAR, 0, at).angle).toBeCloseTo(Math.PI / 2);
    expect(computeMix({ listener: listener(0), source: at, own: false, gain: 1, range: 22 }).pan).toBeGreaterThan(0.8);
    // Turned around, it is on the left.
    expect(computeMix({ listener: listener(Math.PI), source: at, own: false, gain: 1, range: 22 }).pan).toBeLessThan(-0.8);
    // Facing east (yaw -90°) it is straight ahead; facing west it is behind and duller.
    const ahead = computeMix({ listener: listener(-Math.PI / 2), source: at, own: false, gain: 1, range: 22 });
    const behind = computeMix({ listener: listener(Math.PI / 2), source: at, own: false, gain: 1, range: 22 });
    expect(ahead.pan).toBeCloseTo(0);
    expect(behind.pan).toBeCloseTo(0);
    expect(behind.cutoff).toBeLessThanOrEqual(MIX.behindCutoff + 1);
    expect(behind.gain).toBeLessThan(ahead.gain);
  });

  it('falls off with distance and stops at the range', () => {
    const gains = [0, 2, 5, 10, 15, 21].map((d) => distanceGain(d, 22));
    for (let i = 1; i < gains.length; i++) expect(gains[i]!).toBeLessThanOrEqual(gains[i - 1]!);
    expect(gains[0]).toBe(1);
    expect(gains[5]!).toBeGreaterThan(0);
    expect(distanceGain(22, 22)).toBe(0);
    expect(distanceGain(40, 22)).toBe(0);
    expect(computeMix({ listener: listener(), source: v3(30, 1.6, 0), own: false, gain: 1, range: 22 }).audible).toBe(false);
  });

  it('muffles and halves sounds behind cover', () => {
    const open = positionalMix(8, 0.4, false, 30);
    const covered = positionalMix(8, 0.4, true, 30);
    expect(covered.gain).toBeCloseTo(open.gain * 0.5);
    expect(covered.cutoff).toBeLessThanOrEqual(900);
    expect(covered.pan).toBeCloseTo(open.pan);
  });

  it('keeps the listener\'s own sounds centred and never occluded', () => {
    const own = computeMix({ listener: listener(), source: v3(40, 0, 0), own: true, gain: 0.3, range: 9, occluded: true, ownCutoff: 2600 });
    expect(own).toMatchObject({ pan: 0, gain: 0.3, cutoff: 2600, audible: true });
  });

  it('mutes and levels each bus', () => {
    const s = defaultSettings();
    expect(busGain(s, 'effects')).toBe(s.effectsVolume);
    expect(busGain(s, 'ui')).toBe(s.uiVolume);
    expect(busGain({ ...s, audioMute: true }, 'effects')).toBe(0);
    expect(busGain({ ...s, audioMute: true }, 'ui')).toBe(0);
    expect(busGain({ ...s, effectsVolume: 0 }, 'ui')).toBe(s.uiVolume);
  });
});

// ---------------------------------------------------------------- events

/** One of every event type, so a new event cannot be forgotten silently. */
const pos = v3(3, 0, 0);
const SAMPLES: { [K in GameEventType]: Extract<GameEvent, { type: K }> } = {
  footstep: { type: 'footstep', actor: 1, pos, surface: 'stone', kind: 'sprint' },
  jump: { type: 'jump', actor: 1, pos },
  land: { type: 'land', actor: 1, pos, surface: 'grass', speed: 15 },
  slide: { type: 'slide', actor: 1, pos, surface: 'sand' },
  mantle: { type: 'mantle', actor: 1, pos, kind: 'vault' },
  splash: { type: 'splash', actor: 1, pos },
  swim: { type: 'swim', actor: 1, pos },
  deploy: { type: 'deploy', actor: 1, pos },
  shot: { type: 'shot', actor: 1, pos, weapon: 'carbine', tracers: [], blocked: false },
  impact: { type: 'impact', pos, normal: v3(0, 1, 0), surface: 'flesh' },
  hit: { type: 'hit', actor: 1, attacker: 0, pos, amount: 20, layer: 'armor', headshot: true, cause: 'weapon' },
  armorBreak: { type: 'armorBreak', actor: 1, pos, layer: 'armor' },
  eliminated: { type: 'eliminated', actor: 1, by: 0, cause: 'weapon', weapon: 'carbine', pos, headshot: false },
  reload: { type: 'reload', actor: 1, pos, weapon: 'longrifle', done: true },
  equip: { type: 'equip', actor: 1, pos },
  dryfire: { type: 'dryfire', actor: 1, pos },
  melee: { type: 'melee', actor: 1, pos },
  meleeHit: { type: 'meleeHit', actor: 1, pos, surface: 'wood' },
  useStart: { type: 'useStart', actor: 1, pos, item: 'mend' },
  useCancel: { type: 'useCancel', actor: 1, pos, item: 'mend', reason: 'moved' },
  useDone: { type: 'useDone', actor: 1, pos, item: 'cell' },
  pickup: { type: 'pickup', actor: 1, pos, content: { kind: 'salvage', count: 10 }, auto: true },
  drop: { type: 'drop', actor: 1, pos },
  cacheOpen: { type: 'cacheOpen', actor: 1, pos },
  harvest: { type: 'harvest', actor: 1, pos, amount: 15 },
  notice: { type: 'notice', actor: 1, text: 'x' },
  build: { type: 'build', actor: 1, pos, piece: 'wall', pieceId: 3 },
  buildReject: { type: 'buildReject', actor: 0, reason: 'no salvage' },
  pieceDamage: { type: 'pieceDamage', pos, pieceId: 3, by: 1 },
  pieceDestroyed: { type: 'pieceDestroyed', pos, pieceId: 3, piece: 'wall', by: 1, collapse: true },
  collapseWarning: { type: 'collapseWarning', pos, pieceId: 3 },
  edit: { type: 'edit', actor: 1, pos, pieceId: 3 },
  door: { type: 'door', actor: 1, pos, open: false },
  repair: { type: 'repair', actor: 1, pos, pieceId: 3 },
  switch: { type: 'switch', actor: 1, index: 0, pos },
  destructibleDamage: { type: 'destructibleDamage', pos, id: 2, by: 1 },
  destructibleDestroyed: { type: 'destructibleDestroyed', pos, id: 2, by: 1, collapse: false },
  braceHit: { type: 'braceHit', pos, tower: 0, brace: 1, by: 1 },
  towerWarning: { type: 'towerWarning', pos, tower: 0, direction: 1, by: 1 },
  towerFallen: { type: 'towerFallen', pos, tower: 0, direction: 1 },
  stormPhase: { type: 'stormPhase', stage: 'close', cycle: 1 },
  matchEnd: { type: 'matchEnd', winner: 0, draw: false },
};

describe('event sounds', () => {
  it('maps every event to known clips', () => {
    const silent: string[] = [];
    for (const e of Object.values(SAMPLES)) {
      const cues = cuesForEvent(e, listener());
      if (!cues.length) silent.push(e.type);
      for (const c of cues) expect(CLIP_NAMES).toContain(c.clip);
    }
    expect(silent.sort()).toEqual(['notice', 'useCancel']);
    expect(loopStopFor(SAMPLES.useCancel)).toBe(1);
    for (const ui of ['move', 'accept', 'back', 'error', 'pickup', 'hitmarker', 'headshot', 'armorbreak', 'elim'] as const) {
      expect(uiCue(ui).bus).toBe('ui');
    }
  });

  it('uses the hearing ranges bots use', () => {
    const range = (e: GameEvent) => cuesForEvent(e, listener())[0]!.range;
    expect(range(step(pos, 1, 'sprint'))).toBe(HEARING.footstepSprint);
    expect(range(step(pos, 1, 'run'))).toBe(HEARING.footstepRun);
    expect(range(step(pos, 1, 'walk'))).toBe(HEARING.footstepWalk);
    expect(range(step(pos, 1, 'crouch'))).toBe(HEARING.footstepCrouch);
    expect(range(SAMPLES.shot)).toBe(HEARING.gunshot);
    expect(range({ ...SAMPLES.shot, weapon: 'longrifle' })).toBe(HEARING.longshot);
    expect(range(SAMPLES.reload)).toBe(HEARING.reload);
    expect(range(SAMPLES.land)).toBe(HEARING.land);
    expect(range(SAMPLES.towerWarning)).toBe(HEARING.towerWarning);
    expect(range(SAMPLES.towerFallen)).toBe(HEARING.towerFall);
    expect(range(SAMPLES.pieceDestroyed)).toBe(HEARING.structureBreak);
    expect(range(SAMPLES.edit)).toBe(HEARING.edit);
    expect(range(SAMPLES.splash)).toBe(HEARING.swim);
    expect(range(SAMPLES.deploy)).toBe(HEARING.land);
    expect(range(SAMPLES.dryfire)).toBe(HEARING.reload);
    expect(range(SAMPLES.cacheOpen)).toBe(HEARING.mantle);
    // The pick, on anything: what it damages adds its own cue at structure range.
    expect(range(SAMPLES.melee)).toBe(HEARING.melee);
    expect(range(SAMPLES.meleeHit)).toBe(HEARING.melee);
    expect(range(SAMPLES.harvest)).toBe(HEARING.melee);
    expect(range(SAMPLES.pieceDamage)).toBe(HEARING.structureHit);
    expect(range(SAMPLES.destructibleDamage)).toBe(HEARING.structureHit);
    expect(range(SAMPLES.braceHit)).toBe(HEARING.structureHit);
  });

  it('keeps own footsteps quieter and duller than enemy ones', () => {
    const own = cuesForEvent(step(pos, 0), listener())[0]!;
    const enemy = cuesForEvent(step(pos, 1), listener())[0]!;
    expect(own.own).toBe(true);
    expect(own.gain).toBeLessThan(enemy.gain * 0.6);
    expect(own.cutoff).toBeLessThan(enemy.cutoff);
    expect(own.priority).toBeLessThan(enemy.priority);
  });

  it('confirms the listener\'s hits on the interface bus', () => {
    const hit = cuesForEvent(SAMPLES.hit, listener());
    expect(hit.map((c) => [c.clip, c.bus])).toEqual([
      ['headshot', 'ui'],
      ['shield_hit', 'ui'],
    ]);
    const hurt = cuesForEvent({ ...SAMPLES.hit, actor: 0, attacker: 1, layer: 'health' }, listener());
    expect(hurt.map((c) => c.clip)).toEqual(['hurt']);
    const storm = cuesForEvent({ ...SAMPLES.hit, actor: 0, attacker: null, cause: 'storm' }, listener());
    expect(storm.map((c) => c.clip)).toEqual(['storm_tick']);
    expect(cuesForEvent(SAMPLES.armorBreak, listener(), new Set([1]))[0]).toMatchObject({ clip: 'armor_break', bus: 'ui' });
    expect(cuesForEvent(SAMPLES.eliminated, listener()).map((c) => c.clip)).toContain('elim_confirm');
  });

  it('switches enemy gunfire to the distant variant far away', () => {
    const near = cuesForEvent({ ...SAMPLES.shot, pos: v3(10, 1.4, 0) }, listener())[0]!;
    const far = cuesForEvent({ ...SAMPLES.shot, pos: v3(70, 1.4, 0) }, listener())[0]!;
    const ownFar = cuesForEvent({ ...SAMPLES.shot, actor: 0, pos: v3(70, 1.4, 0) }, listener())[0]!;
    expect([near.clip, far.clip, ownFar.clip]).toEqual(['shot_carbine', 'shot_carbine_far', 'shot_carbine']);
  });
});

// ---------------------------------------------------------------- engine

describe('engine', () => {
  it('loads every clip from the local manifest', async () => {
    const { missing, audio } = await setup();
    expect(missing).toEqual([]);
    expect(audio.status().loaded).toBe(CLIP_NAMES.length);
  });

  it('places enemy sounds left or right of where the listener faces', async () => {
    const { ctx, audio } = await setup();
    audio.handle([step(v3(4, 0, 0))], listener(0), null);
    ctx.currentTime = 1;
    audio.handle([step(v3(4, 0, 0))], listener(Math.PI), null);
    const [right, left] = ctx.sources.map(chain);
    expect(right!.pan).toBeGreaterThan(0.7);
    expect(left!.pan).toBeLessThan(-0.7);
  });

  it('muffles a sound behind a wall with the world raycast', async () => {
    const world = new World(new Terrain(32, 1, () => 0, () => 'grass'), -5);
    world.add({ shape: 'box', x: 3, z: 0, y0: 0, y1: 4, hx: 0.2, hz: 2, surface: 'stone', visual: 'stone' });
    const sim = { world, actors: [] } as unknown as Sim;
    const { ctx, audio } = await setup();
    audio.handle([step(v3(6, 0, 0), 1)], listener(), sim);
    audio.handle([step(v3(6, 0, 8), 2)], listener(), sim); // same distance, past the wall's end
    const [covered, open] = ctx.sources.map(chain);
    expect(covered!.cutoff).toBe(900);
    expect(open!.cutoff).toBeGreaterThan(3000);
    expect(covered!.gain).toBeLessThan(open!.gain);
  });

  it('does not let a piece muffle its own sound', async () => {
    const world = new World(new Terrain(32, 1, () => 0, () => 'grass'), -5);
    // A wall seen edge-on: the ray to its centre runs through two metres of it.
    world.add({ shape: 'box', x: 8, z: 0, y0: 0, y1: 3, hx: 2, hz: 0.12, surface: 'wood', visual: 'piece' }, { kind: 'piece', id: 3 });
    const sim = { world, actors: [] } as unknown as Sim;
    const { ctx, audio } = await setup();
    const centre = v3(8, 1.5, 0);
    audio.handle([{ ...SAMPLES.edit, pos: centre }], listener(), sim);
    audio.handle([{ ...SAMPLES.edit, actor: 2, pos: centre, pieceId: 99 }], listener(), sim);
    const [own, other] = ctx.sources.map(chain);
    expect(own!.cutoff).toBeGreaterThan(900);
    expect(other!.cutoff).toBe(900); // the same ramp counts as cover for something else
  });

  it('plays own steps centred, quieter and duller than enemy steps', async () => {
    const { ctx, audio } = await setup();
    audio.handle([step(v3(0.2, 0, 0), 0), step(v3(3, 0, 0), 1)], listener(), null);
    const [own, enemy] = ctx.sources.map(chain);
    expect(own!.pan).toBe(0);
    expect(own!.cutoff).toBe(2600);
    expect(own!.gain).toBeLessThan(enemy!.gain);
    expect(enemy!.pan).toBeGreaterThan(0.7);
  });

  it('is silent beyond the hearing range', async () => {
    const { ctx, audio } = await setup();
    audio.handle([step(v3(HEARING.footstepRun + 1, 0, 0)), step(v3(HEARING.footstepWalk + 1, 0, 0), 2, 'walk')], listener(), null);
    expect(ctx.sources).toHaveLength(0);
  });

  it('never doubles a sound, including right after a restart', async () => {
    const { ctx, audio } = await setup();
    audio.handle([step(v3(3, 0, 0)), step(v3(3, 0, 0))], listener(), null);
    audio.handle([step(v3(3, 0, 0))], listener(), null);
    expect(ctx.playing()).toHaveLength(1);
    audio.ui('hitmarker');
    audio.ui('hitmarker');
    expect(ctx.playing()).toHaveLength(2);
    audio.stopAll();
    expect(ctx.playing()).toHaveLength(0);
    expect(audio.status()).toMatchObject({ voices: 0, loops: 0 });
    audio.handle([step(v3(3, 0, 0))], listener(), null);
    expect(ctx.playing()).toHaveLength(1);
  });

  it('limits polyphony per group and overall', async () => {
    const { ctx, audio } = await setup();
    const many = Array.from({ length: 60 }, (_, i) => step(v3(3 + i * 0.1, 0, 0), i + 1));
    audio.handle(many, listener(), null);
    expect(ctx.playing()).toHaveLength(GROUP_CAPS.step);
    const impacts: GameEvent[] = Array.from({ length: 60 }, (_, i) => ({ ...SAMPLES.impact, pos: v3(i, 0, 3) }));
    const shots: GameEvent[] = Array.from({ length: 60 }, (_, i) => ({ ...SAMPLES.shot, actor: i + 1 }));
    const pieces: GameEvent[] = Array.from({ length: 30 }, (_, i) => ({ ...SAMPLES.pieceDamage, pieceId: i }));
    const doors: GameEvent[] = Array.from({ length: 30 }, (_, i) => ({ ...SAMPLES.melee, actor: i + 1 }));
    audio.handle([...impacts, ...shots, ...pieces, ...doors], listener(), null);
    expect(ctx.playing().length).toBeLessThanOrEqual(MAX_VOICES);
    // Important sounds still get through when full: a tower warning steals a voice.
    ctx.currentTime = 0.01;
    audio.handle([SAMPLES.towerWarning], listener(), null);
    expect(ctx.playing().length).toBeLessThanOrEqual(MAX_VOICES);
    expect(ctx.playing().some((s) => s.buffer!.duration > 2)).toBe(true);
  });

  it('runs one heal loop per actor and ends it with the use', async () => {
    const { ctx, audio } = await setup();
    const me = { ...SAMPLES.useStart, actor: 0 };
    audio.handle([me], listener(), null);
    expect(audio.status().loops).toBe(1);
    ctx.currentTime = 0.5;
    audio.handle([me], listener(), null);
    expect(ctx.playing().filter((s) => s.loop)).toHaveLength(1);
    audio.handle([{ ...SAMPLES.useCancel, actor: 0 }], listener(), null);
    expect(audio.status().loops).toBe(0);
    ctx.currentTime = 1;
    expect(ctx.playing().filter((s) => s.loop)).toHaveLength(0);
  });

  it('keeps heal loops in step with the sim across pauses', async () => {
    const world = new World(new Terrain(32, 1, () => 0, () => 'grass'), -5);
    const me = { id: 0, alive: true, pos: v3(), use: { item: 'mend' } as { item: string } | null };
    const sim = { world, actors: [me] } as unknown as Sim;
    const { ctx, audio } = await setup();
    audio.handle([], listener(), sim);
    expect(audio.status().loops).toBe(1);
    audio.stopAll(); // pause
    audio.handle([], listener(), sim); // resume: the use is still running
    expect(audio.status().loops).toBe(1);
    me.use = null;
    ctx.currentTime = 0.2;
    audio.handle([], listener(), sim);
    expect(audio.status().loops).toBe(0);
  });

  it('applies mute and volumes live', async () => {
    const { ctx, audio } = await setup();
    const s = defaultSettings();
    const [fx, ui] = ctx.buses();
    expect([fx!.gain.value, ui!.gain.value]).toEqual([s.effectsVolume, s.uiVolume]);
    audio.applySettings({ ...s, audioMute: true });
    expect([fx!.gain.value, ui!.gain.value]).toEqual([0, 0]);
    audio.applySettings({ ...s, effectsVolume: 0.25, uiVolume: 1 });
    expect([fx!.gain.value, ui!.gain.value]).toEqual([0.25, 1]);
  });

  it('drops sounds while the context is suspended instead of queueing a burst', async () => {
    const { ctx, audio } = await setup();
    ctx.state = 'suspended';
    audio.handle([step(v3(3, 0, 0))], listener(), null);
    audio.ui('accept');
    expect(ctx.sources).toHaveLength(0);
    audio.unlock();
    audio.unlock();
    audio.handle([step(v3(3, 0, 0))], listener(), null);
    expect(ctx.sources).toHaveLength(1);
  });

  it('reports missing clips and stays usable', async () => {
    const none = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;
    const { ctx, audio, missing } = await setup(defaultSettings(), none);
    expect(missing).toEqual([...CLIP_NAMES]);
    expect(() => audio.handle(Object.values(SAMPLES), listener(), null)).not.toThrow();
    audio.ui('accept');
    expect(ctx.sources).toHaveLength(0);

    const oneGone = (async (input: string | URL | Request) =>
      String(input).endsWith('jump.wav') ? new Response('', { status: 404 }) : diskFetch(input)) as typeof fetch;
    const partial = await setup(defaultSettings(), oneGone);
    expect(partial.missing).toEqual(['jump', 'jump.wav']);
    expect(partial.audio.status().loaded).toBe(CLIP_NAMES.length - 1);
  });

  it('refuses clips outside the local audio folder', async () => {
    const asked: string[] = [];
    const evil = (async (input: string | URL | Request) => {
      asked.push(String(input));
      if (String(input).endsWith('manifest.json')) {
        return new Response(JSON.stringify({ clips: { jump: ['https://elsewhere.example/jump.wav', '../../x.wav'] } }));
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;
    const { missing } = await setup(defaultSettings(), evil);
    expect(missing).toContain('jump');
    expect(asked.every((u) => u.startsWith('http://skybreak.test/audio/'))).toBe(true);
  });

  it('is harmless without Web Audio', () => {
    const audio = createAudioEngine(defaultSettings());
    expect(() => {
      audio.unlock();
      audio.unlock();
      audio.handle(Object.values(SAMPLES), listener(), null);
      audio.ui('move');
      audio.applySettings(defaultSettings());
      audio.stopAll();
      audio.dispose();
    }).not.toThrow();
    expect(audio.status().context).toBe('none');
  });
});

// ---------------------------------------------------------------- assets

interface Manifest {
  sampleRate: number;
  license: string;
  clips: Record<string, string[]>;
}

describe('sound assets', () => {
  const manifest = JSON.parse(readFileSync(join(AUDIO, 'manifest.json'), 'utf8')) as Manifest;
  const files = Object.values(manifest.clips).flat();

  it('lists a local clip for every name the engine asks for', () => {
    expect(Object.keys(manifest.clips).sort()).toEqual([...CLIP_NAMES].sort());
    for (const name of CLIP_NAMES) expect(manifest.clips[name]!.length).toBeGreaterThan(0);
    for (const s of ['stone', 'grass', 'sand', 'metal', 'wood', 'gravel', 'water']) {
      expect(manifest.clips[`step_${s}`]!.length).toBeGreaterThanOrEqual(2);
    }
    expect(readdirSync(AUDIO).filter((f) => f.endsWith('.wav')).sort()).toEqual([...files].sort());
    expect(manifest.license).toBe('CC0-1.0');
  });

  it('are short mono 16-bit WAVs, audible, click-free and under 2 MB in total', () => {
    let total = 0;
    for (const file of files) {
      const b = readFileSync(join(AUDIO, file));
      total += b.length;
      expect(b.toString('ascii', 0, 4) + b.toString('ascii', 8, 12), file).toBe('RIFFWAVE');
      expect([b.readUInt16LE(20), b.readUInt16LE(22), b.readUInt16LE(34)], file).toEqual([1, 1, 16]);
      expect([22050, 32000], file).toContain(b.readUInt32LE(24));
      const n = b.readUInt32LE(40) / 2;
      let peak = 0;
      let step = 0;
      for (let i = 0; i < n; i++) {
        const v = b.readInt16LE(44 + i * 2) / 32768;
        peak = Math.max(peak, Math.abs(v));
        if (i) step = Math.max(step, Math.abs(v - b.readInt16LE(42 + i * 2) / 32768));
      }
      expect(peak, file).toBeGreaterThan(0.1);
      expect(peak, file).toBeLessThanOrEqual(0.96);
      const first = b.readInt16LE(44) / 32768;
      const last = b.readInt16LE(44 + (n - 1) * 2) / 32768;
      if (file.startsWith('heal_loop')) expect(Math.abs(first - last), file).toBeLessThanOrEqual(step);
      else expect([Math.abs(first), Math.abs(last)].every((v) => v < 0.01), file).toBe(true);
    }
    expect(total).toBeLessThan(2_000_000);
  });

  it('are exactly what the generator script writes', () => {
    const out = mkdtempSync(join(tmpdir(), 'skybreak-audio-'));
    try {
      execFileSync(process.execPath, [join(ROOT, 'scripts', 'generate-audio.mjs'), '--out', out], { stdio: 'pipe' });
      for (const file of [...files, 'manifest.json']) {
        expect(readFileSync(join(out, file)).equals(readFileSync(join(AUDIO, file))), file).toBe(true);
      }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  it('are all documented with their rights', () => {
    const doc = readFileSync(join(ROOT, 'docs', 'AUDIO.md'), 'utf8');
    for (const name of CLIP_NAMES) expect(doc, name).toContain(`\`${name}\``);
    expect(doc).toContain('CC0');
  });
});
