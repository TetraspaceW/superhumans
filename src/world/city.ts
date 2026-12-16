// Geography and architecture of the city, as pure functions of (x, y, seed).
// The tile renderer draws from these and the battle rules collide with them,
// so what you see on the map is exactly what blocks movement and sight.

import { hash2, makeRng } from '../core/rng';
import { fbm, fbmSlope, gridDist } from './noise';

export const SEA_LEVEL = 0.43;
export const RING_ROAD = 14_000;
export const BLOCK = 100;

export const Zone = { Rural: 0, Suburb: 1, Core: 2 } as const;
export type Zone = (typeof Zone)[keyof typeof Zone];

export const Road = { None: 0, Street: 1, Arterial: 2, Highway: 3 } as const;
export type Road = (typeof Road)[keyof typeof Road];

const ELEV_WL = 30_000;
const ELEV_OCTAVES = 9;
const ELEV_FALLOFF = 55_000;
const elevMinWl = (s: number) => Math.max(120, 2 * s);

export function elevation(x: number, y: number, seed: number, s = 1): number {
  const r = Math.sqrt(x * x + y * y);
  const e = fbm(x, y, seed, ELEV_WL, elevMinWl(s), ELEV_OCTAVES);
  // Keep the centre mostly dry and let the sea creep in near the edges.
  return e + 0.1 - 0.2 * Math.min(1, r / ELEV_FALLOFF);
}

/** Bound on how much elevation(…, s) can change per metre of |Δx| + |Δy|. */
export const elevationSlope = (s: number): number => fbmSlope(ELEV_WL, elevMinWl(s), ELEV_OCTAVES) + 0.2 / ELEV_FALLOFF;

const RIVER_WL = 22_000;
const RIVER_OCTAVES = 7;
const riverMinWl = (s: number) => Math.max(200, 2 * s);

export function riverValue(x: number, y: number, seed: number, s: number): number {
  return Math.abs(fbm(x + 7_000, y - 3_000, seed + 99, RIVER_WL, riverMinWl(s), RIVER_OCTAVES) - 0.5);
}

/** Bound on how much riverValue(…, s) can change per metre of |Δx| + |Δy|. */
export const riverSlope = (s: number): number => fbmSlope(RIVER_WL, riverMinWl(s), RIVER_OCTAVES);
export const RIVER_HALF_WIDTH = 0.0045;
/** Outside the core, land this close above sea level is beach. */
export const BEACH_MARGIN = 0.004;

function zoneAt(x: number, y: number, seed: number): Zone {
  const r2 = x * x + y * y;
  const d = Math.exp(-r2 / (2 * 15_000 * 15_000)) + 1.1 * (fbm(x, y, seed + 5, 14_000, 600, 5) - 0.5);
  return d > 0.62 ? Zone.Core : d > 0.2 ? Zone.Suburb : Zone.Rural;
}

// Small caches keyed by 100 m block. Workers and the main thread each keep their own.
const bkey = (bx: number, by: number) => (bx + 4096) * 8192 + (by + 4096);
let cacheSeed = NaN;
// Zones and block-wide dryness/forest proofs in a direct-mapped table (zone + 1; 0 if empty).
const ZONE_BITS = 15;
const zoneBx = new Int32Array(1 << ZONE_BITS);
const zoneBy = new Int32Array(1 << ZONE_BITS);
const zoneVal = new Uint8Array(1 << ZONE_BITS);
/** Bitmask per cached block: 1=dry checked, 2=all dry (no sea/beach/river), 4=forest checked, 8=forest uniform, 16=all forest. */
const blockMeta = new Uint8Array(1 << ZONE_BITS);
const buildingCache = new Map<number, Building[]>();
// The last lookups, since the renderer and pathfinding ask about the same block many times running.
let lastZoneK = NaN;
let lastZone: Zone = Zone.Rural;
let lastZoneSlot = 0;
let lastBuildingsK = NaN;
let lastBuildings: Building[] = [];
function checkSeed(seed: number): void {
  if (seed === cacheSeed) return;
  cacheSeed = seed;
  zoneVal.fill(0);
  blockMeta.fill(0);
  buildingCache.clear();
  plans.clear();
  lastZoneK = NaN;
  lastBuildingsK = NaN;
  lastPlanned = null;
  lastPlan = null;
}

function zoneSlot(bx: number, by: number, seed: number): number {
  checkSeed(seed);
  const k = bkey(bx, by);
  if (k === lastZoneK) return lastZoneSlot;
  const i = (Math.imul(bx, 0x9e3779b1) ^ Math.imul(by, 0x85ebca77)) >>> (32 - ZONE_BITS);
  let z: Zone;
  if (zoneVal[i] && zoneBx[i] === bx && zoneBy[i] === by) {
    z = (zoneVal[i] - 1) as Zone;
  } else {
    z = zoneAt(bx * BLOCK + 50, by * BLOCK + 50, seed);
    zoneBx[i] = bx;
    zoneBy[i] = by;
    zoneVal[i] = z + 1;
    blockMeta[i] = 0;
  }
  lastZoneK = k;
  lastZone = z;
  lastZoneSlot = i;
  return i;
}

