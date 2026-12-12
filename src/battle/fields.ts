// Shakers change the ground. A Shake still hits everything in its square, but
// it leaves terrain behind, and the element decides what: water floods the
// streets, mountain throws up crags, earth splits open, fire keeps burning.
// Weather (fire, storms, gales, glare) passes after a few turns. Changes to the
// ground itself last the rest of the fight and, like rubble, stay in the city
// until it has been cleared. Like a building, a field is a pure function of a
// few numbers, so the renderer draws exactly the cells the rules collide with.
//
// Positions here are cell coordinates: cell (x, y) covers [x, x + 1) × [y, y + 1).

import type { Element } from '../core/elements';
import { hash2 } from '../core/rng';
import { cheb } from '../core/scale';
import type { P, Team } from './types';

export type FieldKind = 'glare' | 'marsh' | 'fire' | 'storm' | 'gale' | 'flood' | 'crags' | 'rift';

export interface Field {
  kind: FieldKind;
  element: Element;
  /** Centre cell. The field lies inside the Shake's square: cells within Chebyshev distance r. */
  x: number;
  y: number;
  r: number;
  rating: number;
  seed: number;
  /** Battle turn at whose start passing weather ends; absent for lasting changes to the ground. */
  until?: number;
  /** Weather that has passed. A fire leaves scorched ground behind; the rest leave nothing. */
  ended?: boolean;
  /** How far the city has cleared it: 0 fresh, 1 gone. Crags thin out as they're broken up. */
  fade?: number;
  /** The side whose Shaker raised it, so whoever it hurts later is on their account. */
  by?: Team;
}

export interface FieldInfo {
  name: string;
  /** Log lines for when it appears and when it passes. */
  rises: string;
  passes?: string;
  /** Movement a walker spends per step inside (Movers fly and pay nothing extra). */
  walk: number;
  /** Aquatic powers (水/澤, Movers) move through it freely. */
  wade?: boolean;
  /** Metres of it you can see through. */
  sight?: number;
  /** Shots can't be fired through it. */
  deflects?: boolean;
  /** Share of a Shake hit dealt to anyone who starts their turn inside. */
  hazard?: number;
  /** Chance the hazard also costs them their action. */
  stun?: number;
  /** Anyone who starts their turn inside is flung outward. */
  blows?: boolean;
  /** Nobody inside can hide or dodge. */
  exposes?: boolean;
  /** Weather: a standing building keeps it off whoever is inside. */
  outdoors?: boolean;
  /** Share of the Shake's structural damage done to the buildings inside every round it lasts. */
  burns?: number;
  /** Rounds it lasts; absent for lasting changes to the ground. */
  turns?: (rating: number) => number;
  /** How fast the city clears it, relative to rubble of the same size. */
  repair: number;
  rules: string;
}

/** Share of a Shaker's rating damage that the Shake itself deals. */
export const SHAKE_MULT = 0.6;

const weather = (rating: number): number => 2 + Math.ceil(rating / 3);

export const FIELD_INFO: Record<FieldKind, FieldInfo> = {
  glare: {
    name: 'Glare', rises: 'Blinding light floods the area.', passes: 'The glare fades.', walk: 1, exposes: true, outdoors: true, turns: weather,
    repair: 0, rules: 'Blinding light: nobody inside can hide or dodge, and everyone can see them.',
  },
  marsh: {
    name: 'Marsh', rises: 'The ground sinks into fog-bound marsh.', walk: 2, wade: true, sight: 3, repair: 0.6,
    rules: 'Fog-bound marsh: walking costs double (except for superhumans with water and lake powers), and the mist blocks lines of sight longer than 3 m.',
  },
  fire: {
    name: 'Wildfire', rises: 'Fire races across the area.', passes: 'The fire burns itself out.', walk: 1, hazard: 0.25, burns: 1 / 6,
    turns: weather, repair: 0.5,
    rules: 'Wildfire: anyone who starts their turn inside burns, and buildings keep burning until it goes out.',
  },
  storm: {
    name: 'Thunderstorm', rises: 'A thunderstorm breaks over the area.', passes: 'The storm passes.', walk: 1, hazard: 0.3, stun: 0.25,
    outdoors: true, turns: weather, repair: 0,
    rules: 'Thunderstorm: lightning strikes anyone who starts their turn in it, and may stun them. Buildings give shelter.',
  },
  gale: {
    name: 'Gale', rises: 'A gale tears through the area.', passes: 'The wind drops.', walk: 2, deflects: true, blows: true, outdoors: true,
    turns: weather, repair: 0,
    rules: "Gale: walking costs double, shots can't be fired through it, and anyone who starts their turn in it is flung outward.",
  },
  flood: {
    name: 'Flood', rises: 'Water floods the area.', walk: 3, wade: true, repair: 0.25,
    rules: 'Flood: walking costs three times more; Movers and 水/澤 powers move freely.',
  },
  crags: {
    name: 'Crags', rises: 'Crags of stone burst from the ground.', walk: 1, repair: 1,
    rules: 'Crags: rock blocks walking and sight. Movers fly over it, but nobody can stand on it.',
  },
  rift: {
    name: 'Rift', rises: 'The ground heaves and splits open.', walk: 2, repair: 1,
    rules: 'Broken ground: walking costs double, and only Movers can cross the fissures.',
  },
};

