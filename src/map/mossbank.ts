/**
 * Mossbank Terraces: stepped fields cut by winding irrigation channels, a pump
 * house, a breakable greenhouse, a water tank and plenty of salvage.
 */
import { STRUCTURE_HP } from '../sim/tuning';
import { MAT, block, box, type MapBuilder } from './builder';
import { CHANNELS } from './layout';
import { TERRACE_STEPS } from './heightfield';
import { DOWNWIND_YAW, hut, lowWall, windTurbine } from './structures';

/** A timber-framed greenhouse: six posts carry the roof, every pane breaks. */
function greenhouse(b: MapBuilder): void {
  const x0 = -155;
  const x1 = -145;
  const z0 = 53;
  const z1 = 61;
  const floor = b.ground(-150, 57);
  const top = floor + 3;
  const posts: number[] = [];
  for (const x of [x0, (x0 + x1) / 2, x1]) {
    for (const z of [z0, z1]) {
      posts.push(
        b.destructible('support', STRUCTURE_HP.support, [box(x - 0.15, x + 0.15, floor - 0.2, top, z - 0.15, z + 0.15, MAT.wood)]),
      );
    }
  }
  const pane = (ax0: number, ax1: number, az0: number, az1: number) => {
    const long = ax1 - ax0 > az1 - az0;
    const cx = (ax0 + ax1) / 2;
    const cz = (az0 + az1) / 2;
    b.destructible('panel', STRUCTURE_HP.panel, [box(ax0, ax1, floor, top - 0.1, az0, az1, MAT.panel)], {
      rubble: [long ? box(cx - 1, cx + 1, floor, floor + 0.4, az0 - 0.2, az1 + 0.2, MAT.rubble) : box(ax0 - 0.2, ax1 + 0.2, floor, floor + 0.4, cz - 0.7, cz + 0.7, MAT.rubble)],
    });
  };
  for (const z of [z0, z1]) {
    pane(x0 + 0.15, -150.15, z - 0.08, z + 0.08);
    pane(-149.85, x1 - 0.15, z - 0.08, z + 0.08);
  }
  // Door gaps on both ends.
  for (const x of [x0, x1]) {
    pane(x - 0.08, x + 0.08, z0 + 0.15, z0 + 2.6);
    pane(x - 0.08, x + 0.08, z1 - 2.6, z1 - 0.15);
  }
  b.destructible('roof', STRUCTURE_HP.roof, [box(x0 - 0.3, x1 + 0.3, top, top + 0.15, z0 - 0.3, z1 + 0.3, MAT.roof)], {
    requires: { ids: posts, min: 4 },
  });
}

/** Planks over the channels so crossing does not mean climbing. */
function planks(b: MapBuilder): void {
  for (const [channel, vertex] of [
    [0, 1],
    [0, 3],
    [1, 1],
    [1, 3],
    [2, 1],
    [2, 3],
  ] as const) {
    const points = CHANNELS[channel]!.points;
    const [px, pz] = points[vertex]!;
    const [ax, az] = points[vertex - 1]!;
    const [bx, bz] = points[vertex + 1]!;
    const len = Math.hypot(bx - ax, bz - az);
    const dx = (bx - ax) / len;
    const dz = (bz - az) / len;
    // Deck level with the higher bank, spanning the trench at right angles.
    const top = Math.max(b.ground(px - dz * 2.2, pz + dx * 2.2), b.ground(px + dz * 2.2, pz - dx * 2.2));
    b.add(block(px, pz, 2.2, 0.7, top - 0.2, top + 0.02, Math.atan2(dx, dz), MAT.deck));
    b.reserve(px, pz, 2.6);
  }
}

