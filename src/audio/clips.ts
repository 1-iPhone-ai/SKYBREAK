/**
 * Every clip the engine can ask for. public/audio/manifest.json must list each
 * one (with one or more variant files); see docs/AUDIO.md.
 */
export const CLIP_NAMES = [
  // movement
  'step_stone', 'step_grass', 'step_sand', 'step_metal', 'step_wood', 'step_gravel', 'step_water',
  'slide', 'jump', 'land_soft', 'land_hard', 'mantle', 'splash', 'swim', 'deploy',
  // weapons and melee
  'shot_carbine', 'shot_scattergun', 'shot_longrifle',
  'shot_carbine_far', 'shot_scattergun_far', 'shot_longrifle_far',
  'dry_fire',
  'reload_carbine_start', 'reload_carbine_end',
  'reload_scattergun_start', 'reload_scattergun_end',
  'reload_longrifle_start', 'reload_longrifle_end',
  'equip', 'melee_swing', 'melee_hit',
  // bullet and pick impacts by material
  'impact_stone', 'impact_grass', 'impact_sand', 'impact_metal', 'impact_wood', 'impact_water', 'impact_gravel', 'impact_flesh',
  // combat feedback
  'shield_hit', 'armor_break', 'headshot', 'hitmarker', 'elimination', 'elim_confirm', 'hurt', 'storm_tick',
  // items
  'pickup', 'cache_open', 'drop', 'use_start', 'heal_loop', 'heal_done', 'armor_done', 'harvest',
  // structures
  'build_place', 'piece_hit', 'piece_break', 'edit_confirm', 'door', 'repair', 'collapse_warning',
  // towers, storm, match
  'brace_hit', 'tower_warning', 'tower_crash', 'storm_warning', 'storm_closing', 'match_end', 'match_win',
  // interface
  'ui_move', 'ui_accept', 'ui_back', 'ui_error',
] as const;

export type ClipName = (typeof CLIP_NAMES)[number];
