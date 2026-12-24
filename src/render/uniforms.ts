/**
 * Uniforms shared by the custom shaders: a monotonic render clock, the single
 * island wind direction (grass, cloth, particles all agree) and the sun.
 */
import { Vector2, Vector3 } from 'three';

/** Wind blows toward this ground direction (x east, z south). */
export const WIND = new Vector2(0.86, 0.5).normalize();

export const SUN_DIR = new Vector3(-0.46, 0.72, 0.52).normalize();

export const shared = {
  uTime: { value: 0 },
  uWind: { value: WIND },
  uSunDir: { value: SUN_DIR },
};
