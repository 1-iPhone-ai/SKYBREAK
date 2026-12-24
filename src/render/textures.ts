/** Procedural canvas textures: brace symbols, signs and placement markers. */
import { CanvasTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three';
import type { BraceDef } from '../map/types';

export type BraceSymbol = BraceDef['symbol'];

const SYMBOLS: BraceSymbol[] = ['▲', '●', '■', '◆'];

function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return [c, c.getContext('2d')!];
}

function finish(c: HTMLCanvasElement): CanvasTexture {
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.anisotropy = 4;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  return t;
}

/** Draws a brace symbol centred at (x, y) with radius r. */
export function drawSymbol(g: CanvasRenderingContext2D, symbol: BraceSymbol, x: number, y: number, r: number): void {
  g.beginPath();
  if (symbol === '▲') {
    g.moveTo(x, y - r);
    g.lineTo(x + r * 0.95, y + r * 0.7);
    g.lineTo(x - r * 0.95, y + r * 0.7);
    g.closePath();
  } else if (symbol === '●') {
    g.arc(x, y, r * 0.86, 0, Math.PI * 2);
  } else if (symbol === '■') {
    g.rect(x - r * 0.76, y - r * 0.76, r * 1.52, r * 1.52);
  } else {
    g.moveTo(x, y - r);
    g.lineTo(x + r * 0.82, y);
    g.lineTo(x, y + r);
    g.lineTo(x - r * 0.82, y);
    g.closePath();
  }
}

/** Atlas: four symbol plates in a row followed by one plain white cell. */
export const SYMBOL_CELLS = 5;

export function symbolAtlas(): CanvasTexture {
  const size = 128;
  const [c, g] = canvas(size * SYMBOL_CELLS, size);
  SYMBOLS.forEach((s, i) => {
    const x = i * size;
    g.fillStyle = '#fff4dc';
    g.fillRect(x, 0, size, size);
    g.fillStyle = '#1d2f3a';
    g.fillRect(x + 8, 8, size - 16, size - 16);
    drawSymbol(g, s, x + size / 2, size / 2 + 2, 42);
    g.fillStyle = '#ffc24a';
    g.fill();
    g.lineWidth = 5;
    g.strokeStyle = '#fff6e0';
    g.stroke();
  });
  g.fillStyle = '#ffffff';
  g.fillRect(4 * size, 0, size, size);
  return finish(c);
}

/** UV rectangle [u0, v0, u1, v1] of a symbol (or the white cell for index 4). */
export function symbolUv(symbol: BraceSymbol | 'white'): [number, number, number, number] {
  const i = symbol === 'white' ? 4 : Math.max(0, SYMBOLS.indexOf(symbol));
  const u0 = i / SYMBOL_CELLS;
  const u1 = (i + 1) / SYMBOL_CELLS;
  const pad = 0.004;
  return [u0 + pad, pad, u1 - pad, 1 - pad];
}

/** Packs sign texts into one atlas; returns the texture and each row's UV rect. */
export function signAtlas(texts: string[]): { texture: CanvasTexture; rects: [number, number, number, number][] } {
  const cw = 512;
  const ch = 160;
  const cols = 2;
  const rows = Math.max(1, Math.ceil(texts.length / cols));
  const height = Math.pow(2, Math.ceil(Math.log2(rows * ch)));
  const [c, g] = canvas(cw * cols, height);
  const rects: [number, number, number, number][] = [];
  texts.forEach((text, i) => {
    const x = (i % cols) * cw;
    const y = Math.floor(i / cols) * ch;
    g.fillStyle = '#c8763e';
    g.fillRect(x, y, cw, ch);
    g.fillStyle = '#12343b';
    g.fillRect(x + 10, y + 10, cw - 20, ch - 20);
    const lines = splitText(text);
    const fontSize = lines.length > 1 ? 48 : 64;
    g.fillStyle = '#f5ead0';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    lines.forEach((line, li) => {
      let px = fontSize;
      g.font = `bold ${px}px system-ui, sans-serif`;
      while (g.measureText(line).width > cw - 48 && px > 18) {
        px -= 3;
        g.font = `bold ${px}px system-ui, sans-serif`;
      }
      g.fillText(line, x + cw / 2, y + ch / 2 + (li - (lines.length - 1) / 2) * (fontSize + 6));
    });
    rects.push([x / c.width, 1 - (y + ch) / c.height, (x + cw) / c.width, 1 - y / c.height]);
  });
  return { texture: finish(c), rects };
}

function splitText(text: string): string[] {
  const parts = text.split('\n');
  if (parts.length > 1) return parts.slice(0, 2);
  if (text.length <= 18) return [text];
  const mid = text.length / 2;
  let best = -1;
  for (let i = 0; i < text.length; i++) if (text[i] === ' ' && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best < 0 ? [text] : [text.slice(0, best), text.slice(best + 1)];
}

/** Bold X used over an invalid placement preview. */
export function crossTexture(): CanvasTexture {
  const [c, g] = canvas(128, 128);
  g.lineCap = 'round';
  const stroke = (width: number, color: string) => {
    g.strokeStyle = color;
    g.lineWidth = width;
    g.beginPath();
    g.moveTo(34, 34);
    g.lineTo(94, 94);
    g.moveTo(94, 34);
    g.lineTo(34, 94);
    g.stroke();
  };
  g.beginPath();
  g.arc(64, 64, 58, 0, Math.PI * 2);
  g.fillStyle = 'rgba(60, 0, 0, 0.55)';
  g.fill();
  g.lineWidth = 7;
  g.strokeStyle = '#ff5050';
  g.stroke();
  stroke(22, '#ffffff');
  stroke(13, '#ff3b3b');
  return finish(c);
}
