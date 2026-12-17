// Macro geography of the metropolitan region, as pure functions of (x, y, seed).
// Draws an organic, polycentric metropolis with a meandering river and tributaries,
// inner and outer orbital ring roads, gently curving radial trunk routes, irregular
// local high streets, organic parks and commons, and irregular hedged countryside.

import { hash2, makeRng } from '../core/rng';
import { fbm, fbmSlope } from './noise';

export const SEA_LEVEL = 0.43;
export const RING_ROAD = 14_000;
export const BLOCK = 100;

export const Zone = { Rural: 0, Suburb: 1, Core: 2 } as const;
export type Zone = (typeof Zone)[keyof typeof Zone];

export const Road = { None: 0, Street: 1, Arterial: 2, Highway: 3 } as const;
export type Road = (typeof Road)[keyof typeof Road];

export const District = {
  Financial: 0,
  Historic: 1,
  Terrace: 2,
  Industrial: 3,
  InnerSuburb: 4,
  OuterSuburb: 5,
  Rural: 6,
} as const;
export type District = (typeof District)[keyof typeof District];

export const RIVER_HALF_WIDTH = 0.0045;
/** Outside the core, land this close above sea level is beach. */
export const BEACH_MARGIN = 0.004;
/** Highways cross rivers cleanly and stop at the sea shoreline (no dead-end piers into open water). */
export const HIGHWAY_BRIDGE_MIN = SEA_LEVEL;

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

// ------------------------------------------------------------------ rivers

const RIVER_NORM = 16_000;
const MAIN_WL = 26_000;
const MAIN_OCT = 6;
const MAIN_AMP = 10_500;
const ESTUARY_EXTRA = 0.0018;
const ESTUARY_SPAN = 45_000;
const TRIB_WL = 18_000;
const TRIB_OCT = 5;
const TRIB_AMP = 6_000;
const TRIB1_SCALE = 0.56;
const TRIB2_SCALE = 0.5;
const riverMinWl = (s: number) => Math.max(200, 2 * s);

interface Tributary {
  c: number;
  s: number;
  off: number;
  scale: number;
  seedOff: number;
  yBias: number;
}

interface RingDef {
  cx: number;
  cy: number;
  r0: number;
  maxDev: number;
  a1: number;
  b1: number;
  a2: number;
  b2: number;
  a3: number;
  b3: number;
}

export interface RadialRoad {
  c: number;
  s: number;
  a1: number;
  p1: number;
  a2: number;
  p2: number;
  w1: number;
  w2: number;
  startAlong: number;
  maxAcross: number;
  highway: boolean;
}

export interface CrossRoad {
  c: number;
  s: number;
  off: number;
  a1: number;
  p1: number;
  maxAlong: number;
}

interface TownNode {
  x: number;
  y: number;
  r: number;
  boost: number;
}

interface ParkDef {
  x: number;
  y: number;
  rx: number;
  ry: number;
  c: number;
  s: number;
  coreOnly: boolean;
}

/** Range of block indices covered by the O(1) arterial edge tables. */
const ART_HALF = 600;
const ART_LEN = ART_HALF * 2 + 1;

export interface SeedParams {
  seed: number;
  // River & tributaries
  rc: number;
  rs: number;
  rOff: number;
  tribPos: Tributary;
  tribNeg: Tributary;
  // Orbital rings & curved radial/cross trunk roads
  outerRing: RingDef;
  innerRing: RingDef;
  radials: RadialRoad[];
  crosses: CrossRoad[];
  // Irregular block-aligned local high streets (arterials)
  artEdgeX: Uint8Array;
  artEdgeY: Uint8Array;
  artNearX: Int16Array;
  artNearY: Int16Array;
  // Polycentric town centres, secondary business cluster, and organic parks
  nodes: TownNode[];
  secCluster: { x: number; y: number; r: number };
  parks: ParkDef[];
}

let cachedParams: SeedParams | null = null;