/** Zones are decided per city block, so a block is entirely core, suburb or countryside. */
export function blockZone(bx: number, by: number, seed: number): Zone {
  if (seed === cacheSeed) {
    const k = (bx + 4096) * 8192 + (by + 4096);
    if (k === lastZoneK) return lastZone;
  }
  zoneSlot(bx, by, seed);
  return lastZone;
}

/** True if the entire 100 m block (bx, by) is proven clear of sea, beach and rivers at 1 m resolution. */
export function blockAllDry(bx: number, by: number, seed: number): boolean {
  const i = zoneSlot(bx, by, seed);
  let m = blockMeta[i];
  if (!(m & 1)) {
    const cx = bx * BLOCK + 50;
    const cy = by * BLOCK + 50;
    const dry =
      elevation(cx, cy, seed) >= SEA_LEVEL + BEACH_MARGIN + BLOCK_ELEV_DRIFT &&
      riverValue(cx, cy, seed, 1) >= RIVER_HALF_WIDTH + BLOCK_RIVER_DRIFT;
    m |= dry ? 3 : 1;
    blockMeta[i] = m;
  }
  return (m & 2) !== 0;
}

export const zoneOf = (x: number, y: number, seed: number): Zone => blockZone(Math.floor(x / BLOCK), Math.floor(y / BLOCK), seed);

/** Whole-kilometre parks inside the core, visible from district zoom. */
export function bigPark(x: number, y: number, seed: number): boolean {
  return hash2(Math.floor(x / 1_000), Math.floor(y / 1_000), seed + 41) < 0.07;
}

/** Is block (bx, by), in `zone`, a core block given over to a big park? */
function parkBlock(bx: number, by: number, zone: Zone, seed: number): boolean {
  return zone === Zone.Core && bigPark(bx * BLOCK + 50, by * BLOCK + 50, seed);
}

/** Major roads only: these are drawn at coarse zoom and cross water as bridges. */
export function majorRoadAt(x: number, y: number, zone: Zone, s: number): Road {
  const pad = s / 2;
  const ring = 24 + pad * 1.2;
  // Only points within a metre or so of the ring need the exact distance.
  const r2 = x * x + y * y;
  const lo = RING_ROAD - ring - 1;
  const hi = RING_ROAD + ring + 1;
  if ((lo <= 0 || r2 > lo * lo) && r2 < hi * hi && Math.abs(Math.sqrt(r2) - RING_ROAD) < ring) return Road.Highway;
  if (Math.abs(x) < 24 + pad || Math.abs(y) < 24 + pad) return Road.Highway;
  if (zone !== Zone.Rural && s <= 120) {
    if (gridDist(x, 1_000) < 13 + pad || gridDist(y, 1_000) < 13 + pad) return Road.Arterial;
  } else if (zone === Zone.Rural && s <= 160) {
    if (gridDist(x, 3_000) < 5 + pad || gridDist(y, 3_000) < 5 + pad) return Road.Arterial;
  }
  return Road.None;
}

export function isWater(x: number, y: number, seed: number): boolean {
  if (blockAllDry(Math.floor(x / BLOCK), Math.floor(y / BLOCK), seed)) return false;
  const sea = elevation(x, y, seed) < SEA_LEVEL;
  if (!sea && riverValue(x, y, seed, 1) >= RIVER_HALF_WIDTH) return false;
  // Highways cross anything on causeways; arterials only bridge rivers.
  const road = majorRoadAt(x, y, zoneOf(x, y, seed), 1);
  return !(road === Road.Highway || (road === Road.Arterial && !sea));
}

/**
 * Is the ground at cell (x, y) paved (a road, street, sidewalk or paved core
 * block) rather than grass, woods or fields? Walkers move slightly faster on
 * paved ground than across lawns, parks and countryside.
 */
export function isPaved(x: number, y: number, seed: number): boolean {
  const px = x + 0.5;
  const py = y + 0.5;
  const bx = Math.floor(px / BLOCK);
  const by = Math.floor(py / BLOCK);
  const zone = blockZone(bx, by, seed);
  if (majorRoadAt(px, py, zone, 1) !== Road.None) return true;
  if (zone === Zone.Rural) return false;
  if (parkBlock(bx, by, zone, seed)) return false;
  const lx = px - bx * BLOCK;
  const ly = py - by * BLOCK;
  if (zone === Zone.Suburb) {
    return lx < SUBURB_IN || lx >= BLOCK - SUBURB_IN || ly < SUBURB_IN || ly >= BLOCK - SUBURB_IN;
  }
  if (lx < CORE_IN || lx >= CORE_OUT || ly < CORE_IN || ly >= CORE_OUT) return true;
  return hash2(bx, by, seed + 11) >= 0.06;
}

