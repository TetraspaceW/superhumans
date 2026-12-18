// Geography and architecture of the city, as pure functions of (x, y, seed).
// The tile renderer draws from these and the battle rules collide with them,
// so what you see on the map is exactly what blocks movement and sight.

import { hash2, makeRng, type Rng } from '../core/rng';
import { fbm, fbmSlope, gridDist } from './noise';
import {
  BEACH_MARGIN, BLOCK, District, FIELD, HEDGEROW, HIGHWAY_BRIDGE_MIN, RING_ROAD, RIVER_HALF_WIDTH, Road, SEA_LEVEL,
  Zone, arterialDistX, arterialDistY, bigPark, classifyZoneAndDistrict, elevation, elevationSlope,
  fieldEdge, fieldInfo, getSeedParams, isArterialEdgeX, isArterialEdgeY, riverSlope, riverValue,
} from './geography';
import { Ground, airportBuildings, airportGround, airportSite, pavedGround, planeCover } from './airport';
import {
  HW_BARRIER, HW_LANES, HW_MEDIAN, HW_PAVED, Hw, ROADSIDE, SERVICE_GRASS, SERVICE_ROAD, curvedRoadMargin, highwayAt, hw,
  hwPaved, majorRoadAt, motorwayCloverleaves, motorwayJunctions, nearSlipRoad, otherRoadAt,
} from './highways';

export {
  BEACH_MARGIN, BLOCK, District, FIELD, HEDGEROW, HIGHWAY_BRIDGE_MIN, RING_ROAD, RIVER_HALF_WIDTH, Road, SEA_LEVEL,
  Zone, arterialDistX, arterialDistY, bigPark, curvedRoadMargin, elevation, elevationSlope, fieldEdge, fieldInfo,
  isArterialEdgeX, isArterialEdgeY, majorRoadAt, otherRoadAt, riverSlope, riverValue,
  HW_BARRIER, HW_LANES, HW_MEDIAN, HW_PAVED, Hw, ROADSIDE, SERVICE_GRASS, SERVICE_ROAD, hw, hwPaved, motorwayCloverleaves,
  motorwayJunctions,
};

// ------------------------------------------------------------------ block caches

const bkey = (bx: number, by: number) => (bx + 4096) * 8192 + (by + 4096);
let cacheSeed = NaN;
const ZONE_BITS = 15;
const zoneBx = new Int32Array(1 << ZONE_BITS);
const zoneBy = new Int32Array(1 << ZONE_BITS);
const zoneVal = new Uint8Array(1 << ZONE_BITS);
const distVal = new Uint8Array(1 << ZONE_BITS);
/** Bitmask per cached block: 1=dry checked, 2=all dry, 4=forest checked, 8=forest uniform, 16=all forest, 32=bigPark checked, 64=is bigPark, 128=curved checked, 256=clear of curved roads. */
const blockMeta = new Uint16Array(1 << ZONE_BITS);
const blockCache = new Map<number, BlockInfo>();

let lastZoneK = NaN;
let lastZone: Zone = Zone.Rural;
let lastDistrict: District = District.Rural;
let lastZoneSlot = 0;
let lastBlockK = NaN;
let lastBlock: BlockInfo | null = null;
let cachedHqBlock: { bx: number; by: number } | null = null;
let cachedHospitals: Hospital[] | null = null;

function checkSeed(seed: number): void {
  if (seed === cacheSeed) return;
  cacheSeed = seed;
  zoneVal.fill(0);
  distVal.fill(0);
  blockMeta.fill(0);
  blockCache.clear();
  plans.clear();
  lastZoneK = NaN;
  lastBlockK = NaN;
  lastBlock = null;
  lastPlanned = null;
  lastPlan = null;
  cachedHqBlock = null;
  cachedHospitals = null;
}

function zoneSlot(bx: number, by: number, seed: number): number {
  checkSeed(seed);
  const k = bkey(bx, by);
  if (k === lastZoneK) return lastZoneSlot;
  const i = (Math.imul(bx, 0x9e3779b1) ^ Math.imul(by, 0x85ebca77)) >>> (32 - ZONE_BITS);
  let z: Zone;
  let d: District;
  if (zoneVal[i] && zoneBx[i] === bx && zoneBy[i] === by) {
    z = (zoneVal[i] - 1) as Zone;
    d = distVal[i] as District;
  } else {
    const res = classifyZoneAndDistrict(bx * BLOCK + 50, by * BLOCK + 50, seed);
    z = res.zone;
    d = res.district;
    zoneBx[i] = bx;
    zoneBy[i] = by;
    zoneVal[i] = z + 1;
    distVal[i] = d;
    blockMeta[i] = 0;
  }
  lastZoneK = k;
  lastZone = z;
  lastDistrict = d;
  lastZoneSlot = i;
  return i;
}

/** Zones are decided per city block, so a block is entirely core, suburb or countryside. */
export function blockZone(bx: number, by: number, seed: number): Zone {
  if (seed === cacheSeed && bkey(bx, by) === lastZoneK) return lastZone;
  zoneSlot(bx, by, seed);
  return lastZone;
}

/** Coherent urban district of block (bx, by). */
export function blockDistrict(bx: number, by: number, seed: number): District {
  if (seed === cacheSeed && bkey(bx, by) === lastZoneK) return lastDistrict;
  zoneSlot(bx, by, seed);
  return lastDistrict;
}

/** Cached check for whether block (bx, by) is part of a big park or common. */
export function blockBigPark(bx: number, by: number, seed: number): boolean {
  const i = zoneSlot(bx, by, seed);
  let m = blockMeta[i];
  if (!(m & 32)) {
    const bp = lastZone !== Zone.Rural && bigPark(bx * BLOCK + 50, by * BLOCK + 50, seed);
    m |= bp ? 96 : 32;
    blockMeta[i] = m;
  }
  return (m & 64) !== 0;
}

/** Cached check for whether the entire 100 m block (bx, by) is well clear of all curved highways, rings, and radials. */
export function blockNoCurvedRoad(bx: number, by: number, seed: number): boolean {
  const i = zoneSlot(bx, by, seed);
  let m = blockMeta[i];
  if (!(m & 128)) {
    const clear = curvedRoadMargin(bx * BLOCK + 50, by * BLOCK + 50, lastZone, seed) > 85;
    m |= clear ? 384 : 128;
    blockMeta[i] = m;
  }
  return (m & 256) !== 0;
}

/**
 * Cached check for whether the whole of block (bx, by) is at least 10 m clear of the inner ring road, the A-roads and
 * the cross-centre avenues, so nothing there needs to know where they are to draw its junction markings.
 */
export function blockClearOfArterials(bx: number, by: number, seed: number): boolean {
  const i = zoneSlot(bx, by, seed);
  let m = blockMeta[i];
  if (!(m & 512)) {
    // From the middle of the block to its corners is a little under 71 m.
    const clear = curvedRoadMargin(bx * BLOCK + 50, by * BLOCK + 50, lastZone, seed, false) > 81;
    m |= clear ? 1536 : 512;
    blockMeta[i] = m;
  }
  return (m & 1024) !== 0;
}

const ELEV_SLOPE_1 = elevationSlope(1);
const RIVER_SLOPE_1 = riverSlope(1);
const FOREST_SLOPE_1 = fbmSlope(4_000, 250, 4);
const BLOCK_ELEV_DRIFT = ELEV_SLOPE_1 * BLOCK + 1e-9;
const BLOCK_RIVER_DRIFT = RIVER_SLOPE_1 * BLOCK + 1e-9;
const BLOCK_FOREST_DRIFT = FOREST_SLOPE_1 * BLOCK + 1e-9;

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

/** Is block (bx, by), in `zone`, a block given over to a big park or common? */
function parkBlock(bx: number, by: number, zone: Zone, seed: number): boolean {
  return zone !== Zone.Rural && blockBigPark(bx, by, seed);
}

export function isWater(x: number, y: number, seed: number): boolean {
  const bx = Math.floor(x / BLOCK);
  const by = Math.floor(y / BLOCK);
  if (blockAllDry(bx, by, seed)) return false;
  const e = elevation(x, y, seed);
  const sea = e < SEA_LEVEL;
  if (!sea && riverValue(x, y, seed, 1) >= RIVER_HALF_WIDTH) return false;
  const zone = blockZone(bx, by, seed);
  const road = majorRoadAt(x, y, zone, 1, seed);
  if (road === Road.Highway && e >= HIGHWAY_BRIDGE_MIN) return false;
  if (road === Road.Arterial && !sea && (zone === Zone.Core || e >= SEA_LEVEL + BEACH_MARGIN)) return false;
  return true;
}

// ------------------------------------------------------------------ buildings & block layout

export type BuildingKind =
  | 'hq' | 'tower' | 'office' | 'apartment' | 'rowhouse' | 'warehouse' | 'retail' | 'house' | 'barn'
  | 'hospital' | 'terminal' | 'hangar' | 'control';

export interface Building {
  id: string;
  /** Footprint in 1 m cells: [x0, x1) × [y0, y1). The outer ring of cells is wall. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
  house: boolean;
  kind: BuildingKind;
  /** Pitched roof ridge axis ('x' = ridge runs E-W, 'y' = ridge runs N-S), if pitched. */
  ridge?: 'x' | 'y';
  /** Damage needed to punch a hole in a wall cell. */
  wallHp: number;
  /** Total damage that brings the whole building down. */
  structHp: number;
  /** Outside wall cells that are doors: passable, but closed to sight (see `planOf` for the ones inside). */
  doors: { x: number; y: number }[];
  roof: number;
  /** The side (0=N, 1=E, 2=S, 3=W) it faces, for buildings whose floor plan has a front: the street, or the apron. */
  front?: number;
}

export type BlockStyle =
  | 'hq'
  | 'hospital'
  | 'airport'
  | 'rural'
  | 'ruralFarm'
  | 'bigPark'
  | 'pocketPark'
  | 'plaza'
  | 'paved'
  | 'gardenSquare'
  | 'terrace'
  | 'estate'
  | 'suburbRes'
  | 'suburbClose'
  | 'suburbRetail'
  | 'suburbPark';

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface YardLayout {
  /** true = two rows facing N & S (back spine runs E-W); false = two cols facing W & E (back spine runs N-S). */
  horiz: boolean;
  /** Local coordinate (0..100) of the spine back-garden fence/hedge. */
  mid: number;
  /** Local coordinates along the street axis of side fences/hedges between neighbouring lots. */
  splits: number[];
  /** Local coordinate range where side fences exist (leaving front gardens open to the street). */
  frontLo: number;
  frontHi: number;
  /** Local coordinate range of the back spine fence. */
  lotLo: number;
  lotHi: number;
}

export interface BlockInfo {
  bx: number;
  by: number;
  zone: Zone;
  district: District;
  style: BlockStyle;
  buildings: Building[];
  inX0: number;
  inY0: number;
  inX1: number;
  inY1: number;
  /** Paved patches inside grassy blocks (driveways, close lanes, footpaths, farmyards) in world coords. */
  paved: Rect[];
  /** Green patches inside paved blocks (garden squares, back-garden strips) in world coords. */
  green: Rect[];
  /** Parking bays inside paved blocks (world coords) for close-up markings. */
  parking: Rect[];
  /** Ambulance bays outside a hospital's emergency department (world coords), hatched close up. */
  bays?: Rect[];
  yard?: YardLayout;
  /**
   * In a block a motorway or another curved road cuts across, the rectangle (world coords) it was laid out on, the
   * largest clear of the road. The rest of the interior is planted or, in a paved block, a car park.
   */
  lay?: Rect;
}

export const CORE_IN = 9;
export const CORE_OUT = 91;
export const SUBURB_IN = 6;
/** Half the width of the street that runs along every block edge. */
export const streetHalfWidth = (zone: Zone): number => (zone === Zone.Core ? 6 : 4.5);

function inRects(rects: readonly Rect[], x: number, y: number): boolean {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1) return true;
  }
  return false;
}

/**
 * Is the ground at cell (x, y) paved (a road, street, sidewalk, driveway, path or paved
 * core block) rather than grass, woods or fields?
 */
/**
 * The prime downtown city block reserved for the team's Headquarters compound.
 * Searches outward from the city centre for the nearest dry, road-clear, full-sized urban block
 * surrounded by dry land (never in water or marooned on an isolated spit).
 */
export function hqBlock(seed: number): { bx: number; by: number } {
  checkSeed(seed);
  if (cachedHqBlock) return cachedHqBlock;
  const landSurround = (bx: number, by: number): boolean =>
    !isWater((bx - 1) * BLOCK + 50, by * BLOCK + 50, seed) &&
    !isWater((bx + 1) * BLOCK + 50, by * BLOCK + 50, seed) &&
    !isWater(bx * BLOCK + 50, (by - 1) * BLOCK + 50, seed) &&
    !isWater(bx * BLOCK + 50, (by + 1) * BLOCK + 50, seed);
  const fits = (bx: number, by: number, pass: number): boolean => {
    const z = blockZone(bx, by, seed);
    if (pass === 0 && z !== Zone.Core) return false;
    if (pass === 1 && z === Zone.Rural) return false;
    if (z !== Zone.Rural && blockBigPark(bx, by, seed)) return false;
    if (z === Zone.Core && hash2(bx, by, seed + 11) < 0.09) return false;
    if (!blockAllDry(bx, by, seed)) return false;
    if (pass <= 1 && !blockNoCurvedRoad(bx, by, seed)) return false;
    if (pass === 0 && (isArterialEdgeX(bx, seed) || isArterialEdgeX(bx + 1, seed) || isArterialEdgeY(by, seed) || isArterialEdgeY(by + 1, seed))) {
      return false;
    }
    if (pass <= 1 && !landSurround(bx, by)) return false;
    return true;
  };
  const limits = [180, 350, 480];
  for (let pass = 0; pass < 3; pass++) {
    const maxR = limits[pass];
    const step = pass === 2 ? 2 : 1;
    for (let r = 0; r <= maxR; r += step) {
      for (let i = -r; i <= r; i += step) {
        if (r === 0) {
          if (fits(0, 0, pass)) return (cachedHqBlock = { bx: 0, by: 0 });
          continue;
        }
        if (fits(i, -r, pass)) return (cachedHqBlock = { bx: i, by: -r });
        if (fits(i, r, pass)) return (cachedHqBlock = { bx: i, by: r });
        if (Math.abs(i) < r) {
          if (fits(-r, i, pass)) return (cachedHqBlock = { bx: -r, by: i });
          if (fits(r, i, pass)) return (cachedHqBlock = { bx: r, by: i });
        }
      }
    }
  }
  // Last-resort safeguard: scan for any non-water block in the entire 100 km region.
  for (let r = 0; r <= 480; r += 4) {
    for (let i = -r; i <= r; i += 4) {
      for (const [bx, by] of r === 0 ? [[0, 0]] : [[i, -r], [i, r], [-r, i], [r, i]]) {
        if (!isWater(bx * BLOCK + 50, by * BLOCK + 50, seed)) return (cachedHqBlock = { bx, by });
      }
    }
  }
  cachedHqBlock = { bx: 0, by: 0 };
  return cachedHqBlock;
}

/** World coordinates (metres) of the centre of the team's Headquarters Citadel. */
export function hqSpot(seed: number): { x: number; y: number } {
  const { bx, by } = hqBlock(seed);
  return { x: bx * BLOCK + 50, y: by * BLOCK + 50 };
}

export interface Hospital {
  bx: number;
  by: number;
}

/** How close two hospitals (or a hospital and the HQ) can be. */
const HOSPITAL_GAP = 2_500;
/** How many blocks out from where a hospital is wanted to look for a block to put it on. */
const HOSPITAL_REACH = 12;

/** The blocks on the square ring `r` blocks out from (bx, by). */
function ringBlocks(bx: number, by: number, r: number): [number, number][] {
  if (r === 0) return [[bx, by]];
  const out: [number, number][] = [];
  for (let i = -r; i <= r; i++) {
    out.push([bx + i, by - r], [bx + i, by + r]);
    if (Math.abs(i) < r) out.push([bx - r, by + i], [bx + r, by + i]);
  }
  return out;
}

/** A city with fewer hospitals than this where they're wanted gets more wherever else it's built up on dry land. */
const HOSPITALS_MIN = 6;

/**
 * The city's hospitals: a big teaching hospital in the inner city a few kilometres from the centre, and a district
 * general in each suburban town centre, each on a dry block of its own clear of the trunk roads, fronting a high
 * street where there's one to hand. None closer than `HOSPITAL_GAP` to another or to the HQ. Where the sea has
 * the centre or the town centres, the rest go on whatever of the city is dry land, nearest the HQ first.
 */
