/**
 * Plays the game through input events only: a keyboard-and-mouse driver and a
 * simulated-DualSense driver that steer by reading the test snapshot.
 *
 * Mouse look and mouse buttons are dispatched as DOM events, because headless
 * Chromium adds phantom cursor movement to synthetic moves and clicks while the
 * pointer is locked. Keys are real browser key events and the pad is read
 * through `navigator.getGamepads`.
 */
import { BTN, pad, sleep, snapshot } from './harness.mjs';

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
export const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const dirFrom = (yaw, pitch) => ({ x: -Math.sin(yaw) * Math.cos(pitch), y: Math.sin(pitch), z: -Math.cos(yaw) * Math.cos(pitch) });

/** The over-the-shoulder camera position for these view angles (ignoring wall pull-in). */
export function cameraOrigin(me, yaw, pitch) {
  const blend = me.aimBlend;
  const back = 3.1 + (1.55 - 3.1) * blend;
  const shoulder = (0.62 + (0.5 - 0.62) * blend) * me.shoulder;
  const d = dirFrom(yaw, pitch);
  return {
    x: me.pos.x + Math.cos(yaw) * shoulder - d.x * back,
    y: me.pos.y + me.viewHeight + 0.22 - d.y * back,
    z: me.pos.z - Math.sin(yaw) * shoulder - d.z * back,
  };
}

/** View angles that put `target` under the crosshair. */
export function anglesTo(me, look, target) {
  let { yaw, pitch } = look;
  for (let i = 0; i < 12; i++) {
    const o = cameraOrigin(me, yaw, pitch);
    const dx = target.x - o.x;
    const dy = target.y - o.y;
    const dz = target.z - o.z;
    yaw = Math.atan2(-dx, -dz);
    pitch = Math.atan2(dy, Math.hypot(dx, dz));
  }
  return { yaw, pitch };
}

class Driver {
  constructor(page) {
    this.page = page;
  }

  state() {
    return snapshot(this.page);
  }

  /** Turns until the crosshair is on `target` (a world point). */
  async aimAt(target, tolerance = 0.008) {
    for (let i = 0; i < 60; i++) {
      const s = await this.state();
      const a = anglesTo(s.me, s.look, target);
      const dyaw = wrap(a.yaw - s.look.yaw);
      const dpitch = a.pitch - s.look.pitch;
      if (Math.abs(dyaw) < tolerance && Math.abs(dpitch) < tolerance) return s;
      await this.turn(dyaw, dpitch);
    }
    return this.state();
  }

  /** Turns to a yaw and pitch. */
  async face(yaw, pitch = 0, tolerance = 0.03) {
    for (let i = 0; i < 60; i++) {
      const s = await this.state();
      const dyaw = wrap(yaw - s.look.yaw);
      const dpitch = pitch - s.look.pitch;
      if (Math.abs(dyaw) < tolerance && Math.abs(dpitch) < tolerance) return s;
      await this.turn(dyaw, dpitch);
    }
    return this.state();
  }

  async faceTowards(point) {
    const s = await this.state();
    return this.face(Math.atan2(-(point.x - s.me.pos.x), -(point.z - s.me.pos.z)), 0);
  }

  /**
   * Walks (or sprints) toward a point, steering on the way. Stops within
   * `tolerance` metres, or when `until(snapshot)` holds. Jumps when stuck.
   */
  async moveTo(point, { sprint = false, tolerance = 0.6, timeout = 45_000, until: done } = {}) {
    await this.faceTowards(point);
    await this.forward(true, sprint);
    const start = Date.now();
    let best = Infinity;
    let progressAt = Date.now();
    try {
      while (Date.now() - start < timeout) {
        const s = await this.state();
        if (done?.(s)) return s;
        const d = dist(s.me.pos, point);
        if (d < tolerance) return s;
        if (d > best + 1.5) return s; // ran past it
        if (d < best - 0.3) {
          best = d;
          progressAt = Date.now();
        } else if (Date.now() - progressAt > 2500) {
          await this.jump();
          progressAt = Date.now();
        }
        const yaw = Math.atan2(-(point.x - s.me.pos.x), -(point.z - s.me.pos.z));
        if (d > 1.2 && Math.abs(wrap(yaw - s.look.yaw)) > 0.06) await this.turn(wrap(yaw - s.look.yaw), -s.look.pitch);
        else await sleep(40);
      }
      throw new Error(`did not reach ${JSON.stringify(point)}`);
    } finally {
      await this.forward(false, sprint);
    }
  }

  /** Walks a route of points (sprinting the long legs). */
  async follow(points, { tolerance = 0.9 } = {}) {
    for (const p of points) await this.moveTo(p, { tolerance, sprint: dist((await this.state()).me.pos, p) > 8 });
    return this.state();
  }

  /** Slow, precise steps onto a spot. */
  async nudgeTo(point, tolerance = 0.25) {
    for (let i = 0; i < 40; i++) {
      const s = await this.state();
      const d = dist(s.me.pos, point);
      if (d < tolerance) return s;
      await this.faceTowards(point);
      await this.walk(Math.min(700, Math.max(90, (d / 2.6) * 800)));
      await sleep(150);
    }
    return this.state();
  }
}

export class KeyboardMouse extends Driver {
  name = 'keyboard and mouse';

  async turn(dyaw, dpitch) {
    // Radians per mouse count at default sensitivity; the feedback loop absorbs scale factors.
    const k = 0.0022;
    const clampStep = (v) => Math.max(-800, Math.min(800, Math.round(v)));
    await this.page.evaluate(
      ([x, y]) => window.dispatchEvent(new MouseEvent('mousemove', { movementX: x, movementY: y, bubbles: true })),
      [clampStep(-dyaw / k), clampStep(-dpitch / k)],
    );
    await sleep(60);
  }

