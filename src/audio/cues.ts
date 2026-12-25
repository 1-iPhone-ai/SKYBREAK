/**
 * Which sounds each game event makes, for whom, and how far they carry. Ranges
 * come from HEARING in tuning, the same ones bots hear with. Pure data: the
 * engine decides what is audible and plays it.
 */
import { clamp, dist, type Vec3 } from '../shared/math';
import type { GameEvent } from '../sim/events';
import { CONSUMABLES, HEARING } from '../sim/tuning';
import type { ConsumableId } from '../sim/types';
import type { ClipName } from './clips';
import { MIX } from './mix';
import type { Listener, UiSound } from './types';

export type Bus = 'effects' | 'ui';
/** Polyphony is limited per group. */
export type VoiceGroup = 'step' | 'foley' | 'shot' | 'impact' | 'structure' | 'alert' | 'feedback' | 'loop';

/** World geometry that belongs to the sound's source and must not muffle it. */
export interface ColliderRef {
  kind: 'piece' | 'destructible' | 'tower';
  id: number;
}

export interface Cue {
  clip: ClipName;
  bus: Bus;
  group: VoiceGroup;
  /** Null for non-positional sounds. */
  pos: Vec3 | null;
  /** Point the occlusion ray aims at (a body height above feet for actors). */
  probe: Vec3 | null;
  ignore: ColliderRef | null;
  actor: number | null;
  /** The listener's own action. */
  own: boolean;
  gain: number;
  rate: number;
  /** Random playback-rate spread (0.06 = up to ±3%). */
  jitter: number;
  range: number;
  /** Distance with no attenuation. */
  ref: number;
  priority: number;
  /** Sounds with the same key are dropped when closer than `minInterval` seconds. */
  key: string;
  minInterval: number;
  /** Low-pass voicing of own sounds. */
  cutoff: number;
  loop: boolean;
  /** Safety stop for loops, seconds. */
  maxDuration: number;
}

const NONE: ReadonlySet<number> = new Set();

function cue(clip: ClipName, fields: Partial<Cue>): Cue {
  return {
    clip,
    bus: 'effects',
    group: 'foley',
    pos: null,
    probe: null,
    ignore: null,
    actor: null,
    own: false,
    gain: 1,
    rate: 1,
    jitter: 0.06,
    range: HEARING.footstepRun,
    ref: 2,
    priority: 4,
    key: clip,
    minInterval: 0.05,
    cutoff: MIX.openCutoff,
    loop: false,
    maxDuration: 0,
    ...fields,
  };
}

const at = (p: Vec3, lift = 0): Vec3 => ({ x: p.x, y: p.y + lift, z: p.z });

interface ActorOptions {
  range: number;
  gain: number;
  /** Gain multiplier when it is the listener's own action. */
  own: number;
  ownCutoff?: number;
  ownRate?: number;
  rate?: number;
  group?: VoiceGroup;
  priority?: number;
  ownPriority?: number;
  key?: string;
  minInterval?: number;
  ref?: number;
  /** Height of the occlusion probe above the event position. */
  lift?: number;
  ignore?: ColliderRef;
}

/** A sound made by an actor's body or gear: centred and softened when it is the listener's own. */
function actorCue(clip: ClipName, actor: number, pos: Vec3, me: number | null, o: ActorOptions): Cue {
  const own = actor === me;
  return cue(clip, {
    actor,
    own,
    pos: at(pos),
    probe: at(pos, o.lift ?? 1),
    ignore: o.ignore ?? null,
    gain: own ? o.gain * o.own : o.gain,
    rate: (o.rate ?? 1) * (own ? (o.ownRate ?? 1) : 1),
    cutoff: own ? (o.ownCutoff ?? MIX.openCutoff) : MIX.openCutoff,
    range: o.range,
    ref: o.ref ?? 1.5,
    group: o.group ?? 'foley',
    priority: own ? (o.ownPriority ?? o.priority ?? 4) : (o.priority ?? 4),
    key: o.key ?? `${clip}:${actor}`,
    minInterval: o.minInterval ?? 0.05,
  });
}

