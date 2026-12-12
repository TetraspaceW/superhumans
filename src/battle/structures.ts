// Damage to the city during a battle. Rather than storing per-wall state, the
// battle keeps a list of structural hits (a point, a radius, an amount); a wall
// cell is breached when the hits covering it add up to its wall HP, and a
// building collapses when the hits touching it add up to its structure HP.
// Trees, hedges and fences are cleared the same way, once the hits on a cell
// add up to its cover's HP. It also keeps the terrain Shakers have left behind
// (see fields.ts).

import { REGION_HALF } from '../core/scale';
import { BLOCK, COVER_HP, Cover, buildingAt, buildingsInBlock, coverAt, isDoor, isPaved, isWater, onRing, type Building } from '../world/city';
import type { Field } from './fields';

export interface StructHit {
  x: number;
  y: number;
  /** Radius in metres; square hits (Shaker zones) use Chebyshev distance. */
  r: number;
  square: boolean;
  dmg: number;
  /** Order added (set by CityState), so animations can replay damage hit by hit. */
  i?: number;
}

export type CellKind = 'open' | 'floor' | 'wall' | 'door' | 'hole' | 'rubble';

export interface CellInfo {
  kind: CellKind;
  building: Building | null;
}

const BUCKET = 256;
const BIG = 400;
const OPEN: CellInfo = { kind: 'open', building: null };

/** Cells per side of a chunk of the layout cache. */
const LAYOUT = 64;
/**
 * Layout codes: 0 is open ground; otherwise the low two bits are one of these
 * and the bits above are 1 + the building's index in its chunk's list.
 */
export const FLOOR = 1;
export const WALL = 2;
export const DOOR = 3;

/** What's underfoot on open ground (see `CityState.surface`). */
export const Surface = { Paved: 1, Grass: 2, Water: 3 } as const;

/** Which building, if any, covers each cell of a chunk, and whether the cell is floor, wall or door. */
interface Layout {
  code: Uint16Array;
  blds: Building[];
  /** Surface of each cell, filled in as cells are asked about (0 until then). */
  surface: Uint8Array;
  /** 1 + the cover on each cell, filled in as cells are asked about (0 until then). */
  cover: Uint8Array;
}

export const covers = (h: StructHit, x: number, y: number): boolean => {
  const dx = x + 0.5 - h.x;
  const dy = y + 0.5 - h.y;
  return h.square ? Math.max(Math.abs(dx), Math.abs(dy)) <= h.r : dx * dx + dy * dy <= h.r * h.r;
};

export const touchesRect = (h: StructHit, b: Building): boolean => {
  const nx = Math.max(b.x0, Math.min(h.x, b.x1));
  const ny = Math.max(b.y0, Math.min(h.y, b.y1));
  const dx = nx - h.x;
  const dy = ny - h.y;
  return h.square ? Math.max(Math.abs(dx), Math.abs(dy)) <= h.r : dx * dx + dy * dy <= h.r * h.r;
};

export class CityState {
  readonly seed: number;
  readonly hits: StructHit[] = [];
  /** Every field raised, in order, including weather that has passed. */
  readonly fields: Field[] = [];
  /** The fields still shaping the ground. */
  ground: Field[] = [];
  private buckets = new Map<number, StructHit[]>();
  private big: StructHit[] = [];
  private water = new Map<number, Uint8Array>();
  private lastKx = NaN;
  private lastKy = NaN;
  private lastChunk: Uint8Array | null = null;
  private collapseCache = new Map<string, { n: number; dmg: number }>();
  private layouts = new Map<number, Layout>();
  private layoutKx = NaN;
  private layoutKy = NaN;
  private lastLayout: Layout | null = null;

  constructor(seed: number) {
    this.seed = seed;
  }

  addHit(h: StructHit): void {
    h.i = this.hits.length;
    this.hits.push(h);
    if (h.r > BIG) {
      this.big.push(h);
      return;
    }
    for (let bx = Math.floor((h.x - h.r) / BUCKET); bx <= Math.floor((h.x + h.r) / BUCKET); bx++) {
      for (let by = Math.floor((h.y - h.r) / BUCKET); by <= Math.floor((h.y + h.r) / BUCKET); by++) {
        const k = bx * 100_003 + by;
        let list = this.buckets.get(k);
        if (!list) this.buckets.set(k, (list = []));
        list.push(h);
      }
    }
  }

