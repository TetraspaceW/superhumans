// Movement and line of sight through the city.
//  - Movers fly: straight Euclidean lines, buildings don't matter.
//  - Everyone else walks an 8-connected 1 m grid (diagonal steps cost √2 times
//    a straight step, matching Euclidean distance). Walls block; doors and
//    holes don't. Units that can break a wall in one blow may crash through it
//    at extra cost, leaving a hole.
//  - Sight is blocked by intact walls, doorways and partition walls (inside
//    buildings, the ones that don't hold anything up), and by trees, hedges and
//    fences. Shots go straight through all of those but the walls. An aircraft
//    up in the air is over all of it, so only a roof or a tree overhead hides it.
//  - Terrain left by Shakers costs walkers extra (wading a flood, slogging
//    through marsh) or stops them (crags, fissures), and can block sight.
//  - Cars and bikes drive: they keep out of buildings altogether, doors and
//    breaches included, need room either side for how wide they are, and go
//    at half speed off the road.

import { cheb, euclid, octile } from '../core/scale';
import { BLOCK, COVER_SLOW, Cover, PARTITION_HP, Part, buildingsInBlock, isPaved, planOf } from '../world/city';
import { blockedAt, groundBlocksSight, groundCost, groundDeflects, slowZones } from './fields';
import { KIND, PARTITION, Surface, WALL, type CityState } from './structures';
import type { P } from './types';

export interface MoveProfile {
  fly: boolean;
  aquatic: boolean;
  /** Structural damage the unit deals when it barrels into a wall; 0 if it can't. */
  breakPower: number;
  /** On wheels: keeps out of buildings, and off the road it's slow going. */
  wheels?: boolean;
  /** Cells either side that have to be clear of buildings (and water, if it can't float): room for how wide it is. */
  clearance?: number;
}

export interface PathResult {
  /** Waypoints including start and end; straight segments between them. */
  path: P[];
  cost: number;
  /** Wall cells smashed on the way. */
  breaks: P[];
}

const WALL_BREAK_COST = 3;
/** Movement cost per metre on unpaved ground (grass, yards, parks, countryside); sidewalks and roads cost 1. */
export const GRASS_COST = 1.25;
/** The same for anything on wheels: across lawns, parks and fields at half speed. */
export const OFFROAD_COST = 2;
/** Float tolerance when comparing accumulated Euclidean/octile path costs against a budget. */
const COST_EPS = 1e-9;
const DIRS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
const DX = Int32Array.from(DIRS, (d) => d[0]);
const DY = Int32Array.from(DIRS, (d) => d[1]);

/** Is there room round cell (x, y) for something `prof.clearance` cells either side of it? */
function roomAround(city: CityState, prof: MoveProfile, x: number, y: number): boolean {
  const c = prof.clearance!;
  for (let dy = -c; dy <= c; dy++) {
    for (let dx = -c; dx <= c; dx++) {
      if (!dx && !dy) continue;
      const nx = x + dx;
      const ny = y + dy;
      if (!city.inBounds(nx, ny) || city.built(nx, ny) || (!prof.aquatic && city.isWater(nx, ny))) return false;
    }
  }
  return true;
}

/** Cost of stepping onto (x, y): 0 means impassable. */
export function stepCost(city: CityState, prof: MoveProfile, x: number, y: number): number {
  if (!city.inBounds(x, y)) return 0;
  if ((x | 0) !== x || (y | 0) !== y) return stepCostAt(city, prof, x, y);
  if (prof.clearance && !roomAround(city, prof, x, y)) return 0;
  if (prof.wheels && city.built(x, y)) return 0;
  const code = prof.wheels ? 0 : city.layout(x, y);
  let cost = 1;
  if (!code) {
    // Inside a building's footprint it's floor, whatever the ground underneath.
    const s = city.surface(x, y);
    if (s === Surface.Water) {
      if (!prof.aquatic) return 0;
    } else if (s === Surface.Grass) {
      cost = prof.wheels ? OFFROAD_COST : GRASS_COST;
      const slow = COVER_SLOW[city.coverStanding(x, y)];
      if (slow) cost += slow;
    }
  } else if ((code & KIND) === WALL || (code & KIND) === PARTITION) {
    // Floors and doorways stay passable whatever happens to the building.
    const b = city.layoutBuilding(code);
    const hp = (code & KIND) === PARTITION ? PARTITION_HP : b.wallHp;
    if (!city.hits.length) {
      if (!(prof.breakPower > 0 && prof.breakPower >= hp)) return 0;
      cost = WALL_BREAK_COST;
    } else {
      if (!city.collapsed(b)) {
        const left = hp - city.damageAt(x, y);
        if (left > 0) {
          if (!(prof.breakPower > 0 && prof.breakPower >= left)) return 0;
          cost = WALL_BREAK_COST;
        }
      }
    }
  }
  if (!city.ground.length) return cost;
  const extra = groundCost(city.ground, x, y, prof.aquatic);
  return extra < 0 ? 0 : cost + extra;
}