  async forward(on, sprint) {
    if (on) {
      if (sprint) await this.page.keyboard.down('ShiftLeft');
      await this.page.keyboard.down('KeyW');
    } else {
      await this.page.keyboard.up('KeyW');
      if (sprint) await this.page.keyboard.up('ShiftLeft');
    }
  }

  key(code, down) {
    return down ? this.page.keyboard.down(code) : this.page.keyboard.up(code);
  }

  async press(code, ms = 90) {
    await this.page.keyboard.down(code);
    await sleep(ms);
    await this.page.keyboard.up(code);
  }

  /** Presses or releases a mouse button. */
  mouse(button, down) {
    return this.page.evaluate(
      ([button, type, buttons]) => window.dispatchEvent(new MouseEvent(type, { button, buttons, bubbles: true, cancelable: true })),
      [button === 'right' ? 2 : 0, down ? 'mousedown' : 'mouseup', down ? (button === 'right' ? 2 : 1) : 0],
    );
  }

  async click(button = 'left', ms = 90) {
    await this.mouse(button, true);
    await sleep(ms);
    await this.mouse(button, false);
  }

  async walk(ms) {
    await this.page.keyboard.down('Backquote');
    await this.page.keyboard.down('KeyW');
    await sleep(ms);
    await this.page.keyboard.up('KeyW');
    await this.page.keyboard.up('Backquote');
  }

  // Actions, by the default bindings.
  jump = () => this.press('Space');
  crouchOn = () => this.key('KeyC', true);
  crouchOff = () => this.key('KeyC', false);
  buildToggle = () => this.press('KeyF');
  /** Preview-first: the key picks the piece, the click places it. */
  wall = async () => {
    await this.press('KeyZ');
    await this.click('left');
  };
  ramp = async () => {
    await this.press('KeyB');
    await this.click('left');
  };
  edit = () => this.press('KeyG');
  editSelect = () => this.click('left');
  editConfirm = () => this.press('KeyG');
  editReset = () => this.click('right');
  nextItem = () => this.press('Digit2');
  fire = () => this.click('left');
  aimDown = (on) => this.mouse('right', on);
  fireHeld = (on) => this.mouse('left', on);
  melee = () => this.press('KeyV');
  swapShoulder = () => this.press('KeyQ');

  /** Wingsuit throttle: 1 forward, -1 brake, 0 neutral. */
  async steer(y) {
    await this.page.keyboard.up('KeyW');
    await this.page.keyboard.up('KeyS');
    if (y) await this.page.keyboard.down(y > 0 ? 'KeyW' : 'KeyS');
  }

  /** Corrects a heading error while flying. */
  bank(error) {
    return Math.abs(error) < 0.05 ? sleep(60) : this.turn(error, 0);
  }
}

export class DualSense extends Driver {
  name = 'simulated DualSense';

  async turn(dyaw, dpitch) {
    const deflect = (e) => (Math.abs(e) < 0.004 ? 0 : Math.sign(e) * Math.min(1, 0.2 + Math.abs(e) * 0.9));
    const large = Math.max(Math.abs(dyaw), Math.abs(dpitch));
    await pad.stick(this.page, 'right', -deflect(dyaw), -deflect(dpitch));
    await sleep(Math.min(120, 40 + large * 120));
    await pad.stick(this.page, 'right', 0, 0);
    await sleep(60);
  }

  async forward(on, sprint) {
    await pad.stick(this.page, 'left', 0, on ? -1 : 0);
    if (on && sprint) {
      await sleep(60);
      await this.tap(BTN.l3);
    }
  }

  button(index, down) {
    return pad.button(this.page, index, down);
  }

  tap(index, ms = 90) {
    return pad.tap(this.page, index, ms);
  }

  async hold(index, ms) {
    await pad.button(this.page, index, true);
    await sleep(ms);
    await pad.button(this.page, index, false);
  }

  async walk(ms) {
    await pad.stick(this.page, 'left', 0, -0.55);
    await sleep(ms);
    await pad.stick(this.page, 'left', 0, 0);
  }

  // Actions, by the default DualSense layout (crouch and sprint toggle).
  jump = () => this.tap(BTN.cross);
  crouchOn = async () => {
    if (!(await this.state()).me.crouched) await this.tap(BTN.r3);
  };
  crouchOff = async () => {
    if ((await this.state()).me.crouched) await this.tap(BTN.r3);
  };
  buildToggle = () => this.tap(BTN.circle);
  /** Preview first: the piece is placed on release. */
  wall = () => this.hold(BTN.r2, 180);
  ramp = () => this.hold(BTN.l2, 180);
  edit = () => this.hold(BTN.circle, 450);
  editSelect = () => this.hold(BTN.r2, 140);
  editConfirm = () => this.tap(BTN.circle);
  editReset = () => this.tap(BTN.l2);
  nextItem = () => this.tap(BTN.r1);
  fire = () => this.hold(BTN.r2, 140);
  aimDown = (on) => this.button(BTN.l2, on);
  fireHeld = (on) => this.button(BTN.r2, on);
  melee = () => this.tap(BTN.triangle);
  swapShoulder = () => this.tap(BTN.right);

  steer(y) {
    return pad.stick(this.page, 'left', 0, -y);
  }

  /** Holds the right stick in proportion to the heading error (0 releases it). */
  async bank(error) {
    const x = Math.abs(error) < 0.05 ? 0 : -Math.sign(error) * Math.min(1, 0.25 + Math.abs(error) * 0.8);
    await pad.stick(this.page, 'right', x, 0);
    await sleep(60);
  }
}