function buildArterialTable(rng: ReturnType<typeof makeRng>): { edge: Uint8Array; near: Int16Array } {
  const edge = new Uint8Array(ART_LEN);
  const near = new Int16Array(ART_LEN);
  // Place irregular arterial edges every 9..14 blocks outward from near 0.
  const first = rng.int(-4, 4);
  edge[first + ART_HALF] = 1;
  for (let b = first + rng.int(9, 14); b <= ART_HALF; b += rng.int(9, 14)) edge[b + ART_HALF] = 1;
  for (let b = first - rng.int(9, 14); b >= -ART_HALF; b -= rng.int(9, 14)) edge[b + ART_HALF] = 1;
  // Precompute nearest arterial block-edge index for every block index in [-ART_HALF, ART_HALF].
  let prev = -9999;
  for (let i = 0; i < ART_LEN; i++) {
    if (edge[i]) prev = i - ART_HALF;
    near[i] = prev;
  }
  let next = 9999;
  for (let i = ART_LEN - 1; i >= 0; i--) {
    if (edge[i]) next = i - ART_HALF;
    const b = i - ART_HALF;
    if (next - b < b - near[i]) near[i] = next;
  }
  return { edge, near };
}

export function getSeedParams(seed: number): SeedParams {
  if (cachedParams && cachedParams.seed === seed) return cachedParams;
  const rng = makeRng((seed ^ 0x51a7b3c9) >>> 0);

  // Main river at any seeded angle, sweeping near the historic centre.
  const ra = (rng.next() - 0.5) * Math.PI * 2;
  const rc = Math.cos(ra);
  const rs = Math.sin(ra);
  const rOff = (rng.next() - 0.5) * 3_400;

  const ta1 = ra + (0.85 + rng.next() * 0.65);
  const ta2 = ra - (0.85 + rng.next() * 0.65);
  const tribPos: Tributary = {
    c: Math.cos(ta1),
    s: Math.sin(ta1),
    off: (rng.next() - 0.5) * 14_000,
    scale: TRIB1_SCALE,
    seedOff: 137,
    yBias: -2_000,
  };
  const tribNeg: Tributary = {
    c: Math.cos(ta2),
    s: Math.sin(ta2),
    off: (rng.next() - 0.5) * 14_000,
    scale: TRIB2_SCALE,
    seedOff: 173,
    yBias: 3_000,
  };

  // Organic outer orbital beltway (M25 / Périphérique style).
  const outerRing: RingDef = {
    cx: (rng.next() - 0.5) * 1_800,
    cy: (rng.next() - 0.5) * 1_800,
    r0: RING_ROAD + (rng.next() - 0.5) * 1_400,
    maxDev: 2_600,
    a1: (rng.next() - 0.5) * 1_900,
    b1: (rng.next() - 0.5) * 1_900,
    a2: (rng.next() - 0.5) * 1_200,
    b2: (rng.next() - 0.5) * 1_200,
    a3: (rng.next() - 0.5) * 800,
    b3: (rng.next() - 0.5) * 800,
  };

  // Organic inner ring encircling the dense historic centre.
  const innerRing: RingDef = {
    cx: (rng.next() - 0.5) * 700,
    cy: (rng.next() - 0.5) * 700,
    r0: 3_500 + rng.next() * 700,
    maxDev: 650,
    a1: (rng.next() - 0.5) * 420,
    b1: (rng.next() - 0.5) * 420,
    a2: (rng.next() - 0.5) * 260,
    b2: (rng.next() - 0.5) * 260,
    a3: 0,
    b3: 0,
  };

  // 6–7 gently meandering radial trunk roads fanning outward from the inner ring.
  const nRadials = rng.int(6, 7);
  const baseAngle = rng.next() * Math.PI * 2;
  const radials: RadialRoad[] = [];
  for (let i = 0; i < nRadials; i++) {
    const theta = baseAngle + (i * Math.PI * 2) / nRadials + (rng.next() - 0.5) * 0.34;
    const a1 = (rng.next() - 0.5) * 3_400;
    const a2 = (rng.next() - 0.5) * 1_400;
    radials.push({
      c: Math.cos(theta),
      s: Math.sin(theta),
      a1,
      p1: rng.next() * Math.PI * 2,
      a2,
      p2: rng.next() * Math.PI * 2,
      w1: 8_200 + rng.next() * 4_000,
      w2: 3_600 + rng.next() * 2_000,
      startAlong: innerRing.r0 - innerRing.maxDev - 100,
      maxAcross: Math.abs(a1) + Math.abs(a2) + 80,
      highway: i % 2 === 0,
    });
  }

  // Two gentle cross-centre avenues inside the inner ring.
  const crossAngle = baseAngle + 0.4 + rng.next() * 0.6;
  const crosses: CrossRoad[] = [0, 1].map((k) => {
    const th = crossAngle + k * (Math.PI * 0.5 + (rng.next() - 0.5) * 0.25);
    return {
      c: Math.cos(th),
      s: Math.sin(th),
      off: (rng.next() - 0.5) * 650,
      a1: (rng.next() - 0.5) * 420,
      p1: rng.next() * Math.PI * 2,
      maxAlong: innerRing.r0 + 650,
    };
  });

  const tx = buildArterialTable(rng);
  const ty = buildArterialTable(rng);

  // Secondary commercial/high-rise cluster (e.g. docklands / business district) downstream along the river.
  const secDist = 5_000 + rng.next() * 2_200;
  const secSide = (rng.chance(0.5) ? 1 : -1) * (400 + rng.next() * 800);
  const secCluster = {
    x: rc * secDist - rs * (rOff + secSide),
    y: rs * secDist + rc * (rOff + secSide),
    r: 850 + rng.next() * 350,
  };

  // Polycentric suburban town centres ("villages" absorbed into the metropolis), biased near radial corridors.
  const nodes: TownNode[] = [];
  for (let i = 0; i < 9; i++) {
    const rad = radials[i % radials.length];
    const dist = 7_500 + rng.next() * 9_500;
    const jitter = (rng.next() - 0.5) * 2_400;
    const curve = rad.a1 * Math.sin(dist / rad.w1 + rad.p1) + rad.a2 * Math.sin(dist / rad.w2 + rad.p2);
    nodes.push({
      x: rad.c * dist - rad.s * (curve + jitter),
      y: rad.s * dist + rad.c * (curve + jitter),
      r: 700 + rng.next() * 450,
      boost: 0.26 + rng.next() * 0.16,
    });
  }

  // Seeded organic large parks & commons (some in inner city, some in inner/outer suburbs).
  const parks: ParkDef[] = [];
  for (let i = 0; i < 7; i++) {
    const inner = i < 3;
    const ang = (i * 2.399963 + rng.next() * 0.8) % (Math.PI * 2);
    const dist = inner ? 1_800 + rng.next() * 4_800 : 6_500 + rng.next() * 9_500;
    const rot = rng.next() * Math.PI;
    parks.push({
      x: Math.cos(ang) * dist,
      y: Math.sin(ang) * dist,
      rx: (inner ? 380 : 480) + rng.next() * (inner ? 420 : 520),
      ry: (inner ? 240 : 320) + rng.next() * (inner ? 260 : 380),
      c: Math.cos(rot),
      s: Math.sin(rot),
      coreOnly: inner,
    });
  }

  cachedParams = {
    seed,
    rc,
    rs,
    rOff,
    tribPos,
    tribNeg,
    outerRing,
    innerRing,
    radials,
    crosses,
    artEdgeX: tx.edge,
    artEdgeY: ty.edge,
    artNearX: tx.near,
    artNearY: ty.near,
    nodes,
    secCluster,
    parks,
  };
  return cachedParams;
}