export function hospitals(seed: number): Hospital[] {
  checkSeed(seed);
  if (cachedHospitals) return cachedHospitals;
  const p = getSeedParams(seed);
  const hq = hqBlock(seed);
  const rng = makeRng((seed ^ 0x6f5a1c3d) >>> 0);
  const ang = rng.next() * Math.PI * 2;
  const dist = 2_600 + rng.next() * 1_600;
  const wanted = [{ x: Math.cos(ang) * dist, y: Math.sin(ang) * dist }, ...p.nodes.map((n) => ({ x: n.x, y: n.y }))];
  const onHighStreet = (bx: number, by: number): boolean =>
    isArterialEdgeX(bx, seed) || isArterialEdgeX(bx + 1, seed) || isArterialEdgeY(by, seed) || isArterialEdgeY(by + 1, seed);
  const dry = (bx: number, by: number): boolean => !isWater(bx * BLOCK + 50, by * BLOCK + 50, seed);
  const out: Hospital[] = [];
  const spaced = (bx: number, by: number): boolean =>
    Math.hypot(bx - hq.bx, by - hq.by) * BLOCK >= HOSPITAL_GAP &&
    out.every((o) => Math.hypot(bx - o.bx, by - o.by) * BLOCK >= HOSPITAL_GAP);
  const fits = (bx: number, by: number, pass: number): boolean =>
    blockZone(bx, by, seed) !== Zone.Rural &&
    !blockBigPark(bx, by, seed) &&
    blockAllDry(bx, by, seed) &&
    blockNoCurvedRoad(bx, by, seed) &&
    (pass > 0 || onHighStreet(bx, by)) &&
    dry(bx - 1, by) && dry(bx + 1, by) && dry(bx, by - 1) && dry(bx, by + 1) &&
    spaced(bx, by);
  for (const w of wanted) {
    const cbx = Math.floor(w.x / BLOCK);
    const cby = Math.floor(w.y / BLOCK);
    let found: [number, number] | null = null;
    for (let pass = 0; pass < 2 && !found; pass++) {
      for (let r = 0; r <= HOSPITAL_REACH && !found; r++) {
        for (const [bx, by] of ringBlocks(cbx, cby, r)) {
          if (fits(bx, by, pass)) {
            found = [bx, by];
            break;
          }
        }
      }
    }
    if (found) out.push({ bx: found[0], by: found[1] });
  }
  if (out.length < HOSPITALS_MIN) {
    const step = 2_000;
    const spots: [number, number][] = [];
    for (let x = -26_000; x <= 26_000; x += step) {
      for (let y = -26_000; y <= 26_000; y += step) if (Math.hypot(x, y) <= 26_000) spots.push([x, y]);
    }
    const hx = hq.bx * BLOCK;
    const hy = hq.by * BLOCK;
    spots.sort((p, q) => Math.hypot(p[0] - hx, p[1] - hy) - Math.hypot(q[0] - hx, q[1] - hy));
    for (const [x, y] of spots) {
      if (out.length >= HOSPITALS_MIN) break;
      const cbx = Math.floor(x / BLOCK);
      const cby = Math.floor(y / BLOCK);
      search: for (let r = 0; r <= 3; r++) {
        for (const [bx, by] of ringBlocks(cbx, cby, r)) {
          if (fits(bx, by, 1)) {
            out.push({ bx, by });
            break search;
          }
        }
      }
    }
  }
  cachedHospitals = out;
  return out;
}

/** The hospital on block (bx, by), if there is one. */
export function hospitalAt(bx: number, by: number, seed: number): Hospital | null {
  for (const h of hospitals(seed)) if (h.bx === bx && h.by === by) return h;
  return null;
}

/** World coordinates of the middle of a hospital's block. */
export const hospitalSpot = (h: Hospital): { x: number; y: number } => ({ x: h.bx * BLOCK + 50, y: h.by * BLOCK + 50 });

export function isPaved(x: number, y: number, seed: number): boolean {
  const px = x + 0.5;
  const py = y + 0.5;
  const bx = Math.floor(px / BLOCK);
  const by = Math.floor(py / BLOCK);
  const zone = blockZone(bx, by, seed);
  const clear = blockNoCurvedRoad(bx, by, seed);
  if (!clear) {
    const part = corridorAt(px, py, seed);
    if (part !== Hw.None) return hwPaved(part);
  }
  if (otherRoadAt(px, py, zone, 1, seed, clear) !== Road.None) return true;
  const ground = airportGround(px, py, seed);
  if (ground !== Ground.None) return pavedGround(ground);
  const info = blockInfo(bx, by, seed);
  // Outside the airport's rounded fence corners, its blocks are open country.
  if (info.style === 'rural' || info.style === 'airport') return false;
  if (info.style === 'ruralFarm') return inRects(info.paved, px, py);
  if (info.style === 'bigPark') return bigParkPath(px, py, seed);
  const lx = px - bx * BLOCK;
  const ly = py - by * BLOCK;
  if (lx < info.inX0 || lx >= info.inX1 || ly < info.inY0 || ly >= info.inY1) return true;
  if (info.lay && PLANTED.has(info.style) && rectGap(info.lay, px, py) > 0) return inRects(info.paved, px, py);
  if (info.style === 'hq' || info.style === 'hospital' || info.style === 'paved' || info.style === 'plaza' || info.style === 'suburbRetail') {
    return !inRects(info.green, px, py);
  }
  if (info.style === 'gardenSquare' || info.style === 'terrace') {
    return !inRects(info.green, px, py);
  }
  return inRects(info.paved, px, py);
}

/**
 * Is cell (x, y) on a road or a street, rather than a plaza, a car park or a yard inside a block?
 * Where a car can be left and still drive off.
 */
export function onStreet(x: number, y: number, seed: number): boolean {
  const px = x + 0.5;
  const py = y + 0.5;
  const bx = Math.floor(px / BLOCK);
  const by = Math.floor(py / BLOCK);
  const zone = blockZone(bx, by, seed);
  const clear = blockNoCurvedRoad(bx, by, seed);
  if (!clear) {
    const part = corridorAt(px, py, seed);
    if (part !== Hw.None) return hwPaved(part) && part !== Hw.Foot;
  }
  if (otherRoadAt(px, py, zone, 1, seed, clear) !== Road.None) return true;
  const ground = airportGround(px, py, seed);
  if (ground !== Ground.None) {
    return ground === Ground.Road || ground === Ground.Runway || ground === Ground.Taxiway || ground === Ground.Apron || ground === Ground.CarPark;
  }
  if (zone === Zone.Rural || parkBlock(bx, by, zone, seed)) return false;
  const edge = zone === Zone.Core ? CORE_IN : SUBURB_IN;
  const lx = px - bx * BLOCK;
  const ly = py - by * BLOCK;
  return lx < edge || lx >= BLOCK - edge || ly < edge || ly >= BLOCK - edge;
}

// ------------------------------------------------------------------ site validation

/**
 * Is rect `[x0,x1)×[y0,y1)` at least `pad` metres clear of every curved road, and outside every motorway
 * corridor's fence? Curved roads and corridors are tens of metres wide, so its edges and middle are enough to look at.
 */
function rectClearOfCurved(r: Rect, zone: Zone, seed: number, pad: number): boolean {
  const stepX = Math.max(1, Math.min(8, Math.floor((r.x1 - r.x0) / 2)));
  const stepY = Math.max(1, Math.min(8, Math.floor((r.y1 - r.y0) / 2)));
  for (let x = r.x0; x <= r.x1; x += stepX) {
    if (curvedRoadMargin(x, r.y0, zone, seed) < pad || curvedRoadMargin(x, r.y1, zone, seed) < pad) return false;
  }
  if (curvedRoadMargin(r.x1, r.y0, zone, seed) < pad || curvedRoadMargin(r.x1, r.y1, zone, seed) < pad) return false;
  for (let y = r.y0 + stepY; y < r.y1; y += stepY) {
    if (curvedRoadMargin(r.x0, y, zone, seed) < pad || curvedRoadMargin(r.x1, y, zone, seed) < pad) return false;
  }
  return curvedRoadMargin((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2, zone, seed) >= pad;
}

/** Spacing (metres) of the lattice `clearRect` looks for clear land on. */
const LAY_STEP = 4;
/** Neither side of the rectangle a cut block is laid out on is ever shorter than this; with less, it isn't built on. */
const LAY_MIN = 24;

/**
 * The largest rectangle of block interior `[ix0,ix1)×[iy0,iy1)` (world coords, whole metres) at least `pad` metres
 * clear of every curved road and motorway, the service roads alongside included. Null if all of it is clear; an
 * empty rectangle if no part at least `LAY_MIN` each way is.
 */
function clearRect(ix0: number, iy0: number, ix1: number, iy1: number, zone: Zone, seed: number, pad: number): Rect | null {
  const m = (x: number, y: number) => curvedRoadMargin(x, y, zone, seed);
  // The margin changes no faster than distance does, so samples LAY_STEP apart along the edges are enough to show
  // the road misses the block, and the corners of a lattice cell to show it misses the cell.
  let clear = true;
  for (let x = ix0; x <= ix1 && clear; x += LAY_STEP) clear = m(x, iy0) >= pad + LAY_STEP / 2 && m(x, iy1) >= pad + LAY_STEP / 2;
  for (let y = iy0; y <= iy1 && clear; y += LAY_STEP) clear = m(ix0, y) >= pad + LAY_STEP / 2 && m(ix1, y) >= pad + LAY_STEP / 2;
  if (clear && m(ix1, iy1) >= pad + LAY_STEP / 2) return null;

  const nx = Math.ceil((ix1 - ix0) / LAY_STEP);
  const ny = Math.ceil((iy1 - iy0) / LAY_STEP);
  const xs = Array.from({ length: nx + 1 }, (_, i) => Math.min(ix1, ix0 + i * LAY_STEP));
  const ys = Array.from({ length: ny + 1 }, (_, j) => Math.min(iy1, iy0 + j * LAY_STEP));
  const need = pad + LAY_STEP * Math.SQRT1_2;
  const ok: boolean[] = [];
  for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) ok.push(m(xs[i], ys[j]) >= need);
  // blocked[j][i]: lattice cells in row j to the left of column i that the road reaches.
  const blocked: number[][] = [];
  for (let j = 0; j < ny; j++) {
    const row = [0];
    for (let i = 0; i < nx; i++) {
      const c = ok[j * (nx + 1) + i] && ok[j * (nx + 1) + i + 1] && ok[(j + 1) * (nx + 1) + i] && ok[(j + 1) * (nx + 1) + i + 1];
      row.push(row[i] + (c ? 0 : 1));
    }
    blocked.push(row);
  }
  let best: Rect = { x0: ix0, y0: iy0, x1: ix0, y1: iy0 };
  let bestArea = 0;
  for (let c0 = 0; c0 < nx; c0++) {
    for (let c1 = c0 + 1; c1 <= nx; c1++) {
      const w = xs[c1] - xs[c0];
      if (w < LAY_MIN) continue;
      let r0 = 0;
      for (let j = 0; j <= ny; j++) {
        if (j < ny && blocked[j][c1] === blocked[j][c0]) continue;
        const h = ys[j] - ys[r0];
        if (h >= LAY_MIN && w * h > bestArea) {
          bestArea = w * h;
          best = { x0: xs[c0], y0: ys[r0], x1: xs[c1], y1: ys[j] };
        }
        r0 = j + 1;
      }
    }
  }
  if (!bestArea) return best;
  // Then out to the road, a metre at a time, wherever a side stopped short of the interior's edge.
  const edgeClear = (x0: number, y0: number, x1: number, y1: number): boolean => {
    const n = Math.max(1, Math.ceil(Math.max(x1 - x0, y1 - y0) / 2));
    for (let k = 0; k <= n; k++) if (m(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n) < pad + 1) return false;
    return true;
  };
  for (let k = 0; k < LAY_STEP - 1 && best.y0 > iy0 && edgeClear(best.x0, best.y0 - 1, best.x1, best.y0 - 1); k++) best.y0--;
  for (let k = 0; k < LAY_STEP - 1 && best.y1 < iy1 && edgeClear(best.x0, best.y1 + 1, best.x1, best.y1 + 1); k++) best.y1++;
  for (let k = 0; k < LAY_STEP - 1 && best.x0 > ix0 && edgeClear(best.x0 - 1, best.y0, best.x0 - 1, best.y1); k++) best.x0--;
  for (let k = 0; k < LAY_STEP - 1 && best.x1 < ix1 && edgeClear(best.x1 + 1, best.y0, best.x1 + 1, best.y1); k++) best.x1++;
  return best;
}

/** Check that a building footprint is clear of curved roads and motorway corridors, sea, beach, and rivers. */
function clearOfRoadsAndWater(
  b: Building, zone: Zone, seed: number, drySea: boolean, dryRiver: boolean, clearCurved: boolean,
): boolean {
  if (!clearCurved && !rectClearOfCurved(b, zone, seed, 4)) return false;
  return (drySea && dryRiver) || siteIsDry(b, zone, seed, drySea, dryRiver);
}

/**
 * Is the whole footprint dry land that can be built on: no sea, no river and,
 * outside the core (or for any house), no beach?
 */
