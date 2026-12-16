// The city is a pure function of (x, y) in metres. Tiles at any zoom sample it
// with a sample size `s` (metres per sample) which picks the level of detail:
// features smaller than a few samples are dropped or averaged so the map
// looks right whether one pixel is a kilometre or a centimetre.

import { hash2 } from '../core/rng';
import { REGION_HALF } from '../core/scale';
import {
  BEACH_MARGIN, BLOCK, CORE_IN, CORE_OUT, Cover, FIELD, HEDGEROW, LOT_D, LOT_W, RIVER_HALF_WIDTH, Road, SEA_LEVEL,
  SUBURB_IN, Zone, bigPark, blockZone, buildingsInBlock, elevation, elevationSlope, fieldEdge, forestAt, isDoor,
  majorRoadAt, onRing, PLAN_S, Part, partAt, riverSlope, riverValue, roomAt, streetHalfWidth, treeAt, yardEdge, type Building,
} from './city';
import { gridDist } from './noise';

// ---------------------------------------------------------------- colours

type RGB = number; // 0xRRGGBB

const rgb = (r: number, g: number, b: number): RGB => (r << 16) | (g << 8) | b;
function shade(c: RGB, f: number): RGB {
  const r = Math.min(255, ((c >> 16) & 255) * f);
  const g = Math.min(255, ((c >> 8) & 255) * f);
  const b = Math.min(255, (c & 255) * f);
  return rgb(r | 0, g | 0, b | 0);
}
function mix(a: RGB, b: RGB, t: number): RGB {
  const ar = (a >> 16) & 255, ag = (a >> 8) & 255, ab = a & 255;
  const br = (b >> 16) & 255, bg = (b >> 8) & 255, bb = b & 255;
  return rgb((ar + (br - ar) * t) | 0, (ag + (bg - ag) * t) | 0, (ab + (bb - ab) * t) | 0);
}

const C = {
  deep: rgb(20, 44, 72),
  shallow: rgb(38, 82, 120),
  river: rgb(34, 74, 110),
  sand: rgb(176, 160, 118),
  grass: rgb(74, 102, 60),
  forest: rgb(40, 66, 40),
  canopy: rgb(52, 86, 48),
  hedge: rgb(44, 70, 42),
  fence: rgb(138, 112, 80),
  park: rgb(70, 112, 58),
  yard: rgb(86, 116, 70),
  street: rgb(58, 58, 64),
  arterial: rgb(66, 66, 72),
  highway: rgb(78, 78, 86),
  sidewalk: rgb(128, 128, 126),
  paved: rgb(96, 96, 98),
  marking: rgb(220, 220, 214),
  yellow: rgb(214, 184, 72),
  coreAvg: rgb(104, 104, 110),
  suburbAvg: rgb(98, 112, 86),
  ac: rgb(170, 172, 176),
  door: rgb(122, 84, 52),
  wall: rgb(48, 48, 54),
  plaster: rgb(184, 178, 164),
  boards: rgb(150, 118, 84),
  carpet: rgb(112, 120, 128),
  outside: rgb(24, 26, 30),
};
const FIELDS: RGB[] = [rgb(104, 118, 58), rgb(125, 134, 68), rgb(93, 112, 64), rgb(138, 128, 80), rgb(84, 108, 52), rgb(146, 140, 92)];
const ROOFS: RGB[] = [rgb(143, 143, 150), rgb(122, 127, 136), rgb(160, 154, 144), rgb(111, 117, 128), rgb(154, 143, 134), rgb(132, 138, 140), rgb(98, 104, 116)];
const HOUSE_ROOFS: RGB[] = [rgb(154, 91, 69), rgb(110, 106, 112), rgb(124, 90, 72), rgb(150, 150, 150), rgb(98, 84, 78)];

function roadColor(road: Road, x: number, y: number, s: number): RGB {
  // Lane markings once a sample is small enough to show them.
  if (s <= 0.25) {
    const ax = gridDist(x, road === Road.Street ? 100 : 1_000);
    const ay = gridDist(y, road === Road.Street ? 100 : 1_000);
    const along = ax < ay ? y : x;
    const across = Math.min(ax, ay);
    if (road === Road.Street && across < 0.12 && ((along % 9) + 9) % 9 < 3) return C.marking;
    if (road !== Road.Street && across > 0.1 && across < 0.35) return C.yellow;
  }
  return road === Road.Highway ? C.highway : road === Road.Arterial ? C.arterial : C.street;
}

