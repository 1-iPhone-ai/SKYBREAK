/**
 * The client shell: owns devices, rendering, UI and audio, runs the fixed-step
 * loop for the current mode, and handles pause, focus loss, spectating, results
 * and clean restarts.
 */
import { createAudioEngine } from '../audio/engine';
import type { AudioEngine, Listener } from '../audio/types';
import { createInputSystem } from '../input/input';
import type { InputFrameInfo, InputSystem, UiAction } from '../input/types';
import { GAME_TITLE } from '../config';
import { buildIsland } from '../map/island';
import type { MapData } from '../map/types';
import { createDrill, createLateFight, createPractice, createSolo } from '../modes';
import type { ModeController, ModeOptions } from '../modes/types';
import { createRenderer } from '../render/renderer';
import type { GameRenderer, ViewState } from '../render/types';
import { dirFromYawPitch, type Vec3 } from '../shared/math';
import { cameraPose } from '../sim/combat/aim';
import type { GameEvent } from '../sim/events';
import { findInteraction } from '../sim/loot/loot';
import { SIM_DT } from '../sim/tuning';
import { idleCommand, type ActorCommand, type DamageCause, type GameModeKind, type Ruleset } from '../sim/types';
import { createUi } from '../ui/ui';
import type { HudContext, ResultsReport, Ui, UiCallbacks } from '../ui/types';
import { aimFriction } from './aimFriction';
import { PerfMeter } from './perf';
import { loadSettings, saveSettings, type Settings } from './settings';

type AppState = 'boot' | 'menu' | 'loading' | 'playing' | 'spectating' | 'results' | 'paused';

/** Seconds without a graphics context before a reload is offered. */
const CONTEXT_WAIT = 10;
const MAX_STEPS_PER_FRAME = 5;
/** Seconds the camera stays with a contestant who has just been eliminated. */
const SPECTATE_LINGER = 2;
/** What the results screen names when nobody gets the credit. */
const CAUSE_OF_DEATH: Record<DamageCause, string | null> = { weapon: null, melee: null, storm: 'the storm', fall: 'a fall', crush: 'a collapse' };

