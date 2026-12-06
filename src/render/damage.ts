// Damaged buildings drawn over the map tiles: rubble where they've collapsed,
// holes where walls are breached. Shared by battles and the city view, so the
// damage looks the same wherever you see it.

import { touchesRect, type CityState } from '../battle/structures';
import { buildingsInRect, type Building } from '../world/city';
import type { Camera } from './camera';

interface P {
  x: number;
  y: number;
}

/** Visible buildings are looked up per tile of this many metres, so panning doesn't redo the search every frame. */
const QUANT = 128;

export class DamageLayer {
  private city: CityState | null = null;
  private holeCache = new Map<string, { n: number; holes: P[] }>();
  private shareCache = new Map<string, number>();
  private foundCache: { key: string; list: Building[] } | null = null;
  private rubble: CanvasPattern | null = null;

  /** Draw `city` as it stood after its first `upto` structural hits. */
  draw(ctx: CanvasRenderingContext2D, cam: Camera, city: CityState, upto = city.hits.length): void {
    if (city !== this.city) {
      this.city = city;
      this.holeCache.clear();
      this.shareCache.clear();
      this.foundCache = null;
    }
    if (!upto) return;
    const x0 = cam.wx(0);
    const x1 = cam.wx(cam.w);
    const y0 = cam.wy(0);
    const y1 = cam.wy(cam.h);
    if (cam.mpp > 4) {
      // Zoomed out, buildings are a few pixels: wash big blast zones in rubble instead.
      for (let i = 0; i < upto; i++) {
        const h = city.hits[i];
        if (h.r < 150 || h.x + h.r < x0 || h.x - h.r > x1 || h.y + h.r < y0 || h.y - h.r > y1) continue;
        const f = this.rubbleShare(city, i, upto);
        if (f < 0.05) continue;
        ctx.globalAlpha = 0.6 * f;
        ctx.fillStyle = '#5d554c';
        ctx.beginPath();
        if (h.square) ctx.rect(cam.sx(h.x - h.r), cam.sy(h.y - h.r), (2 * h.r) / cam.mpp, (2 * h.r) / cam.mpp);
        else ctx.arc(cam.sx(h.x), cam.sy(h.y), h.r / cam.mpp, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      return;
    }
    const px = 1 / cam.mpp;
    for (const bd of this.damaged(city, upto, x0, y0, x1, y1)) {
      const sx = cam.sx(bd.x0);
      const sy = cam.sy(bd.y0);
      if (city.collapsed(bd, upto)) {
        ctx.fillStyle = px < 0.5 ? '#5d554c' : (this.rubblePattern(ctx, cam) ?? '#5d554c');
        ctx.fillRect(sx - px, sy - px, (bd.x1 - bd.x0 + 2) * px, (bd.y1 - bd.y0 + 2) * px);
        continue;
      }
      if (px < 1.2) continue;
      ctx.fillStyle = '#1e1a17';
      for (const c of this.holes(city, bd, upto)) ctx.fillRect(cam.sx(c.x), cam.sy(c.y), px, px);
    }
  }

  /** Buildings in (roughly) this rectangle touched by any of the first `upto` hits. */
  private damaged(city: CityState, upto: number, x0: number, y0: number, x1: number, y1: number): Building[] {
    const q = [Math.floor(x0 / QUANT), Math.floor(y0 / QUANT), Math.floor(x1 / QUANT) + 1, Math.floor(y1 / QUANT) + 1];
    const key = `${upto}:${q.join(',')}`;
    if (this.foundCache?.key === key) return this.foundCache.list;
    const [qx0, qy0, qx1, qy1] = q.map((v) => v * QUANT);
    const found = new Map<string, Building>();
    for (let i = 0; i < upto && found.size < 6000; i++) {
      const h = city.hits[i];
      const hx0 = Math.max(qx0, h.x - h.r);
      const hx1 = Math.min(qx1, h.x + h.r);
      const hy0 = Math.max(qy0, h.y - h.r);
      const hy1 = Math.min(qy1, h.y + h.r);
      if (hx0 > hx1 || hy0 > hy1) continue;
      for (const bd of buildingsInRect(hx0, hy0, hx1, hy1, city.seed, 6000)) if (touchesRect(h, bd)) found.set(bd.id, bd);
    }
    this.foundCache = { key, list: [...found.values()] };
    return this.foundCache.list;
  }

  /** Roughly what share of the buildings under hit i have collapsed (sampled, cached). */
  private rubbleShare(city: CityState, i: number, upto: number): number {
    const key = `${i}:${upto}`;
    const cached = this.shareCache.get(key);
    if (cached !== undefined) return cached;
    const h = city.hits[i];
    let n = 0;
    let fell = 0;
    for (let k = 0; k < 40; k++) {
      // Deterministic spread of sample points over the zone.
      const a = (k * 2.399963) % (Math.PI * 2);
      const r = h.r * Math.sqrt((k + 0.5) / 40) * (h.square ? 1.2 : 1);
      const bx = Math.floor((h.x + Math.cos(a) * r) / 100);
      const by = Math.floor((h.y + Math.sin(a) * r) / 100);
      for (const bd of buildingsInRect(bx * 100, by * 100, bx * 100 + 99, by * 100 + 99, city.seed)) {
        if (!touchesRect(h, bd)) continue;
        n++;
        if (city.collapsed(bd, upto)) fell++;
      }
    }
    const share = n ? fell / n : 0;
    this.shareCache.set(key, share);
    return share;
  }

  private holes(city: CityState, bd: Building, upto: number): P[] {
    const cached = this.holeCache.get(bd.id);
    if (cached && cached.n === upto) return cached.holes;
    const holes: P[] = [];
    const check = (x: number, y: number) => {
      if (city.wallBroken(bd, x, y, upto)) holes.push({ x, y });
    };
    for (let x = bd.x0; x < bd.x1; x++) {
      check(x, bd.y0);
      check(x, bd.y1 - 1);
    }
    for (let y = bd.y0 + 1; y < bd.y1 - 1; y++) {
      check(bd.x0, y);
      check(bd.x1 - 1, y);
    }
    this.holeCache.set(bd.id, { n: upto, holes });
    return holes;
  }

  private rubblePattern(ctx: CanvasRenderingContext2D, cam: Camera): CanvasPattern | null {
    if (!this.rubble) {
      const c = document.createElement('canvas');
      c.width = c.height = 64;
      const g = c.getContext('2d')!;
      g.fillStyle = '#5a524a';
      g.fillRect(0, 0, 64, 64);
      let seed = 7;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      for (let i = 0; i < 90; i++) {
        g.fillStyle = rnd() < 0.5 ? '#3d3833' : '#7a736b';
        const w = 2 + rnd() * 7;
        g.fillRect(rnd() * 64, rnd() * 64, w, w * (0.4 + rnd()));
      }
      this.rubble = ctx.createPattern(c, 'repeat');
    }
    // Anchor the texture to the ground (64 px = 8 m) so it doesn't swim when panning.
    const k = 8 / 64 / cam.mpp;
    this.rubble?.setTransform(new DOMMatrix([k, 0, 0, k, cam.sx(0), cam.sy(0)]));
    return this.rubble;
  }
}