/**
 * Where trees, hedges and fences are drawn from. At a metre a sample or finer
 * they're decided cell by cell, at the centre of the 1 m cell the sample is in,
 * just as `coverAt` decides what hides people.
 */
const onCell = (v: number, s: number): number => (s <= 1 ? Math.floor(v) + 0.5 : v);

/** The building covering (x, y) in this block, if any. */
function buildingHit(list: Building[], x: number, y: number): Building | null {
  for (const b of list) if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) return b;
  return null;
}

/** Roof colour with a darker 1 m wall ring and doors, matching the cells the rules collide with. */
function roofColor(b: Building, roof: RGB, x: number, y: number, s: number): RGB | null {
  if (s <= 1) {
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    if (onRing(b, cx, cy)) return isDoor(b, cx, cy) ? C.door : shade(roof, 0.7);
  } else if (Math.min(x - b.x0, b.x1 - x, y - b.y0, b.y1 - y) < Math.max(1, s * 0.5)) {
    return shade(roof, 0.75);
  }
  return null;
}

/** The floor plan: load-bearing walls, partitions, doorways, and each room's floor, matching the cells the rules use. */
function planColor(b: Building, x: number, y: number, s: number): RGB {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const part = partAt(b, cx, cy);
  if (part === Part.Wall) return C.wall;
  if (part === Part.Partition) return C.plaster;
  if (part === Part.Door) return C.door;
  const c = shade(b.house ? C.boards : C.carpet, 0.9 + 0.14 * hash2(roomAt(b, cx, cy), b.roof, 19));
  // Floorboards in a house, carpet tiles in an office.
  return s <= 0.25 && (b.house ? Math.floor(y * 4) & 1 : (cx + cy) & 1) ? shade(c, 0.95) : c;
}

/** Endianness check for fast packed RGBA writes into tile buffers. */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

// Single-entry 1 m cell cache for treeAt during sub-metre tile rendering (4–64 samples hit the same 1 m cell).
let lastTreeX = NaN;
let lastTreeY = NaN;
let lastTreeSeed = NaN;
let lastTreeCell = 0;
let lastTreeVal = false;
function cachedTreeAt(x: number, y: number, seed: number, cell: number, density: number, s: number): boolean {
  if (s >= 1) return treeAt(x, y, seed, cell, density);
  if (x === lastTreeX && y === lastTreeY && seed === lastTreeSeed && cell === lastTreeCell) return lastTreeVal;
  const v = treeAt(x, y, seed, cell, density);
  lastTreeX = x;
  lastTreeY = y;
  lastTreeSeed = seed;
  lastTreeCell = cell;
  lastTreeVal = v;
  return v;
}

/** Roof, wall or door colour if (x, y) is inside a building (or its floor plan, close in when `plans` is on), else null. */
function buildingColor(list: Building[], x: number, y: number, seed: number, s: number, zone: Zone, plans = true): RGB | null {
  const b = buildingHit(list, x, y);
  if (!b) return null;
  if (plans && s <= PLAN_S) return planColor(b, x, y, s);
  const roof = b.house ? HOUSE_ROOFS[b.roof % HOUSE_ROOFS.length] : ROOFS[b.roof % ROOFS.length];
  const edge = roofColor(b, roof, x, y, s);
  if (edge !== null) return edge;
  if (b.house) return x - b.x0 < (b.x1 - b.x0) / 2 ? roof : shade(roof, 0.84); // pitched roof: two tones
  if (s <= 1 && zone === Zone.Core) {
    const ax = Math.floor(x / 4);
    const ay = Math.floor(y / 4);
    if (hash2(ax, ay, seed + 15) < 0.08 && x - ax * 4 < 1.6 && y - ay * 4 < 1.6) return C.ac;
  }
  return roof;
}

