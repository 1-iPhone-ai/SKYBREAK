import { App } from './app/app';
import { GAME_TITLE } from './config';

document.getElementById('boot')?.remove();
document.title = GAME_TITLE;
const canvas = document.getElementById('game') as HTMLCanvasElement;
const root = document.getElementById('ui') as HTMLElement;
const app = new App(canvas, root);
void app.boot();

// Read-only state for automated browser tests.
declare global {
  interface Window {
    __skybreak?: { snapshot(): Record<string, unknown> };
  }
}
window.__skybreak = { snapshot: () => app.snapshot() };
