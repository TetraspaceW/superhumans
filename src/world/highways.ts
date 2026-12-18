// Motorways as part of the city rather than lines painted over it. Each one runs in a corridor of its own: a dual
// carriageway with a central reservation, hard shoulders and crash barriers, then a planted verge out to a
// boundary fence. The blocks either side are laid out clear of the corridor (`curvedRoadMargin`), local streets
// either bridge it or stop at its fence, high streets and A-roads cross it at junctions with slip roads, and where
// a radial motorway meets the orbital there is a cloverleaf.
//
// Everything stays a pure function of (x, y, seed): the junctions are found once per seed by walking each
// motorway, and each sample works out how far across (`v`) and along (`u`) the motorways near it it is.

import { hash2 } from '../core/rng';
import { REGION_HALF } from '../core/scale';
import {
  BEACH_MARGIN, BLOCK, RIVER_HALF_WIDTH, Road, SEA_LEVEL, Zone, arterialDistX, arterialDistY, bigPark,
  classifyZoneAndDistrict, crossAlong, crossDistance, elevation, getSeedParams, isArterialEdgeX, isArterialEdgeY,
  radialAlong, radialDistance, ringAlong, ringDistance, riverValue, type RadialRoad, type RingDef,
} from './geography';

// ------------------------------------------------------------------ cross-section (metres from the centreline)

/** Half the central reservation, which has a concrete barrier down the middle. */
export const HW_MEDIAN = 1.5;
/** Outer edge of the nearside lane: three lanes each way. */
export const HW_LANES = 12.5;
/** Outer edge of the hard shoulder; the crash barrier is its last `HW_BARRIER` metres. */
export const HW_PAVED = 16;
export const HW_BARRIER = 0.6;
/** Outer face of the boundary fence. The fence is the last metre; the verge is everything between it and the barrier. */
export const HW_CORRIDOR = 29;
/** Half a slip road: one lane and its shoulders. */
export const RAMP_HW = 4;
/** How far along the motorway a slip road runs, from the road crossing over to where it joins the carriageway. */
const RAMP_LEN = 230;
/** How far out from the centreline slip roads meet the road crossing over. */
const RAMP_END = 48;
/** Offset of a slip road's centreline where it runs into the carriageway, just over the nearside lane edge. */
const RAMP_MERGE = HW_LANES + 1.5;
/** From a slip road's edge to the outer face of the fence round it. */
const RAMP_VERGE = 8;
/** Radius of the centreline of a cloverleaf loop. */
const LOOP_R = 52;
const LOOP_REACH = LOOP_R + RAMP_HW + RAMP_VERGE;
/** Radial motorways start at the outer edge of the inner ring road. */
const IR_STOP = 13;
/** Bridges cast their shadow this far south-east onto the carriageway below, the way buildings cast theirs. */
const DECK_SHADOW = 2;
/**
 * Outside the fence, in town, a service road runs alongside: a strip of grass, then the carriageway out to
 * `SERVICE_ROAD`, then a pavement out to `ROADSIDE` (metres outside the fence's outer face). The side streets the
 * motorway cuts off run into it, and the blocks either side are laid out to face it.
 */
export const SERVICE_GRASS = 1.5;
export const SERVICE_ROAD = 8.5;
export const ROADSIDE = 11;
/** Where a cloverleaf's service road ends: there's nothing of a cloverleaf further than this from a loop's centre. */
const LOOP_OUTER = LOOP_REACH + ROADSIDE;
/** How far across a motorway anything of it reaches, slip roads, their fences and the service roads included. */
const NEAR = RAMP_END + RAMP_HW + RAMP_VERGE + ROADSIDE + 2;
/** Half a high street, as `majorRoadAt` draws it. */
const ARTERIAL_HW = 11;
/** Half the inner ring road. */
const RING_HW = 13;
/** Half an A-road in town, and out in the country. */
const RADIAL_HW = 13;
const RADIAL_HW_RURAL = 6.5;
/** Half a cross-centre avenue. */
const CROSS_HW = 12;

/**
 * What part of a motorway corridor a point is on. `Foot` (a footbridge carrying a park path) and `Service` (the
 * service road outside the fence, and the strip of grass between, which is `Verge`) are decided in `city.ts`.
 */
export const Hw = { None: 0, Main: 1, Ramp: 2, Deck: 3, Foot: 4, Service: 5, Verge: 6, Fence: 7 } as const;
export type Hw = (typeof Hw)[keyof typeof Hw];
/** Carriageway, slip road, a bridge over, a footbridge or a service road: somewhere paved. */
export const hwPaved = (h: Hw): boolean => h >= Hw.Main && h <= Hw.Service;

// ------------------------------------------------------------------ the network

const Kind = { Bridge: 0, Diamond: 1 } as const;
/** What crosses at a junction: a north-south grid line, an east-west one, or an A-road. */
const Cross = { Vert: 0, Horiz: 1, ARoad: 2 } as const;

interface Junction {
  /** Along the motorway. */
  u: number;
  kind: number;
  cross: number;
  /** x of a north-south line, y of an east-west one, the A-road's index in `radials`. */
  at: number;
  /** Half the width of the road crossing over. */
  hw: number;
  road: Road;
  /** Where the crossing road runs in the motorway's frame: du = v * cot. */
  cot: number;
  /** Nothing of the junction reaches further than this along the motorway. */
  win: number;
  x: number;
  y: number;
}