function siteIsDry(b: Building, zone: Zone, seed: number, drySea: boolean, dryRiver: boolean): boolean {
  const shore = SEA_LEVEL + (zone === Zone.Core && !b.house ? 0 : BEACH_MARGIN);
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

// ------------------------------------------------------------------ building & door helpers

function addDoors(b: Building, fallback: number, sides: number[]): void {
  const mx = Math.floor((b.x0 + b.x1) / 2);
  const my = Math.floor((b.y0 + b.y1) / 2);
  const seen = new Set<number>();
  for (const side of sides) {
    if (seen.has(side)) continue;
    seen.add(side);
    if (side === 0) b.doors.push({ x: mx - 1, y: b.y0 }, { x: mx, y: b.y0 });
    else if (side === 1) b.doors.push({ x: b.x1 - 1, y: my - 1 }, { x: b.x1 - 1, y: my });
    else if (side === 2) b.doors.push({ x: mx - 1, y: b.y1 - 1 }, { x: mx, y: b.y1 - 1 });
    else if (side === 3) b.doors.push({ x: b.x0, y: my - 1 }, { x: b.x0, y: my });
  }
  if (!b.doors.length) addDoors(b, fallback, [fallback & 3]);
}

function createBuilding(
  id: string, x0: number, y0: number, x1: number, y1: number,
  height: number, kind: BuildingKind, roof: number, sides: number[], ridge?: 'x' | 'y',
): Building | null {
  const ix0 = Math.round(x0);
  const iy0 = Math.round(y0);
  const ix1 = Math.round(x1);
  const iy1 = Math.round(y1);
  const w = ix1 - ix0;
  const h = iy1 - iy0;
  const minSize = kind === 'house' ? 8 : 6;
  if (w < minSize || h < minSize) return null;
  const house = kind === 'house';
  let wallHp: number;
  let structHp: number;
  const area = w * h;
  if (house) {
    wallHp = 120;
    structHp = Math.round(480 + area * 1.1);
  } else if (kind === 'hq') {
    wallHp = 2_400;
    structHp = Math.round(wallHp * Math.max(8, area / 45));
  } else if (kind === 'barn') {
    wallHp = 220;
    structHp = Math.round(wallHp * Math.max(4, area / 65));
  } else if (kind === 'warehouse' || kind === 'retail') {
    wallHp = Math.round(480 + 20 * height);
    structHp = Math.round(wallHp * Math.max(4, area / 60));
  } else {
    wallHp = Math.round(600 + 20 * height);
    structHp = Math.round(wallHp * Math.max(4, area / 60));
  }
  const b: Building = {
    id, x0: ix0, y0: iy0, x1: ix1, y1: iy1,
    height: Math.round(height), house, kind,
    ...(ridge ? { ridge } : {}),
    wallHp, structHp, doors: [], roof,
  };
  addDoors(b, roof, sides);
  return b;
}

/** Which sides (0=N, 1=E, 2=S, 3=W) of rect `[x0,x1)×[y0,y1)` front onto the street perimeter of `[ix0,ix1)×[iy0,iy1)`. */
function streetSidesOf(x0: number, y0: number, x1: number, y1: number, ix0: number, iy0: number, ix1: number, iy1: number): number[] {
  const sides: number[] = [];
  if (y0 <= iy0 + 3) sides.push(0);
  if (x1 >= ix1 - 3) sides.push(1);
  if (y1 >= iy1 - 3) sides.push(2);
  if (x0 <= ix0 + 3) sides.push(3);
  return sides;
}

/** Subdivide a linear strip [lo, hi) into varied building segments of width in [minW, maxW] with `gap` between them. */
function splitStrip(lo: number, hi: number, minW: number, maxW: number, gap: number, rng: Rng): [number, number][] {
  const out: [number, number][] = [];
  let cur = lo;
  while (hi - cur >= minW) {
    const rem = hi - cur;
    if (rem <= maxW) {
      out.push([cur, hi]);
      break;
    }
    const hiPick = Math.min(maxW, rem - minW - gap);
    if (hiPick < minW) {
      out.push([cur, hi]);
      break;
    }
    const w = rng.int(minW, hiPick);
    out.push([cur, cur + w]);
    cur += w + gap;
  }
  return out;
}

/** Recursive unequal parceling of a rectangle `[x0,x1)×[y0,y1)` into varied building footprints. */
function splitParcels(
  x0: number, y0: number, x1: number, y1: number, minSpan: number, maxSpan: number, gap: number, rng: Rng, out: Rect[],
): void {
  const w = x1 - x0;
  const h = y1 - y0;
  const canX = w >= 2 * minSpan + gap;
  const canY = h >= 2 * minSpan + gap;
  if ((!canX && !canY) || (w <= maxSpan && h <= maxSpan && rng.chance(0.45))) {
    out.push({ x0, y0, x1, y1 });
    return;
  }
  const splitX = canX && (!canY || (w > h * 1.15 ? true : h > w * 1.15 ? false : rng.chance(0.5)));
  if (splitX) {
    const lo = x0 + minSpan;
    const hi = x1 - minSpan - gap;
    const cut = Math.round(lo + (0.25 + 0.5 * rng.next()) * (hi - lo));
    splitParcels(x0, y0, cut, y1, minSpan, maxSpan, gap, rng, out);
    splitParcels(cut + gap, y0, x1, y1, minSpan, maxSpan, gap, rng, out);
  } else {
    const lo = y0 + minSpan;
    const hi = y1 - minSpan - gap;
    const cut = Math.round(lo + (0.25 + 0.5 * rng.next()) * (hi - lo));
    splitParcels(x0, y0, x1, cut, minSpan, maxSpan, gap, rng, out);
    splitParcels(x0, cut + gap, x1, y1, minSpan, maxSpan, gap, rng, out);
  }
}

// ------------------------------------------------------------------ block generators

/**
 * A hospital's block: the main ward block along the street it fronts, with a forecourt for drop-offs; behind it the
 * emergency department, with its ambulance bay on the back street, a car park, and a garden.
 */
function layoutHospital(info: BlockInfo, seed: number): void {
  const { bx, by } = info;
  info.style = 'hospital';
  info.bays = [];
  const ox = bx * BLOCK;
  const oy = by * BLOCK;
  const ix0 = ox + info.inX0;
  const iy0 = oy + info.inY0;
  const ix1 = ox + info.inX1;
  const iy1 = oy + info.inY1;
  const rng = makeRng(Math.floor(hash2(bx, by, seed + 71) * 4_294_967_296));
  // Front onto the high street if there is one.
  const fronts: number[] = [];
  if (isArterialEdgeY(by, seed)) fronts.push(0);
  if (isArterialEdgeX(bx + 1, seed)) fronts.push(1);
  if (isArterialEdgeY(by + 1, seed)) fronts.push(2);
  if (isArterialEdgeX(bx, seed)) fronts.push(3);
  const f = fronts.length ? rng.pick(fronts) : rng.int(0, 3);
  const alongX = f === 0 || f === 2;
  // Local frame: u along the front, v in from it. `flip` puts the emergency department at the other end.
  const LU = alongX ? ix1 - ix0 : iy1 - iy0;
  const LV = alongX ? iy1 - iy0 : ix1 - ix0;
  const flip = rng.chance(0.5);
  const rect = (u0: number, v0: number, u1: number, v1: number): Rect => {
    if (flip) [u0, u1] = [LU - u1, LU - u0];
    if (f === 0) return { x0: ix0 + u0, y0: iy0 + v0, x1: ix0 + u1, y1: iy0 + v1 };
    if (f === 2) return { x0: ix0 + u0, y0: iy1 - v1, x1: ix0 + u1, y1: iy1 - v0 };
    if (f === 3) return { x0: ix0 + v0, y0: iy0 + u0, x1: ix0 + v1, y1: iy0 + u1 };
    return { x0: ix1 - v1, y0: iy0 + u0, x1: ix1 - v0, y1: iy0 + u1 };
  };
  const back = f ^ 2;
  // The ends of the frame: towards low u and high u, as they land in the world.
  const uLo = alongX ? (flip ? 1 : 3) : flip ? 2 : 0;
  const uHi = uLo ^ 2;
  const build = (key: string, r: Rect, height: number, front: number, sides: number[]): void => {
    const b = createBuilding(`${bx},${by},${key}`, r.x0, r.y0, r.x1, r.y1, height, 'hospital', rng.int(0, 990), sides);
    if (!b) return;
    b.front = front;
    info.buildings.push(b);
  };

  const depth = Math.min(rng.int(28, 32), LV - 39);
  build('hosp', rect(2, 6, LU - 2, 6 + depth), rng.int(26, 42), f, [f, back, uLo, uHi]);
  const v0 = 6 + depth + 5;
  const v1 = LV - 2;
  const ew = rng.int(26, 30);
  build('ae', rect(2, v0, 2 + ew, v1 - 13), rng.int(7, 9), back, [back, f, uHi]);
  info.bays.push(rect(2, v1 - 11, 2 + ew, v1));
  const gw = Math.min(22, LU - ew - 41);
  const parkHi = gw >= 12 ? LU - 2 - gw - 4 : LU - 2;
  info.parking.push(rect(ew + 7, v0, parkHi, v1));
  if (gw >= 12) info.green.push(rect(LU - 2 - gw, v0, LU - 2, v1));
  // A strip of lawn either side of the forecourt.
  info.green.push(rect(2, 0, 14, 4), rect(LU - 14, 0, LU - 2, 4));
}

/** Block styles whose `paved` rects are paths, driveways, lanes and yards across grass. */
const GRASSY: ReadonlySet<BlockStyle> = new Set<BlockStyle>(['ruralFarm', 'pocketPark', 'suburbPark', 'estate', 'suburbClose']);

function makeBlockInfo(bx: number, by: number, seed: number): BlockInfo {
  const info = layoutBlock(bx, by, seed);
  // A cut block where nothing fitted after all is planted or, if paved, a car park.
  if (info.lay && !info.buildings.length && info.style !== 'suburbPark') {
    const ox = bx * BLOCK;
    const oy = by * BLOCK;
    info.paved = [];
    info.green = [];
    info.parking = [];
    info.yard = undefined;
    info.lay = undefined;
    if (info.zone === Zone.Core || info.style === 'paved' || info.style === 'suburbRetail') {
      info.style = 'paved';
      info.parking.push({ x0: ox + info.inX0, y0: oy + info.inY0, x1: ox + info.inX1, y1: oy + info.inY1 });
    } else {
      info.style = 'suburbPark';
    }
  }
  // In a paved block a road cuts across, the strips left either side of where it's laid out are car parks.
  const lay = info.lay;
  if (lay && (info.style === 'paved' || info.style === 'suburbRetail')) {
    const ox = bx * BLOCK;
    const oy = by * BLOCK;
    const [x0, y0, x1, y1] = [ox + info.inX0, oy + info.inY0, ox + info.inX1, oy + info.inY1];
    for (const r of [
      { x0, y0, x1, y1: lay.y0 - 2 },
      { x0, y0: lay.y1 + 2, x1, y1 },
      { x0, y0: lay.y0, x1: lay.x0 - 2, y1: lay.y1 },
      { x0: lay.x1 + 2, y0: lay.y0, x1, y1: lay.y1 },
    ]) {
      if (r.x1 - r.x0 >= 8 && r.y1 - r.y0 >= 8) info.parking.push(r);
    }
  }
  // Paths, driveways, lanes and farmyards stop short of curved roads and motorway fences rather than running under them.
  if (info.paved.length && GRASSY.has(info.style) && !blockNoCurvedRoad(bx, by, seed)) {
    info.paved = info.paved.filter((r) => rectClearOfCurved(r, info.zone, seed, 0.5));
  }
  return info;
}

function layoutBlock(bx: number, by: number, seed: number): BlockInfo {
  const zone = blockZone(bx, by, seed);
  const district = blockDistrict(bx, by, seed);
  const ox = bx * BLOCK;
  const oy = by * BLOCK;
  const baseIn = zone === Zone.Core ? CORE_IN : SUBURB_IN;
  // Road-aware buildable inset: if a block edge borders a local High Street arterial, inset cleanly past its sidewalk.
  const artIn = 15;
  // `let`: a block a curved road cuts across is laid out on the part of it left clear (`info.lay`).
  let inX0 = zone !== Zone.Rural && isArterialEdgeX(bx, seed) ? artIn : baseIn;
  let inX1 = BLOCK - (zone !== Zone.Rural && isArterialEdgeX(bx + 1, seed) ? artIn : baseIn);
  let inY0 = zone !== Zone.Rural && isArterialEdgeY(by, seed) ? artIn : baseIn;
  let inY1 = BLOCK - (zone !== Zone.Rural && isArterialEdgeY(by + 1, seed) ? artIn : baseIn);

  const info: BlockInfo = {
    bx, by, zone, district,
    style: zone === Zone.Rural ? 'rural' : 'paved',
    buildings: [],
    inX0, inY0, inX1, inY1,
    paved: [],
    green: [],
    parking: [],
  };

  // Bespoke Headquarters compound: central Citadel tower + flanking wings + stone plaza + landscaped gardens.
  const hqb = hqBlock(seed);
  if (bx === hqb.bx && by === hqb.by) {
    info.style = 'hq';
    const cx = ox + 50;
    const cy = oy + 50;
    const citadel = createBuilding(`${bx},${by},hq`, cx - 18, cy - 18, cx + 18, cy + 18, 76, 'hq', 0, [0, 1, 2, 3]);
    const labWing = createBuilding(`${bx},${by},hqlab`, ox + 11, oy + 11, ox + 27, oy + 25, 16, 'office', 11, [1, 2]);
    const garageWing = createBuilding(`${bx},${by},hqgar`, ox + 73, oy + 75, ox + 89, oy + 89, 12, 'warehouse', 22, [0, 3]);
    if (citadel) info.buildings.push(citadel);
    if (labWing) info.buildings.push(labWing);
    if (garageWing) info.buildings.push(garageWing);
    // Symmetrical landscaped security gardens framing the stone forecourt.
    info.green.push(
      { x0: ox + 72, y0: oy + 12, x1: ox + 88, y1: oy + 26 },
      { x0: ox + 12, y0: oy + 74, x1: ox + 28, y1: oy + 88 },
    );
    // Vehicle staging apron tucked cleanly beside the garage annex (clear of the east walkway).
    info.parking.push({ x0: ox + 73, y0: oy + 55, x1: ox + 88, y1: oy + 72 });
    return info;
  }

  if (zone !== Zone.Rural && hospitalAt(bx, by, seed)) {
    layoutHospital(info, seed);
    return info;
  }

  // The airport: its terminal, hangars and control tower, each in a block of its own. No farmstead goes on the road in.
  const ap = airportSite(seed);
  if (ap) {
    if (ox < ap.x1 && ox + BLOCK > ap.x0 && oy < ap.y1 && oy + BLOCK > ap.y0) {
      info.style = 'airport';
      for (const ab of airportBuildings(ap)) {
        if (ab.x0 < ox || ab.x1 > ox + BLOCK || ab.y0 < oy || ab.y1 > oy + BLOCK) continue;
        const b = createBuilding(`${bx},${by},${ab.key}`, ab.x0, ab.y0, ab.x1, ab.y1, ab.height, ab.kind, Math.floor(hash2(bx, by, seed + 73) * 990), ab.sides);
        if (!b) continue;
        b.front = ab.front;
        for (const [x, y, dx, dy, n] of ab.extra) {
          for (let i = 0; i < n; i++) if (!isDoor(b, x + dx * i, y + dy * i)) b.doors.push({ x: x + dx * i, y: y + dy * i });
        }
        info.buildings.push(b);
      }
      return info;
    }
    const r = ap.road;
    if (zone === Zone.Rural && r && ox < r.x1 && ox + BLOCK > r.x0 && oy < r.y1 && oy + BLOCK > r.y0) return info;
  }

  // Organic multi-block parks & commons (core or suburb).
  if (zone !== Zone.Rural && blockBigPark(bx, by, seed)) {
    info.style = 'bigPark';
    return info;
  }

  // Core pocket parks & civic plazas (preserving exact hash2(bx, by, seed + 11) < 0.06 for pocket parks).
  const hb = hash2(bx, by, seed + 11);
  if (zone === Zone.Core) {
    if (hb < 0.06) {
      info.style = 'pocketPark';
      info.paved.push(
        { x0: ox + inX0, y0: oy + 49, x1: ox + inX1, y1: oy + 51 },
        { x0: ox + 49, y0: oy + inY0, x1: ox + 51, y1: oy + inY1 },
      );
      return info;
    }
    if (hb < 0.085) {
      info.style = 'plaza';
      return info;
    }
  }

  // Water & curved-road fast checks for the whole block.
  const shore = SEA_LEVEL + (zone === Zone.Core ? 0 : BEACH_MARGIN);
  const cx = ox + 50;
  const cy = oy + 50;
  const ce = elevation(cx, cy, seed);
  if (ce < shore - BLOCK_ELEV_DRIFT) {
    if (zone === Zone.Suburb) info.style = 'suburbRes';
    return info;
  }
  const drySea = ce >= shore + BLOCK_ELEV_DRIFT;
  const dryRiver = riverValue(cx, cy, seed, 1) >= RIVER_HALF_WIDTH + BLOCK_RIVER_DRIFT;
  const clearCurved = curvedRoadMargin(cx, cy, zone, seed) > 85;

  const rng = makeRng(Math.floor(hash2(bx, by, seed + 19) * 4_294_967_296));
  let ix0 = ox + inX0;
  let iy0 = oy + inY0;
  let ix1 = ox + inX1;
  let iy1 = oy + inY1;
  let seq = 0;

  const tryAdd = (b: Building | null): boolean => {
    if (!b) return false;
    if (b.x0 < ox || b.x1 > ox + BLOCK || b.y0 < oy || b.y1 > oy + BLOCK) return false;
    for (let i = 0; i < info.buildings.length; i++) {
      const o = info.buildings[i];
      if (b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1) return false;
    }
    if (!clearOfRoadsAndWater(b, zone, seed, drySea && !b.house, dryRiver, clearCurved)) return false;
    info.buildings.push(b);
    return true;
  };

  // ---------------- RURAL: farmsteads & crossroads hamlets ----------------
  if (zone === Zone.Rural) {
    if (forestAt(cx, cy, seed)) return info;
    // Check if near a rural radial trunk road (hamlet / roadside farmstead) or sparse interior farmstead.
    // Hamlets and farms gather along the A-roads, not the motorways (which have no way on or off but at junctions).
    const rd = curvedRoadMargin(cx, cy, zone, seed, false);
    const nearRoad = rd < 95 && rd > -5;
    const hr = hash2(bx, by, seed + 61);
    const isHamlet = nearRoad && hr < 0.08;
    const isFarm = !isHamlet && ((nearRoad && hr < 0.22) || hr < 0.022);
    if (!isHamlet && !isFarm) return info;

    // Ensure the farmyard sits clear of field hedgerows so rural buildings never collide with hedges.
    if (fieldEdge(cx, cy, seed) < 42) return info;
    info.style = 'ruralFarm';

    if (isHamlet) {
      // Small crossroads hamlet / village cluster: 3–5 cottages + country store / barn.
      const yx0 = ox + 12;
      const yy0 = oy + 12;
      const yy1 = oy + 88;
      info.paved.push({ x0: ox + 42, y0: yy0, x1: ox + 56, y1: yy1 });
      const slots: [number, number, number, number, BuildingKind, number][] = [
        [yx0 + 2, yy0 + 4, 12, 10, 'house', 1],
        [yx0 + 4, yy0 + 30, 14, 11, 'retail', 1],
        [yx0 + 2, yy0 + 54, 12, 10, 'house', 1],
        [ox + 60, yy0 + 8, 13, 10, 'house', 3],
        [ox + 60, yy0 + 44, 18, 12, 'barn', 3],
      ];
      for (const [sx, sy, sw, sh, kind, side] of slots) {
        if (!rng.chance(0.8)) continue;
        const jx = rng.int(-2, 2);
        const jy = rng.int(-3, 3);
        const ridge = sw >= sh ? 'x' : 'y';
        const b = createBuilding(
          `${bx},${by},v${seq++}`, sx + jx, sy + jy, sx + jx + sw, sy + jy + sh,
          kind === 'house' ? rng.int(5, 7) : rng.int(6, 9), kind, rng.int(0, 990),
          [side], kind === 'retail' ? undefined : ridge,
        );
        tryAdd(b);
      }
    } else {
      // Classic farmstead: 1 farmhouse + 1–2 barns around a compact gravel farmyard.
      const fx = ox + rng.int(22, 34);
      const fy = oy + rng.int(22, 34);
      const fw = rng.int(11, 14);
      const fh = rng.int(9, 11);
      const house = createBuilding(
        `${bx},${by},f${seq++}`, fx, fy, fx + fw, fy + fh,
        rng.int(6, 7), 'house', rng.int(0, 990), [2, 0], fw >= fh ? 'x' : 'y',
      );
      if (tryAdd(house)) {
        info.paved.push({ x0: fx - 2, y0: fy + fh + 1, x1: fx + fw + 22, y1: fy + fh + 15 });
        const bw = rng.int(16, 24);
        const bh = rng.int(10, 14);
        const barn1 = createBuilding(
          `${bx},${by},b${seq++}`, fx + fw + 6, fy + 2, fx + fw + 6 + bw, fy + 2 + bh,
          rng.int(7, 9), 'barn', rng.int(0, 990), [2, 3], 'x',
        );
        tryAdd(barn1);
        if (rng.chance(0.55)) {
          const b2w = rng.int(12, 18);
          const b2h = rng.int(9, 12);
          const barn2 = createBuilding(
            `${bx},${by},b${seq++}`, fx + 2, fy + fh + 16, fx + 2 + b2w, fy + fh + 16 + b2h,
            rng.int(6, 8), 'barn', rng.int(0, 990), [0], 'x',
          );
          tryAdd(barn2);
        }
      }
    }
    if (!info.buildings.length) {
      info.style = 'rural';
      info.paved.length = 0;
    }
    return info;
  }

  // ---------------- BLOCKS A MOTORWAY OR ANOTHER CURVED ROAD CUTS ACROSS ----------------
  // Laid out afresh on the largest rectangle the road leaves clear, so the lots and yards face it (and the service
  // road alongside a motorway) instead of running under it; the land left over is planted, or a car park.
  let cutN = 0;
  let cutE = 0;
  let cutS = 0;
  let cutW = 0;
  if (!clearCurved) {
    const lay = clearRect(ix0, iy0, ix1, iy1, zone, seed, 1);
    if (lay && lay.x1 <= lay.x0) {
      // Too little left to build on: a planted embankment or, in the core, a car park.
      if (zone === Zone.Core) info.parking.push({ x0: ix0, y0: iy0, x1: ix1, y1: iy1 });
      else info.style = 'suburbPark';
      return info;
    }
    if (lay) {
      info.lay = lay;
      cutN = lay.y0 - iy0;
      cutE = ix1 - lay.x1;
      cutS = iy1 - lay.y1;
      cutW = lay.x0 - ix0;
      ix0 = lay.x0;
      iy0 = lay.y0;
      ix1 = lay.x1;
      iy1 = lay.y1;
      inX0 = ix0 - ox;
      inY0 = iy0 - oy;
      inX1 = ix1 - ox;
      inY1 = iy1 - oy;
    }
  }
  const cut = info.lay !== undefined;
  /** In a cut block, whether its north and south sides face the road, rather than its east and west. */
  const cutHoriz = cutN + cutS >= cutE + cutW;
  /** Where the paths across a park or an estate's lawns run: across the middle of the land it's laid out on. */
  const midX = cut ? Math.floor((ix0 + ix1) / 2) - 1 : ox + 49;
  const midY = cut ? Math.floor((iy0 + iy1) / 2) - 1 : oy + 49;

  // Out-of-town shopping by the slip roads: a big shed with its car park on the side toward the road.
  if (cut && zone === Zone.Suburb && district !== District.Terrace && ix1 - ix0 >= 36 && iy1 - iy0 >= 36 &&
    hash2(bx, by, seed + 71) < 0.6 && nearSlipRoad(cx, cy, seed, 420)) {
    info.style = 'paved';
    const side = cutHoriz ? (cutN >= cutS ? 0 : 2) : (cutW >= cutE ? 3 : 1);
    const span = side === 0 || side === 2 ? iy1 - iy0 : ix1 - ix0;
    const apron = Math.max(14, Math.min(28, Math.round(span * 0.42)));
    const r = { x0: ix0 + 3, y0: iy0 + 3, x1: ix1 - 3, y1: iy1 - 3 };
    const park = { x0: ix0 + 2, y0: iy0 + 2, x1: ix1 - 2, y1: iy1 - 2 };
    if (side === 0) { r.y0 = iy0 + apron; park.y1 = r.y0 - 3; }
    else if (side === 2) { r.y1 = iy1 - apron; park.y0 = r.y1 + 3; }
    else if (side === 3) { r.x0 = ix0 + apron; park.x1 = r.x0 - 3; }
    else { r.x1 = ix1 - apron; park.x0 = r.x1 + 3; }
    const kind: BuildingKind = rng.chance(0.65) ? 'retail' : 'warehouse';
    tryAdd(createBuilding(`${bx},${by},rp${seq++}`, r.x0, r.y0, r.x1, r.y1, rng.int(8, 12), kind, rng.int(0, 990), [side, (side + 2) & 3], kind === 'warehouse' ? (r.x1 - r.x0 >= r.y1 - r.y0 ? 'x' : 'y') : undefined));
    info.parking.push(park);
    return info;
  }

  // ---------------- SUBURB PARK / COMMON ----------------
  const onArt = isArterialEdgeX(bx, seed) || isArterialEdgeX(bx + 1, seed) || isArterialEdgeY(by, seed) || isArterialEdgeY(by + 1, seed);
  if (zone === Zone.Suburb && district !== District.Terrace && hb < 0.055) {
    info.style = 'suburbPark';
    info.paved.push(
      { x0: ix0, y0: midY, x1: ix1, y1: midY + 2 },
      { x0: midX, y0: iy0, x1: midX + 2, y1: iy1 },
    );
    return info;
  }

  // ---------------- SUBURB ARTERIAL HIGH STREET / PARADE ----------------
  if (zone === Zone.Suburb && district !== District.Terrace && onArt && hb > 0.62) {
    info.style = 'suburbRetail';
    const horiz = isArterialEdgeY(by, seed) || isArterialEdgeY(by + 1, seed);
    const north = isArterialEdgeY(by, seed);
    const west = isArterialEdgeX(bx, seed);
    // High-street parade: shops front directly onto the arterial High Street, with service car park & green strip behind!
    if (horiz) {
      const depth = rng.int(16, 21);
      const ry0 = north ? iy0 + 1 : iy1 - depth - 1;
      const ry1 = ry0 + depth;
      const backY0 = north ? ry1 + 3 : iy0 + 3;
      const backY1 = north ? iy1 - 3 : ry0 - 3;
      if (backY1 - backY0 >= 14) {
        const splitY = Math.round((backY0 + backY1) / 2);
        if (north) {
          info.parking.push({ x0: ix0 + 3, y0: backY0, x1: ix1 - 3, y1: splitY });
          if (backY1 - splitY >= 12) info.green.push({ x0: ix0 + 4, y0: splitY + 3, x1: ix1 - 4, y1: backY1 });
        } else {
          info.parking.push({ x0: ix0 + 3, y0: splitY, x1: ix1 - 3, y1: backY1 });
          if (splitY - backY0 >= 12) info.green.push({ x0: ix0 + 4, y0: backY0, x1: ix1 - 4, y1: splitY - 3 });
        }
      }
      const segs = splitStrip(ix0 + 1, ix1 - 1, 12, 22, 1, rng);
      for (const [sx0, sx1] of segs) {
        const doorSide = north ? 0 : 2;
        const b = createBuilding(
          `${bx},${by},r${seq++}`, sx0, ry0, sx1, ry1,
          rng.int(7, 11), 'retail', rng.int(0, 990), [doorSide, doorSide ^ 2],
        );
        tryAdd(b);
      }
    } else {
      const depth = rng.int(16, 21);
      const rx0 = west ? ix0 + 1 : ix1 - depth - 1;
      const rx1 = rx0 + depth;
      const backX0 = west ? rx1 + 3 : ix0 + 3;
      const backX1 = west ? ix1 - 3 : rx0 - 3;
      if (backX1 - backX0 >= 14) {
        const splitX = Math.round((backX0 + backX1) / 2);
        if (west) {
          info.parking.push({ x0: backX0, y0: iy0 + 3, x1: splitX, y1: iy1 - 3 });
          if (backX1 - splitX >= 12) info.green.push({ x0: splitX + 3, y0: iy0 + 4, x1: backX1, y1: iy1 - 4 });
        } else {
          info.parking.push({ x0: splitX, y0: iy0 + 3, x1: backX1, y1: iy1 - 3 });
          if (splitX - backX0 >= 12) info.green.push({ x0: backX0, y0: iy0 + 4, x1: splitX - 3, y1: iy1 - 4 });
        }
      }
      const segs = splitStrip(iy0 + 1, iy1 - 1, 12, 22, 1, rng);
      for (const [sy0, sy1] of segs) {
        const doorSide = west ? 3 : 1;
        const b = createBuilding(
          `${bx},${by},r${seq++}`, rx0, sy0, rx1, sy1,
          rng.int(7, 11), 'retail', rng.int(0, 990), [doorSide, doorSide ^ 2],
        );
        tryAdd(b);
      }
    }
    return info;
  }

  // ---------------- CORE: FINANCIAL (Skyscrapers, towers, corporate plazas) ----------------
  if (district === District.Financial) {
    info.style = 'paved';
    const roll = rng.next();
    if (roll < 0.35) {
      // Unequal parceling with tall towers + mid-rise annexes.
      const parcels: Rect[] = [];
      splitParcels(ix0 + 1, iy0 + 1, ix1 - 1, iy1 - 1, 18, 38, 3, rng, parcels);
      for (const p of parcels) {
        const area = (p.x1 - p.x0) * (p.y1 - p.y0);
        const tall = area > 420 || rng.chance(0.55);
        const h = tall ? rng.int(38, 92) : rng.int(18, 42);
        const kind: BuildingKind = h >= 36 ? 'tower' : 'office';
        const st = streetSidesOf(p.x0, p.y0, p.x1, p.y1, ix0 + 1, iy0 + 1, ix1 - 1, iy1 - 1);
        const sides = st.length ? st.filter((_, idx) => idx === 0 || rng.chance(0.5)) : [rng.int(0, 3)];
        if (rng.chance(0.35)) sides.push((sides[0] + 2) & 3);
        tryAdd(createBuilding(`${bx},${by},f${seq++}`, p.x0, p.y0, p.x1, p.y1, h, kind, rng.int(0, 990), sides));
      }
    } else if (roll < 0.68) {
      // Perimeter towers framing a central corporate atrium / plaza.
      const dN = rng.int(17, 23);
      const dS = rng.int(17, 23);
      const dW = rng.int(16, 22);
      const dE = rng.int(16, 22);
      for (const [sx0, sx1] of splitStrip(ix0 + 1, ix1 - 1, 18, 36, 3, rng)) {
        const h = rng.int(30, 82);
        tryAdd(createBuilding(`${bx},${by},fn${seq++}`, sx0, iy0 + 1, sx1, iy0 + 1 + dN, h, h >= 36 ? 'tower' : 'office', rng.int(0, 990), [0, 2]));
      }
      for (const [sx0, sx1] of splitStrip(ix0 + 1, ix1 - 1, 18, 36, 3, rng)) {
        const h = rng.int(30, 82);
        tryAdd(createBuilding(`${bx},${by},fs${seq++}`, sx0, iy1 - 1 - dS, sx1, iy1 - 1, h, h >= 36 ? 'tower' : 'office', rng.int(0, 990), [2, 0]));
      }
      const midY0 = iy0 + dN + 4;
      const midY1 = iy1 - dS - 4;
      if (midY1 - midY0 >= 16) {
        const hW = rng.int(24, 66);
        tryAdd(createBuilding(`${bx},${by},fw${seq++}`, ix0 + 1, midY0, ix0 + 1 + dW, midY1, hW, hW >= 36 ? 'tower' : 'office', rng.int(0, 990), [3, 1]));
        const hE = rng.int(24, 66);
        tryAdd(createBuilding(`${bx},${by},fe${seq++}`, ix1 - 1 - dE, midY0, ix1 - 1, midY1, hE, hE >= 36 ? 'tower' : 'office', rng.int(0, 990), [1, 3]));
      }
    } else if (roll < 0.84) {
      // Landmark supertall tower with setback forecourt + corner podium/annexes.
      const pad = rng.int(6, 11);
      const tx0 = ix0 + pad;
      const ty0 = iy0 + pad;
      const tx1 = ix1 - pad - rng.int(0, 14);
      const ty1 = iy1 - pad - rng.int(0, 12);
      tryAdd(createBuilding(`${bx},${by},fl${seq++}`, tx0, ty0, tx1, ty1, rng.int(58, 98), 'tower', rng.int(0, 990), [0, 1, 2, 3].filter((s) => s === 0 || rng.chance(0.5))));
      if (ix1 - tx1 >= 14) {
        tryAdd(createBuilding(`${bx},${by},fa${seq++}`, tx1 + 3, ty0, ix1 - 1, iy1 - 2, rng.int(16, 32), 'office', rng.int(0, 990), [1, 3]));
      }
      if (iy1 - ty1 >= 14) {
        tryAdd(createBuilding(`${bx},${by},fb${seq++}`, ix0 + 2, ty1 + 3, tx1, iy1 - 1, rng.int(14, 28), 'office', rng.int(0, 990), [2, 0]));
      }
    } else {
      // Twin-avenue dense commercial strip with central service lane.
      const horiz = rng.chance(0.5);
      if (horiz) {
        const alley = Math.round((iy0 + iy1) / 2) + rng.int(-3, 3);
        for (const [sx0, sx1] of splitStrip(ix0 + 1, ix1 - 1, 14, 28, 2, rng)) {
          const h = rng.int(24, 68);
          tryAdd(createBuilding(`${bx},${by},ft${seq++}`, sx0, iy0 + 1, sx1, alley - 2, h, h >= 36 ? 'tower' : 'office', rng.int(0, 990), [0, 2]));
        }
        for (const [sx0, sx1] of splitStrip(ix0 + 1, ix1 - 1, 14, 28, 2, rng)) {
          const h = rng.int(24, 68);
          tryAdd(createBuilding(`${bx},${by},fb${seq++}`, sx0, alley + 3, sx1, iy1 - 1, h, h >= 36 ? 'tower' : 'office', rng.int(0, 990), [2, 0]));
        }
      } else {
        const alley = Math.round((ix0 + ix1) / 2) + rng.int(-3, 3);
        for (const [sy0, sy1] of splitStrip(iy0 + 1, iy1 - 1, 14, 28, 2, rng)) {
          const h = rng.int(24, 68);
          tryAdd(createBuilding(`${bx},${by},fl${seq++}`, ix0 + 1, sy0, alley - 2, sy1, h, h >= 36 ? 'tower' : 'office', rng.int(0, 990), [3, 1]));
        }
        for (const [sy0, sy1] of splitStrip(iy0 + 1, iy1 - 1, 14, 28, 2, rng)) {
          const h = rng.int(24, 68);
          tryAdd(createBuilding(`${bx},${by},fr${seq++}`, alley + 3, sy0, ix1 - 1, sy1, h, h >= 36 ? 'tower' : 'office', rng.int(0, 990), [1, 3]));
        }
      }
    }
    return info;
  }

  // ---------------- CORE: INDUSTRIAL / WHARVES / LOGISTICS ----------------
  if (district === District.Industrial) {
    info.style = 'paved';
    const roll = rng.next();
    if (roll < 0.45) {
      // Twin long warehouses + paved loading yard & small dispatch office.
      const horiz = rng.chance(0.5);
      if (horiz) {
        const h1 = rng.int(18, 26);
        const h2 = rng.int(16, 24);
        const w1 = rng.int(36, Math.max(38, ix1 - ix0 - 6));
        tryAdd(createBuilding(`${bx},${by},w${seq++}`, ix0 + 2, iy0 + 2, ix0 + 2 + w1, iy0 + 2 + h1, rng.int(7, 13), 'warehouse', rng.int(0, 990), [0, 2], 'x'));
        const w2 = rng.int(30, Math.max(32, ix1 - ix0 - 18));
        tryAdd(createBuilding(`${bx},${by},w${seq++}`, ix1 - 2 - w2, iy1 - 2 - h2, ix1 - 2, iy1 - 2, rng.int(7, 12), 'warehouse', rng.int(0, 990), [2, 0], 'x'));
        if (ix1 - 2 - w2 - (ix0 + 2) >= 14) {
          tryAdd(createBuilding(`${bx},${by},o${seq++}`, ix0 + 2, iy1 - 2 - 14, ix0 + 16, iy1 - 2, rng.int(8, 12), 'office', rng.int(0, 990), [2, 3]));
        }
        if (iy1 - 2 - h2 - (iy0 + 2 + h1) >= 12) {
          info.parking.push({ x0: ix0 + 4, y0: iy0 + 4 + h1, x1: ix1 - 4, y1: iy1 - 4 - h2 });
        }
      } else {
        const w1 = rng.int(18, 26);
        const w2 = rng.int(16, 24);
        const h1 = rng.int(36, Math.max(38, iy1 - iy0 - 6));
        tryAdd(createBuilding(`${bx},${by},w${seq++}`, ix0 + 2, iy0 + 2, ix0 + 2 + w1, iy0 + 2 + h1, rng.int(7, 13), 'warehouse', rng.int(0, 990), [3, 1], 'y'));
        const h2 = rng.int(30, Math.max(32, iy1 - iy0 - 18));
        tryAdd(createBuilding(`${bx},${by},w${seq++}`, ix1 - 2 - w2, iy1 - 2 - h2, ix1 - 2, iy1 - 2, rng.int(7, 12), 'warehouse', rng.int(0, 990), [1, 3], 'y'));
        if (ix1 - 2 - w2 - (ix0 + 2 + w1) >= 12) {
          info.parking.push({ x0: ix0 + 4 + w1, y0: iy0 + 4, x1: ix1 - 4 - w2, y1: iy1 - 4 });
        }
      }
    } else if (roll < 0.8) {
      // Multi-unit light industrial estate (3–6 warehouse units separated by wide truck lanes).
      const parcels: Rect[] = [];
      splitParcels(ix0 + 2, iy0 + 2, ix1 - 2, iy1 - 2, 16, 36, 6, rng, parcels);
      for (const p of parcels) {
        const kind: BuildingKind = (p.x1 - p.x0) * (p.y1 - p.y0) < 260 && rng.chance(0.4) ? 'office' : 'warehouse';
        const st = streetSidesOf(p.x0, p.y0, p.x1, p.y1, ix0 + 2, iy0 + 2, ix1 - 2, iy1 - 2);
        const sides = st.length ? [st[0], (st[0] + 2) & 3] : [0, 2];
        tryAdd(createBuilding(
          `${bx},${by},w${seq++}`, p.x0, p.y0, p.x1, p.y1,
          rng.int(7, 12), kind, rng.int(0, 990), sides,
          kind === 'warehouse' ? (p.x1 - p.x0 >= p.y1 - p.y0 ? 'x' : 'y') : undefined,
        ));
      }
    } else {
      // Large logistics depot + generous staging yard.
      const dw = Math.min(54, ix1 - ix0 - 16);
      const dh = Math.min(44, iy1 - iy0 - 18);
      const flipX = rng.chance(0.5);
      const flipY = rng.chance(0.5);
      const x0 = flipX ? ix1 - 2 - dw : ix0 + 2;
      const y0 = flipY ? iy1 - 2 - dh : iy0 + 2;
      tryAdd(createBuilding(`${bx},${by},d${seq++}`, x0, y0, x0 + dw, y0 + dh, rng.int(9, 14), 'warehouse', rng.int(0, 990), [0, 1, 2, 3].filter((s) => s === (flipY ? 2 : 0) || rng.chance(0.5)), 'x'));
      if (flipY) info.parking.push({ x0: ix0 + 4, y0: iy0 + 3, x1: ix1 - 4, y1: y0 - 3 });
      else info.parking.push({ x0: ix0 + 4, y0: y0 + dh + 3, x1: ix1 - 4, y1: iy1 - 3 });
    }
    return info;
  }

  // ---------------- CORE: HISTORIC / GEORGIAN SQUARES & PERIMETER BLOCKS ----------------
  if (district === District.Historic) {
    const roll = rng.next();
    if (roll < 0.7) {
      // Perimeter block lining all 4 streets (8–14 buildings!): either leafy Garden Square or mews court.
      const isGarden = roll < 0.42;
      info.style = isGarden ? 'gardenSquare' : 'paved';
      const dN = rng.int(14, 18);
      const dS = rng.int(14, 18);
      const dW = rng.int(14, 18);
      const dE = rng.int(14, 18);
      const gap = isGarden ? 0 : 1; // Continuous Georgian terraces around garden squares!
      const kinds: BuildingKind[] = ['rowhouse', 'apartment', 'office', 'retail'];
      const pickKind = (corner: boolean): BuildingKind =>
        corner && rng.chance(0.35) ? 'retail' : kinds[rng.int(0, 2)];

      const nSegs = splitStrip(ix0 + 1, ix1 - 1, 11, 20, gap, rng);
      nSegs.forEach(([sx0, sx1], idx) => {
        const k = pickKind(idx === 0 || idx === nSegs.length - 1);
        const h = k === 'retail' ? rng.int(10, 16) : rng.int(14, 24);
        const ridge = k === 'rowhouse' ? 'x' : undefined;
        tryAdd(createBuilding(`${bx},${by},hn${seq++}`, sx0, iy0 + 1, sx1, iy0 + 1 + dN, h, k, rng.int(0, 990), [0, 2], ridge));
      });
      const sSegs = splitStrip(ix0 + 1, ix1 - 1, 11, 20, gap, rng);
      sSegs.forEach(([sx0, sx1], idx) => {
        const k = pickKind(idx === 0 || idx === sSegs.length - 1);
        const h = k === 'retail' ? rng.int(10, 16) : rng.int(14, 24);
        const ridge = k === 'rowhouse' ? 'x' : undefined;
        tryAdd(createBuilding(`${bx},${by},hs${seq++}`, sx0, iy1 - 1 - dS, sx1, iy1 - 1, h, k, rng.int(0, 990), [2, 0], ridge));
      });
      // Leave clean entrance passages (3 m) into the central garden square / mews court.
      const mY0 = iy0 + 1 + dN + 3;
      const mY1 = iy1 - 1 - dS - 3;
      if (mY1 - mY0 >= 12) {
        for (const [sy0, sy1] of splitStrip(mY0, mY1, 11, 20, gap, rng)) {
          const k = pickKind(false);
          const h = rng.int(14, 24);
          tryAdd(createBuilding(`${bx},${by},hw${seq++}`, ix0 + 1, sy0, ix0 + 1 + dW, sy1, h, k, rng.int(0, 990), [3, 1], k === 'rowhouse' ? 'y' : undefined));
        }
        for (const [sy0, sy1] of splitStrip(mY0, mY1, 11, 20, gap, rng)) {
          const k = pickKind(false);
          const h = rng.int(14, 24);
          tryAdd(createBuilding(`${bx},${by},he${seq++}`, ix1 - 1 - dE, sy0, ix1 - 1, sy1, h, k, rng.int(0, 990), [1, 3], k === 'rowhouse' ? 'y' : undefined));
        }
      }
      const cX0 = ix0 + 1 + dW + 4;
      const cX1 = ix1 - 1 - dE - 4;
      const cY0 = iy0 + 1 + dN + 4;
      const cY1 = iy1 - 1 - dS - 4;
      if (cX1 - cX0 >= 14 && cY1 - cY0 >= 14) {
        if (isGarden) {
          info.green.push({ x0: cX0, y0: cY0, x1: cX1, y1: cY1 });
        } else if (rng.chance(0.75) && cX1 - cX0 >= 18 && cY1 - cY0 >= 15) {
          // Small inner mews building / coach-house inside the paved courtyard.
          const mw = rng.int(12, Math.min(22, cX1 - cX0 - 4));
          const mh = rng.int(10, Math.min(16, cY1 - cY0 - 4));
          const mx = Math.floor((cX0 + cX1 - mw) / 2);
          const my = Math.floor((cY0 + cY1 - mh) / 2);
          tryAdd(createBuilding(`${bx},${by},hm${seq++}`, mx, my, mx + mw, my + mh, rng.int(9, 14), 'rowhouse', rng.int(0, 990), [0, 2], 'x'));
        }
      }
    } else {
      // Mixed-use historic commercial / civic parceling (5–9 varied buildings).
      info.style = 'paved';
      const parcels: Rect[] = [];
      splitParcels(ix0 + 1, iy0 + 1, ix1 - 1, iy1 - 1, 14, 30, 2, rng, parcels);
      for (const p of parcels) {
        const area = (p.x1 - p.x0) * (p.y1 - p.y0);
        const kind: BuildingKind = area > 450 ? 'office' : rng.chance(0.45) ? 'apartment' : rng.chance(0.5) ? 'office' : 'retail';
        const h = kind === 'retail' ? rng.int(9, 15) : rng.int(15, 32);
        const st = streetSidesOf(p.x0, p.y0, p.x1, p.y1, ix0 + 1, iy0 + 1, ix1 - 1, iy1 - 1);
        const sides = st.length ? st.filter((_, idx) => idx === 0 || rng.chance(0.5)) : [rng.int(0, 3)];
        if (rng.chance(0.4)) sides.push((sides[0] + 2) & 3);
        tryAdd(createBuilding(`${bx},${by},hc${seq++}`, p.x0, p.y0, p.x1, p.y1, h, kind, rng.int(0, 990), sides));
      }
    }
    return info;
  }

  // ---------------- INNER TERRACES, COUNCIL ESTATES & HIGH STREETS ----------------
  if (district === District.Terrace) {
    const roll = rng.next();
    // High-street parade when bordering an arterial, or occasional local commercial block.
    if ((onArt && roll < 0.55) || roll < 0.16) {
      info.style = 'paved';
      const parcels: Rect[] = [];
      splitParcels(ix0 + 1, iy0 + 1, ix1 - 1, iy1 - 1, 13, 28, 2, rng, parcels);
      for (const p of parcels) {
        const st = streetSidesOf(p.x0, p.y0, p.x1, p.y1, ix0 + 1, iy0 + 1, ix1 - 1, iy1 - 1);
        const kind: BuildingKind = st.length && rng.chance(0.45) ? 'retail' : rng.chance(0.55) ? 'apartment' : 'office';
        const h = kind === 'retail' ? rng.int(8, 14) : rng.int(12, 24);
        const sides = st.length ? [st[0], ...(st.length > 1 && rng.chance(0.5) ? [st[1]] : [])] : [rng.int(0, 3)];
        if (rng.chance(0.4)) sides.push((sides[0] + 2) & 3);
        tryAdd(createBuilding(`${bx},${by},hs${seq++}`, p.x0, p.y0, p.x1, p.y1, h, kind, rng.int(0, 990), sides));
      }
      return info;
    }
    if (roll < 0.38) {
      // Geometric post-war residential estate / mansion blocks set in lush open green lawns!
      info.style = 'estate';
      const horiz = rng.chance(0.5);
      const count = rng.int(2, 3);
      info.paved.push(
        { x0: ix0, y0: midY, x1: ix1, y1: midY + 2 },
        { x0: midX, y0: iy0, x1: midX + 2, y1: iy1 },
      );
      if (horiz) {
        const span = iy1 - iy0 - 6;
        const step = Math.floor(span / count);
        for (let k = 0; k < count; k++) {
          const y0 = iy0 + 3 + k * step + rng.int(0, 2);
          const bh = Math.min(15, step - 7);
          const x0 = ix0 + rng.int(3, 12);
          const x1 = ix1 - rng.int(3, 12);
          if (bh >= 10 && x1 - x0 >= 22) {
            tryAdd(createBuilding(`${bx},${by},e${seq++}`, x0, y0, x1, y0 + bh, rng.int(14, 28), 'apartment', rng.int(0, 990), [0, 2]));
          }
        }
      } else {
        const span = ix1 - ix0 - 6;
        const step = Math.floor(span / count);
        for (let k = 0; k < count; k++) {
          const x0 = ix0 + 3 + k * step + rng.int(0, 2);
          const bw = Math.min(15, step - 7);
          const y0 = iy0 + rng.int(3, 12);
          const y1 = iy1 - rng.int(3, 12);
          if (bw >= 10 && y1 - y0 >= 22) {
            tryAdd(createBuilding(`${bx},${by},e${seq++}`, x0, y0, x0 + bw, y1, rng.int(14, 28), 'apartment', rng.int(0, 990), [3, 1]));
          }
        }
      }
      return info;
    }

    // Iconic continuous terraced streets with lush green back-garden strips!
    info.style = 'terrace';
    // Neighbourhood-coherent street orientation (groups of 2×2 blocks align along real running avenues).
    const horiz = cut ? cutHoriz : hash2(Math.floor(bx / 2), Math.floor(by / 2), seed + 67) < 0.5;
    const frontPad = 3;
    const depth = rng.int(11, 14);
    if (horiz) {
      const nY0 = iy0 + frontPad;
      const nY1 = nY0 + depth;
      const sY1 = iy1 - frontPad;
      const sY0 = sY1 - depth;
      // Split each row into abutting/near-abutting terraced units (mix of rowhouse blocks and individual houses).
      const useHouses = rng.chance(0.45);
      const minW = useHouses ? 8 : 14;
      const maxW = useHouses ? 11 : 24;
      const gap = useHouses ? 0 : 1;
      for (const [sx0, sx1] of splitStrip(ix0 + 2, ix1 - 2, minW, maxW, gap, rng)) {
        const kind: BuildingKind = useHouses ? 'house' : 'rowhouse';
        tryAdd(createBuilding(`${bx},${by},tn${seq++}`, sx0, nY0, sx1, nY1, useHouses ? rng.int(7, 9) : rng.int(9, 14), kind, rng.int(0, 990), [0, 2], 'x'));
      }
      for (const [sx0, sx1] of splitStrip(ix0 + 2, ix1 - 2, minW, maxW, gap, rng)) {
        const kind: BuildingKind = useHouses ? 'house' : 'rowhouse';
        tryAdd(createBuilding(`${bx},${by},ts${seq++}`, sx0, sY0, sx1, sY1, useHouses ? rng.int(7, 9) : rng.int(9, 14), kind, rng.int(0, 990), [2, 0], 'x'));
      }
      if (sY0 - nY1 >= 10) {
        info.green.push({ x0: ix0 + 2, y0: nY1 + 2, x1: ix1 - 2, y1: sY0 - 2 });
      }
    } else {
      const wX0 = ix0 + frontPad;
      const wX1 = wX0 + depth;
      const eX1 = ix1 - frontPad;
      const eX0 = eX1 - depth;
      const useHouses = rng.chance(0.45);
      const minW = useHouses ? 8 : 14;
      const maxW = useHouses ? 11 : 24;
      const gap = useHouses ? 0 : 1;
      for (const [sy0, sy1] of splitStrip(iy0 + 2, iy1 - 2, minW, maxW, gap, rng)) {
        const kind: BuildingKind = useHouses ? 'house' : 'rowhouse';
        tryAdd(createBuilding(`${bx},${by},tw${seq++}`, wX0, sy0, wX1, sy1, useHouses ? rng.int(7, 9) : rng.int(9, 14), kind, rng.int(0, 990), [3, 1], 'y'));
      }
      for (const [sy0, sy1] of splitStrip(iy0 + 2, iy1 - 2, minW, maxW, gap, rng)) {
        const kind: BuildingKind = useHouses ? 'house' : 'rowhouse';
        tryAdd(createBuilding(`${bx},${by},te${seq++}`, eX0, sy0, eX1, sy1, useHouses ? rng.int(7, 9) : rng.int(9, 14), kind, rng.int(0, 990), [1, 3], 'y'));
      }
      if (eX0 - wX1 >= 10) {
        info.green.push({ x0: wX1 + 2, y0: iy0 + 2, x1: eX0 - 2, y1: iy1 - 2 });
      }
    }
    return info;
  }

  // ---------------- SUBURBS: APARTMENT ESTATES, CLOSES & METROLAND SEMI/DETACHED ----------------
  if (district === District.InnerSuburb && hb > 0.88 && !onArt) {
    // Low-rise suburban mansion flats / garden apartments.
    info.style = 'estate';
    info.paved.push({ x0: ix0, y0: midY, x1: ix1, y1: midY + 2 });
    const count = 2;
    const step = Math.floor((iy1 - iy0 - 8) / count);
    for (let k = 0; k < count; k++) {
      const y0 = iy0 + 4 + k * step;
      const bh = Math.min(14, step - 8);
      for (const [sx0, sx1] of splitStrip(ix0 + 4, ix1 - 4, 24, 38, 6, rng)) {
        tryAdd(createBuilding(`${bx},${by},sa${seq++}`, sx0, y0, sx1, y0 + bh, rng.int(10, 16), 'apartment', rng.int(0, 990), [0, 2]));
      }
    }
    return info;
  }

  // Suburban Cul-de-Sac / Residential Close (~8% of non-arterial suburb blocks).
  if (!onArt && hb > 0.8 && hb <= 0.88 && clearCurved) {
    info.style = 'suburbClose';
    const horiz = rng.chance(0.5);
    if (horiz) {
      const ly0 = oy + 46;
      const ly1 = oy + 54;
      const fromWest = rng.chance(0.5);
      info.paved.push(fromWest ? { x0: ix0, y0: ly0, x1: ix1 - 14, y1: ly1 } : { x0: ix0 + 14, y0: ly0, x1: ix1, y1: ly1 });
      // Turning head circle-box at the end of the close.
      const hx = fromWest ? ix1 - 22 : ix0 + 12;
      info.paved.push({ x0: hx, y0: ly0 - 3, x1: hx + 10, y1: ly1 + 3 });
      for (let i = 0; i < 3; i++) {
        const x0 = ix0 + 6 + i * 24 + rng.int(0, 3);
        const hw = rng.int(10, 13);
        const hh = rng.int(9, 11);
        const ny = ly0 - 5 - hh;
        const sy = ly1 + 5;
        if (tryAdd(createBuilding(`${bx},${by},cn${seq++}`, x0, ny, x0 + hw, ny + hh, rng.int(5, 7), 'house', rng.int(0, 990), [2, 0], 'x'))) {
          info.paved.push({ x0: x0 + hw, y0: ny + 2, x1: x0 + hw + 3, y1: ly0 });
        }
        if (tryAdd(createBuilding(`${bx},${by},cs${seq++}`, x0, sy, x0 + hw, sy + hh, rng.int(5, 7), 'house', rng.int(0, 990), [0, 2], 'x'))) {
          info.paved.push({ x0: x0 - 3, y0: ly1, x1: x0, y1: sy + hh - 2 });
        }
      }
      // End house facing down the close.
      const ex = fromWest ? ix1 - 12 : ix0 + 2;
      tryAdd(createBuilding(`${bx},${by},ce${seq++}`, ex, oy + 43, ex + 10, oy + 57, rng.int(5, 7), 'house', rng.int(0, 990), [fromWest ? 3 : 1], 'y'));
    } else {
      const lx0 = ox + 46;
      const lx1 = ox + 54;
      const fromNorth = rng.chance(0.5);
      info.paved.push(fromNorth ? { x0: lx0, y0: iy0, x1: lx1, y1: iy1 - 14 } : { x0: lx0, y0: iy0 + 14, x1: lx1, y1: iy1 });
      const hy = fromNorth ? iy1 - 22 : iy0 + 12;
      info.paved.push({ x0: lx0 - 3, y0: hy, x1: lx1 + 3, y1: hy + 10 });
      for (let i = 0; i < 3; i++) {
        const y0 = iy0 + 6 + i * 24 + rng.int(0, 3);
        const hw = rng.int(9, 11);
        const hh = rng.int(10, 13);
        const wx = lx0 - 5 - hw;
        const ex = lx1 + 5;
        if (tryAdd(createBuilding(`${bx},${by},cw${seq++}`, wx, y0, wx + hw, y0 + hh, rng.int(5, 7), 'house', rng.int(0, 990), [1, 3], 'y'))) {
          info.paved.push({ x0: wx + 2, y0: y0 + hh, x1: lx0, y1: y0 + hh + 3 });
        }
        if (tryAdd(createBuilding(`${bx},${by},ce${seq++}`, ex, y0, ex + hw, y0 + hh, rng.int(5, 7), 'house', rng.int(0, 990), [3, 1], 'y'))) {
          info.paved.push({ x0: lx1, y0: y0 - 3, x1: ex + hw - 2, y1: y0 });
        }
      }
      const ey = fromNorth ? iy1 - 12 : iy0 + 2;
      tryAdd(createBuilding(`${bx},${by},cc${seq++}`, ox + 43, ey, ox + 57, ey + 10, rng.int(5, 7), 'house', rng.int(0, 990), [fromNorth ? 0 : 2], 'x'));
    }
    return info;
  }

  // ---------------- STANDARD & SEMI-DETACHED SUBURBAN RESIDENTIAL BLOCK ----------------
  info.style = 'suburbRes';
  /**
   * Where a driveway across [a, b) leaving the land the block is laid out on at `from` (heading `dir`, along y if
   * `alongY`) meets the road: the service road or curved road that cut the block, or failing that the street at the
   * interior's edge, `limit`.
   */
  const driveTo = (alongY: boolean, a: number, b: number, from: number, dir: number, limit: number): number => {
    let t = from;
    while (dir < 0 ? t > limit : t < limit) {
      const ma = alongY ? curvedRoadMargin(a, t, zone, seed) : curvedRoadMargin(t, a, zone, seed);
      const mb = alongY ? curvedRoadMargin(b, t, zone, seed) : curvedRoadMargin(t, b, zone, seed);
      const far = ma > mb ? ma : mb;
      if (far <= 0) break;
      t += dir * Math.max(1, Math.floor(far * 0.8));
    }
    return dir < 0 ? Math.max(t, limit) : Math.min(t, limit);
  };
  // Neighbourhood-coherent street frontage orientation (2×2 block patches).
  const horiz = cut ? cutHoriz : hash2(Math.floor(bx / 2), Math.floor(by / 2), seed + 69) < 0.5;
  const semiDetached = district === District.InnerSuburb ? rng.chance(0.55) : rng.chance(0.32);

  // A cut block too shallow for two rows of lots back to back has one, facing the road that cut it, and as many lots
  // as fit along it.
  const cutLots = (span: number) => Math.max(1, Math.min(5, Math.round(span / (semiDetached ? 19 : 23))));
  if (horiz) {
    const span = inX1 - inX0;
    const only = cut && inY1 - inY0 < 52 ? (cutN >= cutS ? 0 : 1) : -1;
    const mid = only === 0 ? inY1 - 1 : only === 1 ? inY0 : Math.floor((inY0 + inY1) / 2);
    // Pairs of semi-detached homes (4 homes per side = 8 per block!) or 3–5 detached homes per side.
    const cols = cut ? cutLots(span) : semiDetached ? (span >= 78 ? 4 : 2) : district === District.InnerSuburb ? (span >= 82 ? 5 : 4) : (span >= 80 ? (rng.chance(0.65) ? 4 : 3) : 3);
    const lotW = Math.floor(span / cols);
    const splits: number[] = [];
    for (let i = 1; i < cols; i++) splits.push(inX0 + i * lotW);

    for (let row = 0; row < 2; row++) {
      if (only >= 0 && row !== only) continue;
      for (let i = 0; i < cols; i++) {
        const lx0 = ox + inX0 + i * lotW;
        const lx1 = i === cols - 1 ? ox + inX1 : lx0 + lotW;
        const lw = lx1 - lx0;
        const paired = semiDetached && cols % 2 === 0;
        const leftOfPair = paired && i % 2 === 0;
        const rightOfPair = paired && i % 2 === 1;
        const hw = Math.max(8, Math.min(lw - (paired ? 5 : 7), rng.int(10, 14)));
        const hh = rng.int(9, 11);
        const setback = rng.int(6, 12);
        let hx0: number;
        if (leftOfPair) hx0 = lx1 - hw; // Abuts right twin along the shared pair boundary!
        else if (rightOfPair) hx0 = lx0;
        else hx0 = lx0 + Math.floor((lw - hw) / 2) + rng.int(-1, 1);
        hx0 = Math.max(lx0 + (rightOfPair ? 0 : 2), Math.min(lx1 - hw - (leftOfPair ? 0 : 2), hx0));
        const hy0 = row === 0 ? oy + inY0 + setback : oy + inY1 - setback - hh;
        // Never cross the back spine fence!
        if (row === 0 && hy0 + hh + 3 >= oy + mid) continue;
        if (row === 1 && hy0 - 2 <= oy + mid) continue;
        const frontSide = row === 0 ? 0 : 2;
        const sides = rng.chance(0.4) ? [frontSide, frontSide ^ 2] : [frontSide];
        const ridge: 'x' | 'y' = paired ? 'x' : hw > hh + 1 ? 'x' : hh > hw + 1 ? 'y' : rng.chance(0.6) ? 'x' : 'y';
        const b = createBuilding(
          `${bx},${by},h${i},${row}`, hx0, hy0, hx0 + hw, hy0 + hh,
          rng.int(5, 7), 'house', rng.int(0, 990), sides, ridge,
        );
        if (tryAdd(b)) {
          // A house a curved road or motorway would cut off from its street isn't built.
          const front = row === 0
            ? { x0: hx0 - 1, y0: oy + inY0, x1: hx0 + hw + 1, y1: hy0 }
            : { x0: hx0 - 1, y0: hy0 + hh, x1: hx0 + hw + 1, y1: oy + inY1 };
          if (!clearCurved && !rectClearOfCurved(front, zone, seed, 0.5)) {
            info.buildings.pop();
            continue;
          }
          // Paved driveway alongside the house connecting to the street sidewalk!
          const driveLeft = leftOfPair ? true : rightOfPair ? false : rng.chance(0.5);
          const dx0 = driveLeft ? Math.max(lx0 + 1, hx0 - 3) : Math.min(lx1 - 4, hx0 + hw);
          const dx1 = dx0 + 3;
          if (dx0 >= lx0 + 1 && dx1 <= lx1 - 1 && (driveLeft ? dx1 <= hx0 : dx0 >= hx0 + hw)) {
            if (row === 0) {
              const end = cutN > 0 ? driveTo(true, dx0, dx1, oy + inY0, -1, oy + info.inY0) : oy + inY0;
              info.paved.push({ x0: dx0, y0: end, x1: dx1, y1: hy0 + hh - 1 });
            } else {
              const end = cutS > 0 ? driveTo(true, dx0, dx1, oy + inY1, 1, oy + info.inY1) : oy + inY1;
              info.paved.push({ x0: dx0, y0: hy0 + 1, x1: dx1, y1: end });
            }
          }
        }
      }
    }
    info.yard = {
      horiz: true,
      mid,
      splits,
      frontLo: inY0 + 8,
      frontHi: inY1 - 8,
      lotLo: inX0,
      lotHi: inX1,
    };
  } else {
    const span = inY1 - inY0;
    const only = cut && inX1 - inX0 < 52 ? (cutW >= cutE ? 0 : 1) : -1;
    const mid = only === 0 ? inX1 - 1 : only === 1 ? inX0 : Math.floor((inX0 + inX1) / 2);
    const rows = cut ? cutLots(span) : semiDetached ? (span >= 78 ? 4 : 2) : district === District.InnerSuburb ? (span >= 82 ? 5 : 4) : (span >= 80 ? (rng.chance(0.65) ? 4 : 3) : 3);
    const lotH = Math.floor(span / rows);
    const splits: number[] = [];
    for (let i = 1; i < rows; i++) splits.push(inY0 + i * lotH);

    for (let col = 0; col < 2; col++) {
      if (only >= 0 && col !== only) continue;
      for (let i = 0; i < rows; i++) {
        const ly0 = oy + inY0 + i * lotH;
        const ly1 = i === rows - 1 ? oy + inY1 : ly0 + lotH;
        const lh = ly1 - ly0;
        const paired = semiDetached && rows % 2 === 0;
        const topOfPair = paired && i % 2 === 0;
        const botOfPair = paired && i % 2 === 1;
        const hh = Math.max(8, Math.min(lh - (paired ? 5 : 7), rng.int(10, 14)));
        const hw = rng.int(9, 11);
        const setback = rng.int(6, 12);
        let hy0: number;
        if (topOfPair) hy0 = ly1 - hh;
        else if (botOfPair) hy0 = ly0;
        else hy0 = ly0 + Math.floor((lh - hh) / 2) + rng.int(-1, 1);
        hy0 = Math.max(ly0 + (botOfPair ? 0 : 2), Math.min(ly1 - hh - (topOfPair ? 0 : 2), hy0));
        const hx0 = col === 0 ? ox + inX0 + setback : ox + inX1 - setback - hw;
        if (col === 0 && hx0 + hw + 3 >= ox + mid) continue;
        if (col === 1 && hx0 - 2 <= ox + mid) continue;
        const frontSide = col === 0 ? 3 : 1;
        const sides = rng.chance(0.4) ? [frontSide, frontSide ^ 2] : [frontSide];
        const ridge: 'x' | 'y' = paired ? 'y' : hh > hw + 1 ? 'y' : hw > hh + 1 ? 'x' : rng.chance(0.6) ? 'y' : 'x';
        const b = createBuilding(
          `${bx},${by},h${col},${i}`, hx0, hy0, hx0 + hw, hy0 + hh,
          rng.int(5, 7), 'house', rng.int(0, 990), sides, ridge,
        );
        if (tryAdd(b)) {
          const front = col === 0
            ? { x0: ox + inX0, y0: hy0 - 1, x1: hx0, y1: hy0 + hh + 1 }
            : { x0: hx0 + hw, y0: hy0 - 1, x1: ox + inX1, y1: hy0 + hh + 1 };
          if (!clearCurved && !rectClearOfCurved(front, zone, seed, 0.5)) {
            info.buildings.pop();
            continue;
          }
          const driveTop = topOfPair ? true : botOfPair ? false : rng.chance(0.5);
          const dy0 = driveTop ? Math.max(ly0 + 1, hy0 - 3) : Math.min(ly1 - 4, hy0 + hh);
          const dy1 = dy0 + 3;
          if (dy0 >= ly0 + 1 && dy1 <= ly1 - 1 && (driveTop ? dy1 <= hy0 : dy0 >= hy0 + hh)) {
            if (col === 0) {
              const end = cutW > 0 ? driveTo(false, dy0, dy1, ox + inX0, -1, ox + info.inX0) : ox + inX0;
              info.paved.push({ x0: end, y0: dy0, x1: hx0 + hw - 1, y1: dy1 });
            } else {
              const end = cutE > 0 ? driveTo(false, dy0, dy1, ox + inX1, 1, ox + info.inX1) : ox + inX1;
              info.paved.push({ x0: hx0 + 1, y0: dy0, x1: end, y1: dy1 });
            }
          }
        }
      }
    }
    info.yard = {
      horiz: false,
      mid,
      splits,
      frontLo: inX0 + 8,
      frontHi: inX1 - 8,
      lotLo: inY0,
      lotHi: inY1,
    };
  }
  return info;
}

/** Cached full layout info of 100 m block (bx, by). */
export function blockInfo(bx: number, by: number, seed: number): BlockInfo {
  checkSeed(seed);
  const k = bkey(bx, by);
  if (k === lastBlockK && lastBlock) return lastBlock;
  let info = blockCache.get(k);
  if (!info) {
    if (blockCache.size > 6_000) blockCache.clear();
    info = makeBlockInfo(bx, by, seed);
    blockCache.set(k, info);
  }
  lastBlockK = k;
  lastBlock = info;
  return info;
}

export function buildingsInBlock(bx: number, by: number, seed: number): Building[] {
  return blockInfo(bx, by, seed).buildings;
}

/** The building whose footprint contains the point (x, y), if any. */
export function buildingAt(x: number, y: number, seed: number): Building | null {
  const list = buildingsInBlock(Math.floor(x / BLOCK), Math.floor(y / BLOCK), seed);
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) return b;
  }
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