function evalTributary(x: number, y: number, seed: number, minWl: number, t: Tributary): number {
  const u = x * t.c + y * t.s;
  const v = -x * t.s + y * t.c;
  const meander = TRIB_AMP * (fbm(u, t.yBias, seed + t.seedOff, TRIB_WL, minWl, TRIB_OCT) - 0.5);
  return Math.abs(v - t.off - meander) / (RIVER_NORM * t.scale);
}

export function riverValue(x: number, y: number, seed: number, s: number): number {
  const p = getSeedParams(seed);
  const minWl = riverMinWl(s);
  const u = x * p.rc + y * p.rs;
  const v = -x * p.rs + y * p.rc;
  const meander = MAIN_AMP * (fbm(u, 1_000, seed + 99, MAIN_WL, minWl, MAIN_OCT) - 0.5);
  const signed = (v - p.rOff - meander) / RIVER_NORM;
  const tEst = u <= -15_000 ? 0 : u >= 30_000 ? 1 : (u + 15_000) / ESTUARY_SPAN;
  const halfExtra = ESTUARY_EXTRA * tEst;
  const mainAbs = Math.abs(signed);
  const dMain = mainAbs > halfExtra ? mainAbs - halfExtra : 0;
  // Each tributary flows only on its own bank of the main river, meeting it cleanly at the confluence.
  const dTrib = evalTributary(x, y, seed, minWl, signed >= 0 ? p.tribPos : p.tribNeg);
  return dMain < dTrib ? dMain : dTrib;
}

