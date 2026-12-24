/** Dead zone and response curve preview with live stick positions. */
import { h, s, setText } from '../dom';
import type { UiEnv } from '../env';

/** Output magnitude for a raw stick magnitude, after dead zone and curve. */
export function stickResponse(input: number, deadzone: number, curve: number): number {
  if (input <= deadzone) return 0;
  return Math.pow(Math.min(1, (input - deadzone) / Math.max(1e-6, 1 - deadzone)), curve);
}

const R = 46;

function stickDial(label: string): { el: HTMLElement; zone: SVGCircleElement; dot: SVGCircleElement } {
  const zone = s('circle', { cx: 50, cy: 50, r: 6, class: 'sb-dz-zone' });
  const dot = s('circle', { cx: 50, cy: 50, r: 3, class: 'sb-dz-dot' });
  const svg = s(
    'svg',
    { viewBox: '0 0 100 100', class: 'sb-dz', role: 'img', 'aria-label': `${label} dead zone` },
    s('circle', { cx: 50, cy: 50, r: R, class: 'sb-dz-ring' }),
    s('path', { d: 'M50 4V96M4 50H96', class: 'sb-dz-axis' }),
    zone,
    dot,
  );
  return { el: h('figure', 'sb-stick', svg, h('figcaption', { text: label })), zone, dot };
}

export class StickPreview {
  readonly el: HTMLElement;
  private readonly left = stickDial('Left stick');
  private readonly right = stickDial('Right stick');
  private readonly curve = s('path', { class: 'sb-curve-line' });
  private readonly curveDot = s('circle', { r: 4, class: 'sb-dz-dot' });
  private readonly status = h('p', { class: 'sb-muted sb-stick-status' });
  private raf = 0;

  constructor(private readonly env: UiEnv) {
    const graph = s(
      'svg',
      { viewBox: '-6 -6 132 112', class: 'sb-curve', role: 'img', 'aria-label': 'Look response curve' },
      s('path', { d: 'M0 0V100H120', class: 'sb-dz-axis' }),
      s('path', { d: 'M0 100L120 0', class: 'sb-curve-linear' }),
      this.curve,
      this.curveDot,
    );
    this.el = h(
      'div',
      'sb-stick-preview',
      h('div', 'sb-stick-row', this.left.el, this.right.el, h('figure', 'sb-stick', graph, h('figcaption', { text: 'Look response' }))),
      this.status,
    );
    this.refresh();
  }

  refresh(): void {
    const st = this.env.settings();
    this.left.zone.setAttribute('r', String(Math.max(1, st.padDeadzoneLeft * R)));
    this.right.zone.setAttribute('r', String(Math.max(1, st.padDeadzoneRight * R)));
    let d = '';
    for (let i = 0; i <= 60; i++) {
      const x = i / 60;
      const y = stickResponse(x, st.padDeadzoneRight, st.padCurve);
      d += `${i ? 'L' : 'M'}${(x * 120).toFixed(1)} ${(100 - y * 100).toFixed(1)}`;
    }
    this.curve.setAttribute('d', d);
  }

  private poll = (): void => {
    this.raf = requestAnimationFrame(this.poll);
    const pad = Array.from(navigator.getGamepads?.() ?? []).find((p): p is Gamepad => !!p);
    const st = this.env.settings();
    const set = (dial: { dot: SVGCircleElement }, x: number, y: number) => {
      dial.dot.setAttribute('cx', String(50 + x * R));
      dial.dot.setAttribute('cy', String(50 + y * R));
    };
    const [lx = 0, ly = 0, rx = 0, ry = 0] = pad?.axes ?? [];
    set(this.left, lx, ly);
    set(this.right, rx, ry);
    const mag = Math.min(1, Math.hypot(rx, ry));
    this.curveDot.setAttribute('cx', String(mag * 120));
    this.curveDot.setAttribute('cy', String(100 - stickResponse(mag, st.padDeadzoneRight, st.padCurve) * 100));
    setText(this.status, pad ? 'Move the sticks to check the dead zones.' : 'Connect a controller and press any button to preview sticks live.');
  };

  start(): void {
    if (!this.raf) this.poll();
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
}