export const Part = { Floor: 1, Wall: 2, Door: 3, Partition: 4 } as const;
export type Part = (typeof Part)[keyof typeof Part];

/** Closer in than this many metres a sample, the map shows what's inside buildings rather than their roofs. */
export const PLAN_S = 0.5;

/** Damage that knocks a hole in a partition wall, whatever the building. */
export const PARTITION_HP = 80;
export const PARTITION_SOAK = 0.2;
export const DOOR_HP = 30;
export const DOOR_SOAK = 0.2;

export interface Room {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What a room of a bespoke floor plan is for, so the map can furnish it. */
export const RoomUse = { Room: 0, Corridor: 1, Lobby: 2, Ward: 3, Shop: 4, Hall: 5, Bay: 6, Office: 7 } as const;
export type RoomUse = (typeof RoomUse)[keyof typeof RoomUse];

export interface Plan {
  parts: Uint8Array;
  rooms: Room[];
  room?: Int16Array;
  /** What each room is for, where the plan says (bespoke plans only). */
  use?: RoomUse[];
}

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
 * Split the inside of the building into rooms according to its typology:
 * - houses: always 2 or 3 cosy rooms
 * - warehouses / barns: large open bays with minimal dividers
 * - retail: larger front hall + smaller back rooms
 * - rowhouses / apartments / offices / towers: varied multi-room plans with load-bearing cores & partitions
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
  const rooms: Room[] = [];
  const walls: { x0: number; y0: number; x1: number; y1: number; across: boolean }[] = [];