/** Bound on how much riverValue(…, s) can change per metre of |Δx| + |Δy|. */
export function riverSlope(s: number): number {
  const minWl = riverMinWl(s);
  const main = (1 + MAIN_AMP * fbmSlope(MAIN_WL, minWl, MAIN_OCT)) / RIVER_NORM + ESTUARY_EXTRA / ESTUARY_SPAN;
  const trib = (1 + TRIB_AMP * fbmSlope(TRIB_WL, minWl, TRIB_OCT)) / (RIVER_NORM * TRIB2_SCALE);
  return main + trib;
}

// ------------------------------------------------------------------ roads

/** Signed radial offset `r - ringTarget(angle)` (negative inside the ring, positive outside). */
function ringSigned(x: number, y: number, ring: RingDef): number {
  const dx = x - ring.cx;
  const dy = y - ring.cy;
  const r = Math.hypot(dx, dy);
  if (r < 1) return -ring.r0;
  const ux = dx / r;
  const uy = dy / r;
  const c2 = 2 * ux * ux - 1;
  const s2 = 2 * ux * uy;
  const c3 = ux * (4 * ux * ux - 3);
  const s3 = uy * (3 - 4 * uy * uy);
  const target = ring.r0 + ring.a1 * c2 + ring.b1 * s2 + ring.a2 * c3 + ring.b2 * s3 + ring.a3 * ux + ring.b3 * uy;
  return r - target;
}

function ringDistance(x: number, y: number, ring: RingDef): number {
  const dx = x - ring.cx;
  const dy = y - ring.cy;
  const r2 = dx * dx + dy * dy;
  const lo = ring.r0 - ring.maxDev;
  const hi = ring.r0 + ring.maxDev;
  if ((lo > 0 && r2 < lo * lo) || r2 > hi * hi) return Infinity;
  return Math.abs(ringSigned(x, y, ring));
}

function radialDistance(x: number, y: number, rad: RadialRoad, innerRing: RingDef): number {
  const along = x * rad.c + y * rad.s;
  if (along < rad.startAlong) return Infinity;
  const across = -x * rad.s + y * rad.c;
  if (Math.abs(across) > rad.maxAcross) return Infinity;
  // Stop cleanly at the exact inner ring boundary (no inward stubs or outward gaps).
  const irOff = ringSigned(x, y, innerRing);
  if (irOff < -10) return Infinity;
  const fade = irOff < 2_500 ? Math.max(0, irOff) / 2_500 : 1;
  const sFade = fade * fade * (3 - 2 * fade);
  const phase1 = along / rad.w1 + rad.p1;
  const phase2 = along / rad.w2 + rad.p2;
  const curve = sFade * (rad.a1 * Math.sin(phase1) + rad.a2 * Math.sin(phase2));
  const slope = sFade * ((rad.a1 / rad.w1) * Math.cos(phase1) + (rad.a2 / rad.w2) * Math.cos(phase2));
  return Math.abs(across - curve) / Math.sqrt(1 + slope * slope);
}

function crossDistance(x: number, y: number, cr: CrossRoad, innerRing: RingDef): number {
  const along = x * cr.c + y * cr.s;
  if (Math.abs(along) > cr.maxAlong) return Infinity;
  const across = -x * cr.s + y * cr.c;
  if (Math.abs(across - cr.off) > 520) return Infinity;
  // Stay strictly inside the inner ring (no sticking-out whiskers).
  if (ringSigned(x, y, innerRing) > 10) return Infinity;
  const phase = along / 2_600 + cr.p1;
  const curve = cr.off + cr.a1 * Math.sin(phase);
  const slope = (cr.a1 / 2_600) * Math.cos(phase);
  return Math.abs(across - curve) / Math.sqrt(1 + slope * slope);
}

