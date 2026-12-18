// Damage to the city during a battle. Rather than storing per-wall state, the
// battle keeps a list of structural hits (a point, a radius, an amount); a wall
// cell is breached when the hits covering it add up to its wall HP, and a
// building collapses when the hits touching it add up to its structure HP.
// Trees, hedges and fences are cleared the same way, once the hits on a cell
// add up to its cover's HP. It also keeps the terrain Shakers have left behind
// (see fields.ts).

import { REGION_HALF } from '../core/scale';
import { strings } from '../i18n';
import {
  BLOCK, COVER_HP, COVER_SOAK, Cover, DOOR_HP, DOOR_SOAK, PARTITION_HP, PARTITION_SOAK, Part, buildingAt, buildingsInBlock, coverAt, isDoor,
  isPaved, isWater, onRing, partAt, planOf, type Building,
} from '../world/city';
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
  /** A wall that's only a partition: it hides what's behind it, but shots go straight through. */
  partition?: boolean;
}

const BUCKET = 256;
const BIG = 400;
const OPEN: CellInfo = { kind: 'open', building: null };

/** Cells per side of a chunk of the layout cache. */
const LAYOUT = 64;
/**
 * Layout codes: 0 is open ground; otherwise the low three bits (KIND) are one
 * of these and the bits above are 1 + the building's index in its chunk's list.
 */
export const FLOOR = Part.Floor;
export const WALL = Part.Wall;
export const DOOR = Part.Door;
export const PARTITION = Part.Partition;
export const KIND = 7;
/**
 * The inside of a building whose floor plan the chunk hasn't been told yet.
 * Searches that pass by buildings only ever meet their outside walls, so a
 * plan is only worked out once something asks about a cell inside (see layout).
 */
const UNPLANNED = 0;

/** What's underfoot on open ground (see `CityState.surface`). */
export const Surface = { Paved: 1, Grass: 2, Water: 3 } as const;

/** Which building, if any, covers each cell of a chunk, and whether the cell is floor, wall or door. */
interface Layout {
  /** The chunk's first cell. */
  x0: number;
  y0: number;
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
  /** Bumped whenever hits or fields are rolled back, so caches keyed on hit/field counts invalidate. */
  rev = 0;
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
   * Call `f(hit)` once for each hit in `[from, upto)` whose bucket overlaps `[x0, x1] × [y0, y1]`.
   * A hit registered in several buckets is only visited in the first shared bucket, so no allocation is needed.
   */
  forHitsInRect(x0: number, y0: number, x1: number, y1: number, upto: number, f: (h: StructHit) => void, from = 0): void {
    for (let i = 0; i < this.big.length; i++) {
      const h = this.big[i];
      if (h.i! >= from && h.i! < upto) f(h);
    }
    const bx0 = Math.floor(x0 / BUCKET);
    const by0 = Math.floor(y0 / BUCKET);
    const bx1 = Math.floor(x1 / BUCKET);
    const by1 = Math.floor(y1 / BUCKET);
    for (let bx = bx0; bx <= bx1; bx++) {
      for (let by = by0; by <= by1; by++) {
        const list = this.buckets.get(bx * 100_003 + by);
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const h = list[i];
          const hi = h.i!;
          if (hi < from || hi >= upto) continue;
          if (Math.max(Math.floor((h.x - h.r) / BUCKET), bx0) !== bx || Math.max(Math.floor((h.y - h.r) / BUCKET), by0) !== by) continue;
          f(h);
        }
      }
    }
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

  /** Roll back structural hits and fields added after a snapshot, invalidating derived damage caches. */
  rollback(hitsLen: number, fieldsLen: number, fieldsEnded: readonly boolean[]): void {
    let changed = false;
    if (this.hits.length > hitsLen) {
      changed = true;
      for (let i = hitsLen; i < this.hits.length; i++) {
        const h = this.hits[i];
        if (h.r > BIG) continue;
        for (let bx = Math.floor((h.x - h.r) / BUCKET); bx <= Math.floor((h.x + h.r) / BUCKET); bx++) {
          for (let by = Math.floor((h.y - h.r) / BUCKET); by <= Math.floor((h.y + h.r) / BUCKET); by++) {
            const k = bx * 100_003 + by;
            const list = this.buckets.get(k);
            if (!list) continue;
            while (list.length && list[list.length - 1].i! >= hitsLen) list.pop();
            if (!list.length) this.buckets.delete(k);
          }
        }
      }
      while (this.big.length && this.big[this.big.length - 1].i! >= hitsLen) this.big.pop();
      this.hits.length = hitsLen;
      this.collapseCache.clear();
    }
    if (this.fields.length > fieldsLen) {
      changed = true;
      this.fields.length = fieldsLen;
    }
    let endedChanged = false;
    for (let i = 0; i < this.fields.length; i++) {
      const want = !!fieldsEnded[i];
      const has = !!this.fields[i].ended;
      if (want !== has) {
        endedChanged = true;
        if (want) this.fields[i].ended = true;
        else delete this.fields[i].ended;
      }
    }
    if (changed || endedChanged) {
      this.ground = this.fields.filter((f) => !f.ended);
      this.rev++;
    }
  }