export const FIELD_OF: Record<Element, FieldKind> = {
  天: 'glare', 澤: 'marsh', 火: 'fire', 雷: 'storm', 風: 'gale', 水: 'flood', 山: 'crags', 地: 'rift',
};

/** Weather passes; everything else is a lasting change to the ground. */
export const lasting = (f: Field): boolean => !FIELD_INFO[f.kind].turns;

// ------------------------------------------------------------------ shape

/** The edge wanders between this share of r and r itself, so a field reads as ground rather than a stencil. */
const EDGE_IN = 0.8;
/** Cells this close to the centre (as a share of r, in grid distance) are inside whatever the edge does. */
export const SURE = EDGE_IN / Math.pow(2, 0.25) - 0.01;
/** Crags sit on a grid of about this many cells across the field. */
const CRAG_GRID = 24;
const CRAG_DENSITY = 0.24;

export interface Crack {
  pts: P[];
  /** A branch off another fissure. */
  fork?: boolean;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Shape {
  phase: [number, number, number];
  /** Crags: grid cell size in metres, the grid's corner, cells per side, and which cells are rock. */
  s: number;
  gx: number;
  gy: number;
  n: number;
  rock: Uint8Array | null;
  /** Rift: the fissures, how close to one counts as in it, and where they fork. */
  cracks: Crack[];
  half: number;
  forks: P[];
}

const shapes = new WeakMap<Field, Shape>();

function shape(f: Field): Shape {
  let sh = shapes.get(f);
  if (sh) return sh;
  const rnd = (i: number) => hash2(f.seed, i, 7_919);
  const s = Math.max(1, Math.round((2 * f.r + 1) / CRAG_GRID));
  sh = {
    phase: [rnd(1) * Math.PI * 2, rnd(2) * Math.PI * 2, rnd(3) * Math.PI * 2],
    s, gx: f.x - f.r, gy: f.y - f.r, n: Math.ceil((2 * f.r + 1) / s), rock: null, cracks: [], half: Math.max(0.75, f.r / 90), forks: [],
  };
  // Cached before the crags and cracks are laid out: placing them asks for the edge.
  shapes.set(f, sh);
  if (f.kind === 'crags') sh.rock = crags(f, sh);
  if (f.kind === 'rift') {
    sh.cracks = cracks(f);
    // Where a fissure forks the ground falls in, rather than leave a sliver nobody can reach.
    for (const c of sh.cracks) if (c.fork) sh.forks.push(c.pts[0]);
  }
  return sh;
}

/** Radius of the edge, as a share of r, at angle a. */
export function edgeAt(f: Field, a: number): number {
  const [p, q, s] = shape(f).phase;
  const w = 0.5 + 0.25 * Math.sin(3 * a + p) + 0.15 * Math.sin(5 * a + q) + 0.1 * Math.sin(11 * a + s);
  return EDGE_IN + (1 - EDGE_IN) * w;
}

/**
 * Is cell (x, y) inside the field? The footprint is a rounded square (a
 * superellipse) whose edge wanders a little, always inside the Shake's square.
 */
export function inField(f: Field, x: number, y: number): boolean {
  const dx = x - f.x;
  const dy = y - f.y;
  const c = Math.max(Math.abs(dx), Math.abs(dy));
  if (c > f.r) return false;
  if (c <= f.r * SURE) return true;
  const n = Math.sqrt(Math.sqrt(dx * dx * dx * dx + dy * dy * dy * dy));
  return n <= f.r * edgeAt(f, Math.atan2(dy, dx));
}

/** Points along the edge in cell coordinates, for drawing. `grow` shrinks it toward the centre. */
export function outline(f: Field, steps = 96, grow = 1): P[] {
  const out: P[] = [];
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const c = Math.cos(a);
    const s = Math.sin(a);
    const k = (f.r * edgeAt(f, a) * grow) / Math.sqrt(Math.sqrt(c * c * c * c + s * s * s * s));
    out.push({ x: f.x + 0.5 + c * k, y: f.y + 0.5 + s * k });
  }
  return out;
}