/** Is block boundary `bx` (i.e. coordinate `x = bx * BLOCK`) an irregular local high street? */
export function isArterialEdgeX(bx: number, seed: number): boolean {
  const p = getSeedParams(seed);
  const i = bx + ART_HALF;
  return i >= 0 && i < ART_LEN ? p.artEdgeX[i] !== 0 : ((bx % 11) + 11) % 11 === 0;
}

/** Is block boundary `by` (i.e. coordinate `y = by * BLOCK`) an irregular local high street? */
export function isArterialEdgeY(by: number, seed: number): boolean {
  const p = getSeedParams(seed);
  const i = by + ART_HALF;
  return i >= 0 && i < ART_LEN ? p.artEdgeY[i] !== 0 : ((by % 11) + 11) % 11 === 0;
}

/** Distance in metres from `x` to the nearest local high street vertical line. */
export function arterialDistX(x: number, seed: number): number {
  const p = getSeedParams(seed);
  const b = Math.round(x / BLOCK);
  const i = b + ART_HALF;
  if (i >= 0 && i < ART_LEN) return Math.abs(x - p.artNearX[i] * BLOCK);
  const m = ((x % 1_100) + 1_100) % 1_100;
  return m < 1_100 - m ? m : 1_100 - m;
}

/** Distance in metres from `y` to the nearest local high street horizontal line. */
export function arterialDistY(y: number, seed: number): number {
  const p = getSeedParams(seed);
  const b = Math.round(y / BLOCK);
  const i = b + ART_HALF;
  if (i >= 0 && i < ART_LEN) return Math.abs(y - p.artNearY[i] * BLOCK);
  const m = ((y % 1_100) + 1_100) % 1_100;
  return m < 1_100 - m ? m : 1_100 - m;
}

/** Shortest clearance margin (metres) from `(x, y)` to any curved highway/ring/radial road edge. Negative if on road. */
export function curvedRoadMargin(x: number, y: number, zone: Zone, seed: number): number {
  const p = getSeedParams(seed);
  let best = ringDistance(x, y, p.outerRing) - 22;
  const ir = ringDistance(x, y, p.innerRing) - 13;
  if (ir < best) best = ir;
  for (let i = 0; i < p.radials.length; i++) {
    const rad = p.radials[i];
    const hw = rad.highway ? 20 : zone === Zone.Rural ? 6.5 : 13;
    const d = radialDistance(x, y, rad, p.innerRing) - hw;
    if (d < best) best = d;
  }
  if (zone !== Zone.Rural) {
    for (let i = 0; i < p.crosses.length; i++) {
      const d = crossDistance(x, y, p.crosses[i], p.innerRing) - 12;
      if (d < best) best = d;
    }
  }
  return best;
}

let lastMajorSeed = 1234;

/**
 * Major roads only: organic orbital rings, radial trunk roads, and local high streets.
 * Callers that already proved a block is far from curved roads or cached `bigPark` can pass
 * `skipCurved` / `inBigPark` to avoid redundant checks per sample.
 */
export function majorRoadAt(
  x: number, y: number, zone: Zone, s: number, seed = lastMajorSeed, skipCurved = false,
): Road {
  lastMajorSeed = seed;
  const p = getSeedParams(seed);
  const pad = s * 0.55;
  if (!skipCurved) {
    // Outer orbital motorway (M25 style).
    if (ringDistance(x, y, p.outerRing) < 22 + pad * 1.15) return Road.Highway;
    // Radial trunk roads (motorways & major A-roads).
    let arterial = false;
    for (let i = 0; i < p.radials.length; i++) {
      const rad = p.radials[i];
      if (rad.highway) {
        if (radialDistance(x, y, rad, p.innerRing) < 20 + pad * 1.1) return Road.Highway;
      } else if (s <= 170) {
        const hw = zone === Zone.Rural ? 6.5 : 13;
        if (radialDistance(x, y, rad, p.innerRing) < hw + pad) arterial = true;
      }
    }
    if (arterial) return Road.Arterial;
    // Inner ring road & cross-centre avenues.
    if (s <= 140) {
      if (ringDistance(x, y, p.innerRing) < 13 + pad) return Road.Arterial;
      if (zone !== Zone.Rural) {
        for (let i = 0; i < p.crosses.length; i++) {
          if (crossDistance(x, y, p.crosses[i], p.innerRing) < 12 + pad) return Road.Arterial;
        }
      }
    }
  }
  // Irregular local High Streets (aligned to block edges, bridging rivers & traversing parks cleanly).
  if (zone !== Zone.Rural && s <= 90 && (arterialDistX(x, seed) < 11 + pad || arterialDistY(y, seed) < 11 + pad)) {
    return Road.Arterial;
  }
  return Road.None;
}

