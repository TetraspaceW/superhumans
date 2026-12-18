import { ELEMENT_INFO } from '../core/elements';
import { formatMeters } from '../core/format';
import { GRID_LEVELS, REGION_HALF, type GridLevel } from '../core/scale';
import type { Crater } from '../battle/types';
import { PLAN_S } from '../world/city';
import { Camera, MAX_MPP, clampMpp, easeInOut, finiteView, zoomPath, type View } from './camera';
import { withAlpha, type Effect } from './effects';
import { pulsesOf } from './pulse';
import { TileManager } from './tiles';
import { strings } from '../i18n';

export interface PointerInfo {
  sx: number;
  sy: number;
  wx: number;
  wy: number;
  ev: MouseEvent;
}

export interface Scene {
  craters?(): readonly Crater[];
  /** Drawn onto the ground itself, under craters, the grid and everything else. */
  drawGround?(ctx: CanvasRenderingContext2D, v: MapView, now: number): void;
  drawWorld?(ctx: CanvasRenderingContext2D, v: MapView, now: number): void;
  onClick?(p: PointerInfo): void;
  onContext?(p: PointerInfo): void;
  onHover?(p: PointerInfo | null): boolean | void;
  onViewChange?(): void;
  /** Keep rendering every frame: something is on its way somewhere (a field spreading out, say). */
  animating?(): boolean;
  /**
   * Something pulses or flickers just for the look of it (the selection, presence circles, fire). That's redrawn at
   * most PULSE_FPS times a second, and not at all on a machine that takes too long to draw the map (see `calm`).
   * Whatever pulses in drawWorld says where (pulseArea), and only there is redrawn.
   */
  pulsing?(): boolean;
  /**
   * Does what drawGround draws change by itself from frame to frame? If not, the ground (terrain, drawGround,
   * craters, grid) is kept from one frame to the next until the camera moves or someone calls requestRender.
   */
  groundMoves?(): boolean;
  /** Show what's inside buildings rather than their roofs once zoomed in close enough. */
  showPlans?(): boolean;
}

interface CamAnim {
  at: (t: number) => View;
  /** Where it's going: where it ends up if it's cut short. */
  to: View;
  start: number;
  dur: number;
  resolve: () => void;
}

/** Cells of this many pixels or more define the active grid level (zoom bar and major lines). */
const GRID_PX = 20;
/** Cells of this many pixels or more can still be clicked individually before snapping gloms up a level. */
const SNAP_PX = 2;
/** Most frames a second to draw for things that only pulse. */
const PULSE_FPS = 30;
/**
 * A machine whose frames that draw the ground afresh take longer than this (counting the browser's painting, in
 * ms) goes calm: it has no time to spare for things that only pulse. If steady-state frames drop back below
 * CALM_EXIT_MS, pulsing resumes (so a brief startup or GC spike never locks a fast laptop into calm mode).
 */
const CALM_MS = 18;
const CALM_EXIT_MS = 12;
/** How many such frames to time before deciding, and how many cold startup frames to ignore first. */
const CALM_SAMPLES = 20;
const CALM_WARMUP = 12;