export class App {
  private settings: Settings = loadSettings();
  private input!: InputSystem;
  private ui!: Ui;
  private audio!: AudioEngine;
  private renderer!: GameRenderer;
  private map!: MapData;
  private mode: ModeController | null = null;
  private state: AppState = 'boot';
  private pausedFrom: AppState = 'playing';
  private accumulator = 0;
  private lastFrame = 0;
  private time = 0;
  private viewedId = 0;
  private waypoint: Vec3 | null = null;
  private deathHandled = false;
  private endHandled = false;
  /** The local player's own elimination, for the results screen. */
  private death: Extract<GameEvent, { type: 'eliminated' }> | null = null;
  private viewedDiedAt: number | null = null;
  /** Focus was lost behind the results screen: hold the match until the player acts. */
  private focusHeld = false;
  /** A reason to pause that arrived while a match was still loading. */
  private heldPause: string | null = null;
  private seedCounter: number;
  private botDebugOn = false;
  /** Frame time spent without a graphics context. */
  private lostFor = 0;
  private readonly perf = new PerfMeter();
  private readonly aimHint = createAimHint();
  private canvas: HTMLCanvasElement;
  private readonly fixedSeed: number | null;
  /** `?bench=late` turns Play into the crowded late fight used for timing runs. */
  private readonly benchmark: boolean;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly uiRoot: HTMLElement,
    params: URLSearchParams = new URLSearchParams(location.search),
  ) {
    this.canvas = canvas;
    const seed = Number(params.get('seed'));
    this.fixedSeed = params.has('seed') && Number.isFinite(seed) ? seed >>> 0 : null;
    this.seedCounter = this.fixedSeed ?? (Date.now() & 0xffffff);
    this.benchmark = params.get('bench') === 'late';
  }

  async boot(): Promise<void> {
    this.input = createInputSystem(window, this.settings, { lockElement: this.canvas });
    this.ui = createUi(this.uiRoot, this.callbacks(), this.settings, this.input);
    this.audio = createAudioEngine(this.settings);
    this.ui.show('loading');
    this.ui.setLoading(0.1, 'Starting graphics');
    await nextFrame();
    if (!this.initGraphics()) {
      this.navigateOnly();
      return;
    }
    try {
      this.ui.setLoading(0.35, 'Raising the island');
      await nextFrame();
      this.map = buildIsland();
      this.ui.setLoading(0.65, 'Placing the wind farm');
      await nextFrame();
      this.renderer.setMap(this.map);
      this.ui.setLoading(0.85, 'Loading sound');
      const { missing } = await this.audio.load();
      if (missing.length) console.warn(`Missing sound clips: ${missing.join(', ')}`);
      // The list also names the individual files; a clip with no extension is a sound that is silent.
      const silent = missing.filter((name) => !name.includes('.'));
      if (silent.length) {
        const which = silent.length > 3 ? `${silent.slice(0, 3).join(', ')} and ${silent.length - 3} more` : silent.join(', ');
        const count = silent.length === 1 ? '1 sound effect' : `${silent.length} sound effects`;
        this.ui.setNotice(`${count} did not load (${which}). The game plays without them, and every cue is also on screen.`, () => location.reload());
      }
    } catch (err) {
      console.error(err);
      this.ui.showError('Loading failed', `The island could not be prepared: ${message(err)}`, () => location.reload());
      this.navigateOnly();
      return;
    }
    this.bindWindowEvents();
    this.goHome();
    this.lastFrame = performance.now();
    requestAnimationFrame((t) => this.frame(t));
  }

  private initGraphics(): boolean {
    try {
      this.renderer = createRenderer(this.canvas, this.settings);
      return true;
    } catch (err) {
      console.error(err);
      this.ui.showError(
        'Graphics unavailable',
        `${GAME_TITLE} needs WebGL 2. ${message(err)} Try updating your browser or enabling hardware acceleration.`,
        () => location.reload(),
      );
      return false;
    }
  }

  /** Keeps keyboard and controller working on a screen shown before the game loop starts. */
  private navigateOnly(): void {
    const tick = () => {
      this.input.update(1 / 60, { context: 'menu', actor: null, aimFriction: 0 });
      for (const a of this.input.takeUiActions()) this.ui.navigate(a);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ---------------------------------------------------------------- screens

  private goHome(): void {
    this.mode = null;
    this.renderer.setSim(null);
    this.audio.stopAll();
    this.input.exitPointerLock();
    this.input.releaseAll();
    this.ui.setOverlay(null);
    this.state = 'menu';
    this.ui.show('home');
  }

  private nextSeed(): number {
    this.seedCounter = (this.seedCounter * 7919 + 104729) >>> 0;
    return this.seedCounter % 1_000_000;
  }

  /**
   * Puts the loading screen up first: raising a world and its routes takes long
   * enough to look like a freeze. `ready` runs once the new match is in place.
   */
  private start(kind: GameModeKind, ruleset: Ruleset, seed: number, ready?: () => void): void {
    if (this.state === 'loading') return;
    this.audio.unlock();
    this.audio.stopAll();
    this.input.releaseAll();
    this.ui.setOverlay(null);
    this.state = 'loading';
    this.heldPause = null;
    // Asked now, while the click that started this still counts as a gesture.
    if (this.input.device() === 'kbm') this.input.requestPointerLock();
    this.ui.show('loading');
    this.ui.setLoading(0.5, kind === 'solo' ? 'Preparing the drop' : 'Preparing the course');
    // Two frames: one to lay the screen out, one for it to reach the display.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        this.begin(kind, ruleset, seed);
        ready?.();
      }),
    );
  }

  private begin(kind: GameModeKind, ruleset: Ruleset, seed: number): void {
    const opts: ModeOptions = { ruleset, seed, difficulty: this.settings.difficulty, population: this.settings.population };
    let mode: ModeController;
    try {
      const solo = this.benchmark ? createLateFight : createSolo;
      mode = kind === 'solo' ? solo(this.map, opts) : kind === 'practice' ? createPractice(this.map, opts) : createDrill(this.map, opts);
      // The bots' route grid is built behind the loading screen, not on the first tick.
      if (kind !== 'practice') mode.sim.nav.refresh();
    } catch (err) {
      console.error(err);
      this.state = 'menu';
      this.ui.showError('Could not start the match', message(err), () => this.goHome());
      return;
    }
    this.mode = mode;
    this.renderer.setSim(mode.sim);
    const me = mode.sim.actor(mode.localId);
    this.input.setLook(me.yaw, me.pitch);
    this.input.releaseAll();
    this.viewedId = mode.localId;
    this.waypoint = null;
    this.accumulator = 0;
    this.deathHandled = false;
    this.endHandled = false;
    this.death = null;
    this.viewedDiedAt = null;
    this.focusHeld = false;
    this.state = 'playing';
    this.perf.reset();
    this.lastFrame = performance.now();
    this.ui.show('hud');
    // Told of this match now, as a pause screen opened below takes its labels from it.
    this.ui.update(this.hudContext(), 0);
    if (this.heldPause) this.pause(this.heldPause);
    this.captureMouse();
  }

  private pause(prompt: string): void {
    // Nothing runs yet while loading: the new match starts paused instead.
    if (this.state === 'loading') this.heldPause = prompt;
    if (this.state !== 'playing' && this.state !== 'spectating') return;
    this.pausedFrom = this.state;
    this.state = 'paused';
    this.ui.setOverlay(null);
    this.input.releaseAll();
    this.input.exitPointerLock();
    this.audio.stopAll();
    this.ui.setPausePrompt(prompt);
    this.ui.show('pause');
  }

  private resume(): void {
    if (this.state !== 'paused') return;
    this.state = this.pausedFrom;
    this.accumulator = 0; // time spent paused is never simulated
    this.lastFrame = performance.now();
    this.input.releaseAll();
    this.ui.show('hud');
    this.captureMouse();
  }

  /** The mouse is only captured to aim; spectators keep it for the on-screen buttons. */
  private captureMouse(): void {
    if (this.state === 'playing' && this.input.device() === 'kbm') this.input.requestPointerLock();
  }

  private callbacks(): UiCallbacks {
    return {
      startSolo: (r) => this.start('solo', r, this.fixedSeed ?? this.nextSeed()),
      startPractice: (r) => this.start('practice', r, this.fixedSeed ?? 1),
      startDrill: (r, newSeed) => this.start('drill', r, newSeed ? this.nextSeed() : (this.fixedSeed ?? 1)),
      resume: () => this.resume(),
      restart: () => {
        if (this.mode) this.start(this.mode.kind, this.mode.ruleset, this.nextSeed());
      },
      rematch: () => {
        if (this.mode) this.start(this.mode.kind, this.mode.ruleset, this.mode.seed);
      },
      quitToHome: () => this.goHome(),
      spectate: (dir) => this.spectate(dir),
      settingsChanged: (s) => {
        this.settings = s;
        saveSettings(s);
        this.input.applySettings(s);
        this.renderer.applySettings(s);
        this.audio.applySettings(s);
        this.ui.applySettings(s);
      },
      sound: (name) => {
        this.audio.unlock();
        this.audio.ui(name);
      },
      setWaypoint: (p) => {
        this.waypoint = p;
      },
      setUnlimited: (on) => this.mode?.setUnlimited?.(on),
      startSection: (id) => {
        this.mode?.startSection?.(id);
        this.resume();
      },
    };
  }

  private bindWindowEvents(): void {
    const unlock = () => this.audio.unlock();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    window.addEventListener('resize', () => this.renderer.resize());
    const focusLost = (prompt: string) => {
      if (this.state === 'results') this.focusHeld = true;
      else this.pause(prompt);
    };
    window.addEventListener('blur', () => focusLost('Paused while the window was in the background.'));
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) focusLost('Paused while the tab was hidden.');
    });
    this.canvas.addEventListener('click', () => {
      if (!this.ui.overlay()) this.captureMouse();
    });
    this.input.events.onPointerLockLost = () => {
      if (!this.ui.overlay()) this.pause('Paused. Click Resume to take aim again.');
    };
    this.input.events.onPadLost = () => this.pause('Controller disconnected. Reconnect it or use keyboard and mouse, then resume.');
  }

  // ---------------------------------------------------------------- main loop

  private frame(now: number): void {
    requestAnimationFrame((t) => this.frame(t));
    const elapsed = Math.max(0, (now - this.lastFrame) / 1000);
    // The game clock is clamped after a stall; the meter records what really passed.
    const dt = Math.min(0.25, elapsed);
    this.lastFrame = now;
    this.time += dt;
    this.perf.frame(elapsed);

    const info = this.frameInfo();
    this.input.update(dt, info);
    for (const a of this.input.takeUiActions()) this.handleUiAction(a);

    if (this.mode && (this.state === 'playing' || this.state === 'spectating' || (this.state === 'results' && !this.focusHeld))) {
      this.advance(dt);
    }
    this.draw(dt);
  }

  /** The browser may never hand the context back: offer a clean restart then. */
  private waitForContext(dt: number): void {
    const before = this.lostFor;
    this.lostFor += dt;
    if (before < CONTEXT_WAIT && this.lostFor >= CONTEXT_WAIT) {
      this.ui.showError('Graphics were lost', 'The browser did not hand the graphics device back. Reloading starts cleanly and keeps your settings.', () => location.reload());
    }
  }

  private advance(dt: number): void {
    const mode = this.mode!;
    const sim = mode.sim;
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= SIM_DT && steps < MAX_STEPS_PER_FRAME) {
      this.accumulator -= SIM_DT;
      steps++;
      if (sim.match.phase === 'ended') break;
      const commands: (ActorCommand | null)[] = new Array(sim.actors.length).fill(null);
      const t0 = performance.now();
      mode.commands(commands);
      const t1 = performance.now();
      commands[mode.localId] = this.localCommand();
      sim.step(commands);
      const events = sim.takeEvents();
      mode.afterStep(events);
      const t2 = performance.now();
      this.perf.sim(t2 - t1, t1 - t0);
      this.dispatch(events);
    }
    // Never spiral: if the machine cannot keep up, slow the game instead.
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0;

    const request = mode.takeRequest();
    if (request?.type === 'restart') {
      const { section } = request;
      this.start(mode.kind, mode.ruleset, request.newSeed ? this.nextSeed() : mode.seed, section ? () => this.mode?.startSection?.(section) : undefined);
    } else if (request?.type === 'switchRuleset') this.start(mode.kind, request.ruleset, mode.seed);
    else {
      this.checkOutcome();
      this.followSurvivor();
    }
  }

  /** When the watched contestant is eliminated, moves on to a survivor after a moment. */
  private followSurvivor(): void {
    if (this.state !== 'spectating' || this.mode!.sim.actor(this.viewedId).alive) {
      this.viewedDiedAt = null;
      return;
    }
    this.viewedDiedAt ??= this.time;
    if (this.time - this.viewedDiedAt >= SPECTATE_LINGER) this.spectate(1);
  }

  private localCommand(): ActorCommand {
    const mode = this.mode!;
    const me = mode.sim.actor(mode.localId);
    if (this.state !== 'playing' || !me.alive) return idleCommand(me.yaw, me.pitch);
    const cmd = this.input.command(this.frameInfo());
    const ops = this.ui.takeInventoryOps();
    if (ops.length) cmd.inventoryOps = [...cmd.inventoryOps, ...ops];
    return cmd;
  }

  private dispatch(events: GameEvent[]): void {
    // Audio runs every step so that looping sounds follow the listener and stop on time.
    this.audio.handle(events, this.listener(), this.mode!.sim);
    if (events.length === 0) return;
    for (const e of events) if (e.type === 'eliminated' && e.actor === this.mode!.localId) this.death = e;
    this.renderer.handleEvents(events);
    this.ui.handleEvents(events, this.hudContext());
  }

  private checkOutcome(): void {
    const mode = this.mode!;
    const sim = mode.sim;
    if (mode.kind === 'practice') return;
    const me = sim.actor(mode.localId);
    if (mode.kind === 'drill') {
      const drill = mode.hud().drill;
      if (drill && drill.result !== 'ongoing' && !this.endHandled) {
        this.endHandled = true;
        this.showResults();
      }
      return;
    }
    if (sim.match.phase === 'ended' && !this.endHandled) {
      this.endHandled = true;
      this.showResults();
    } else if (!me.alive && !this.deathHandled && sim.match.phase !== 'ended') {
      this.deathHandled = true;
      this.showResults();
    }
  }

  private showResults(): void {
    const mode = this.mode!;
    const sim = mode.sim;
    const me = sim.actor(mode.localId);
    const winner = sim.match.winner !== null ? sim.actor(sim.match.winner) : null;
    const death = me.alive ? null : this.death;
    const report: ResultsReport = {
      victory: sim.match.winner === me.id,
      draw: sim.match.draw && sim.match.phase === 'ended',
      placement: me.stats.placement || (me.alive ? 1 : sim.match.aliveCount + 1),
      total: sim.actors.length,
      eliminations: me.stats.eliminations,
      damage: Math.round(me.stats.damageDealt),
      survival: me.stats.survivalTime,
      winnerName: winner?.name ?? null,
      eliminatedBy: death ? (death.by !== null ? sim.actor(death.by).name : CAUSE_OF_DEATH[death.cause]) : null,
      mode: mode.kind === 'drill' ? 'drill' : 'solo',
      canSpectate: mode.kind === 'solo' && sim.match.phase !== 'ended' && sim.alive().length > 0,
    };
    this.state = 'results';
    this.ui.setOverlay(null);
    this.input.exitPointerLock();
    this.input.releaseAll();
    this.ui.showResults(report);
  }

  private spectate(direction: 1 | -1): void {
    const sim = this.mode?.sim;
    if (!sim) return;
    const alive = sim.alive().filter((a) => a.id !== this.mode!.localId);
    if (alive.length === 0) return;
    const i = alive.findIndex((a) => a.id === this.viewedId);
    const next = i < 0 ? alive[0]! : alive[(i + direction + alive.length) % alive.length]!;
    this.viewedId = next.id;
    this.focusHeld = false;
    this.viewedDiedAt = null;
    if (this.state !== 'spectating') {
      this.state = 'spectating';
      this.ui.show('hud');
    }
  }

  // ---------------------------------------------------------------- input

  private frameInfo(): InputFrameInfo {
    const mode = this.mode;
    const me = mode ? mode.sim.actor(mode.localId) : null;
    let context: InputFrameInfo['context'] = 'menu';
    if (me && (this.state === 'playing' || this.state === 'spectating')) {
      const overlay = this.ui.overlay();
      if (overlay) context = overlay;
      else if (this.state === 'spectating') context = 'spectate';
      else if (me.move === 'transport') context = 'transport';
      else context = me.mode;
    }
    if (!me || !mode) return { context, actor: null, aimFriction: 0 };
    const item = me.inventory.slots[me.inventory.active];
    return {
      context,
      ruleset: mode.ruleset,
      actor: {
        mode: me.mode,
        move: me.move,
        activeKind: item ? item.kind : 'empty',
        interaction: context === 'combat' && findInteraction(mode.sim, me) !== null,
        aiming: me.aiming,
        buildPiece: me.build.piece,
      },
      aimFriction:
        this.input?.device() === 'gamepad' && this.settings.aimSlowdown && context === 'combat'
          ? aimFriction(mode.sim, me, this.input.look, this.settings.aimSlowdownStrength)
          : 0,
    };
  }

  private handleUiAction(a: UiAction): void {
    const screen = this.ui.screen();
    const inGame = this.state === 'playing' || this.state === 'spectating';
    if (a.type === 'perf') {
      this.settings = { ...this.settings, showPerf: !this.settings.showPerf };
      saveSettings(this.settings);
      this.ui.applySettings(this.settings);
      return;
    }
    if (a.type === 'botDebug') {
      this.botDebugOn = !this.botDebugOn;
      return;
    }
    if (inGame) {
      const overlay = this.ui.overlay();
      switch (a.type) {
        case 'pause':
          if (overlay) this.closeOverlay();
          else this.pause('Paused.');
          return;
        case 'map':
          this.toggleOverlay('map');
          return;
        case 'inventory':
          if (this.state === 'playing') this.toggleOverlay('inventory');
          return;
        case 'back':
          // The inventory handles Back itself: it may only be cancelling an item move.
          if (overlay === 'inventory') this.ui.navigate(a);
          else if (overlay) this.closeOverlay();
          return;
        case 'waypoint':
          // With the map open it goes at the map's cursor, otherwise where the player looks.
          if (overlay === 'map') this.ui.navigate(a);
          else this.toggleWaypoint();
          return;
        case 'spectateNext':
          if (this.state === 'spectating') this.spectate(1);
          return;
        case 'spectatePrev':
          if (this.state === 'spectating') this.spectate(-1);
          return;
        case 'restart':
          if (this.state === 'spectating' && this.mode) this.start(this.mode.kind, this.mode.ruleset, this.nextSeed());
          return;
        default:
          if (overlay) this.ui.navigate(a);
          return;
      }
    }
    if (this.state === 'paused' && (a.type === 'pause' || a.type === 'back') && screen === 'pause') {
      this.resume();
      return;
    }
    this.ui.navigate(a);
  }

  private toggleOverlay(o: 'map' | 'inventory'): void {
    if (this.ui.overlay() === o) this.closeOverlay();
    else {
      this.ui.setOverlay(o);
      this.input.releaseAll();
      this.input.exitPointerLock();
    }
  }

  private closeOverlay(): void {
    this.ui.setOverlay(null);
    this.input.releaseAll();
    this.captureMouse();
  }

  private toggleWaypoint(): void {
    const mode = this.mode;
    if (!mode) return;
    const me = mode.sim.actor(this.viewedId);
    const cam = cameraPose(mode.sim.world, me, me.pos, me.viewHeight, this.input.look);
    const hit = mode.sim.world.raycast(cam.origin, dirFromYawPitch(this.input.look.yaw, this.input.look.pitch), 600, 'sight');
    if (!hit) return;
    if (this.waypoint && Math.hypot(this.waypoint.x - hit.point.x, this.waypoint.z - hit.point.z) < 8) this.waypoint = null;
    else this.waypoint = hit.point;
  }

  // ---------------------------------------------------------------- output

  private listener(): Listener {
    const mode = this.mode!;
    const a = mode.sim.actor(this.viewedId);
    return {
      pos: { x: a.pos.x, y: a.pos.y + a.viewHeight, z: a.pos.z },
      yaw: this.state === 'spectating' ? a.yaw : this.input.look.yaw,
      actorId: this.viewedId,
    };
  }

  private hudContext(): HudContext {
    const mode = this.mode!;
    const viewed = mode.sim.actor(this.viewedId);
    const spectating = this.state === 'spectating';
    return {
      sim: mode.sim,
      localId: mode.localId,
      viewedId: this.viewedId,
      spectating,
      input: this.input,
      project: (p) => this.renderer.project(p),
      mode: mode.hud(),
      settings: this.settings,
      waypoint: this.waypoint,
      viewYaw: spectating ? viewed.yaw : this.input.look.yaw,
      botDebug: this.botDebugOn && spectating ? mode.botDebug(this.viewedId) : null,
      perf: this.settings.showPerf ? this.perf.info(mode, this.renderer.stats()) : null,
      unlimited: mode.unlimited,
      sections: mode.sections,
    };
  }

  private viewState(dt: number): ViewState {
    const mode = this.mode;
    const base: ViewState = {
      dt,
      time: this.time,
      alpha: this.state === 'paused' ? 1 : Math.min(1, this.accumulator / SIM_DT),
      camera: { mode: 'orbit' },
      buildPreview: null,
      editOverlay: null,
      bracePreview: null,
      targetedPiece: null,
      waypoint: this.waypoint,
      debugPath: null,
    };
    if (!mode) return base;
    const sim = mode.sim;
    const spectating = this.state === 'spectating';
    const viewed = sim.actor(this.viewedId);
    base.camera = {
      mode: 'follow',
      actorId: this.viewedId,
      yaw: spectating ? viewed.yaw : this.input.look.yaw,
      pitch: spectating ? viewed.pitch : this.input.look.pitch,
    };
    const me = sim.actor(mode.localId);
    if (me.alive && !spectating) {
      if (me.mode === 'build') base.buildPreview = sim.build.target(me, me.build.piece);
      if (me.edit) {
        const piece = sim.build.pieces.get(me.edit.pieceId);
        base.editOverlay = {
          pieceId: me.edit.pieceId,
          selection: me.edit.selection,
          hover: me.edit.hover,
          valid: piece !== undefined && sim.build.checkEdit(me, piece, me.edit.selection) === null,
        };
      }
      if (me.mode === 'combat') base.bracePreview = sim.env.aimedBrace(me);
      base.targetedPiece = sim.build.aimed(me, 30)?.id ?? null;
    }
    if (this.botDebugOn && spectating) base.debugPath = mode.botDebug(this.viewedId)?.path ?? null;
    return base;
  }

  private draw(dt: number): void {
    if (this.renderer.contextLost()) {
      this.pause('Graphics were reset by the browser. Resume once the island is back.');
      this.waitForContext(dt);
      return;
    }
    this.lostFor = 0;
    this.renderer.render(this.viewState(dt));
    if (this.mode && this.state !== 'menu') this.ui.update(this.hudContext(), dt);
    this.aimHint.hidden = !(
      this.state === 'playing' &&
      this.input.device() === 'kbm' &&
      !this.input.hasPointerLock() &&
      !this.ui.overlay()
    );
  }

  /** Read-only snapshot used by automated browser tests. */
  snapshot(): Record<string, unknown> {
    const mode = this.mode;
    const sim = mode?.sim;
    const me = sim && mode ? sim.actor(mode.localId) : null;
    return {
      state: this.state,
      screen: this.ui?.screen(),
      mode: mode?.kind ?? null,
      ruleset: mode?.ruleset ?? null,
      seed: mode?.seed ?? null,
      tick: sim?.tick ?? 0,
      time: sim?.match.time ?? 0,
      matchPhase: sim?.match.phase ?? null,
      alive: sim?.match.aliveCount ?? 0,
      viewedId: this.viewedId,
      look: this.input ? { ...this.input.look } : null,
      hud: mode ? mode.hud() : null,
      me: me
        ? {
            pos: { ...me.pos },
            vel: { ...me.vel },
            move: me.move,
            mode: me.mode,
            crouched: me.crouched,
            viewHeight: me.viewHeight,
            aimBlend: me.aimBlend,
            height: me.height,
            health: me.health,
            armor: me.armor,
            overshield: me.overshield,
            stamina: me.stamina,
            alive: me.alive,
            damageDealt: me.stats.damageDealt,
            shoulder: me.shoulder,
            inventory: structuredClone(me.inventory),
            edit: me.edit ? { ...me.edit } : null,
          }
        : null,
      pieces: sim
        ? [...sim.build.pieces.values()].map((p) => ({ id: p.id, type: p.type, owner: p.owner, removed: p.removed, hp: p.hp, gx: p.gx, gz: p.gz, y: p.y, axis: p.axis }))
        : [],
      towers: sim ? sim.env.towers.map((t) => ({ id: t.id, phase: t.phase, direction: t.direction })) : [],
      weaponsOnGround: sim ? [...sim.loot.items.values()].filter((i) => i.content.kind === 'weapon').map((i) => ({ x: i.pos.x, y: i.pos.y, z: i.pos.z })) : [],
      actors: sim
        ? sim.actors.map((a) => ({ id: a.id, alive: a.alive, x: a.pos.x, y: a.pos.y, z: a.pos.z, health: a.health, armor: a.armor, overshield: a.overshield, move: a.move }))
        : [],
      perf: mode ? this.perf.info(mode, this.renderer.stats()) : null,
    };
  }
}

/** Shown in play while the mouse is free, e.g. after Escape closed an edit. */
function createAimHint(): HTMLElement {
  const hint = document.createElement('div');
  hint.textContent = 'Click to aim';
  hint.hidden = true;
  hint.style.cssText =
    'position:fixed;left:50%;top:62%;transform:translateX(-50%);padding:6px 14px;border-radius:999px;' +
    'background:rgba(8,24,32,0.72);color:#f4efe2;font:600 14px system-ui,sans-serif;pointer-events:none;z-index:20';
  document.body.appendChild(hint);
  return hint;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