function crags(f: Field, sh: Shape): Uint8Array {
  const rock = new Uint8Array(sh.n * sh.n);
  const density = CRAG_DENSITY * (1 - (f.fade ?? 0));
  for (let j = 0; j < sh.n; j++) {
    for (let i = 0; i < sh.n; i++) {
      if (hash2(i, j, f.seed) >= density) continue;
      const cx = sh.gx + Math.min(f.r * 2, Math.floor((i + 0.5) * sh.s));
      const cy = sh.gy + Math.min(f.r * 2, Math.floor((j + 0.5) * sh.s));
      if (inField(f, cx, cy)) rock[j * sh.n + i] = 1;
    }
  }
  // Fill in any gap the rock closes off, so nobody is ever walled in. Crags meet edge to edge, and there's no
  // squeezing past corners, so a gap only opens onto the gaps beside it.
  const n = sh.n;
  const open = new Uint8Array(n * n);
  const stack: number[] = [];
  for (let i = 0; i < n; i++) for (const k of [i, (n - 1) * n + i, i * n, i * n + n - 1]) if (!rock[k] && !open[k]) open[k] = 1, stack.push(k);
  while (stack.length) {
    const k = stack.pop()!;
    const i = k % n;
    for (const m of [i > 0 ? k - 1 : -1, i < n - 1 ? k + 1 : -1, k - n, k + n]) {
      if (m < 0 || m >= n * n || rock[m] || open[m]) continue;
      open[m] = 1;
      stack.push(m);
    }
  }
  for (let k = 0; k < n * n; k++) if (!open[k]) rock[k] = 1;
  return rock;
}

/** The crags as squares of cells: [x0, x1) × [y0, y1). */
export function cragRects(f: Field): { x0: number; y0: number; x1: number; y1: number; tone: number }[] {
  const sh = shape(f);
  const out: { x0: number; y0: number; x1: number; y1: number; tone: number }[] = [];
  if (!sh.rock) return out;
  const lim = f.x + f.r + 1;
  for (let j = 0; j < sh.n; j++) {
    for (let i = 0; i < sh.n; i++) {
      if (!sh.rock[j * sh.n + i]) continue;
      out.push({
        x0: sh.gx + i * sh.s, y0: sh.gy + j * sh.s,
        x1: Math.min(lim, sh.gx + (i + 1) * sh.s), y1: Math.min(f.y + f.r + 1, sh.gy + (j + 1) * sh.s),
        tone: hash2(i, j, f.seed + 1),
      });
    }
  }
  return out;
}

/** Grid size of the crags, in metres. */
export const cragSize = (f: Field): number => shape(f).s;

function rockAt(f: Field, x: number, y: number): boolean {
  const sh = shape(f);
  const i = Math.floor((x - sh.gx) / sh.s);
  const j = Math.floor((y - sh.gy) / sh.s);
  return i >= 0 && j >= 0 && i < sh.n && j < sh.n && sh.rock![j * sh.n + i] === 1;
}

/**
 * Fissures radiating from where the Shake landed. Each one wanders within its
 * own wedge, so no two ever meet and nobody is ever walled in: there's always
 * a way round, by the centre or the rim.
 */
