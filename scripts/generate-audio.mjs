#!/usr/bin/env node
/**
 * Synthesizes every sound effect SKYBREAK uses into public/audio/*.wav plus
 * manifest.json. All sounds are original work of this repository, dedicated to
 * the public domain (CC0 1.0). Deterministic: each clip uses its own seeded
 * random stream, so the same script always writes the same bytes.
 *
 * Usage: node scripts/generate-audio.mjs [--out <folder>]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SR = 22050;
const TAU = Math.PI * 2;

// ---------------------------------------------------------------- randomness

function seeded(text) {
  let a = 2166136261;
  for (let i = 0; i < text.length; i++) a = Math.imul(a ^ text.charCodeAt(i), 16777619);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- buffers

const count = (seconds) => Math.max(1, Math.round(seconds * SR));
const silence = (seconds) => new Float64Array(count(seconds));

function noise(seconds, r) {
  const out = silence(seconds);
  for (let i = 0; i < out.length; i++) out[i] = r() * 2 - 1;
  return out;
}

function mapTime(x, fn) {
  const out = new Float64Array(x.length);
  for (let i = 0; i < x.length; i++) out[i] = x[i] * fn(i / SR, i);
  return out;
}

/** Linear attack, exponential decay (time constant). */
const perc = (x, attack, decay) => mapTime(x, (t) => (t < attack ? t / attack : Math.exp(-(t - attack) / decay)));
/** Soft rise, hold, exponential release. */
const env = (x, attack, hold, release) =>
  mapTime(x, (t) => {
    if (t < attack) return Math.sin((Math.PI / 2) * (t / attack)) ** 2;
    return t < attack + hold ? 1 : Math.exp(-(t - attack - hold) / release);
  });
/** Raised cosine over the whole buffer. */
const bell = (x) => mapTime(x, (_, i) => Math.sin((Math.PI * i) / Math.max(1, x.length - 1)) ** 2);

/** RBJ biquad; `freq` may be a function of time for sweeps. */
function filter(x, type, freq, q = 0.707) {
  const coefficients = (f) => {
    const w = (TAU * Math.min(Math.max(f, 20), SR * 0.45)) / SR;
    const cos = Math.cos(w);
    const alpha = Math.sin(w) / (2 * q);
    let b0;
    let b1;
    let b2;
    if (type === 'lp') [b0, b1, b2] = [(1 - cos) / 2, 1 - cos, (1 - cos) / 2];
    else if (type === 'hp') [b0, b1, b2] = [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2];
    else [b0, b1, b2] = [alpha, 0, -alpha];
    const a0 = 1 + alpha;
    return [b0 / a0, b1 / a0, b2 / a0, (-2 * cos) / a0, (1 - alpha) / a0];
  };
  const out = new Float64Array(x.length);
  const sweeping = typeof freq === 'function';
  let c = coefficients(sweeping ? freq(0) : freq);
  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < x.length; i++) {
    if (sweeping && i % 16 === 0) c = coefficients(freq(i / SR));
    const y = c[0] * x[i] + c[1] * x1 + c[2] * x2 - c[3] * y1 - c[4] * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

/** Oscillator with a fixed or time-varying frequency. */
function tone(seconds, freq, wave = 'sine') {
  const out = silence(seconds);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const p = phase - Math.floor(phase);
    if (wave === 'saw') out[i] = 2 * p - 1;
    else if (wave === 'square') out[i] = p < 0.5 ? 1 : -1;
    else out[i] = Math.sin(TAU * phase);
    phase += (typeof freq === 'function' ? freq(i / SR) : freq) / SR;
  }
  return out;
}

/** Two-operator FM. */
function fm(seconds, carrier, modulator, index) {
  const out = silence(seconds);
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / SR;
    out[i] = Math.sin(TAU * phase + index(t) * Math.sin(TAU * modulator * t));
    phase += (typeof carrier === 'function' ? carrier(t) : carrier) / SR;
  }
  return out;
}

/** Decaying resonances of a struck object: [frequency, amplitude, decay] per mode. */
function modes(seconds, list, r) {
  const out = silence(seconds);
  for (const [f, amp, decay] of list) {
    const phase = r ? r() * 0.6 : 0;
    for (let i = 0; i < out.length; i++) {
      const t = i / SR;
      out[i] += amp * Math.min(1, t / 0.0006) * Math.exp(-t / decay) * Math.sin(TAU * f * t + phase);
    }
  }
  return out;
}

/** Scattered tiny noise bursts: gravel, debris, splinters, crackle. */
function grains(seconds, r, { n, span, len = [0.002, 0.006], bias = 1.3 }) {
  const out = silence(seconds);
  for (let g = 0; g < n; g++) {
    const start = count(Math.pow(r(), bias) * span);
    const length = count(len[0] + r() * (len[1] - len[0]));
    const amp = 0.3 + r() * 0.7;
    for (let i = 0; i < length && start + i < out.length; i++) out[start + i] += (r() * 2 - 1) * amp * Math.exp((-4 * i) / length);
  }
  return out;
}

function peak(x) {
  let m = 0;
  for (const v of x) m = Math.max(m, Math.abs(v));
  return m;
}

/** Scales to the given peak, so layer balance is set by these weights. */
function norm(x, level = 1) {
  const m = peak(x);
  return m > 0 ? x.map((v) => (v * level) / m) : x;
}

function add(out, x, gain = 1, at = 0) {
  const offset = Math.round(at * SR);
  for (let i = 0; i < x.length && offset + i < out.length; i++) out[offset + i] += x[i] * gain;
  return out;
}