interface Loop {
  x: number;
  y: number;
  /** The arc of the circle the loop doesn't use, the quarter facing the crossing: from `a` anticlockwise by `span`, or the rest. */
  a: number;
  span: number;
  inside: boolean;
}

interface Clover {
  x: number;
  y: number;
  reach: number;
  loops: Loop[];
  /** Line carried over the other on a bridge, and the one beneath it. */
  over: number;
  under: number;
  urban: boolean;
}

interface Line {
  ring: RingDef | null;
  rad: RadialRoad | null;
  /** Length of the orbital in u (which wraps round); Infinity for a radial. */
  len: number;
  /** Where a radial starts, at the inner ring road. */
  start: number;
  /** Period of the dashed lane lines: it divides the orbital's length, so there's no seam. */
  dash: number;
  /** Junctions by u; the orbital's are repeated a lap either side so nothing near u = 0 is missed. */
  ju: Float64Array;
  js: Junction[];
  win: number;
}

interface Net {
  seed: number;
  inner: RingDef;
  radials: RadialRoad[];
  lines: Line[];
  clovers: Clover[];
  junctions: Junction[];
}

let fu = 0;
let fv = 0;
let fslope = 0;

/** `ringSigned` without `Math.hypot`, which is slow: the motorways' geometry is all worked out here, so it needn't match. */
function ringOff(x: number, y: number, g: RingDef): number {
  const dx = x - g.cx;
  const dy = y - g.cy;
  const r = Math.sqrt(dx * dx + dy * dy);
  if (r < 1) return -g.r0;
  const ux = dx / r;
  const uy = dy / r;
  const c2 = 2 * ux * ux - 1;
  const s2 = 2 * ux * uy;
  const c3 = ux * (4 * ux * ux - 3);
  const s3 = uy * (3 - 4 * uy * uy);
  return r - (g.r0 + g.a1 * c2 + g.b1 * s2 + g.a2 * c3 + g.b2 * s3 + g.a3 * ux + g.b3 * uy);
}

/** Where (x, y) is across and along a radial road, if it's within `reach` of where the road could be. */
function radialFrame(rad: RadialRoad, x: number, y: number, inner: RingDef, reach: number, stop: number): boolean {
  const along = x * rad.c + y * rad.s;
  if (along < rad.startAlong) return false;
  const across = -x * rad.s + y * rad.c;
  if (Math.abs(across) > rad.maxAcross + reach) return false;
  const irOff = ringOff(x, y, inner);
  if (irOff < stop) return false;
  const f = irOff < 2_500 ? Math.max(0, irOff) / 2_500 : 1;
  const sf = f * f * (3 - 2 * f);
  const p1 = along / rad.w1 + rad.p1;
  const p2 = along / rad.w2 + rad.p2;
  const curve = sf * (rad.a1 * Math.sin(p1) + rad.a2 * Math.sin(p2));
  const slope = sf * ((rad.a1 / rad.w1) * Math.cos(p1) + (rad.a2 / rad.w2) * Math.cos(p2));
  fv = (across - curve) / Math.sqrt(1 + slope * slope);
  fu = along;
  fslope = slope;
  return true;
}

/** Where (x, y) is across (`fv`, outward or leftward positive) and along (`fu`) motorway `L`, if within `reach` of it. */
function frame(L: Line, x: number, y: number, inner: RingDef, reach: number): boolean {
  const g = L.ring;
  if (!g) return radialFrame(L.rad!, x, y, inner, reach, IR_STOP);
  const dx = x - g.cx;
  const dy = y - g.cy;
  const r2 = dx * dx + dy * dy;
  const lo = g.r0 - g.maxDev - reach;
  const hi = g.r0 + g.maxDev + reach;
  if ((lo > 0 && r2 < lo * lo) || r2 > hi * hi || r2 < 1) return false;
  const r = Math.sqrt(r2);
  const ux = dx / r;
  const uy = dy / r;
  const c2 = 2 * ux * ux - 1;
  const s2 = 2 * ux * uy;
  const c3 = ux * (4 * ux * ux - 3);
  const s3 = uy * (3 - 4 * uy * uy);
  const t = g.r0 + g.a1 * c2 + g.b1 * s2 + g.a2 * c3 + g.b2 * s3 + g.a3 * ux + g.b3 * uy;
  const dt = 2 * (g.b1 * c2 - g.a1 * s2) + 3 * (g.b2 * c3 - g.a2 * s3) + g.b3 * ux - g.a3 * uy;
  // The radial offset, foreshortened to the distance across the road where the ring runs at a slant to its radius.
  fv = ((r - t) * t) / Math.sqrt(t * t + dt * dt);
  if (fv > reach || fv < -reach) return false;
  const th = Math.atan2(dy, dx);
  fu = (th < 0 ? th + 2 * Math.PI : th) * g.r0;
  return true;
}

