// The region's airport, as pure functions of (x, y, seed): a fenced airfield out in the countryside with a 3.2 km
// runway, a parallel taxiway that curves onto it at the ends and takes high-speed exits off it, an apron in front of a
// terminal with lead-in lines curving into each stand, hangars, a fire station and a control tower, a loop road round
// the car park, and an access road out to the nearest trunk road or suburban street. Airliners stand at the gates,
// and smaller aircraft outside the hangars.
//
// The pavements are laid out as signed distances from their centrelines and outlines, run together with rounded
// fillets where they meet, the way real taxiways widen into each other.
//
// Everything is laid out in the airfield's own frame: `a` runs along the runway, `c` across it from the fence on the
// far side of the runway (c = 0) to the fence on the landside (c = W). The site is aligned to the 100 m block grid,
// so each building sits inside one block, as every building in the city must.

import { hash2 } from '../core/rng';
import { BEACH_MARGIN, BLOCK, RIVER_HALF_WIDTH, SEA_LEVEL, Zone, classifyZoneAndDistrict, elevation, elevationSlope, riverSlope, riverValue } from './geography';
import { corridorMargin, curvedRoadMargin } from './highways';

/** Along the runway, and across it, in metres. */
export const AIRPORT_L = 3_600;
export const AIRPORT_W = 900;

export const RWY_C = 120;
export const RWY_HALF = 30;
export const RWY_A0 = 200;
export const RWY_A1 = 3_400;
/** Blast pads run on past each end of the runway: paved and chevroned, but not to land on. */
export const BLAST = 60;
export const TWY_C = 300;
export const TWY_HALF = 11.5;
/** How tightly the links at the ends of the runway turn onto the parallel taxiway. */
const END_R = 60;
/** High-speed exits leave the runway at 30° and curve round onto the parallel taxiway on this radius. */
const EXIT_R = 300;
const EXIT_ANGLE = Math.PI / 6;
/** Where each high-speed exit leaves the runway centreline, and which way it runs (+1: for landings towards +a). */
export const EXITS: readonly [number, number][] = [[900, 1], [1_950, 1], [1_650, -1], [2_700, -1]];
/** Pavements that meet run into each other in curves this wide. */
const FILLET = 30;
/** The terminal apron, the hangar apron beside it, and the patch the fire station and control tower stand on. */
export const APRON = { a0: 1_100, a1: 2_400, c0: TWY_C + TWY_HALF - 2, c1: 606, r: 45 } as const;
export const HANGAR_APRON = { a0: 2_380, a1: 2_900, c0: TWY_C + TWY_HALF - 2, c1: 500, r: 30 } as const;
export const TOWER_APRON = { a0: 1_100, a1: 1_320, c0: 590, c1: 676, r: 12 } as const;
/** The terminal: one building per block from TERM_A0 to TERM_A1, abutting into one long concourse. */
export const TERM_A0 = 1_300;
export const TERM_A1 = 2_300;
export const TERM_C0 = 606;
export const TERM_C1 = 676;
/** Stands: aircraft taxi along the apron taxilane, then follow a lead-in line curving round nose-in to the terminal. */
export const TAXILANE_C = 352;
export const STAND_STEP = 80;
export const STAND_R = 26;
export const STAND_STOP = TERM_C0 - 20;
/** As many stands as fit along the terminal, spaced evenly about its middle. */
export const STANDS = Math.floor((TERM_A1 - TERM_A0) / STAND_STEP);
export const STAND_A0 = TERM_A0 + (TERM_A1 - TERM_A0 - (STANDS - 1) * STAND_STEP) / 2;
/** The taxilane leaves the parallel taxiway in an S-bend here, and rejoins it in another here. */
const TAXILANE_A0 = 1_110;
const TAXILANE_A1 = 2_490;
/** Hangars, one per block along the hangar apron, their doors at HANGAR_C0 facing the taxiway. */
export const HANGAR_A0 = 2_500;
export const HANGAR_A1 = 2_900;
export const HANGAR_C0 = 410;
/** Landside: a loop road round the car park, along the kerb in front of the terminal and back by the fence. */
export const LOOP = { a0: 1_270, a1: 2_330, c: 780, r: 92 } as const;
/**
 * The access road comes in through the gate here, to a roundabout on the loop: down the middle of a block, clear of
 * the hedgerows and lanes along the block edges.
 */
export const ROAD_A = 1_850;
export const ROAD_HALF = 6;
export const ROUNDABOUT = { a: ROAD_A, c: LOOP.c + LOOP.r, island: 11, r: 25 } as const;
/**
 * The car park inside the loop, in rows along it from CAR_C0 out: bays, an aisle, bays, then a planted strip with a
 * tree every TREE_STEP metres, broken every CAR_CROSS metres for a cross aisle.
 */
export const CAR_C0 = LOOP.c - LOOP.r + ROAD_HALF + 4;
export const CAR_ROW = 19;
export const CAR_BAYS = 5;
export const CAR_AISLE = 6;
export const CAR_CROSS = 150;
export const CAR_CROSS_W = 7;
const TREE_STEP = 12;
/** The fence's corners are rounded off this much. */
const FENCE_R = 80;

/** What the ground is at a point of the airfield. */
export const Ground = { None: 0, Grass: 1, Runway: 2, Taxiway: 3, Apron: 4, Road: 5, CarPark: 6, Fence: 7, Tree: 8 } as const;
export type Ground = (typeof Ground)[keyof typeof Ground];