function coreBlock(bx: number, by: number, blds: Building[] | null, x: number, y: number, seed: number, s: number): RGB {
  const lx = x - bx * BLOCK;
  const ly = y - by * BLOCK;
  const hb = hash2(bx, by, seed + 11);
  if (s > 6) {
    if (hb < 0.06) return C.park;
    return shade(ROOFS[Math.floor(hb * 997) % ROOFS.length], 0.72 + 0.25 * hash2(bx, by, seed + 12));
  }
  if (lx < CORE_IN || lx >= CORE_OUT || ly < CORE_IN || ly >= CORE_OUT) return C.sidewalk;
  if (hb < 0.06) return cachedTreeAt(onCell(x, s), onCell(y, s), seed, 9, 0.5, s) ? C.canopy : C.park;
  if (hb < 0.09) return C.paved;
  const list = blds ?? buildingsInBlock(bx, by, seed);
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    const shadow = 1.5 + (7 * (o.height - 10)) / 60;
    if (x - shadow >= o.x0 && x - shadow < o.x1 && y - shadow >= o.y0 && y - shadow < o.y1) return shade(C.paved, 0.62);
  }
  return C.paved;
}

function suburbBlock(bx: number, by: number, blds: Building[] | null, x: number, y: number, seed: number, s: number): RGB {
  const lx = x - bx * BLOCK;
  const ly = y - by * BLOCK;
  if (s > 6) return shade(C.suburbAvg, 0.85 + 0.25 * hash2(bx, by, seed + 21));
  if (lx < SUBURB_IN || lx >= BLOCK - SUBURB_IN || ly < SUBURB_IN || ly >= BLOCK - SUBURB_IN) return C.sidewalk;
  const cx = onCell(x, s);
  const cy = onCell(y, s);
  const list = blds ?? buildingsInBlock(bx, by, seed);
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (cx > o.x0 + 1.5 && cx < o.x1 + 2 && cy > o.y0 + 1.5 && cy < o.y1 + 2) return shade(C.yard, 0.7);
  }
  return yardEdgeColor(cachedTreeAt(cx, cy, seed, 8, 0.22, s) ? C.canopy : C.yard, bx, by, lx, ly, seed, s);
}

/**
 * The fences and hedges between back yards, over `ground`. Coarser than a
 * metre a sample, they're blended in by how much of the sample they cover.
 */
function yardEdgeColor(ground: RGB, bx: number, by: number, lx: number, ly: number, seed: number, s: number): RGB {
  let k: Cover;
  if (s <= 1) {
    k = yardEdge(bx, by, Math.floor(lx), Math.floor(ly), seed);
  } else {
    const reach = (1 + s) / 2;
    const back = SUBURB_IN + LOT_D;
    const side = SUBURB_IN + LOT_W * Math.round((lx - 0.5 - SUBURB_IN) / LOT_W);
    k = Math.abs(ly - back - 0.5) < reach ? yardEdge(bx, by, Math.floor(lx), back, seed) : Cover.None;
    if (!k && Math.abs(lx - side - 0.5) < reach) k = yardEdge(bx, by, side, Math.floor(ly), seed);
  }
  if (!k) return ground;
  const c = k === Cover.Fence ? C.fence : C.hedge;
  return s <= 1 ? c : mix(ground, c, Math.min(1, 1 / s));
}

function rural(x: number, y: number, seed: number, s: number): RGB {
  const cx = onCell(x, s);
  const cy = onCell(y, s);
  if (forestAt(cx, cy, seed, s)) {
    if (s > 2) return C.forest;
    return cachedTreeAt(cx, cy, seed + 7, 6, 0.85, s) ? C.canopy : C.forest;
  }
  const fx = Math.floor(x / FIELD);
  const fy = Math.floor(y / FIELD);
  const h = hash2(fx, fy, seed + 23);
  const field = FIELDS[Math.floor(h * 983) % FIELDS.length];
  if (s <= 50 && fieldEdge(cx, cy) < HEDGEROW + (s <= 1 ? 0 : s / 2)) {
    return s <= 4 ? C.hedge : mix(field, C.hedge, Math.min(1, 5 / s) * 0.9);
  }
  if (s <= 0.8) {
    const stripe = h < 0.5 ? x : y;
    return ((stripe % 3) + 3) % 3 < 1.2 ? shade(field, 0.86) : field;
  }
  return field;
}

/** Facts renderTile has proven for a patch of samples, letting baseColor skip the noise behind them. */
const DRY = 1; // above the beach
const NO_RIVER = 2;
const DEEP = 4; // so far below sea level that the water is at its darkest
/** How far below sea level the water shades from shallow to deep. */
const SHELF = 0.08;