/** `stepCost` for points off the 1 m grid. */
function stepCostAt(city: CityState, prof: MoveProfile, x: number, y: number): number {
  const c = city.cell(x, y);
  let cost = 1;
  if (prof.wheels && c.kind !== 'open') return 0;
  if (prof.clearance && !roomAround(city, prof, Math.floor(x), Math.floor(y))) return 0;
  if (c.kind === 'wall') {
    if (!(prof.breakPower > 0 && prof.breakPower >= city.wallLeft(c.building!, x, y))) return 0;
    cost = WALL_BREAK_COST;
  } else if (c.kind === 'open') {
    // Inside a building's footprint it's floor, whatever the ground underneath.
    if (city.isWater(x, y)) {
      if (!prof.aquatic) return 0;
    } else if (!isPaved(Math.floor(x), Math.floor(y), city.seed)) {
      cost = prof.wheels ? OFFROAD_COST : GRASS_COST;
      const slow = COVER_SLOW[city.coverStanding(Math.floor(x), Math.floor(y))];
      if (slow) cost += slow;
    }
  }
  if (!city.ground.length) return cost;
  const extra = groundCost(city.ground, x, y, prof.aquatic);
  return extra < 0 ? 0 : cost + extra;
}

/** Did a step costing k onto c smash through a wall? (Wading can cost as much as smashing.) */
const smashes = (city: CityState, k: number, c: P): boolean => k >= WALL_BREAK_COST && city.cell(c.x, c.y).kind === 'wall';

/** Cell i of n along the grid line from a to b. */
const lineCell = (a: P, b: P, n: number, i: number): P => ({
  x: a.x + Math.round(((b.x - a.x) * i) / n),
  y: a.y + Math.round(((b.y - a.y) * i) / n),
});