  /**
   * Sum `f(hit)` over hits that might touch the rectangle, each counted once.
   * A hit registered in several buckets is only counted in the first bucket
   * shared by the hit and the rectangle, so no allocation is needed.
   */
  private sum(x0: number, y0: number, x1: number, y1: number, upto: number, f: (h: StructHit) => number): number {
    let total = 0;
    for (const h of this.big) if (h.i! < upto) total += f(h);
    const bx0 = Math.floor(x0 / BUCKET);
    const by0 = Math.floor(y0 / BUCKET);
    const bx1 = Math.floor(x1 / BUCKET);
    const by1 = Math.floor(y1 / BUCKET);
    for (let bx = bx0; bx <= bx1; bx++) {
      for (let by = by0; by <= by1; by++) {
        const list = this.buckets.get(bx * 100_003 + by);
        if (!list) continue;
        for (const h of list) {
          if (h.i! >= upto) continue;
          if (Math.max(Math.floor((h.x - h.r) / BUCKET), bx0) !== bx || Math.max(Math.floor((h.y - h.r) / BUCKET), by0) !== by) continue;
          total += f(h);
        }
      }
    }
    return total;
  }

  addField(f: Field): void {
    this.fields.push(f);
    if (!f.ended) this.ground = [...this.ground, f];
  }

  /** Weather passes: a fire leaves scorched ground, but nothing that gets in anyone's way. */
  endField(f: Field): void {
    f.ended = true;
    this.ground = this.ground.filter((g) => g !== f);
  }

  /** Total structural damage delivered to a building. */
  damageOn(b: Building, upto = this.hits.length): number {
    const all = upto >= this.hits.length;
    const cached = all ? this.collapseCache.get(b.id) : undefined;
    if (cached && cached.n === this.hits.length) return cached.dmg;
    const dmg = this.sum(b.x0, b.y0, b.x1, b.y1, upto, (h) => (touchesRect(h, b) ? h.dmg : 0));
    if (all) this.collapseCache.set(b.id, { n: this.hits.length, dmg });
    return dmg;
  }

  collapsed(b: Building, upto = this.hits.length): boolean {
    return this.hits.length > 0 && this.damageOn(b, upto) >= b.structHp;
  }

  /** Damage delivered to one wall cell. */
  damageAt(x: number, y: number, upto = this.hits.length): number {
    return this.sum(x, y, x, y, upto, (h) => (covers(h, x, y) ? h.dmg : 0));
  }

  wallBroken(b: Building, x: number, y: number, upto = this.hits.length): boolean {
    return this.hits.length > 0 && this.damageAt(x, y, upto) >= b.wallHp;
  }

  /** How much more damage this wall cell can take. */
  wallLeft(b: Building, x: number, y: number): number {
    return b.wallHp - (this.hits.length ? this.damageAt(x, y) : 0);
  }

  cell(x: number, y: number, upto = this.hits.length): CellInfo {
    if ((x | 0) !== x || (y | 0) !== y) return this.cellAt(x, y, upto);
    const code = this.layout(x, y);
    if (!code) return OPEN;
    const b = this.layoutBuilding(code);
    if (this.collapsed(b, upto)) return { kind: 'rubble', building: b };
    const kind = code & 3;
    if (kind === FLOOR) return { kind: 'floor', building: b };
    if (this.wallBroken(b, x, y, upto)) return { kind: 'hole', building: b };
    return { kind: kind === DOOR ? 'door' : 'wall', building: b };
  }

  /** `cell` worked out from the buildings directly, for points that aren't on the 1 m grid. */
  private cellAt(x: number, y: number, upto: number): CellInfo {
    const b = buildingAt(x, y, this.seed);
    if (!b) return OPEN;
    if (this.collapsed(b, upto)) return { kind: 'rubble', building: b };
    if (!onRing(b, x, y)) return { kind: 'floor', building: b };
    if (this.wallBroken(b, x, y, upto)) return { kind: 'hole', building: b };
    return { kind: isDoor(b, x, y) ? 'door' : 'wall', building: b };
  }

  /**
   * Layout code of the 1 m cell (x, y) as the city was built, before any damage
   * (see FLOOR, WALL, DOOR). x and y must be integers. Pathfinding asks this for
   * every cell it looks at, so the layout is cached in chunks.
   */
  layout(x: number, y: number): number {
    return this.chunk(x, y).code[(y & 63) * LAYOUT + (x & 63)];
  }

  /**
   * What's underfoot at the 1 m cell (x, y), ignoring buildings: a `Surface`.
   * x and y must be integers. Cached alongside the layout, for pathfinding.
   */
  surface(x: number, y: number): number {
    const chunk = this.chunk(x, y);
    const i = (y & 63) * LAYOUT + (x & 63);
    let s = chunk.surface[i];
    if (!s) chunk.surface[i] = s = this.isWater(x, y) ? Surface.Water : isPaved(x, y, this.seed) ? Surface.Paved : Surface.Grass;
    return s;
  }

  /**
   * The tree, hedge or fence on the 1 m cell (x, y) as the city was built (a
   * `Cover`), whatever has happened to it since. x and y must be integers.
   * Sight lines ask this of every cell they cross, so it's cached alongside the layout.
   */
  cover(x: number, y: number): Cover {
    const chunk = this.chunk(x, y);
    const i = (y & 63) * LAYOUT + (x & 63);
    let c = chunk.cover[i];
    if (!c) chunk.cover[i] = c = 1 + coverAt(x, y, this.seed);
    return (c - 1) as Cover;
  }

