/**
 * DOM user interface: screens, HUD and overlays over the game canvas, with
 * mouse, keyboard and controller navigation.
 */
import './styles.css';
import type { Settings } from '../app/settings';
import { STORAGE_PREFIX } from '../config';
import type { InputSystem, UiAction } from '../input/types';
import type { DrillStats } from '../modes/types';
import type { GameEvent } from '../sim/events';
import type { Sim } from '../sim/sim';
import type { InventoryOp, Ruleset } from '../sim/types';
import { h, setClass, show } from './dom';
import type { ScreenView, UiEnv } from './env';
import { FocusNav } from './focus';
import type { Frame } from './hud/frame';
import { Hud } from './hud/hud';
import { InventoryOverlay } from './inventory';
import type { Dir } from './logic';
import { MapLayers } from './map/draw';
import { FullMap } from './map/fullmap';
import { ErrorScreen } from './screens/error';
import { HomeScreen } from './screens/home';
import { LoadingScreen } from './screens/loading';
import { PauseScreen } from './screens/pause';
import { PracticeScreen } from './screens/practice';
import { ResultsScreen } from './screens/results';
import { SettingsScreen } from './settings/screen';
import { TouchControls } from './touch/controls';
import { TouchLayoutScreen } from './touch/editor';
import type { HudContext, ResultsReport, Screen, Ui, UiCallbacks } from './types';

type Overlay = 'map' | 'inventory';