function straight(city: CityState, prof: MoveProfile, a: P, b: P, maxCost: number): PathResult | null {
  const n = cheb(a.x, a.y, b.x, b.y);
  const lim = maxCost + COST_EPS;
  let cost = 0;
  const breaks: P[] = [];
  let prev = a;
  for (let i = 1; i <= n; i++) {
    const c = lineCell(a, b, n, i);
    const k = stepCost(city, prof, c.x, c.y);
    if (!k) return null;
    const diag = c.x !== prev.x && c.y !== prev.y;
    if (diag && !stepCost(city, prof, c.x, prev.y) && !stepCost(city, prof, prev.x, c.y)) return null;
    if (smashes(city, k, c)) breaks.push(c);
    cost += diag ? k * Math.SQRT2 : k;
    if (cost > lim) return null;
    prev = c;
  }
  return { path: [{ x: a.x, y: a.y }, { x: b.x, y: b.y }], cost, breaks };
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
/** What smashing walls on its way to each cell counts against it, once a search has settled (see SMASH_PENALTY). */
let pen = new Float64Array(0);
function ensure(limit: number): void {
  if (limit > cap) {
    cap = limit;
    xs = new Int32Array(cap);
    ys = new Int32Array(cap);
    gs = new Float64Array(cap);
    par = new Int32Array(cap);
    closed = new Uint8Array(cap);
    pen = new Float64Array(cap);
  }
}

/**
 * What a search knows about the cells of a 64 m chunk: which node each is (−1 if none yet), and what stepping onto
 * it costs (NaN until asked; a cell is asked about once for each of its neighbours the search looks at, so this
 * saves working it out up to eight times over). Kept between searches and wiped by the first search to touch it.
 */
interface Cells {
  search: number;
  node: Int32Array;
  cost: Float64Array;
}
const CHUNK = 64;
const cellChunks = new Map<number, Cells>();
let generation = 0;
let lastKey = NaN;
let lastCells: Cells | null = null;

function cellsAt(kx: number, ky: number, gen: number): Cells {
  const key = (kx + 4096) * 8192 + (ky + 4096);
  if (key === lastKey && lastCells!.search === gen) return lastCells!;
  let c = cellChunks.get(key);
  if (!c) {
    c = { search: 0, node: new Int32Array(CHUNK * CHUNK), cost: new Float64Array(CHUNK * CHUNK) };
    cellChunks.set(key, c);
  }
  if (c.search !== gen) {
    c.search = gen;
    c.node.fill(-1);
    c.cost.fill(NaN);
  }
  lastKey = key;
  lastCells = c;
  return c;
}

export interface PathOpts {
  /** If the goal can't be reached, route to the reachable spot closest to it instead. */
  partial?: boolean;
  /** Most cells to look at before giving up (default 60 000). */
  nodeLimit?: number;
  /**
   * Cells to look at in search of the cheapest route before settling for one
   * that's nearly as cheap (see findPath). By default it never settles.
   */
  exactNodes?: number;
  /** Cells shared between several searches: this one looks at no more than are left, and uses them up. */
  budget?: { nodes: number };
}

/**
 * How a search that has settled gets greedier: once it has looked at this many
 * times `exactNodes` cells, it weights its guide (grid distance) by this much.
 * First as if all the ground were grass, then more, for walks that keep
 * running into walls.
 */
const SETTLE: [number, number][] = [[1, GRASS_COST], [3, 2.5]];
/**
 * A settled search meets buildings head-on, and would rather smash straight
 * through than step round (it can't see that edging round them sooner would
 * have cost nothing). So when ordering its cells it counts this much extra for
 * every wall smashed (or any step as dear) on the way, which about halves the
 * extra walls it smashes compared with the cheapest route. What a route costs
 * is unchanged.
 */
const SMASH_PENALTY = 2;

/**
 * Cheapest route from a to goal costing at most maxCost (see PathOpts).
 *
 * With `exactNodes`, long walks settle for a route that's nearly the cheapest.
 * A* guided by grid distance only knows its route is the cheapest once it has
 * ruled out every cell that might do better, and since grass costs more than
 * that guide assumes, a few hundred metres out that's most of the
 * neighbourhood. So after `exactNodes` cells it starts trusting the guide as
 * if all the ground were grass, which heads for the goal and finds a route a
 * few per cent dearer than the cheapest. If walls keep getting in the way, as
 * they do for someone walking round the core's office blocks, it gets
 * greedier still (see SETTLE and SMASH_PENALTY).
 */
export function findPath(city: CityState, prof: MoveProfile, a: P, goal: P, maxCost: number, opts: PathOpts = {}): PathResult | null {
  if (a.x === goal.x && a.y === goal.y) return { path: [{ x: a.x, y: a.y }], cost: 0, breaks: [] };
  if (prof.fly) {
    const eu = euclid(a.x, a.y, goal.x, goal.y);
    if (eu <= maxCost + COST_EPS) return { path: [{ x: a.x, y: a.y }, { x: goal.x, y: goal.y }], cost: eu, breaks: [] };
    if (!opts.partial) return null;
    const k = maxCost / eu;
    const dx = (goal.x - a.x) * k;
    const dy = (goal.y - a.y) * k;
    let end = { x: a.x + Math.round(dx), y: a.y + Math.round(dy) };
    let cost = euclid(a.x, a.y, end.x, end.y);
    if (cost > maxCost + COST_EPS) {
      end = { x: a.x + Math.trunc(dx), y: a.y + Math.trunc(dy) };
      cost = euclid(a.x, a.y, end.x, end.y);
    }
    if (end.x === a.x && end.y === a.y) return null;
    return { path: [{ x: a.x, y: a.y }, end], cost, breaks: [] };
  }
  const oct = octile(a.x, a.y, goal.x, goal.y);
  if (oct <= maxCost + COST_EPS) {
    // Straight ahead is optimal if every step is clear cost-1 ground (matching octile distance).
    const s = straight(city, prof, a, goal, maxCost);
    if (s && s.breaks.length === 0 && s.cost <= oct + COST_EPS) return s;
  } else if (!opts.partial) {
    return null;
  }
  const limit = Math.min(opts.nodeLimit ?? 60_000, opts.budget?.nodes ?? Infinity);
  if (limit < 1) return null;
  const { end, closest, nodes } = search(city, prof, a, goal, maxCost, !!opts.partial, limit, opts.exactNodes ?? Infinity);
  if (opts.budget) opts.budget.nodes -= nodes;
  const last = end >= 0 ? end : opts.partial && closest !== 0 ? closest : -1;
  return last < 0 ? null : toRoute(city, trace(last), gs[last]);
}

/**
 * A* from a to goal, settling after `exactNodes` cells (see findPath). Returns
 * the goal's node (-1 if it wasn't reached), the node that got closest, and
 * how many cells it looked at.
 */
function search(
  city: CityState, prof: MoveProfile, a: P, goal: P, maxCost: number, partial: boolean, limit: number, exactNodes: number,
): { end: number; closest: number; nodes: number } {
  ensure(limit);
  const gen = ++generation;
  if (cellChunks.size > 96) {
    cellChunks.clear();
    lastCells = null;
    lastKey = NaN;
  }
  const gx = goal.x;
  const gy = goal.y;
  const lim = maxCost + COST_EPS;
  const h = heuristic(city, prof, goal);
  // Ties go to the cell nearer the goal.
  let weight = 1.001;
  let stage = 0;
  let settleAt = exactNodes;
  heap.clear();
  let count = 1;
  xs[0] = a.x;
  ys[0] = a.y;
  gs[0] = 0;
  par[0] = -1;
  closed[0] = 0;
  pen[0] = 0;
  cellsAt(a.x >> 6, a.y >> 6, gen).node[((a.y & 63) << 6) | (a.x & 63)] = 0;
  heap.push(0, 0);
  let closest = 0;
  let bestD = (a.x - gx) ** 2 + (a.y - gy) ** 2;
  const costs = new Float64Array(8);
  // Where each neighbour's entry is: its chunk and its index there.
  const near: Cells[] = [];
  const at = new Int32Array(8);
  while (heap.size) {
    if (count >= settleAt && stage < SETTLE.length) {
      // Get greedier, and put the open cells back in order by the new weighting.
      weight = SETTLE[stage][1];
      settleAt = stage + 1 < SETTLE.length ? exactNodes * SETTLE[stage + 1][0] : Infinity;
      stage++;
      heap.clear();
      for (let j = 0; j < count; j++) if (!closed[j]) heap.push(j, gs[j] + pen[j] + weight * (h ? h(xs[j], ys[j]) : octile(xs[j], ys[j], gx, gy)));
      continue;
    }
    const i = heap.pop();
    if (closed[i]) continue;
    closed[i] = 1;
    const x = xs[i];
    const y = ys[i];
    const d2 = (x - gx) ** 2 + (y - gy) ** 2;
    if (d2 === 0) return { end: i, closest, nodes: count };
    if (d2 < bestD) {
      bestD = d2;
      closest = i;
    }
    const kx = x >> 6;
    const ky = y >> 6;
    const here = cellsAt(kx, ky, gen);
    // Away from the chunk's edges, every neighbour is in the same chunk.
    const inner = ((x + 1) & 63) > 1 && ((y + 1) & 63) > 1;
    for (let k = 0; k < 8; k++) {
      const nx = x + DX[k];
      const ny = y + DY[k];
      const cells = inner || (nx >> 6 === kx && ny >> 6 === ky) ? here : cellsAt(nx >> 6, ny >> 6, gen);
      const ci = ((ny & 63) << 6) | (nx & 63);
      let c = cells.cost[ci];
      if (c !== c) c = cells.cost[ci] = stepCost(city, prof, nx, ny);
      costs[k] = c;
      near[k] = cells;
      at[k] = ci;
    }
    const gi = gs[i];
    for (let k = 0; k < 8; k++) {
      const c = costs[k];
      if (!c) continue;
      const dx = DX[k];
      const dy = DY[k];
      // No squeezing diagonally between two blocked cells.
      if (k >= 4 && !costs[dx > 0 ? 0 : 1] && !costs[dy > 0 ? 2 : 3]) continue;
      const ng = gi + (k >= 4 ? c * Math.SQRT2 : c);
      if (ng > lim) continue;
      const node = near[k].node;
      let j = node[at[k]];
      if (j >= 0 && (closed[j] || ng >= gs[j] - 1e-12)) continue;
      const nx = x + dx;
      const ny = y + dy;
      const nh = h ? h(nx, ny) : octile(nx, ny, gx, gy);
      if (!partial && ng + nh > lim) continue;
      if (j < 0) {
        if (count >= limit) continue;
        j = count++;
        node[at[k]] = j;
        xs[j] = nx;
        ys[j] = ny;
        closed[j] = 0;
      }
      gs[j] = ng;
      par[j] = i;
      pen[j] = stage && c >= WALL_BREAK_COST ? pen[i] + SMASH_PENALTY : pen[i];
      heap.push(j, ng + pen[j] + nh * weight);
    }
  }
  return { end: -1, closest, nodes: count };
}

/**
 * A lower bound on the cost from (x, y) to the goal. Grid distance, plus what
 * any route must pay to cross slow ground: to reach a goal inside a flood you
 * have to wade at least from its edge, and to leave one you have to wade out.
 * Without this, a big flood would have the search fill in everything around it.
 */
function heuristic(city: CityState, prof: MoveProfile, goal: P): ((x: number, y: number) => number) | null {
  const zones = city.ground.length ? slowZones(city.ground, prof.aquatic) : [];
  if (!zones.length) return null;
  // Cells of the zone a route must step onto to reach the goal from outside it (0 if the goal is outside).
  const into = zones.map((z) => {
    const c = cheb(goal.x, goal.y, z.x, z.y);
    return c <= z.r ? z.r - c + 1 : 0;
  });
  return (x, y) => {
    const d = octile(x, y, goal.x, goal.y);
    let v = d;
    for (let i = 0; i < zones.length; i++) {
      const z = zones[i];
      const c = cheb(x, y, z.x, z.y);
      // Cells of the zone still to cross on the way out of it.
      const out = c <= z.r ? z.r - c : -1;
      const steps = out < 0 ? into[i] : into[i] ? Math.min(d, out + into[i]) : out;
      v += z.extra * steps;
    }
    return v;
  };
}

/** The cells the last search walked from its start to `end`. */
function trace(end: number): P[] {
  const cells: P[] = [];
  for (let i = end; i !== -1; i = par[i]) cells.push({ x: xs[i], y: ys[i] });
  return cells.reverse();
}

/** The route along these cells (from the start), noting the walls smashed. */
function toRoute(city: CityState, cells: P[], cost: number): PathResult {
  const breaks: P[] = [];
  for (let i = 1; i < cells.length; i++) if (city.cell(cells[i].x, cells[i].y).kind === 'wall') breaks.push(cells[i]);
  return { path: compress(cells), cost, breaks };
}

export interface Flood {
  x0: number;
  y0: number;
  size: number;
  /** Cheapest cost to each cell in the window, or -1 if unreachable. */
  cost: Float64Array;
}

// Reusable scratch buffers for `flood()` so repeated floods don't churn megabytes of typed arrays.
const floodHeap = new Heap();
let floodPass = new Float64Array(0);
let floodClosed = new Uint8Array(0);

/** Every cell reachable within maxCost (for drawing where a walker can go). */
export function flood(city: CityState, prof: MoveProfile, a: P, maxCost: number): Flood {
  const R = Math.floor(maxCost);
  const lim = maxCost + COST_EPS;
  const size = 2 * R + 1;
  const cells = size * size;
  const x0 = a.x - R;
  const y0 = a.y - R;
  const cost = new Float64Array(cells);
  cost.fill(-1);
  if (floodPass.length < cells) {
    floodPass = new Float64Array(cells);
    floodClosed = new Uint8Array(cells);
  }
  const passable = floodPass;
  const done = floodClosed;
  passable.fill(-1, 0, cells);
  done.fill(0, 0, cells);
  floodHeap.clear();
  const start = R * size + R;
  cost[start] = 0;
  floodHeap.push(start, 0);
  const pass = (cx: number, cy: number): number => {
    const idx = cy * size + cx;
    let p = passable[idx];
    if (p < 0) passable[idx] = p = stepCost(city, prof, x0 + cx, y0 + cy);
    return p;
  };
  while (floodHeap.size) {
    const idx = floodHeap.pop();
    if (done[idx]) continue;
    done[idx] = 1;
    const c = cost[idx];
    const cx = idx % size;
    const cy = (idx - cx) / size;
    for (let k = 0; k < 8; k++) {
      const dx = DX[k];
      const dy = DY[k];
      const nx = cx + dx;
      const ny = cy + dy;
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
      const nidx = ny * size + nx;
      if (done[nidx]) continue;
      const step = pass(nx, ny);
      if (!step) continue;
      if (k >= 4 && !pass(cx + dx, cy) && !pass(cx, cy + dy)) continue;
      const nc = c + (k >= 4 ? step * Math.SQRT2 : step);
      if (nc > lim) continue;
      if (cost[nidx] >= 0 && cost[nidx] <= nc + 1e-12) continue;
      cost[nidx] = nc;
      floodHeap.push(nidx, nc);
    }
  }
  return { x0, y0, size, cost };
}

/** Every cell reachable within maxCost, cheapest first (ties: nearest first). Movers can reach every cell in range. */
export function reachable(city: CityState, prof: MoveProfile, a: P, maxCost: number): P[] {
  const R = Math.floor(maxCost);
  const lim = maxCost + COST_EPS;
  const out: (P & { k: number })[] = [];
  const f = prof.fly ? null : flood(city, prof, a, maxCost);
  for (let dy = -R; dy <= R; dy++) {
    for (let dx = -R; dx <= R; dx++) {
      const c = f ? f.cost[(dy + R) * f.size + dx + R] : Math.hypot(dx, dy);
      if (c >= 0 && c <= lim) out.push({ x: a.x + dx, y: a.y + dy, k: c * 1e6 + dx * dx + dy * dy });
    }
  }
  return out.sort((p, q) => p.k - q.k);
}

/**
 * Can someone at `a` see the cell `b`? It takes a clear line (see lineClear)
 * and nothing between them that hides what's beyond: a tree, hedge or fence,
 * a doorway or a partition wall (see CityState.conceals). The cells they stand
 * in don't count: from the edge of a wood you can see out, and be seen, and
 * from a doorway you can see into the rooms either side of it.
 */
export function lineOfSight(city: CityState, a: P, b: P, upto = city.hits.length): boolean {
  return lineClear(city, a, b, upto) && !concealedBetween(city, a, b, upto);
}

/**
 * Can a shot get from a to b? It goes straight through cover, doorways and
 * partition walls, but needs a clear line, and not to be blown off course by a gale.
 * `up`: b is an aircraft up in the air (see skyClear).
 */
export function lineOfFire(city: CityState, a: P, b: P, up = false): boolean {
  return (up ? skyClear(city, a, b, true) : lineClear(city, a, b)) && !(city.ground.length && groundDeflects(city.ground, a, b));
}

/**
 * Can someone on the ground at `a` see an aircraft up in the air over `b`, or,
 * if `shot`, is the line clear for a shot at it (see lineClear)? It's above the
 * rooftops, the trees and the crags, so only what's over their head can be in
 * the way. Indoors that's the roof: the line has to get out of the building
 * through doorways and holes, as a line along the ground would, and can't if
 * the aircraft is over the same building. Out of doors it's a tree, which hides
 * it but doesn't stop a shot. Mist still hides it.
 */
export function skyClear(city: CityState, a: P, b: P, shot: boolean, upto = city.hits.length): boolean {
  const here = city.cell(a.x, a.y, upto);
  const bd = here.kind === 'floor' || here.kind === 'door' || here.kind === 'hole' ? here.building : null;
  if (bd) {
    const n = cheb(a.x, a.y, b.x, b.y);
    for (let i = 1; ; i++) {
      if (i > n) return false;
      const c = lineCell(a, b, n, i);
      const cell = city.cell(c.x, c.y, upto);
      if (cell.building !== bd) break;
      if ((cell.kind === 'wall' && !cell.partition) || (!shot && city.conceals(c.x, c.y, upto))) return false;
    }
  } else if (!shot && city.coverStanding(a.x, a.y, upto) === Cover.Tree) return false;
  return !(city.ground.length && groundBlocksSight(city.ground, a, b, false));
}

/** Is anything that hides what's beyond it on the grid line between a and b, not counting their own cells? */
function concealedBetween(city: CityState, a: P, b: P, upto: number): boolean {
  const n = cheb(a.x, a.y, b.x, b.y);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (let i = 1; i < n; i++) {
    if (city.conceals(a.x + Math.round((dx * i) / n), a.y + Math.round((dy * i) / n), upto)) return true;
  }
  return false;
}

/**
 * Every cell a shot from a to b goes through that hides what's beyond it, nearest a first: whatever would stop
 * lineOfSight, or for a shot up at an aircraft over b (`up`), whatever would stop skyClear, which is the doorways and
 * partitions on the way out of a's building, or the tree over a's head.
 */
export function concealing(city: CityState, a: P, b: P, up = false): P[] {
  const out: P[] = [];
  const n = cheb(a.x, a.y, b.x, b.y);
  if (up) {
    const here = city.cell(a.x, a.y);
    const bd = here.kind === 'floor' || here.kind === 'door' || here.kind === 'hole' ? here.building : null;
    if (!bd) return city.coverStanding(a.x, a.y) === Cover.Tree ? [{ x: a.x, y: a.y }] : out;
    for (let i = 1; i <= n; i++) {
      const c = lineCell(a, b, n, i);
      if (city.cell(c.x, c.y).building !== bd) break;
      if (city.conceals(c.x, c.y)) out.push(c);
    }
    return out;
  }
  for (let i = 1; i < n; i++) {
    const c = lineCell(a, b, n, i);
    if (city.conceals(c.x, c.y)) out.push(c);
  }
  return out;
}

/**
 * Is the line from a to b clear of everything that stops a shot as well as
 * sight? Intact walls block: the outside walls, and the load-bearing ones
 * inside. Doorways, partitions, holes and collapsed buildings don't. Crags
 * block too, and so does more than a few metres of mist. The endpoint cells
 * themselves never block.
 */
function blockClear(city: CityState, a: P, ax: number, ay: number, dx: number, dy: number, n: number, bx: number, by: number, upto: number): boolean {
  const list = buildingsInBlock(bx, by, city.seed);
  for (let bi = 0; bi < list.length; bi++) {
    const bd = list[bi];
    // Inline slab test against padded footprint (avoids closure allocation per building).
    let t0 = 0;
    let t1 = 1;
    if (Math.abs(dx) < 1e-12) {
      if (ax < bd.x0 - 1 || ax > bd.x1 + 1) continue;
    } else {
      let u0 = (bd.x0 - 1 - ax) / dx;
      let u1 = (bd.x1 + 1 - ax) / dx;
      if (u0 > u1) {
        const tmp = u0;
        u0 = u1;
        u1 = tmp;
      }
      if (u0 > t0) t0 = u0;
      if (u1 < t1) t1 = u1;
      if (t0 > t1) continue;
    }
    if (Math.abs(dy) < 1e-12) {
      if (ay < bd.y0 - 1 || ay > bd.y1 + 1) continue;
    } else {
      let u0 = (bd.y0 - 1 - ay) / dy;
      let u1 = (bd.y1 + 1 - ay) / dy;
      if (u0 > u1) {
        const tmp = u0;
        u0 = u1;
        u1 = tmp;
      }
      if (u0 > t0) t0 = u0;
      if (u1 < t1) t1 = u1;
      if (t0 > t1) continue;
    }
    if (city.collapsed(bd, upto)) continue;
    const i0 = Math.max(1, Math.floor(t0 * n) - 1);
    const i1 = Math.min(n - 1, Math.ceil(t1 * n) + 1);
    const { parts } = planOf(bd);
    const w = bd.x1 - bd.x0;
    for (let i = i0; i <= i1; i++) {
      const cx = a.x + Math.round((dx * i) / n);
      const cy = a.y + Math.round((dy * i) / n);
      if (cx < bd.x0 || cx >= bd.x1 || cy < bd.y0 || cy >= bd.y1 || parts[(cy - bd.y0) * w + cx - bd.x0] !== Part.Wall) continue;
      if (!city.wallBroken(bd, cx, cy, upto)) return false;
    }
  }
  return true;
}

export function lineClear(city: CityState, a: P, b: P, upto = city.hits.length): boolean {
  const n = cheb(a.x, a.y, b.x, b.y);
  if (n <= 1) return true;
  const ax = a.x + 0.5;
  const ay = a.y + 0.5;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const bx0 = Math.floor(ax / BLOCK);
  const by0 = Math.floor(ay / BLOCK);
  const bx1 = Math.floor((ax + dx) / BLOCK);
  const by1 = Math.floor((ay + dy) / BLOCK);
  if (bx0 === bx1 && by0 === by1) {
    if (!blockClear(city, a, ax, ay, dx, dy, n, bx0, by0, upto)) return false;
    return !(city.ground.length && groundBlocksSight(city.ground, a, b));
  }
  // Split the segment where it crosses block boundaries, then test the buildings in each block.
  const ts = [0, 1];
  if (dx) for (let k = Math.ceil(Math.min(ax, ax + dx) / BLOCK); k * BLOCK <= Math.max(ax, ax + dx); k++) ts.push((k * BLOCK - ax) / dx);
  if (dy) for (let k = Math.ceil(Math.min(ay, ay + dy) / BLOCK); k * BLOCK <= Math.max(ay, ay + dy); k++) ts.push((k * BLOCK - ay) / dy);
  ts.sort((p, q) => p - q);
  for (let j = 0; j + 1 < ts.length; j++) {
    if (ts[j + 1] - ts[j] < 1e-9) continue;
    const tm = (ts[j] + ts[j + 1]) / 2;
    if (!blockClear(city, a, ax, ay, dx, dy, n, Math.floor((ax + dx * tm) / BLOCK), Math.floor((ay + dy * tm) / BLOCK), upto)) return false;
  }
  return !(city.ground.length && groundBlocksSight(city.ground, a, b));
}

/**
 * Follow a route for at most `budget` movement, stopping early where `stop` says
 * so. Returns the cells walked (the start included) and the route up to there.
 */
export function walkPath(city: CityState, prof: MoveProfile, route: PathResult, budget: number, stop?: (p: P) => boolean): { cells: P[]; result: PathResult } {
  const cells: P[] = [{ x: route.path[0].x, y: route.path[0].y }];
  const breaks: P[] = [];
  const lim = budget + COST_EPS;
  let cost = 0;
  if (prof.fly) {
    let base = 0;
    outer: for (let w = 1; w < route.path.length; w++) {
      const a = route.path[w - 1];
      const b = route.path[w];
      const n = cheb(a.x, a.y, b.x, b.y);
      for (let i = 1; i <= n; i++) {
        const c = lineCell(a, b, n, i);
        const nextCost = base + euclid(a.x, a.y, c.x, c.y);
        if (nextCost > lim) break outer;
        cost = nextCost;
        cells.push(c);
        if (stop?.(c)) break outer;
      }
      base += euclid(a.x, a.y, b.x, b.y);
    }
    const last = cells[cells.length - 1];
    const path = cells.length > 1 ? [cells[0], last] : [cells[0]];
    return { cells, result: { path, cost: cells.length > 1 ? euclid(cells[0].x, cells[0].y, last.x, last.y) : 0, breaks } };
  }
  let prev = cells[0];
  outer: for (let w = 1; w < route.path.length; w++) {
    const a = route.path[w - 1];
    const b = route.path[w];
    const n = cheb(a.x, a.y, b.x, b.y);
    for (let i = 1; i <= n; i++) {
      const c = lineCell(a, b, n, i);
      const k = stepCost(city, prof, c.x, c.y);
      const step = c.x !== prev.x && c.y !== prev.y ? k * Math.SQRT2 : k;
      if (!k || cost + step > lim) break outer;
      cost += step;
      if (smashes(city, k, c)) breaks.push(c);
      cells.push(c);
      prev = c;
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

/** Something a flung body hit on its way: a wall it crashed through, or what stopped it. */
export interface Impact {
  at: P;
  /** How much of the force behind the body this took out of it. */
  force: number;
  /** It crashed on through. */
  broke: boolean;
}

/**
 * Fling a body in a straight line from a for up to `dist` cells, with `force` behind it that wears off evenly along
 * the way. Every wall it hits takes force out of it: it crashes through the walls it still has the force to break,
 * each taking as much as it had left to give, and is stopped by the first it doesn't, which takes the lot. Rock
 * stops it dead too, and it fetches up at the edge of a fissure. Anything flying is over all of that.
 */
export function castFlight(city: CityState, prof: MoveProfile, a: P, toward: P, dist: number, force: number): { end: P; hits: Impact[] } {
  const n = Math.max(1, cheb(a.x, a.y, toward.x, toward.y));
  const steps = Math.min(n, Math.floor(dist));
  if (prof.fly) return { end: steps ? lineCell(a, toward, n, steps) : { x: a.x, y: a.y }, hits: [] };
  let end: P = { x: a.x, y: a.y };
  const hits: Impact[] = [];
  let spent = 0;
  for (let i = 1; i <= steps; i++) {
    const c = lineCell(a, toward, n, i);
    // What's behind it as it reaches the near side of this cell.
    const left = force * (1 - (i - 0.5) / dist) - spent;
    if (left <= 0) break;
    const k = stepCost(city, { ...prof, breakPower: left }, c.x, c.y);
    if (!k) {
      if (city.cell(c.x, c.y).kind === 'wall' || (city.ground.length && blockedAt(city.ground, c.x, c.y) === 'Rock')) hits.push({ at: c, force: left, broke: false });
      break;
    }
    if (smashes(city, k, c)) {
      const took = city.wallLeft(city.cell(c.x, c.y).building!, c.x, c.y);
      spent += took;
      hits.push({ at: c, force: took, broke: true });
    }
    end = c;
  }
  return { end, hits };
}