export interface AirportSite {
  seed: number;
  /** The fenced site, aligned to the block grid: [x0, x1) × [y0, y1). */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Does the runway run along x (east–west)? */
  horiz: boolean;
  /** Is the landside towards −y (or −x), rather than +y (or +x)? */
  flip: boolean;
  /** How far the access road runs out past the fence (0: no road). */
  roadLen: number;
  /** The access road outside the fence, in world coordinates, or null. */
  road: { x0: number; y0: number; x1: number; y1: number } | null;
  /** Everything the airport covers, road included. */
  bx0: number;
  by0: number;
  bx1: number;
  by1: number;
}

/** A building of the airport in world coordinates, and the sides (0 N, 1 E, 2 S, 3 W) with doors. */
export interface AirportBuilding {
  key: string;
  kind: 'terminal' | 'hangar' | 'control';
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  height: number;
  /** The side it faces: the apron, for the terminal and the hangars. */
  front: number;
  /** Sides with a pair of doors in the middle, as `createBuilding` takes them. */
  sides: number[];
  /** Extra stretches of door, as runs of cells along a wall: [x, y, dx, dy, n]. */
  extra: [number, number, number, number, number][];
}

let cached: AirportSite | null = null;
let cachedNone = NaN;

const ELEV_DRIFT = elevationSlope(1) * BLOCK + 1e-9;
const RIVER_DRIFT = riverSlope(1) * BLOCK + 1e-9;

/** Is block (bx, by) open countryside, dry, and well clear of the trunk roads: somewhere an airfield could go? */
function openCountry(bx: number, by: number, seed: number, memo: Map<number, boolean>): boolean {
  const k = (bx + 4096) * 8192 + (by + 4096);
  let ok = memo.get(k);
  if (ok !== undefined) return ok;
  const cx = bx * BLOCK + 50;
  const cy = by * BLOCK + 50;
  ok =
    elevation(cx, cy, seed) >= SEA_LEVEL + BEACH_MARGIN + ELEV_DRIFT &&
    riverValue(cx, cy, seed, 1) >= RIVER_HALF_WIDTH + RIVER_DRIFT &&
    classifyZoneAndDistrict(cx, cy, seed).zone === Zone.Rural &&
    curvedRoadMargin(cx, cy, Zone.Rural, seed) > 85;
  memo.set(k, ok);
  return ok;
}

/** The world rectangle of the site with its corner at block (bx, by). */
function siteRect(bx: number, by: number, horiz: boolean): [number, number, number, number] {
  const w = horiz ? AIRPORT_L : AIRPORT_W;
  const h = horiz ? AIRPORT_W : AIRPORT_L;
  return [bx * BLOCK, by * BLOCK, bx * BLOCK + w, by * BLOCK + h];
}

/**
 * How far the access road has to run out from the landside fence to reach an A-road or the inner ring road, or the
 * street round a suburban block (where it ends on the street), or 0 if there's water, a motorway's fenced corridor or
 * nothing in reach.
 */
function roadReach(x: number, y: number, dx: number, dy: number, seed: number): number {
  for (let d = 0; d <= 4_000; d += 10) {
    const px = x + dx * d;
    const py = y + dy * d;
    if (elevation(px, py, seed) < SEA_LEVEL + BEACH_MARGIN + 0.002 || riverValue(px, py, seed, 1) < RIVER_HALF_WIDTH + 0.002) return 0;
    // Motorways are only joined at their junctions: one in the way leaves the airport no road out this way.
    if (corridorMargin(px, py, seed) < 2) return 0;
    if (curvedRoadMargin(px, py, Zone.Rural, seed, false) < -2) return d + 4;
    const zone = classifyZoneAndDistrict(Math.floor(px / BLOCK) * BLOCK + 50, Math.floor(py / BLOCK) * BLOCK + 50, seed).zone;
    if (zone !== Zone.Rural) {
      // Run on to the middle of the street along the edge of the block it has just reached.
      const edge = dx > 0 ? Math.floor(px / BLOCK) * BLOCK : dx < 0 ? Math.ceil(px / BLOCK) * BLOCK : dy > 0 ? Math.floor(py / BLOCK) * BLOCK : Math.ceil(py / BLOCK) * BLOCK;
      const along = dx !== 0 ? Math.abs(edge - x) : Math.abs(edge - y);
      return Math.max(1, along + (zone === Zone.Core ? 6 : 4.5));
    }
  }
  return 0;
}

function makeSite(seed: number, bx: number, by: number, horiz: boolean, flip: boolean, roadLen: number): AirportSite {
  const [x0, y0, x1, y1] = siteRect(bx, by, horiz);
  let road: AirportSite['road'] = null;
  if (roadLen > 0) {
    if (horiz) {
      const x = x0 + ROAD_A;
      road = flip ? { x0: x - ROAD_HALF, y0: y0 - roadLen, x1: x + ROAD_HALF, y1: y0 } : { x0: x - ROAD_HALF, y0: y1, x1: x + ROAD_HALF, y1: y1 + roadLen };
    } else {
      const y = y0 + ROAD_A;
      road = flip ? { x0: x0 - roadLen, y0: y - ROAD_HALF, x1: x0, y1: y + ROAD_HALF } : { x0: x1, y0: y - ROAD_HALF, x1: x1 + roadLen, y1: y + ROAD_HALF };
    }
  }
  return {
    seed, x0, y0, x1, y1, horiz, flip, roadLen, road,
    bx0: Math.min(x0, road?.x0 ?? x0),
    by0: Math.min(y0, road?.y0 ?? y0),
    bx1: Math.max(x1, road?.x1 ?? x1),
    by1: Math.max(y1, road?.y1 ?? y1),
  };
}

