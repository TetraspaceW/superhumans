// Damage to the city during a battle. Rather than storing per-wall state, the
// battle keeps a list of structural hits (a point, a radius, an amount); a wall
// cell is breached when the hits covering it add up to its wall HP, and a
// building collapses when the hits touching it add up to its structure HP.
// It also keeps the terrain Shakers have left behind (see fields.ts).

import { REGION_HALF } from '../core/scale';
import { buildingAt, isDoor, isWater, onRing, type Building } from '../world/city';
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
    const b = buildingAt(x, y, this.seed);
    if (!b) return OPEN;
    if (this.collapsed(b, upto)) return { kind: 'rubble', building: b };
    if (!onRing(b, x, y)) return { kind: 'floor', building: b };
    if (this.wallBroken(b, x, y, upto)) return { kind: 'hole', building: b };
    return { kind: isDoor(b, x, y) ? 'door' : 'wall', building: b };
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
