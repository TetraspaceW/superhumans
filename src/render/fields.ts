// The ground Shakers have changed, drawn onto the map: floodwater over the
// streets, crags of stone casting shadows, fissures, fire on blackened ground,
// storm cloud, wind, mist and glare. Shapes come from the same functions the
// rules collide with (battle/fields.ts), so a crag on screen is a crag you can't
// walk through. Fresh fields spread out from where the Shake landed.

import { FIELD_INFO, cragRects, forkRadius, outline, riftCracks, type Field } from '../battle/fields';
import type { CityState } from '../battle/structures';
import { hash2 } from '../core/rng';
import { BLOCK, buildingsInRect } from '../world/city';
import type { Camera } from './camera';
import { strings } from '../i18n';

/** Texture size, in texels. */
const TEX = 128;
/** From this many pixels per block, floodwater is drawn around buildings rather than over them. */
const ROOFS_PX = 12;

type Tex = 'ripple' | 'reeds' | 'ash' | 'rain' | 'broken' | 'stone';

interface Ring {
  path: Path2D;
  cx: number;
  cy: number;
  /** Radius in pixels. */
  R: number;
}

export interface FieldDrawOpts {
  /** Only the first this many fields (during playback). */
  upto?: number;
  /** How far each field has spread, 0 → 1 (fresh ones grow). */
  grow?: (f: Field) => number;
}

/** Do any of these fields move by themselves (fire flickers, water ripples, storms flash) within `cam` (if given)? */
export const fieldsMove = (fields: readonly Field[], cam?: Camera): boolean =>
  fields.some((f) => {
    if (f.ended || f.kind === 'crags' || f.kind === 'rift') return false;
    if (!cam) return true;
    const R = (f.r + 1) / cam.mpp;
    if (R < 0.5) return false;
    const cx = cam.sx(f.x + 0.5);
    const cy = cam.sy(f.y + 0.5);
    return cx + R >= 0 && cy + R >= 0 && cx - R <= cam.w && cy - R <= cam.h;
  });

export class FieldLayer {
  private patterns = new Map<Tex, CanvasPattern>();

  draw(ctx: CanvasRenderingContext2D, cam: Camera, city: CityState, now: number, opts: FieldDrawOpts = {}): void {
    const n = Math.min(city.fields.length, opts.upto ?? city.fields.length);
    for (let i = 0; i < n; i++) {
      const f = city.fields[i];
      if (f.ended && f.kind !== 'fire') continue;
      const R = (f.r + 1) / cam.mpp;
      const cx = cam.sx(f.x + 0.5);
      const cy = cam.sy(f.y + 0.5);
      if (cx + R < 0 || cy + R < 0 || cx - R > cam.w || cy - R > cam.h || R < 0.5) continue;
      const grow = opts.grow?.(f) ?? 1;
      if (grow <= 0) continue;
      const ring: Ring = { path: this.edge(f, cam, grow), cx, cy, R: R * grow };
      ctx.save();
      ctx.globalAlpha = 1 - 0.7 * (f.fade ?? 0);
      const t = now / 1000 + hash2(f.seed, 9, 1) * 100;
      if (f.ended) this.scorched(ctx, cam, ring);
      else this[f.kind](ctx, cam, f, ring, t, grow, city);
      ctx.restore();
    }
  }