  /** The cover still standing on the 1 m cell (x, y): none once the hits on it add up to its HP. */
  coverStanding(x: number, y: number, upto = this.hits.length): Cover {
    const c = this.cover(x, y);
    return c && this.hits.length && this.damageAt(x, y, upto) >= COVER_HP[c] ? Cover.None : c;
  }

  /** The layout chunk over the 1 m cell (x, y). */
  private chunk(x: number, y: number): Layout {
    const kx = x >> 6;
    const ky = y >> 6;
    let chunk = this.lastLayout;
    if (kx !== this.layoutKx || ky !== this.layoutKy || !chunk) {
      const k = (kx + 4096) * 8192 + (ky + 4096);
      chunk = this.layouts.get(k) ?? null;
      if (!chunk) {
        if (this.layouts.size > 2_048) this.layouts.clear();
        chunk = this.buildLayout(kx, ky);
        this.layouts.set(k, chunk);
      }
      this.layoutKx = kx;
      this.layoutKy = ky;
      this.lastLayout = chunk;
    }
    return chunk;
  }

  /** The building behind a nonzero code just returned by `layout`. */
  layoutBuilding(code: number): Building {
    return this.lastLayout!.blds[(code >> 2) - 1];
  }

  /** Rasterise the buildings over chunk (kx, ky), each clipped to its own block as `buildingAt` sees it. */
  private buildLayout(kx: number, ky: number): Layout {
    const code = new Uint16Array(LAYOUT * LAYOUT);
    const blds: Building[] = [];
    const x0 = kx * LAYOUT;
    const y0 = ky * LAYOUT;
    const x1 = x0 + LAYOUT;
    const y1 = y0 + LAYOUT;
    for (let by = Math.floor(y0 / BLOCK); by <= Math.floor((y1 - 1) / BLOCK); by++) {
      for (let bx = Math.floor(x0 / BLOCK); bx <= Math.floor((x1 - 1) / BLOCK); bx++) {
        for (const b of buildingsInBlock(bx, by, this.seed)) {
          const cx0 = Math.max(b.x0, x0, bx * BLOCK);
          const cx1 = Math.min(b.x1, x1, (bx + 1) * BLOCK);
          const cy0 = Math.max(b.y0, y0, by * BLOCK);
          const cy1 = Math.min(b.y1, y1, (by + 1) * BLOCK);
          if (cx0 >= cx1 || cy0 >= cy1) continue;
          const tag = blds.push(b) << 2;
          for (let y = cy0; y < cy1; y++) {
            for (let x = cx0; x < cx1; x++) {
              const i = (y - y0) * LAYOUT + (x - x0);
              // Where footprints overlap, the first building listed wins, as in buildingAt.
              if (!code[i]) code[i] = tag | (onRing(b, x, y) ? WALL : FLOOR);
            }
          }
          for (const d of b.doors) {
            if (d.x < cx0 || d.x >= cx1 || d.y < cy0 || d.y >= cy1) continue;
            const i = (d.y - y0) * LAYOUT + (d.x - x0);
            if (code[i] === (tag | WALL)) code[i] = tag | DOOR;
          }
        }
      }
    }
    return { code, blds, surface: new Uint8Array(LAYOUT * LAYOUT), cover: new Uint8Array(LAYOUT * LAYOUT) };
  }

  /** The intact building a cell is inside of (floor or doorway), if any. */
  inside(x: number, y: number): Building | null {
    const c = this.cell(x, y);
    return c.kind === 'floor' || c.kind === 'door' ? c.building : null;
  }

  /** Water, cached at 2 m resolution in 128 m chunks (it changes slowly and is expensive to evaluate). */
  isWater(x: number, y: number): boolean {
    const cx = x >> 1;
    const cy = y >> 1;
    const kx = cx >> 6;
    const ky = cy >> 6;
    let chunk: Uint8Array | undefined;
    if (kx === this.lastKx && ky === this.lastKy) {
      chunk = this.lastChunk!;
    } else {
      const k = (kx + 4096) * 8192 + (ky + 4096);
      chunk = this.water.get(k);
      if (!chunk) {
        if (this.water.size > 20_000) this.water.clear();
        chunk = new Uint8Array(64 * 64);
        this.water.set(k, chunk);
      }
      this.lastKx = kx;
      this.lastKy = ky;
      this.lastChunk = chunk;
    }
    const i = (cy & 63) * 64 + (cx & 63);
    let w = chunk[i];
    if (w === 0) {
      w = isWater(cx * 2 + 1, cy * 2 + 1, this.seed) ? 2 : 1;
      chunk[i] = w;
    }
    return w === 2;
  }

  inBounds(x: number, y: number): boolean {
    return Math.abs(x) < REGION_HALF && Math.abs(y) < REGION_HALF;
  }
}