  /** Total structural damage delivered to a building. */
  damageOn(b: Building, upto = this.hits.length): number {
    if (!upto || !this.hits.length) return 0;
    const all = upto >= this.hits.length;
    const cached = all ? this.collapseCache.get(b.id) : undefined;
    if (cached && cached.n === this.hits.length) return cached.dmg;
    let total = cached ? cached.dmg : 0;
    const from = cached ? cached.n : 0;
    this.forHitsInRect(b.x0, b.y0, b.x1, b.y1, upto, (h) => {
      if (touchesRect(h, b)) total += h.dmg;
    }, from);
    if (all) this.collapseCache.set(b.id, { n: this.hits.length, dmg: total });
    return total;
  }

  collapsed(b: Building, upto = this.hits.length): boolean {
    return this.hits.length > 0 && this.damageOn(b, upto) >= b.structHp;
  }

  /** Damage delivered to one wall cell. */
  damageAt(x: number, y: number, upto = this.hits.length): number {
    if (!upto || !this.hits.length) return 0;
    let total = 0;
    for (let i = 0; i < this.big.length; i++) {
      const h = this.big[i];
      if (h.i! < upto && covers(h, x, y)) total += h.dmg;
    }
    const list = this.buckets.get(Math.floor(x / BUCKET) * 100_003 + Math.floor(y / BUCKET));
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const h = list[i];
        if (h.i! < upto && covers(h, x, y)) total += h.dmg;
      }
    }
    return total;
  }

  /** Damage that knocks a hole in the wall or door at cell (x, y) of the building. */
  wallHpAt(b: Building, x: number, y: number): number {
    const part = partAt(b, Math.floor(x), Math.floor(y));
    return part === Part.Door ? DOOR_HP : part === Part.Partition ? PARTITION_HP : b.wallHp;
  }

  wallBroken(b: Building, x: number, y: number, upto = this.hits.length): boolean {
    return this.hits.length > 0 && this.damageAt(x, y, upto) >= this.wallHpAt(b, x, y);
  }

  /** How much more damage this wall cell can take. */
  wallLeft(b: Building, x: number, y: number): number {
    return this.wallHpAt(b, x, y) - (this.hits.length ? this.damageAt(x, y) : 0);
  }

  cell(x: number, y: number, upto = this.hits.length): CellInfo {
    if ((x | 0) !== x || (y | 0) !== y) return this.cellAt(x, y, upto);
    const code = this.layout(x, y);
    if (!code) return OPEN;
    const b = this.layoutBuilding(code);
    if (this.collapsed(b, upto)) return { kind: 'rubble', building: b };
    return this.partCell(b, code & KIND, x, y, upto);
  }

  /** `cell` worked out from the buildings directly, for points that aren't on the 1 m grid. */
  private cellAt(x: number, y: number, upto: number): CellInfo {
    const b = buildingAt(x, y, this.seed);
    if (!b) return OPEN;
    if (this.collapsed(b, upto)) return { kind: 'rubble', building: b };
    return this.partCell(b, partAt(b, Math.floor(x), Math.floor(y)), x, y, upto);
  }

  /** What's at (x, y), a `Part` of a building still standing. */
  private partCell(b: Building, part: number, x: number, y: number, upto: number): CellInfo {
    if (part === FLOOR) return { kind: 'floor', building: b };
    const hp = part === WALL ? b.wallHp : part === DOOR ? DOOR_HP : PARTITION_HP;
    if (this.hits.length && this.damageAt(x, y, upto) >= hp) return { kind: 'hole', building: b };
    if (part === DOOR) return { kind: 'door', building: b };
    return part === PARTITION ? { kind: 'wall', building: b, partition: true } : { kind: 'wall', building: b };
  }

  /**
   * Does the 1 m cell (x, y) block sight to what's beyond it: a standing outer wall, partition wall, doorway, tree,
   * hedge or fence? Equivalent to an unbroken wall or `conceals`, without allocating a CellInfo.
   */
  blocksSight(x: number, y: number, upto = this.hits.length): boolean {
    const code = this.layout(x, y);
    if (!code) return this.coverStanding(x, y, upto) !== Cover.None;
    const kind = code & KIND;
    if (kind === FLOOR) return false;
    if (!this.hits.length) return true;
    const b = this.layoutBuilding(code);
    if (this.collapsed(b, upto)) return false;
    const hp = kind === WALL ? b.wallHp : kind === DOOR ? DOOR_HP : PARTITION_HP;
    return this.damageAt(x, y, upto) < hp;
  }

  /**
   * Does the 1 m cell (x, y) hide what's beyond it without stopping a shot? A
   * tree, hedge or fence does, and so do a doorway and a partition wall, until
   * they're knocked through or the building comes down.
   */
  conceals(x: number, y: number, upto = this.hits.length): boolean {
    const code = this.layout(x, y);
    if (!code) return this.coverStanding(x, y, upto) !== Cover.None;
    const kind = code & KIND;
    if (kind !== DOOR && kind !== PARTITION) return false;
    const b = this.layoutBuilding(code);
    const hp = kind === DOOR ? DOOR_HP : PARTITION_HP;
    return !this.hits.length || (!this.collapsed(b, upto) && this.damageAt(x, y, upto) < hp);
  }

  /**
   * What a shot going through the 1 m cell (x, y) loses to it, if anything there conceals (see `conceals`): the share
   * of its damage it soaks up, how much more damage it can take, and what it is.
   */
  soaker(x: number, y: number): { share: number; left: number; name: string } | null {
    const code = this.layout(x, y);
    if (!code) {
      const c = this.cover(x, y);
      const left = c ? COVER_HP[c] - (this.hits.length ? this.damageAt(x, y) : 0) : 0;
      return left > 0 ? { share: COVER_SOAK[c], left, name: strings.terrain.covers[c] } : null;
    }
    const kind = code & KIND;
    if (kind !== DOOR && kind !== PARTITION) return null;
    const b = this.layoutBuilding(code);
    const hp = kind === DOOR ? DOOR_HP : PARTITION_HP;
    const left = this.hits.length ? (this.collapsed(b) ? 0 : hp - this.damageAt(x, y)) : hp;
    return left > 0 ? { share: kind === DOOR ? DOOR_SOAK : PARTITION_SOAK, left, name: kind === DOOR ? strings.terrain.door : strings.terrain.partition } : null;
  }

  /**
   * Layout code of the 1 m cell (x, y) as the city was built, before any damage
   * (see FLOOR, WALL, DOOR, PARTITION). x and y must be integers. Pathfinding asks this for
   * every cell it looks at, so the layout is cached in chunks.
   */
  layout(x: number, y: number): number {
    const chunk = this.chunk(x, y);
    const i = (y & 63) * LAYOUT + (x & 63);
    const c = chunk.code[i];
    return c & KIND || !c ? c : this.furnish(chunk, c, i);
  }

  /** Is there a building on the 1 m cell (x, y)? Quicker than `layout` where it doesn't matter which part of one. */
  built(x: number, y: number): boolean {
    return this.chunk(x, y).code[(y & 63) * LAYOUT + (x & 63)] !== 0;
  }

  /** Fill in the floor plan of the building behind the unplanned code `c` over the chunk, and return cell i's code. */
  private furnish(chunk: Layout, c: number, i: number): number {
    const b = chunk.blds[(c >> 3) - 1];
    const { parts } = planOf(b);
    const w = b.x1 - b.x0;
    const tag = c & ~KIND;
    for (let y = Math.max(b.y0, chunk.y0); y < Math.min(b.y1, chunk.y0 + LAYOUT); y++) {
      for (let x = Math.max(b.x0, chunk.x0); x < Math.min(b.x1, chunk.x0 + LAYOUT); x++) {
        const j = (y - chunk.y0) * LAYOUT + (x - chunk.x0);
        if (chunk.code[j] === c) chunk.code[j] = tag | parts[(y - b.y0) * w + x - b.x0];
      }
    }
    return chunk.code[i];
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
        if (this.layouts.size > 1_024) this.layouts.clear();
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
    return this.lastLayout!.blds[(code >> 3) - 1];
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
          const tag = blds.push(b) << 3;
          for (let y = cy0; y < cy1; y++) {
            for (let x = cx0; x < cx1; x++) {
              const i = (y - y0) * LAYOUT + (x - x0);
              // Where footprints overlap, the first building listed wins, as in buildingAt.
              if (!code[i]) code[i] = tag | (onRing(b, x, y) ? (isDoor(b, x, y) ? DOOR : WALL) : UNPLANNED);
            }
          }
        }
      }
    }
    return { x0, y0, code, blds, surface: new Uint8Array(LAYOUT * LAYOUT), cover: new Uint8Array(LAYOUT * LAYOUT) };
  }

  /** The intact building a cell is inside of (floor, doorway or breach), if any. */
  inside(x: number, y: number, upto = this.hits.length): Building | null {
    if ((x | 0) === x && (y | 0) === y) {
      const code = this.layout(x, y);
      if (!code) return null;
      const b = this.layoutBuilding(code);
      if (this.collapsed(b, upto)) return null;
      const kind = code & KIND;
      if (kind === FLOOR || kind === DOOR) return b;
      const hp = kind === WALL ? b.wallHp : PARTITION_HP;
      return this.hits.length && this.damageAt(x, y, upto) >= hp ? b : null;
    }
    const c = this.cellAt(x, y, upto);
    return c.kind === 'floor' || c.kind === 'door' || c.kind === 'hole' ? c.building : null;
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
        if (this.water.size > 4_096) this.water.clear();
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