/** Soft clipping for punch. */
const drive = (x, k) => x.map((v) => Math.tanh(v * k) / Math.tanh(k));

// ---------------------------------------------------------------- shared parts

/** Sharp tick. */
const click = (r, freq, decay = 0.006, q = 1.2) => filter(perc(noise(decay * 5, r), 0.0003, decay / 2), 'bp', freq, q);
/** Muffled low impact. */
const thud = (r, cutoff, decay, seconds = decay * 5) => filter(perc(noise(seconds, r), 0.002, decay), 'lp', cutoff, 0.8);
/** Small mechanical latch. */
const clack = (r, pitch) =>
  add(add(silence(0.08), norm(click(r, pitch, 0.008, 1.5), 1)), norm(modes(0.06, [[pitch * 0.52, 0.6, 0.012], [pitch * 1.37, 0.35, 0.008]], r), 0.6));
/** Metal or cloth sliding. */
const scrape = (r, seconds, from, to, q = 2) => bell(filter(noise(seconds, r), 'bp', (t) => from + ((to - from) * t) / seconds, q));
/** Soft UI/item blip. */
const blip = (freq, seconds) => env(add(tone(seconds, freq), tone(seconds, freq * 2), 0.22), 0.004, seconds * 0.35, seconds * 0.18);
/** Bubbles popping in water. */
function bubbles(out, r, n, span) {
  for (let b = 0; b < n; b++) {
    const f = 320 + r() * 380;
    const d = 0.025 + r() * 0.025;
    add(out, perc(tone(d, (t) => f * (1 + (1.4 * t) / d)), 0.004, d / 3), 0.18 + r() * 0.15, 0.02 + r() * span);
  }
  return out;
}

// ---------------------------------------------------------------- footsteps and movement

function step(surface, r) {
  const jitter = () => 0.9 + r() * 0.2;
  switch (surface) {
    case 'stone': {
      const out = silence(0.16);
      add(out, norm(click(r, 2500 * jitter(), 0.014), 1));
      add(out, norm(thud(r, 220 * jitter(), 0.018), 0.55));
      add(out, norm(click(r, 1900 * jitter(), 0.01), 0.45), 1, 0.034 + r() * 0.012);
      return out;
    }
    case 'grass': {
      const out = silence(0.2);
      add(out, norm(env(filter(noise(0.19, r), 'bp', 1900 * jitter(), 0.7), 0.018, 0.025, 0.035), 0.7));
      add(out, norm(filter(grains(0.14, r, { n: 14, span: 0.09 }), 'hp', 2600), 0.35), 1, 0.01);
      add(out, norm(thud(r, 140 * jitter(), 0.025), 0.6));
      return out;
    }
    case 'sand': {
      const out = silence(0.2);
      add(out, norm(env(filter(noise(0.19, r), 'lp', 1350 * jitter()), 0.025, 0.02, 0.045), 0.8));
      add(out, norm(env(filter(noise(0.12, r), 'bp', 720 * jitter(), 1), 0.012, 0.01, 0.03), 0.4), 1, 0.02);
      add(out, norm(thud(r, 120, 0.02), 0.45));
      return out;
    }
    case 'metal': {
      const out = silence(0.24);
      const f = jitter() * 0.5 + 0.5;
      add(out, norm(modes(0.23, [[430 * f, 0.6, 0.055], [1180 * f, 0.5, 0.042], [2230 * f, 0.35, 0.028], [3310 * f, 0.2, 0.018]], r), 0.8));
      add(out, norm(click(r, 3100 * jitter(), 0.006), 0.6));
      add(out, norm(thud(r, 220, 0.018), 0.5));
      return out;
    }
    case 'wood': {
      const out = silence(0.17);
      const f = jitter();
      add(out, norm(modes(0.16, [[175 * f, 1, 0.032], [392 * f, 0.7, 0.026], [742 * f, 0.4, 0.017], [1160 * f, 0.2, 0.011]], r), 0.9));
      add(out, norm(click(r, 1700 * jitter(), 0.01), 0.45));
      add(out, norm(thud(r, 230, 0.015), 0.4));
      return out;
    }
    case 'gravel': {
      const out = silence(0.2);
      add(out, norm(filter(grains(0.19, r, { n: 46, span: 0.12, len: [0.0015, 0.006] }), 'bp', 2700 * jitter(), 0.6), 0.85));
      add(out, norm(filter(grains(0.19, r, { n: 14, span: 0.1, len: [0.004, 0.012] }), 'bp', 900 * jitter(), 1), 0.5));
      add(out, norm(thud(r, 150, 0.02), 0.45));
      return out;
    }
    default: {
      // water (wading)
      const out = silence(0.3);
      const sweep = (t) => 600 + 1100 * Math.sin(Math.PI * Math.min(1, t / 0.2)) * jitter();
      add(out, norm(env(filter(noise(0.29, r), 'bp', sweep, 0.9), 0.014, 0.035, 0.065), 0.8));
      return bubbles(out, r, 3, 0.12);
    }
  }
}

function slide(r) {
  const seconds = 0.75;
  // Irregular grit: a slowly jittering amplitude.
  const bumps = [];
  for (let i = 0; i <= 30; i++) bumps.push(0.5 + r() * 0.5);
  const wobble = (t) => {
    const x = t * 40;
    const i = Math.floor(x);
    return bumps[i % bumps.length] + (bumps[(i + 1) % bumps.length] - bumps[i % bumps.length]) * (x - i);
  };
  const out = silence(seconds);
  add(out, norm(filter(noise(seconds, r), 'lp', (t) => 1500 - 800 * t), 0.85));
  add(out, norm(filter(noise(seconds, r), 'bp', 2800, 1.2), 0.35));
  return env(mapTime(out, wobble), 0.05, 0.33, 0.11);
}

