// Damaged buildings drawn over the map tiles: heaps of rubble where they've
// collapsed, holes where walls are breached, debris strewn over the ground of
// every block that came down, and gaps torn in trees, hedges and fences.
// Shared by battles and the city view, so the damage looks the same wherever
// you see it. The damage is tallied per city block, so once buildings are too
// small to make out a flattened district is still drawn as a ruin, block by
// block, rather than vanishing into the map.

import { covers, type CityState, type StructHit } from '../battle/structures';
import { hash2 } from '../core/rng';
import {
  BLOCK, COVER_HP, Part, RIVER_HALF_WIDTH, SEA_LEVEL, Zone, blockZone, buildingsInBlock, elevation, isWater, onRing, riverValue, streetHalfWidth,
  planOf, type Building,
} from '../world/city';
import { Camera } from './camera';

interface P {
  x: number;
  y: number;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What the damage has left of one city block. A block with no buildings takes its debris from the blocks around it. */
interface Ruin {
  bx: number;
  by: number;
  /** The ground the debris covers: the block inside its streets, less any water. */
  ground: Rect[];
  /** Share of the block inside its streets that is ground. */
  land: number;
  /** Share of the block's built-up area that has collapsed. */
  share: number;
  fallen: Building[];
  standing: Building[];
  /** Standing buildings that have taken some damage, so may have holes. */
  hit: Building[];
}

/** Below this many pixels per block, ruins are drawn from an image with a pixel per block. */
const FAR_PX = 8;
/** From this many pixels per block, collapsed buildings are drawn as heaps of their own. */
const HEAP_PX = 14;
/** Debris over the ground is drawn at this many thicknesses. */
const LEVELS = 8;
/** Rubble texture size, in texels. */
const TEX = 256;
/** Closer in, ruins are painted into cached tiles of this many pixels. */
const TILE = 256;
/** Holes in walls, and cover that's been cleared, show from this many metres a pixel. */
const CELL_MPP = 1 / 1.2;
/** Churned earth and broken branches where a tree, hedge or fence was. */
const CLEARED = ['#5d5a3c', '#665f42', '#54523a'];

const keyOf = (bx: number, by: number) => (bx + 4096) * 8192 + (by + 4096);

/** How thickly debris covers a block where this share of the buildings came down. */
const dustAlpha = (share: number): number => 0.92 * Math.pow(share, 1.3);

/** How far a collapsed building's rubble spills past its footprint, in metres. */
const spill = (b: Building): number => Math.min(6, 1 + b.height / 12);

/**
 * The dry ground in block (bx, by) inside its streets. Most blocks are nowhere
 * near water: elevation and the river field can't change by more than the
 * margin between a block's centre and its corners. Blocks that might be are
 * cut into a 5 × 5 grid of cells, keeping cells that are dry at every corner
 * or that a building stands on.
 */
function groundOf(bx: number, by: number, buildings: Building[], seed: number): { ground: Rect[]; land: number } {
  const sw = streetHalfWidth(blockZone(bx, by, seed));
  const lot = { x0: bx * BLOCK + sw, y0: by * BLOCK + sw, x1: (bx + 1) * BLOCK - sw, y1: (by + 1) * BLOCK - sw };
  const cx = (bx + 0.5) * BLOCK;
  const cy = (by + 0.5) * BLOCK;
  if (elevation(cx, cy, seed) >= SEA_LEVEL + 0.03 && riverValue(cx, cy, seed, 1) >= RIVER_HALF_WIDTH + 0.03) {
    return { ground: [lot], land: 1 };
  }
  const N = 5;
  const step = (lot.x1 - lot.x0) / N;
  const dry: boolean[] = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) dry.push(!isWater(lot.x0 + i * step, lot.y0 + j * step, seed));
  const ground: Rect[] = [];
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const c = { x0: lot.x0 + i * step, y0: lot.y0 + j * step, x1: lot.x0 + (i + 1) * step, y1: lot.y0 + (j + 1) * step };
      const k = j * (N + 1) + i;
      const dryCell = dry[k] && dry[k + 1] && dry[k + N + 1] && dry[k + N + 2];
      if (dryCell || buildings.some((b) => b.x0 < c.x1 && b.x1 > c.x0 && b.y0 < c.y1 && b.y1 > c.y0)) ground.push(c);
    }
  }
  return ground.length === N * N ? { ground: [lot], land: 1 } : { ground, land: ground.length / (N * N) };
}

