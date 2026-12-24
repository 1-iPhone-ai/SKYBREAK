/**
 * Top-down preview of the authored island as a PPM image, for eyeballing layout.
 *
 *   npx tsx scripts/render-map.ts <out.ppm> [centreX centreZ spanMetres pixelsPerMetre]
 *
 * North is up. Terrain is hill-shaded, colliders are tinted by their visual kind
 * and brightened with height; pickups, towers and practice volumes are overlaid.
 * Convert with `ffmpeg -i out.ppm out.png`.
 */
import { writeFileSync } from 'node:fs';
import { buildIsland } from '../src/map/island';
import type { Zone } from '../src/map/types';
import { makeCollider, toLocalX, toLocalZ, topAtLocal, type ColliderDef, type VisualKind } from '../src/sim/world/collider';

type RGB = readonly [number, number, number];

const [out, cxArg, czArg, spanArg, ppmArg] = process.argv.slice(2);
if (!out) {
  console.error('usage: render-map.ts <out.ppm> [centreX centreZ span pixelsPerMetre]');
  process.exit(1);
}
const centreX = Number(cxArg ?? 0);
const centreZ = Number(czArg ?? 0);
const span = Number(spanArg ?? 640);
const scale = Number(ppmArg ?? 1.5);
const size = Math.round(span * scale);
const image = new Uint8Array(size * size * 3);
const map = buildIsland();
const minX = centreX - span / 2;
const minZ = centreZ - span / 2;

const put = (i: number, j: number, c: RGB, alpha = 1): void => {
  if (i < 0 || j < 0 || i >= size || j >= size) return;
  const k = (j * size + i) * 3;
  for (let n = 0; n < 3; n++) image[k + n] = Math.min(255, Math.round(image[k + n]! * (1 - alpha) + c[n]! * alpha));
};
const toPx = (x: number, z: number): [number, number] => [Math.floor((x - minX) * scale), Math.floor((z - minZ) * scale)];

const SURFACE: Record<string, RGB> = {
  grass: [104, 146, 84],
  sand: [214, 196, 148],
  stone: [208, 201, 184],
  gravel: [160, 146, 124],
  metal: [150, 150, 160],
  wood: [150, 120, 80],
  water: [30, 110, 140],
};

for (let j = 0; j < size; j++) {
  const z = minZ + (j + 0.5) / scale;
  for (let i = 0; i < size; i++) {
    const x = minX + (i + 0.5) / scale;
    const h = map.terrain.heightAt(x, z);
    const n = map.terrain.normalAt(x, z);
    const light = Math.max(0.35, Math.min(1.25, 0.55 + 0.75 * (-n.x * 0.5 + n.y * 0.6 - n.z * 0.5) + (h - 8) * 0.008));
    let c = SURFACE[map.terrain.surfaceAt(x, z)]!;
    c = [c[0] * light, c[1] * light, c[2] * light];
    if (h < map.waterLevel) {
      const deep = Math.min(1, (map.waterLevel - h) / 6);
      c = [70 - 55 * deep, 186 - 106 * deep, 190 - 68 * deep];
    }
    put(i, j, c);
  }
}

const VISUAL: Record<VisualKind, RGB> = {
  limestone: [232, 224, 204],
  stone: [176, 170, 156],
  rock: [148, 138, 124],
  copper: [196, 118, 74],
  metal: [120, 128, 140],
  wood: [142, 108, 70],
  deck: [176, 134, 88],
  rail: [70, 74, 86],
  beam: [240, 90, 60],
  turbine: [236, 240, 244],
  dam: [190, 186, 178],
  panel: [210, 156, 96],
  crate: [168, 122, 60],
  roof: [200, 100, 70],
  warehouse: [216, 200, 176],
  rubble: [130, 120, 108],
  mast: [250, 250, 250],
  brace: [255, 40, 200],
  walkway: [164, 170, 182],
  channel: [120, 120, 110],
  tank: [90, 140, 150],
  solar: [60, 80, 180],
  bunker: [188, 176, 150],
  sandbag: [190, 170, 120],
  piece: [200, 200, 80],
  invisible: [40, 80, 40],
};

const heights = new Float32Array(size * size).fill(-Infinity);
function drawCollider(def: ColliderDef, tint?: RGB): void {
  const c = makeCollider(0, def, { kind: 'static', id: 0 });
  const [i0, j0] = toPx(c.minX, c.minZ);
  const [i1, j1] = toPx(c.maxX, c.maxZ);
  for (let j = Math.max(0, j0); j <= Math.min(size - 1, j1); j++) {
    for (let i = Math.max(0, i0); i <= Math.min(size - 1, i1); i++) {
      const x = minX + (i + 0.5) / scale;
      const z = minZ + (j + 0.5) / scale;
      const lx = toLocalX(c, x, z);
      const lz = toLocalZ(c, x, z);
      if (Math.abs(lx) > def.hx + 0.5 / scale || Math.abs(lz) > def.hz + 0.5 / scale) continue;
      const top = topAtLocal(c, lx, lz);
      if (top < heights[j * size + i]!) continue;
      heights[j * size + i] = top;
      const base = tint ?? VISUAL[def.visual];
      const lift = Math.max(0.6, Math.min(1.2, 0.82 + (top - map.terrain.heightAt(x, z)) * 0.03));
      put(i, j, [Math.min(255, base[0] * lift), Math.min(255, base[1] * lift), Math.min(255, base[2] * lift)]);
    }
  }
}