function jump(r) {
  const out = silence(0.2);
  add(out, norm(bell(filter(noise(0.19, r), 'bp', (t) => 350 + 3000 * t, 1.1)), 0.7));
  add(out, norm(thud(r, 170, 0.025), 0.6));
  return out;
}

function landSoft(r) {
  const out = silence(0.25);
  add(out, norm(thud(r, 170, 0.04), 1));
  add(out, norm(env(filter(noise(0.22, r), 'bp', 1400, 0.7), 0.008, 0.02, 0.05), 0.35));
  add(out, norm(modes(0.2, [[88, 1, 0.05]], r), 0.5));
  return out;
}

function landHard(r) {
  const out = silence(0.45);
  add(out, norm(perc(tone(0.4, (t) => 45 + 80 * Math.exp(-t / 0.04)), 0.003, 0.08), 1));
  add(out, norm(thud(r, 520, 0.05), 0.9));
  add(out, norm(filter(grains(0.35, r, { n: 30, span: 0.22 }), 'bp', 2000, 0.6), 0.3), 1, 0.025);
  add(out, norm(click(r, 900, 0.012), 0.4));
  return out;
}

function mantle(r) {
  const out = silence(0.5);
  add(out, norm(scrape(r, 0.24, 700, 1500, 0.9), 0.6));
  add(out, norm(modes(0.12, [[140, 1, 0.035], [320, 0.5, 0.022]], r), 0.6), 1, 0.05);
  add(out, norm(thud(r, 210, 0.03), 0.8), 1, 0.31);
  add(out, norm(click(r, 1500, 0.008), 0.25), 1, 0.31);
  return out;
}

function splash(r) {
  const out = silence(0.7);
  add(out, norm(filter(perc(noise(0.6, r), 0.006, 0.14), 'lp', (t) => 800 + 4500 * Math.exp(-t / 0.12), 0.8), 0.9));
  add(out, norm(env(filter(noise(0.55, r), 'hp', 2500), 0.05, 0.05, 0.11), 0.35), 1, 0.04);
  return bubbles(out, r, 8, 0.45);
}

function swim(r) {
  const out = silence(0.45);
  const pitch = 0.85 + r() * 0.3;
  add(out, norm(bell(filter(noise(0.43, r), 'bp', (t) => (450 + 900 * Math.sin((Math.PI * t) / 0.43)) * pitch, 1)), 0.8));
  add(out, norm(bell(filter(noise(0.43, r), 'lp', 420)), 0.5));
  return bubbles(out, r, 3, 0.3);
}

function deploy(r) {
  const out = silence(0.8);
  add(out, norm(filter(perc(noise(0.42, r), 0.012, 0.09), 'lp', (t) => 300 + 2800 * Math.exp(-t / 0.07)), 1));
  add(out, norm(click(r, 2200, 0.008), 0.6), 1, 0.015);
  const flutter = mapTime(filter(noise(0.72, r), 'bp', 900, 0.8), (t) => (0.5 + 0.5 * Math.sin(TAU * 23 * t + 3 * Math.sin(TAU * 3 * t))) ** 2);
  add(out, norm(env(flutter, 0.05, 0.18, 0.17), 0.55), 1, 0.06);
  return out;
}

// ---------------------------------------------------------------- weapons

function gunshot(r, p) {
  const out = silence(p.seconds);
  const [crackHp, crackDecay, crackWeight] = p.crack;
  const [bodyLp, bodyDecay, bodyWeight] = p.body;
  const [from, to, punchDecay, punchWeight] = p.punch;
  const [tailLp, tailDecay, tailWeight] = p.tail;
  add(out, norm(filter(perc(noise(0.08, r), 0.0004, crackDecay), 'hp', crackHp), crackWeight));
  add(out, norm(filter(perc(noise(p.seconds * 0.7, r), 0.001, bodyDecay), 'lp', bodyLp), bodyWeight));
  add(out, norm(perc(tone(p.seconds * 0.8, (t) => to + (from - to) * Math.exp(-t / (punchDecay * 0.6))), 0.001, punchDecay), punchWeight));
  add(out, norm(env(filter(noise(p.seconds, r), 'lp', tailLp), 0.02, 0.01, tailDecay), tailWeight));
  const dry = out.slice(0, count(0.12));
  for (const [delay, gain, lp] of p.echoes ?? []) add(out, filter(dry, 'lp', lp), gain, delay);
  return drive(norm(out), p.drive);
}

const CARBINE = { seconds: 0.4, crack: [1700, 0.012, 1.1], body: [3600, 0.045, 1], punch: [180, 55, 0.045, 0.65], tail: [1300, 0.1, 0.35], drive: 2 };
const SCATTER = { seconds: 0.65, crack: [900, 0.022, 0.9], body: [2400, 0.09, 1], punch: [140, 38, 0.1, 0.9], tail: [900, 0.17, 0.45], drive: 2.4 };
const LONGRIFLE = {
  seconds: 0.85, crack: [2600, 0.009, 1.4], body: [4200, 0.045, 0.9], punch: [105, 34, 0.14, 0.75], tail: [1600, 0.2, 0.3], drive: 2.2,
  echoes: [[0.13, 0.28, 1800], [0.29, 0.16, 1100]],
};