/**
 * Where the airport is: the nearest stretch of open, dry countryside big enough for it, clear of the trunk roads and
 * the suburbs, preferring a short access road. Searched outward from the city in rings, like the HQ, and cached.
 * Null only in a region with nowhere to put one.
 */
export function airportSite(seed: number): AirportSite | null {
  if (cached && cached.seed === seed) return cached;
  if (cachedNone === seed) return null;
  const memo = new Map<number, boolean>();
  const nx = AIRPORT_L / BLOCK;
  const ny = AIRPORT_W / BLOCK;
  // Seeded angle so the airport doesn't always turn up on the same bearing.
  const turn = (((seed * 2_654_435_761) >>> 0) / 4_294_967_296) * Math.PI * 2;
  let best = null as { score: number; site: AirportSite } | null;
  for (let r = 14_000; r <= 38_000; r += 1_000) {
    const steps = Math.max(24, Math.round((2 * Math.PI * r) / 2_500));
    for (let k = 0; k < steps; k++) {
      const ang = turn + (k / steps) * Math.PI * 2;
      const cx = Math.cos(ang) * r;
      const cy = Math.sin(ang) * r;
      for (const horiz of [true, false]) {
        const wb = horiz ? nx : ny;
        const hb = horiz ? ny : nx;
        const bx = Math.round(cx / BLOCK - wb / 2);
        const by = Math.round(cy / BLOCK - hb / 2);
        const [x0, y0, x1, y1] = siteRect(bx, by, horiz);
        if (Math.max(Math.abs(x0), Math.abs(x1), Math.abs(y0), Math.abs(y1)) > 46_000) continue;
        // Corners and middle first: most candidates fail on one of these.
        let ok = true;
        for (const [qx, qy] of [[0, 0], [wb - 1, 0], [0, hb - 1], [wb - 1, hb - 1], [wb >> 1, hb >> 1], [wb >> 2, hb >> 1], [(3 * wb) >> 2, hb >> 1]]) {
          if (!openCountry(bx + qx, by + qy, seed, memo)) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        // Then every block, and the ring of blocks round it, so the fence doesn't run along a suburban street.
        for (let qx = -1; qx <= wb && ok; qx++) {
          for (let qy = -1; qy <= hb && ok; qy++) if (!openCountry(bx + qx, by + qy, seed, memo)) ok = false;
        }
        if (!ok) continue;
        // Face the landside whichever way the road out is shorter.
        for (const flip of [false, true]) {
          const sx = horiz ? x0 + ROAD_A : flip ? x0 : x1;
          const sy = horiz ? (flip ? y0 : y1) : y0 + ROAD_A;
          const dx = horiz ? 0 : flip ? -1 : 1;
          const dy = horiz ? (flip ? -1 : 1) : 0;
          const reach = roadReach(sx, sy, dx, dy, seed);
          const score = r + (reach > 0 ? 3 * reach : 30_000);
          if (!best || score < best.score) best = { score, site: makeSite(seed, bx, by, horiz, flip, reach) };
        }
      }
    }
    // Good enough: anything further out would score worse than a site already found with a short road.
    if (best && best.score <= r + 1_000) break;
  }
  if (!best) {
    cachedNone = seed;
    return null;
  }
  cached = best.site;
  return cached;
}

/** (a, c) of world point (x, y) in the airfield's frame. */
export function toLocal(s: AirportSite, x: number, y: number): [number, number] {
  if (s.horiz) return [x - s.x0, s.flip ? s.y1 - y : y - s.y0];
  return [y - s.y0, s.flip ? s.x1 - x : x - s.x0];
}

/** World rectangle of the local rectangle [a0, a1) × [c0, c1). */
export function toWorld(s: AirportSite, a0: number, c0: number, a1: number, c1: number): [number, number, number, number] {
  if (s.horiz) return s.flip ? [s.x0 + a0, s.y1 - c1, s.x0 + a1, s.y1 - c0] : [s.x0 + a0, s.y0 + c0, s.x0 + a1, s.y0 + c1];
  return s.flip ? [s.x1 - c1, s.y0 + a0, s.x1 - c0, s.y0 + a1] : [s.x0 + c0, s.y0 + a0, s.x0 + c1, s.y0 + a1];
}

/** The world side (0 N, 1 E, 2 S, 3 W) facing local direction: 'c-' (towards the runway), 'c+' (landside), 'a-' or 'a+'. */
export function worldSide(s: AirportSite, dir: 'c-' | 'c+' | 'a-' | 'a+'): number {
  if (s.horiz) {
    if (dir === 'a-') return 3;
    if (dir === 'a+') return 1;
    return (dir === 'c-') !== s.flip ? 0 : 2;
  }
  if (dir === 'a-') return 0;
  if (dir === 'a+') return 2;
  return (dir === 'c-') !== s.flip ? 3 : 1;
}

/** Is (x, y) anywhere the airport covers, access road included? */
export const inAirport = (s: AirportSite, x: number, y: number): boolean => x >= s.bx0 && x < s.bx1 && y >= s.by0 && y < s.by1;

/** Is (x, y) inside the airport's fence? */
export const inSite = (s: AirportSite, x: number, y: number): boolean => x >= s.x0 && x < s.x1 && y >= s.y0 && y < s.y1;

// ---------------------------------------------------------------- geometry

/** A piece of taxiway centreline: a straight segment from (a0, c0) to (a1, c1), or an arc round (a0, c0). */
export interface Piece {
  arc: boolean;
  a0: number;
  c0: number;
  a1: number;
  c1: number;
  /** Arcs: radius, start angle, and how far round it goes (anticlockwise in (a, c)). */
  r: number;
  t0: number;
  sweep: number;
  /** Pieces of one path join end to end, smoothly; different paths are filleted where they meet. */
  path: number;
  /** Bounds of the centreline. */
  lo: number;
  hi: number;
  clo: number;
  chi: number;
}

const seg = (a0: number, c0: number, a1: number, c1: number, path = 0): Piece => ({
  arc: false, a0, c0, a1, c1, r: 0, t0: 0, sweep: 0, path,
  lo: Math.min(a0, a1), hi: Math.max(a0, a1), clo: Math.min(c0, c1), chi: Math.max(c0, c1),
});

const arc = (ca: number, cc: number, r: number, t0: number, sweep: number, path = 0): Piece => {
  // Bounds from the ends and any of the four extreme points the arc passes.
  const as = [ca + r * Math.cos(t0), ca + r * Math.cos(t0 + sweep)];
  const cs = [cc + r * Math.sin(t0), cc + r * Math.sin(t0 + sweep)];
  for (let k = 0; k < 4; k++) {
    const t = (k * Math.PI) / 2;
    if ((((t - t0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) <= sweep) {
      as.push(ca + r * Math.cos(t));
      cs.push(cc + r * Math.sin(t));
    }
  }
  return { arc: true, a0: ca, c0: cc, a1: 0, c1: 0, r, t0, sweep, path, lo: Math.min(...as), hi: Math.max(...as), clo: Math.min(...cs), chi: Math.max(...cs) };
};

/** Distance from (a, c) to the centreline piece. */
export function pieceDist(p: Piece, a: number, c: number): number {
  if (p.arc) {
    const da = a - p.a0;
    const dc = c - p.c0;
    let t = Math.atan2(dc, da) - p.t0;
    t -= Math.floor(t / (2 * Math.PI)) * 2 * Math.PI;
    if (t <= p.sweep) return Math.abs(Math.hypot(da, dc) - p.r);
    const e0a = p.a0 + p.r * Math.cos(p.t0);
    const e0c = p.c0 + p.r * Math.sin(p.t0);
    const e1a = p.a0 + p.r * Math.cos(p.t0 + p.sweep);
    const e1c = p.c0 + p.r * Math.sin(p.t0 + p.sweep);
    return Math.min(Math.hypot(a - e0a, c - e0c), Math.hypot(a - e1a, c - e1c));
  }
  const va = p.a1 - p.a0;
  const vc = p.c1 - p.c0;
  const t = Math.max(0, Math.min(1, ((a - p.a0) * va + (c - p.c0) * vc) / (va * va + vc * vc)));
  return Math.hypot(a - p.a0 - t * va, c - p.c0 - t * vc);
}

/**
 * The taxiways' centrelines: the parallel taxiway and the links at each end of the runway, curving onto it, all one
 * path; and the high-speed exits, each a path of its own, leaving the runway's centreline at 30° and curving round to
 * run into it. Ordered by path.
 */
export const TAXIWAYS: readonly Piece[] = (() => {
  const out: Piece[] = [
    seg(RWY_A0 + TWY_HALF + END_R, TWY_C, RWY_A1 - TWY_HALF - END_R, TWY_C),
    seg(RWY_A0 + TWY_HALF, RWY_C, RWY_A0 + TWY_HALF, TWY_C - END_R),
    arc(RWY_A0 + TWY_HALF + END_R, TWY_C - END_R, END_R, Math.PI / 2, Math.PI / 2),
    seg(RWY_A1 - TWY_HALF, RWY_C, RWY_A1 - TWY_HALF, TWY_C - END_R),
    arc(RWY_A1 - TWY_HALF - END_R, TWY_C - END_R, END_R, 0, Math.PI / 2),
  ];
  // Where the straight part of an exit meets its curve, and how far along that is from where it leaves the runway.
  const curveC = TWY_C - EXIT_R * (1 - Math.cos(EXIT_ANGLE));
  const run = (curveC - RWY_C) / Math.tan(EXIT_ANGLE);
  const reach = run + EXIT_R * Math.sin(EXIT_ANGLE);
  EXITS.forEach(([a0, dir], k) => {
    out.push(seg(a0, RWY_C, a0 + dir * run, curveC, k + 1));
    out.push(dir > 0
      ? arc(a0 + reach, TWY_C - EXIT_R, EXIT_R, Math.PI / 2, EXIT_ANGLE, k + 1)
      : arc(a0 - reach, TWY_C - EXIT_R, EXIT_R, Math.PI / 2 - EXIT_ANGLE, EXIT_ANGLE, k + 1));
  });
  return out;
})();

/**
 * The apron's taxilane, running along in front of the stands, and the S-bends it leaves and rejoins the parallel
 * taxiway's centreline by: pairs of arcs, each turned just far enough for the two to make up the offset between them.
 */
export const TAXILANES: readonly Piece[] = (() => {
  const R = 100;
  const th = Math.acos(1 - (TAXILANE_C - TWY_C) / (2 * R));
  const run = 2 * R * Math.sin(th);
  const lo = TAXILANE_A0;
  const hi = TAXILANE_A1;
  return [
    arc(lo, TWY_C + R, R, -Math.PI / 2, th),
    arc(lo + run, TAXILANE_C - R, R, Math.PI / 2, th),
    seg(lo + run, TAXILANE_C, hi - run, TAXILANE_C),
    arc(hi - run, TAXILANE_C - R, R, Math.PI / 2 - th, th),
    arc(hi, TWY_C + R, R, -Math.PI / 2 - th, th),
  ];
})();

/** Signed distance from (pa, pc) to the box centred at (ma, mc) with half sizes (ha, hc), its corners rounded by r. */
function roundBox(pa: number, pc: number, ma: number, mc: number, ha: number, hc: number, r: number): number {
  const da = Math.abs(pa - ma) - ha + r;
  const dc = Math.abs(pc - mc) - hc + r;
  return Math.hypot(Math.max(da, 0), Math.max(dc, 0)) + Math.min(Math.max(da, dc), 0) - r;
}

const boxSd = (a: number, c: number, b: { a0: number; a1: number; c0: number; c1: number; r: number }): number =>
  roundBox(a, c, (b.a0 + b.a1) / 2, (b.c0 + b.c1) / 2, (b.a1 - b.a0) / 2, (b.c1 - b.c0) / 2, b.r);

/** The smooth minimum of two signed distances: their union, filleted where they come within `k` of each other. */
function smin(x: number, y: number, k: number): number {
  const h = Math.max(k - Math.abs(x - y), 0) / k;
  return Math.min(x, y) - h * h * k * 0.25;
}

/** Distance from (a, c) to the line the loop road runs along: the middle of its straight sides and round its ends. */
export function loopDist(a: number, c: number): number {
  const ca = a < LOOP.a0 ? LOOP.a0 : a > LOOP.a1 ? LOOP.a1 : a;
  return Math.abs(Math.hypot(a - ca, c - LOOP.c) - LOOP.r);
}

/** What `airside` found out about the last point it looked at, for drawing the markings there. */
export const airfield = {
  /** Signed distance to the taxiways, filleted together. */
  taxiway: 0,
  /** Distance to the nearest taxiway centreline. */
  line: 0,
  /** Signed distance to all the pavement, runway and aprons included, filleted together. */
  paved: 0,
};

const FAR = 1e9;

/**
 * Work out the pavements around airside point (a, c), into `airfield`, with the taxiways `twyPad` wider. Returns the
 * signed distance to the aprons.
 */
function airside(a: number, c: number, twyPad: number): number {
  const half = TWY_HALF + twyPad;
  const m = half + FILLET;
  let twy = FAR;
  let line = FAR;
  // The nearest centreline of the path being looked at: its pieces join exactly, with no fillet to bulge out.
  let path = -1;
  let near = FAR;
  for (let i = 0; i < TAXIWAYS.length; i++) {
    const p = TAXIWAYS[i];
    if (a < p.lo - m || a > p.hi + m || c < p.clo - m || c > p.chi + m) continue;
    if (p.path !== path) {
      if (near < FAR) twy = twy === FAR ? near - half : smin(twy, near - half, FILLET);
      path = p.path;
      near = FAR;
    }
    const d = pieceDist(p, a, c);
    if (d < near) near = d;
    if (d < line) line = d;
  }
  if (near < FAR) twy = twy === FAR ? near - half : smin(twy, near - half, FILLET);
  const rwy = roundBox(a, c, (RWY_A0 + RWY_A1) / 2, RWY_C, (RWY_A1 - RWY_A0) / 2 + BLAST, RWY_HALF, 0);
  const apron = smin(smin(boxSd(a, c, APRON), boxSd(a, c, HANGAR_APRON), FILLET), boxSd(a, c, TOWER_APRON), 8);
  airfield.taxiway = twy;
  airfield.line = line;
  // No taxiway leaves the far side of the runway, so nothing is filleted there.
  airfield.paved = smin(c < RWY_C ? Math.min(rwy, twy) : smin(rwy, twy, FILLET), apron, FILLET);
  return apron;
}

/**
 * What the ground is at local point (a, c) of the site. Zoomed out, the runway and taxiways can be drawn `rwyPad` and
 * `twyPad` metres wider so they still show.
 */
export function groundLocal(a: number, c: number, rwyPad = 0, twyPad = 0): Ground {
  // The fence, its corners rounded off, with a gate where the access road goes out.
  const site = roundBox(a, c, AIRPORT_L / 2, AIRPORT_W / 2, AIRPORT_L / 2, AIRPORT_W / 2, FENCE_R);
  if (site > 0) return Ground.None;
  if (site > -1) return c >= AIRPORT_W - 2 && Math.abs(a - ROAD_A) < ROAD_HALF ? Ground.Road : Ground.Fence;
  if (Math.abs(c - RWY_C) < RWY_HALF + rwyPad && a >= RWY_A0 - BLAST - rwyPad && a < RWY_A1 + BLAST + rwyPad) return Ground.Runway;
  if (c < TERM_C1) {
    const apron = airside(a, c, twyPad);
    if (airfield.paved >= 0) return Ground.Grass;
    return apron < airfield.taxiway ? Ground.Apron : Ground.Taxiway;
  }
  // Landside: the kerb in front of the terminal, the loop road and its roundabout, the road in from the gate.
  const r = Math.hypot(a - ROUNDABOUT.a, c - ROUNDABOUT.c);
  if (r < ROUNDABOUT.island) return Ground.Grass;
  if (r < ROUNDABOUT.r) return Ground.Road;
  if (c >= ROUNDABOUT.c && Math.abs(a - ROAD_A) < ROAD_HALF) return Ground.Road;
  if (c < LOOP.c - LOOP.r && a >= LOOP.a0 && a < LOOP.a1) return Ground.Road;
  const d = loopDist(a, c);
  if (d < ROAD_HALF) return Ground.Road;
  const inside = c > LOOP.c - LOOP.r && c < LOOP.c + LOOP.r && (a >= LOOP.a0 && a < LOOP.a1 ? true : Math.hypot(a - (a < LOOP.a0 ? LOOP.a0 : LOOP.a1), c - LOOP.c) < LOOP.r);
  if (!inside || d <= ROAD_HALF + 4 || r <= ROUNDABOUT.r + 4) return Ground.Grass;
  const row = c - CAR_C0 - Math.floor((c - CAR_C0) / CAR_ROW) * CAR_ROW;
  if (row < 2 * CAR_BAYS + CAR_AISLE || a < LOOP.a0 || a >= LOOP.a1 || (a - LOOP.a0) % CAR_CROSS < CAR_CROSS_W) return Ground.CarPark;
  // The planted strip between rows, with its trees.
  const ta = a - Math.floor(a / TREE_STEP) * TREE_STEP - TREE_STEP / 2;
  return Math.hypot(ta, row - (2 * CAR_BAYS + CAR_AISLE + (CAR_ROW - 2 * CAR_BAYS - CAR_AISLE) / 2)) < 2.4 ? Ground.Tree : Ground.Grass;
}

/** What the ground is at world point (x, y), or None outside the airport. */
export function airportGround(x: number, y: number, seed: number): Ground {
  const s = airportSite(seed);
  if (!s || !inAirport(s, x, y)) return Ground.None;
  if (!inSite(s, x, y)) {
    const r = s.road;
    return r && x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1 ? Ground.Road : Ground.None;
  }
  const [a, c] = toLocal(s, x, y);
  return groundLocal(a, c);
}

/** Is the ground paved, for a car's wheels? */
export const pavedGround = (g: Ground): boolean => g !== Ground.None && g !== Ground.Grass && g !== Ground.Fence && g !== Ground.Tree;

// ---------------------------------------------------------------- parked aircraft

/** A kind of aircraft, seen from above, in metres. */
interface PlaneType {
  /** Length, wingspan, and the fuselage's half-width. */
  len: number;
  span: number;
  hw: number;
  /** The wing: where its leading edge meets the fuselage (a fraction of the length aft of the nose), its chord there and at the tip, and how far its leading edge sweeps back per metre out. */
  wing: number;
  root: number;
  tip: number;
  sweep: number;
  /** The tailplane: its span, its chord at the root, where its leading edge meets the fuselage, and its sweep. */
  tailSpan: number;
  tailRoot: number;
  tail: number;
  tailSweep: number;
  /** Engines: how far out along the wing, as a fraction of the half-span (0: mounted on the fuselage by the tail), their radius and length. */
  eng: number;
  engR: number;
  engLen: number;
  /** Propellers, this radius, on the front of each engine (0: jets). */
  prop: number;
}

export const PLANE_TYPES = {
  wide: { len: 64, span: 61, hw: 3.1, wing: 0.36, root: 13, tip: 3.5, sweep: 0.6, tailSpan: 21, tailRoot: 6, tail: 0.83, tailSweep: 0.65, eng: 0.33, engR: 1.7, engLen: 7.5, prop: 0 },
  narrow: { len: 38, span: 34, hw: 2, wing: 0.37, root: 7, tip: 2, sweep: 0.55, tailSpan: 12.5, tailRoot: 3.6, tail: 0.83, tailSweep: 0.65, eng: 0.34, engR: 1.1, engLen: 4.5, prop: 0 },
  prop: { len: 27, span: 27, hw: 1.4, wing: 0.4, root: 2.6, tip: 1.5, sweep: 0.03, tailSpan: 7.5, tailRoot: 1.8, tail: 0.86, tailSweep: 0.2, eng: 0.3, engR: 0.6, engLen: 4.5, prop: 1.9 },
  jet: { len: 20, span: 19, hw: 1.1, wing: 0.45, root: 3, tip: 1, sweep: 0.5, tailSpan: 6.5, tailRoot: 1.5, tail: 0.86, tailSweep: 0.6, eng: 0, engR: 0.6, engLen: 3.2, prop: 0 },
} as const satisfies Record<string, PlaneType>;
export type PlaneKind = keyof typeof PLANE_TYPES;

/** A parked aircraft, nose towards +c at (a, c), and which airline's colours it wears. */
export interface Plane {
  a: number;
  c: number;
  kind: PlaneKind;
  livery: number;
}

/** What part of an aircraft a point is on, seen from above. */
export const PlanePart = { None: 0, Body: 1, Wing: 2, Tail: 3, Engine: 4, Fin: 5, Prop: 6, Glass: 7 } as const;
export type PlanePart = (typeof PlanePart)[keyof typeof PlanePart];

/** How many airlines' colours there are to go round. */
export const LIVERIES = 7;
/** Where the nose of an airliner at a stand comes to, its nose wheel on the stop bar, and of a plane outside a hangar. */
const STAND_NOSE = STAND_STOP + 4;
const HANGAR_NOSE = HANGAR_C0 - 6;

let planesFor = NaN;
let standPlanes: (Plane | null)[] = [];
let hangarPlanes: (Plane | null)[] = [];

/** The aircraft parked at each stand, and outside each hangar (null where there's none), for this seed. */
function parkedPlanes(seed: number): void {
  if (planesFor === seed) return;
  planesFor = seed;
  standPlanes = [];
  hangarPlanes = [];
  for (let k = 0; k < STANDS; k++) {
    const h = hash2(k, 7_331, seed);
    if (h >= 0.7) {
      standPlanes.push(null);
      continue;
    }
    const kind: PlaneKind = h < 0.22 ? 'wide' : 'narrow';
    standPlanes.push({ a: STAND_A0 + k * STAND_STEP, c: STAND_NOSE, kind, livery: Math.floor(hash2(k, 7_332, seed) * LIVERIES) });
  }
  for (let a = HANGAR_A0, j = 0; a < HANGAR_A1; a += BLOCK, j++) {
    const h = hash2(j, 7_333, seed);
    // Business jets, turboprops, and now and then an airliner in for maintenance.
    const kind: PlaneKind = h < 0.25 ? 'jet' : h < 0.45 ? 'prop' : 'narrow';
    hangarPlanes.push(h < 0.6 ? { a: a + BLOCK / 2, c: HANGAR_NOSE, kind, livery: Math.floor(hash2(j, 7_334, seed) * LIVERIES) } : null);
  }
}

/** How wide the fuselage is either side of its centreline `u` metres aft of the nose, or −1 off its ends. */
function bodyHalf(t: PlaneType, u: number): number {
  if (u < 0 || u > t.len) return -1;
  const nose = 2.2 * t.hw;
  if (u < nose) {
    const x = 1 - u / nose;
    return t.hw * Math.sqrt(1 - x * x);
  }
  const cone = 0.76 * t.len;
  return u > cone ? t.hw * (1 - (0.75 * (u - cone)) / (t.len - cone)) : t.hw;
}

/** Is (u, v) on a swept, tapering surface with its leading edge meeting the fuselage at `le0`? */
function onSurface(t: PlaneType, u: number, av: number, le0: number, half: number, root: number, tip: number, sweep: number): boolean {
  if (av > half) return false;
  const out = Math.max(0, av - t.hw);
  const le = le0 + out * sweep;
  return u >= le && u <= le + root + ((tip - root) * av) / half;
}

/** What part of an aircraft of type `t` is `u` metres aft of its nose and `v` to one side. */
export function planePart(t: PlaneType, u: number, v: number): PlanePart {
  if (u < -0.5 || u > t.len) return PlanePart.None;
  const av = Math.abs(v);
  if (av > t.span / 2) return PlanePart.None;
  const L = t.len;
  const half = bodyHalf(t, u);
  if (av < half) {
    // The fin stands up from the tail, seen edge on; the cockpit's windscreen wraps round the nose.
    if (u > 0.8 * L && av < Math.max(0.25, t.hw * 0.14)) return PlanePart.Fin;
    if (u > 1.1 * t.hw && u < 1.6 * t.hw && av < half * 0.8) return PlanePart.Glass;
    return PlanePart.Body;
  }
  if (t.eng > 0) {
    const e = (t.eng * t.span) / 2;
    const le = t.wing * L + (e - t.hw) * t.sweep;
    const u0 = le - 0.6 * t.engLen;
    if (Math.abs(av - e) < t.engR && u >= u0 && u <= u0 + t.engLen) return PlanePart.Engine;
    if (t.prop > 0 && Math.abs(av - e) < t.prop && u >= u0 - 0.5 && u < u0) return PlanePart.Prop;
  } else {
    // Mounted on the fuselage either side of the tail.
    const u0 = 0.66 * L;
    if (Math.abs(av - t.hw - t.engR) < t.engR && u >= u0 && u <= u0 + t.engLen) return PlanePart.Engine;
  }
  if (onSurface(t, u, av, t.wing * L, t.span / 2, t.root, t.tip, t.sweep)) return PlanePart.Wing;
  if (onSurface(t, u, av, t.tail * L, t.tailSpan / 2, t.tailRoot, t.tailRoot * 0.45, t.tailSweep)) return PlanePart.Tail;
  return PlanePart.None;
}

/** The aircraft whose part `planeAt` last found. */
export const planeHit: { plane: Plane | null } = { plane: null };

/** What part of a parked aircraft local point (a, c) is on, if any; the aircraft goes in `planeHit`. */
export function planeAt(a: number, c: number, seed: number): PlanePart {
  let p: Plane | null = null;
  if (c <= STAND_NOSE + 0.5 && c > STAND_NOSE - PLANE_TYPES.wide.len - 0.5 && a >= TERM_A0 && a < TERM_A1) {
    parkedPlanes(seed);
    p = standPlanes[Math.max(0, Math.min(STANDS - 1, Math.round((a - STAND_A0) / STAND_STEP)))];
  } else if (c <= HANGAR_NOSE + 0.5 && c > HANGAR_NOSE - PLANE_TYPES.narrow.len - 0.5 && a >= HANGAR_A0 && a < HANGAR_A1) {
    parkedPlanes(seed);
    p = hangarPlanes[Math.floor((a - HANGAR_A0) / BLOCK)];
  }
  if (!p) return PlanePart.None;
  const part = planePart(PLANE_TYPES[p.kind], p.c - c, a - p.a);
  if (part) planeHit.plane = p;
  return part;
}

/** Is world point (x, y) somewhere solid on a parked aircraft: its fuselage or an engine, rather than under a wing? */
export function planeCover(x: number, y: number, seed: number): boolean {
  const s = airportSite(seed);
  if (!s || !inSite(s, x, y)) return false;
  const [a, c] = toLocal(s, x, y);
  const part = planeAt(a, c, seed);
  return part === PlanePart.Body || part === PlanePart.Fin || part === PlanePart.Glass || part === PlanePart.Engine;
}

/** World point (a, c) of the site, if it's clear of the aircraft parked there. */
function clearSpot(s: AirportSite, a: number, c: number): { x: number; y: number }[] {
  const [x, y] = toWorld(s, a, c, a + 1, c + 1);
  return planeCover(x + 0.5, y + 0.5, s.seed) ? [] : [{ x, y }];
}

/** Where a crew might be caught at the gates, in world coordinates: between the airliners at each pair of neighbouring stands. */
export function gateScenes(s: AirportSite): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let k = 0; k + 1 < STANDS; k++) out.push(...clearSpot(s, STAND_A0 + (k + 0.5) * STAND_STEP, STAND_STOP - 20));
  return out;
}

/** Where a crew might be caught round the hangars, in world coordinates: beside each one's door, clear of whatever's parked outside. */
export function hangarScenes(s: AirportSite): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let a = HANGAR_A0; a < HANGAR_A1; a += BLOCK) out.push(...clearSpot(s, a + BLOCK / 2 + 25, HANGAR_C0 - 22));
  return out;
}

