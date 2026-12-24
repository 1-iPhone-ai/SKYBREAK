/**
 * Writes docs/BALANCE.md from the tuning table, using the same damage, spread and
 * hitbox code as the simulation.
 *
 * Run with: npx tsx scripts/balance.ts
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { normalize, sub, v3 } from '../src/shared/math';
import { Rng } from '../src/shared/rng';
import { createActor } from '../src/sim/actor';
import { deflect, falloffAt, pelletDamage, roundDamage, spreadPattern, timeToEliminate, type TtkResult } from '../src/sim/combat/ballistics';
import { chestPoint, rayActor } from '../src/sim/combat/hitbox';
import { CONSUMABLES, HEALTH, INVENTORY, MELEE, MOVEMENT, RARITY, WEAPONS } from '../src/sim/tuning';
import type { Rarity, Ruleset, WeaponId } from '../src/sim/types';

const RANGES = [
  { label: 'close, 8 m', metres: 8 },
  { label: 'medium, 35 m', metres: 35 },
];

const POOLS: Record<Ruleset, { label: string; pool: number }[]> = {
  build: [
    { label: 'no armor', pool: HEALTH.max },
    { label: 'full armor', pool: HEALTH.max + HEALTH.armorMax },
  ],
  zero: [
    { label: 'overshield, no armor', pool: HEALTH.max + HEALTH.overshieldMax },
    { label: 'overshield + full armor', pool: HEALTH.max + HEALTH.overshieldMax + HEALTH.armorMax },
  ],
};

const IDS = Object.keys(WEAPONS) as WeaponId[];

const table = (head: string[], rows: string[][]): string =>
  [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');

const seconds = (t: number) => (Number.isFinite(t) ? `${t.toFixed(2)} s` : 'out of range');

function cell(r: TtkResult): string {
  if (!Number.isFinite(r.time)) return 'out of range';
  const reloads = r.reloads > 0 ? `, ${r.reloads} reload${r.reloads > 1 ? 's' : ''}` : '';
  return `${seconds(r.time)} (${r.shots} shot${r.shots > 1 ? 's' : ''}${reloads})`;
}

function ttkTable(ruleset: Ruleset): string {
  const head = ['Weapon', ...RANGES.flatMap((r) => POOLS[ruleset].map((p) => `${r.label}, ${p.label} (${p.pool})`))];
  const rows = IDS.map((id) => [
    WEAPONS[id].name,
    ...RANGES.flatMap((r) => POOLS[ruleset].map((p) => cell(timeToEliminate({ weapon: id, distance: r.metres, pool: p.pool })))),
  ]);
  return table(head, rows);
}

/**
 * Average projectiles per shot that hit a standing target aimed at the chest,
 * from the muzzle, with the given spread (no bloom, recoil or movement).
 */
function averageHits(id: WeaponId, distance: number, spreadDeg: number): number {
  const w = WEAPONS[id];
  const rng = new Rng(`balance:${id}:${distance}:${spreadDeg}`);
  const target = createActor(0, { name: 'target', isBot: false, variant: 0 }, 'build');
  target.pos = v3(0, 0, -(distance + 0.36));
  target.move = 'ground';
  target.grounded = true;
  const muzzle = v3(0, MOVEMENT.standView - 0.22, 0);
  const aim = normalize(sub(chestPoint(target), muzzle));
  const samples = 20000;
  let hits = 0;
  for (let i = 0; i < samples; i++) {
    for (const off of spreadPattern(rng, w.pellets, (spreadDeg * Math.PI) / 180)) {
      if (rayActor(muzzle, deflect(aim, off), w.range, target)) hits++;
    }
  }
  return hits / samples;
}

function accuracyTable(): string {
  const stances = [
    { label: 'hip', deg: (id: WeaponId) => WEAPONS[id].hipSpreadDeg },
    { label: 'ADS', deg: (id: WeaponId) => WEAPONS[id].adsSpreadDeg },
  ];
  const head = ['Weapon', ...RANGES.flatMap((r) => stances.map((s) => `${r.label}, ${s.label}`))];
  const rows = IDS.map((id) => [
    WEAPONS[id].name,
    ...RANGES.flatMap((r) =>
      stances.map((s) => {
        const hits = averageHits(id, r.metres, s.deg(id));
        return WEAPONS[id].pellets > 1 ? `${hits.toFixed(1)} of ${WEAPONS[id].pellets} pellets` : `${Math.round(hits * 100)}%`;
      }),
    ),
  ]);
  return table(head, rows);
}

/** Longer than this is not a realistic way to win the fight. */
const IMPRACTICAL = 10;

/** Time to eliminate when only the average share of projectiles connects. */
function spreadTtkTable(): string {
  const stances = ['hip', 'ADS'] as const;
  const pools = [...POOLS.build, ...POOLS.zero];
  const head = ['Weapon', 'Range', 'Stance', ...pools.map((p) => `${p.label} (${p.pool})`)];
  const rows: string[][] = [];
  for (const id of IDS) {
    const w = WEAPONS[id];
    for (const r of RANGES) {
      for (const stance of stances) {
        const hits = averageHits(id, r.metres, stance === 'hip' ? w.hipSpreadDeg : w.adsSpreadDeg);
        // Single bullets miss outright; scattergun blasts land some of their pellets.
        const spread = w.pellets === 1 ? { accuracy: hits } : { hits };
        const times = pools.map((p) => {
          const { time } = timeToEliminate({ weapon: id, distance: r.metres, pool: p.pool, ...spread });
          return time <= IMPRACTICAL ? seconds(time) : `over ${IMPRACTICAL} s`;
        });
        rows.push([w.name, r.label, stance, ...times]);
      }
    }
  }
  return table(head, rows);
}