/** The same weapons heard from far off: no crack, long rolling tail. */
function farShot(r, p) {
  const out = silence(p.seconds);
  add(out, norm(filter(perc(noise(p.seconds * 0.6, r), 0.012, p.decay), 'lp', p.lp), 1));
  add(out, norm(perc(tone(p.seconds * 0.7, (t) => p.boom[1] + (p.boom[0] - p.boom[1]) * Math.exp(-t / 0.05)), 0.006, p.boom[2]), 0.8));
  add(out, norm(env(filter(noise(p.seconds, r), 'lp', p.lp * 0.6), 0.09, 0.02, p.decay * 3), 0.4));
  const dry = out.slice(0, count(0.15));
  for (const [delay, gain, lp] of p.echoes ?? []) add(out, filter(dry, 'lp', lp), gain, delay);
  return out;
}

function reload(weapon, done, r) {
  const out = silence(done ? 0.44 : 0.42);
  if (weapon === 'carbine' && !done) {
    add(out, norm(clack(r, 2300), 0.8));
    add(out, norm(scrape(r, 0.12, 1200, 2200), 0.45), 1, 0.07);
    add(out, norm(clack(r, 1500), 0.9), 1, 0.22);
  } else if (weapon === 'carbine') {
    add(out, norm(clack(r, 1600), 0.9));
    add(out, norm(thud(r, 320, 0.02), 0.6));
    add(out, norm(scrape(r, 0.1, 2000, 2800), 0.4), 1, 0.15);
    add(out, norm(clack(r, 2700), 1), 1, 0.27);
  } else if (weapon === 'scattergun' && !done) {
    add(out, norm(clack(r, 1100), 0.9));
    add(out, norm(perc(tone(0.14, (t) => 620 + 60 * Math.sin(TAU * 35 * t)), 0.004, 0.04), 0.25), 1, 0.02);
    add(out, norm(clack(r, 900), 0.8), 1, 0.2);
  } else if (weapon === 'scattergun') {
    add(out, norm(clack(r, 1400), 0.6));
    add(out, norm(clack(r, 1300), 0.6), 1, 0.1);
    add(out, norm(scrape(r, 0.11, 900, 600), 0.55), 1, 0.19);
    add(out, norm(clack(r, 1000), 1), 1, 0.3);
    add(out, norm(thud(r, 380, 0.018), 0.6), 1, 0.3);
  } else if (!done) {
    add(out, norm(clack(r, 2500), 0.8));
    add(out, norm(scrape(r, 0.17, 2600, 1700, 3), 0.55), 1, 0.05);
    add(out, norm(clack(r, 1900), 0.9), 1, 0.23);
  } else {
    add(out, norm(scrape(r, 0.13, 1700, 2700, 3), 0.5));
    add(out, norm(clack(r, 2000), 0.9), 1, 0.13);
    add(out, norm(clack(r, 2900), 1), 1, 0.27);
  }
  return out;
}

function dryFire(r) {
  const out = silence(0.11);
  add(out, norm(click(r, 3300, 0.006, 2), 1));
  add(out, norm(click(r, 2100, 0.005, 2), 0.5), 1, 0.045);
  return out;
}

function equip(r) {
  const out = silence(0.28);
  add(out, norm(scrape(r, 0.2, 700, 1100, 0.9), 0.55));
  add(out, norm(clack(r, 2000), 0.6), 1, 0.13);
  return out;
}

function meleeSwing(r) {
  const pitch = 0.85 + r() * 0.3;
  return bell(filter(noise(0.27, r), 'bp', (t) => (350 + 1500 * Math.sin((Math.PI * t) / 0.27)) * pitch, 2.2));
}

function meleeHit(r) {
  const out = silence(0.24);
  add(out, norm(thud(r, 600, 0.028), 1));
  add(out, norm(modes(0.2, [[210, 0.7, 0.04], [525, 0.35, 0.022]], r), 0.6));
  add(out, norm(click(r, 1200 + r() * 300, 0.008), 0.5));
  return out;
}

function impact(surface, r) {
  const out = silence(0.18);
  const j = () => 0.88 + r() * 0.24;
  switch (surface) {
    case 'stone':
      add(out, norm(click(r, 2900 * j(), 0.006), 1));
      add(out, norm(filter(grains(0.15, r, { n: 18, span: 0.1 }), 'hp', 2000), 0.45), 1, 0.01);
      add(out, norm(thud(r, 270, 0.018), 0.5));
      return out;
    case 'grass':
      add(out, norm(thud(r, 560 * j(), 0.022), 1));
      add(out, norm(filter(grains(0.12, r, { n: 10, span: 0.07 }), 'bp', 2200, 1), 0.35));
      return out;
    case 'sand':
      add(out, norm(filter(perc(noise(0.17, r), 0.004, 0.032), 'lp', 1500 * j()), 1));
      add(out, norm(thud(r, 160, 0.015), 0.4));
      return out;
    case 'metal': {
      const f = j();
      add(out, norm(click(r, 4000, 0.004), 0.6));
      add(out, norm(modes(0.17, [[1320 * f, 1, 0.045], [2870 * f, 0.6, 0.03], [4350 * f, 0.3, 0.018]], r), 0.9));
      return out;
    }
    case 'wood': {
      const f = j();
      add(out, norm(modes(0.16, [[268 * f, 1, 0.028], [642 * f, 0.6, 0.018], [1420 * f, 0.3, 0.011]], r), 1));
      add(out, norm(filter(grains(0.1, r, { n: 9, span: 0.05 }), 'hp', 3000), 0.35));
      return out;
    }
    case 'water':
      add(out, norm(perc(tone(0.07, (t) => 450 + 14000 * t * t * 10), 0.002, 0.018), 0.8));
      add(out, norm(env(filter(noise(0.17, r), 'bp', 1500 * j(), 0.9), 0.008, 0.015, 0.035), 0.6), 1, 0.008);
      return out;
    case 'gravel':
      add(out, norm(filter(grains(0.17, r, { n: 32, span: 0.08 }), 'bp', 1800 * j(), 0.7), 1));
      add(out, norm(thud(r, 300, 0.015), 0.4));
      return out;
    default:
      // flesh: a muted slap, nothing graphic
      add(out, norm(thud(r, 420 * j(), 0.028), 1));
      add(out, norm(bell(filter(noise(0.05, r), 'bp', 950 * j(), 1.4)), 0.4));
      return out;
  }
}

