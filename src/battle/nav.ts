// Movement and line of sight through the city.
//  - Movers fly: straight lines, buildings don't matter.
//  - Everyone else walks an 8-connected 1 m grid (diagonals cost the same as
//    straight steps, matching the Chebyshev ranges). Walls block; doors and
//    holes don't. Units that can break a wall in one blow may crash through it
//    at extra cost, leaving a hole.
//  - Sight is blocked by intact walls (doors count as closed).

import { cheb } from '../core/scale';
import { BLOCK, buildingsInBlock, onRing } from '../world/city';
import { WALL, type CityState } from './structures';
import type { P } from './types';

export interface MoveProfile {
  fly: boolean;
  aquatic: boolean;
  /** Structural damage the unit deals when it barrels into a wall; 0 if it can't. */
  breakPower: number;
}

export interface PathResult {
  /** Waypoints including start and end; straight segments between them. */
  path: P[];
  cost: number;
  /** Wall cells smashed on the way. */
  breaks: P[];
}

const WALL_BREAK_COST = 3;
const DIRS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const DX = Int32Array.from(DIRS, (d) => d[0]);
const DY = Int32Array.from(DIRS, (d) => d[1]);

/** Cost of stepping onto (x, y): 0 means impassable. */
export function stepCost(city: CityState, prof: MoveProfile, x: number, y: number): number {
  if (!city.inBounds(x, y)) return 0;
  if ((x | 0) !== x || (y | 0) !== y) return stepCostAt(city, prof, x, y);
  const code = city.layout(x, y);
  // Inside a building's footprint it's floor, whatever the ground underneath.
  if (!code) return !prof.aquatic && city.isWater(x, y) ? 0 : 1;
  // Floors and doorways stay passable whatever happens to the building.
  if ((code & 3) !== WALL) return 1;
  if (!city.hits.length) return prof.breakPower > 0 && prof.breakPower >= city.layoutBuilding(code).wallHp ? WALL_BREAK_COST : 0;
  const b = city.layoutBuilding(code);
  if (city.collapsed(b)) return 1;
  const left = b.wallHp - city.damageAt(x, y);
  if (left <= 0) return 1; // breached
  return prof.breakPower > 0 && prof.breakPower >= left ? WALL_BREAK_COST : 0;
}

/** `stepCost` for points off the 1 m grid. */
function stepCostAt(city: CityState, prof: MoveProfile, x: number, y: number): number {
  const c = city.cell(x, y);
  if (c.kind === 'wall') return prof.breakPower > 0 && prof.breakPower >= city.wallLeft(c.building!, x, y) ? WALL_BREAK_COST : 0;
  if (c.kind === 'open' && !prof.aquatic && city.isWater(x, y)) return 0;
  return 1;
}

/** Cell i of n along the grid line from a to b. */
const lineCell = (a: P, b: P, n: number, i: number): P => ({
  x: a.x + Math.round(((b.x - a.x) * i) / n),
  y: a.y + Math.round(((b.y - a.y) * i) / n),
});

function straight(city: CityState, prof: MoveProfile, a: P, b: P, maxCost: number): PathResult | null {
  const n = cheb(a.x, a.y, b.x, b.y);
  let cost = 0;
  const breaks: P[] = [];
  let prev = a;
  for (let i = 1; i <= n; i++) {
    const c = lineCell(a, b, n, i);
    const k = stepCost(city, prof, c.x, c.y);
    if (!k) return null;
    if (c.x !== prev.x && c.y !== prev.y && !stepCost(city, prof, c.x, prev.y) && !stepCost(city, prof, prev.x, c.y)) return null;
    if (k === WALL_BREAK_COST) breaks.push(c);
    cost += k;
    if (cost > maxCost) return null;
    prev = c;
  }
  return { path: [a, b], cost, breaks };
}

/** Binary min-heap of node ids, in typed arrays that are kept between searches. */
class Heap {
  private ids = new Int32Array(1024);
  private pri = new Float64Array(1024);
  size = 0;
  clear(): void {
    this.size = 0;
  }
  push(id: number, p: number): void {
    if (this.size === this.ids.length) {
      const ids = new Int32Array(this.size * 2);
      const pri = new Float64Array(this.size * 2);
      ids.set(this.ids);
      pri.set(this.pri);
      this.ids = ids;
      this.pri = pri;
    }
    const ids = this.ids;
    const pri = this.pri;
    let i = this.size++;
    while (i > 0) {
      const up = (i - 1) >> 1;
      if (pri[up] <= p) break;
      ids[i] = ids[up];
      pri[i] = pri[up];
      i = up;
    }
    ids[i] = id;
    pri[i] = p;
  }
  pop(): number {
    const ids = this.ids;
    const pri = this.pri;
    const top = ids[0];
    const n = --this.size;
    const lastId = ids[n];
    const lastP = pri[n];
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && pri[c + 1] < pri[c]) c++;
        if (pri[c] >= lastP) break;
        ids[i] = ids[c];
        pri[i] = pri[c];
        i = c;
      }
      ids[i] = lastId;
      pri[i] = lastP;
    }
    return top;
  }
}
const heap = new Heap();