const craterSprites = new Map<string, HTMLCanvasElement>();
function craterSprite(tint: string): HTMLCanvasElement {
  let c = craterSprites.get(tint);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(18,14,12,0.97)');
  grad.addColorStop(0.55, 'rgba(40,32,28,0.93)');
  grad.addColorStop(0.72, withAlpha(tint, 0.55));
  grad.addColorStop(0.78, 'rgba(120,110,100,0.5)');
  grad.addColorStop(1, 'rgba(90,80,70,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  craterSprites.set(tint, c);
  return c;
}

export class MapView {
  readonly cam = new Camera();
  dpr = 1;
  private current: Scene | null = null;
  private ctx: CanvasRenderingContext2D;
  private tiles: TileManager;
  private effects: Effect[] = [];
  private camAnim: CamAnim | null = null;
  private shakeMag = 0;
  private shakeEnd = 0;
  private raf = 0;
  /** Something asked for a frame (rather than only something pulsing). */
  private wanted = false;
  /** When the last frame was drawn. */
  private drawnAt = -Infinity;
  /** The ground as last drawn, in device pixels, and the camera it was drawn for. */
  private ground = document.createElement('canvas');
  private groundCtx = this.ground.getContext('2d')!;
  private groundAt = '';
  private groundStale = true;
  /** Where the camera was for the last frame, to tell when it's moving. */
  private lastAt = '';
  /** Where things pulsed in the last frame (see pulseArea). */
  private pulses: number[] = [];
  /** The timer for the next frame for pulsing (see pulseLater). */
  private pulseWait = 0;
  /** How long recent frames that drew the ground took, to see if this machine should go calm. */
  private groundCosts: number[] = [];
  private groundWarmup = CALM_WARMUP;
  /** When each frame still being timed started, and the channel that says when the browser has painted it. */
  private timing: number[] = [];
  private painted = new MessageChannel();
  /** The frame being drawn draws the ground afresh. */
  private groundDrawn = false;
  /**
   * This machine takes too long to draw a frame to spend them on things that only pulse: they hold still, and the
   * terrain is smoothed more cheaply.
   */
  calm = false;
  /** Cached viewport offset of the canvas so pointermove doesn't force synchronous layout. */
  private rectLeft = 0;
  private rectTop = 0;
  private lastPointer: PointerInfo | null = null;
  private drag: { x: number; y: number; cx: number; cy: number; moved: boolean; button: number } | null = null;
  /** Fingers (and other pointers) down on the map, for pinching. */
  private touches = new Map<number, { x: number; y: number }>();
  /** Two fingers on the map: where they were last, to zoom and pan by how they've moved since. */
  private pinch: { d: number; mx: number; my: number } | null = null;
  /** Speed multiplier for camera flights and effects (set by the UI). */
  speed = 1;

  readonly canvas: HTMLCanvasElement;

  constructor(canvas: HTMLCanvasElement, worldSeed: number) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d')!;
    this.tiles = new TileManager(worldSeed, () => this.requestRender());
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
    this.bindInput();
    // Posted while a frame is being drawn, this arrives once the browser has painted it.
    this.painted.port1.onmessage = () => this.timedGround(performance.now() - this.timing.shift()!);
  }

  get scene(): Scene | null {
    return this.current;
  }

  /** What the map shows; switching it draws everything afresh. */
  set scene(s: Scene | null) {
    this.current = s;
    this.requestRender();
  }

  setWorld(seed: number): void {
    this.tiles.dispose();
    this.tiles = new TileManager(seed, () => this.requestRender());
    this.requestRender();
  }

  resize(): void {
    const r = this.canvas.getBoundingClientRect();
    this.rectLeft = r.left;
    this.rectTop = r.top;
    this.dpr = window.devicePixelRatio || 1;
    this.cam.w = Math.max(1, r.width);
    this.cam.h = Math.max(1, r.height);
    this.canvas.width = Math.round(r.width * this.dpr);
    this.canvas.height = Math.round(r.height * this.dpr);
    this.ground.width = this.canvas.width;
    this.ground.height = this.canvas.height;
    this.requestRender();
  }

  /** Is the map showing what's inside buildings rather than their roofs? */
  plans(): boolean {
    return !!this.current?.showPlans?.() && 2 ** this.tiles.levelFor(this.cam.mpp, this.dpr) <= PLAN_S;
  }

  /**
   * Draw a fresh frame. `ground`: what's under the units may have changed too, so draw that again as well; false
   * when it's only the overlays on top (hovering, a preview).
   */
  requestRender(ground = true): void {
    this.wanted = true;
    if (ground) this.groundStale = true;
    this.schedule();
  }

  private schedule(): void {
    if (!this.raf) this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  // ------------------------------------------------------------ camera

  /** Finest grid level whose cells are large enough to read as the active grid. */
  gridLevel(): GridLevel {
    for (const g of GRID_LEVELS) if (g.size / this.cam.mpp >= GRID_PX) return g;
    return GRID_LEVELS[GRID_LEVELS.length - 1];
  }

  /** Finest grid level whose cells are big enough to pick individually (one level finer than `gridLevel` when zoomed out). */
  snapLevel(): GridLevel {
    for (const g of GRID_LEVELS) if (g.size / this.cam.mpp >= SNAP_PX) return g;
    return GRID_LEVELS[GRID_LEVELS.length - 1];
  }

  /** Snap a world point to the centre cell (1 m resolution) of its grid cell at the current level. */
  snap(wx: number, wy: number): { x: number; y: number } {
    const size = this.snapLevel().size;
    const half = Math.floor(size / 2);
    return { x: Math.floor(wx / size) * size + half, y: Math.floor(wy / size) * size + half };
  }

  fitPoints(points: { x: number; y: number }[], pad = 110, minMpp = 1 / 40): View {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x + 1);
      maxY = Math.max(maxY, p.y + 1);
    }
    return this.cam.fit(minX, minY, maxX, maxY, pad, minMpp);
  }

  flyTo(target: View, opts: { minMs?: number; maxMs?: number } = {}): Promise<void> {
    this.finishFlight();
    this.checkCamera();
    target = { ...target, mpp: clampMpp(target.mpp) };
    if (!finiteView(target)) {
      console.warn('Asked to fly the camera nowhere:', target);
      return Promise.resolve();
    }
    const path = zoomPath(this.cam.view, target, this.cam.w);
    const dur = Math.min(opts.maxMs ?? 1900, Math.max(opts.minMs ?? 250, path.cost * 420)) / this.speed;
    // Too short a way to fly, or no way the path can be worked out: go straight there.
    if (!(path.cost >= 1e-3 && path.cost < Infinity)) {
      this.cam.set(target);
      this.requestRender();
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.camAnim = { at: path.at, to: target, start: performance.now(), dur, resolve };
      this.requestRender();
    });
  }

  get flying(): boolean {
    return this.camAnim !== null;
  }

  /** Jump an in-progress flight to its end. */
  finishFlight(): void {
    const a = this.camAnim;
    if (!a) return;
    this.camAnim = null;
    this.cam.set(a.to);
    a.resolve();
  }

  /**
   * If the camera has ended up nowhere (a NaN or an infinity got into it), put it back where it last was, or where
   * it was flying to, so the map draws again and whatever is waiting on the flight carries on.
   */
  private checkCamera(): void {
    if (!this.cam.recover()) return;
    console.warn('The camera ended up nowhere; it has gone back to where it last was.');
    this.finishFlight();
    this.requestRender();
  }

  zoomToLevel(level: number): Promise<void> {
    const size = GRID_LEVELS[level].size;
    return this.flyTo({ x: this.cam.x, y: this.cam.y, mpp: size / 64 }, { maxMs: 900 });
  }

  shake(px: number, ms = 450): void {
    this.shakeMag = Math.max(this.shakeMag, px);
    this.shakeEnd = performance.now() + ms;
    this.requestRender();
  }

  addEffect(e: Effect): void {
    e.dur /= this.speed;
    this.effects.push(e);
    this.requestRender();
  }

  /** Drop transient effects and camera shake (e.g. after undoing an order). */
  clearEffects(): void {
    this.effects.length = 0;
    this.shakeMag = 0;
    this.shakeEnd = 0;
    this.requestRender();
  }

  private clampCamera(): void {
    const lim = REGION_HALF * 1.25;
    this.cam.x = Math.max(-lim, Math.min(lim, this.cam.x));
    this.cam.y = Math.max(-lim, Math.min(lim, this.cam.y));
  }

  // ------------------------------------------------------------ render loop

  private frame(now: number): void {
    this.raf = 0;
    const start = performance.now();
    const flying = this.camAnim !== null;
    if (this.camAnim) {
      const a = this.camAnim;
      const t = Math.max(0, Math.min(1, (now - a.start) / a.dur));
      // Once it's not before the end, it's there: and so is a flight that doesn't know how long it takes (t is NaN).
      this.cam.set(t < 1 ? a.at(easeInOut(t)) : a.to);
      if (!(t < 1)) {
        this.camAnim = null;
        a.resolve();
      }
      this.scene?.onViewChange?.();
    }
    this.checkCamera();
    const moving = this.wanted || flying || this.effects.length > 0 || now < this.shakeEnd || !!this.scene?.animating?.();
    // A little slack: at 60 Hz, every other frame does for pulsing.
    if (moving || (this.pulsing() && now - this.drawnAt >= 1000 / PULSE_FPS - 4)) {
      this.wanted = false;
      this.drawnAt = now;
      this.groundDrawn = false;
      this.render(now, !moving);
      if (this.groundDrawn) {
        this.timing.push(start);
        this.painted.port2.postMessage(0);
      }
    }
    this.effects = this.effects.filter((e) => now - e.start < e.dur);
    if (this.camAnim || this.effects.length || now < this.shakeEnd || this.scene?.animating?.()) this.schedule();
    else if (this.pulsing()) this.pulseLater();
  }

  /** Is anything in view pulsing, that's worth drawing frames for? */
  private pulsing(): boolean {
    return !this.calm && !!this.scene?.pulsing?.() && (this.pulses.length > 0 || !!this.scene?.groundMoves?.());
  }

  /** Ask for a frame in time for the next pulse, rather than waking up every frame to see if it's time. */
  private pulseLater(): void {
    if (this.raf || this.pulseWait) return;
    const wait = this.drawnAt + 1000 / PULSE_FPS - 6 - performance.now();
    this.pulseWait = window.setTimeout(() => {
      this.pulseWait = 0;
      this.schedule();
    }, Math.max(0, wait));
  }

  /** A frame that drew the ground afresh took `ms`: once there are enough of them, see whether to go calm. */
  private timedGround(ms: number): void {
    if (this.groundWarmup > 0) {
      this.groundWarmup--;
      return;
    }
    this.groundCosts.push(ms);
    if (this.groundCosts.length < CALM_SAMPLES) return;
    const median = [...this.groundCosts].sort((a, b) => a - b)[CALM_SAMPLES >> 1];
    this.groundCosts = [];
    if (!this.calm && median > CALM_MS) {
      this.calm = true;
      document.documentElement.classList.add('calm');
      console.info(`Drawing the map takes ${median.toFixed(1)} ms a frame here: things that pulse will hold still.`);
    } else if (this.calm && median < CALM_EXIT_MS) {
      this.calm = false;
      document.documentElement.classList.remove('calm');
      if (this.pulsing()) this.pulseLater();
    }
  }

  /** Draw a frame; or with `onlyPulses`, just where things pulse, if nothing else has changed. */
  private render(now: number, onlyPulses = false): void {
    const ctx = this.ctx;
    const cam = this.cam;
    let ox = 0;
    let oy = 0;
    if (now < this.shakeEnd) {
      const k = (this.shakeEnd - now) / 450;
      ox = (Math.random() - 0.5) * 2 * this.shakeMag * k;
      oy = (Math.random() - 0.5) * 2 * this.shakeMag * k;
    } else {
      this.shakeMag = 0;
    }
    cam.x += ox * cam.mpp;
    cam.y += oy * cam.mpp;

    const at = `${cam.x},${cam.y},${cam.mpp},${cam.w},${cam.h},${this.dpr}`;
    const moves = !!this.scene?.groundMoves?.();
    const kept = !this.groundStale && at === this.groundAt && !moves;
    if (onlyPulses && kept) {
      // Everything else is as it was last frame: draw the frame again, but only where things pulse. If more than
      // two areas are pulsing at once (e.g. many Hub sightings), collapse them to one box so drawWorld only runs once.
      const rects = merged(this.pulses);
      const clips =
        rects.length > 2
          ? [
              [
                Math.min(...rects.map((r) => r[0])),
                Math.min(...rects.map((r) => r[1])),
                Math.max(...rects.map((r) => r[2])),
                Math.max(...rects.map((r) => r[3])),
              ] as [number, number, number, number],
            ]
          : rects;
      for (const [x0, y0, x1, y1] of clips) {
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(x0, y0, x1 - x0, y1 - y0);
        ctx.clip();
        ctx.drawImage(this.ground, 0, 0);
        ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
        this.scene?.drawWorld?.(ctx, this, now);
        this.drawScale(ctx);
        ctx.restore();
      }
    } else {
      if (kept) {
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(this.ground, 0, 0);
      } else if (at !== this.lastAt || moves) {
        // The camera is on the move (or the ground is): this ground won't last past the frame, so don't keep it.
        this.drawGround(ctx, now);
        this.groundAt = '';
      } else {
        this.drawGround(this.groundCtx, now);
        this.groundAt = at;
        this.groundStale = false;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(this.ground, 0, 0);
      }
      this.lastAt = at;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.pulses = pulsesOf(() => this.scene?.drawWorld?.(ctx, this, now));
      for (const e of this.effects) {
        const t = Math.min(1, Math.max(0, (now - e.start) / e.dur));
        ctx.save();
        e.draw(ctx, cam, t);
        ctx.restore();
      }
      this.drawScale(ctx);
    }

    cam.x -= ox * cam.mpp;
    cam.y -= oy * cam.mpp;
  }

  /** Everything under the units: the terrain, what the scene draws on it, craters, the grid and the region's edge. */
  private drawGround(ctx: CanvasRenderingContext2D, now: number): void {
    this.groundDrawn = true;
    const cam = this.cam;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#15181d';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    // A machine slow enough to have stopped pulsing things is spared some of the cost of smoothing the terrain too.
    this.tiles.draw(ctx, cam, this.dpr, this.calm ? 'low' : 'medium', !!this.current?.showPlans?.());

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.scene?.drawGround?.(ctx, this, now);
    // Dim the map slightly so units and overlays pop.
    ctx.fillStyle = 'rgba(10,12,18,0.18)';
    ctx.fillRect(0, 0, cam.w, cam.h);
    this.drawCraters(ctx);
    this.drawGrid(ctx);
    this.drawBoundary(ctx);
  }

  private drawGrid(ctx: CanvasRenderingContext2D): void {
    const cam = this.cam;
    const x0 = cam.wx(0), x1 = cam.wx(cam.w), y0 = cam.wy(0), y1 = cam.wy(cam.h);
    const active = this.gridLevel().level;
    for (const g of GRID_LEVELS) {
      const px = g.size / cam.mpp;
      if (px < 6 || px > Math.max(cam.w, cam.h) * 4) continue;
      const fade = Math.min(1, (px - 6) / 40);
      const major = g.level > active;
      ctx.strokeStyle = `rgba(220,235,255,${(fade * (major ? 0.34 : 0.17)).toFixed(3)})`;
      ctx.lineWidth = major ? 1 + Math.min(1.5, (g.level - active) * 0.6) : 1;
      ctx.beginPath();
      for (let x = Math.floor(x0 / g.size) * g.size; x <= x1; x += g.size) {
        const sx = Math.round(cam.sx(x)) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, cam.h);
      }
      for (let y = Math.floor(y0 / g.size) * g.size; y <= y1; y += g.size) {
        const sy = Math.round(cam.sy(y)) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(cam.w, sy);
      }
      ctx.stroke();
    }
  }

  private drawBoundary(ctx: CanvasRenderingContext2D): void {
    const cam = this.cam;
    const a = cam.sx(-REGION_HALF), b = cam.sy(-REGION_HALF), c = cam.sx(REGION_HALF), d = cam.sy(REGION_HALF);
    ctx.strokeStyle = 'rgba(255,120,120,0.55)';
    ctx.lineWidth = 2;
    strokeClippedRect(ctx, a, b, c, d, cam.w, cam.h, [12, 8]);
  }

  private drawCraters(ctx: CanvasRenderingContext2D): void {
    const craters = this.scene?.craters?.();
    if (!craters) return;
    const cam = this.cam;
    for (const c of craters) {
      // Old craters shrink and pale as the city fills them in.
      const fade = c.fade ?? 0;
      const r = (c.r * (1 - 0.35 * fade)) / cam.mpp;
      if (r < 0.6) continue;
      const x = cam.sx(c.x);
      const y = cam.sy(c.y);
      if (x + r < 0 || y + r < 0 || x - r > cam.w || y - r > cam.h) continue;
      ctx.globalAlpha = 1 - 0.85 * fade;
      const tint = c.element ? ELEMENT_INFO[c.element].color : '#999999';
      if (c.scorch) {
        // Shaker zones are squares, like everything else on the grid.
        ctx.fillStyle = withAlpha(tint, 0.13);
        ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        ctx.strokeStyle = withAlpha(tint, 0.35);
        ctx.lineWidth = 1;
        ctx.strokeRect(x - r, y - r, 2 * r, 2 * r);
        continue;
      }
      const rr = r * 1.35;
      ctx.drawImage(craterSprite(tint), x - rr, y - rr, 2 * rr, 2 * rr);
    }
    ctx.globalAlpha = 1;
  }

  private drawScale(ctx: CanvasRenderingContext2D): void {
    const cam = this.cam;
    const target = 140 * cam.mpp;
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    const nice = [1, 2, 5, 10].map((n) => n * pow).filter((n) => n <= target).pop() ?? pow;
    const w = nice / cam.mpp;
    const x = 16;
    const y = cam.h - 22;
    ctx.fillStyle = 'rgba(8,10,14,0.65)';
    ctx.fillRect(x - 8, y - 38, Math.max(w, 170) + 16, 50);
    ctx.strokeStyle = '#e8eef7';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y - 5);
    ctx.lineTo(x, y);
    ctx.lineTo(x + w, y);
    ctx.lineTo(x + w, y - 5);
    ctx.stroke();
    ctx.fillStyle = '#e8eef7';
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(formatMeters(nice), x, y - 8);
    const g = this.gridLevel();
    ctx.fillStyle = '#9fb3c8';
    ctx.fillText(strings.map.grid(formatMeters(g.size), strings.gridLevels[g.level]), x, y - 22);
  }

  // ------------------------------------------------------------ input

  private pointerInfo(e: MouseEvent): PointerInfo {
    const sx = e.clientX - this.rectLeft;
    const sy = e.clientY - this.rectTop;
    return { sx, sy, wx: this.cam.wx(sx), wy: this.cam.wy(sy), ev: e };
  }

  panBy(dxPx: number, dyPx: number): void {
    this.finishFlight();
    this.cam.x += dxPx * this.cam.mpp;
    this.cam.y += dyPx * this.cam.mpp;
    this.clampCamera();
    this.viewChanged();
  }

  zoomBy(factor: number, sx = this.cam.w / 2, sy = this.cam.h / 2): void {
    this.finishFlight();
    this.cam.zoomAt(sx, sy, factor);
    this.clampCamera();
    this.viewChanged();
  }

  private viewChanged(): void {
    this.scene?.onViewChange?.();
    if (this.lastPointer) this.scene?.onHover?.(this.pointerInfo(this.lastPointer.ev));
    this.requestRender();
  }

  private bindInput(): void {
    const c = this.canvas;
    const pinchOf = () => {
      const [a, b] = [...this.touches.values()];
      return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2 - this.rectLeft, my: (a.y + b.y) / 2 - this.rectTop };
    };
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      const r = c.getBoundingClientRect();
      this.rectLeft = r.left;
      this.rectTop = r.top;
      c.setPointerCapture(e.pointerId);
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) {
        // A second finger: pinch to zoom, and never a tap.
        this.finishFlight();
        this.pinch = pinchOf();
        if (this.drag) this.drag.moved = true;
        return;
      }
      if (this.touches.size > 2) return;
      this.drag = { x: e.clientX, y: e.clientY, cx: this.cam.x, cy: this.cam.y, moved: false, button: e.button };
    });
    c.addEventListener('pointermove', (e) => {
      if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.touches.size >= 2) {
        const now = pinchOf();
        this.cam.x -= (now.mx - this.pinch.mx) * this.cam.mpp;
        this.cam.y -= (now.my - this.pinch.my) * this.cam.mpp;
        this.cam.zoomAt(now.mx, now.my, this.pinch.d / now.d);
        this.pinch = now;
        this.clampCamera();
        this.scene?.onViewChange?.();
        this.requestRender(false);
        return;
      }
      let panned = false;
      const d = this.drag;
      if (d) {
        const dx = e.clientX - d.x;
        const dy = e.clientY - d.y;
        // A finger wobbles more than a mouse does.
        if (!d.moved && Math.hypot(dx, dy) > (e.pointerType === 'touch' ? 10 : 5)) {
          d.moved = true;
          this.finishFlight();
          d.cx = this.cam.x + dx * this.cam.mpp;
          d.cy = this.cam.y + dy * this.cam.mpp;
        }
        if (d.moved) {
          this.cam.x = d.cx - dx * this.cam.mpp;
          this.cam.y = d.cy - dy * this.cam.mpp;
          this.clampCamera();
          this.scene?.onViewChange?.();
          panned = true;
        }
      }
      this.lastPointer = this.pointerInfo(e);
      const wantRender = this.scene?.onHover?.(this.lastPointer) !== false;
      // Dragging moves the camera, which redraws the ground anyway; hovering only redraws if the scene cares.
      if (panned || wantRender) this.requestRender(false);
    });
    const lift = (e: PointerEvent) => {
      this.touches.delete(e.pointerId);
      if (!this.pinch) return false;
      if (this.touches.size >= 2) this.pinch = pinchOf();
      else {
        this.pinch = null;
        // Down to one finger: it carries on panning from where it is now, and won't count as a tap.
        const [rest] = [...this.touches.values()];
        this.drag = rest ? { x: rest.x, y: rest.y, cx: this.cam.x, cy: this.cam.y, moved: true, button: 0 } : null;
      }
      return true;
    };
    c.addEventListener('pointerup', (e) => {
      if (lift(e)) return;
      const d = this.drag;
      if (this.touches.size) return;
      this.drag = null;
      if (!d || d.moved) return;
      const p = this.pointerInfo(e);
      // A tap leaves what it touched under the "pointer", so what it would do stays on show.
      if (e.pointerType === 'touch') {
        this.lastPointer = p;
        this.scene?.onHover?.(p);
      }
      if (d.button === 0) this.scene?.onClick?.(p);
      else if (d.button === 2) this.scene?.onContext?.(p);
      this.requestRender();
    });
    c.addEventListener('pointercancel', (e) => {
      lift(e);
      if (!this.touches.size) this.drag = null;
    });
    c.addEventListener('pointerleave', (e) => {
      // A finger "leaves" every time it lifts; keep what it last touched on show.
      if (e.pointerType === 'touch') return;
      this.lastPointer = null;
      if (this.scene?.onHover?.(null) !== false) this.requestRender(false);
    });
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const p = this.pointerInfo(e);
        const k = e.ctrlKey ? 0.01 : e.deltaMode === 1 ? 0.05 : 0.0016;
        this.zoomBy(Math.exp(e.deltaY * k), p.sx, p.sy);
      },
      { passive: false },
    );
  }

  /** The whole region in view. */
  regionView(): View {
    return this.cam.fit(-REGION_HALF, -REGION_HALF, REGION_HALF, REGION_HALF, 40, 1 / 140);
  }

  static readonly MAX_MPP = MAX_MPP;
}

