/**
 * Storm schedule, zone selection and outside damage.
 *
 * OWNER: match subsystem.
 */
import type { Sim } from '../sim';
import { STORM } from '../tuning';
import type { StormState } from '../types';

export class StormController {
  readonly state: StormState = {
    cycle: 0,
    stage: 'loot',
    timeLeft: STORM.lootTime,
    center: { x: 0, z: 0 },
    radius: STORM.initialRadius,
    next: null,
    from: { x: 0, z: 0, radius: STORM.initialRadius },
    dps: 0,
  };

  constructor(readonly sim: Sim) {}

  step(_dt: number): void {
    // TODO
  }

  isOutside(x: number, z: number): boolean {
    return Math.hypot(x - this.state.center.x, z - this.state.center.z) > this.state.radius;
  }
}