let builtFor: AirportSite | null = null;
let built: AirportBuilding[] = [];

/** Every building of the airport, in world coordinates. Each lies inside one block. */
export function airportBuildings(s: AirportSite): AirportBuilding[] {
  if (s === builtFor) return built;
  const out: AirportBuilding[] = [];
  builtFor = s;
  built = out;
  const air = worldSide(s, 'c-');
  const land = worldSide(s, 'c+');
  const aw = worldSide(s, 'a-');
  const ae = worldSide(s, 'a+');
  // The terminal: a row of halls, one per block, opening into each other end to end.
  for (let a = TERM_A0; a < TERM_A1; a += BLOCK) {
    const [x0, y0, x1, y1] = toWorld(s, a, TERM_C0, a + BLOCK, TERM_C1);
    const b: AirportBuilding = { key: `term${(a - TERM_A0) / BLOCK}`, kind: 'terminal', x0, y0, x1, y1, height: 22, front: air, sides: [air, land], extra: [] };
    // More doors along the landside, onto the kerb, and through to the next hall along in the landside hall and the
    // airside gate lounge.
    for (const k of [18, 78]) b.extra.push(doorRun(s, b, 'c+', k, 3));
    if (a > TERM_A0) for (const k of [12, 55]) b.extra.push(doorRun(s, b, 'a-', k, 3));
    if (a + BLOCK < TERM_A1) for (const k of [12, 55]) b.extra.push(doorRun(s, b, 'a+', k, 3));
    out.push(b);
  }
  // Hangars on their own apron, big doors facing the taxiway.
  for (let a = HANGAR_A0; a < HANGAR_A1; a += BLOCK) {
    const [x0, y0, x1, y1] = toWorld(s, a + 12, HANGAR_C0, a + 88, HANGAR_C0 + 72);
    const b: AirportBuilding = { key: `hangar${(a - HANGAR_A0) / BLOCK}`, kind: 'hangar', x0, y0, x1, y1, height: 24, front: air, sides: [land, aw, ae], extra: [] };
    b.extra.push(doorRun(s, b, 'c-', 8, 60));
    out.push(b);
  }
  // The airport fire station, its engine bay facing the runway, and the control tower beside it.
  const [fx0, fy0, fx1, fy1] = toWorld(s, 1_106, 608, 1_146, 636);
  const fire: AirportBuilding = { key: 'fire', kind: 'hangar', x0: fx0, y0: fy0, x1: fx1, y1: fy1, height: 8, front: air, sides: [land], extra: [] };
  fire.extra.push(doorRun(s, fire, 'c-', 4, 30));
  out.push(fire);
  const [tx0, ty0, tx1, ty1] = toWorld(s, 1_160, 628, 1_176, 644);
  out.push({ key: 'tower', kind: 'control', x0: tx0, y0: ty0, x1: tx1, y1: ty1, height: 48, front: land, sides: [land, air], extra: [] });
  return out;
}

/**
 * A run of `n` door cells in the wall of `b` facing local direction `dir`, starting `from` metres along that wall
 * (counted from its low-a end for c walls, its low-c end for a walls).
 */
function doorRun(s: AirportSite, b: { x0: number; y0: number; x1: number; y1: number }, dir: 'c-' | 'c+' | 'a-' | 'a+', from: number, n: number): [number, number, number, number, number] {
  const side = worldSide(s, dir);
  // Along x for north/south walls, along y for east/west ones.
  const alongX = side === 0 || side === 2;
  const wx = side === 1 ? b.x1 - 1 : b.x0;
  const wy = side === 2 ? b.y1 - 1 : b.y0;
  const len = alongX ? b.x1 - b.x0 : b.y1 - b.y0;
  // `a` always grows with the world coordinate; `c` shrinks with it when the frame is flipped.
  const lowAtStart = dir === 'c-' || dir === 'c+' || !s.flip;
  const start = Math.max(1, Math.min(len - 1 - n, lowAtStart ? from : len - from - n));
  return alongX ? [wx + start, wy, 1, 0, n] : [wx, wy + start, 0, 1, n];
}