/** A positional sound that is not an actor's own body: impacts, structures, towers. */
function worldCue(clip: ClipName, pos: Vec3, range: number, fields: Partial<Cue> = {}): Cue {
  return cue(clip, { pos: at(pos), probe: at(pos), range, group: 'structure', ...fields });
}

/** Non-positional confirmation on the interface bus. */
export function feedbackCue(clip: ClipName, gain = 1, rate = 1): Cue {
  return cue(clip, {
    bus: 'ui',
    group: 'feedback',
    own: true,
    gain,
    rate,
    jitter: 0,
    priority: 9,
    key: `fb:${clip}`,
    minInterval: clip === 'ui_move' ? 0.02 : 0.05,
  });
}

/** Non-positional effect that happens to the listener (damage, storm). */
function selfCue(clip: ClipName, gain: number, key: string, minInterval = 0.08, priority = 8): Cue {
  return cue(clip, { own: true, group: 'feedback', gain, key, minInterval, priority });
}

const UI_SOUNDS: Record<UiSound, [ClipName, number]> = {
  move: ['ui_move', 0.6],
  accept: ['ui_accept', 0.8],
  back: ['ui_back', 0.8],
  error: ['ui_error', 0.8],
  pickup: ['pickup', 0.8],
  hitmarker: ['hitmarker', 0.8],
  headshot: ['headshot', 0.9],
  armorbreak: ['armor_break', 0.8],
  elim: ['elim_confirm', 1],
};

export function uiCue(sound: UiSound): Cue {
  const [clip, gain] = UI_SOUNDS[sound];
  return feedbackCue(clip, gain);
}

const STEP = {
  sprint: { gain: 1, rate: 1.08, range: HEARING.footstepSprint },
  run: { gain: 0.75, rate: 1, range: HEARING.footstepRun },
  walk: { gain: 0.45, rate: 0.95, range: HEARING.footstepWalk },
  crouch: { gain: 0.28, rate: 0.88, range: HEARING.footstepCrouch },
} as const;

/** The healing hum that runs while a consumable is being used. */
export function healLoopCue(actor: number, pos: Vec3, item: ConsumableId, me: number | null): Cue {
  return {
    ...actorCue('heal_loop', actor, pos, me, {
      range: HEARING.heal,
      gain: 0.8,
      own: 0.7,
      rate: item === 'cell' ? 1.25 : 1,
      group: 'loop',
      key: `loop:${actor}`,
      minInterval: 0.1,
    }),
    jitter: 0,
    loop: true,
    maxDuration: CONSUMABLES[item].useTime + 1,
  };
}

/** The actor whose looping sound this event ends, if any. */
export function loopStopFor(e: GameEvent): number | null {
  return e.type === 'useCancel' || e.type === 'useDone' || e.type === 'eliminated' ? e.actor : null;
}

/**
 * Sounds for one event. `victims` are actors the listener damaged in the same
 * batch, so their armor breaking is confirmed on the interface bus.
 */
