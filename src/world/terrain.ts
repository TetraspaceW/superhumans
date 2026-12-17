// The city is a pure function of (x, y) in metres. Tiles at any zoom sample it
// with a sample size `s` (metres per sample) which picks the level of detail:
// features smaller than a few samples are dropped or averaged so the map
// looks right whether one pixel is a kilometre or a centimetre.

import { hash2 } from '../core/rng';
import { REGION_HALF } from '../core/scale';
import {
  BEACH_MARGIN, BLOCK, Cover, District, HEDGEROW, HIGHWAY_BRIDGE_MIN, HW_BARRIER, HW_LANES, HW_MEDIAN, HW_PAVED, Hw,
  PLAN_S, Part, RIVER_HALF_WIDTH, Road, SEA_LEVEL, SERVICE_GRASS, SERVICE_ROAD, Zone, arterialDistX, arterialDistY, bigParkPath, bigParkPathGap,
  bigParkTree, blockBigPark, blockDistrict, blockInfo, blockNoCurvedRoad, blockZone, corridorAt, elevation,
  elevationSlope, fieldInfo, forestAt, hqBlock, hw, hwPaved, inBuildingOrShadow, isDoor, onRing, otherRoadAt, partAt,
  riverSlope, riverValue, roomAt, streetHalfWidth, treeAt, vergeTreeAt, yardEdge, PLANTED, SCATTERED_TREES,
  plantingTreeAt, type BlockInfo, type Building,
  type Rect,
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
  seawall: rgb(106, 104, 100),
  grass: rgb(74, 102, 60),
  forest: rgb(40, 66, 40),
  canopy: rgb(52, 86, 48),
  hedge: rgb(44, 70, 42),
  fence: rgb(138, 112, 80),
  park: rgb(70, 112, 58),
  yard: rgb(84, 114, 68),
  courtyard: rgb(78, 110, 64),
  street: rgb(58, 58, 64),
  arterial: rgb(66, 66, 72),
  highway: rgb(76, 76, 84),
  median: rgb(86, 86, 92),
  barrier: rgb(172, 174, 176),
  parapet: rgb(178, 174, 166),
  verge: rgb(90, 114, 62),
  mown: rgb(102, 124, 70),
  curb: rgb(148, 148, 145),
  sidewalk: rgb(132, 130, 126),
  paved: rgb(98, 97, 96),
  plaza: rgb(142, 138, 130),
  driveway: rgb(118, 116, 112),
  path: rgb(144, 138, 124),
  farmyard: rgb(132, 120, 96),
  marking: rgb(220, 220, 214),
  yellow: rgb(214, 184, 72),
  parkLine: rgb(150, 150, 146),
  // Coarse district tones (s > 30)
  finAvg: rgb(92, 98, 110),
  histAvg: rgb(124, 112, 106),
  terraceAvg: rgb(116, 104, 94),
  indAvg: rgb(126, 128, 130),
  inSubAvg: rgb(106, 112, 88),
  outSubAvg: rgb(92, 112, 82),
  // Roof details & interiors
  ac: rgb(170, 172, 176),
  penthouse: rgb(104, 108, 116),
  skylight: rgb(166, 184, 198),
  helipad: rgb(216, 206, 116),
  hqRoof: rgb(52, 70, 96),
  hqDeck: rgb(66, 88, 118),
  hqTrim: rgb(118, 144, 174),
  hqPad: rgb(38, 50, 70),
  hqGlow: rgb(138, 198, 255),
  hqFloor: rgb(118, 134, 152),
  hqAtrium: rgb(96, 118, 144),
  door: rgb(122, 84, 52),
  wall: rgb(48, 48, 54),
  plaster: rgb(184, 178, 164),
  boards: rgb(150, 118, 84),
  parquet: rgb(164, 136, 102),
  carpet: rgb(112, 120, 128),
  concrete: rgb(142, 140, 136),
  outside: rgb(24, 26, 30),
};