// ------------------------------------------------------------------ parks, zones & districts

/** Organic multi-block parks & commons (royal parks, heaths, and riverside greenbelts). */
export function bigPark(x: number, y: number, seed: number): boolean {
  const bx = Math.floor(x / BLOCK);
  const by = Math.floor(y / BLOCK);
  const cx = bx * BLOCK + 50;
  const cy = by * BLOCK + 50;
  const p = getSeedParams(seed);
  const warp = (fbm(cx, cy, seed + 41, 1_400, 250, 3) - 0.5) * 0.45;
  for (let i = 0; i < p.parks.length; i++) {
    const pk = p.parks[i];
    const dx = cx - pk.x;
    const dy = cy - pk.y;
    const u = (dx * pk.c + dy * pk.s) / pk.rx;
    const v = (-dx * pk.s + dy * pk.c) / pk.ry;
    if (u * u + v * v < 1 + warp) return true;
  }
  // Scattered organic mid-sized parks & riverside greenbelt stretches.
  if (fbm(cx, cy, seed + 42, 2_200, 250, 3) > 0.725) return true;
  if (riverValue(cx, cy, seed, 1) < RIVER_HALF_WIDTH + 0.0075 && fbm(cx, cy, seed + 43, 1_800, 250, 3) > 0.57) return true;
  return false;
}

/** Continuous urban density field used to classify zones and districts. */
export function urbanDensity(x: number, y: number, seed: number): number {
  const p = getSeedParams(seed);
  const r2 = x * x + y * y;
  let d = Math.exp(-r2 / (2 * 14_800 * 14_800)) + 1.05 * (fbm(x, y, seed + 5, 13_500, 550, 5) - 0.5);
  // Polycentric suburban town centres create local density hubs.
  for (let i = 0; i < p.nodes.length; i++) {
    const n = p.nodes[i];
    const dx = x - n.x;
    const dy = y - n.y;
    const nr2 = dx * dx + dy * dy;
    const lim = n.r * 2.2;
    if (nr2 < lim * lim) d += n.boost * Math.exp(-nr2 / (2 * n.r * n.r));
  }
  return d;
}

export function classifyZoneAndDistrict(cx: number, cy: number, seed: number): { zone: Zone; district: District } {
  const d = urbanDensity(cx, cy, seed);
  if (d <= 0.21) return { zone: Zone.Rural, district: District.Rural };
  const p = getSeedParams(seed);
  if (d <= 0.62) {
    // Check if inside a polycentric suburban town centre (dense terraced/high-street hub).
    for (let i = 0; i < p.nodes.length; i++) {
      const n = p.nodes[i];
      const dx = cx - n.x;
      const dy = cy - n.y;
      if (dx * dx + dy * dy < n.r * n.r * 0.45) return { zone: Zone.Suburb, district: District.Terrace };
    }
    return { zone: Zone.Suburb, district: d > 0.42 ? District.InnerSuburb : District.OuterSuburb };
  }
  // Inside Core: Financial (historic core + secondary cluster), Industrial (wharves/corridors), Historic, or Terrace.
  const r = Math.hypot(cx, cy);
  const sdx = cx - p.secCluster.x;
  const sdy = cy - p.secCluster.y;
  if (sdx * sdx + sdy * sdy < p.secCluster.r * p.secCluster.r) return { zone: Zone.Core, district: District.Financial };
  const finEdge = 2_400 + 1_400 * (fbm(cx, cy, seed + 102, 3_600, 350, 3) - 0.5);
  if (r < finEdge) return { zone: Zone.Core, district: District.Financial };
  const ind = fbm(cx, cy, seed + 101, 4_800, 350, 3);
  const nearRiver = riverValue(cx, cy, seed, 1) < RIVER_HALF_WIDTH + 0.025;
  const downstream = cx * p.rc + cy * p.rs > 1_200;
  if ((r > 2_600 && nearRiver && downstream && ind > 0.45) || (r > 3_200 && ind > 0.62)) {
    return { zone: Zone.Core, district: District.Industrial };
  }
  const histEdge = 5_800 + 2_000 * (fbm(cx, cy, seed + 103, 4_200, 400, 3) - 0.5);
  if (r < histEdge) return { zone: Zone.Core, district: District.Historic };
  return { zone: Zone.Core, district: District.Terrace };
}