  const byDoor = (r: Room, across: boolean, pos: number): boolean =>
    b.doors.some((d) =>
      across
        ? Math.abs(d.x - pos) <= 1 && ((d.y === b.y0 && r.y0 === b.y0 + 1) || (d.y === b.y1 - 1 && r.y1 === b.y1 - 1))
        : Math.abs(d.y - pos) <= 1 && ((d.x === b.x0 && r.x0 === b.x0 + 1) || (d.x === b.x1 - 1 && r.x1 === b.x1 - 1)),
    );

  const trySplitRoom = (r: Room, min: number, depth: number, bearingChance: number): [Room, Room] | null => {
    const rw = r.x1 - r.x0;
    const rh = r.y1 - r.y0;
    const ways = rw > rh || (rw === rh && rng.chance(0.5)) ? [true, false] : [false, true];
    for (const across of ways) {
      const len = across ? rw : rh;
      if (len < 2 * min + 1) continue;
      const lo = across ? r.x0 : r.y0;
      const options: number[] = [];
      for (let pos = lo + min; pos < lo + len - min; pos++) if (!byDoor(r, across, pos)) options.push(pos);
      if (!options.length) continue;
      const pos = options[Math.floor(((rng.next() + rng.next()) / 2) * options.length)];
      const span = across ? rh : rw;
      const bearing =
        depth === 0 ? rng.chance(bearingChance) : depth === 1 && span >= 22 && rng.chance(bearingChance * 0.55);
      const wall = across
        ? { x0: pos, y0: r.y0, x1: pos + 1, y1: r.y1, across }
        : { x0: r.x0, y0: pos, x1: r.x1, y1: pos + 1, across };
      for (let y = wall.y0; y < wall.y1; y++) {
        for (let x = wall.x0; x < wall.x1; x++) parts[at(x, y)] = bearing ? Part.Wall : Part.Partition;
      }
      walls.push(wall);
      return across
        ? [{ ...r, x1: pos }, { ...r, x0: pos + 1 }]
        : [{ ...r, y1: pos }, { ...r, y0: pos + 1 }];
    }
    return null;
  };