const FIELDS: RGB[] = [
  rgb(100, 120, 58), rgb(126, 136, 68), rgb(88, 114, 62), rgb(144, 132, 76),
  rgb(78, 108, 54), rgb(156, 148, 86), rgb(114, 104, 74), rgb(96, 124, 68),
];
const TOWER_ROOFS: RGB[] = [
  rgb(86, 94, 108), rgb(102, 110, 122), rgb(74, 84, 98), rgb(116, 122, 132), rgb(94, 98, 106),
];
const OFFICE_ROOFS: RGB[] = [
  rgb(144, 140, 134), rgb(124, 128, 136), rgb(158, 150, 138), rgb(116, 118, 126), rgb(138, 134, 132),
];
const APARTMENT_ROOFS: RGB[] = [
  rgb(138, 126, 118), rgb(122, 116, 114), rgb(152, 136, 124), rgb(110, 112, 118), rgb(146, 124, 110),
];
const ROWHOUSE_ROOFS: RGB[] = [
  rgb(112, 106, 112), rgb(148, 94, 74), rgb(128, 92, 76), rgb(98, 96, 104), rgb(160, 104, 78), rgb(118, 102, 92),
];
const WAREHOUSE_ROOFS: RGB[] = [
  rgb(152, 156, 160), rgb(138, 144, 148), rgb(162, 158, 150), rgb(126, 132, 138), rgb(146, 136, 126),
];
const RETAIL_ROOFS: RGB[] = [
  rgb(132, 130, 128), rgb(148, 142, 134), rgb(118, 120, 124), rgb(142, 132, 124),
];
const HOUSE_ROOFS: RGB[] = [
  rgb(154, 91, 69), rgb(110, 106, 112), rgb(132, 90, 70), rgb(146, 104, 76),
  rgb(96, 94, 102), rgb(122, 102, 86), rgb(164, 106, 74),
];
const BARN_ROOFS: RGB[] = [
  rgb(142, 72, 60), rgb(136, 138, 142), rgb(122, 82, 66), rgb(114, 118, 124),
];

function inRects(rects: readonly Rect[], x: number, y: number): boolean {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1) return true;
  }
  return false;
}

function roadColor(road: Road, x: number, y: number, s: number, zone: Zone, seed: number): RGB {
  const base = road === Road.Highway ? C.highway : road === Road.Arterial ? C.arterial : C.street;
  if (s > 0.4) return base;
  if (road === Road.Street) {
    const sw = streetHalfWidth(zone);
    const ax = gridDist(x, BLOCK);
    const ay = gridDist(y, BLOCK);
    const inBox = ax < sw + 0.8 && ay < sw + 0.8;
    // Crisp curb highlight at street edge.
    if (!inBox && (Math.abs(ax - sw) < 0.25 || Math.abs(ay - sw) < 0.25)) return C.curb;
    // Clean crosswalk zebra stripes right outside the intersection box.
    const onXWalkX = ax >= sw + 0.8 && ax < sw + 3.0 && ay < sw - 0.8;
    const onXWalkY = ay >= sw + 0.8 && ay < sw + 3.0 && ax < sw - 0.8;
    if ((onXWalkX && (((y % 1.4) + 1.4) % 1.4) < 0.65) || (onXWalkY && (((x % 1.4) + 1.4) % 1.4) < 0.65)) {
      return C.marking;
    }
    // Dashed centreline stops cleanly before intersections (no overlapping '+' stub!).
    if (!inBox && s <= 0.28) {
      const along = ax < ay ? y : x;
      const across = ax < ay ? ax : ay;
      if (across < 0.12 && (ax >= sw + 3.5 || ay >= sw + 3.5) && (((along % 9) + 9) % 9) < 3) return C.marking;
    }
  } else if (road === Road.Arterial && s <= 0.28) {
    const ax = arterialDistX(x, seed);
    const ay = arterialDistY(y, seed);
    const across = ax < ay ? ax : ay;
    const other = ax < ay ? ay : ax;
    if (across < 11 && other > 13) {
      if (across > 0.12 && across < 0.36) return C.yellow;
      const along = ax < ay ? y : x;
      if (Math.abs(across - 5.2) < 0.12 && (((along % 10) + 10) % 10) < 3.2) return C.marking;
    }
  }
  return base;
}

const onCell = (v: number, s: number): number => (s <= 1 ? Math.floor(v) + 0.5 : v);

function buildingHit(list: readonly Building[], x: number, y: number): Building | null {
  for (let i = 0; i < list.length; i++) {
    const b = list[i];
    if (x >= b.x0 && x < b.x1 && y >= b.y0 && y < b.y1) return b;
  }
  return null;
}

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

function planColor(b: Building, x: number, y: number, s: number): RGB {
  const cx = Math.floor(x);
  const cy = Math.floor(y);
  const part = partAt(b, cx, cy);
  if (part === Part.Wall) return C.wall;
  if (part === Part.Partition) return C.plaster;
  if (part === Part.Door) return C.door;
  if (b.kind === 'hq') {
    const rm = roomAt(b, cx, cy);
    const base = rm === 0 ? C.hqAtrium : C.hqFloor;
    const c = shade(base, rm === 0 ? 1 : 0.94 + 0.08 * hash2(rm, 7, 19));
    // Central holographic command table accent inside the Command Atrium (kept distinct from PART_COLOR).
    if (rm === 0) {
      const dx = x - (b.x0 + b.x1) / 2;
      const dy = y - (b.y0 + b.y1) / 2;
      const d = Math.hypot(dx, dy);
      if (d < 3.6 && d > 2.7) return C.hqGlow;
      if (d <= 2.7) return C.hqPad;
    }
    return s <= 0.25 && ((cx + cy) & 1) ? shade(c, 0.95) : c;
  }
  const baseFloor =
    b.house || b.kind === 'rowhouse'
      ? C.boards
      : b.kind === 'apartment'
        ? C.parquet
        : b.kind === 'warehouse' || b.kind === 'barn' || b.kind === 'retail'
          ? C.concrete
          : C.carpet;
  const c = shade(baseFloor, 0.9 + 0.14 * hash2(roomAt(b, cx, cy), b.roof, 19));
  if (s <= 0.25) {
    if (b.house || b.kind === 'rowhouse') return (Math.floor(y * 4) & 1) ? shade(c, 0.95) : c;
    if (b.kind === 'office' || b.kind === 'tower') return ((cx + cy) & 1) ? shade(c, 0.95) : c;
  }
  return c;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([0x01020304]).buffer)[0] === 0x04;