/**
 * Is cell (x, y) on a road or a street, rather than a plaza, a car park or a yard inside a block? Where a car can
 * be left and still drive off.
 */
export function onStreet(x: number, y: number, seed: number): boolean {
  const px = x + 0.5;
  const py = y + 0.5;
  const bx = Math.floor(px / BLOCK);
  const by = Math.floor(py / BLOCK);
  const zone = blockZone(bx, by, seed);
  if (majorRoadAt(px, py, zone, 1) !== Road.None) return true;
  if (zone === Zone.Rural || parkBlock(bx, by, zone, seed)) return false;
  const edge = zone === Zone.Core ? CORE_IN : SUBURB_IN;
  const lx = px - bx * BLOCK;
  const ly = py - by * BLOCK;
  return lx < edge || lx >= BLOCK - edge || ly < edge || ly >= BLOCK - edge;
}

// ------------------------------------------------------------------ buildings

export interface Building {
  id: string;
  /** Footprint in 1 m cells: [x0, x1) × [y0, y1). The outer ring of cells is wall. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
  house: boolean;
  /** Damage needed to punch a hole in a wall cell. */
  wallHp: number;
  /** Total damage that brings the whole building down. */
  structHp: number;
  /** Outside wall cells that are doors: passable, but closed to sight (see `planOf` for the ones inside). */
  doors: { x: number; y: number }[];
  roof: number;
}

export const CORE_IN = 9;
export const CORE_OUT = 91;
export const SUBURB_IN = 6;
/** Half the width of the street that runs along every block edge. */
export const streetHalfWidth = (zone: Zone): number => (zone === Zone.Core ? 6 : 4.5);

const overlapsBand = (a0: number, a1: number, period: number, half: number): boolean =>
  Math.floor((a1 + half) / period) * period >= a0 - half;

const ELEV_SLOPE_1 = elevationSlope(1);
const RIVER_SLOPE_1 = riverSlope(1);
const FOREST_SLOPE_1 = fbmSlope(4_000, 250, 4);
const BLOCK_ELEV_DRIFT = ELEV_SLOPE_1 * BLOCK + 1e-9;
const BLOCK_RIVER_DRIFT = RIVER_SLOPE_1 * BLOCK + 1e-9;
const BLOCK_FOREST_DRIFT = FOREST_SLOPE_1 * BLOCK + 1e-9;

function clearOfRoadsAndWater(b: Building, zone: Zone, seed: number, drySea: boolean, dryRiver: boolean): boolean {
  const { x0, y0, x1, y1 } = b;
  if ((x0 < 26 && x1 > -26) || (y0 < 26 && y1 > -26)) return false;
  const nx = Math.max(x0, Math.min(0, x1));
  const ny = Math.max(y0, Math.min(0, y1));
  const dmin = Math.hypot(nx, ny);
  const dmax = Math.hypot(Math.max(Math.abs(x0), Math.abs(x1)), Math.max(Math.abs(y0), Math.abs(y1)));
  if (dmax > RING_ROAD - 28 && dmin < RING_ROAD + 28) return false;
  if (zone !== Zone.Rural && (overlapsBand(x0, x1, 1_000, 14) || overlapsBand(y0, y1, 1_000, 14))) return false;
  return (drySea && dryRiver) || siteIsDry(b, zone, seed, drySea, dryRiver);
}

/**
 * Is the whole footprint dry land that can be built on: no sea, no river and,
 * outside the core, no beach? A single centre sample with the field's slope
 * bound settles most footprints; ones near a shoreline or riverbank fall back
 * to a 9-point check and then a 4 m grid.
 */