/** The point at `q` along motorway `L` (u = q). */
function pointAt(L: Line, q: number, inner: RingDef, out: { x: number; y: number }): void {
  const g = L.ring;
  if (g) {
    const th = q / g.r0;
    const ux = Math.cos(th);
    const uy = Math.sin(th);
    const c2 = 2 * ux * ux - 1;
    const s2 = 2 * ux * uy;
    const c3 = ux * (4 * ux * ux - 3);
    const s3 = uy * (3 - 4 * uy * uy);
    const t = g.r0 + g.a1 * c2 + g.b1 * s2 + g.a2 * c3 + g.b2 * s3 + g.a3 * ux + g.b3 * uy;
    out.x = g.cx + t * ux;
    out.y = g.cy + t * uy;
    return;
  }
  const rad = L.rad!;
  const wave = rad.a1 * Math.sin(q / rad.w1 + rad.p1) + rad.a2 * Math.sin(q / rad.w2 + rad.p2);
  let across = 0;
  for (let i = 0; i < 4; i++) {
    const irOff = ringOff(q * rad.c - across * rad.s, q * rad.s + across * rad.c, inner);
    const f = irOff < 2_500 ? Math.max(0, irOff) / 2_500 : 1;
    const next = f * f * (3 - 2 * f) * wave;
    if (next === across) break;
    across = next;
  }
  out.x = q * rad.c - across * rad.s;
  out.y = q * rad.s + across * rad.c;
}

const TAU = Math.PI * 2;
const wrapAngle = (a: number): number => ((a % TAU) + TAU) % TAU;

function lowerBound(a: Float64Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}

/** Land a junction can stand on: above the beach and well clear of rivers. */
function dryAt(x: number, y: number, seed: number): boolean {
  return elevation(x, y, seed) >= SEA_LEVEL + BEACH_MARGIN + 0.002 && riverValue(x, y, seed, 1) >= RIVER_HALF_WIDTH + 0.004;
}

interface Cand {
  u: number;
  x: number;
  y: number;
  cross: number;
  at: number;
  hw: number;
  road: Road;
  cot: number;
  sin: number;
  /** 0: A-road, 1: high street, 2: street. */
  rank: number;
  tx: number;
  ty: number;
  nx: number;
  ny: number;
}

function makeLine(ring: RingDef | null, rad: RadialRoad | null): Line {
  const len = ring ? TAU * ring.r0 : Infinity;
  return { ring, rad, len, start: 0, dash: ring ? len / Math.round(len / 9) : 9, ju: new Float64Array(0), js: [], win: 0 };
}

let cached: Net | null = null;
/** Networks already built, a few dozen seeds' worth: a campaign looks at one city after another and back again. */
const nets = new Map<number, Net>();