/** Which world seed to keep trees clear of curved roads with in the block being drawn (see `treeAt`). */
let treeClipSeed = NaN;

let lastTreeX = NaN;
let lastTreeY = NaN;
let lastTreeSeed = NaN;
let lastTreeCell = 0;
let lastTreeDens = NaN;
let lastTreeVal = false;
function cachedTreeAt(x: number, y: number, seed: number, cell: number, density: number, s: number): boolean {
  if (s >= 1) return treeAt(x, y, seed, cell, density, treeClipSeed);
  if (x === lastTreeX && y === lastTreeY && seed === lastTreeSeed && cell === lastTreeCell && density === lastTreeDens) {
    return lastTreeVal;
  }
  const v = treeAt(x, y, seed, cell, density, treeClipSeed);
  lastTreeX = x;
  lastTreeY = y;
  lastTreeSeed = seed;
  lastTreeCell = cell;
  lastTreeDens = density;
  lastTreeVal = v;
  return v;
}

function paletteFor(b: Building): RGB {
  switch (b.kind) {
    case 'hq': return C.hqRoof;
    case 'tower': return TOWER_ROOFS[b.roof % TOWER_ROOFS.length];
    case 'office': return OFFICE_ROOFS[b.roof % OFFICE_ROOFS.length];
    case 'apartment': return APARTMENT_ROOFS[b.roof % APARTMENT_ROOFS.length];
    case 'rowhouse': return ROWHOUSE_ROOFS[b.roof % ROWHOUSE_ROOFS.length];
    case 'warehouse': return WAREHOUSE_ROOFS[b.roof % WAREHOUSE_ROOFS.length];
    case 'retail': return RETAIL_ROOFS[b.roof % RETAIL_ROOFS.length];
    case 'barn': return BARN_ROOFS[b.roof % BARN_ROOFS.length];
    default: return HOUSE_ROOFS[b.roof % HOUSE_ROOFS.length];
  }
}

/**
 * Roof, wall or door colour if (x, y) is inside a building (or its floor plan close in when `plans` is on).
 * Note: all fine roof details are gated at `s <= 1` (never finer) so `plans = false` renders identically at s <= 1.
 */