function cracks(f: Field): Crack[] {
  const rnd = (i: number) => hash2(f.seed, i, 104_729);
  // Small rifts have room for fewer, simpler cracks.
  const small = f.r < 24;
  const m = small ? 3 + Math.floor(rnd(0) * 2) : 5 + Math.floor(rnd(0) * 3);
  const gap = (Math.PI * 2) / m;
  const a0 = rnd(1) * Math.PI * 2;
  const out: Crack[] = [];
  const add = (pts: P[], fork = false) => {
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    out.push({ pts, fork, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) });
  };
  const at = (a: number, rho: number): P => ({ x: f.x + 0.5 + Math.cos(a) * rho, y: f.y + 0.5 + Math.sin(a) * rho });
  const start = Math.max(f.r * 0.15, 4);
  const segs = 8;
  const from = 5;
  for (let k = 0; k < m; k++) {
    const base = a0 + k * gap + (rnd(10 + k) - 0.5) * 0.2 * gap;
    const len = f.r * (0.72 + 0.22 * rnd(20 + k));
    const rho = (i: number) => start + ((len - start) * i) / segs;
    // Some fork near the tip. Past the fork the crack bends away from its branch, so the two never meet again.
    const fork = !small && rnd(40 + k) < 0.6;
    const side = rnd(50 + k) < 0.5 ? -1 : 1;
    let drift = 0;
    let atFork = 0;
    const pts: P[] = [];
    for (let i = 0; i <= segs; i++) {
      pts.push(at(base + drift, rho(i)));
      if (i === from) atFork = drift;
      let next = Math.max(-0.2 * gap, Math.min(0.2 * gap, drift + (rnd(100 + k * 16 + i) - 0.5) * 0.4 * gap));
      if (fork && i >= from) next = side > 0 ? Math.min(next, drift) : Math.max(next, drift);
      drift = next;
    }
    add(pts);
    if (fork) {
      const branch: P[] = [pts[from]];
      for (let i = 1; i <= 3; i++) branch.push(at(base + atFork + side * (0.1 + 0.12 * (i / 3)) * gap, rho(from) + ((len * 0.95 - rho(from)) * i) / 3));
      add(branch, true);
    }
  }
  return out;
}

/** How far the ground has fallen in around a fork. */
export const forkRadius = (half: number): number => half + 1.5;

export function riftCracks(f: Field): { cracks: Crack[]; half: number; forks: P[] } {
  const sh = shape(f);
  return { cracks: sh.cracks, half: sh.half, forks: sh.forks };
}

function segDist2(px: number, py: number, a: P, b: P): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = dx * dx + dy * dy;
  let t = l ? ((px - a.x) * dx + (py - a.y) * dy) / l : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = a.x + t * dx - px;
  const ey = a.y + t * dy - py;
  return ex * ex + ey * ey;
}

/** Is cell (x, y) within `reach` of a fissure (or the pit where one forks)? */
function nearFissure(f: Field, x: number, y: number, reach: number): boolean {
  const { cracks: list, forks, half } = riftCracks(f);
  const px = x + 0.5;
  const py = y + 0.5;
  const k = forkRadius(half) + reach - half;
  for (const p of forks) if ((px - p.x) ** 2 + (py - p.y) ** 2 <= k * k) return true;
  const r2 = reach * reach;
  for (const c of list) {
    if (px < c.x0 - reach || px > c.x1 + reach || py < c.y0 - reach || py > c.y1 + reach) continue;
    for (let i = 1; i < c.pts.length; i++) if (segDist2(px, py, c.pts[i - 1], c.pts[i]) <= r2) return true;
  }
  return false;
}

function fissureAt(f: Field, x: number, y: number): boolean {
  const { half } = riftCracks(f);
  if (nearFissure(f, x, y, half)) return true;
  // A cell with fissure on all four sides has fallen in too: nobody could ever get there (no squeezing past corners).
  if (!nearFissure(f, x, y, half + 1.5)) return false;
  return nearFissure(f, x - 1, y, half) && nearFissure(f, x + 1, y, half) && nearFissure(f, x, y - 1, half) && nearFissure(f, x, y + 1, half);
}

// ------------------------------------------------------------------ rules

/** What stops anyone standing on (x, y), if anything: the rock of a crag or the depths of a fissure. */
export function blockedAt(fields: readonly Field[], x: number, y: number): string | null {
  for (const f of fields) {
    if (f.kind === 'crags') {
      if (cheb(x, y, f.x, f.y) <= f.r && rockAt(f, x, y)) return 'Rock';
    } else if (f.kind === 'rift') {
      if (cheb(x, y, f.x, f.y) <= f.r && fissureAt(f, x, y)) return 'Fissure';
    }
  }
  return null;
}