/**
 * Stroke a rectangle [x0, x1] × [y0, y1] clipped to the viewport [0, w] × [0, h].
 * A dashed rectangle spanning millions of pixels at street zoom would otherwise
 * ask the canvas backend to tessellate hundreds of thousands of off-screen dashes.
 */
/** Rectangles (four numbers each, as pulsesOf gives them), with those that overlap merged into one. */
function merged(areas: number[]): [number, number, number, number][] {
  const out: [number, number, number, number][] = [];
  for (let i = 0; i < areas.length; i += 4) {
    let r: [number, number, number, number] = [areas[i], areas[i + 1], areas[i + 2], areas[i + 3]];
    for (let j = 0; j < out.length; ) {
      const o = out[j];
      if (o[0] < r[2] && r[0] < o[2] && o[1] < r[3] && r[1] < o[3]) {
        r = [Math.min(o[0], r[0]), Math.min(o[1], r[1]), Math.max(o[2], r[2]), Math.max(o[3], r[3])];
        out.splice(j, 1);
        j = 0;
      } else {
        j++;
      }
    }
    out.push(r);
  }
  return out;
}

export function strokeClippedRect(
  ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, w: number, h: number, dash?: number[],
): void {
  const pad = Math.max(4, ctx.lineWidth + 2);
  if (x1 < -pad || y1 < -pad || x0 > w + pad || y0 > h + pad) return;
  if (x0 < -pad && y0 < -pad && x1 > w + pad && y1 > h + pad) return;
  if (dash) ctx.setLineDash(dash);
  if (x0 >= -pad && y0 >= -pad && x1 <= w + pad && y1 <= h + pad) {
    ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
  } else {
    const period = dash ? dash.reduce((a, b) => a + b, 0) : 0;
    const clipStart = (a: number, lo: number) => (a >= lo ? a : period > 0 ? a + Math.floor((lo - a) / period) * period : lo);
    ctx.beginPath();
    if (y0 >= -pad && y0 <= h + pad) {
      ctx.moveTo(clipStart(x0, -pad), y0);
      ctx.lineTo(Math.min(x1, w + pad), y0);
    }
    if (y1 >= -pad && y1 <= h + pad) {
      ctx.moveTo(clipStart(x0, -pad), y1);
      ctx.lineTo(Math.min(x1, w + pad), y1);
    }
    if (x0 >= -pad && x0 <= w + pad) {
      ctx.moveTo(x0, clipStart(y0, -pad));
      ctx.lineTo(x0, Math.min(y1, h + pad));
    }
    if (x1 >= -pad && x1 <= w + pad) {
      ctx.moveTo(x1, clipStart(y0, -pad));
      ctx.lineTo(x1, Math.min(y1, h + pad));
    }
    ctx.stroke();
  }
  if (dash) ctx.setLineDash([]);
}