function buildingColor(list: readonly Building[], x: number, y: number, seed: number, s: number, plans = true): RGB | null {
  const b = buildingHit(list, x, y);
  if (!b) return null;
  if (plans && s <= PLAN_S) return planColor(b, x, y, s);
  const roof = paletteFor(b);
  const edge = roofColor(b, roof, x, y, s);
  if (edge !== null) return edge;

  // Pitched roofs (houses, barns, rowhouses) split along their ridge direction.
  if (b.ridge) {
    const lit = b.ridge === 'x' ? y - b.y0 < (b.y1 - b.y0) / 2 : x - b.x0 < (b.x1 - b.x0) / 2;
    if (s <= 1) {
      const distRidge = b.ridge === 'x' ? Math.abs(y - (b.y0 + b.y1) / 2) : Math.abs(x - (b.x0 + b.x1) / 2);
      if (distRidge < 0.35) return shade(roof, 0.78);
    }
    return lit ? roof : shade(roof, 0.84);
  }

  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const rx = x - b.x0;
  const ry = y - b.y0;

  if (b.kind === 'hq') {
    // Bespoke Headquarters Citadel roof: brushed titanium deck, corner sensor pods, and sky-blue VTOL pad.
    const dx = x - (b.x0 + b.x1) / 2;
    const dy = y - (b.y0 + b.y1) / 2;
    const d = Math.hypot(dx, dy);
    // Glowing sky-blue VTOL landing ring + bold 'H' centre mark (s-independent so plans=false stays crisp & uniform).
    if (d <= 8.6) {
      if (d >= 7.2) return C.hqGlow;
      if (Math.abs(dx) < 3.2 && Math.abs(dy) < 4.0) {
        if (Math.abs(Math.abs(dx) - 2.4) < 0.7 || Math.abs(dy) < 0.65) return C.hqGlow;
      }
      return C.hqPad;
    }
    // Diagonal architectural ribs radiating from the landing pad to the 4 corner comms pods.
    if (Math.abs(Math.abs(dx) - Math.abs(dy)) < 0.9 && d < 14) return C.hqTrim;
    // Recessed inner architectural deck & corner sensor/comms pods.
    if ((rx < 6 || rx > w - 6) && (ry < 6 || ry > h - 6)) return C.hqTrim;
    if (rx >= 4 && rx < w - 4 && ry >= 4 && ry < h - 4) return C.hqDeck;
    return C.hqRoof;
  }

  if (b.kind === 'warehouse') {
    if (s <= 1) {
      // Skylight strips + corrugated metal ribs.
      const sx = (rx - 3) % 7;
      if (rx > 3 && rx < w - 3 && ry > 3 && ry < h - 3 && sx >= 0 && sx < 1.6 && ((ry - 3) % 6) < 3.4) {
        return C.skylight;
      }
      if ((Math.floor(rx) & 1) === 0) return shade(roof, 0.94);
    }
    return roof;
  }

  if (b.kind === 'tower') {
    // Tall towers: rooftop mechanical penthouse, or helipad on prominent supertalls.
    if (b.height >= 66 && w >= 20 && h >= 20 && (b.roof & 3) === 0) {
      const dx = x - (b.x0 + b.x1) / 2;
      const dy = y - (b.y0 + b.y1) / 2;
      const d = Math.hypot(dx, dy);
      if (d > 5.2 && d < 6.4) return C.helipad;
      if (s <= 1 && Math.abs(dx) < 2.6 && Math.abs(dy) < 3.2) {
        if (Math.abs(Math.abs(dx) - 2.0) < 0.55 || Math.abs(dy) < 0.55) return C.helipad;
      }
    } else if (w >= 14 && h >= 14) {
      const pw = Math.max(4, Math.floor(w * 0.34));
      const ph = Math.max(4, Math.floor(h * 0.34));
      const px0 = b.x0 + Math.floor((w - pw) / 2);
      const py0 = b.y0 + Math.floor((h - ph) / 2);
      if (x >= px0 && x < px0 + pw && y >= py0 && y < py0 + ph) {
        return shade(C.penthouse, x < px0 + 1 || y < py0 + 1 ? 1.12 : 0.92);
      }
    }
    if (s <= 1) {
      const ax = Math.floor(x / 5);
      const ay = Math.floor(y / 5);
      if (hash2(ax, ay, seed + 15) < 0.09 && x - ax * 5 < 1.8 && y - ay * 5 < 1.8) return C.ac;
    }
    return roof;
  }

  // Offices, apartments, retail: subtle inner parapet / mechanical boxes / skylights.
  if (s <= 1) {
    if (b.kind === 'office' && w >= 16 && h >= 16 && rx >= 4 && rx < w - 4 && ry >= 4 && ry < h - 4) {
      if ((b.roof & 3) === 1 && Math.abs(rx - w / 2) < 2.2) return C.skylight;
    }
    const ax = Math.floor(x / 4);
    const ay = Math.floor(y / 4);
    if (hash2(ax, ay, seed + 15) < 0.08 && x - ax * 4 < 1.6 && y - ay * 4 < 1.6) return C.ac;
  }
  return roof;
}

function yardEdgeColor(ground: RGB, info: BlockInfo, lx: number, ly: number, seed: number, s: number): RGB {
  const y = info.yard;
  if (!y) return ground;
  let k: Cover = Cover.None;
  if (s <= 1) {
    k = yardEdge(info.bx, info.by, Math.floor(lx), Math.floor(ly), seed);
  } else {
    const reach = (1 + s) / 2;
    if (y.horiz) {
      if (Math.abs(ly - y.mid - 0.5) < reach) k = yardEdge(info.bx, info.by, Math.floor(lx), y.mid, seed);
      if (!k) {
        for (let i = 0; i < y.splits.length; i++) {
          if (Math.abs(lx - y.splits[i] - 0.5) < reach) {
            k = yardEdge(info.bx, info.by, y.splits[i], Math.floor(ly), seed);
            if (k) break;
          }
        }
      }
    } else {
      if (Math.abs(lx - y.mid - 0.5) < reach) k = yardEdge(info.bx, info.by, y.mid, Math.floor(ly), seed);
      if (!k) {
        for (let i = 0; i < y.splits.length; i++) {
          if (Math.abs(ly - y.splits[i] - 0.5) < reach) {
            k = yardEdge(info.bx, info.by, Math.floor(lx), y.splits[i], seed);
            if (k) break;
          }
        }
      }
    }
  }
  if (!k) return ground;
  const c = k === Cover.Fence ? C.fence : C.hedge;
  return s <= 1 ? c : mix(ground, c, Math.min(1, 1 / s));
}