/** Colour of the world at (x, y) sampled with footprint s metres. `facts` are things already known to hold there. */
export function sampleColor(x: number, y: number, seed: number, s: number, facts = 0, plans = true): RGB {
  let c = baseColor(x, y, seed, s, facts, plans);
  // Fine grain so flat areas don't look plastic.
  c = shade(c, 0.95 + 0.07 * hash2(Math.floor(x / s), Math.floor(y / s), seed + 77));
  if (Math.abs(x) > REGION_HALF || Math.abs(y) > REGION_HALF) c = mix(c, C.outside, 0.65);
  return c;
}

/** What each `Part` of a building but its floor looks like in a floor plan. */
export const PART_COLOR: readonly RGB[] = [-1, -1, C.wall, C.door, C.plaster];

/** What each kind of cover looks like close up, where the map draws it a cell at a time. */
export const COVER_COLOR: readonly RGB[] = [-1, C.canopy, C.hedge, C.fence];

/** Colour of the world at (x, y) before the grain, with `facts` already known to hold there. */
export function baseColor(x: number, y: number, seed: number, s: number, facts = 0, plans = true): RGB {
  const bx = Math.floor(x / BLOCK);
  const by = Math.floor(y / BLOCK);
  const zone = blockZone(bx, by, seed);
  const major = majorRoadAt(x, y, zone, s);
  if (major === Road.Highway) return roadColor(major, x, y, s);
  // Buildings are sited on dry land, but draw them before water and sand anyway so the
  // map can never show ground where the rules have a wall.
  let blds: Building[] | null = null;
  if (s <= 6 && zone !== Zone.Rural) {
    blds = buildingsInBlock(bx, by, seed);
    if (blds.length) {
      const bc = buildingColor(blds, x, y, seed, s, zone, plans);
      if (bc !== null) return bc;
    }
  }
  const e = facts & DRY ? Infinity : facts & DEEP ? -Infinity : elevation(x, y, seed, s);
  // Arterials bridge rivers but stop at the sea.
  if (major === Road.Arterial && e >= SEA_LEVEL) return roadColor(major, x, y, s);
  if (e < SEA_LEVEL) {
    const depth = Math.min(1, (SEA_LEVEL - e) / SHELF);
    return mix(C.shallow, C.deep, depth);
  }
  if (!(facts & NO_RIVER) && riverValue(x, y, seed, s) < RIVER_HALF_WIDTH) return C.river;
  if (e < SEA_LEVEL + BEACH_MARGIN && zone !== Zone.Core) return C.sand;

  if (zone === Zone.Rural) return rural(x, y, seed, s);
  if (zone === Zone.Core && bigPark(bx * BLOCK + 50, by * BLOCK + 50, seed)) {
    if (s > 3) return C.park;
    return cachedTreeAt(onCell(x, s), onCell(y, s), seed, 9, 0.45, s) ? C.canopy : C.park;
  }

  const streetW = streetHalfWidth(zone);
  const onStreet = gridDist(x, 100) < streetW + s / 2 || gridDist(y, 100) < streetW + s / 2;
  if (s <= 12 && onStreet) return roadColor(Road.Street, x, y, s);
  let c: RGB;
  if (s > 30) {
    // Too coarse for buildings: shade per block so the city reads as texture, not flat grey.
    const avg = zone === Zone.Core ? C.coreAvg : C.suburbAvg;
    const block = hash2(bx, by, seed + 3);
    const district = hash2(Math.floor(x / 1_000), Math.floor(y / 1_000), seed + 4);
    c = shade(avg, 0.9 + 0.1 * block + 0.08 * district);
  } else {
    c = zone === Zone.Core ? coreBlock(bx, by, blds, x, y, seed, s) : suburbBlock(bx, by, blds, x, y, seed, s);
  }
  // Streets thinner than a sample are blended in by coverage instead of dropped.
  if (onStreet && s < 60) c = mix(c, C.street, Math.min(1, (2 * streetW) / s) * 0.8);
  return c;
}

/** Samples per side of the patches renderTile checks for water, and of the smaller patches it falls back to. */
const PATCH = 16;
const SUBPATCH = 4;
/** Don't bother proving a fact over a patch where the field could drift further than this. */
const MAX_DRIFT = 0.08;

interface Slopes {
  elevation: number;
  river: number;
}