function siteIsDry(b: Building, zone: Zone, seed: number, drySea: boolean, dryRiver: boolean): boolean {
  const shore = SEA_LEVEL + (zone === Zone.Core ? 0 : BEACH_MARGIN);
  const mx = (b.x0 + b.x1) / 2;
  const my = (b.y0 + b.y1) / 2;
  const reach = (b.x1 - b.x0 + b.y1 - b.y0) / 2;
  if (!drySea) {
    const e = elevation(mx, my, seed);
    if (e < shore) return false;
    if (e >= shore + ELEV_SLOPE_1 * reach + 1e-9) drySea = true;
  }
  if (!dryRiver) {
    const rv = riverValue(mx, my, seed, 1);
    if (rv < RIVER_HALF_WIDTH) return false;
    if (rv >= RIVER_HALF_WIDTH + RIVER_SLOPE_1 * reach + 1e-9) dryRiver = true;
  }
  if (drySea && dryRiver) return true;
  const dry = (x: number, y: number) =>
    (drySea || elevation(x, y, seed) >= shore) && (dryRiver || riverValue(x, y, seed, 1) >= RIVER_HALF_WIDTH);
  const xs = [b.x0 + 0.5, mx, b.x1 - 0.5];
  const ys = [b.y0 + 0.5, my, b.y1 - 0.5];
  const subReach = Math.max(0.5, (b.x1 - b.x0) / 4) + Math.max(0.5, (b.y1 - b.y0) / 4);
  const eMargin = shore + ELEV_SLOPE_1 * subReach + 1e-9;
  const rMargin = RIVER_HALF_WIDTH + RIVER_SLOPE_1 * subReach + 1e-9;
  let near = false;
  for (const x of xs) {
    for (const y of ys) {
      if (!drySea) {
        const e = elevation(x, y, seed);
        if (e < shore) return false;
        if (e < eMargin) near = true;
      }
      if (!dryRiver) {
        const rv = riverValue(x, y, seed, 1);
        if (rv < RIVER_HALF_WIDTH) return false;
        if (rv < rMargin) near = true;
      }
    }
  }
  if (!near) return true;
  for (let x = b.x0 + 0.5; x < b.x1; x += 4) {
    for (let y = b.y0 + 0.5; y < b.y1; y += 4) if (!dry(x, y)) return false;
    if (!dry(x, b.y1 - 0.5)) return false;
  }
  for (let y = b.y0 + 0.5; y < b.y1; y += 4) if (!dry(b.x1 - 0.5, y)) return false;
  return dry(b.x1 - 0.5, b.y1 - 0.5);
}

function addDoors(b: Building, h: number, sides: number[]): void {
  const mx = Math.floor((b.x0 + b.x1) / 2);
  const my = Math.floor((b.y0 + b.y1) / 2);
  for (const side of sides) {
    if (side === 0) b.doors.push({ x: mx - 1, y: b.y0 }, { x: mx, y: b.y0 });
    if (side === 1) b.doors.push({ x: b.x1 - 1, y: my - 1 }, { x: b.x1 - 1, y: my });
    if (side === 2) b.doors.push({ x: mx - 1, y: b.y1 - 1 }, { x: mx, y: b.y1 - 1 });
    if (side === 3) b.doors.push({ x: b.x0, y: my - 1 }, { x: b.x0, y: my });
  }
  if (!b.doors.length) addDoors(b, h, [Math.floor(h * 4)]);
}

function makeBlock(bx: number, by: number, seed: number): Building[] {
  const zone = blockZone(bx, by, seed);
  if (zone === Zone.Rural) return [];
  const ox = bx * BLOCK;
  const oy = by * BLOCK;
  if (zone === Zone.Core) {
    if (bigPark(ox + 50, oy + 50, seed)) return [];
    if (hash2(bx, by, seed + 11) < 0.09) return []; // park or plaza
  }
  // Most blocks are well clear of sea and rivers: prove it once from the centre.
  const shore = SEA_LEVEL + (zone === Zone.Core ? 0 : BEACH_MARGIN);
  const ce = elevation(ox + 50, oy + 50, seed);
  if (ce < shore - BLOCK_ELEV_DRIFT) return [];
  const drySea = ce >= shore + BLOCK_ELEV_DRIFT;
  const dryRiver = riverValue(ox + 50, oy + 50, seed, 1) >= RIVER_HALF_WIDTH + BLOCK_RIVER_DRIFT;
  const out: Building[] = [];
  if (zone === Zone.Core) {
    const nx = 1 + Math.floor(hash2(bx, by, seed + 12) * 3);
    const ny = 1 + Math.floor(hash2(bx, by, seed + 13) * 3);
    const span = CORE_OUT - CORE_IN;
    for (let ix = 0; ix < nx; ix++) {
      for (let iy = 0; iy < ny; iy++) {
        const hl = hash2(bx * 4 + ix, by * 4 + iy, seed + 14);
        const height = Math.round(10 + hl * 60);
        const b: Building = {
          id: `${bx},${by},${ix},${iy}`,
          x0: ox + CORE_IN + Math.round((ix * span) / nx) + 2,
          x1: ox + CORE_IN + Math.round(((ix + 1) * span) / nx) - 2,
          y0: oy + CORE_IN + Math.round((iy * span) / ny) + 2,
          y1: oy + CORE_IN + Math.round(((iy + 1) * span) / ny) - 2,
          height, house: false, wallHp: 0, structHp: 0, doors: [], roof: Math.floor(hl * 991),
        };
        b.wallHp = Math.round(600 + 20 * height);
        b.structHp = Math.round(b.wallHp * Math.max(4, ((b.x1 - b.x0) * (b.y1 - b.y0)) / 60));
        addDoors(b, hl, [0, 1, 2, 3].filter((side) => hash2(bx * 4 + ix, by * 4 + iy, seed + 50 + side) < 0.45));
        if (clearOfRoadsAndWater(b, zone, seed, drySea, dryRiver)) out.push(b);
      }
    }
  } else {
    for (let ix = 0; ix < 4; ix++) {
      for (let iy = 0; iy < 2; iy++) {
        const h = hash2(bx * 8 + ix, by * 8 + iy, seed + 22);
        const x0 = ox + SUBURB_IN + 22 * ix + 5 + Math.floor(h * 3);
        const y0 = oy + SUBURB_IN + 44 * iy + 14 + Math.floor(h * 10);
        const b: Building = {
          id: `${bx},${by},h${ix},${iy}`, x0, y0, x1: x0 + 12, y1: y0 + 10,
          height: 6, house: true, wallHp: 120, structHp: 600, doors: [], roof: Math.floor(h * 977),
        };
        addDoors(b, h, h < 0.3 ? [0, 2] : [0]);
        if (clearOfRoadsAndWater(b, zone, seed, drySea, dryRiver)) out.push(b);
      }
    }
  }
  return out;
}