let lastParkTreeX = NaN;
let lastParkTreeY = NaN;
let lastParkTreeSeed = NaN;
let lastParkTreeVal = false;
function cachedBigParkTree(x: number, y: number, seed: number, s: number): boolean {
  if (s >= 1) return bigParkTree(x, y, seed, treeClipSeed);
  if (x === lastParkTreeX && y === lastParkTreeY && seed === lastParkTreeSeed) return lastParkTreeVal;
  const v = bigParkTree(x, y, seed, treeClipSeed);
  lastParkTreeX = x;
  lastParkTreeY = y;
  lastParkTreeSeed = seed;
  lastParkTreeVal = v;
  return v;
}

function parkingColor(base: RGB, x: number, y: number, s: number): RGB {
  if (s > 0.85) return base;
  const mx = ((x % 3) + 3) % 3;
  const my = ((y % 11) + 11) % 11;
  if (my < 4.8 && mx < 0.22) return C.parkLine;
  if (Math.abs(my - 4.8) < 0.22) return C.parkLine;
  return base;
}

function mesoBlockColor(bx: number, by: number, district: District, seed: number): RGB {
  const h = hash2(bx, by, seed + 11);
  if (district === District.Financial) {
    return shade(TOWER_ROOFS[Math.floor(h * 997) % TOWER_ROOFS.length], 0.8 + 0.22 * hash2(bx, by, seed + 12));
  }
  if (district === District.Historic) {
    if (h < 0.06) return C.park;
    return shade(ROWHOUSE_ROOFS[Math.floor(h * 991) % ROWHOUSE_ROOFS.length], 0.85 + 0.2 * hash2(bx, by, seed + 12));
  }
  if (district === District.Terrace) {
    if (h < 0.06) return C.park;
    return mix(C.yard, ROWHOUSE_ROOFS[Math.floor(h * 983) % ROWHOUSE_ROOFS.length], 0.65);
  }
  if (district === District.Industrial) {
    return shade(WAREHOUSE_ROOFS[Math.floor(h * 977) % WAREHOUSE_ROOFS.length], 0.82 + 0.18 * hash2(bx, by, seed + 12));
  }
  const avg = district === District.InnerSuburb ? C.inSubAvg : C.outSubAvg;
  return shade(avg, 0.85 + 0.25 * hash2(bx, by, seed + 21));
}

function coarseDistrictColor(district: District): RGB {
  switch (district) {
    case District.Financial: return C.finAvg;
    case District.Historic: return C.histAvg;
    case District.Terrace: return C.terraceAvg;
    case District.Industrial: return C.indAvg;
    case District.InnerSuburb: return C.inSubAvg;
    default: return C.outSubAvg;
  }
}