function net(seed: number): Net {
  if (cached && cached.seed === seed) return cached;
  const old = nets.get(seed);
  if (old) return (cached = old);
  const p = getSeedParams(seed);
  const inner = p.innerRing;
  const lines: Line[] = [makeLine(p.outerRing, null)];
  const radialLine: number[] = p.radials.map((r) => (r.highway ? lines.push(makeLine(null, r)) - 1 : -1));
  const cands: Cand[][] = lines.map(() => []);
  const clovers: Clover[] = [];
  /** Where on each line the cloverleaves are. */
  const cloverU: number[][] = lines.map(() => []);
  const pt = { x: 0, y: 0 };
  const zoneAt = (x: number, y: number) => classifyZoneAndDistrict(x, y, seed).zone;
  const blockZones = new Map<number, Zone>();
  const blockZoneAt = (bx: number, by: number): Zone => {
    const key = (bx + 32_768) * 65_536 + (by + 32_768);
    let z = blockZones.get(key);
    if (z === undefined) blockZones.set(key, (z = zoneAt(bx * BLOCK + 50, by * BLOCK + 50)));
    return z;
  };

  /** The motorway's positive normal at (x, y), which way along it is (tx, ty). */
  const normalOf = (L: Line, x: number, y: number, tx: number, ty: number): [number, number] => {
    const left = frame(L, x - 3 * ty, y + 3 * tx, inner, 50) ? fv > 0 : !(frame(L, x + 3 * ty, y - 3 * tx, inner, 50) && fv > 0);
    return left ? [-ty, tx] : [ty, -tx];
  };

  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    const step = 10;
    let q = 0;
    let q1 = L.len;
    if (L.rad) {
      // From the outer edge of the inner ring road out past the edge of the region.
      q = L.rad.startAlong;
      for (; q < 30_000; q += 5) {
        pointAt(L, q, inner, pt);
        if (ringOff(pt.x, pt.y, inner) >= IR_STOP + 0.5) break;
      }
      L.start = q;
      q1 = Infinity;
    }
    pointAt(L, q, inner, pt);
    let px = pt.x;
    let py = pt.y;
    let pq = q;
    const aroadPrev: number[] = p.radials.map(() => NaN);
    if (L.ring) {
      for (let j = 0; j < p.radials.length; j++) {
        aroadPrev[j] = radialFrame(p.radials[j], px, py, inner, 0, p.radials[j].highway ? IR_STOP : -10) ? fv : NaN;
      }
    }
    while (true) {
      const cq = Math.min(pq + step, q1);
      if (L.ring && cq >= q1) pointAt(L, 0, inner, pt);
      else pointAt(L, cq, inner, pt);
      const cx = pt.x;
      const cy = pt.y;
      const segLen = Math.sqrt((cx - px) ** 2 + (cy - py) ** 2) || 1;
      const tx = (cx - px) / segLen;
      const ty = (cy - py) / segLen;
      const inRegion = Math.max(Math.abs(cx), Math.abs(cy)) < REGION_HALF;
      if (inRegion) {
        // Grid lines: every block edge is a street; some are high streets.
        for (let axis = 0; axis < 2; axis++) {
          const a0 = axis === 0 ? px : py;
          const a1 = axis === 0 ? cx : cy;
          const kA = Math.floor(a0 / BLOCK);
          const kB = Math.floor(a1 / BLOCK);
          if (kA === kB) continue;
          const k = Math.max(kA, kB);
          const at = k * BLOCK;
          const f = (at - a0) / (a1 - a0);
          const x = px + f * (cx - px);
          const y = py + f * (cy - py);
          const other = axis === 0 ? Math.floor(y / BLOCK) : Math.floor(x / BLOCK);
          const [b0x, b0y, b1x, b1y] = axis === 0 ? [k - 1, other, k, other] : [other, k - 1, other, k];
          const artery = axis === 0 ? isArterialEdgeX(k, seed) : isArterialEdgeY(k, seed);
          // A street crossing at a slant, or one the dice say stops at the fence, is never bridged: see below.
          if (!artery && ((axis === 0 ? Math.abs(tx) : Math.abs(ty)) < 0.6 || hash2(Math.round(x), Math.round(y), seed + 211) > 0.75)) continue;
          const z0 = blockZoneAt(b0x, b0y);
          const z1 = blockZoneAt(b1x, b1y);
          if (z0 === Zone.Rural && z1 === Zone.Rural) continue;
          let hw = ARTERIAL_HW;
          if (!artery) {
            // A street only runs between two built-up blocks, and not across a park.
            if (z0 === Zone.Rural || z1 === Zone.Rural) continue;
            if (bigPark(b0x * BLOCK + 50, b0y * BLOCK + 50, seed) || bigPark(b1x * BLOCK + 50, b1y * BLOCK + 50, seed)) continue;
            hw = z0 === Zone.Core || z1 === Zone.Core ? 6 : 4.5;
          }
          const [nx, ny] = normalOf(L, x, y, tx, ty);
          const dirT = axis === 0 ? ty : tx;
          const dirN = axis === 0 ? ny : nx;
          cands[li].push({
            u: pq + f * (cq - pq), x, y, cross: axis === 0 ? Cross.Vert : Cross.Horiz, at, hw,
            road: artery ? Road.Arterial : Road.Street, cot: dirT / dirN, sin: Math.abs(dirN), rank: artery ? 1 : 2, tx, ty, nx, ny,
          });
        }
        // Where the orbital crosses the radials: A-roads at a junction, motorways at a cloverleaf.
        if (L.ring) {
          for (let j = 0; j < p.radials.length; j++) {
            const rad = p.radials[j];
            const ok = radialFrame(rad, cx, cy, inner, 0, rad.highway ? IR_STOP : -10);
            const cur = ok ? fv : NaN;
            const slope = fslope;
            const prev = aroadPrev[j];
            aroadPrev[j] = cur;
            if (!(prev === prev && cur === cur) || (prev < 0) === (cur < 0)) continue;
            const f = prev / (prev - cur);
            const x = px + f * (cx - px);
            const y = py + f * (cy - py);
            const u = pq + f * (cq - pq);
            const dl = Math.hypot(1, slope);
            const dx = (rad.c - rad.s * slope) / dl;
            const dy = (rad.s + rad.c * slope) / dl;
            const [nx, ny] = normalOf(L, x, y, tx, ty);
            if (!rad.highway) {
              const rural = zoneAt(x, y) === Zone.Rural;
              const dirN = dx * nx + dy * ny;
              cands[li].push({
                u, x, y, cross: Cross.ARoad, at: j, hw: rural ? RADIAL_HW_RURAL : RADIAL_HW, road: Road.Arterial,
                cot: (dx * tx + dy * ty) / dirN, sin: Math.abs(dirN), rank: 0, tx, ty, nx, ny,
              });
              continue;
            }
            const ri = radialLine[j];
            radialFrame(rad, x, y, inner, 0, IR_STOP);
            const ru = fu;
            cloverU[li].push(u);
            cloverU[ri].push(ru);
            const R = lines[ri];
            const rn = normalOf(R, x, y, dx, dy);
            const clover = makeClover(x, y, tx, ty, nx, ny, rn[0], rn[1], ri, li, seed);
            if (clover) {
              clover.urban = zoneAt(x, y) !== Zone.Rural;
              clovers.push(clover);
            }
          }
        }
      }
      if (cq >= q1 || (L.rad && Math.max(Math.abs(cx), Math.abs(cy)) > REGION_HALF + 2_000)) break;
      px = cx;
      py = cy;
      pq = cq;
    }
  }

  // Which crossings get slip roads, which a plain bridge, and which streets just stop at the fence.
  const junctions: Junction[] = [];
  for (let li = 0; li < lines.length; li++) {
    const L = lines[li];
    const list = cands[li].sort((a, b) => a.u - b.u);
    const span = (a: number, b: number) => {
      const d = Math.abs(a - b);
      return L.ring ? Math.min(d, L.len - d) : d;
    };
    const nearClover = (u: number, gap: number) => cloverU[li].some((cu) => span(cu, u) < gap);
    const majors = list.filter((c) => c.rank < 2);
    const chosen: Cand[] = [];
    for (const rank of [0, 1]) {
      for (const c of majors) {
        if (c.rank !== rank || c.sin < 0.6 || nearClover(c.u, 700) || (L.rad && c.u < L.start + RAMP_LEN + 100)) continue;
        if (chosen.some((d) => span(d.u, c.u) < (rank === 0 ? 900 : 1_600))) continue;
        // Nothing else crossing where the slip roads run, and dry land under them.
        if (majors.some((d) => d !== c && span(d.u, c.u) < RAMP_LEN * 1.25)) continue;
        let dry = true;
        for (const a of [-RAMP_LEN, -RAMP_LEN / 2, 0, RAMP_LEN / 2, RAMP_LEN]) {
          for (const b of [-RAMP_END, 0, RAMP_END]) {
            if (!dryAt(c.x + a * c.tx + b * c.nx, c.y + a * c.ty + b * c.ny, seed)) dry = false;
          }
        }
        if (dry) chosen.push(c);
      }
    }
    const out: Junction[] = [];
    const add = (c: Cand, kind: number) => {
      const sin = Math.max(0.12, c.sin);
      const win = kind === Kind.Diamond
        ? RAMP_LEN + Math.abs(c.cot) * (RAMP_END + RAMP_HW + RAMP_VERGE + ROADSIDE) + 30
        : (HW_CORRIDOR + ROADSIDE + c.hw + DECK_SHADOW + 4) / sin;
      out.push({ u: c.u, kind, cross: c.cross, at: c.at, hw: c.hw, road: c.road, cot: c.cot, win, x: c.x, y: c.y });
    };
    for (const c of majors) add(c, chosen.includes(c) ? Kind.Diamond : Kind.Bridge);
    // Local streets bridge the motorway now and then, clear of the slip roads; the rest stop at its fence.
    const taken = out.map((j) => j.u);
    for (const c of list) {
      if (c.rank < 2 || c.sin < 0.6 || nearClover(c.u, 320)) continue;
      if (out.some((j) => j.kind === Kind.Diamond && span(j.u, c.u) < j.win + 20)) continue;
      if (taken.some((u) => span(u, c.u) < 260)) continue;
      if (!dryAt(c.x, c.y, seed)) continue;
      taken.push(c.u);
      add(c, Kind.Bridge);
    }
    out.sort((a, b) => a.u - b.u);
    junctions.push(...out);
    L.win = out.reduce((m, j) => Math.max(m, j.win), 0);
    const entries: { u: number; j: Junction }[] = out.map((j) => ({ u: j.u, j }));
    if (L.ring) {
      for (const j of out) {
        if (j.u < L.win) entries.push({ u: j.u + L.len, j });
        if (j.u > L.len - L.win) entries.push({ u: j.u - L.len, j });
      }
    }
    entries.sort((a, b) => a.u - b.u);
    L.ju = Float64Array.from(entries, (e) => e.u);
    L.js = entries.map((e) => e.j);
  }

  cached = { seed, inner, radials: p.radials, lines, clovers, junctions };
  if (nets.size >= 48) nets.delete(nets.keys().next().value!);
  nets.set(seed, cached);
  return cached;
}

