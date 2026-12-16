// A slippy-map style tile pyramid over the procedural terrain. Level k tiles
// sample the world every 2^k metres; tiles are generated in a worker pool and
// coarser ancestors stand in while finer tiles are still being made.

import TileWorker from '../world/tileWorker?worker';
import { REGION_HALF } from '../core/scale';
import { PLAN_S } from '../world/city';
import type { Camera } from './camera';

const TILE = 128;
const MIN_K = -9;
const MAX_K = 10;
const BASE_LEVELS = [9, 8];
const MAX_CACHE = 900;

interface Entry {
  bmp: ImageBitmap;
  used: number;
  base: boolean;
}

interface Req {
  key: string;
  k: number;
  tx: number;
  ty: number;
  plans: boolean;
  pri: number;
}

const hasPlans = (k: number, plans: boolean) => plans && 2 ** k <= PLAN_S;
const keyOf = (k: number, tx: number, ty: number, plans = false) =>
  hasPlans(k, plans) ? `${k}/${tx}/${ty}/p` : `${k}/${tx}/${ty}`;

export class TileManager {
  private cache = new Map<string, Entry>();
  private queue: Req[] = [];
  private baseQueue: Req[] = [];
  private baseKeys = new Set<string>();
  private inflight = new Set<string>();
  private workers: Worker[] = [];
  private idle: Worker[] = [];
  /** Last world centre each worker rendered, so adjacent tiles stay on the same worker's caches. */
  private workerPos = new Map<Worker, { x: number; y: number }>();
  private frame = 0;
  /** >1 renders coarser (faster, blurrier) tiles. */
  quality = 1;

  private seed: number;
  private onUpdate: () => void;

  constructor(seed: number, onUpdate: () => void) {
    this.seed = seed;
    this.onUpdate = onUpdate;
    const cores = navigator.hardwareConcurrency || 2;
    const n = cores <= 2 ? 1 : Math.min(6, cores - 1);
    for (let i = 0; i < n; i++) {
      const w = new TileWorker();
      w.onmessage = (e: MessageEvent<{ key: string; bmp: ImageBitmap }>) => this.receive(w, e.data.key, e.data.bmp);
      this.workers.push(w);
      this.idle.push(w);
    }
    for (const k of BASE_LEVELS) {
      const span = TILE * 2 ** k;
      const lo = Math.floor(-REGION_HALF / span);
      const hi = Math.floor(REGION_HALF / span);
      for (let ty = lo; ty <= hi; ty++) {
        for (let tx = lo; tx <= hi; tx++) {
          const key = keyOf(k, tx, ty);
          this.baseKeys.add(key);
          this.baseQueue.push({ key, k, tx, ty, plans: false, pri: 0 });
        }
      }
    }
    this.pump();
  }

  get pending(): boolean {
    return this.queue.length > 0 || this.baseQueue.length > 0 || this.inflight.size > 0;
  }

  dispose(): void {
    for (const w of this.workers) w.terminate();
    for (const e of this.cache.values()) e.bmp.close();
    this.cache.clear();
  }

  levelFor(mpp: number, dpr: number): number {
    return Math.max(MIN_K, Math.min(MAX_K, Math.ceil(Math.log2((mpp / dpr) * this.quality))));
  }

  /**
   * Draw visible terrain. `ctx` must be in device-pixel space. Tiles are always drawn larger than they are, so `smooth`
   * 'low' looks all but the same (within a few levels of a colour) as the usual 'medium', and draws a third faster
   * without a GPU.
   */
  draw(ctx: CanvasRenderingContext2D, cam: Camera, dpr: number, smooth: ImageSmoothingQuality = 'medium', plans = false): void {
    this.frame++;
    const k = this.levelFor(cam.mpp, dpr);
    const p = hasPlans(k, plans);
    const span = TILE * 2 ** k;
    const { x0: tx0, x1: tx1, y0: ty0, y1: ty1 } = cam.tiles(span);
    const ctrX = cam.x / span - 0.5;
    const ctrY = cam.y / span - 0.5;
    const wanted: Req[] = [];
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = smooth;
    for (let ty = ty0; ty <= ty1; ty++) {
      const Y0 = Math.round(cam.sy(ty * span) * dpr);
      const Y1 = Math.round(cam.sy((ty + 1) * span) * dpr);
      for (let tx = tx0; tx <= tx1; tx++) {
        const X0 = Math.round(cam.sx(tx * span) * dpr);
        const X1 = Math.round(cam.sx((tx + 1) * span) * dpr);
        const key = keyOf(k, tx, ty, p);
        const e = this.cache.get(key);
        if (e) {
          e.used = this.frame;
          ctx.drawImage(e.bmp, X0, Y0, X1 - X0, Y1 - Y0);
          continue;
        }
        if (!this.inflight.has(key)) wanted.push({ key, k, tx, ty, plans: p, pri: (tx - ctrX) ** 2 + (ty - ctrY) ** 2 });
        this.drawFallback(ctx, k, tx, ty, X0, Y0, X1 - X0, Y1 - Y0, p);
      }
    }
    wanted.sort((a, b) => a.pri - b.pri);
    this.queue = wanted;
    this.pump();
  }

  private drawFallback(ctx: CanvasRenderingContext2D, k: number, tx: number, ty: number, X: number, Y: number, W: number, H: number, plans: boolean): void {
    for (let j = 1; k + j <= MAX_K; j++) {
      const ptx = tx >> j;
      const pty = ty >> j;
      const e = this.cache.get(keyOf(k + j, ptx, pty, plans));
      if (!e) continue;
      e.used = this.frame;
      const sub = TILE / (1 << j);
      ctx.drawImage(e.bmp, (tx - ptx * (1 << j)) * sub, (ty - pty * (1 << j)) * sub, sub, sub, X, Y, W, H);
      return;
    }
  }

  private pump(): void {
    while (this.idle.length) {
      // Visible viewport tiles first; pre-rendered regional base tiles fill in while idle.
      const req = this.queue.shift() ?? this.baseQueue.shift();
      if (!req) return;
      if (this.cache.has(req.key) || this.inflight.has(req.key)) continue;
      const span = TILE * 2 ** req.k;
      const cx = (req.tx + 0.5) * span;
      const cy = (req.ty + 0.5) * span;
      let bestIdx = this.idle.length - 1;
      let bestDist = Infinity;
      for (let i = 0; i < this.idle.length; i++) {
        const pos = this.workerPos.get(this.idle[i]);
        if (!pos) continue;
        const d = (pos.x - cx) * (pos.x - cx) + (pos.y - cy) * (pos.y - cy);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        }
      }
      const w = this.idle.splice(bestIdx, 1)[0];
      this.workerPos.set(w, { x: cx, y: cy });
      this.inflight.add(req.key);
      w.postMessage({ key: req.key, x0: req.tx * span, y0: req.ty * span, s: 2 ** req.k, size: TILE, seed: this.seed, plans: req.plans });
    }
  }

  private receive(w: Worker, key: string, bmp: ImageBitmap): void {
    this.idle.push(w);
    this.inflight.delete(key);
    this.cache.set(key, { bmp, used: this.frame, base: this.baseKeys.has(key) });
    this.evict();
    this.pump();
    this.onUpdate();
  }

  private evict(): void {
    if (this.cache.size <= MAX_CACHE) return;
    const victims = [...this.cache.entries()].filter(([, e]) => !e.base).sort((a, b) => a[1].used - b[1].used);
    for (const [key, e] of victims.slice(0, this.cache.size - Math.floor(MAX_CACHE * 0.85))) {
      e.bmp.close();
      this.cache.delete(key);
    }
  }
}