// ---------------------------------------------------------------- combat feedback

function shieldHit(r) {
  const out = silence(0.22);
  add(out, norm(perc(fm(0.21, 1150, 310, (t) => 5 * Math.exp(-t / 0.05)), 0.001, 0.05), 0.9));
  add(out, norm(env(filter(noise(0.18, r), 'hp', 3500), 0.004, 0.01, 0.03), 0.3));
  return out;
}

function armorBreak(r) {
  const out = silence(0.5);
  add(out, norm(filter(perc(noise(0.15, r), 0.001, 0.03), 'hp', 2000), 0.8));
  for (let i = 0; i < 18; i++) {
    const f = 1900 + r() * 4600;
    add(out, modes(0.3, [[f, 0.1 + r() * 0.15, 0.025 + r() * 0.1]], r), 1, r() * 0.09);
  }
  add(out, norm(perc(fm(0.4, (t) => 500 + 900 * Math.exp(-t / 0.1), 173, () => 2), 0.002, 0.1), 0.35));
  return out;
}

function headshot(r) {
  const out = silence(0.34);
  add(out, norm(modes(0.33, [[1760, 1, 0.1], [2637, 0.6, 0.07], [4435, 0.3, 0.035]]), 1));
  add(out, norm(click(r, 5000, 0.003), 0.3));
  return out;
}

function hitmarker(r) {
  const out = silence(0.07);
  add(out, norm(perc(tone(0.065, 1450), 0.001, 0.012), 1));
  add(out, norm(click(r, 2900, 0.003), 0.4));
  return out;
}

function elimination(r) {
  const out = silence(0.6);
  add(out, norm(perc(tone(0.55, (t) => 110 + 320 * Math.exp(-t / 0.12)), 0.005, 0.17), 1));
  add(out, norm(perc(tone(0.5, (t) => 55 + 160 * Math.exp(-t / 0.12)), 0.005, 0.2), 0.55));
  add(out, norm(filter(grains(0.5, r, { n: 40, span: 0.35 }), 'bp', 1600, 0.7), 0.3), 1, 0.05);
  return out;
}

function elimConfirm() {
  const out = silence(0.28);
  add(out, blip(660, 0.09), 0.8);
  add(out, blip(990, 0.19), 1, 0.085);
  return out;
}

function hurt(r) {
  const out = silence(0.22);
  add(out, norm(thud(r, 380, 0.04), 1));
  add(out, norm(perc(tone(0.2, (t) => 75 + 75 * Math.exp(-t / 0.05)), 0.002, 0.05), 0.7));
  add(out, norm(click(r, 800, 0.01), 0.3));
  return out;
}

function stormTick(r) {
  const out = silence(0.28);
  add(out, norm(filter(grains(0.27, r, { n: 26, span: 0.2, len: [0.001, 0.004] }), 'hp', 1500), 0.7));
  add(out, norm(env(filter(tone(0.27, 96, 'saw'), 'lp', 900), 0.008, 0.08, 0.05), 0.6));
  add(out, norm(perc(fm(0.2, 700, 53, (t) => 8 * Math.exp(-t / 0.08)), 0.002, 0.05), 0.35));
  return out;
}

// ---------------------------------------------------------------- items

function pickup() {
  const out = silence(0.18);
  add(out, blip(880, 0.065), 0.8);
  add(out, blip(1320, 0.12), 1, 0.055);
  return out;
}

function cacheOpen(r) {
  const out = silence(0.8);
  add(out, norm(clack(r, 900), 1));
  add(out, norm(env(filter(tone(0.3, (t) => 90 + 200 * t + 6 * Math.sin(TAU * 31 * t), 'saw'), 'bp', 720, 3), 0.03, 0.14, 0.04), 0.45), 1, 0.05);
  add(out, norm(modes(0.5, [[1047, 1, 0.16]]), 0.4), 1, 0.25);
  add(out, norm(modes(0.45, [[1319, 1, 0.16]]), 0.4), 1, 0.33);
  add(out, norm(modes(0.38, [[1568, 1, 0.16]]), 0.45), 1, 0.41);
  return out;
}

function drop(r) {
  const out = silence(0.22);
  add(out, norm(thud(r, 210, 0.035), 1));
  add(out, norm(scrape(r, 0.12, 1100, 700, 1), 0.3), 1, 0.02);
  return out;
}

function useStart(r) {
  const out = silence(0.3);
  add(out, norm(env(filter(noise(0.28, r), 'hp', 3000), 0.02, 0.05, 0.055), 0.7));
  add(out, norm(click(r, 1500, 0.008), 0.5));
  add(out, blip(520, 0.13), 0.3, 0.08);
  return out;
}