/** Dry-stone walls along the lips of the terraces. */
function retainingWalls(b: MapBuilder): void {
  for (const [step, z] of [
    [0, 8],
    [0, 31],
    [1, -20],
    [1, 36],
    [2, 4],
    [2, 58],
    [3, 24],
  ] as const) {
    const u = TERRACE_STEPS[step]! + 1.2;
    const x = u - 5 * Math.sin(z / 21) - 3 * Math.sin(z / 9.5);
    const tilt = -(5 / 21) * Math.cos(z / 21) - (3 / 9.5) * Math.cos(z / 9.5);
    lowWall(b, x, z, 5, Math.atan2(tilt, 1), 0.9);
  }
}

function buildings(b: MapBuilder): void {
  hut(b, { x: -114, z: -22, door: 'e', breakable: true });
  hut(b, { x: -176, z: -22, door: 'e', breakable: false });
  greenhouse(b);
  const floor = b.ground(-112, 44);
  b.add(box(-114.2, -109.8, floor - 0.3, floor + 3.5, 41.8, 46.2, MAT.tank));
  b.add(box(-116.4, -114.4, floor - 0.3, floor + 1.3, 43, 45, MAT.crate));
  b.reserve(-112, 44, 4);
  windTurbine(b, -104, 14, 14);
}

function loot(b: MapBuilder): void {
  const spot = (x: number, z: number, role: 'weapon' | 'heal' | 'armor' | 'ammo' | 'any') =>
    b.loot(x, b.ground(x, z), z, role, 'mossbank');
  spot(-114, -21.5, 'weapon');
  spot(-151.5, 57, 'weapon');
  spot(-139, -2, 'weapon');
  spot(-176, -21.5, 'weapon');
  spot(-110, 36, 'weapon');
  spot(-126, -31, 'heal');
  spot(-161, 12, 'heal');
  spot(-148, 58.5, 'heal');
  spot(-187, -10, 'armor');
  spot(-108, 60, 'armor');
  spot(-138, 66, 'ammo');
  spot(-157, -14, 'ammo');
  spot(-120, 9, 'ammo');
  spot(-151, -38, 'any');
  spot(-178, 40, 'any');
  spot(-121, 54, 'any');
  spot(-193, 20, 'any');

  b.cache(-119.2, b.ground(-119.2, -22), -22, Math.PI / 2);
  b.cache(-180.4, b.ground(-180.4, -22), -22, Math.PI / 2);
  b.cache(-147, b.ground(-147, 55), 55, -Math.PI / 2);
  for (const [x, z, yaw] of [
    [-108, -36, 0],
    [-126, 2, 0.5],
    [-147, -30, 1.1],
    [-156, 40, 0.2],
    [-172, 58, 1.6],
    [-112, 67, 0.9],
    [-188, 2, 0],
    [-139, 19, 0.7],
  ] as const) {
    b.node(x, b.ground(x, z), z, yaw);
  }
}

function dressing(b: MapBuilder): void {
  b.decorate('sign', -102, b.ground(-102, -2), -2, -Math.PI / 2, 1.4, 'MOSSBANK TERRACES');
  b.decorate('flag', -112, b.ground(-112, 44) + 3.5, 44, DOWNWIND_YAW, 1.4);
  b.decorate('lamp', -110, b.ground(-110, -18), -18, 0, 1);
  b.decorate('lamp', -143, b.ground(-143, 57), 57, 0, 1);
  // Irrigation pipes running beside the first two channels.
  for (const channel of CHANNELS.slice(0, 2)) {
    for (let i = 0; i + 1 < channel.points.length; i++) {
      const [ax, az] = channel.points[i]!;
      const [bx, bz] = channel.points[i + 1]!;
      const yaw = Math.atan2(bx - ax, bz - az);
      const x = (ax + bx) / 2 + 2.1;
      const z = (az + bz) / 2;
      b.decorate('pipe', x, b.ground(x, z) + 0.2, z, yaw, 1.2);
    }
  }
}

export function buildMossbank(b: MapBuilder): void {
  buildings(b);
  planks(b);
  retainingWalls(b);
  loot(b);
  dressing(b);
}