/** Extra movement a walker spends stepping onto (x, y), or -1 if it can't step there at all. */
export function groundCost(fields: readonly Field[], x: number, y: number, aquatic: boolean): number {
  let extra = 0;
  for (const f of fields) {
    const info = FIELD_INFO[f.kind];
    if (info.walk === 1 && f.kind !== 'crags') continue;
    if (cheb(x, y, f.x, f.y) > f.r) continue;
    if (f.kind === 'crags') {
      if (rockAt(f, x, y)) return -1;
      continue;
    }
    if (f.kind === 'rift' && fissureAt(f, x, y)) return -1;
    if (!inField(f, x, y)) continue;
    if (!(info.wade && aquatic)) extra += info.walk - 1;
  }
  return extra;
}

export interface SlowZone {
  x: number;
  y: number;
  /** Every cell within this grid distance of (x, y) costs at least `extra` more to step onto. */
  r: number;
  extra: number;
}

/** Lower bounds on what crossing the fields costs a walker, for the pathfinder's heuristic. */
export function slowZones(fields: readonly Field[], aquatic: boolean): SlowZone[] {
  const out: SlowZone[] = [];
  for (const f of fields) {
    const info = FIELD_INFO[f.kind];
    const extra = info.wade && aquatic ? 0 : info.walk - 1;
    const r = Math.floor(f.r * SURE);
    if (extra > 0 && r >= 1) out.push({ x: f.x, y: f.y, r, extra });
  }
  return out;
}

/** The fields that reach (x, y). Weather doesn't reach inside a standing building. */
export function fieldsAt(fields: readonly Field[], x: number, y: number, indoors = false): Field[] {
  return fields.filter((f) => !(indoors && FIELD_INFO[f.kind].outdoors) && inField(f, x, y));
}

/** The part [t0, t1] of the segment a → b (cell centres) that lies over the field's square, or null. */
function clip(f: Field, a: P, b: P): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const lo = (c: number) => c - f.r;
  const hi = (c: number) => c + f.r + 1;
  for (const [o, d, l, h] of [[a.x + 0.5, b.x - a.x, lo(f.x), hi(f.x)], [a.y + 0.5, b.y - a.y, lo(f.y), hi(f.y)]]) {
    if (Math.abs(d) < 1e-12) {
      if (o < l || o > h) return null;
      continue;
    }
    let u0 = (l - o) / d;
    let u1 = (h - o) / d;
    if (u0 > u1) [u0, u1] = [u1, u0];
    t0 = Math.max(t0, u0);
    t1 = Math.min(t1, u1);
    if (t0 > t1) return null;
  }
  return [t0, t1];
}

/**
 * Walk the segment a → b across the field in steps of about `step` metres and
 * return the metres for which `hit` holds, stopping once past `enough`. The
 * cells at either end (where the two people stand) don't count.
 */
function along(f: Field, a: P, b: P, step: number, enough: number, hit: (x: number, y: number) => boolean): number {
  const span = clip(f, a, b);
  if (!span) return 0;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.max(1, Math.ceil(((span[1] - span[0]) * len) / step));
  const dt = (span[1] - span[0]) / n;
  const seg = dt * len;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const t = span[0] + (i + 0.5) * dt;
    const x = Math.floor(a.x + 0.5 + (b.x - a.x) * t);
    const y = Math.floor(a.y + 0.5 + (b.y - a.y) * t);
    if ((x === a.x && y === a.y) || (x === b.x && y === b.y)) continue;
    if (hit(x, y) && (total += seg) > enough) break;
  }
  return total;
}

/** Does the terrain hide b from someone at a? Crags block outright, unless `rock` is false; mist does after a few metres. */
export function groundBlocksSight(fields: readonly Field[], a: P, b: P, rock = true): boolean {
  for (const f of fields) {
    if (f.kind === 'crags') {
      if (rock && along(f, a, b, Math.max(0.5, cragSize(f) / 2), 0, (x, y) => rockAt(f, x, y)) > 0) return true;
    } else {
      const sight = FIELD_INFO[f.kind].sight;
      if (sight !== undefined && along(f, a, b, Math.max(0.5, f.r / 24), sight, (x, y) => inField(f, x, y)) > sight) return true;
    }
  }
  return false;
}

/** Would a shot from a to b be blown off course? Point-blank shots still land. */
export function groundDeflects(fields: readonly Field[], a: P, b: P): boolean {
  for (const f of fields) {
    if (!FIELD_INFO[f.kind].deflects) continue;
    if (along(f, a, b, Math.max(0.5, f.r / 24), 1.5, (x, y) => inField(f, x, y)) > 1.5) return true;
  }
  return false;
}