function urbanBlock(info: BlockInfo, x: number, y: number, seed: number, s: number): RGB {
  const lx = x - info.bx * BLOCK;
  const ly = y - info.by * BLOCK;
  if (lx < info.inX0 || lx >= info.inX1 || ly < info.inY0 || ly >= info.inY1) return C.sidewalk;

  const cx = onCell(x, s);
  const cy = onCell(y, s);

  if (info.style === 'pocketPark') {
    if (inRects(info.paved, cx, cy)) return C.path;
    return cachedTreeAt(cx, cy, seed, 9, 0.5, s) ? C.canopy : C.park;
  }
  if (info.style === 'plaza') {
    if (s <= 0.5 && (((Math.floor(x / 3) + Math.floor(y / 3)) & 1) === 0)) return shade(C.plaza, 0.94);
    return C.plaza;
  }
  if (info.style === 'suburbPark') {
    if (inRects(info.paved, cx, cy)) return C.path;
    return cachedTreeAt(cx, cy, seed, 9, 0.36, s) ? C.canopy : C.park;
  }

  // Building shadow check (identical to city.ts `inBuildingOrShadow`).
  const shadowed = info.buildings.length > 0 && inBuildingOrShadow(info.buildings, cx, cy);

  // The land left over where a motorway or curved road cut the block, outside where it's laid out: planted.
  const lay = info.lay;
  if (lay && PLANTED.has(info.style) && (cx < lay.x0 || cx > lay.x1 || cy < lay.y0 || cy > lay.y1) && !inRects(info.paved, cx, cy)) {
    if (shadowed) return shade(C.park, 0.68);
    const t = SCATTERED_TREES[info.style];
    if ((t && cachedTreeAt(cx, cy, seed, t[0], t[1], s)) || plantingTreeAt(cx, cy, seed, info, treeClipSeed)) return C.canopy;
    return C.park;
  }

  if (info.style === 'hq') {
    const inGreen = inRects(info.green, cx, cy);
    const onPark = !inGreen && info.parking.length > 0 && inRects(info.parking, x, y);
    let base = inGreen ? C.courtyard : onPark ? shade(C.paved, 0.88) : C.plaza;
    if (shadowed) return shade(base, 0.65);
    if (inGreen) return cachedTreeAt(cx, cy, seed, 8, 0.38, s) ? C.canopy : C.courtyard;
    if (onPark) return parkingColor(base, x, y, s);
    // Crisp stone plaza tiles & cardinal approach axes leading up to the Citadel doors.
    if (Math.abs(lx - 50) < 3 || Math.abs(ly - 50) < 3) return shade(C.plaza, 1.06);
    if (s <= 0.5 && (((Math.floor(x / 3) + Math.floor(y / 3)) & 1) === 0)) return shade(C.plaza, 0.95);
    return base;
  }

  if (info.style === 'paved' || info.style === 'suburbRetail') {
    const inGreen = info.green.length > 0 && inRects(info.green, cx, cy);
    const base = inGreen ? C.park : C.paved;
    if (shadowed) return shade(base, 0.62);
    if (inGreen) return cachedTreeAt(cx, cy, seed, 9, 0.3, s) ? C.canopy : C.park;
    if (info.parking.length && inRects(info.parking, x, y)) return parkingColor(shade(C.paved, 0.88), x, y, s);
    return C.paved;
  }

  if (info.style === 'gardenSquare' || info.style === 'terrace') {
    const inGreen = inRects(info.green, cx, cy);
    const ground = inGreen ? (info.style === 'gardenSquare' ? C.courtyard : C.yard) : C.paved;
    if (shadowed) return shade(ground, 0.66);
    if (inGreen) {
      const tree = info.style === 'gardenSquare'
        ? cachedTreeAt(cx, cy, seed, 9, 0.42, s)
        : cachedTreeAt(cx, cy, seed, 8, 0.25, s);
      if (tree) return C.canopy;
    }
    return ground;
  }

  if (info.style === 'estate') {
    const onPath = inRects(info.paved, cx, cy);
    const ground = onPath ? C.path : C.park;
    if (shadowed) return shade(ground, 0.66);
    if (!onPath && cachedTreeAt(cx, cy, seed, 9, 0.26, s)) return C.canopy;
    return ground;
  }

  // suburbRes & suburbClose
  const onPaved = inRects(info.paved, cx, cy);
  const ground = onPaved ? (info.style === 'suburbClose' ? C.street : C.driveway) : C.yard;
  if (shadowed) return shade(ground, 0.7);
  if (onPaved) return ground;
  const tree = cachedTreeAt(cx, cy, seed, 8, 0.22, s) ? C.canopy : C.yard;
  return info.yard ? yardEdgeColor(tree, info, lx, ly, seed, s) : tree;
}

function rural(info: BlockInfo | null, x: number, y: number, seed: number, s: number): RGB {
  const cx = onCell(x, s);
  const cy = onCell(y, s);
  if (info && info.style === 'ruralFarm') {
    const onYard = inRects(info.paved, cx, cy);
    if (info.buildings.length && inBuildingOrShadow(info.buildings, cx, cy)) {
      return shade(onYard ? C.farmyard : C.grass, 0.68);
    }
    if (onYard) return C.farmyard;
  }
  if (forestAt(cx, cy, seed, s)) {
    if (s > 2) return C.forest;
    return cachedTreeAt(cx, cy, seed + 7, 6, 0.85, s) ? C.canopy : C.forest;
  }
  const fi = fieldInfo(cx, cy, seed);
  const h = hash2(fi.id, fi.id ^ 0x5bd1e995, seed + 23);
  const field = FIELDS[Math.floor(h * 983) % FIELDS.length];
  if (s <= 50 && fi.edge < HEDGEROW + (s <= 1 ? 0 : s / 2)) {
    return s <= 4 ? C.hedge : mix(field, C.hedge, Math.min(1, 5 / s) * 0.9);
  }
  if (s <= 0.8 && h < 0.72) {
    const stripe = h < 0.36 ? x : y;
    return ((stripe % 3) + 3) % 3 < 1.2 ? shade(field, 0.87) : field;
  }
  return field;
}

const DRY = 1;
const NO_RIVER = 2;
const DEEP = 4;
const SHELF = 0.08;

/** Colour of the world at (x, y) sampled with footprint s metres. `facts` are things already known to hold there. */
export function sampleColor(x: number, y: number, seed: number, s: number, facts = 0, plans = true): RGB {
  let c = baseColor(x, y, seed, s, facts, plans);
  c = shade(c, 0.95 + 0.07 * hash2(Math.floor(x / s), Math.floor(y / s), seed + 77));
  if (Math.abs(x) > REGION_HALF || Math.abs(y) > REGION_HALF) c = mix(c, C.outside, 0.65);
  return c;
}