const RULESET_KEY = `${STORAGE_PREFIX}.ruleset`;
/** Keys whose browser defaults (scrolling, focus moves) would fight menu navigation. */
const MENU_KEYS = new Set(['Enter', 'NumpadEnter', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

/** Screens that back out to the one they were opened from. */
const isSubScreen = (s: Screen): boolean => s === 'settings' || s === 'touchLayout' || s === 'practice';

function loadRuleset(): Ruleset {
  try {
    return localStorage.getItem(RULESET_KEY) === 'zero' ? 'zero' : 'build';
  } catch {
    return 'build';
  }
}

class UiRoot implements Ui, UiEnv {
  private readonly container = h('div', 'sb-ui');
  readonly nav = new FocusNav();
  private readonly layers = new MapLayers();
  private readonly loading = new LoadingScreen();
  private readonly home: HomeScreen;
  private readonly practice: PracticeScreen;
  private readonly settingsScreen: SettingsScreen;
  private readonly pause: PauseScreen;
  private readonly results: ResultsScreen;
  private readonly error = new ErrorScreen();
  private readonly views: Partial<Record<Screen, ScreenView>>;
  private readonly hud: Hud;
  private readonly touch: TouchControls;
  private readonly fullMap: FullMap;
  private readonly inventory: InventoryOverlay;
  private current: Screen = 'loading';
  private overlayKind: Overlay | null = null;
  private settingsReturn: Screen = 'home';
  private readonly lastFocus = new Map<Screen, HTMLElement>();
  private chosen: Ruleset = loadRuleset();
  private sim: Sim | null = null;
  private drill: DrillStats | null = null;
  private lastFrame: Frame | null = null;
  private time = 0;
  private unit = 16;
  private width = 0;
  private height = 0;

  constructor(
    root: HTMLElement,
    readonly callbacks: UiCallbacks,
    private prefs: Settings,
    readonly input: InputSystem,
  ) {
    this.home = new HomeScreen(this);
    this.practice = new PracticeScreen(this);
    this.settingsScreen = new SettingsScreen(this);
    this.pause = new PauseScreen(this);
    this.results = new ResultsScreen(this);
    this.views = {
      loading: this.loading,
      home: this.home,
      practice: this.practice,
      settings: this.settingsScreen,
      touchLayout: new TouchLayoutScreen(this, () => this.unit),
      pause: this.pause,
      results: this.results,
      error: this.error,
    };
    this.hud = new Hud(this, this.layers);
    this.touch = new TouchControls(input);
    this.fullMap = new FullMap(this, this.layers, () => this.closeOverlayByUser());
    this.inventory = new InventoryOverlay(this, () => this.closeOverlayByUser());

    for (const view of Object.values(this.views)) show(view.el, false);
    show(this.hud.el, false);
    show(this.inventory.el, false);
    this.container.append(this.hud.el, this.touch.el, this.fullMap.el, this.inventory.el, ...Object.values(this.views).map((v) => v.el));
    // The canvas below must receive clicks (pointer lock); controls opt back in.
    root.style.pointerEvents = 'none';
    root.append(this.container);

    window.addEventListener('resize', this.layout);
    window.addEventListener('keydown', this.onKey, true);
    window.addEventListener('keyup', this.onKey, true);
    this.container.addEventListener('click', this.onClick, true);
    this.container.addEventListener('pointermove', this.onPointer);
    this.container.addEventListener('contextmenu', (e) => e.preventDefault());
    // Menus write their key legends when shown: redraw them if the device changes there.
    input.events.onDeviceChange = () => {
      if (this.current === 'home' || this.current === 'practice' || this.current === 'pause' || this.current === 'results') this.views[this.current]!.show();
      // Re-read in place, so focus stays where it was.
      else if (this.current === 'settings') this.settingsScreen.refresh();
    };
    this.layout();
    this.show('loading');
  }

  // ---------------------------------------------------------------- UiEnv

  settings(): Settings {
    return this.prefs;
  }

  ruleset(): Ruleset {
    return this.chosen;
  }

  setRuleset(r: Ruleset): void {
    this.chosen = r;
    try {
      localStorage.setItem(RULESET_KEY, r);
    } catch {
      // Storage may be unavailable; the choice still applies for this visit.
    }
  }

  go(screen: Screen): void {
    if (screen === 'settings') this.settingsReturn = this.current;
    this.lastFocus.delete(screen);
    this.show(screen);
  }

  back(): void {
    if (this.current === 'settings') this.show(this.settingsReturn);
    else if (this.current === 'touchLayout') this.show('settings');
    else if (this.current === 'practice') this.show('home');
  }

  commitSettings(): void {
    this.callbacks.settingsChanged(this.prefs);
  }

  // ---------------------------------------------------------------- Ui

  show(screen: Screen): void {
    const previous = this.current;
    if (previous !== screen) {
      this.views[previous]?.hide?.();
      const focused = this.nav.current;
      if (focused) this.lastFocus.set(previous, focused);
    }
    this.current = screen;
    if (screen !== 'hud') {
      this.applyOverlay(null);
      this.touch.hide();
    }
    for (const [name, view] of Object.entries(this.views)) show(view.el, name === screen);
    show(this.hud.el, screen === 'hud' || screen === 'pause');
    this.container.dataset.screen = screen;
    const view = this.views[screen];
    if (!view) {
      this.nav.set(null);
      return;
    }
    view.show();
    // Returning from a sub-screen keeps the button that opened it focused.
    const remembered = isSubScreen(previous) ? this.lastFocus.get(screen) : undefined;
    this.nav.ensure(view.el, remembered ?? view.defaultFocus());
  }

  screen(): Screen {
    return this.current;
  }

  overlay(): Overlay | null {
    return this.overlayKind;
  }

  setOverlay(o: Overlay | null): void {
    if (o && this.current !== 'hud') return;
    this.applyOverlay(o);
  }

  private applyOverlay(o: Overlay | null): void {
    if (o === this.overlayKind) return;
    this.overlayKind = o;
    if (o) this.touch.hide();
    show(this.fullMap.el, o === 'map');
    show(this.inventory.el, o === 'inventory');
    this.container.dataset.overlay = o ?? '';
    const frame = this.lastFrame ? { ...this.lastFrame, overlay: o } : null;
    if (o === 'map') {
      this.fullMap.open();
      if (frame) this.fullMap.update(frame);
    }
    if (o === 'inventory') {
      this.inventory.open(frame);
      this.nav.set(this.inventory.defaultFocus(), false);
    } else if (this.current === 'hud') this.nav.set(null);
  }

  /** A close button: tell the input layer, as the app does for the key. */
  private closeOverlayByUser(): void {
    this.applyOverlay(null);
    this.input.releaseAll();
    // Spectators keep the mouse for their buttons.
    if (this.input.device() === 'kbm' && !this.lastFrame?.ctx.spectating) this.input.requestPointerLock();
  }

  private frame(ctx: HudContext, dt: number): Frame {
    if (ctx.sim !== this.sim) {
      this.sim = ctx.sim;
      this.hud.reset();
      this.touch.hide();
    }
    const local = ctx.sim.actors[ctx.localId]!;
    const viewer = ctx.sim.actors[ctx.viewedId] ?? local;
    return {
      ctx,
      env: this,
      sim: ctx.sim,
      viewer,
      local,
      self: !ctx.spectating && viewer === local,
      overlay: this.overlayKind,
      time: this.time,
      dt,
      u: this.unit,
      width: this.width,
      height: this.height,
      reduced: ctx.settings.reducedMotion,
    };
  }

  handleEvents(events: GameEvent[], ctx: HudContext): void {
    this.hud.handleEvents(events, this.frame(ctx, 0));
  }

  update(ctx: HudContext, dt: number): void {
    this.time += dt;
    this.drill = ctx.mode.drill;
    this.pause.setContext(ctx.mode.kind, ctx.sim.ruleset);
    this.pause.setUnlimited(ctx.unlimited);
    this.pause.setSections(ctx.sections);
    if (this.current === 'results') this.results.refresh(this.drill);
    if (this.current !== 'hud') return;
    const f = this.frame(ctx, dt);
    this.lastFrame = f;
    this.hud.update(f);
    this.touch.update(f);
    if (this.overlayKind === 'map') this.fullMap.update(f);
    else if (this.overlayKind === 'inventory') {
      this.inventory.update(f);
      this.nav.ensure(this.inventory.el, this.inventory.defaultFocus());
    }
  }

  navigate(a: UiAction): boolean {
    if (this.current === 'settings' && (this.settingsScreen.capturing || this.settingsScreen.quiet)) return true;
    if (this.current === 'hud') return this.navigateInGame(a);
    const view = this.views[this.current];
    if (!view) return false;
    if (view.navigate?.(a)) return true;
    switch (a.type) {
      case 'up':
      case 'down':
      case 'left':
      case 'right':
        return this.move(view.el, a.type);
      case 'accept':
        return this.nav.activate(view.el);
      case 'back':
      case 'pause':
        if (isSubScreen(this.current)) {
          this.callbacks.sound('back');
          this.back();
          return true;
        }
        if (this.current === 'pause') {
          this.callbacks.resume();
          return true;
        }
        return false;
      default:
        return false;
    }
  }

  private move(scope: HTMLElement, dir: Dir): boolean {
    const moved = this.nav.move(scope, dir);
    if (moved) this.callbacks.sound('move');
    return moved;
  }

  private navigateInGame(a: UiAction): boolean {
    if (this.overlayKind === 'map') {
      if (this.fullMap.navigate(a)) return true;
      if (a.type === 'back' || a.type === 'map') {
        this.closeOverlayByUser();
        return true;
      }
      return false;
    }
    if (this.overlayKind === 'inventory') {
      if (this.inventory.navigate(a)) return true;
      switch (a.type) {
        case 'up':
        case 'down':
        case 'left':
        case 'right':
          return this.move(this.inventory.el, a.type);
        case 'accept':
          return this.nav.activate(this.inventory.el);
        case 'back':
        case 'inventory':
          this.closeOverlayByUser();
          return true;
        default:
          return false;
      }
    }
    switch (a.type) {
      case 'map':
      case 'inventory':
        this.setOverlay(a.type);
        return true;
      case 'spectateNext':
      case 'spectatePrev':
        if (!this.lastFrame?.ctx.spectating) return false;
        this.callbacks.spectate(a.type === 'spectateNext' ? 1 : -1);
        return true;
      case 'restart':
        if (!this.lastFrame?.ctx.spectating) return false;
        this.callbacks.restart();
        return true;
      default:
        return false;
    }
  }

  takeInventoryOps(): InventoryOp[] {
    return this.inventory.takeOps();
  }

  showResults(r: ResultsReport): void {
    this.results.render(r, this.drill);
    if (this.current === 'results') this.nav.ensure(this.results.el, this.results.defaultFocus());
    else this.show('results');
  }

  showError(title: string, message: string, retry?: () => void): void {
    this.error.render(title, message, retry);
    this.show('error');
  }

  setNotice(text: string, retry: () => void): void {
    this.home.setNotice(text, retry);
  }

  setLoading(progress: number, text: string): void {
    this.loading.set(progress, text);
  }

  applySettings(s: Settings): void {
    this.prefs = s;
    this.layout();
    if (this.current === 'settings') this.settingsScreen.refresh();
  }

  setPausePrompt(text: string): void {
    this.pause.setPrompt(text);
  }

  dispose(): void {
    window.removeEventListener('resize', this.layout);
    window.removeEventListener('keydown', this.onKey, true);
    window.removeEventListener('keyup', this.onKey, true);
    this.settingsScreen.hide();
    this.views.touchLayout?.hide?.();
    this.touch.dispose();
    this.input.events.onDeviceChange = undefined;
    this.container.remove();
  }

  // ---------------------------------------------------------------- DOM events

  private readonly layout = (): void => {
    const w = window.innerWidth;
    const ht = window.innerHeight;
    this.width = w;
    this.height = ht;
    const s = this.prefs;
    const base = Math.min(22, Math.max(12, Math.min(ht / 68, w / 115)));
    // Small windows cap the unit so the HUD fits; a larger HUD setting still raises the cap some way.
    this.unit = Math.min(base * s.hudScale, Math.max(8.4, Math.min(ht / 40, w / 70)) * Math.max(1, Math.sqrt(s.hudScale)));
    const menu = Math.min(22, Math.max(13, Math.min(ht / 62, w / 95)));
    this.container.style.setProperty('--sb-u', `${this.unit.toFixed(2)}px`);
    this.container.style.setProperty('--sb-m', `${menu.toFixed(2)}px`);
    setClass(this.container, 'sb-reduced', s.reducedMotion);
    // About 65 units of width hold the health bars beside the centred hotbar.
    setClass(this.container, 'sb-tight', this.unit * 65 > w);
  };

  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const menu = this.current !== 'hud' || this.overlayKind !== null;
    if (e.code === 'Tab' || (menu && MENU_KEYS.has(e.code))) e.preventDefault();
  };

  private readonly onClick = (e: Event): void => {
    const button = (e.target as Element).closest<HTMLElement>('button[data-nav]');
    if (button) this.callbacks.sound(button.dataset.sound === 'back' ? 'back' : 'accept');
  };

  private readonly onPointer = (e: PointerEvent): void => {
    if (e.pointerType !== 'mouse') return;
    const target = (e.target as Element).closest<HTMLElement>('[data-nav]');
    if (target && target !== this.nav.current && !(target as HTMLButtonElement).disabled) this.nav.set(target, false);
  };
}

export function createUi(root: HTMLElement, callbacks: UiCallbacks, settings: Settings, input: InputSystem): Ui {
  return new UiRoot(root, callbacks, settings, input);
}