  const inner: Room = { x0: b.x0 + 1, y0: b.y0 + 1, x1: b.x1 - 1, y1: b.y1 - 1 };

  if (b.kind === 'hq' && w >= 28 && h >= 28) {
    // Bespoke Headquarters floor plan: grand central Command Atrium surrounded by 4 cardinal
    // entrance lobbies and 4 corner suites (briefing room, Thinker lab, medbay, armoury).
    const xA = b.x0 + 9;
    const xB = b.x1 - 10;
    const yA = b.y0 + 9;
    const yB = b.y1 - 10;
    const mx = Math.floor((b.x0 + b.x1) / 2);
    const my = Math.floor((b.y0 + b.y1) / 2);
    // Load-bearing inner core walls enclosing the Command Atrium.
    for (let x = xA; x <= xB; x++) parts[at(x, yA)] = parts[at(x, yB)] = Part.Wall;
    for (let y = yA; y <= yB; y++) parts[at(xA, y)] = parts[at(xB, y)] = Part.Wall;
    // Partition walls separating corner suites from cardinal entrance lobbies.
    for (let y = b.y0 + 1; y < yA; y++) parts[at(xA, y)] = parts[at(xB, y)] = Part.Partition;
    for (let y = yB + 1; y < b.y1 - 1; y++) parts[at(xA, y)] = parts[at(xB, y)] = Part.Partition;
    for (let x = b.x0 + 1; x < xA; x++) parts[at(x, yA)] = parts[at(x, yB)] = Part.Partition;
    for (let x = xB + 1; x < b.x1 - 1; x++) parts[at(x, yA)] = parts[at(x, yB)] = Part.Partition;
    // Wide double doors from all 4 cardinal lobbies straight into the Command Atrium.
    parts[at(mx - 1, yA)] = parts[at(mx, yA)] = Part.Door;
    parts[at(mx - 1, yB)] = parts[at(mx, yB)] = Part.Door;
    parts[at(xA, my - 1)] = parts[at(xA, my)] = Part.Door;
    parts[at(xB, my - 1)] = parts[at(xB, my)] = Part.Door;
    // Doors connecting each corner suite to its adjacent lobbies.
    const midN = b.y0 + 5;
    const midS = b.y1 - 6;
    const midW = b.x0 + 5;
    const midE = b.x1 - 6;
    parts[at(xA, midN)] = parts[at(xB, midN)] = Part.Door;
    parts[at(xA, midS)] = parts[at(xB, midS)] = Part.Door;
    parts[at(midW, yA)] = parts[at(midW, yB)] = Part.Door;
    parts[at(midE, yA)] = parts[at(midE, yB)] = Part.Door;
    rooms.push(
      { x0: xA + 1, y0: yA + 1, x1: xB, y1: yB }, // Command Atrium
      { x0: b.x0 + 1, y0: b.y0 + 1, x1: xA, y1: yA }, // NW suite
      { x0: xA + 1, y0: b.y0 + 1, x1: xB, y1: yA }, // N lobby
      { x0: xB + 1, y0: b.y0 + 1, x1: b.x1 - 1, y1: yA }, // NE suite
      { x0: b.x0 + 1, y0: yA + 1, x1: xA, y1: yB }, // W lobby
      { x0: xB + 1, y0: yA + 1, x1: b.x1 - 1, y1: yB }, // E lobby
      { x0: b.x0 + 1, y0: yB + 1, x1: xA, y1: b.y1 - 1 }, // SW suite
      { x0: xA + 1, y0: yB + 1, x1: xB, y1: b.y1 - 1 }, // S lobby
      { x0: xB + 1, y0: yB + 1, x1: b.x1 - 1, y1: b.y1 - 1 }, // SE suite
    );
    return { parts, rooms };
  }