// Search buffers, reused between calls to keep garbage down.
let cap = 0;
let xs = new Int32Array(0);
let ys = new Int32Array(0);
let gs = new Float64Array(0);
let par = new Int32Array(0);
let closed = new Uint8Array(0);
function ensure(limit: number): void {
  if (limit <= cap) return;
  cap = limit;
  xs = new Int32Array(cap);
  ys = new Int32Array(cap);
  gs = new Float64Array(cap);
  par = new Int32Array(cap);
  closed = new Uint8Array(cap);
}
// Open-addressing hash from cell to node index; stamped per search so it never needs clearing.
const TABLE = 1 << 17;
const tx = new Int32Array(TABLE);
const ty = new Int32Array(TABLE);
const tidx = new Int32Array(TABLE);
const tstamp = new Int32Array(TABLE);
let generation = 0;

/**
 * Cheapest route from a to goal costing at most maxCost. With `partial`, if the
 * goal can't be reached, returns the reachable spot closest to it instead.
 */
export function findPath(
  city: CityState, prof: MoveProfile, a: P, goal: P, maxCost: number,
  opts: { partial?: boolean; nodeLimit?: number } = {},
): PathResult | null {
  const d = cheb(a.x, a.y, goal.x, goal.y);
  if (d === 0) return { path: [a], cost: 0, breaks: [] };
  if (prof.fly) {
    if (d <= maxCost) return { path: [a, goal], cost: d, breaks: [] };
    if (!opts.partial) return null;
    const k = Math.floor(maxCost) / d;
    const end = { x: Math.round(a.x + (goal.x - a.x) * k), y: Math.round(a.y + (goal.y - a.y) * k) };
    return { path: [a, end], cost: cheb(a.x, a.y, end.x, end.y), breaks: [] };
  }
  if (d <= maxCost) {
    const s = straight(city, prof, a, goal, maxCost);
    if (s) return s;
  } else if (!opts.partial) {
    return null;
  }

  const limit = Math.min(opts.nodeLimit ?? 60_000, TABLE / 2);
  ensure(limit);
  const gen = ++generation;
  const MASK = TABLE - 1;
  const gx = goal.x;
  const gy = goal.y;
  const partial = !!opts.partial;
  /** Is (x, y) in the node table yet? */
  const found = (x: number, y: number): boolean => {
    let s = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663)) & MASK;
    while (tstamp[s] === gen) {
      if (tx[s] === x && ty[s] === y) return true;
      s = (s + 1) & MASK;
    }
    return false;
  };
  let full = false;

  heap.clear();
  let count = 1;
  xs[0] = a.x;
  ys[0] = a.y;
  gs[0] = 0;
  par[0] = -1;
  closed[0] = 0;
  const k0 = (Math.imul(a.x, 73856093) ^ Math.imul(a.y, 19349663)) & MASK;
  tstamp[k0] = gen;
  tx[k0] = a.x;
  ty[k0] = a.y;
  tidx[k0] = 0;
  heap.push(0, cheb(a.x, a.y, gx, gy));
  let best = 0;
  let bestH = cheb(a.x, a.y, gx, gy);
  const costs = new Int32Array(8);
  while (heap.size) {
    const i = heap.pop();
    if (closed[i]) continue;
    closed[i] = 1;
    const x = xs[i];
    const y = ys[i];
    const hi = cheb(x, y, gx, gy);
    if (hi === 0) return reconstruct(city, xs, ys, par, i, gs[i]);
    if (hi < bestH) {
      bestH = hi;
      best = i;
    }
    for (let k = 0; k < 8; k++) costs[k] = stepCost(city, prof, x + DX[k], y + DY[k]);
    const gi = gs[i];
    for (let k = 0; k < 8; k++) {
      const c = costs[k];
      if (!c) continue;
      const dx = DX[k];
      const dy = DY[k];
      // No squeezing diagonally between two blocked cells.
      if (k >= 4 && !costs[dx > 0 ? 0 : 1] && !costs[dy > 0 ? 2 : 3]) continue;
      const ng = gi + c;
      if (ng > maxCost) continue;
      const nx = x + dx;
      const ny = y + dy;
      const nh = cheb(nx, ny, gx, gy);
      if (!partial && ng + nh > maxCost) continue;
      // Find the cell in the open-addressed table (entries from earlier searches count as empty).
      let s = (Math.imul(nx, 73856093) ^ Math.imul(ny, 19349663)) & MASK;
      while (tstamp[s] === gen && (tx[s] !== nx || ty[s] !== ny)) s = (s + 1) & MASK;
      let j: number;
      if (tstamp[s] !== gen) {
        if (count >= limit) {
          if (!full) {
            full = true;
            // No new cell can be reached from now on, so without the goal among those found there's no route.
            if (!partial && !found(gx, gy)) return null;
          }
          // Searching on would only shorten routes to cells already found. Head for the one nearest the goal.
          if (partial) {
            const n = nearest(count, gx, gy);
            return n ? reconstruct(city, xs, ys, par, n, gs[n]) : null;
          }
          continue;
        }
        j = count++;
        tstamp[s] = gen;
        tx[s] = nx;
        ty[s] = ny;
        tidx[s] = j;
        xs[j] = nx;
        ys[j] = ny;
        gs[j] = ng;
        par[j] = i;
        closed[j] = 0;
      } else {
        j = tidx[s];
        if (closed[j] || ng >= gs[j]) continue;
        gs[j] = ng;
        par[j] = i;
      }
      heap.push(j, ng + nh * 1.001);
    }
  }
  return partial && best !== 0 ? reconstruct(city, xs, ys, par, best, gs[best]) : null;
}