/** What `corridorColor` needs of `hw`, copied out before anything else samples the motorways. */
interface Lane {
  part: Hw;
  v: number;
  u: number;
  dash: number;
  ramp: boolean;
  rampIn: number;
  pave: number;
  fence: number;
  fu: number;
  deckRoad: Road;
  deckIn: number;
  shadow: boolean;
}
const lane0: Lane = {
  part: Hw.None, v: 0, u: 0, dash: 9, ramp: false, rampIn: 0, pave: 0, fence: 0, fu: NaN, deckRoad: Road.None, deckIn: 0,
  shadow: false,
};

function laneOf(part: Hw): Lane {
  lane0.part = part;
  lane0.v = hw.v;
  lane0.u = hw.u;
  lane0.dash = hw.dash;
  lane0.ramp = hw.ramp;
  lane0.rampIn = hw.rampIn;
  lane0.pave = hw.pave;
  lane0.fence = hw.fence;
  lane0.fu = hw.fu;
  lane0.deckRoad = hw.deckRoad;
  lane0.deckIn = hw.deckIn;
  lane0.shadow = hw.shadow;
  return lane0;
}

const LANE_W = (HW_LANES - HW_MEDIAN) / 3;

/** A motorway's carriageway or slip road: barriers, lane lines and the shadows of the bridges over it. */
function carriagewayColor(l: Lane, s: number): RGB {
  const av = Math.abs(l.v);
  let c = C.highway;
  if (l.part === Hw.Main) {
    if (s <= 1 && !l.ramp && av >= HW_PAVED - HW_BARRIER) c = C.barrier;
    else if (s <= 1 && av < HW_MEDIAN) c = av < 0.35 ? C.barrier : C.median;
    else if (s <= 0.4) {
      const along = ((l.u % l.dash) + l.dash) % l.dash;
      if (av < HW_MEDIAN + 0.2) c = C.yellow;
      else if (Math.abs(av - HW_LANES + 0.1) < 0.1 && (!l.ramp || along < l.dash * 0.5)) c = C.marking;
      else {
        const k = (av - HW_MEDIAN) / LANE_W;
        const off = Math.abs(k - Math.round(k)) * LANE_W;
        if (k > 0.5 && k < 2.5 && off < 0.08 && along < l.dash * 0.25) c = C.marking;
      }
    }
  } else if (s <= 1 && l.rampIn < 0.35) {
    c = C.curb;
  } else if (s <= 0.4 && Math.abs(l.rampIn - 0.6) < 0.1) {
    c = C.marking;
  }
  return l.shadow ? shade(c, 0.7) : c;
}

/**
 * A service road outside a motorway's fence: kerbs, a dashed centre line and a pavement, which the side streets
 * run into, carriageway and all.
 */
function serviceColor(l: Lane, x: number, y: number, s: number, zone: Zone): RGB {
  const m = -l.fence;
  const sw = streetHalfWidth(zone);
  const mouth = gridDist(x, BLOCK) < sw || gridDist(y, BLOCK) < sw;
  if (m >= SERVICE_ROAD) return mouth ? C.street : C.sidewalk;
  if (s > 0.4) return C.street;
  if (m < SERVICE_GRASS + 0.25 || (m > SERVICE_ROAD - 0.25 && !mouth)) return C.curb;
  if (s <= 0.28 && l.fu === l.fu && Math.abs(m - (SERVICE_GRASS + SERVICE_ROAD) / 2) < 0.12 && ((l.fu % 9) + 9) % 9 < 3) {
    return C.marking;
  }
  return C.street;
}