  if (b.front !== undefined && (b.kind === 'hospital' || b.kind === 'terminal' || b.kind === 'hangar')) {
    const plan = frontPlan(b, parts, b.front);
    if (plan) return plan;
  }

  if (b.house) {
    // Houses always have 2 or 3 cosy rooms, whatever their footprint.
    const first = trySplitRoom(inner, 2, 0, 0.45);
    if (!first) {
      rooms.push(inner);
    } else {
      const [a, c] = first;
      const areaA = (a.x1 - a.x0) * (a.y1 - a.y0);
      const areaC = (c.x1 - c.x0) * (c.y1 - c.y0);
      const big = areaA >= areaC ? a : c;
      const small = areaA >= areaC ? c : a;
      rooms.push(small);
      const second = rng.chance(0.55) ? trySplitRoom(big, 2, 1, 0) : null;
      if (second) rooms.push(second[0], second[1]);
      else rooms.push(big);
    }
  } else {
    const isWarehouse = b.kind === 'warehouse' || b.kind === 'barn';
    const isRow = b.kind === 'rowhouse' || b.kind === 'apartment';
    const min = isWarehouse ? 5 : isRow ? 3 : 3;
    const max = isWarehouse ? rng.int(11, 16) : isRow ? rng.int(5, 7) : b.kind === 'retail' ? rng.int(6, 9) : rng.int(7, 10);
    const openChance = isWarehouse ? 0.3 : b.kind === 'retail' ? 0.2 : 0.12;
    const bearingChance = isWarehouse ? 0.4 : isRow ? 0.55 : 0.72;

    const split = (r: Room, depth: number): void => {
      const rw = r.x1 - r.x0;
      const rh = r.y1 - r.y0;
      if (depth > 0 && Math.max(rw, rh) <= 2 * max && rng.chance(openChance)) {
        rooms.push(r);
        return;
      }
      if (rw <= max && rh <= max) {
        rooms.push(r);
        return;
      }
      const res = trySplitRoom(r, min, depth, bearingChance);
      if (!res) {
        rooms.push(r);
        return;
      }
      split(res[0], depth + 1);
      split(res[1], depth + 1);
    };
    split(inner, 0);
  }

  // Knock doorways through every interior wall where floor sits on both sides.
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
    const doors = !b.house && len >= 18 && rng.chance(0.5) ? 2 : 1;
    for (let n = 0; n < doors && free.length; n++) {
      const k = rng.int(0, free.length - 1);
      const i = free[k];
      const wide = !b.house && free.includes(i + 1);
      for (const j of wide ? [i, i + 1] : [i]) {
        parts[wl.across ? at(wl.x0, wl.y0 + j) : at(wl.x0 + j, wl.y0)] = Part.Door;
      }
      free.splice(Math.max(0, k - 3), 7);
    }
  }
  return { parts, rooms };
}

/**
 * The building as seen looking in from its `front` side: `u` along the front wall, `v` in from it, with the building
 * `U` cells along the front and `V` deep. Converts both ways, and frame rectangles to rooms.
 */
function frontFrame(b: Building, front: number) {
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const alongX = front === 0 || front === 2;
  const U = alongX ? w : h;
  const V = alongX ? h : w;
  const xy = (u: number, v: number): [number, number] =>
    front === 0 ? [b.x0 + u, b.y0 + v] : front === 2 ? [b.x0 + u, b.y1 - 1 - v] : front === 3 ? [b.x0 + v, b.y0 + u] : [b.x1 - 1 - v, b.y0 + u];
  const uv = (x: number, y: number): [number, number] =>
    front === 0 ? [x - b.x0, y - b.y0] : front === 2 ? [x - b.x0, b.y1 - 1 - y] : front === 3 ? [y - b.y0, x - b.x0] : [y - b.y0, b.x1 - 1 - x];
  const room = (u0: number, v0: number, u1: number, v1: number): Room => {
    const [ax, ay] = xy(u0, v0);
    const [cx, cy] = xy(u1 - 1, v1 - 1);
    return { x0: Math.min(ax, cx), y0: Math.min(ay, cy), x1: Math.max(ax, cx) + 1, y1: Math.max(ay, cy) + 1 };
  };
  return { U, V, xy, uv, room };
}

/** `n` rooms of about equal width splitting the run [lo, hi), with a one-cell wall between each: their [start, end). */
function bays(lo: number, hi: number, n: number): [number, number][] {
  const out: [number, number][] = [];
  const len = hi - lo - (n - 1);
  let at = lo;
  for (let k = 0; k < n; k++) {
    const end = k === n - 1 ? hi : lo + Math.round(((k + 1) * len) / n) + k;
    out.push([at, end]);
    at = end + 1;
  }
  return out;
}

/**
 * Floor plans laid out from the building's front:
 * - hospital: a lobby through the middle from the front door to the back, a corridor along the length of the building
 *   from the end doors to the lobby, and wards either side of it
 * - terminal: the airside gate lounge, a row of shops and security gates, and the landside hall
 * - hangar: one great bay behind the doors, and offices along the back
 * Null if the building is too small for its plan.
 */
function frontPlan(b: Building, parts: Uint8Array, front: number): Plan | null {
  const { U, V, xy, uv, room } = frontFrame(b, front);
  const w = b.x1 - b.x0;
  const set = (u: number, v: number, part: Part) => {
    const [x, y] = xy(u, v);
    parts[(y - b.y0) * w + x - b.x0] = part;
  };
  const rooms: Room[] = [];
  const use: RoomUse[] = [];
  const add = (u0: number, v0: number, u1: number, v1: number, k: RoomUse) => {
    rooms.push(room(u0, v0, u1, v1));
    use.push(k);
  };

  if (b.kind === 'hospital') {
    // Centre the lobby on the front and back doors, and the corridor on the doors at the ends.
    const across: number[] = [];
    const along: number[] = [];
    for (const d of b.doors) {
      const [u, v] = uv(d.x, d.y);
      if (v === 0 || v === V - 1) across.push(u);
      else along.push(v);
    }
    const mid = (xs: number[], dflt: number) => (xs.length ? xs.reduce((a, c) => a + c, 0) / xs.length : dflt);
    const L0 = Math.floor(mid(across, (U - 1) / 2) - 3.5);
    const L1 = L0 + 8;
    const C0 = Math.floor(mid(along, (V - 1) / 2) - 1);
    const C1 = C0 + 3;
    if (C0 < 5 || C1 > V - 5 || L0 < 5 || L1 > U - 5) return null;
    add(L0, 1, L1, V - 1, RoomUse.Lobby);
    for (let v = 1; v < V - 1; v++) {
      const p = v >= C0 && v < C1 ? Part.Door : Part.Partition;
      set(L0 - 1, v, p);
      set(L1, v, p);
    }
    for (const [s0, s1] of [[1, L0 - 1], [L1 + 1, U - 1]]) {
      add(s0, C0, s1, C1, RoomUse.Corridor);
      // The corridor's walls hold the building up.
      for (let u = s0; u < s1; u++) {
        set(u, C0 - 1, Part.Wall);
        set(u, C1, Part.Wall);
      }
      const n = Math.max(1, Math.round((s1 - s0 + 1) / 8));
      const wards = bays(s0, s1, n);
      for (let k = 0; k < wards.length; k++) {
        const [r0, r1] = wards[k];
        if (k > 0) {
          for (let v = 1; v < C0 - 1; v++) set(r0 - 1, v, Part.Partition);
          for (let v = C1 + 1; v < V - 1; v++) set(r0 - 1, v, Part.Partition);
        }
        add(r0, 1, r1, C0 - 1, RoomUse.Ward);
        add(r0, C1 + 1, r1, V - 1, RoomUse.Ward);
        const m = Math.floor((r0 + r1) / 2);
        for (const u of r1 - r0 >= 6 ? [m - 1, m] : [m]) {
          set(u, C0 - 1, Part.Door);
          set(u, C1, Part.Door);
        }
      }
    }
    return { parts, rooms, use };
  }

  if (b.kind === 'terminal') {
    if (V < 30 || U < 24) return null;
    const wA = Math.round(V * 0.37);
    const wB = wA + 12;
    add(1, 1, U - 1, wA, RoomUse.Hall);
    add(1, wB + 1, U - 1, V - 1, RoomUse.Hall);
    for (let u = 1; u < U - 1; u++) {
      set(u, wA, Part.Wall);
      set(u, wB, Part.Wall);
    }
    const shops = bays(1, U - 1, Math.max(2, Math.round((U - 2) / 10)));
    for (let k = 0; k < shops.length; k++) {
      const [r0, r1] = shops[k];
      if (k > 0) for (let v = wA + 1; v < wB; v++) set(r0 - 1, v, Part.Partition);
      add(r0, wA + 1, r1, wB, RoomUse.Shop);
      const m = Math.floor((r0 + r1) / 2);
      for (const u of [m - 1, m]) {
        set(u, wA, Part.Door);
        set(u, wB, Part.Door);
      }
    }
    return { parts, rooms, use };
  }

  // Hangar.
  if (V < 24 || U < 20) return null;
  const back = V - 11;
  add(1, 1, U - 1, back, RoomUse.Bay);
  for (let u = 1; u < U - 1; u++) set(u, back, Part.Partition);
  const offices = bays(1, U - 1, Math.max(2, Math.round((U - 2) / 12)));
  for (let k = 0; k < offices.length; k++) {
    const [r0, r1] = offices[k];
    if (k > 0) for (let v = back + 1; v < V - 1; v++) set(r0 - 1, v, Part.Partition);
    add(r0, back + 1, r1, V - 1, RoomUse.Office);
    set(Math.floor((r0 + r1) / 2), back, Part.Door);
  }
  return { parts, rooms, use };
}

// ------------------------------------------------------------------ cover

export const Cover = { None: 0, Tree: 1, Hedge: 2, Fence: 3, Aircraft: 4 } as const;
export type Cover = (typeof Cover)[keyof typeof Cover];
export const COVER_HP: readonly number[] = [0, 80, 40, 20, 100];
export const COVER_SOAK: readonly number[] = [0, 0.1, 0.15, 0.2, 0.25];
/**
 * Extra movement cost per metre to push through a hedge, climb over a fence or clamber over a parked aircraft's
 * fuselage (cleared cover costs nothing extra).
 */
export const COVER_SLOW: readonly number[] = [0, 0, 1.25, 1.75, 3];

/**
 * Is (x, y) under the canopy of one of the trees scattered over a grid of `cell` metres, `density` of its squares
 * with one? Given the world seed as `clip`, only trees whose whole canopy is clear of the curved roads
 * and motorway corridors stand: a road never cuts a tree in half. Leaving `clip` out is only for when (x, y) is in a
 * block well clear of them, where it makes no difference.
 */