export function buildingsInBlock(bx: number, by: number, seed: number): Building[] {
  checkSeed(seed);
  const k = bkey(bx, by);
  if (k === lastBuildingsK) return lastBuildings;
  let list = buildingCache.get(k);
  if (!list) {
    if (buildingCache.size > 8_000) buildingCache.clear();
    list = makeBlock(bx, by, seed);
    buildingCache.set(k, list);
  }
  lastBuildingsK = k;
  lastBuildings = list;
  return list;
}

/** The building whose footprint contains the point (x, y), if any. */
export function buildingAt(x: number, y: number, seed: number): Building | null {
  const list = buildingsInBlock(Math.floor(x / BLOCK), Math.floor(y / BLOCK), seed);
  for (const b of list) if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) return b;
  return null;
}

/** Is cell (x, y) on the building's outer ring (its walls)? */
export const onRing = (b: Building, x: number, y: number): boolean =>
  x === b.x0 || y === b.y0 || x === b.x1 - 1 || y === b.y1 - 1;

export function isDoor(b: Building, x: number, y: number): boolean {
  const doors = b.doors;
  for (let i = 0; i < doors.length; i++) if (doors[i].x === x && doors[i].y === y) return true;
  return false;
}

/** Every building whose footprint overlaps the rectangle [x0, x1] × [y0, y1]. */
export function buildingsInRect(x0: number, y0: number, x1: number, y1: number, seed: number, limit = Infinity): Building[] {
  const out: Building[] = [];
  for (let by = Math.floor(y0 / BLOCK); by <= Math.floor(y1 / BLOCK); by++) {
    for (let bx = Math.floor(x0 / BLOCK); bx <= Math.floor(x1 / BLOCK); bx++) {
      for (const b of buildingsInBlock(bx, by, seed)) {
        if (b.x1 > x0 && b.x0 <= x1 && b.y1 > y0 && b.y0 <= y1) out.push(b);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ floor plans

/**
 * What a cell of a building's footprint is. A wall stops people, sight and
 * shots: the outside walls, and the load-bearing walls inside. A partition
 * wall inside stops people and sight, but a shot goes straight through it,
 * and so it does through a doorway, which people walk through but can't see
 * through. The values are the battle layout's codes (see structures.ts).
 */
export const Part = { Floor: 1, Wall: 2, Door: 3, Partition: 4 } as const;
export type Part = (typeof Part)[keyof typeof Part];

/** Closer in than this many metres a sample, the map shows what's inside buildings rather than their roofs. */
export const PLAN_S = 0.5;

/** Damage that knocks a hole in a partition wall, whatever the building. */
export const PARTITION_HP = 80;
/** The share of a shot's damage a partition wall soaks up as the shot goes through it (same as a fence in COVER_SOAK). */
export const PARTITION_SOAK = 0.2;
/** Damage that knocks a hole in a door, and the share of a shot's damage it soaks up. */
export const DOOR_HP = 30;
export const DOOR_SOAK = 0.2;

export interface Room {
  /** The room's floor, in 1 m cells: [x0, x1) × [y0, y1). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Plan {
  /** A `Part` for each cell of the footprint, row by row from its corner. */
  parts: Uint8Array;
  rooms: Room[];
  /** The room each cell of floor is in (an index into `rooms`), -1 for walls and doors; worked out when first asked. */
  room?: Int16Array;
}

/** Plans worked out lately. They're quick to work out again, and a city's worth would take a lot of memory. */
const plans = new Map<Building, Plan>();
let lastPlanned: Building | null = null;
let lastPlan: Plan | null = null;

/** The building's floor plan: its rooms, the walls between them and the doorways through those. */
export function planOf(b: Building): Plan {
  if (b === lastPlanned) return lastPlan!;
  let p = plans.get(b);
  if (!p) {
    if (plans.size >= 1_024) plans.clear();
    plans.set(b, (p = makePlan(b)));
  }
  lastPlanned = b;
  lastPlan = p;
  return p;
}

/** What the cell (x, y) of the building's footprint is. x and y must be whole metres inside it. */
export const partAt = (b: Building, x: number, y: number): Part => planOf(b).parts[(y - b.y0) * (b.x1 - b.x0) + x - b.x0] as Part;

/** The room the cell (x, y) of the building's footprint is in, or -1 if it's a wall or a doorway. */
export function roomAt(b: Building, x: number, y: number): number {
  const p = planOf(b);
  const w = b.x1 - b.x0;
  if (!p.room) {
    p.room = new Int16Array(w * (b.y1 - b.y0)).fill(-1);
    p.rooms.forEach((r, k) => {
      for (let ry = r.y0; ry < r.y1; ry++) p.room!.fill(k, (ry - b.y0) * w + r.x0 - b.x0, (ry - b.y0) * w + r.x1 - b.x0);
    });
  }
  return p.room[(y - b.y0) * w + x - b.x0];
}

/**
 * Split the inside of the building into rooms, one wall at a time, until no
 * room is too long; then knock a doorway through every wall. The first walls
 * across a building, the ones that span it, mostly hold it up; the rest are
 * partitions. No wall inside meets the outside wall beside a front door.
 */
function makePlan(b: Building): Plan {
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const parts = new Uint8Array(w * h).fill(Part.Floor);
  const at = (x: number, y: number) => (y - b.y0) * w + x - b.x0;
  for (let x = b.x0; x < b.x1; x++) parts[at(x, b.y0)] = parts[at(x, b.y1 - 1)] = Part.Wall;
  for (let y = b.y0; y < b.y1; y++) parts[at(b.x0, y)] = parts[at(b.x1 - 1, y)] = Part.Wall;
  for (const d of b.doors) parts[at(d.x, d.y)] = Part.Door;
  const rng = makeRng(Math.floor(hash2(b.x0, b.y0, b.roof + 61) * 4_294_967_296));
  const min = b.house ? 3 : 4;
  const max = b.house ? 5 : rng.int(9, 15);
  const rooms: Room[] = [];
  /** Each wall inside, as the cells it runs along. */
  const walls: { x0: number; y0: number; x1: number; y1: number; across: boolean }[] = [];
  /** Would a wall across the room at `pos` (a column if `across`, else a row) meet the outside wall beside a door? */
  const byDoor = (r: Room, across: boolean, pos: number): boolean =>
    b.doors.some((d) =>
      across
        ? Math.abs(d.x - pos) <= 1 && ((d.y === b.y0 && r.y0 === b.y0 + 1) || (d.y === b.y1 - 1 && r.y1 === b.y1 - 1))
        : Math.abs(d.y - pos) <= 1 && ((d.x === b.x0 && r.x0 === b.x0 + 1) || (d.x === b.x1 - 1 && r.x1 === b.x1 - 1)),
    );
  const split = (r: Room, depth: number): void => {
    const rw = r.x1 - r.x0;
    const rh = r.y1 - r.y0;
    // Now and then an office keeps a big open-plan room.
    if (!b.house && depth > 0 && Math.max(rw, rh) <= 2 * max && rng.chance(0.2)) {
      rooms.push(r);
      return;
    }
    // Split the long way first: a wall across it, from one side to the other.
    const ways = rw > rh || (rw === rh && rng.chance(0.5)) ? [true, false] : [false, true];
    for (const across of ways) {
      const len = across ? rw : rh;
      if (len <= max) continue;
      const lo = across ? r.x0 : r.y0;
      const options: number[] = [];
      for (let pos = lo + min; pos < lo + len - min; pos++) if (!byDoor(r, across, pos)) options.push(pos);
      if (!options.length) continue;
      // Nearer the middle than the ends, so it isn't all slivers.
      const pos = options[Math.floor(((rng.next() + rng.next()) / 2) * options.length)];
      const span = across ? rh : rw;
      const bearing = depth === 0 ? rng.chance(b.house ? 0.5 : 0.85) : depth === 1 && span >= 24 && rng.chance(0.5);
      const wall = across ? { x0: pos, y0: r.y0, x1: pos + 1, y1: r.y1, across } : { x0: r.x0, y0: pos, x1: r.x1, y1: pos + 1, across };
      for (let y = wall.y0; y < wall.y1; y++) for (let x = wall.x0; x < wall.x1; x++) parts[at(x, y)] = bearing ? Part.Wall : Part.Partition;
      walls.push(wall);
      split(across ? { ...r, x1: pos } : { ...r, y1: pos }, depth + 1);
      split(across ? { ...r, x0: pos + 1 } : { ...r, y0: pos + 1 }, depth + 1);
      return;
    }
    rooms.push(r);
  };
  split({ x0: b.x0 + 1, y0: b.y0 + 1, x1: b.x1 - 1, y1: b.y1 - 1 }, 0);
  // A doorway through every wall, where it has floor on both sides rather than another wall meeting it. Offices get
  // double doors where there's room, and a long wall a second doorway.
  for (const wl of walls) {
    const free: number[] = [];
    const len = wl.across ? wl.y1 - wl.y0 : wl.x1 - wl.x0;
    for (let i = 0; i < len; i++) {
      const x = wl.across ? wl.x0 : wl.x0 + i;
      const y = wl.across ? wl.y0 + i : wl.y0;
      const a = wl.across ? at(x - 1, y) : at(x, y - 1);
      const c = wl.across ? at(x + 1, y) : at(x, y + 1);
      if (parts[a] === Part.Floor && parts[c] === Part.Floor) free.push(i);
    }
    const doors = !b.house && len >= 20 && rng.chance(0.5) ? 2 : 1;
    for (let n = 0; n < doors && free.length; n++) {
      const k = rng.int(0, free.length - 1);
      const i = free[k];
      const wide = !b.house && free.includes(i + 1);
      for (const j of wide ? [i, i + 1] : [i]) parts[wl.across ? at(wl.x0, wl.y0 + j) : at(wl.x0 + j, wl.y0)] = Part.Door;
      free.splice(Math.max(0, k - 3), 7);
    }
  }
  return { parts, rooms };
}

// ------------------------------------------------------------------ cover

/**
 * What grows or stands on open ground that hides whoever is behind it without
 * stopping a shot or anyone walking through: tree canopies in parks, yards and
 * woods, hedgerows round the fields, and the fences and hedges between back yards.
 */
export const Cover = { None: 0, Tree: 1, Hedge: 2, Fence: 3 } as const;
export type Cover = (typeof Cover)[keyof typeof Cover];
/** Damage that clears a cell of each: a tree's branches shot away, a hedge torn through, a fence panel kicked in. */
export const COVER_HP: readonly number[] = [0, 80, 40, 20];
// What each is called is in strings.terrain.covers.
/**
 * The share of what's left of a shot that each metre of it soaks up as the shot goes through, taking that much damage
 * itself, up to what it has left. A tree's canopy is several metres across, so it soaks less a metre.
 */
export const COVER_SOAK: readonly number[] = [0, 0.1, 0.15, 0.2];

/** Is (x, y) under the canopy of one of the trees scattered over a grid of `cell` metres, `density` of its squares with one? */
export function treeAt(x: number, y: number, seed: number, cell: number, density: number): boolean {
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const h = hash2(cx + dx, cy + dy, seed + 31);
      if (h > density) continue;
      const tx = (cx + dx + 0.2 + 0.6 * hash2(cx + dx, cy + dy, seed + 32)) * cell;
      const ty = (cy + dy + 0.2 + 0.6 * hash2(cx + dx, cy + dy, seed + 33)) * cell;
      const tr = cell * (0.35 + 0.25 * h / density);
      if ((x - tx) ** 2 + (y - ty) ** 2 < tr * tr) return true;
    }
  }
  return false;
}

/** Woods in the countryside, sampled `s` metres at a time. */
export function forestAt(x: number, y: number, seed: number, s = 1): boolean {
  if (s <= 125) {
    const bx = Math.floor(x / BLOCK);
    const by = Math.floor(y / BLOCK);
    const i = zoneSlot(bx, by, seed);
    let m = blockMeta[i];
    if (!(m & 4)) {
      const f = fbm(bx * BLOCK + 50, by * BLOCK + 50, seed + 20, 4_000, 250, 4);
      m |= 4;
      if (f > 0.6 + BLOCK_FOREST_DRIFT) m |= 24; // uniform + all-forest
      else if (f <= 0.6 - BLOCK_FOREST_DRIFT) m |= 8; // uniform + no-forest
      blockMeta[i] = m;
    }
    if (m & 8) return (m & 16) !== 0;
  }
  return fbm(x, y, seed + 20, 4_000, Math.max(250, 2 * s), 4) > 0.6;
}

/** The countryside is farmed in squares this many metres across, with hedgerows round them. */
export const FIELD = 400;
/** Half the width of a hedgerow. */
export const HEDGEROW = 2.5;

/** How far (x, y) is from the nearest edge of the field it's in. */
export function fieldEdge(x: number, y: number): number {
  const fx = Math.floor(x / FIELD);
  const fy = Math.floor(y / FIELD);
  return Math.min(x - fx * FIELD, (fx + 1) * FIELD - x, y - fy * FIELD, (fy + 1) * FIELD - y);
}

/** A suburban block is four lots across and two deep inside its sidewalks, each with its house set back from the street. */
export const LOT_W = 22;
export const LOT_D = 44;
/** Front gardens are open to the street: the fences between neighbours start this far back from the sidewalk. */
const FRONT_YARD = 8;

/**
 * The fence or hedge, if any, on cell (lx, ly) of suburban block (bx, by), in
 * whole metres from the block's corner. One runs along the backs of the lots,
 * where the two rows meet, and one between each pair of neighbours from behind
 * their front gardens. Each stretch of it is a fence, a hedge or nothing.
 */
export function yardEdge(bx: number, by: number, lx: number, ly: number, seed: number): Cover {
  const back = SUBURB_IN + LOT_D;
  let stretch: number;
  if (ly === back) {
    if (lx < SUBURB_IN || lx >= BLOCK - SUBURB_IN) return Cover.None;
    stretch = Math.floor((lx - SUBURB_IN) / LOT_W);
  } else {
    const i = lx - SUBURB_IN;
    if (i <= 0 || i >= 4 * LOT_W || i % LOT_W) return Cover.None;
    if (ly < SUBURB_IN + FRONT_YARD || ly >= BLOCK - SUBURB_IN - FRONT_YARD) return Cover.None;
    stretch = 2 + 2 * (i / LOT_W) + (ly > back ? 1 : 0);
  }
  const h = hash2(bx * 16 + stretch, by, seed + 25);
  return h < 0.5 ? Cover.Fence : h < 0.75 ? Cover.Hedge : Cover.None;
}

/**
 * The cover on the 1 m cell (x, y) as the city was built. It's decided at the
 * cell's centre the way the map draws it there (see `baseColor` in terrain.ts),
 * so whatever looks like a tree, a hedge or a fence on the map hides people.
 * Water, beaches, roads, sidewalks and buildings have none.
 */
export function coverAt(x: number, y: number, seed: number): Cover {
  const px = x + 0.5;
  const py = y + 0.5;
  const bx = Math.floor(px / BLOCK);
  const by = Math.floor(py / BLOCK);
  const zone = blockZone(bx, by, seed);
  if (majorRoadAt(px, py, zone, 1) !== Road.None) return Cover.None;
  let c: Cover = Cover.None;
  if (zone === Zone.Rural) {
    if (forestAt(px, py, seed)) c = treeAt(px, py, seed + 7, 6, 0.85) ? Cover.Tree : Cover.None;
    else if (fieldEdge(px, py) < HEDGEROW) c = Cover.Hedge;
  } else if (parkBlock(bx, by, zone, seed)) {
    if (treeAt(px, py, seed, 9, 0.45)) c = Cover.Tree;
  } else {
    const lx = x - bx * BLOCK;
    const ly = y - by * BLOCK;
    if (zone === Zone.Core) {
      // Inside the sidewalks of a small park; any other block in the core is paved.
      if (lx < CORE_IN || lx >= CORE_OUT || ly < CORE_IN || ly >= CORE_OUT) return Cover.None;
      if (hash2(bx, by, seed + 11) < 0.06 && treeAt(px, py, seed, 9, 0.5)) c = Cover.Tree;
    } else {
      if (lx < SUBURB_IN || lx >= BLOCK - SUBURB_IN || ly < SUBURB_IN || ly >= BLOCK - SUBURB_IN) return Cover.None;
      for (const o of buildingsInBlock(bx, by, seed)) {
        // The house, and the shadow it casts.
        if (px >= o.x0 && px < o.x1 && py >= o.y0 && py < o.y1) return Cover.None;
        if (px > o.x0 + 1.5 && px < o.x1 + 2 && py > o.y0 + 1.5 && py < o.y1 + 2) return Cover.None;
      }
      c = yardEdge(bx, by, lx, ly, seed) || (treeAt(px, py, seed, 8, 0.22) ? Cover.Tree : Cover.None);
    }
  }
  if (!c) return c;
  if (blockAllDry(bx, by, seed)) return c;
  // Nothing grows in the water or on the beach.
  if (elevation(px, py, seed) < SEA_LEVEL + (zone === Zone.Core ? 0 : BEACH_MARGIN)) return Cover.None;
  return riverValue(px, py, seed, 1) < RIVER_HALF_WIDTH ? Cover.None : c;
}