for (const d of map.colliders) drawCollider(d);
for (const d of map.destructibles) for (const c of d.colliders) drawCollider(c);
for (const t of map.towers) {
  for (const c of t.standing) drawCollider(c);
  for (const b of t.braces) drawCollider(b.collider);
}

const disc = (x: number, z: number, r: number, c: RGB, alpha = 1): void => {
  const [ci, cj] = toPx(x, z);
  const pr = Math.max(1, r * scale);
  for (let j = -Math.ceil(pr); j <= pr; j++) {
    for (let i = -Math.ceil(pr); i <= pr; i++) if (i * i + j * j <= pr * pr) put(ci + i, cj + j, c, alpha);
  }
};
const line = (ax: number, az: number, bx: number, bz: number, c: RGB, dash = false): void => {
  const n = Math.ceil(Math.hypot(bx - ax, bz - az) * scale) + 1;
  for (let k = 0; k <= n; k++) {
    if (dash && Math.floor(k / 4) % 2 === 1) continue;
    const [i, j] = toPx(ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n);
    put(i, j, c);
  }
};
const ring = (x: number, z: number, r: number, c: RGB): void => {
  for (let k = 0; k < 96; k++) {
    const a = (k / 96) * Math.PI * 2;
    const b = ((k + 1) / 96) * Math.PI * 2;
    line(x + Math.cos(a) * r, z + Math.sin(a) * r, x + Math.cos(b) * r, z + Math.sin(b) * r, c);
  }
};

for (const d of map.decor) {
  if (d.kind === 'pine') disc(d.x, d.z, 1.5 * d.scale, [38, 82, 48], 0.85);
  else if (d.kind === 'shrub') disc(d.x, d.z, 0.7 * d.scale, [66, 110, 52], 0.8);
  else if (d.kind === 'grass') disc(d.x, d.z, 0.25, [150, 180, 90], 0.6);
  else if (d.kind === 'rotor') {
    line(d.x - 4, d.z, d.x + 4, d.z, [255, 255, 255]);
    line(d.x, d.z - 4, d.x, d.z + 4, [255, 255, 255]);
  } else if (d.kind === 'boat') disc(d.x, d.z, 2.2 * d.scale, [120, 80, 50]);
  else if (d.kind === 'buoy') disc(d.x, d.z, 0.9, [255, 140, 40]);
  else if (d.kind === 'sign') disc(d.x, d.z, 1, [255, 230, 60]);
}

for (const t of map.towers) {
  ring(t.updraft.x, t.updraft.z, t.updraft.radius, [90, 255, 255]);
  t.falls.forEach((f, i) => {
    const color: RGB = i === 0 ? [255, 80, 80] : [255, 200, 60];
    f.footprint.forEach((p, k) => {
      const q = f.footprint[(k + 1) % f.footprint.length]!;
      line(p.x, p.z, q.x, q.z, color, true);
    });
    for (let k = 0; k + 1 < f.path.length; k++) line(f.path[k]!.x, f.path[k]!.z, f.path[k + 1]!.x, f.path[k + 1]!.z, color, true);
  });
}
for (const z of map.protectedZones) ring(z.x, z.z, z.radius, [255, 0, 0]);

const ROLE: Record<string, RGB> = {
  weapon: [255, 40, 40],
  heal: [40, 255, 90],
  armor: [60, 120, 255],
  ammo: [255, 220, 0],
  any: [255, 255, 255],
};
for (const s of map.lootSpots) {
  disc(s.x, s.z, 1.1, [0, 0, 0]);
  disc(s.x, s.z, 0.75, ROLE[s.role]!);
}
for (const c of map.caches) {
  disc(c.x, c.z, 1.4, [0, 0, 0]);
  disc(c.x, c.z, 1, [230, 60, 230]);
}
for (const n of map.salvageNodes) {
  disc(n.x, n.z, 1.3, [0, 0, 0]);
  disc(n.x, n.z, 0.9, [255, 130, 0]);
}

if (scale >= 4) {
  const outline = (z: Zone, c: RGB) => {
    line(z.minX, z.minZ, z.maxX, z.minZ, c, true);
    line(z.maxX, z.minZ, z.maxX, z.maxZ, c, true);
    line(z.maxX, z.maxZ, z.minX, z.maxZ, c, true);
    line(z.minX, z.maxZ, z.minX, z.minZ, c, true);
  };
  for (const z of Object.values(map.practice.zones)) outline(z, [255, 255, 255]);
  for (const t of map.practice.targets) {
    line(t.a.x, t.a.z, t.b.x, t.b.z, [255, 0, 255]);
    disc(t.a.x, t.a.z, 0.5, [255, 0, 255]);
  }
  for (const r of map.practice.rack) disc(r.pos.x, r.pos.z, 0.35, [0, 0, 0]);
  for (const s of map.practice.switches) disc(s.pos.x, s.pos.z, 0.6, [0, 200, 255]);
}
disc(map.practice.spawn.x, map.practice.spawn.z, 0.8, [0, 255, 255]);
disc(map.practice.rival.spawn.x, map.practice.rival.spawn.z, 0.8, [255, 0, 120]);
disc(map.drill.playerSpawn.x, map.drill.playerSpawn.z, 0.8, [0, 255, 255]);
disc(map.drill.botSpawn.x, map.drill.botSpawn.z, 0.8, [255, 0, 120]);

writeFileSync(out, Buffer.concat([Buffer.from(`P6\n${size} ${size}\n255\n`), Buffer.from(image)]));
console.log(`wrote ${out} (${size}x${size})`);