/** A cloverleaf where motorway `over` (with normal (mx, my)) crosses `under` (heading (tx, ty), normal (nx, ny)) at (x, y). */
function makeClover(
  x: number, y: number, tx: number, ty: number, nx: number, ny: number,
  mx: number, my: number, over: number, under: number, seed: number,
): Clover | null {
  const tn = tx * mx + ty * my;
  if (Math.abs(tn) < 0.5) return null;
  const nn = nx * mx + ny * my;
  const D = RAMP_MERGE + LOOP_R;
  const loops: Loop[] = [];
  let reach = 0;
  for (const sg of [1, -1]) {
    for (const dl of [1, -1]) {
      // A circle touching the nearside lane edge of both carriageways, in this quarter of the crossing.
      const b = sg * D;
      const a = (dl * D - b * nn) / tn;
      const lx = x + a * tx + b * nx;
      const ly = y + a * ty + b * ny;
      const t1x = lx - sg * LOOP_R * nx;
      const t1y = ly - sg * LOOP_R * ny;
      const t2x = lx - dl * LOOP_R * mx;
      const t2y = ly - dl * LOOP_R * my;
      for (const [qx, qy] of [[lx, ly], [t1x, t1y], [t2x, t2y]]) if (!dryAt(qx, qy, seed)) return null;
      const a1 = Math.atan2(t1y - ly, t1x - lx);
      const span = wrapAngle(Math.atan2(t2y - ly, t2x - lx) - a1);
      const toward = wrapAngle(Math.atan2(y - ly, x - lx) - a1);
      loops.push({ x: lx, y: ly, a: a1, span, inside: toward < span });
      reach = Math.max(reach, Math.hypot(lx - x, ly - y) + LOOP_OUTER);
    }
  }
  if (!dryAt(x, y, seed)) return null;
  return { x, y, reach, loops, over, under, urban: false };
}

// ------------------------------------------------------------------ sampling

/** Everything the last `highwayAt` or `corridorMargin` found out about where it looked. Read it straight after. */
export const hw = {
  part: Hw.None as Hw,
  /** Across (signed) and along the motorway whose carriageway this is, and its lane dash period. */
  v: 0,
  u: 0,
  dash: 9,
  /** On a slip road or loop, and how far inside its edge. */
  ramp: false,
  rampIn: 0,
  /** Distance outside the carriageways and slip roads (negative on them). */
  pave: Infinity,
  /** Distance inside the outer face of the corridor's fence (negative outside it). */
  fence: -Infinity,
  /** Along the motorway whose fence that is, for the dashes down a service road; NaN round a cloverleaf. */
  fu: NaN,
  /** The road a bridge carries over the motorway, and how far inside its edge. */
  deckRoad: Road.None as Road,
  deckIn: 0,
  /** How far inside the nearest road crossing the motorway hereabouts (negative outside it, -Infinity if none). */
  bandNear: -Infinity,
  /** In the shadow of a bridge. */
  shadow: false,
};