  private edge(f: Field, cam: Camera, grow: number): Path2D {
    const path = new Path2D();
    // Quantize vertex count to powers of two so static outlines stay cached across zoom levels.
    const want = (f.r / cam.mpp) / 6;
    const steps = want <= 64 ? 64 : want <= 128 ? 128 : 256;
    const pts = outline(f, steps, grow);
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (i) path.lineTo(cam.sx(p.x), cam.sy(p.y));
      else path.moveTo(cam.sx(p.x), cam.sy(p.y));
    }
    path.closePath();
    return path;
  }

  // ------------------------------------------------------------ kinds

  private flood(ctx: CanvasRenderingContext2D, cam: Camera, f: Field, ring: Ring, t: number, _grow: number, city: CityState): void {
    ctx.clip(ring.path);
    // Deeper toward the middle. Roofs show through where the water has risen round the buildings.
    const deep = ctx.createRadialGradient(ring.cx, ring.cy, 0, ring.cx, ring.cy, ring.R * 1.1);
    deep.addColorStop(0, 'rgba(18,62,118,0.62)');
    deep.addColorStop(1, 'rgba(48,110,164,0.48)');
    ctx.fillStyle = deep;
    ctx.fill(ring.path);
    const streets = this.aroundBuildings(cam, f, city);
    ctx.fillStyle = 'rgba(30,86,140,0.38)';
    ctx.fill(streets, 'evenodd');
    ctx.fillStyle = this.pattern(ctx, cam, 'ripple', t * 9, t * 4);
    ctx.fill(streets, 'evenodd');
    // Foam along the waterline.
    ctx.strokeStyle = 'rgba(214,236,248,0.6)';
    ctx.lineWidth = Math.max(1.5, 0.8 / cam.mpp);
    ctx.stroke(ring.path);
  }

  private marsh(ctx: CanvasRenderingContext2D, cam: Camera, f: Field, ring: Ring, t: number, _grow: number, city: CityState): void {
    ctx.clip(ring.path);
    ctx.fillStyle = 'rgba(46,74,58,0.5)';
    ctx.fill(ring.path);
    const ground = this.aroundBuildings(cam, f, city);
    ctx.fillStyle = 'rgba(52,84,64,0.35)';
    ctx.fill(ground, 'evenodd');
    ctx.fillStyle = this.pattern(ctx, cam, 'reeds');
    ctx.fill(ground, 'evenodd');
    // Banks of mist drifting across.
    this.blobs(ctx, f, ring, 14, 0.35, 0.6, (i) => {
      const a = hash2(f.seed, i, 41) * Math.PI * 2 + t * 0.05;
      return { dx: Math.cos(a) * 0.5 + Math.sin(t * 0.13 + i) * 0.08, dy: Math.sin(a) * 0.5, alpha: 0.2 + 0.08 * Math.sin(t * 0.4 + i), color: '220,232,228' };
    });
  }

  private fire(ctx: CanvasRenderingContext2D, cam: Camera, f: Field, ring: Ring, t: number): void {
    ctx.clip(ring.path);
    ctx.fillStyle = 'rgba(28,18,12,0.72)';
    ctx.fill(ring.path);
    ctx.fillStyle = this.pattern(ctx, cam, 'ash');
    ctx.fill(ring.path);
    ctx.globalCompositeOperation = 'lighter';
    // Patches of flame that flare and die down.
    this.blobs(ctx, f, ring, 26, 0.12, 0.28, (i) => {
      const flick = 0.55 + 0.25 * Math.sin(t * (5 + (i % 4)) + i * 1.7) + 0.2 * Math.sin(t * 13.1 + i);
      return { dx: (hash2(f.seed, i, 51) - 0.5) * 1.6, dy: (hash2(f.seed, i, 52) - 0.5) * 1.6, alpha: 0.5 * flick, color: i % 3 ? '255,110,30' : '255,190,70', scale: 0.85 + 0.25 * flick };
    });
    ctx.globalCompositeOperation = 'source-over';
    // Smoke drifting off downwind.
    this.blobs(ctx, f, ring, 8, 0.25, 0.45, (i) => ({
      dx: (hash2(f.seed, i, 61) - 0.5) * 1.4 + ((t * 0.04 + i * 0.13) % 0.6),
      dy: (hash2(f.seed, i, 62) - 0.5) * 1.4 - ((t * 0.03 + i * 0.11) % 0.5),
      alpha: 0.22, color: '40,36,34',
    }));
    ctx.strokeStyle = `rgba(255,140,50,${0.55 + 0.2 * Math.sin(t * 7)})`;
    ctx.lineWidth = Math.max(1.5, 0.6 / cam.mpp);
    ctx.stroke(ring.path);
  }

  private scorched(ctx: CanvasRenderingContext2D, cam: Camera, ring: Ring): void {
    ctx.clip(ring.path);
    ctx.fillStyle = 'rgba(24,18,14,0.55)';
    ctx.fill(ring.path);
    ctx.fillStyle = this.pattern(ctx, cam, 'ash');
    ctx.fill(ring.path);
  }

  private storm(ctx: CanvasRenderingContext2D, cam: Camera, f: Field, ring: Ring, t: number): void {
    // The cloud's shadow, darkest in the middle.
    const shade = ctx.createRadialGradient(ring.cx, ring.cy, 0, ring.cx, ring.cy, ring.R * 1.05);
    shade.addColorStop(0, 'rgba(16,10,34,0.62)');
    shade.addColorStop(1, 'rgba(30,22,52,0.32)');
    ctx.clip(ring.path);
    ctx.fillStyle = shade;
    ctx.fill(ring.path);
    ctx.fillStyle = this.pattern(ctx, cam, 'rain', -t * 40, t * 140);
    ctx.fill(ring.path);
    // Lightning: a strike somewhere under the cloud every second or so.
    const period = 1.1;
    const k = Math.floor(t / period);
    const age = t / period - k;
    if (age < 0.22) {
      const a = hash2(f.seed, k, 71) * Math.PI * 2;
      const d = Math.sqrt(hash2(f.seed, k, 72)) * 0.75;
      const x = ring.cx + Math.cos(a) * d * ring.R;
      const y = ring.cy + Math.sin(a) * d * ring.R;
      const glow = 1 - age / 0.22;
      ctx.globalCompositeOperation = 'lighter';
      ctx.fillStyle = `rgba(150,120,255,${0.12 * glow})`;
      ctx.fill(ring.path);
      const r = Math.max(20, ring.R * 0.3);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(255,255,255,${0.9 * glow})`);
      g.addColorStop(0.3, `rgba(190,160,255,${0.55 * glow})`);
      g.addColorStop(1, 'rgba(190,160,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
      ctx.strokeStyle = `rgba(255,255,255,${glow})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      let px = x;
      let py = y;
      ctx.moveTo(px, py);
      for (let i = 0; i < 7; i++) {
        px += (hash2(k, i, f.seed) - 0.5) * r * 0.5;
        py -= r * 0.12;
        ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.globalCompositeOperation = 'source-over';
    }
  }

  private gale(ctx: CanvasRenderingContext2D, cam: Camera, f: Field, ring: Ring, t: number): void {
    ctx.clip(ring.path);
    ctx.fillStyle = 'rgba(166,214,150,0.12)';
    ctx.fill(ring.path);
    // Streaks of wind and debris wheeling out from the eye, batched into two paths.
    ctx.lineCap = 'round';
    const wind = new Path2D();
    const debris = new Path2D();
    for (let i = 0; i < 70; i++) {
      const rad = (0.08 + 0.95 * Math.sqrt(hash2(f.seed, i, 81))) * ring.R;
      const spin = (1.6 / (0.3 + rad / ring.R)) * 0.35;
      const a = hash2(f.seed, i, 82) * Math.PI * 2 + t * spin;
      const len = 0.25 + 0.3 * hash2(f.seed, i, 83);
      const p = i % 5 ? wind : debris;
      p.moveTo(ring.cx + Math.cos(a) * rad, ring.cy + Math.sin(a) * rad);
      p.arc(ring.cx, ring.cy, rad, a, a + len);
    }
    ctx.strokeStyle = 'rgba(226,246,214,0.42)';
    ctx.lineWidth = 1.4;
    ctx.stroke(wind);
    ctx.strokeStyle = 'rgba(120,104,80,0.6)';
    ctx.lineWidth = 2.4;
    ctx.stroke(debris);
    ctx.strokeStyle = 'rgba(200,240,190,0.45)';
    ctx.lineWidth = Math.max(1, 0.5 / cam.mpp);
    ctx.setLineDash([10, 8]);
    ctx.lineDashOffset = -t * 30;
    ctx.stroke(ring.path);
    ctx.setLineDash([]);
  }

  private glare(ctx: CanvasRenderingContext2D, _cam: Camera, f: Field, ring: Ring, t: number): void {
    ctx.clip(ring.path);
    ctx.globalCompositeOperation = 'lighter';
    const pulse = 0.85 + 0.15 * Math.sin(t * 2.2);
    const g = ctx.createRadialGradient(ring.cx, ring.cy, 0, ring.cx, ring.cy, ring.R);
    g.addColorStop(0, `rgba(255,250,225,${0.5 * pulse})`);
    g.addColorStop(0.6, `rgba(255,228,150,${0.22 * pulse})`);
    g.addColorStop(1, `rgba(255,210,120,${0.12 * pulse})`);
    ctx.fillStyle = g;
    ctx.fill(ring.path);
    // Slow-turning rays, batched into one path.
    ctx.fillStyle = `rgba(255,244,200,${0.07 * pulse})`;
    const rays = 10;
    const spin = t * 0.15 + hash2(f.seed, 1, 91) * 6;
    ctx.beginPath();
    for (let i = 0; i < rays; i++) {
      const a = spin + (i / rays) * Math.PI * 2;
      ctx.moveTo(ring.cx, ring.cy);
      ctx.arc(ring.cx, ring.cy, ring.R * 1.5, a, a + 0.12);
      ctx.closePath();
    }
    ctx.fill();
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = `rgba(255,236,170,${0.6 * pulse})`;
    ctx.lineWidth = 2;
    ctx.stroke(ring.path);
  }

  private crags(ctx: CanvasRenderingContext2D, cam: Camera, f: Field, ring: Ring, _t: number, grow: number): void {
    // Heaved-up ground between the rocks.
    ctx.save();
    ctx.clip(ring.path);
    ctx.fillStyle = 'rgba(112,100,84,0.34)';
    ctx.fill(ring.path);
    ctx.fillStyle = this.pattern(ctx, cam, 'broken');
    ctx.fill(ring.path);
    ctx.restore();
    const px = 1 / cam.mpp;
    const rocks = cragRects(f);
    const x0 = cam.wx(0) - 1;
    const x1 = cam.wx(cam.w) + 1;
    const y0 = cam.wy(0) - 1;
    const y1 = cam.wy(cam.h) + 1;
    const lit = rocks.filter((c) => c.x1 > x0 && c.x0 < x1 && c.y1 > y0 && c.y0 < y1);
    // Each crag rises once the spreading edge reaches it.
    const rise = (c: (typeof rocks)[number]) => {
      if (grow >= 1) return 1;
      const d = Math.max(Math.abs((c.x0 + c.x1) / 2 - f.x - 0.5), Math.abs((c.y0 + c.y1) / 2 - f.y - 0.5)) / (f.r + 1);
      return Math.max(0, Math.min(1, (grow - d) * 4));
    };
    // Shadows first, all together, so they fall across the ground and not over other rocks.
    ctx.fillStyle = 'rgba(8,6,4,0.42)';
    for (const c of lit) {
      const k = rise(c);
      if (!k) continue;
      const w = (c.x1 - c.x0) * px;
      // Taller crags (the paler ones) cast longer shadows.
      const off = Math.max(1.5, w * (0.18 + 0.3 * c.tone)) * k;
      ctx.fillRect(cam.sx(c.x0) + off, cam.sy(c.y0) + off, w, (c.y1 - c.y0) * px);
    }
    let stonePat: CanvasPattern | null = null;
    for (const c of lit) {
      const k = rise(c);
      if (!k) continue;
      const w = (c.x1 - c.x0) * px;
      const h = (c.y1 - c.y0) * px;
      const sx = cam.sx(c.x0);
      const sy = cam.sy(c.y0);
      const tone = 0.82 + 0.3 * c.tone;
      ctx.globalAlpha = (1 - 0.7 * (f.fade ?? 0)) * Math.min(1, k * 1.5);
      ctx.fillStyle = `rgb(${(128 * tone) | 0},${(122 * tone) | 0},${(112 * tone) | 0})`;
      ctx.fillRect(sx, sy, w, h);
      if (w >= 4) {
        // Lit from the top left: a bright face on two sides, a dark one on the others.
        const bev = Math.max(1, Math.min(w, h) * 0.18);
        ctx.fillStyle = 'rgba(255,248,232,0.28)';
        ctx.fillRect(sx, sy, w, bev);
        ctx.fillRect(sx, sy, bev, h);
        ctx.fillStyle = 'rgba(20,16,12,0.35)';
        ctx.fillRect(sx, sy + h - bev, w, bev);
        ctx.fillRect(sx + w - bev, sy, bev, h);
        if (w >= 10) {
          stonePat ??= this.pattern(ctx, cam, 'stone');
          ctx.fillStyle = stonePat;
          ctx.fillRect(sx + bev, sy + bev, w - 2 * bev, h - 2 * bev);
        }
      }
    }
  }

  private rift(ctx: CanvasRenderingContext2D, cam: Camera, f: Field, ring: Ring, _t: number, grow: number): void {
    ctx.save();
    ctx.clip(ring.path);
    ctx.fillStyle = 'rgba(106,78,50,0.36)';
    ctx.fill(ring.path);
    ctx.fillStyle = this.pattern(ctx, cam, 'broken');
    ctx.fill(ring.path);
    ctx.restore();
    // The fissures tear outward from where the Shake landed.
    const { cracks, half } = riftCracks(f);
    const w = Math.max(1.5, (2 * half) / cam.mpp);
    const path = new Path2D();
    const pits = new Path2D();
    for (const c of cracks) {
      const n = c.pts.length - 1;
      // Branches tear open after the fissure they split from.
      const upto = grow >= 1 ? n : Math.min(n, Math.max(0, (c.fork ? grow * 1.25 - 0.6 : grow * 1.25) * n));
      if (c.fork && upto > 0) {
        const p = c.pts[0];
        const r = forkRadius(half) / cam.mpp;
        pits.moveTo(cam.sx(p.x) + r, cam.sy(p.y));
        pits.arc(cam.sx(p.x), cam.sy(p.y), r, 0, Math.PI * 2);
      }
      path.moveTo(cam.sx(c.pts[0].x), cam.sy(c.pts[0].y));
      for (let i = 1; i <= Math.ceil(upto); i++) {
        const k = Math.min(1, upto - (i - 1));
        const a = c.pts[i - 1];
        const b = c.pts[i];
        path.lineTo(cam.sx(a.x + (b.x - a.x) * k), cam.sy(a.y + (b.y - a.y) * k));
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // Broken lips, then the depths, then a glint of something hot far down.
    const lip = Math.max(2, w * 0.35);
    ctx.strokeStyle = 'rgba(176,138,96,0.75)';
    ctx.lineWidth = w + lip;
    ctx.stroke(path);
    ctx.lineWidth = lip;
    ctx.stroke(pits);
    ctx.fillStyle = ctx.strokeStyle = '#120b07';
    ctx.lineWidth = w;
    ctx.stroke(path);
    ctx.fill(pits);
    if (w >= 6) {
      ctx.strokeStyle = 'rgba(150,60,20,0.35)';
      ctx.lineWidth = w * 0.25;
      ctx.stroke(path);
    }
  }

  // ------------------------------------------------------------ helpers

  /** The whole field's square, less the footprints of standing buildings (fill even-odd). */
  private aroundBuildings(cam: Camera, f: Field, city: CityState): Path2D {
    const path = new Path2D();
    const x0 = Math.max(cam.wx(-2), f.x - f.r);
    const y0 = Math.max(cam.wy(-2), f.y - f.r);
    const x1 = Math.min(cam.wx(cam.w + 2), f.x + f.r + 1);
    const y1 = Math.min(cam.wy(cam.h + 2), f.y + f.r + 1);
    if (x1 <= x0 || y1 <= y0) return path;
    path.rect(cam.sx(x0), cam.sy(y0), (x1 - x0) / cam.mpp, (y1 - y0) / cam.mpp);
    if (BLOCK / cam.mpp < ROOFS_PX) return path;
    for (const b of buildingsInRect(x0, y0, x1, y1, city.seed, 4_000)) {
      if (city.collapsed(b)) continue;
      path.rect(cam.sx(b.x0), cam.sy(b.y0), (b.x1 - b.x0) / cam.mpp, (b.y1 - b.y0) / cam.mpp);
    }
    return path;
  }

  /** Soft round blobs placed around the field (mist, flames, smoke), drawn from cached radial sprites. */
  private blobs(
    ctx: CanvasRenderingContext2D, f: Field, ring: Ring, n: number, rMin: number, rMax: number,
    at: (i: number) => { dx: number; dy: number; alpha: number; color: string; scale?: number },
  ): void {
    const prevAlpha = ctx.globalAlpha;
    for (let i = 0; i < n; i++) {
      const b = at(i);
      const r = ring.R * (rMin + (rMax - rMin) * hash2(f.seed, i, 31)) * (b.scale ?? 1);
      if (r < 1 || b.alpha <= 0) continue;
      const x = ring.cx + b.dx * ring.R;
      const y = ring.cy + b.dy * ring.R;
      ctx.globalAlpha = prevAlpha * b.alpha;
      ctx.drawImage(blobSprite(b.color), x - r, y - r, 2 * r, 2 * r);
    }
    ctx.globalAlpha = prevAlpha;
  }

  /**
   * A texture anchored to the ground. Each texel covers a power-of-two number
   * of metres, a couple of pixels across, so it reads as surface at any zoom.
   * (dx, dy) slides it along, in texels, for moving water and rain.
   */
  private pattern(ctx: CanvasRenderingContext2D, cam: Camera, kind: Tex, dx = 0, dy = 0): CanvasPattern {
    let p = this.patterns.get(kind);
    if (!p) {
      p = ctx.createPattern(texture(kind), 'repeat')!;
      this.patterns.set(kind, p);
    }
    const t = Math.max(1 / 16, 2 * Math.pow(2, Math.ceil(Math.log2(cam.mpp))));
    const period = TEX * t;
    const k = t / cam.mpp;
    const ox = (((dx % TEX) + TEX) % TEX) * k;
    const oy = (((dy % TEX) + TEX) % TEX) * k;
    p.setTransform(new DOMMatrix([k, 0, 0, k, cam.sx(Math.floor(cam.x / period) * period) + ox, cam.sy(Math.floor(cam.y / period) * period) + oy]));
    return p;
  }
}

const textures = new Map<Tex, HTMLCanvasElement>();
const blobSprites = new Map<string, HTMLCanvasElement>();

/** Cached 64×64 radial glow sprite for `color` ("r,g,b"), drawn with globalAlpha instead of per-frame gradients. */
function blobSprite(color: string): HTMLCanvasElement {
  let c = blobSprites.get(color);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, `rgba(${color},1)`);
  grad.addColorStop(1, `rgba(${color},0)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  blobSprites.set(color, c);
  return c;
}

/** Small wrapping textures, drawn once. */
function texture(kind: Tex): HTMLCanvasElement {
  const cached = textures.get(kind);
  if (cached) return cached;
  const c = document.createElement('canvas');
  c.width = c.height = TEX;
  const g = c.getContext('2d')!;
  let seed = 9_973 + kind.length * 131;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // Draw at all four wrap offsets so the texture tiles without seams.
  const wrap = (f: (ox: number, oy: number) => void) => {
    for (const ox of [0, -TEX]) for (const oy of [0, -TEX]) f(ox, oy);
  };
  switch (kind) {
    case 'ripple':
      g.lineCap = 'round';
      for (let i = 0; i < 70; i++) {
        const x = rnd() * TEX;
        const y = rnd() * TEX;
        const w = 3 + 8 * rnd();
        g.strokeStyle = `rgba(200,228,250,${(0.18 + 0.3 * rnd()).toFixed(2)})`;
        g.lineWidth = 0.8 + rnd() * 0.6;
        wrap((ox, oy) => {
          g.beginPath();
          g.moveTo(x + ox, y + oy);
          g.quadraticCurveTo(x + ox + w / 2, y + oy - 1.2, x + ox + w, y + oy);
          g.stroke();
        });
      }
      break;
    case 'reeds':
      for (let i = 0; i < 160; i++) {
        const x = rnd() * TEX;
        const y = rnd() * TEX;
        const wet = rnd() < 0.3;
        g.fillStyle = wet ? 'rgba(120,150,150,0.28)' : `rgba(${20 + 30 * rnd()},${50 + 30 * rnd()},${28},0.55)`;
        const w = wet ? 3 + 5 * rnd() : 0.8;
        const h = wet ? 1.5 + 2 * rnd() : 2 + 3 * rnd();
        wrap((ox, oy) => g.fillRect(x + ox, y + oy, w, h));
      }
      break;
    case 'ash':
      for (let i = 0; i < 700; i++) {
        const x = rnd() * TEX;
        const y = rnd() * TEX;
        const s = 0.6 + 1.6 * rnd() ** 3;
        g.fillStyle = rnd() < 0.55 ? 'rgba(0,0,0,0.45)' : `rgba(${110 + 40 * rnd()},${100 + 30 * rnd()},${92},0.35)`;
        wrap((ox, oy) => g.fillRect(x + ox, y + oy, s, s));
      }
      break;
    case 'rain':
      g.lineCap = 'round';
      for (let i = 0; i < 90; i++) {
        const x = rnd() * TEX;
        const y = rnd() * TEX;
        const l = 5 + 7 * rnd();
        g.strokeStyle = `rgba(200,206,255,${(0.2 + 0.25 * rnd()).toFixed(2)})`;
        g.lineWidth = 0.8;
        wrap((ox, oy) => {
          g.beginPath();
          g.moveTo(x + ox, y + oy);
          g.lineTo(x + ox - l * 0.3, y + oy + l);
          g.stroke();
        });
      }
      break;
    case 'broken':
      for (let i = 0; i < 46; i++) {
        let x = rnd() * TEX;
        let y = rnd() * TEX;
        let a = rnd() * Math.PI * 2;
        const pts: [number, number][] = [[x, y]];
        for (let j = 0; j < 4; j++) {
          a += (rnd() - 0.5) * 1.4;
          x += Math.cos(a) * (3 + 6 * rnd());
          y += Math.sin(a) * (3 + 6 * rnd());
          pts.push([x, y]);
        }
        g.strokeStyle = 'rgba(30,20,12,0.5)';
        g.lineWidth = 0.9;
        wrap((ox, oy) => {
          g.beginPath();
          pts.forEach(([px, py], k) => (k ? g.lineTo(px + ox, py + oy) : g.moveTo(px + ox, py + oy)));
          g.stroke();
        });
      }
      for (let i = 0; i < 120; i++) {
        const x = rnd() * TEX;
        const y = rnd() * TEX;
        g.fillStyle = 'rgba(210,180,140,0.28)';
        wrap((ox, oy) => g.fillRect(x + ox, y + oy, 1.4, 1.4));
      }
      break;
    case 'stone':
      for (let i = 0; i < 500; i++) {
        const x = rnd() * TEX;
        const y = rnd() * TEX;
        const s = 0.8 + 2.2 * rnd() ** 2;
        g.fillStyle = rnd() < 0.5 ? 'rgba(255,250,240,0.16)' : 'rgba(0,0,0,0.18)';
        wrap((ox, oy) => g.fillRect(x + ox, y + oy, s, s));
      }
      break;
  }
  textures.set(kind, c);
  return c;
}

/** One line naming a field and its rules, for tooltips. */
export function fieldTip(f: Field, turn: number): string {
  const info = FIELD_INFO[f.kind];
  return strings.hud.field(info.rules, f.until !== undefined ? f.until - turn : null);
}