/** Does the hit reach block (bx, by)? */
function reaches(h: StructHit, bx: number, by: number): boolean {
  if (h.square) return true;
  const dx = Math.max(bx * BLOCK - h.x, 0, h.x - (bx + 1) * BLOCK);
  const dy = Math.max(by * BLOCK - h.y, 0, h.y - (by + 1) * BLOCK);
  return dx * dx + dy * dy <= h.r * h.r;
}

export class DamageLayer {
  private city: CityState | null = null;
  private upto = 0;
  private ruins = new Map<number, Ruin>();
  private far: { img: HTMLCanvasElement; bx0: number; by0: number } | null = null;
  /** Painted tiles by level/x/y, least recently drawn first; null where there's nothing to paint. */
  private tiles = new Map<string, { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null>();
  private pool: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D }[] = [];
  private holeCache = new Map<string, { n: number; holes: P[] }>();
  private patterns: { dust: CanvasPattern; heap: CanvasPattern } | null = null;
  /** The map under it shows floor plans rather than roofs. */
  private plans = false;

  /**
   * Draw `city` as it stood after its first `upto` structural hits. `plans`: the
   * map is showing what's inside buildings, so a hole is rubble on the floor.
   */
  draw(ctx: CanvasRenderingContext2D, cam: Camera, city: CityState, upto = city.hits.length, plans = false): void {
    this.sync(city, upto);
    this.plans = plans;
    // With nothing knocked down, there's only cover that might have been cleared, and that only shows close up.
    if (!this.ruins.size && !(upto && cam.mpp <= CELL_MPP)) return;
    if (BLOCK / cam.mpp < FAR_PX) {
      if (this.ruins.size) this.drawFar(ctx, cam);
      return;
    }
    // Tiles are never stretched: each tile pixel is at most a CSS pixel.
    const k = Math.floor(Math.log2(cam.mpp));
    const span = TILE * 2 ** k;
    const tx0 = Math.floor(cam.wx(0) / span);
    const tx1 = Math.floor(cam.wx(cam.w) / span);
    const ty0 = Math.floor(cam.wy(0) / span);
    const ty1 = Math.floor(cam.wy(cam.h) / span);
    // Snap tile edges to device pixels so neighbouring tiles meet without a seam.
    const scale = ctx.getTransform().a;
    const snap = (v: number) => Math.round(v * scale) / scale;
    for (let ty = ty0; ty <= ty1; ty++) {
      const y0 = snap(cam.sy(ty * span));
      const y1 = snap(cam.sy((ty + 1) * span));
      for (let tx = tx0; tx <= tx1; tx++) {
        const tile = this.tile(k, tx, ty);
        if (!tile) continue;
        const x0 = snap(cam.sx(tx * span));
        ctx.drawImage(tile, x0, y0, snap(cam.sx((tx + 1) * span)) - x0, y1 - y0);
      }
    }
    const keep = Math.max(48, 1.5 * (tx1 - tx0 + 1) * (ty1 - ty0 + 1));
    for (const [key, entry] of this.tiles) {
      if (this.tiles.size <= keep) break;
      this.tiles.delete(key);
      if (entry && this.pool.length < 64) this.pool.push(entry);
    }
  }