/** The node nearest (gx, gy), the cheapest to reach of any that are equally near. */
function nearest(count: number, gx: number, gy: number): number {
  let best = 0;
  let bestH = Infinity;
  let bestG = Infinity;
  for (let j = 0; j < count; j++) {
    const h = cheb(xs[j], ys[j], gx, gy);
    if (h < bestH || (h === bestH && gs[j] < bestG)) {
      best = j;
      bestH = h;
      bestG = gs[j];
    }
  }
  return best;
}

function reconstruct(city: CityState, xs: Int32Array, ys: Int32Array, par: Int32Array, end: number, cost: number): PathResult {
  const cells: P[] = [];
  for (let i = end; i !== -1; i = par[i]) cells.push({ x: xs[i], y: ys[i] });
  cells.reverse();
  const path: P[] = [cells[0]];
  const breaks: P[] = [];
  for (let i = 1; i < cells.length; i++) {
    const c = cells[i];
    if (city.cell(c.x, c.y).kind === 'wall') breaks.push(c);
    const next = cells[i + 1];
    const p = cells[i - 1];
    if (!next || next.x - c.x !== c.x - p.x || next.y - c.y !== c.y - p.y) path.push(c);
  }
  return { path, cost, breaks };
}

export interface Flood {
  x0: number;
  y0: number;
  size: number;
  /** Cheapest cost to each cell in the window, or -1 if unreachable. */
  cost: Int32Array;
}

/** Every cell reachable within maxCost (for drawing where a walker can go). */
export function flood(city: CityState, prof: MoveProfile, a: P, maxCost: number): Flood {
  const R = Math.floor(maxCost);
  const size = 2 * R + 1;
  const x0 = a.x - R;
  const y0 = a.y - R;
  const cost = new Int32Array(size * size).fill(-1);
  const buckets: number[][] = Array.from({ length: R + WALL_BREAK_COST + 1 }, () => []);
  cost[R * size + R] = 0;
  buckets[0].push(R * size + R);
  const passable = new Int8Array(size * size).fill(-1);
  const pass = (cx: number, cy: number): number => {
    const idx = cy * size + cx;
    if (passable[idx] < 0) passable[idx] = stepCost(city, prof, x0 + cx, y0 + cy);
    return passable[idx];
  };
  for (let c = 0; c <= R; c++) {
    const bucket = buckets[c];
    for (let n = 0; n < bucket.length; n++) {
      const idx = bucket[n];
      if (cost[idx] !== c) continue;
      const cx = idx % size;
      const cy = (idx - cx) / size;
      for (let k = 0; k < 8; k++) {
        const [dx, dy] = DIRS[k];
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const step = pass(nx, ny);
        if (!step) continue;
        if (k >= 4 && !pass(cx + dx, cy) && !pass(cx, cy + dy)) continue;
        const nc = c + step;
        if (nc > R) continue;
        const nidx = ny * size + nx;
        if (cost[nidx] !== -1 && cost[nidx] <= nc) continue;
        cost[nidx] = nc;
        buckets[nc].push(nidx);
      }
    }
  }
  return { x0, y0, size, cost };
}

/**
 * Can someone at `a` see the cell `b`? Intact walls block (doors are closed);
 * holes and collapsed buildings don't. The endpoint cells themselves never block.
 */