/** Seamless hum: the tones complete whole cycles and the noise is crossfaded into its start. */
function healLoop(r) {
  const seconds = 0.8;
  const fade = count(0.12);
  const n = count(seconds);
  const air = norm(filter(noise(seconds + 0.2, r), 'bp', 2300, 1.4), 1);
  const looped = silence(seconds);
  for (let i = 0; i < n; i++) {
    looped[i] = i < fade ? air[i] * Math.sqrt(i / fade) + air[n + i] * Math.sqrt(1 - i / fade) : air[i];
  }
  const out = silence(seconds);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const swell = 0.65 + 0.35 * Math.sin(TAU * 2.5 * t);
    const hum = 0.6 * Math.sin(TAU * 330 * t) + 0.3 * Math.sin(TAU * 495 * t);
    out[i] = swell * (hum + 0.12 * looped[i]);
  }
  return out;
}

function healDone() {
  const out = silence(0.5);
  add(out, env(add(tone(0.24, 523), tone(0.24, 1046), 0.2), 0.02, 0.07, 0.05), 0.8);
  add(out, env(add(tone(0.36, 784), tone(0.36, 1568), 0.2), 0.02, 0.1, 0.07), 1, 0.13);
  return out;
}

function armorDone(r) {
  const out = silence(0.5);
  add(out, norm(env(fm(0.34, (t) => 300 + 1800 * t, 150, () => 3), 0.02, 0.2, 0.05), 0.7));
  add(out, norm(clack(r, 2200), 0.7), 1, 0.3);
  add(out, norm(modes(0.2, [[1568, 1, 0.07], [2349, 0.5, 0.05]]), 0.35), 1, 0.3);
  return out;
}

function harvest(r) {
  const out = silence(0.3);
  const f = 0.9 + r() * 0.2;
  add(out, norm(click(r, 2500 * f, 0.006), 0.6));
  add(out, norm(modes(0.28, [[690 * f, 1, 0.055], [1610 * f, 0.6, 0.038], [2480 * f, 0.35, 0.024]], r), 0.8));
  add(out, norm(filter(grains(0.24, r, { n: 18, span: 0.15 }), 'bp', 2200, 0.8), 0.35), 1, 0.02);
  add(out, norm(thud(r, 300, 0.02), 0.5));
  return out;
}

// ---------------------------------------------------------------- structures

function buildPlace(r) {
  const out = silence(0.3);
  add(out, norm(thud(r, 320, 0.045), 1));
  add(out, norm(modes(0.28, [[142, 1, 0.065], [337, 0.6, 0.04], [912, 0.25, 0.02]], r), 0.8));
  add(out, norm(clack(r, 1300), 0.5), 1, 0.09);
  return out;
}

function pieceHit(r) {
  const out = silence(0.2);
  const f = 0.9 + r() * 0.2;
  add(out, norm(modes(0.19, [[190 * f, 1, 0.038], [436 * f, 0.7, 0.028], [892 * f, 0.35, 0.017]], r), 1));
  add(out, norm(click(r, 1600 * f, 0.008), 0.5));
  add(out, norm(thud(r, 420, 0.018), 0.5));
  return out;
}

function pieceBreak(r) {
  const out = silence(0.65);
  add(out, norm(filter(perc(noise(0.5, r), 0.002, 0.09), 'lp', 3200), 1));
  add(out, norm(filter(grains(0.62, r, { n: 80, span: 0.42, len: [0.002, 0.01], bias: 1.6 }), 'bp', 1500, 0.6), 0.75));
  add(out, norm(perc(tone(0.45, (t) => 40 + 55 * Math.exp(-t / 0.08)), 0.003, 0.12), 0.8));
  for (let i = 0; i < 6; i++) add(out, norm(click(r, 1800 + r() * 2200, 0.006), 0.2 + r() * 0.25), 1, 0.04 + r() * 0.3);
  return out;
}

function editConfirm(r) {
  const out = silence(0.2);
  add(out, norm(clack(r, 1900), 0.8));
  add(out, norm(clack(r, 2800), 0.85), 1, 0.06);
  add(out, blip(1250, 0.1), 0.25, 0.07);
  return out;
}

function door(r) {
  const out = silence(0.45);
  const wobble = [];
  for (let i = 0; i < 12; i++) wobble.push(r() * 40 - 20);
  const creak = filter(tone(0.3, (t) => 170 + 90 * t + wobble[Math.floor(t * 36) % 12], 'saw'), 'bp', 1100, 4);
  add(out, norm(env(creak, 0.04, 0.19, 0.035), 0.55));
  add(out, norm(clack(r, 820), 1), 1, 0.32);
  add(out, norm(thud(r, 210, 0.022), 0.6), 1, 0.33);
  return out;
}

function repair(r) {
  const out = silence(0.36);
  [1600, 1900, 2200, 2500].forEach((f, i) => add(out, norm(clack(r, f), 0.7), 1, i * 0.06));
  add(out, blip(700, 0.12), 0.3, 0.23);
  return out;
}

function collapseWarning(r) {
  const out = silence(0.75);
  const groan = tone(0.74, (t) => 70 - 28 * t + 5 * Math.sin(TAU * 9 * t), 'saw');
  add(out, norm(env(filter(groan, 'bp', 430, 3), 0.1, 0.42, 0.09), 1));
  add(out, norm(env(filter(groan, 'bp', 920, 5), 0.2, 0.32, 0.08), 0.5));
  add(out, norm(filter(grains(0.73, r, { n: 40, span: 0.66, bias: 0.7 }), 'bp', 2200, 0.8), 0.5));
  return out;
}

// ---------------------------------------------------------------- towers, storm, match, interface