export function cuesForEvent(e: GameEvent, listener: Listener, victims: ReadonlySet<number> = NONE): Cue[] {
  const me = listener.actorId;
  switch (e.type) {
    case 'footstep': {
      const step = STEP[e.kind];
      return [
        actorCue(`step_${e.surface}`, e.actor, e.pos, me, {
          range: step.range,
          gain: step.gain,
          rate: step.rate,
          own: 0.42,
          ownRate: 0.9,
          ownCutoff: 2600,
          group: 'step',
          priority: 7,
          ownPriority: 2,
          key: `step:${e.actor}`,
          minInterval: 0.1,
        }),
      ];
    }
    case 'jump':
      return [actorCue('jump', e.actor, e.pos, me, { range: HEARING.footstepRun, gain: 0.6, own: 0.5, ownCutoff: 3000 })];
    case 'land': {
      const speed = Math.abs(e.speed);
      return [
        actorCue(speed >= 10 ? 'land_hard' : 'land_soft', e.actor, e.pos, me, {
          range: HEARING.land,
          gain: clamp(0.3 + (speed - 3) / 14, 0.3, 1),
          own: 0.6,
          ownCutoff: 3500,
          priority: 7,
          ownPriority: 5,
          key: `land:${e.actor}`,
          minInterval: 0.1,
        }),
      ];
    }
    case 'slide':
      return [actorCue('slide', e.actor, e.pos, me, { range: HEARING.slide, gain: 0.8, own: 0.5, ownCutoff: 3000, priority: 6 })];
    case 'mantle':
      return [
        actorCue('mantle', e.actor, e.pos, me, {
          range: HEARING.mantle,
          gain: 0.75,
          own: 0.55,
          ownCutoff: 3500,
          rate: e.kind === 'vault' ? 1.2 : 1,
        }),
      ];
    case 'splash':
      return [actorCue('splash', e.actor, e.pos, me, { range: HEARING.swim, gain: 0.9, own: 0.6, ownCutoff: 3500, lift: 1.2, priority: 5 })];
    case 'swim':
      return [
        actorCue('swim', e.actor, e.pos, me, {
          range: HEARING.swim,
          gain: 0.7,
          own: 0.55,
          ownCutoff: 3500,
          lift: 1.2,
          group: 'step',
          priority: 6,
          ownPriority: 2,
          key: `swim:${e.actor}`,
          minInterval: 0.2,
        }),
      ];
    case 'deploy':
      return [actorCue('deploy', e.actor, e.pos, me, { range: HEARING.land, gain: 0.8, own: 0.65, ownCutoff: 3500, priority: 5 })];

    case 'shot': {
      const long = e.weapon === 'longrifle';
      const far = e.actor !== me && dist(listener.pos, e.pos) > (long ? 55 : 38);
      return [
        actorCue(far ? `shot_${e.weapon}_far` : `shot_${e.weapon}`, e.actor, e.pos, me, {
          range: long ? HEARING.longshot : HEARING.gunshot,
          ref: 6,
          gain: 1,
          own: 0.75,
          group: 'shot',
          priority: 6,
          ownPriority: 8,
          key: `shot:${e.actor}`,
          minInterval: 0.05,
          lift: 0, // already at the muzzle
        }),
      ];
    }
    case 'impact': {
      const n = e.normal;
      const cell = `${Math.round(e.pos.x)},${Math.round(e.pos.y)},${Math.round(e.pos.z)}`;
      return [
        worldCue(`impact_${e.surface}`, e.pos, HEARING.structureHit, {
          probe: { x: e.pos.x + n.x * 0.2, y: e.pos.y + n.y * 0.2, z: e.pos.z + n.z * 0.2 },
          gain: e.surface === 'flesh' ? 0.7 : 0.6,
          group: 'impact',
          priority: 3,
          key: `impact:${e.surface}:${cell}`,
          minInterval: 0.06,
        }),
      ];
    }
    case 'hit': {
      const shielded = e.layer !== 'health';
      if (e.actor === me) {
        if (e.cause === 'storm') return [selfCue('storm_tick', 0.8, 'storm_tick', 0.3)];
        return shielded ? [selfCue('shield_hit', 0.8, 'shield:own')] : [selfCue('hurt', 0.9, 'hurt')];
      }
      if (me === null || e.attacker !== me) return [];
      const out = [feedbackCue(e.headshot ? 'headshot' : 'hitmarker', e.headshot ? 0.9 : 0.8)];
      if (shielded) out.push(feedbackCue('shield_hit', 0.45));
      return out;
    }
    case 'armorBreak':
      if (e.actor === me) return [selfCue('armor_break', 0.9, 'break:own', 0.1, 9)];
      if (victims.has(e.actor)) return [feedbackCue('armor_break', 0.8)];
      return [worldCue('armor_break', e.pos, HEARING.footstepSprint, { actor: e.actor, gain: 0.8, group: 'foley', priority: 6, key: `break:${e.actor}` })];
    case 'eliminated': {
      if (e.actor === me) return [selfCue('elimination', 1, 'elim:own', 0.5, 10)];
      const out = [
        worldCue('elimination', e.pos, HEARING.structureHit, {
          probe: at(e.pos, 1),
          gain: 0.8,
          group: 'foley',
          priority: 6,
          key: `elim:${e.actor}`,
        }),
      ];
      if (me !== null && e.by === me) out.push(feedbackCue('elim_confirm', 1));
      return out;
    }

    case 'reload':
      return [
        actorCue(`reload_${e.weapon}_${e.done ? 'end' : 'start'}`, e.actor, e.pos, me, {
          range: HEARING.reload,
          gain: 0.85,
          own: 0.8,
          priority: 7,
          ownPriority: 8,
          lift: 1.2,
          key: `reload:${e.actor}:${e.done}`,
          minInterval: 0.1,
        }),
      ];
    case 'equip':
      return [actorCue('equip', e.actor, e.pos, me, { range: HEARING.pickup, gain: 0.6, own: 0.7, lift: 1.2 })];
    case 'dryfire':
      return [actorCue('dry_fire', e.actor, e.pos, me, { range: HEARING.reload, gain: 0.7, own: 1, lift: 1.2, ownPriority: 8 })];
    case 'melee':
      return [actorCue('melee_swing', e.actor, e.pos, me, { range: HEARING.melee, gain: 0.7, own: 0.7 })];
    case 'meleeHit':
      return [
        actorCue(e.surface === 'flesh' ? 'melee_hit' : `impact_${e.surface}`, e.actor, e.pos, me, {
          // As far as bots hear it. Anything it damages has its own, longer-range cue.
          range: HEARING.melee,
          gain: 0.9,
          own: 0.85,
          priority: 5,
          ownPriority: 7,
          key: `melee:${e.actor}`,
        }),
      ];

    case 'useStart':
      return [
        actorCue('use_start', e.actor, e.pos, me, { range: HEARING.heal, gain: 0.6, own: 0.8 }),
        healLoopCue(e.actor, e.pos, e.item, me),
      ];
    case 'useDone':
      return [
        actorCue(e.item === 'cell' ? 'armor_done' : 'heal_done', e.actor, e.pos, me, {
          range: HEARING.heal,
          gain: 0.8,
          own: 0.9,
          ownPriority: 7,
        }),
      ];
    case 'useCancel':
      return [];

    case 'pickup': {
      const kind = e.content.kind;
      const rate = kind === 'ammo' ? 1.18 : kind === 'salvage' ? 0.85 : kind === 'consumable' ? 1.08 : 1;
      if (e.actor === me) return [feedbackCue('pickup', e.auto ? 0.45 : 0.8, rate)];
      return [actorCue('pickup', e.actor, e.pos, me, { range: HEARING.pickup, gain: 0.5, own: 1, rate })];
    }
    case 'drop':
      return [actorCue('drop', e.actor, e.pos, me, { range: HEARING.pickup, gain: 0.6, own: 0.7 })];
    case 'cacheOpen':
      return [actorCue('cache_open', e.actor, e.pos, me, { range: HEARING.mantle, gain: 0.9, own: 0.8, priority: 6 })];
    case 'harvest':
      return [actorCue('harvest', e.actor, e.pos, me, { range: HEARING.melee, gain: 0.8, own: 0.75, group: 'structure' })];
    case 'notice':
      return [];

    case 'build':
      return [
        actorCue('build_place', e.actor, e.pos, me, {
          range: HEARING.build,
          gain: 0.85,
          own: 0.75,
          group: 'structure',
          priority: 5,
          ownPriority: 6,
          key: `build:${e.pieceId}`,
          ignore: { kind: 'piece', id: e.pieceId },
          lift: 0,
        }),
      ];
    case 'buildReject':
      return e.actor === me ? [feedbackCue('ui_error', 0.45)] : [];
    case 'pieceDamage':
      return [
        worldCue('piece_hit', e.pos, HEARING.structureHit, {
          ignore: { kind: 'piece', id: e.pieceId },
          gain: 0.8,
          key: `piece_hit:${e.pieceId}`,
          minInterval: 0.06,
        }),
      ];
    case 'pieceDestroyed':
      return [
        worldCue('piece_break', e.pos, HEARING.structureBreak, {
          ignore: { kind: 'piece', id: e.pieceId },
          rate: e.collapse ? 0.82 : 1,
          priority: 5,
          key: `piece_break:${e.pieceId}`,
        }),
      ];
    case 'collapseWarning':
      return [
        worldCue('collapse_warning', e.pos, HEARING.structureBreak, {
          ignore: { kind: 'piece', id: e.pieceId },
          gain: 0.9,
          priority: 6,
          key: `collapse:${e.pieceId}`,
          minInterval: 0.5,
        }),
      ];
    case 'edit':
      return [
        actorCue('edit_confirm', e.actor, e.pos, me, {
          range: HEARING.edit,
          gain: 0.8,
          own: 0.8,
          group: 'structure',
          priority: 6,
          ownPriority: 7,
          ignore: { kind: 'piece', id: e.pieceId },
          lift: 0,
        }),
      ];
    case 'door':
      return [
        actorCue('door', e.actor, e.pos, me, {
          range: HEARING.edit,
          gain: 0.8,
          own: 0.75,
          rate: e.open ? 1 : 0.86,
          group: 'structure',
          priority: 6,
        }),
      ];
    case 'repair':
      return [
        actorCue('repair', e.actor, e.pos, me, {
          range: HEARING.edit,
          gain: 0.7,
          own: 0.75,
          group: 'structure',
          ignore: { kind: 'piece', id: e.pieceId },
          lift: 0,
        }),
      ];
    case 'switch':
      // Practice ruleset lever: the latch sound, pitched down.
      return [actorCue('edit_confirm', e.actor, e.pos, me, { range: HEARING.edit, gain: 0.8, own: 0.9, rate: 0.7, group: 'structure' })];

    case 'destructibleDamage':
      return [
        worldCue('piece_hit', e.pos, HEARING.structureHit, {
          ignore: { kind: 'destructible', id: e.id },
          gain: 0.8,
          rate: 0.82,
          key: `dhit:${e.id}`,
          minInterval: 0.06,
        }),
      ];
    case 'destructibleDestroyed':
      return [
        worldCue('piece_break', e.pos, HEARING.structureBreak, {
          ignore: { kind: 'destructible', id: e.id },
          rate: e.collapse ? 0.65 : 0.75,
          priority: 5,
          key: `dbreak:${e.id}`,
        }),
      ];
    case 'braceHit':
      return [
        worldCue('brace_hit', e.pos, HEARING.structureHit, {
          ignore: { kind: 'tower', id: e.tower },
          priority: 8,
          key: `brace:${e.tower}:${e.brace}`,
        }),
      ];
    case 'towerWarning':
      return [
        worldCue('tower_warning', e.pos, HEARING.towerWarning, {
          ignore: { kind: 'tower', id: e.tower },
          ref: 20,
          jitter: 0,
          group: 'alert',
          priority: 10,
          key: `tower:${e.tower}`,
          minInterval: 1,
        }),
      ];
    case 'towerFallen':
      return [
        worldCue('tower_crash', e.pos, HEARING.towerFall, {
          ignore: { kind: 'tower', id: e.tower },
          ref: 20,
          group: 'alert',
          priority: 10,
          key: `crash:${e.tower}`,
          minInterval: 1,
        }),
      ];

    case 'stormPhase':
      return [
        cue(e.stage === 'close' || e.stage === 'final' ? 'storm_closing' : 'storm_warning', {
          group: 'alert',
          gain: 0.9,
          rate: e.stage === 'final' ? 0.9 : e.stage === 'closed' ? 0.82 : 1,
          jitter: 0,
          priority: 10,
          key: 'storm',
          minInterval: 0.5,
        }),
      ];
    case 'matchEnd':
      return [feedbackCue(e.winner !== null && e.winner === me ? 'match_win' : 'match_end', 1)];
    default:
      return [];
  }
}