  /** Bring the tally up to date with the first `upto` hits, redoing only the blocks the new hits reach. */
  private sync(city: CityState, upto: number): void {
    if (city !== this.city || upto < this.upto) {
      this.city = city;
      this.upto = 0;
      this.ruins.clear();
      for (const entry of this.tiles.values()) if (entry && this.pool.length < 64) this.pool.push(entry);
      this.tiles.clear();
      this.holeCache.clear();
      this.far = null;
    }
    if (upto === this.upto) return;
    const touched = new Map<number, P>();
    for (let i = this.upto; i < upto; i++) {
      const h = city.hits[i];
      for (let bx = Math.floor((h.x - h.r) / BLOCK); bx <= Math.floor((h.x + h.r) / BLOCK); bx++) {
        for (let by = Math.floor((h.y - h.r) / BLOCK); by <= Math.floor((h.y + h.r) / BLOCK); by++) {
          if (reaches(h, bx, by)) touched.set(keyOf(bx, by), { x: bx, y: by });
        }
      }
    }
    // Blocks with no buildings, touched or next to a block whose share changed, are redone after the rest.
    const empty = new Map<number, P>();
    const built = new Set<number>();
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const [key, at] of touched) {
      bx0 = Math.min(bx0, at.x - 1);
      by0 = Math.min(by0, at.y - 1);
      bx1 = Math.max(bx1, at.x + 1);
      by1 = Math.max(by1, at.y + 1);
      const list = buildingsInBlock(at.x, at.y, city.seed);
      if (!list.length) {
        if (blockZone(at.x, at.y, city.seed) !== Zone.Rural) empty.set(key, at);
        continue;
      }
      built.add(key);
      const r: Ruin = { bx: at.x, by: at.y, ground: [], land: 1, share: 0, fallen: [], standing: [], hit: [] };
      let area = 0;
      let down = 0;
      for (const b of list) {
        const a = (b.x1 - b.x0) * (b.y1 - b.y0);
        const dmg = city.damageOn(b, upto);
        area += a;
        if (dmg >= b.structHp) {
          r.fallen.push(b);
          down += a;
        } else {
          r.standing.push(b);
          if (dmg > 0) r.hit.push(b);
        }
      }
      r.share = down / area;
      const was = this.ruins.get(key);
      if (r.fallen.length || r.hit.length) {
        const g = was ?? groundOf(at.x, at.y, list, city.seed);
        r.ground = g.ground;
        r.land = g.land;
        this.ruins.set(key, r);
      } else {
        this.ruins.delete(key);
      }
      if (r.share === (was?.share ?? 0)) continue;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const n = this.ruins.get(keyOf(at.x + dx, at.y + dy));
          if (n && !n.fallen.length && !n.standing.length) empty.set(keyOf(n.bx, n.by), { x: n.bx, y: n.by });
        }
      }
    }
    // Plazas, car parks and the edges of parks are strewn about as thickly as the built-up blocks around them
    // (those known to be built up: damaged, or reached by these hits).
    for (const [key, { x: bx, y: by }] of empty) {
      let sum = 0;
      let n = 0;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const k = keyOf(bx + dx, by + dy);
          const r = this.ruins.get(k);
          if (r && (r.fallen.length || r.standing.length)) {
            sum += r.share;
            n++;
          } else if (built.has(k)) {
            n++;
          }
        }
      }
      const g = sum ? (this.ruins.get(key) ?? groundOf(bx, by, [], city.seed)) : null;
      if (g?.ground.length) {
        this.ruins.set(key, { bx, by, ground: g.ground, land: g.land, share: sum / n, fallen: [], standing: [], hit: [] });
      } else {
        this.ruins.delete(key);
      }
    }
    this.upto = upto;
    this.far = null;
    // Repaint only the tiles over blocks that were redone.
    for (const [key, entry] of [...this.tiles]) {
      const [k, tx, ty] = key.split('/').map(Number);
      const span = TILE * 2 ** k;
      if (tx * span < (bx1 + 1) * BLOCK && (tx + 1) * span > bx0 * BLOCK && ty * span < (by1 + 1) * BLOCK && (ty + 1) * span > by0 * BLOCK) {
        this.tiles.delete(key);
        if (entry && this.pool.length < 64) this.pool.push(entry);
      }
    }
  }

  /** Damaged blocks in the camera's view. */
  private inView(cam: Camera): Ruin[] {
    const bx0 = Math.floor(cam.wx(0) / BLOCK);
    const bx1 = Math.floor(cam.wx(cam.w) / BLOCK);
    const by0 = Math.floor(cam.wy(0) / BLOCK);
    const by1 = Math.floor(cam.wy(cam.h) / BLOCK);
    const out: Ruin[] = [];
    if ((bx1 - bx0 + 1) * (by1 - by0 + 1) > this.ruins.size) {
      for (const r of this.ruins.values()) if (r.bx >= bx0 && r.bx <= bx1 && r.by >= by0 && r.by <= by1) out.push(r);
      return out;
    }
    for (let by = by0; by <= by1; by++) {
      for (let bx = bx0; bx <= bx1; bx++) {
        const r = this.ruins.get(keyOf(bx, by));
        if (r) out.push(r);
      }
    }
    return out;
  }

  /** Tile (tx, ty) at level k, whose pixels are 2^k metres, painting it if it isn't cached. */
  private tile(k: number, tx: number, ty: number): HTMLCanvasElement | null {
    const key = `${k}/${tx}/${ty}/${this.plans ? 1 : 0}`;
    const cached = this.tiles.get(key);
    if (cached !== undefined) {
      this.tiles.delete(key);
      this.tiles.set(key, cached);
      return cached ? cached.canvas : null;
    }
    const cam = new Camera();
    cam.w = cam.h = TILE;
    cam.mpp = 2 ** k;
    cam.x = (tx + 0.5) * TILE * cam.mpp;
    cam.y = (ty + 0.5) * TILE * cam.mpp;
    const ruins = this.inView(cam);
    // Holes in walls and cleared cover only show from a pixel per metre; until then a block with nothing down has nothing to draw.
    const holes = cam.mpp <= CELL_MPP;
    const cleared = holes ? this.cleared(cam) : [];
    let entry: { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null = null;
    if (cleared.length || ruins.some((r) => r.share || (holes && r.hit.length))) {
      entry = this.pool.pop() ?? null;
      if (entry) {
        entry.ctx.clearRect(0, 0, TILE, TILE);
      } else {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = TILE;
        entry = { canvas, ctx: canvas.getContext('2d')! };
      }
      this.paint(entry.ctx, cam, ruins, cleared);
    }
    this.tiles.set(key, entry);
    return entry ? entry.canvas : null;
  }

  private paint(ctx: CanvasRenderingContext2D, cam: Camera, ruins: Ruin[], cleared: P[]): void {
    const city = this.city!;
    const blockPx = BLOCK / cam.mpp;
    const px = 1 / cam.mpp;
    const rect = (path: Path2D, x0: number, y0: number, x1: number, y1: number) =>
      path.rect(cam.sx(x0), cam.sy(y0), (x1 - x0) * px, (y1 - y0) * px);
    const { dust, heap } = this.texture(ctx, cam);

    for (const c of cleared) {
      const t = hash2(c.x, c.y, 73);
      ctx.fillStyle = CLEARED[Math.floor(t * CLEARED.length)];
      ctx.fillRect(cam.sx(c.x), cam.sy(c.y), px, px);
      if (px < 5) continue;
      // A stump or a splintered post.
      ctx.fillStyle = '#3b3326';
      ctx.fillRect(cam.sx(c.x + 0.2 + 0.4 * t), cam.sy(c.y + 0.6 - 0.4 * t), 0.25 * px, 0.25 * px);
    }

    // Debris over the whole block, thicker the more of it came down. Standing buildings are cut out (even-odd).
    const layers: Path2D[] = [];
    for (const r of ruins) {
      if (!r.share) continue;
      const q = Math.min(LEVELS - 1, Math.floor(r.share * LEVELS));
      const path = (layers[q] ??= new Path2D());
      for (const g of r.ground) rect(path, g.x0, g.y0, g.x1, g.y1);
      for (const b of r.standing) rect(path, b.x0, b.y0, b.x1, b.y1);
    }
    // Once collapsed buildings are too small to draw, the debris over the block stands in for them.
    ctx.fillStyle = blockPx >= HEAP_PX ? dust : heap;
    layers.forEach((path, q) => {
      ctx.globalAlpha = dustAlpha((q + 1) / LEVELS);
      ctx.fill(path, 'evenodd');
    });
    ctx.globalAlpha = 1;

    if (blockPx >= HEAP_PX) {
      // Each collapsed building is a heap spilling past its footprint, but never over a wall still standing.
      const heaps = new Path2D();
      const open = new Path2D();
      open.rect(0, 0, cam.w, cam.h);
      for (const r of ruins) {
        for (const b of r.fallen) {
          const s = spill(b);
          rect(heaps, b.x0 - s, b.y0 - s, b.x1 + s, b.y1 + s);
        }
        for (const b of r.standing) rect(open, b.x0, b.y0, b.x1, b.y1);
      }
      ctx.save();
      ctx.clip(open, 'evenodd');
      ctx.fillStyle = heap;
      ctx.fill(heaps);
      ctx.restore();
    }

    if (cam.mpp > CELL_MPP) return;
    ctx.fillStyle = this.plans ? '#7d7468' : '#1e1a17';
    for (const r of ruins) {
      for (const b of r.hit) for (const c of this.holes(city, b, this.upto)) {
        if (this.plans || onRing(b, c.x, c.y)) ctx.fillRect(cam.sx(c.x), cam.sy(c.y), px, px);
      }
    }
  }

  /** Zoomed far out: one pixel per block, as thick as the block's debris, stretched over the map. */
  private drawFar(ctx: CanvasRenderingContext2D, cam: Camera): void {
    if (!this.far) this.far = this.farImage();
    const { img, bx0, by0 } = this.far;
    const smooth = ctx.imageSmoothingEnabled;
    ctx.imageSmoothingEnabled = BLOCK / cam.mpp < 2;
    ctx.drawImage(img, cam.sx(bx0 * BLOCK), cam.sy(by0 * BLOCK), (img.width * BLOCK) / cam.mpp, (img.height * BLOCK) / cam.mpp);
    ctx.imageSmoothingEnabled = smooth;
  }

  private farImage(): { img: HTMLCanvasElement; bx0: number; by0: number } {
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (const r of this.ruins.values()) {
      bx0 = Math.min(bx0, r.bx);
      by0 = Math.min(by0, r.by);
      bx1 = Math.max(bx1, r.bx);
      by1 = Math.max(by1, r.by);
    }
    const img = document.createElement('canvas');
    img.width = bx1 - bx0 + 1;
    img.height = by1 - by0 + 1;
    const g = img.getContext('2d')!;
    const data = g.createImageData(img.width, img.height);
    for (const r of this.ruins.values()) {
      const i = ((r.by - by0) * img.width + (r.bx - bx0)) * 4;
      const tone = 0.9 + 0.2 * hash2(r.bx, r.by, 71);
      data.data[i] = 128 * tone;
      data.data[i + 1] = 121 * tone;
      data.data[i + 2] = 111 * tone;
      data.data[i + 3] = 255 * r.land * dustAlpha(r.share);
    }
    g.putImageData(data, 0, 0);
    return { img, bx0, by0 };
  }

  /** Cells in the camera's view whose tree, hedge or fence the hits so far have cleared. */
  private cleared(cam: Camera): P[] {
    const city = this.city!;
    const x0 = Math.floor(cam.wx(0));
    const y0 = Math.floor(cam.wy(0));
    const w = Math.ceil(cam.wx(cam.w)) - x0;
    const h = Math.ceil(cam.wy(cam.h)) - y0;
    const out: P[] = [];
    let seen: Uint8Array | null = null;
    for (let i = 0; i < this.upto; i++) {
      const hit = city.hits[i];
      const hx0 = Math.max(x0, Math.floor(hit.x - hit.r));
      const hx1 = Math.min(x0 + w - 1, Math.floor(hit.x + hit.r));
      const hy0 = Math.max(y0, Math.floor(hit.y - hit.r));
      const hy1 = Math.min(y0 + h - 1, Math.floor(hit.y + hit.r));
      for (let y = hy0; y <= hy1; y++) {
        for (let x = hx0; x <= hx1; x++) {
          if (!covers(hit, x, y)) continue;
          const c = city.cover(x, y);
          if (!c) continue;
          seen ??= new Uint8Array(w * h);
          const k = (y - y0) * w + (x - x0);
          if (seen[k]) continue;
          seen[k] = 1;
          // One hit may have been enough on its own; otherwise add up all of them.
          if (hit.dmg >= COVER_HP[c] || city.damageAt(x, y, this.upto) >= COVER_HP[c]) out.push({ x, y });
        }
      }
    }
    return out;
  }

  private holes(city: CityState, bd: Building, upto: number): P[] {
    const cached = this.holeCache.get(bd.id);
    if (cached && cached.n === upto) return cached.holes;
    const holes: P[] = [];
    const { parts } = planOf(bd);
    for (let y = bd.y0, i = 0; y < bd.y1; y++) {
      for (let x = bd.x0; x < bd.x1; x++, i++) if (parts[i] !== Part.Floor && city.wallBroken(bd, x, y, upto)) holes.push({ x, y });
    }
    this.holeCache.set(bd.id, { n: upto, holes });
    return holes;
  }

  /**
   * Rubble patterns anchored to the ground. Each texel covers a power-of-two
   * number of metres, a pixel or two across, so the debris stays visible as
   * broken ground at every zoom instead of averaging out to a flat colour.
   */
  private texture(ctx: CanvasRenderingContext2D, cam: Camera): { dust: CanvasPattern; heap: CanvasPattern } {
    this.patterns ??= {
      dust: ctx.createPattern(rubble(146, 139, 127, 0.35, 7), 'repeat')!,
      heap: ctx.createPattern(rubble(128, 122, 113, 1, 11), 'repeat')!,
    };
    const t = Math.max(1 / 8, 2 * Math.pow(2, Math.ceil(Math.log2(cam.mpp))));
    // Anchor to a nearby multiple of the pattern's period to keep the offsets small.
    const period = TEX * t;
    const k = t / cam.mpp;
    const m = new DOMMatrix([k, 0, 0, k, cam.sx(Math.floor(cam.x / period) * period), cam.sy(Math.floor(cam.y / period) * period)]);
    this.patterns.dust.setTransform(m);
    this.patterns.heap.setTransform(m);
    return this.patterns;
  }
}