/** How far inside the road crossing at `J` (x, y) is, negative outside it. */
function bandIn(N: Net, J: Junction, x: number, y: number): number {
  if (J.cross === Cross.Vert) return J.hw - Math.abs(x - J.at);
  if (J.cross === Cross.Horiz) return J.hw - Math.abs(y - J.at);
  return J.hw - radialDistance(x, y, N.radials[J.at], N.inner);
}

let rd = 0;
let rh = 0;

/** The slip road of diamond `J` in the quarter (du, v) is in: its edge distance `rd` and the corridor's half-width `rh` there. */
function rampAt(J: Junction, du: number, v: number): boolean {
  const sg = v >= 0 ? 1 : -1;
  const dl = du - v * J.cot >= 0 ? 1 : -1;
  const t = ((du - sg * RAMP_END * J.cot) * dl) / RAMP_LEN;
  if (t < 0 || t > 1) return false;
  const S = t * t * (3 - 2 * t);
  const m = RAMP_END - (RAMP_END - RAMP_MERGE) * S;
  const k = ((RAMP_END - RAMP_MERGE) * 6 * t * (1 - t)) / RAMP_LEN;
  rd = Math.abs(Math.abs(v) - m) / Math.sqrt(1 + k * k) - RAMP_HW;
  rh = m + RAMP_HW + RAMP_VERGE;
  return true;
}

function probe(x: number, y: number, seed: number, s: number, reach: number): Hw {
  const N = net(seed);
  const pad = s > 1 ? s * 0.6 : 0;
  const detail = s <= 6;
  const ramps = s <= 24;
  let pave = Infinity;
  let fence = -Infinity;
  let fenceU = NaN;
  let line = -1;
  let onMain = false;
  let onRamp = false;
  let rampIn = 0;
  let deck = false;
  let deckIn = 0;
  let deckRoad: Road = Road.None;
  let approach = false;
  let shadow = false;
  let bandNear = -Infinity;
  hw.v = 0;
  hw.u = 0;
  for (let li = 0; li < N.lines.length; li++) {
    const L = N.lines[li];
    if (!frame(L, x, y, N.inner, reach)) continue;
    const u = fu;
    const v = fv;
    const av = Math.abs(v);
    if (av > reach) continue;
    const dMain = av - HW_PAVED;
    let half = HW_CORRIDOR;
    let dRamp = Infinity;
    let i0 = 0;
    let i1 = 0;
    if (ramps && L.ju.length) {
      i0 = lowerBound(L.ju, u - L.win);
      i1 = i0;
      while (i1 < L.ju.length && L.ju[i1] <= u + L.win) i1++;
      for (let i = i0; i < i1; i++) {
        const J = L.js[i];
        const du = u - L.ju[i];
        if (J.kind !== Kind.Diamond || Math.abs(du) > J.win || !rampAt(J, du, v)) continue;
        if (rd < dRamp) dRamp = rd;
        if (rh > half) half = rh;
      }
    }
    // The roads crossing the motorway hereabouts, out to the service roads, which meet them on the level.
    if (detail && av < half + ROADSIDE) {
      for (let i = i0; i < i1; i++) {
        const J = L.js[i];
        const du = u - L.ju[i];
        if (Math.abs(du) > J.win) continue;
        const inside = bandIn(N, J, x, y);
        if (inside > bandNear) bandNear = inside;
        if (inside > 0) {
          if (av < HW_CORRIDOR + 0.5) {
            deck = true;
            deckIn = inside;
            deckRoad = J.road;
          } else {
            approach = true;
          }
        }
        if (!shadow && av < HW_PAVED + RAMP_HW && bandIn(N, J, x - DECK_SHADOW, y - DECK_SHADOW) > 0) shadow = true;
      }
    }
    const dP = dMain < dRamp ? dMain : dRamp;
    if (dP < pave) pave = dP;
    if (half - av > fence) {
      fence = half - av;
      fenceU = u;
    }
    // Where two motorways are both paved, the radial is the one on the bridge.
    if (dP < pad && (line < 0 || li > line)) {
      line = li;
      hw.v = v;
      hw.u = u;
      hw.dash = L.dash;
      onMain = dMain < pad;
      onRamp = dRamp < pad;
      rampIn = -dRamp;
    }
  }
  // Out where the slip roads aren't drawn, nothing of a cloverleaf is.
  for (let ci = 0; ramps && ci < N.clovers.length; ci++) {
    const C = N.clovers[ci];
    const cx = x - C.x;
    const cy = y - C.y;
    const r = C.reach + pad + reach;
    if (cx * cx + cy * cy > r * r) continue;
    let inDisc = false;
    let nearDisc = false;
    for (let k = 0; k < C.loops.length; k++) {
      const lp = C.loops[k];
      const d = Math.sqrt((x - lp.x) ** 2 + (y - lp.y) ** 2);
      if (LOOP_REACH - d > fence) {
        fence = LOOP_REACH - d;
        fenceU = NaN;
      }
      if (d < LOOP_OUTER + pad) nearDisc = true;
      if (d >= LOOP_REACH + pad) continue;
      inDisc = true;
      if (!ramps) continue;
      const g = wrapAngle(Math.atan2(y - lp.y, x - lp.x) - lp.a);
      if (lp.inside ? g < lp.span : g > lp.span) continue;
      const dL = Math.abs(d - LOOP_R) - RAMP_HW;
      if (dL < pave) pave = dL;
      if (dL < pad) {
        if (line < 0) {
          line = N.lines.length + ci;
          onMain = false;
        }
        onRamp = true;
        rampIn = Math.max(rampIn, -dL);
      }
    }
    if (!detail) continue;
    // High streets carry on over the loops, and across the service road round them; local streets stop at it.
    if (nearDisc && C.urban) {
      const ax = arterialDistX(x, seed);
      const ay = arterialDistY(y, seed);
      const a = ARTERIAL_HW - (ax < ay ? ax : ay);
      if (a > bandNear) bandNear = a;
      if (inDisc && a > 0 && line < 0 && !deck) {
        deck = true;
        deckIn = a;
        deckRoad = Road.Arterial;
      }
    }
    // The bridge carrying one motorway over the other shades the carriageway beneath.
    if (line === C.under && !shadow && cx * cx + cy * cy < 90 * 90) {
      if (frame(N.lines[C.over], x - DECK_SHADOW, y - DECK_SHADOW, N.inner, 30) && Math.abs(fv) < HW_PAVED) shadow = true;
    }
  }
  hw.pave = pave;
  hw.fence = fence;
  hw.fu = fenceU;
  hw.ramp = onRamp;
  hw.rampIn = rampIn;
  hw.deckRoad = deckRoad;
  hw.deckIn = deckIn;
  hw.shadow = shadow;
  hw.bandNear = bandNear;
  let part: Hw = Hw.None;
  if (deck) part = Hw.Deck;
  else if (approach) part = Hw.None;
  else if (line >= 0) part = onMain ? Hw.Main : Hw.Ramp;
  else if (!detail) part = Hw.None;
  else if (fence > 1) part = Hw.Verge;
  else if (fence > 0) part = Hw.Fence;
  hw.part = part;
  return part;
}