/** Which weapon eliminates first at each range and pool, all shots landing. */
function fastestTable(): string {
  const pools = [...POOLS.build, ...POOLS.zero];
  const head = ['Range', ...pools.map((p) => `${p.label} (${p.pool})`)];
  const rows = RANGES.map((r) => [
    r.label,
    ...pools.map((p) => {
      const times = IDS.map((id) => ({ id, time: timeToEliminate({ weapon: id, distance: r.metres, pool: p.pool }).time }));
      const best = Math.min(...times.map((t) => t.time));
      const names = times.filter((t) => t.time - best < 1e-9).map((t) => WEAPONS[t.id].name);
      return `${names.join(' / ')}, ${seconds(best)}`;
    }),
  ]);
  return table(head, rows);
}

function weaponTable(): string {
  const head = ['Weapon', 'Fire', 'Damage', 'Headshot', 'Interval', 'Magazine', 'Reload', 'Equip', 'Spread hip / ADS', 'Recoil (up, side; recovery)', 'Falloff', 'Range', 'Ammo (carry / pickup)'];
  const rows = IDS.map((id) => {
    const w = WEAPONS[id];
    return [
      w.name,
      w.auto ? 'automatic' : 'semi',
      w.pellets > 1 ? `${w.pellets} x ${w.damage}` : String(w.damage),
      `x${w.headshot}`,
      `${w.fireInterval} s`,
      String(w.magazine),
      `${w.reload} s`,
      `${w.equip} s`,
      `${w.hipSpreadDeg} / ${w.adsSpreadDeg} deg`,
      `${w.recoilPitchDeg}, ${w.recoilYawDeg} deg; ${w.recoilRecoverDeg} deg/s`,
      `full to ${w.falloffStart} m, x${w.falloffScale} from ${w.falloffEnd} m`,
      `${w.range} m`,
      `${w.ammo} (${INVENTORY.ammoMax[w.ammo]} / ${INVENTORY.ammoPickup[w.ammo]})`,
    ];
  });
  return table(head, rows);
}

function damageTable(): string {
  const head = ['Weapon', ...RANGES.flatMap((r) => [`${r.label}, body`, `${r.label}, head`])];
  const rows = IDS.map((id) => {
    const w = WEAPONS[id];
    return [
      w.name,
      ...RANGES.flatMap((r) =>
        [false, true].map((head) =>
          r.metres > w.range ? 'out of range' : String(roundDamage(pelletDamage(w, 0, r.metres, head) * w.pellets)),
        ),
      ),
    ];
  });
  return table(head, rows);
}

function rarityTable(): string {
  const head = ['Weapon', ...RARITY.map((r) => `${r.name} (damage x${r.damageScale}, reload x${r.reloadScale})`)];
  const pool = HEALTH.max + HEALTH.armorMax;
  const rows = IDS.map((id) => [
    WEAPONS[id].name,
    ...RARITY.map((_, rarity) => cell(timeToEliminate({ weapon: id, rarity: rarity as Rarity, distance: RANGES[0]!.metres, pool }))),
  ]);
  return table(head, rows);
}

function consumableTable(): string {
  const effect: Record<string, string> = { mend: 'health', cell: 'armor' };
  return table(
    ['Item', 'Restores', 'Use time', 'Stack'],
    Object.values(CONSUMABLES).map((c) => [c.name, `${c.amount} ${effect[c.id]}`, `${c.useTime} s`, String(c.maxStack)]),
  );
}

const scattergun = WEAPONS.scattergun;
const pointBlank = roundDamage(scattergun.damage * scattergun.pellets * falloffAt(scattergun, scattergun.falloffStart));
const scattergunNote =
  pointBlank < HEALTH.max
    ? `A full Standard scattergun blast to the body deals at most ${pointBlank}, so it never eliminates a full-health
  target in one body shot.`
    : `A full Standard scattergun blast to the body deals ${pointBlank} within ${scattergun.falloffStart} m.`;

const doc = `# SKYBREAK balance

Generated by \`npx tsx scripts/balance.ts\` from \`src/sim/tuning.ts\`. Change the tuning table, then
re-run the script; do not edit this file by hand.

## Weapons

${weaponTable()}

Melee (${MELEE.name}): ${MELEE.damage} damage to opponents, ${MELEE.structureDamage} to objects, every ${MELEE.cooldown} s, ${MELEE.range} m reach.

## Damage per shot (Standard)

${damageTable()}

## Time to eliminate, Build ruleset

Standard rarity, body shots, every projectile on target, full magazine at the start. Time runs from
the first shot to the eliminating one (equip and aim-down-sights time are not included). Distances
are muzzle to target.

${ttkTable('build')}

## Time to eliminate, Zero Build ruleset

The ${HEALTH.overshieldMax}-point overshield is full at the start and does not recharge during the fight.

${ttkTable('zero')}

## With spread

Average hits on a standing target aimed at the chest, fired from a standstill. Bloom, recoil and the
time taken to aim are ignored, so sustained hip fire is worse in play than shown.

${accuracyTable()}

Time to eliminate using those averages (single-bullet weapons fire proportionally more shots):

${spreadTtkTable()}

## Fastest weapon (every projectile on target)

${fastestTable()}

## Rarity (close range, Build, full armor)

${rarityTable()}

## Healing and armor

${consumableTable()}

## Notes

- ${scattergunNote}
- Reloads start automatically when the magazine runs dry and overlap the last fire interval.
`;

mkdirSync(new URL('../docs/', import.meta.url), { recursive: true });
writeFileSync(new URL('../docs/BALANCE.md', import.meta.url), doc);
console.log('Wrote docs/BALANCE.md');