/** The parts of a motorway corridor, from the carriageway out to the fence and the service road beyond. */
function corridorColor(l: Lane, x: number, y: number, s: number, zone: Zone, seed: number): RGB {
  switch (l.part) {
    case Hw.Main:
    case Hw.Ramp:
      return carriagewayColor(l, s);
    case Hw.Deck:
      if (s <= 1.5 && l.deckIn < 0.7) return C.parapet;
      return roadColor(l.deckRoad === Road.Street ? Road.Street : Road.Arterial, x, y, s, zone, seed);
    case Hw.Foot:
      return s <= 1 && bigParkPathGap(x, y, seed) > -0.45 ? C.parapet : C.path;
    case Hw.Service:
      return serviceColor(l, x, y, s, zone);
    case Hw.Fence:
      return s <= 1 ? C.fence : mix(C.verge, C.fence, Math.min(1, 1 / s));
    default: {
      // The strip of grass between the fence and the service road.
      if (l.fence <= 0) return C.mown;
      if (vergeTreeAt(onCell(x, s), onCell(y, s), seed)) return C.canopy;
      return s <= 3 && l.pave < 1.5 ? C.mown : C.verge;
    }
  }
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
  const isPark = zone !== Zone.Rural && blockBigPark(bx, by, seed);
  const skipCurved = s <= 6 && blockNoCurvedRoad(bx, by, seed);
  let part: Hw = skipCurved ? Hw.None : corridorAt(x, y, seed, s);
  // Close in, the fence and the trees on the verge are cover, decided a whole 1 m cell at a time like any other.
  if (s < 1 && !skipCurved && !hwPaved(part) && hw.fence > -2 && hw.fence < 3) {
    const cx = onCell(x, s);
    const cy = onCell(y, s);
    const centre = corridorAt(cx, cy, seed, s);
    if (!hwPaved(centre)) part = centre;
    else corridorAt(x, y, seed, s);
  }
  const lane = part === Hw.None ? null : laneOf(part);
  const major = part === Hw.None ? otherRoadAt(x, y, zone, s, seed, skipCurved) : Road.None;

  // Buildings are sited on dry land; draw them before water/sand so the map never shows ground over a wall.
  let info: BlockInfo | null = null;
  if (s <= 6 && !isPark) {
    info = blockInfo(bx, by, seed);
    if (info.buildings.length) {
      const bc = buildingColor(info.buildings, x, y, seed, s, plans);
      if (bc !== null) return bc;
    }
  }

  const e = facts & DRY ? Infinity : facts & DEEP ? -Infinity : elevation(x, y, seed, s);
  // Motorways bridge rivers but stop at the sea; their verges and fences are only ever on dry land.
  if (lane && (!hwPaved(part) || e >= HIGHWAY_BRIDGE_MIN)) return corridorColor(lane, x, y, s, zone, seed);
  // Arterials bridge rivers, and outside the core stop before beach sand.
  if (major === Road.Arterial && e >= (zone === Zone.Core ? SEA_LEVEL : SEA_LEVEL + BEACH_MARGIN)) {
    return roadColor(major, x, y, s, zone, seed);
  }
  if (e < SEA_LEVEL) {
    const depth = Math.min(1, (SEA_LEVEL - e) / SHELF);
    return mix(C.shallow, C.deep, depth);
  }
  if (!(facts & NO_RIVER) && riverValue(x, y, seed, s) < RIVER_HALF_WIDTH) return C.river;
  if (e < SEA_LEVEL + BEACH_MARGIN) {
    if (zone !== Zone.Core) return C.sand;
    // Engineered stone embankment along urban waterfronts.
    if (s <= 4 && e < SEA_LEVEL + 0.0014) return C.seawall;
  }

  treeClipSeed = skipCurved ? NaN : seed;
  if (info?.style === 'hq') return urbanBlock(info, x, y, seed, s);
  if (zone === Zone.Rural) return rural(info, x, y, seed, s);

  if (isPark) {
    if (s > 6) return C.park;
    const cx = onCell(x, s);
    const cy = onCell(y, s);
    if (bigParkPath(cx, cy, seed)) return C.path;
    return cachedBigParkTree(cx, cy, seed, s) ? C.canopy : C.park;
  }

  const streetW = streetHalfWidth(zone);
  const onStreet = gridDist(x, BLOCK) < streetW + s / 2 || gridDist(y, BLOCK) < streetW + s / 2;
  if (s <= 12 && onStreet) return roadColor(Road.Street, x, y, s, zone, seed);

  let c: RGB;
  if (s > 30) {
    const avg = coarseDistrictColor(blockDistrict(bx, by, seed));
    const block = hash2(bx, by, seed + 3);
    const district = hash2(Math.floor(x / 1_000), Math.floor(y / 1_000), seed + 4);
    c = shade(avg, 0.88 + 0.12 * block + 0.08 * district);
  } else if (s > 6) {
    const hqb = hqBlock(seed);
    c = bx === hqb.bx && by === hqb.by ? C.hqDeck : mesoBlockColor(bx, by, blockDistrict(bx, by, seed), seed);
  } else {
    info ??= blockInfo(bx, by, seed);
    c = urbanBlock(info, x, y, seed, s);
  }

  if (onStreet && s < 60) c = mix(c, C.street, Math.min(1, (2 * streetW) / s) * 0.78);
  return c;
}

const PATCH = 16;
const SUBPATCH = 4;
const MAX_DRIFT = 0.08;

interface Slopes {
  elevation: number;
  river: number;
}

const settled = (facts: number): boolean => (facts & DEEP) !== 0 || (facts & (DRY | NO_RIVER)) === (DRY | NO_RIVER);

function patchFacts(x: number, y: number, n: number, s: number, seed: number, slopes: Slopes, known: number): number {
  const half = ((n - 1) * s) / 2;
  const reach = 2 * half;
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