/**
 * What part of a motorway corridor (x, y) is on, sampled `s` metres at a time. Out from s > 6 there's only the
 * carriageway (thickened to stay visible) and, to s = 24, the slip roads. Details go in `hw`.
 */
export function highwayAt(x: number, y: number, seed: number, s = 1): Hw {
  return probe(x, y, seed, s, s <= 6 ? NEAR : HW_PAVED + s * 0.6 + 1);
}

/** How far (x, y) is outside every motorway corridor's fence: negative inside one, Infinity far from them all. */
export function corridorMargin(x: number, y: number, seed: number): number {
  probe(x, y, seed, 1, 300);
  return -hw.fence;
}

/** Every bridge and junction on the motorways, for tests and tools: where it is and what crosses. */
export function motorwayJunctions(seed: number): { x: number; y: number; slips: boolean; road: Road }[] {
  return net(seed).junctions.map((j) => ({ x: j.x, y: j.y, slips: j.kind === Kind.Diamond, road: j.road }));
}

/** Is there a junction with slip roads within `r` metres of (x, y)? */
export function nearSlipRoad(x: number, y: number, seed: number, r: number): boolean {
  const js = net(seed).junctions;
  for (let i = 0; i < js.length; i++) {
    const j = js[i];
    if (j.kind === Kind.Diamond && (j.x - x) ** 2 + (j.y - y) ** 2 < r * r) return true;
  }
  return false;
}

/** Where each radial motorway meets the orbital at a cloverleaf. */
export function motorwayCloverleaves(seed: number): { x: number; y: number }[] {
  return net(seed).clovers.map((c) => ({ x: c.x, y: c.y }));
}

// ------------------------------------------------------------------ all the curved roads

/**
 * How far (metres) (x, y) is from the edge of the nearest curved road: outside a motorway corridor's fence (in town,
 * outside the pavement of the service road beyond it), or off an A-road, the inner ring road or a cross-centre
 * avenue. Negative on one. `motorways = false` leaves them out.
 */
export function curvedRoadMargin(x: number, y: number, zone: Zone, seed: number, motorways = true): number {
  const p = getSeedParams(seed);
  let best = motorways ? corridorMargin(x, y, seed) - (zone === Zone.Rural ? 0 : ROADSIDE) : Infinity;
  const ir = ringDistance(x, y, p.innerRing) - RING_HW;
  if (ir < best) best = ir;
  for (let i = 0; i < p.radials.length; i++) {
    const rad = p.radials[i];
    if (rad.highway) continue;
    const d = radialDistance(x, y, rad, p.innerRing) - (zone === Zone.Rural ? RADIAL_HW_RURAL : RADIAL_HW);
    if (d < best) best = d;
  }
  if (zone !== Zone.Rural) {
    for (let i = 0; i < p.crosses.length; i++) {
      const d = crossDistance(x, y, p.crosses[i], p.innerRing) - CROSS_HW;
      if (d < best) best = d;
    }
  }
  return best;
}

let lastMajorSeed = 1234;

/** The major roads other than motorways: A-roads, the inner ring road, the cross-centre avenues and the high streets. */
export function otherRoadAt(x: number, y: number, zone: Zone, s: number, seed: number, skipCurved = false): Road {
  const p = getSeedParams(seed);
  const pad = s * 0.55;
  if (!skipCurved) {
    if (s <= 170) {
      const hw = zone === Zone.Rural ? RADIAL_HW_RURAL : RADIAL_HW;
      for (let i = 0; i < p.radials.length; i++) {
        const rad = p.radials[i];
        if (!rad.highway && radialDistance(x, y, rad, p.innerRing) < hw + pad) return Road.Arterial;
      }
    }
    if (s <= 140) {
      if (ringDistance(x, y, p.innerRing) < RING_HW + pad) return Road.Arterial;
      if (zone !== Zone.Rural) {
        for (let i = 0; i < p.crosses.length; i++) {
          if (crossDistance(x, y, p.crosses[i], p.innerRing) < CROSS_HW + pad) return Road.Arterial;
        }
      }
    }
  }
  // Irregular local High Streets (aligned to block edges, bridging rivers & traversing parks cleanly).
  if (zone !== Zone.Rural && s <= 90 && (arterialDistX(x, seed) < ARTERIAL_HW + pad || arterialDistY(y, seed) < ARTERIAL_HW + pad)) {
    return Road.Arterial;
  }
  return Road.None;
}