function braceHit(r) {
  const out = silence(0.6);
  add(out, norm(modes(0.58, [[182, 1, 0.19], [423, 0.75, 0.15], [771, 0.55, 0.11], [1262, 0.35, 0.075], [2105, 0.2, 0.045]], r), 1));
  add(out, norm(click(r, 2400, 0.008), 0.6));
  add(out, norm(thud(r, 250, 0.03), 0.6));
  return out;
}

/** A rising-falling siren over groaning metal. Lasts about as long as the warning. */
function towerWarning(r) {
  const seconds = 2.6;
  const out = silence(seconds);
  const wail = (t) => 610 + 170 * Math.sin(TAU * 1.15 * t - Math.PI / 2);
  const siren = add(tone(seconds, wail), tone(seconds, (t) => 3 * wail(t)), 0.28);
  add(out, norm(env(filter(siren, 'lp', 2600), 0.08, 2.3, 0.07), 0.85));
  const groan = tone(seconds, (t) => 52 + 7 * Math.sin(TAU * 0.9 * t), 'saw');
  add(out, norm(env(filter(groan, 'bp', 300, 2), 0.3, 2.0, 0.09), 0.5));
  for (let i = 0; i < 5; i++) {
    const f = 120 + r() * 160;
    const creak = bell(filter(tone(0.24, (t) => f + 260 * t + 14 * Math.sin(TAU * 29 * t), 'saw'), 'bp', 1000 + r() * 700, 5));
    add(out, norm(creak, 0.45), 1, 0.15 + i * 0.45 + r() * 0.2);
  }
  return out;
}

function towerCrash(r) {
  const out = silence(2);
  add(out, norm(perc(tone(1.8, (t) => 26 + 46 * Math.exp(-t / 0.18)), 0.004, 0.42), 1));
  add(out, norm(filter(perc(noise(1.9, r), 0.004, 0.46), 'lp', (t) => 250 + 1600 * Math.exp(-t / 0.25)), 1));
  add(out, norm(filter(grains(1.9, r, { n: 170, span: 1.25, len: [0.003, 0.016], bias: 1.7 }), 'bp', 1400, 0.6), 0.6));
  const steel = [[118, 1, 0.33], [307, 0.7, 0.28], [655, 0.4, 0.19], [1180, 0.25, 0.11]];
  add(out, norm(modes(1.3, steel, r), 0.6), 1, 0.03);
  add(out, norm(modes(1.2, steel.map(([f, a, d]) => [f * 1.13, a, d]), r), 0.35), 1, 0.55);
  return out;
}

/** Three two-tone alarm pulses. */
function stormWarning() {
  const out = silence(1.2);
  for (let i = 0; i < 3; i++) {
    const at = i * 0.39;
    for (const [k, f] of [740, 988].entries()) {
      const note = add(add(tone(0.14, f), tone(0.14, f * 3), 0.18), tone(0.14, f * 0.5), 0.3);
      add(out, env(note, 0.01, 0.095, 0.012), 0.8, at + k * 0.135);
    }
  }
  return out;
}

function stormClosing(r) {
  const out = silence(1.5);
  const swell = (t) => Math.sin((Math.PI * t) / 1.5);
  add(out, norm(mapTime(filter(noise(1.5, r), 'lp', (t) => 200 + 900 * swell(t)), (t) => swell(t) ** 1.5), 1));
  add(out, norm(mapTime(filter(noise(1.5, r), 'bp', (t) => 900 + 400 * swell(t), 7), (t) => swell(t) ** 2), 0.3));
  for (const at of [0.2, 0.55]) add(out, env(add(tone(0.25, 392), tone(0.25, 784), 0.25), 0.015, 0.16, 0.03), 0.45, at);
  return out;
}

function chime(notes, seconds) {
  const out = silence(seconds);
  for (const [f, at, length] of notes) {
    const note = add(add(tone(length, f), tone(length, f * 2), 0.18), tone(length, f * 3), 0.06);
    add(out, env(note, 0.012, length * 0.3, length * 0.18), 0.8, at);
  }
  return out;
}

const uiMove = () => perc(tone(0.045, 1750), 0.001, 0.008);
const uiAccept = () => add(add(silence(0.14), blip(880, 0.055), 0.8), blip(1320, 0.09), 1, 0.045);
const uiBack = () => add(add(silence(0.14), blip(990, 0.055), 0.8), blip(660, 0.09), 1, 0.045);
function uiError() {
  const out = silence(0.2);
  const buzz = env(filter(tone(0.08, 175, 'square'), 'lp', 1200), 0.004, 0.055, 0.008);
  add(out, buzz, 1);
  add(out, buzz, 1, 0.1);
  return out;
}

// ---------------------------------------------------------------- catalogue

const SURFACES = ['stone', 'grass', 'sand', 'metal', 'wood', 'gravel', 'water'];
const STEP_LEVEL = { stone: 0.5, grass: 0.36, sand: 0.38, metal: 0.5, wood: 0.48, gravel: 0.46, water: 0.45 };
const IMPACT_VARIANTS = { stone: 2, grass: 1, sand: 1, metal: 2, wood: 2, water: 1, gravel: 1, flesh: 1 };

/** name -> { level (peak), variants, loop, make(random) } */
export const CLIPS = {};
const clip = (name, level, make, variants = 1, loop = false) => (CLIPS[name] = { level, make, variants, loop });