export function lineOfSight(city: CityState, a: P, b: P, upto = city.hits.length): boolean {
  const n = cheb(a.x, a.y, b.x, b.y);
  if (n <= 1) return true;
  const ax = a.x + 0.5;
  const ay = a.y + 0.5;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  // Split the segment where it crosses block boundaries, then test the buildings in each block.
  const ts = [0, 1];
  if (dx) for (let k = Math.ceil(Math.min(ax, ax + dx) / BLOCK); k * BLOCK <= Math.max(ax, ax + dx); k++) ts.push((k * BLOCK - ax) / dx);
  if (dy) for (let k = Math.ceil(Math.min(ay, ay + dy) / BLOCK); k * BLOCK <= Math.max(ay, ay + dy); k++) ts.push((k * BLOCK - ay) / dy);
  ts.sort((p, q) => p - q);
  for (let j = 0; j + 1 < ts.length; j++) {
    if (ts[j + 1] - ts[j] < 1e-9) continue;
    const tm = (ts[j] + ts[j + 1]) / 2;
    const list = buildingsInBlock(Math.floor((ax + dx * tm) / BLOCK), Math.floor((ay + dy * tm) / BLOCK), city.seed);
    for (const bd of list) {
      // Slab test against the footprint, padded so we catch cells the grid line clips.
      let t0 = 0;
      let t1 = 1;
      const slab = (o: number, d: number, lo: number, hi: number): boolean => {
        if (Math.abs(d) < 1e-12) return o >= lo && o <= hi;
        let u0 = (lo - o) / d;
        let u1 = (hi - o) / d;
        if (u0 > u1) [u0, u1] = [u1, u0];
        t0 = Math.max(t0, u0);
        t1 = Math.min(t1, u1);
        return t0 <= t1;
      };
      if (!slab(ax, dx, bd.x0 - 1, bd.x1 + 1) || !slab(ay, dy, bd.y0 - 1, bd.y1 + 1)) continue;
      if (city.collapsed(bd, upto)) continue;
      const i0 = Math.max(1, Math.floor(t0 * n) - 1);
      const i1 = Math.min(n - 1, Math.ceil(t1 * n) + 1);
      for (let i = i0; i <= i1; i++) {
        const c = lineCell(a, b, n, i);
        if (c.x < bd.x0 || c.x >= bd.x1 || c.y < bd.y0 || c.y >= bd.y1 || !onRing(bd, c.x, c.y)) continue;
        if (!city.wallBroken(bd, c.x, c.y, upto)) return false;
      }
    }
  }
  return true;
}

/**
 * Follow a route for at most `budget` movement, stopping early where `stop` says
 * so. Returns the cells walked (the start included) and the route up to there.
 */
export function walkPath(city: CityState, prof: MoveProfile, route: PathResult, budget: number, stop?: (p: P) => boolean): { cells: P[]; result: PathResult } {
  const cells: P[] = [route.path[0]];
  const breaks: P[] = [];
  let cost = 0;
  outer: for (let w = 1; w < route.path.length; w++) {
    const a = route.path[w - 1];
    const b = route.path[w];
    const n = cheb(a.x, a.y, b.x, b.y);
    for (let i = 1; i <= n; i++) {
      const c = lineCell(a, b, n, i);
      const k = prof.fly ? 1 : stepCost(city, prof, c.x, c.y);
      if (!k || cost + k > budget) break outer;
      cost += k;
      if (k === WALL_BREAK_COST) breaks.push(c);
      cells.push(c);
      if (stop?.(c)) break outer;
    }
  }
  return { cells, result: { path: compress(cells), cost, breaks } };
}

/** Drop the interior points of straight runs. */
function compress(cells: P[]): P[] {
  const out: P[] = [cells[0]];
  for (let i = 1; i < cells.length; i++) {
    const c = cells[i];
    const p = cells[i - 1];
    const next = cells[i + 1];
    if (!next || next.x - c.x !== c.x - p.x || next.y - c.y !== c.y - p.y) out.push(c);
  }
  return out;
}

/** Walk a straight line from a for up to `dist` cells, stopping at anything impassable. */
export function castLine(city: CityState, prof: MoveProfile, a: P, toward: P, dist: number): { end: P; breaks: P[] } {
  const n = Math.max(1, cheb(a.x, a.y, toward.x, toward.y));
  const steps = Math.min(n, Math.floor(dist));
  let end = a;
  const breaks: P[] = [];
  for (let i = 1; i <= steps; i++) {
    const c = lineCell(a, toward, n, i);
    const k = stepCost(city, prof, c.x, c.y);
    if (!k) break;
    if (k === WALL_BREAK_COST) breaks.push(c);
    end = c;
  }
  return { end, breaks };
}