/**
 * The major road at (x, y), sampled `s` metres at a time: a motorway's carriageway or slip roads (or whatever bridges
 * it), else `otherRoadAt`. Callers that already proved a block is far from curved roads can pass `skipCurved`.
 */
export function majorRoadAt(
  x: number, y: number, zone: Zone, s: number, seed = lastMajorSeed, skipCurved = false,
): Road {
  lastMajorSeed = seed;
  if (!skipCurved) {
    const h = highwayAt(x, y, seed, s);
    if (h === Hw.Main || h === Hw.Ramp) return Road.Highway;
    if (h === Hw.Deck) return hw.deckRoad;
  }
  return otherRoadAt(x, y, zone, s, seed, skipCurved);
}

// ------------------------------------------------------------------ lane markings on the other major roads

/** How far past the edge of another major road `arterialLaneAt` looks for one: as far as its junction markings go. */
export const JUNCTION_REACH = 4;

/** Where `arterialLaneAt` found a point to be on the major road it's on. */
export const arterialLane = {
  /** Metres from the middle of the road. */
  across: 0,
  /** Metres along it, for dashing lines. */
  along: 0,
  /** Half the road's width. */
  half: 0,
  /** How long a dash and the gap after it are. */
  dash: 10,
  /** How far past the edge of the nearest other major road, if that's within `JUNCTION_REACH`; else Infinity. */
  gap: Infinity,
};

let laneIn = 0;
let laneNext = 0;

/** Weighs a road `d` metres from (x, y) that's `half` wide each side as the one (x, y) is on. */
function laneCandidate(d: number, half: number, along: number, dash: number): void {
  const m = half - d;
  if (m > laneIn) {
    laneNext = laneIn;
    laneIn = m;
    arterialLane.across = d;
    arterialLane.along = along;
    arterialLane.half = half;
    arterialLane.dash = dash;
  } else if (m > laneNext) {
    laneNext = m;
  }
}

/**
 * Is (x, y) on a major road other than a motorway? If so, `arterialLane` holds where across and along it (x, y) is,
 * and how near it is to another one. The high streets, the inner ring road, the A-roads and the cross-centre avenues
 * all count, so where two meet, each one's markings can stop short of the junction. `curved = false` leaves out all
 * but the high streets, for a block well clear of the rest.
 */
export function arterialLaneAt(x: number, y: number, zone: Zone, seed: number, curved = true): boolean {
  const reach = -JUNCTION_REACH;
  laneIn = reach;
  laneNext = reach;
  if (zone !== Zone.Rural) {
    const ax = arterialDistX(x, seed);
    if (ax < ARTERIAL_HW + JUNCTION_REACH) laneCandidate(ax, ARTERIAL_HW, y, 10);
    const ay = arterialDistY(y, seed);
    if (ay < ARTERIAL_HW + JUNCTION_REACH) laneCandidate(ay, ARTERIAL_HW, x, 10);
  }
  if (curved) {
    const p = getSeedParams(seed);
    const ir = p.innerRing;
    const dr = ringDistance(x, y, ir);
    if (dr < RING_HW + JUNCTION_REACH) {
      const len = TAU * ir.r0;
      laneCandidate(dr, RING_HW, ringAlong(x, y, ir), len / Math.round(len / 10));
    }
    const rhw = zone === Zone.Rural ? RADIAL_HW_RURAL : RADIAL_HW;
    for (let i = 0; i < p.radials.length; i++) {
      const rad = p.radials[i];
      if (rad.highway) continue;
      const d = radialDistance(x, y, rad, ir);
      if (d < rhw + JUNCTION_REACH) laneCandidate(d, rhw, radialAlong(x, y, rad, ir), 10);
    }
    if (zone !== Zone.Rural) {
      for (let i = 0; i < p.crosses.length; i++) {
        const cr = p.crosses[i];
        const d = crossDistance(x, y, cr, ir);
        if (d < CROSS_HW + JUNCTION_REACH) laneCandidate(d, CROSS_HW, crossAlong(x, y, cr), 10);
      }
    }
  }
  arterialLane.gap = laneNext > reach ? -laneNext : Infinity;
  return laneIn > 0;
}

/**
 * How far (x, y) is past the edge of the nearest major road other than a motorway, for the junction markings on a
 * street running into one. `curved = false` leaves out all but the high streets, for a block well clear of the rest.
 */
export function majorRoadGap(x: number, y: number, zone: Zone, seed: number, curved = true): number {
  let gap = curved ? curvedRoadMargin(x, y, zone, seed, false) : Infinity;
  if (zone !== Zone.Rural) {
    const g = Math.min(arterialDistX(x, seed), arterialDistY(y, seed)) - ARTERIAL_HW;
    if (g < gap) gap = g;
  }
  return gap;
}