// ------------------------------------------------------------------ irregular rural fields

/** Base countryside field size (metres). Macro-blocks of 2*FIELD are subdivided irregularly. */
export const FIELD = 400;
/** Half the width of a hedgerow. */
export const HEDGEROW = 2.5;
const MACRO = FIELD * 2;

/**
 * Irregular rectangular English-style patchwork fields inside 800 m macro-squares.
 * Preserves 800 m (2*FIELD) boundaries and many 400 m (FIELD) boundaries while adding
 * varied pastures, long strips, and merged meadows so countryside never looks like a chessboard.
 */
export function fieldInfo(x: number, y: number, seed = 1234): { id: number; edge: number } {
  const mx = Math.floor(x / MACRO);
  const my = Math.floor(y / MACRO);
  const lx = x - mx * MACRO;
  const ly = y - my * MACRO;
  const h = hash2(mx, my, seed + 29);
  const h2 = hash2(mx, my, seed + 30);

  let x0 = 0;
  let x1 = MACRO;
  let y0 = 0;
  let y1 = MACRO;
  let sub = 0;

  if (h < 0.35) {
    // 400 m X split + jittered Y split (different on each half!).
    if (lx < FIELD) {
      x1 = FIELD;
      const ys = 220 + Math.floor(h2 * 360);
      if (ly < ys) { y1 = ys; sub = 0; } else { y0 = ys; sub = 1; }
    } else {
      x0 = FIELD;
      const ys = 200 + Math.floor(hash2(mx, my, seed + 34) * 400);
      if (ly < ys) { y1 = ys; sub = 2; } else { y0 = ys; sub = 3; }
    }
  } else if (h < 0.65) {
    // 400 m Y split + jittered X split (different on each half!).
    if (ly < FIELD) {
      y1 = FIELD;
      const xs = 220 + Math.floor(h2 * 360);
      if (lx < xs) { x1 = xs; sub = 4; } else { x0 = xs; sub = 5; }
    } else {
      y0 = FIELD;
      const xs = 200 + Math.floor(hash2(mx, my, seed + 34) * 400);
      if (lx < xs) { x1 = xs; sub = 6; } else { x0 = xs; sub = 7; }
    }
  } else if (h < 0.85) {
    // Classic 400 m quadrants, with one or two subdivided into narrow strips.
    const qx = lx < FIELD ? 0 : 1;
    const qy = ly < FIELD ? 0 : 1;
    x0 = qx * FIELD;
    x1 = x0 + FIELD;
    y0 = qy * FIELD;
    y1 = y0 + FIELD;
    sub = 8 + qx * 2 + qy;
    const qh = hash2(mx * 2 + qx, my * 2 + qy, seed + 35);
    if (qh < 0.45) {
      const sp = 160 + Math.floor(qh * 200);
      if (qh < 0.22) {
        if (lx - x0 < sp) x1 = x0 + sp;
        else { x0 += sp; sub += 4; }
      } else {
        if (ly - y0 < sp) y1 = y0 + sp;
        else { y0 += sp; sub += 4; }
      }
    }
  } else {
    // Larger merged pasture / arable field (800×400 or 400×800).
    if (h2 < 0.5) {
      if (ly < FIELD) { y1 = FIELD; sub = 16; } else { y0 = FIELD; sub = 17; }
    } else {
      if (lx < FIELD) { x1 = FIELD; sub = 18; } else { x0 = FIELD; sub = 19; }
    }
  }

  const edge = Math.min(lx - x0, x1 - lx, ly - y0, y1 - ly);
  const id = Math.imul(mx * 31 + sub, 73856093) ^ Math.imul(my, 19349663);
  return { id, edge };
}

/** How far (x, y) is from the nearest edge of the field it's in. */
export function fieldEdge(x: number, y: number, seed = 1234): number {
  return fieldInfo(x, y, seed).edge;
}