/** A patch where these hold needs no noise at all. */
const settled = (facts: number): boolean => (facts & DEEP) !== 0 || (facts & (DRY | NO_RIVER)) === (DRY | NO_RIVER);

/**
 * Which of DRY, NO_RIVER and DEEP hold at every sample in the n × n patch whose
 * first sample is (x, y), on top of those already `known`. The fields are sampled
 * once, at the middle, and can't drift further than their slope bound allows.
 */
function patchFacts(x: number, y: number, n: number, s: number, seed: number, slopes: Slopes, known: number): number {
  const half = ((n - 1) * s) / 2;
  const reach = 2 * half; // |Δx| + |Δy| from the middle to a corner
  let facts = known;
  const drift = slopes.elevation * reach;
  if (!(facts & (DRY | DEEP)) && drift < MAX_DRIFT) {
    const e = elevation(x + half, y + half, seed, s);
    if (e - drift > SEA_LEVEL + BEACH_MARGIN + 1e-9) facts |= DRY;
    else if (e + drift < SEA_LEVEL - SHELF - 1e-9) facts |= DEEP;
  }
  if (!(facts & (NO_RIVER | DEEP)) && slopes.river * reach < MAX_DRIFT) {
    if (riverValue(x + half, y + half, seed, s) - slopes.river * reach > RIVER_HALF_WIDTH + 1e-9) facts |= NO_RIVER;
  }
  return facts;
}

/** Fill an RGBA buffer for a square tile: `size` samples of `s` metres from (x0, y0). */
export function renderTile(buf: Uint8ClampedArray, x0: number, y0: number, s: number, size: number, seed: number, plans = true): void {
  const slopes = { elevation: elevationSlope(s), river: riverSlope(s) };
  const u32 = LITTLE_ENDIAN && (buf.byteOffset & 3) === 0 ? new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength >> 2) : null;
  // Most of the map is nowhere near water: prove that a patch at a time, then the samples needn't check.
  for (let py = 0; py < size; py += PATCH) {
    for (let px = 0; px < size; px += PATCH) {
      const w = Math.min(PATCH, size - px);
      const h = Math.min(PATCH, size - py);
      const facts = patchFacts(x0 + (px + 0.5) * s, y0 + (py + 0.5) * s, Math.max(w, h), s, seed, slopes, 0);
      if (settled(facts) || Math.max(w, h) <= SUBPATCH) {
        renderPatch(buf, u32, x0, y0, s, size, seed, px, py, w, h, facts, plans);
        continue;
      }
      for (let qy = py; qy < py + h; qy += SUBPATCH) {
        for (let qx = px; qx < px + w; qx += SUBPATCH) {
          const qw = Math.min(SUBPATCH, px + w - qx);
          const qh = Math.min(SUBPATCH, py + h - qy);
          const sub = patchFacts(x0 + (qx + 0.5) * s, y0 + (qy + 0.5) * s, Math.max(qw, qh), s, seed, slopes, facts);
          renderPatch(buf, u32, x0, y0, s, size, seed, qx, qy, qw, qh, sub, plans);
        }
      }
    }
  }
}

function renderPatch(
  buf: Uint8ClampedArray, u32: Uint32Array | null, x0: number, y0: number, s: number, size: number, seed: number,
  px0: number, py0: number, w: number, h: number, facts: number, plans: boolean,
): void {
  if (u32) {
    for (let py = py0; py < py0 + h; py++) {
      const y = y0 + (py + 0.5) * s;
      let i = py * size + px0;
      for (let px = px0; px < px0 + w; px++) {
        const c = sampleColor(x0 + (px + 0.5) * s, y, seed, s, facts, plans);
        u32[i++] = 0xff000000 | ((c & 255) << 16) | (c & 0xff00) | ((c >> 16) & 255);
      }
    }
    return;
  }
  for (let py = py0; py < py0 + h; py++) {
    const y = y0 + (py + 0.5) * s;
    let i = (py * size + px0) * 4;
    for (let px = px0; px < px0 + w; px++) {
      const c = sampleColor(x0 + (px + 0.5) * s, y, seed, s, facts, plans);
      buf[i++] = (c >> 16) & 255;
      buf[i++] = (c >> 8) & 255;
      buf[i++] = c & 255;
      buf[i++] = 255;
    }
  }
}