for (const s of SURFACES) clip(`step_${s}`, STEP_LEVEL[s], (r) => step(s, r), 3);
clip('slide', 0.42, slide);
clip('jump', 0.32, jump);
clip('land_soft', 0.5, landSoft);
clip('land_hard', 0.8, landHard);
clip('mantle', 0.45, mantle);
clip('splash', 0.7, splash);
clip('swim', 0.38, swim, 2);
clip('deploy', 0.65, deploy);
clip('shot_carbine', 0.9, (r) => gunshot(r, CARBINE), 3);
clip('shot_scattergun', 0.95, (r) => gunshot(r, SCATTER), 2);
clip('shot_longrifle', 0.95, (r) => gunshot(r, LONGRIFLE), 2);
clip('shot_carbine_far', 0.7, (r) => farShot(r, { seconds: 0.55, lp: 750, decay: 0.05, boom: [125, 52, 0.06] }));
clip('shot_scattergun_far', 0.7, (r) => farShot(r, { seconds: 0.7, lp: 520, decay: 0.085, boom: [100, 36, 0.11] }));
clip('shot_longrifle_far', 0.75, (r) =>
  farShot(r, { seconds: 0.9, lp: 950, decay: 0.055, boom: [82, 32, 0.15], echoes: [[0.18, 0.45, 700], [0.38, 0.25, 500]] }),
);
clip('dry_fire', 0.4, dryFire);
for (const w of ['carbine', 'scattergun', 'longrifle']) {
  clip(`reload_${w}_start`, 0.5, (r) => reload(w, false, r));
  clip(`reload_${w}_end`, 0.52, (r) => reload(w, true, r));
}
clip('equip', 0.4, equip);
clip('melee_swing', 0.4, meleeSwing, 2);
clip('melee_hit', 0.65, meleeHit, 2);
for (const [s, variants] of Object.entries(IMPACT_VARIANTS)) clip(`impact_${s}`, 0.55, (r) => impact(s, r), variants);
clip('shield_hit', 0.5, shieldHit);
clip('armor_break', 0.7, armorBreak);
clip('headshot', 0.55, headshot);
clip('hitmarker', 0.4, hitmarker);
clip('elimination', 0.6, elimination);
clip('elim_confirm', 0.5, elimConfirm);
clip('hurt', 0.6, hurt);
clip('storm_tick', 0.5, stormTick);
clip('pickup', 0.4, pickup);
clip('cache_open', 0.55, cacheOpen);
clip('drop', 0.4, drop);
clip('use_start', 0.35, useStart);
clip('heal_loop', 0.22, healLoop, 1, true);
clip('heal_done', 0.4, healDone);
clip('armor_done', 0.5, armorDone);
clip('harvest', 0.55, harvest, 2);
clip('build_place', 0.65, buildPlace);
clip('piece_hit', 0.6, pieceHit, 2);
clip('piece_break', 0.85, pieceBreak, 2);
clip('edit_confirm', 0.45, editConfirm);
clip('door', 0.5, door);
clip('repair', 0.45, repair);
clip('collapse_warning', 0.6, collapseWarning);
clip('brace_hit', 0.75, braceHit);
clip('tower_warning', 0.65, towerWarning);
clip('tower_crash', 0.95, towerCrash);
clip('storm_warning', 0.45, stormWarning);
clip('storm_closing', 0.6, stormClosing);
clip('match_end', 0.45, () => chime([[523, 0, 0.42], [392, 0.3, 0.68]], 1));
clip('match_win', 0.45, () => chime([[523, 0, 0.24], [659, 0.17, 0.24], [784, 0.34, 0.72]], 1.08));
clip('ui_move', 0.25, uiMove);
clip('ui_accept', 0.35, uiAccept);
clip('ui_back', 0.3, uiBack);
clip('ui_error', 0.3, uiError);

// ---------------------------------------------------------------- output

/** Drops inaudible tail, fades the edges so nothing clicks, and sets the level. */
function finish(x, level, loop) {
  let out = norm(x, level);
  if (loop) return out;
  let end = out.length;
  while (end > 1 && Math.abs(out[end - 1]) < 0.002) end--;
  out = out.slice(0, Math.min(out.length, end + count(0.006)));
  const fadeIn = Math.min(out.length, count(0.0005));
  const fadeOut = Math.min(out.length, count(0.008));
  for (let i = 0; i < fadeIn; i++) out[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i++) out[out.length - 1 - i] *= i / fadeOut;
  return out;
}

function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  samples.forEach((v, i) => data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), i * 2));
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SR, 24);
  header.writeUInt32LE(SR * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

export function generate(outDir) {
  mkdirSync(outDir, { recursive: true });
  const clips = {};
  let bytes = 0;
  let files = 0;
  for (const [name, { level, make, variants, loop }] of Object.entries(CLIPS)) {
    clips[name] = [];
    for (let v = 0; v < variants; v++) {
      const file = variants > 1 ? `${name}_${v + 1}.wav` : `${name}.wav`;
      const data = wav(finish(make(seeded(`${name}#${v}`)), level, loop));
      writeFileSync(join(outDir, file), data);
      clips[name].push(file);
      bytes += data.length;
      files++;
    }
  }
  const manifest = {
    version: 1,
    format: 'wav pcm16 mono',
    sampleRate: SR,
    license: 'CC0-1.0',
    source: 'Synthesized by scripts/generate-audio.mjs; original to this repository.',
    clips,
  };
  writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return { files, bytes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = process.argv.indexOf('--out');
  const outDir = flag > 0 ? resolve(process.argv[flag + 1]) : fileURLToPath(new URL('../public/audio/', import.meta.url));
  const { files, bytes } = generate(outDir);
  console.log(`Wrote ${files} clips (${(bytes / 1024 / 1024).toFixed(2)} MiB) and manifest.json to ${outDir}`);
}