const rubbleCache = new Map<string, HTMLCanvasElement>();

/**
 * A tile of broken concrete, wrapping at the edges. Fragment sizes follow a
 * power law (mostly grit, the odd slab) so it looks like rubble at whatever
 * scale it's drawn, and each fragment casts a little shadow so it reads as a
 * heap rather than a stain. `rough` scales the slabs and the shadows.
 */
function rubble(r: number, g: number, b: number, rough: number, seed: number): HTMLCanvasElement {
  const key = `${r},${g},${b},${rough},${seed}`;
  const cached = rubbleCache.get(key);
  if (cached) return cached;
  const c = document.createElement('canvas');
  c.width = c.height = TEX;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(TEX, TEX);
  const d = img.data;
  const mask = TEX - 1;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
    d[i + 3] = 255;
  }
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const sf = 1 - 0.5 * rough;
  const sr = Math.min(255, (r * sf) | 0);
  const sg = Math.min(255, (g * sf) | 0);
  const sb = Math.min(255, (b * sf) | 0);
  const paint = (x0: number, y0: number, w: number, h: number, pr: number, pg: number, pb: number) => {
    for (let dy = 0; dy < h; dy++) {
      const row = ((y0 + dy) & mask) * TEX;
      for (let dx = 0; dx < w; dx++) {
        const i = (row + ((x0 + dx) & mask)) << 2;
        d[i] = pr;
        d[i + 1] = pg;
        d[i + 2] = pb;
      }
    }
  };
  for (let i = 0; i < (TEX * TEX) / 7; i++) {
    const wf = 0.8 + 12 * rough * rnd() ** 5;
    const hf = wf * (0.4 + 0.9 * rnd());
    const w = Math.max(1, Math.round(wf));
    const h = Math.max(1, Math.round(hf));
    const x = (rnd() * TEX) | 0;
    const y = (rnd() * TEX) | 0;
    const f = 0.8 + 0.45 * rnd();
    const lr = Math.min(255, (r * f) | 0);
    const lg = Math.min(255, (g * f) | 0);
    const lb = Math.min(255, (b * f) | 0);
    paint(x + 1, y + 1, w, h, sr, sg, sb);
    paint(x, y, w, h, lr, lg, lb);
  }
  ctx.putImageData(img, 0, 0);
  rubbleCache.set(key, c);
  return c;
}