export function treeAt(x: number, y: number, seed: number, cell: number, density: number, clip = NaN): boolean {
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const h = hash2(cx + dx, cy + dy, seed + 31);
      if (h > density) continue;
      const tx = (cx + dx + 0.2 + 0.6 * hash2(cx + dx, cy + dy, seed + 32)) * cell;
      const ty = (cy + dy + 0.2 + 0.6 * hash2(cx + dx, cy + dy, seed + 33)) * cell;
      const tr = cell * (0.35 + (0.25 * h) / density);
      if ((x - tx) ** 2 + (y - ty) ** 2 >= tr * tr) continue;
      if (clip === clip && curvedRoadMargin(tx, ty, blockZone(Math.floor(tx / BLOCK), Math.floor(ty / BLOCK), clip), clip) < tr) continue;
      return true;
    }
  }
  return false;
}

/** Distance from (x, y) to rect `r`, 0 inside it. */
function rectGap(r: Rect, x: number, y: number): number {
  const dx = Math.max(r.x0 - x, 0, x - r.x1);
  const dy = Math.max(r.y0 - y, 0, y - r.y1);
  return Math.sqrt(dx * dx + dy * dy);
}

/** Block styles whose interior outside `lay` is planted with trees, rather than paved. */
export const PLANTED: ReadonlySet<BlockStyle> = new Set<BlockStyle>(['suburbRes', 'suburbClose', 'estate', 'terrace']);
/** The scattered trees (cell, density for `treeAt`) a planted style has all over, which carry on outside `lay`. */
export const SCATTERED_TREES: Partial<Record<BlockStyle, readonly [number, number]>> = {
  suburbRes: [8, 0.22],
  suburbClose: [8, 0.22],
  estate: [9, 0.26],
};

/**
 * Is (x, y) under one of the trees planted on the land a motorway or curved road leaves over in block `info`, outside
 * the rectangle it's laid out on? Each stands wholly on that land: clear of the rectangle, the pavements round the
 * block, its driveways and paths and (given `clip`, as for `treeAt`) the roads.
 */
export function plantingTreeAt(x: number, y: number, seed: number, info: BlockInfo, clip: number): boolean {
  const lay = info.lay;
  if (!lay) return false;
  const cell = 7;
  const density = 0.5;
  const ox = info.bx * BLOCK;
  const oy = info.by * BLOCK;
  const cx = Math.floor(x / cell);
  const cy = Math.floor(y / cell);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const h = hash2(cx + dx, cy + dy, seed + 34);
      if (h > density) continue;
      const tx = (cx + dx + 0.2 + 0.6 * hash2(cx + dx, cy + dy, seed + 35)) * cell;
      const ty = (cy + dy + 0.2 + 0.6 * hash2(cx + dx, cy + dy, seed + 36)) * cell;
      const tr = cell * (0.3 + (0.2 * h) / density);
      if ((x - tx) ** 2 + (y - ty) ** 2 >= tr * tr) continue;
      if (tx - tr < ox + info.inX0 || tx + tr > ox + info.inX1 || ty - tr < oy + info.inY0 || ty + tr > oy + info.inY1) continue;
      if (rectGap(lay, tx, ty) < tr) continue;
      let onPath = false;
      for (let i = 0; i < info.paved.length && !onPath; i++) onPath = rectGap(info.paved[i], tx, ty) < tr;
      if (onPath) continue;
      if (clip === clip && curvedRoadMargin(tx, ty, info.zone, clip) < tr) continue;
      return true;
    }
  }
  return false;
}

/** The world seed to clip trees in block (bx, by) against curved roads with (see `treeAt`), or NaN if it's clear of them. */
export const treeClip = (bx: number, by: number, seed: number): number => (blockNoCurvedRoad(bx, by, seed) ? NaN : seed);

const wetAt = (x: number, y: number, seed: number): boolean =>
  elevation(x, y, seed) < SEA_LEVEL || riverValue(x, y, seed, 1) < RIVER_HALF_WIDTH;

/**
 * What part of a motorway corridor (px, py) is on, sampled `s` metres at a time, as the city has it: the verge and
 * fence only on dry land, a footbridge wherever a park path crosses, and in town a service road outside the fence,
 * which the side streets run into and the roads crossing the motorway cross on the level. The details are in `hw`,
 * until the next call.
 */
export function corridorAt(px: number, py: number, seed: number, s = 1): Hw {
  const bx = Math.floor(px / BLOCK);
  const by = Math.floor(py / BLOCK);
  if (s <= 6 && blockNoCurvedRoad(bx, by, seed)) return (hw.part = Hw.None);
  const part = highwayAt(px, py, seed, s);
  if (s > 6) return part;
  if (part === Hw.None) {
    const f = hw.fence;
    if (f <= -ROADSIDE || f > 0 || hw.bandNear > 0) return part;
    const zone = blockZone(bx, by, seed);
    if (zone === Zone.Rural || parkBlock(bx, by, zone, seed)) return part;
    if (!blockAllDry(bx, by, seed) && wetAt(px, py, seed)) return part;
    // `otherRoadAt` doesn't look at the motorways, so `hw` still holds what's needed.
    if (otherRoadAt(px, py, zone, s, seed) !== Road.None) return part;
    return (hw.part = f > -SERVICE_GRASS ? Hw.Verge : Hw.Service);
  }
  if (part !== Hw.Deck && parkBlock(bx, by, blockZone(bx, by, seed), seed) && bigParkPath(px, py, seed)) return (hw.part = Hw.Foot);
  if (part >= Hw.Verge && !blockAllDry(bx, by, seed) && wetAt(px, py, seed)) return (hw.part = Hw.None);
  return part;
}

/**
 * Is (px, py) under one of the trees planted on a motorway verge? Each stands wholly on the verge: clear of the
 * carriageway, slip roads, bridges, footbridges, the fence and the water.
 */
export function vergeTreeAt(px: number, py: number, seed: number): boolean {
  const cell = 7;
  const density = 0.42;
  const cx = Math.floor(px / cell);
  const cy = Math.floor(py / cell);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const h = hash2(cx + dx, cy + dy, seed + 37);
      if (h > density) continue;
      const tx = (cx + dx + 0.2 + 0.6 * hash2(cx + dx, cy + dy, seed + 38)) * cell;
      const ty = (cy + dy + 0.2 + 0.6 * hash2(cx + dx, cy + dy, seed + 39)) * cell;
      const tr = cell * (0.3 + (0.2 * h) / density);
      if ((px - tx) ** 2 + (py - ty) ** 2 >= tr * tr) continue;
      if (highwayAt(tx, ty, seed) !== Hw.Verge || hw.pave < tr + 1 || hw.fence < tr + 2 || hw.bandNear > -tr - 1) continue;
      const bx = Math.floor(tx / BLOCK);
      const by = Math.floor(ty / BLOCK);
      if (parkBlock(bx, by, blockZone(bx, by, seed), seed) && bigParkPathGap(tx, ty, seed) < tr + 1) continue;
      if (!blockAllDry(bx, by, seed)) {
        if (elevation(tx, ty, seed) < SEA_LEVEL + BEACH_MARGIN + ELEV_SLOPE_1 * (tr + 2)) continue;
        if (riverValue(tx, ty, seed, 1) < RIVER_HALF_WIDTH + RIVER_SLOPE_1 * (tr + 2)) continue;
      }
      return true;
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
      if (f > 0.6 + BLOCK_FOREST_DRIFT) m |= 24;
      else if (f <= 0.6 - BLOCK_FOREST_DRIFT) m |= 8;
      blockMeta[i] = m;
    }
    if (m & 8) return (m & 16) !== 0;
  }
  return fbm(x, y, seed + 20, 4_000, Math.max(250, 2 * s), 4) > 0.6;
}

/** Nominal suburban lot dimensions (kept for compatibility). */
export const LOT_W = 22;
export const LOT_D = 44;

/**
 * The fence or hedge, if any, on cell (lx, ly) of suburban block (bx, by), in
 * whole metres from the block's corner. Never overlaps a house or its shadow.
 */
export function yardEdge(bx: number, by: number, lx: number, ly: number, seed: number): Cover {
  const info = blockInfo(bx, by, seed);
  const y = info.yard;
  if (!y) return Cover.None;
  const x = bx * BLOCK + lx;
  const wy = by * BLOCK + ly;
  // Never run a fence/hedge through a building, its shadow, or a paved driveway.
  for (let i = 0; i < info.buildings.length; i++) {
    const o = info.buildings[i];
    if (x >= o.x0 - 1 && x < o.x1 + 2 && wy >= o.y0 - 1 && wy < o.y1 + 2) return Cover.None;
  }
  if (inRects(info.paved, x + 0.5, wy + 0.5)) return Cover.None;

  let stretch = -1;
  if (y.horiz) {
    if (ly === y.mid) {
      if (lx < y.lotLo || lx >= y.lotHi) return Cover.None;
      let seg = 0;
      while (seg < y.splits.length && lx >= y.splits[seg]) seg++;
      stretch = seg;
    } else if (ly >= y.frontLo && ly < y.frontHi) {
      const idx = y.splits.indexOf(lx);
      if (idx < 0) return Cover.None;
      stretch = 6 + 2 * idx + (ly > y.mid ? 1 : 0);
    }
  } else {
    if (lx === y.mid) {
      if (ly < y.lotLo || ly >= y.lotHi) return Cover.None;
      let seg = 0;
      while (seg < y.splits.length && ly >= y.splits[seg]) seg++;
      stretch = seg;
    } else if (lx >= y.frontLo && lx < y.frontHi) {
      const idx = y.splits.indexOf(ly);
      if (idx < 0) return Cover.None;
      stretch = 6 + 2 * idx + (lx > y.mid ? 1 : 0);
    }
  }
  if (stretch < 0) return Cover.None;
  const h = hash2(bx * 16 + stretch, by, seed + 25);
  return h < 0.52 ? Cover.Fence : h < 0.78 ? Cover.Hedge : Cover.None;
}

/** True if point `(px, py)` sits on a building or the shadow it casts in a grassy/gardened block. */
export function inBuildingOrShadow(list: readonly Building[], px: number, py: number): boolean {
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (px >= o.x0 && px < o.x1 && py >= o.y0 && py < o.y1) return true;
    const sh = o.house ? 2 : 1.5 + (7 * Math.min(60, Math.max(0, o.height - 10))) / 60;
    if (o.house) {
      if (px > o.x0 + 1.5 && px < o.x1 + 2 && py > o.y0 + 1.5 && py < o.y1 + 2) return true;
    } else if (px - sh >= o.x0 && px - sh < o.x1 && py - sh >= o.y0 && py - sh < o.y1) {
      return true;
    }
  }
  return false;
}

/** Roughly how far (px, py) is from the edge of the nearest big-park footpath (negative on one). */
export function bigParkPathGap(px: number, py: number, seed: number): number {
  const phase = (seed & 1023) * 0.017;
  const dx = gridDist(px + 28 * Math.sin(py / 135 + phase), 230);
  const dy = gridDist(py + 28 * Math.cos(px / 145 - phase), 230);
  return (dx < dy ? dx : dy) - 1.6;
}

/** Continuous gently winding footpaths across big parks & commons (no seams between park blocks). */
export function bigParkPath(px: number, py: number, seed: number): boolean {
  const phase = (seed & 1023) * 0.017;
  const dx = gridDist(px + 28 * Math.sin(py / 135 + phase), 230);
  if (dx < 1.6) return true;
  const dy = gridDist(py + 28 * Math.cos(px / 145 - phase), 230);
  return dy < 1.6;
}

/** Tree density in a big park: organic glades and lush wooded groves rather than uniform dots. `clip` as for `treeAt`. */
export function bigParkTree(px: number, py: number, seed: number, clip = NaN): boolean {
  const grove = fbm(px, py, seed + 47, 360, 60, 3);
  if (grove < 0.34) return false;
  return treeAt(px, py, seed, 9, grove > 0.5 ? 0.65 : 0.4, clip);
}

/**
 * The cover on the 1 m cell (x, y) as the city was built. Shared with `terrain.ts`
 * so whatever looks like a tree, a hedge or a fence at 1 m resolution hides people.
 */
export function coverAt(x: number, y: number, seed: number): Cover {
  const px = x + 0.5;
  const py = y + 0.5;
  const bx = Math.floor(px / BLOCK);
  const by = Math.floor(py / BLOCK);
  const zone = blockZone(bx, by, seed);
  const clear = blockNoCurvedRoad(bx, by, seed);
  if (!clear) {
    const part = corridorAt(px, py, seed);
    if (part === Hw.Fence) return Cover.Fence;
    if (part === Hw.Verge) return vergeTreeAt(px, py, seed) ? Cover.Tree : Cover.None;
    if (part !== Hw.None) return Cover.None;
  }
  if (otherRoadAt(px, py, zone, 1, seed, clear) !== Road.None) return Cover.None;
  // The airfield is mown grass and tarmac inside a perimeter fence, with trees planted between the car park's rows and
  // aircraft parked on the apron: their fuselages and engines are cover, though anyone can walk under the wings.
  const ground = airportGround(px, py, seed);
  if (ground !== Ground.None) {
    if (ground === Ground.Apron) return planeCover(px, py, seed) ? Cover.Aircraft : Cover.None;
    return ground === Ground.Fence ? Cover.Fence : ground === Ground.Tree ? Cover.Tree : Cover.None;
  }
  const info = blockInfo(bx, by, seed);
  const clip = clear ? NaN : seed;
  let c: Cover = Cover.None;

  if (info.style === 'rural' || info.style === 'ruralFarm' || info.style === 'airport') {
    if (info.buildings.length && (inBuildingOrShadow(info.buildings, px, py) || inRects(info.paved, px, py))) {
      return Cover.None;
    }
    if (forestAt(px, py, seed)) c = treeAt(px, py, seed + 7, 6, 0.85, clip) ? Cover.Tree : Cover.None;
    else if (fieldEdge(px, py, seed) < HEDGEROW) c = Cover.Hedge;
  } else if (info.style === 'bigPark') {
    if (!bigParkPath(px, py, seed) && bigParkTree(px, py, seed, clip)) c = Cover.Tree;
  } else {
    const lx = x - bx * BLOCK;
    const ly = y - by * BLOCK;
    if (lx < info.inX0 || lx >= info.inX1 || ly < info.inY0 || ly >= info.inY1) return Cover.None;
    if (info.buildings.length && inBuildingOrShadow(info.buildings, px, py)) return Cover.None;

    const lay = info.lay;
    if (lay && PLANTED.has(info.style) && rectGap(lay, px, py) > 0) {
      // The land left over where a road cut the block: planted.
      const t = SCATTERED_TREES[info.style];
      if (!inRects(info.paved, px, py) && ((t && treeAt(px, py, seed, t[0], t[1], clip)) || plantingTreeAt(px, py, seed, info, clip))) {
        c = Cover.Tree;
      }
    } else if (info.style === 'hq' || info.style === 'hospital') {
      if (inRects(info.green, px, py) && treeAt(px, py, seed, 8, 0.38, clip)) c = Cover.Tree;
    } else if (info.style === 'pocketPark') {
      if (!inRects(info.paved, px, py) && treeAt(px, py, seed, 9, 0.5, clip)) c = Cover.Tree;
    } else if (info.style === 'gardenSquare') {
      if (inRects(info.green, px, py) && treeAt(px, py, seed, 9, 0.42, clip)) c = Cover.Tree;
    } else if (info.style === 'terrace') {
      if (inRects(info.green, px, py) && treeAt(px, py, seed, 8, 0.25, clip)) c = Cover.Tree;
    } else if (info.style === 'estate') {
      if (!inRects(info.paved, px, py) && treeAt(px, py, seed, 9, 0.26, clip)) c = Cover.Tree;
    } else if (info.style === 'suburbPark') {
      if (!inRects(info.paved, px, py) && treeAt(px, py, seed, 9, 0.36, clip)) c = Cover.Tree;
    } else if (info.style === 'suburbRetail') {
      if (info.green.length && inRects(info.green, px, py) && treeAt(px, py, seed, 9, 0.3, clip)) c = Cover.Tree;
    } else if (info.style === 'suburbRes') {
      if (!inRects(info.paved, px, py)) {
        c = yardEdge(bx, by, lx, ly, seed) || (treeAt(px, py, seed, 8, 0.22, clip) ? Cover.Tree : Cover.None);
      }
    } else if (info.style === 'suburbClose') {
      if (!inRects(info.paved, px, py) && treeAt(px, py, seed, 8, 0.22, clip)) c = Cover.Tree;
    }
  }

  if (!c) return c;
  if (blockAllDry(bx, by, seed)) return c;
  if (elevation(px, py, seed) < SEA_LEVEL + (zone === Zone.Core ? 0 : BEACH_MARGIN)) return Cover.None;
  return riverValue(px, py, seed, 1) < RIVER_HALF_WIDTH ? Cover.None : c;
}
