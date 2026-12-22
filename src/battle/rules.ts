import { affinityText, CLASSES, CLASS_INFO, gearName, powerTitle, type Power, type PowerClass } from '../core/powers';
import { ELEMENT_INFO, type Element } from '../core/elements';
import { clamp, makeRng } from '../core/rng';
import { formatMeters, formatNum } from '../core/format';
import * as S from '../core/scale';
import { strings } from '../i18n';
import type { Hero } from '../core/generate';
import { VEHICLES, vehicleSpeed, type VehicleKind, type VehicleModel } from '../core/vehicles';
import { COAST, STOPPED, Terrain, pathTo, poseAt, reachOf, rideOn, slackAt, stoppingDistance, type Pose, type Reach } from './drive';
import { COVER_HP, Part, buildingsInRect, onRing, onStreet, partAt, planOf, roomAt, type Building } from '../world/city';
import { FIELD_INFO, FIELD_OF, SHAKE_MULT, blockedAt, cragSize, fieldsAt, riftCracks, type Field } from './fields';
import {
  castFlight, concealing, findPath, flood, lineClear, lineOfFire, lineOfSight, reachable, skyClear, walkPath, type Flood, type MoveProfile,
  type PathOpts, type PathResult,
} from './nav';
import { CityState, covers as hitCovers, touchesRect, type StructHit } from './structures';
import {
  NEUTRAL, type ActionDef, type ActionKind, type Battle, type BattleEvent, type Crater, type P, type Side, type Sighting, type Status, type Target, type Team, type Unit,
} from './types';

// ------------------------------------------------------------------ powers & stats

function ratingDelta(u: Unit): number {
  let d = 0;
  for (const s of u.statuses) {
    if (s.kind === 'empower') d += s.value;
    else if (s.kind === 'suppress') d -= s.value;
  }
  return d;
}

/** Equipment, mundane training and Tinkers' gadgets: Trump powers can't touch any of it. */
const trumpProof = (p: Power): boolean => !!(p.mundane || p.gear || p.builtBy);
const isMundaneUnit = (u: Unit): boolean => u.kind === 'mook' || u.kind === 'civilian';
/** A minion launched from equipment rather than called up by a power: nothing but machinery. */
const isDrone = (u: Unit): boolean => u.kind === 'minion' && u.powers.some((p) => p.machine);
/** Unpowered people, and turrets and drones, which are machines like gadgets. */
const trumpProofUnit = (u: Unit): boolean => isMundaneUnit(u) || u.kind === 'turret' || isDrone(u);

/** Whether Trump powers (suppress, empower, mimic) can affect this unit. Equipment, gadgets and mundanes are unaffected. */
export function trumpAffected(u: Unit): boolean {
  if (trumpProofUnit(u)) return false;
  return u.powers.some((p) => !trumpProof(p)) || (!!u.mimic && !trumpProof(u.mimic));
}

/** The power a mimic would copy from this unit: its strongest that isn't a Trump or out of Trumps' reach. */
export function mimicSource(u: Unit): Power | undefined {
  if (trumpProofUnit(u)) return undefined;
  return effectivePowers(u).filter((p) => p.cls !== 'Trump' && !trumpProof(p)).sort((x, y) => y.rating - x.rating)[0];
}

/**
 * The powers a unit can use right now: base powers, plus anything appended by
 * breaker state / changed form / mimicry, with Trump modifiers applied.
 * Powers pushed below rating 1 stop working entirely. Equipment, gadgets and mundanes are unaffected.
 */
export function effectivePowers(u: Unit): Power[] {
  const delta = trumpProofUnit(u) ? 0 : ratingDelta(u);
  if (delta === 0 && !u.breaker && !u.changed && !u.mimic) return u.powers;
  const out: Power[] = [];
  const add = (p: Power): boolean => {
    if (trumpProof(p)) {
      out.push(p);
      return true;
    }
    const r = Math.min(10, p.rating + delta);
    if (r < 1) return false;
    out.push(r === p.rating ? p : { ...p, rating: r });
    return true;
  };
  const visit = (p: Power) => {
    if (!add(p)) return;
    if ((p.cls === 'Breaker' && u.breaker) || (p.cls === 'Changer' && u.changed)) {
      for (const s of p.sub ?? []) add(s);
    }
  };
  for (const p of u.powers) visit(p);
  if (u.mimic) visit(u.mimic);
  return out;
}

export interface Stats {
  best: Record<PowerClass, number>;
  maxRating: number;
  dur: number;
  maxHp: number;
  move: number;
  vision: number;
  signature: number;
  dodge: number;
  crit: number;
  aquatic: boolean;
}

const NO_POWERS = Object.fromEntries(CLASSES.map((c) => [c, 0])) as Record<PowerClass, number>;

export function unitStats(u: Unit): Stats {
  if (u.kind === 'vehicle') {
    // A vehicle has no powers: just armour, an engine, and the noise it makes.
    const k = vehicleKind(u);
    return {
      best: NO_POWERS, maxRating: 0, dur: k.armour, maxHp: S.hpFor(k.armour), move: vehicleSpeed(k), vision: 0,
      signature: S.signatureRange(k.noise), dodge: 0, crit: 0, aquatic: k.air,
    };
  }
  const ps = effectivePowers(u);
  const best: Record<PowerClass, number> = {
    Mover: 0, Shaker: 0, Brute: 0, Breaker: 0, Master: 0, Tinker: 0,
    Blaster: 0, Thinker: 0, Striker: 0, Changer: 0, Trump: 0, Stranger: 0,
  };
  let maxRating = 0;
  // Training and equipment count towards what a unit can do, but not towards being a parahuman.
  let powered = 0;
  let leap = 0;
  let aquatic = false;
  for (const p of ps) {
    if (p.rating > best[p.cls]) best[p.cls] = p.rating;
    if (p.rating > maxRating) maxRating = p.rating;
    if (!p.mundane) {
      powered = Math.max(powered, p.rating);
      if (p.cls === 'Brute') leap = Math.max(leap, p.rating);
    }
    if (ELEMENT_INFO[p.element].aquatic) aquatic = true;
  }
  // Strong parahumans are tougher and faster than civilians even without a Brute or Mover rating; an unpowered human
  // carrying tinkertech still isn't one. A Brute rating from training or body armour keeps you standing, but only a
  // real power lets you leap.
  const para = u.kind === 'mook' ? 0 : powered;
  const dur = u.kind === 'turret' ? Math.max(2, maxRating - 2) : Math.max(2, best.Brute, para - 3);
  const moveRating = Math.max(best.Mover, leap - 2, para - 4, 0);
  return {
    best,
    maxRating,
    dur,
    maxHp: S.hpFor(dur),
    move: u.kind === 'turret' ? 0 : S.moveRange(moveRating),
    vision: S.visionRange(best.Thinker),
    signature: S.signatureRange(maxRating),
    // Thinkers see it coming; Movers are quick enough to get out of the way.
    dodge: Math.max(0.06 * best.Mover, 0.03 * best.Thinker),
    crit: 0.04 * best.Thinker,
    aquatic: aquatic || best.Mover > 0,
  };
}

export const hpOf = (u: Unit): number => Math.max(0, u.health * unitStats(u).maxHp);

/** Structural damage multipliers: Shakers bring buildings down, Brutes punch through walls. */
const STRUCT_MULT = { brute: 3, melee: 1, ranged: 0.5, aoe: 6 };

/** Damage a unit does to a wall it barrels into (non-mundane Brutes only); 0 if it can't. */
function wallBreakPower(u: Unit): number {
  let r = 0;
  for (const p of effectivePowers(u)) {
    if (p.mundane) continue; // however tough the training or the armour, people use the door
    if (p.cls === 'Brute') r = Math.max(r, p.rating);
  }
  return r > 0 ? S.damageFor(r) * STRUCT_MULT.brute : 0;
}

/** Can this unit smash through walls while moving (walking Brute)? */
export const canBreakWalls = (u: Unit): boolean => unitStats(u).best.Mover === 0 && wallBreakPower(u) > 0;

/** Toggle whether `u` paths around walls instead of crashing through them. */
export function setAvoidWalls(b: Battle, u: Unit, avoid: boolean): void {
  if (!!u.avoidWalls === avoid) return;
  u.avoidWalls = avoid;
  b.version++;
}

export function moveProfile(u: Unit): MoveProfile {
  if (u.kind === 'vehicle') {
    const k = vehicleKind(u);
    return { fly: k.air, aquatic: k.air, breakPower: 0, wheels: !k.air, clearance: k.air ? 0 : Math.floor(k.width / 2 + BODY_PAD) };
  }
  const st = unitStats(u);
  return { fly: st.best.Mover > 0, aquatic: st.aquatic, breakPower: u.avoidWalls ? 0 : wallBreakPower(u) };
}

function structMult(u: Unit, a: ActionDef): number {
  const base =
    a.kind === 'aoe' ? STRUCT_MULT.aoe : a.kind === 'ranged' ? STRUCT_MULT.ranged : wallBreakPower(u) > 0 ? STRUCT_MULT.brute : STRUCT_MULT.melee;
  return base * (a.element === '地' ? 1.5 : 1);
}
export const hasStatus = (u: Unit, kind: Status['kind']): Status | undefined => u.statuses.find((s) => s.kind === kind);
export const primaryPower = (u: Unit): Power =>
  u.powers.reduce((a, b) => (b.rating > a.rating ? b : a), u.powers[0]);

// ------------------------------------------------------------------ geometry

export const dist = (a: P, b: P): number => S.cheb(a.x, a.y, b.x, b.y);
/** Everyone still on the board. Whoever is riding in a vehicle is inside it, not out on the board. */
export const alive = (b: Battle): Unit[] => b.units.filter((u) => !u.down && !u.aboard);
/** Are these two on opposite sides, or in rival crews at a turf war? Civilians are nobody's enemy. */
export const isFoe = (a: Unit, o: Unit): boolean => a.team !== NEUTRAL && o.team !== NEUTRAL && (a.team !== o.team || a.crew !== o.crew);
/** Are these two on the same side, and in the same crew? */
export const isAlly = (a: Unit, o: Unit): boolean => a.team === o.team && a.crew === o.crew;
/** Yours to command: on your side, and not one of the allies who fight alongside you on their own account. */
export const yours = (u: Unit): boolean => u.team === 0 && !u.ally;
const sideOf = (u: Unit): Team | undefined => (u.team === NEUTRAL ? undefined : u.team);
export const unitById = (b: Battle, id: string): Unit | undefined => b.units.find((u) => u.id === id);

export function inBounds(x: number, y: number): boolean {
  return Math.abs(x) < S.REGION_HALF && Math.abs(y) < S.REGION_HALF;
}

/** Who is in the way at (x, y): someone standing there, or a vehicle (or what's left of one) over it. */
export function occupant(b: Battle, x: number, y: number): Unit | undefined {
  return b.units.find((u) => (u.kind === 'vehicle' ? !u.safe && covers(u, x, y) : !u.down && !u.aboard && u.x === x && u.y === y));
}

// ------------------------------------------------------------------ vehicles

/** How far a rider can step away from a vehicle that has already moved this turn. */
export const EXIT_STEP = 2;
/**
 * A vehicle covers every cell its body is over by a fair part: a car facing along the street is 5 cells long and
 * 3 across, a helicopter's rotor 13 either way. Its position is the cell in the middle.
 */
const BODY_PAD = 0.3;
/** Body cells by vehicle and facing to the thousandth of a radian (see `facingKey`), as first asked for. */
const bodyCache = new Map<number, P[]>();
const MODEL_INDEX = Object.fromEntries(Object.keys(VEHICLES).map((m, i) => [m, i])) as Record<VehicleModel, number>;

/**
 * Which body `bodyCells` gives a vehicle facing `facing`: the same for every facing that `toFixed(3)` writes the
 * same way ("-0.000" included), but worked out without making the string unless it's nearly halfway between.
 */
function facingKey(model: VehicleModel, facing: number): number {
  const t = facing * 1000;
  let n: number;
  let below = facing < 0;
  if (Math.abs(t - Math.floor(t) - 0.5) > 1e-6 && Math.abs(t) < 1e9) {
    n = Math.round(t);
  } else {
    const s = facing.toFixed(3);
    n = Math.round(Number(s) * 1000);
    below = s.startsWith('-');
  }
  return (n * 2 + (n === 0 && below ? 1 : 0)) * 8 + MODEL_INDEX[model];
}

/** Offsets from the middle cell to every cell a vehicle of this kind covers, facing `facing`. */
function bodyCells(k: VehicleKind, facing: number): P[] {
  const key = facingKey(k.model, facing);
  let cells = bodyCache.get(key);
  if (!cells) {
    if (bodyCache.size > 500) bodyCache.clear();
    cells = [];
    const hl = k.length / 2 + BODY_PAD;
    const hw = k.width / 2 + BODY_PAD;
    const R = Math.ceil(Math.hypot(hl, hw));
    const c = Math.cos(facing);
    const sn = Math.sin(facing);
    for (let dy = -R; dy <= R; dy++) {
      for (let dx = -R; dx <= R; dx++) if (Math.abs(dx * c + dy * sn) <= hl && Math.abs(dy * c - dx * sn) <= hw) cells.push({ x: dx, y: dy });
    }
    bodyCache.set(key, cells);
  }
  return cells;
}

/** Does vehicle `v` cover cell (x, y)? Not if it's an aircraft up in the air. */
function covers(v: Unit, x: number, y: number): boolean {
  if (airborne(v)) return false;
  const k = vehicleKind(v);
  const f = v.facing ?? 0;
  const ca = Math.cos(f);
  const sa = Math.sin(f);
  const dx = x - v.x;
  const dy = y - v.y;
  return Math.abs(dx * ca + dy * sa) <= k.length / 2 + BODY_PAD && Math.abs(dy * ca - dx * sa) <= k.width / 2 + BODY_PAD;
}

/** Every cell `v` covers, where it is (or would be, at `at` facing `facing`). */
export const bodyOf = (v: Unit, at: P = v, facing = v.facing ?? 0): P[] =>
  bodyCells(vehicleKind(v), facing).map((c) => ({ x: at.x + c.x, y: at.y + c.y }));

/** How far `v`'s body reaches from its middle cell, in grid steps. */
export const bodyReach = (v: Unit): number => bodyCells(vehicleKind(v), v.facing ?? 0).reduce((m, c) => Math.max(m, Math.abs(c.x), Math.abs(c.y)), 0);

/** How far `p` is from the nearest part of `u`. For a vehicle that's the edge of its body, not its middle. */
export function reachDist(p: P, u: Unit): number {
  if (u.kind !== 'vehicle') return dist(p, u);
  let best = Infinity;
  for (const c of bodyCells(vehicleKind(u), u.facing ?? 0)) best = Math.min(best, S.cheb(p.x, p.y, u.x + c.x, u.y + c.y));
  return best;
}

/** `p` itself, if it's a vehicle. */
const vehicleAt = (p: P): Unit | null => ((p as Unit).kind === 'vehicle' ? (p as Unit) : null);

/**
 * Why vehicle `v` can't be left at (x, y) facing `facing` going at `speed`: its whole body needs open ground (dry,
 * unless it's an aircraft hovering), clear of buildings, rough ground and everyone else. An aircraft still in the
 * air can be anywhere.
 */
function parkError(b: Battle, v: Unit, x: number, y: number, facing: number, speed = speedOf(v)): string | null {
  const k = vehicleKind(v);
  if (k.air && Math.abs(speed) > STOPPED) return inBounds(x, y) ? null : strings.battle.outOfBounds;
  const cells = bodyCells(k, facing);
  for (const c of cells) {
    const cx = x + c.x;
    const cy = y + c.y;
    if (!inBounds(cx, cy)) return strings.battle.outOfBounds;
    if (b.city.cell(cx, cy).kind !== 'open') return strings.battle.noRoom(theVehicle(v));
    if (!k.air && b.city.isWater(cx, cy)) return strings.battle.water;
    const rough = b.city.ground.length ? blockedAt(b.city.ground, cx, cy) : null;
    if (rough) return rough;
  }
  const reach = cells.reduce((m, c) => Math.max(m, Math.abs(c.x), Math.abs(c.y)), 0);
  const hl = k.length / 2 + BODY_PAD;
  const hw = k.width / 2 + BODY_PAD;
  for (const o of b.units) {
    if (o === v || o.aboard) continue;
    if (o.kind === 'vehicle') {
      if (o.safe || S.cheb(x, y, o.x, o.y) > reach + bodyReach(o)) continue;
      if (cells.some((c) => covers(o, x + c.x, y + c.y))) return strings.battle.occupied;
    } else if (!o.down) {
      const dx = o.x - x;
      const dy = o.y - y;
      if (Math.abs(dx * Math.cos(facing) + dy * Math.sin(facing)) <= hl && Math.abs(dy * Math.cos(facing) - dx * Math.sin(facing)) <= hw) return strings.battle.occupied;
    }
  }
  return null;
}

// ------------------------------------------------------------------ driving

/** How fast `v` is going, in m/s: negative in reverse. */
export const speedOf = (v: Unit): number => v.speed ?? 0;
/** Is it an aircraft going faster than a hover? Then it's up in the air, over everything, and covers nothing below. */
export const airborne = (v: Unit): boolean => v.kind === 'vehicle' && vehicleKind(v).air && Math.abs(speedOf(v)) > STOPPED;
/** Is `p` up in the air: an aircraft in flight, or someone riding in one? Lines to it go over the rooftops (see skyClear). */
function aloft(b: Battle, p: P): boolean {
  const u = p as Unit;
  if (u.kind === 'vehicle') return airborne(u);
  const v = u.aboard ? vehicleOf(b, u) : undefined;
  return !!v && airborne(v);
}
/** "54 km/h" */
export const kmh = (v: number): string => strings.units.kmh(Math.round(Math.abs(v) * 3.6));
/** Slower than this you can step into or out of a vehicle. Any faster and you'd have to jump. */
export const SAFE_EXIT = 3;
/** Damage per (m/s)² to anyone thrown from a vehicle, to a vehicle that runs into something, and to anyone strapped in it. */
const FLING_HURT = 0.2;
const CRASH_HURT = 0.5;
const BELTED_HURT = 0.05;
/** How hard a body thrown from a vehicle slows down as it tumbles along the ground, in m/s². */
const TUMBLE = 7;

/**
 * How likely an attack is to miss `v` because of how fast it's going. It isn't dodging: a shot has to be aimed
 * where the vehicle will be by the time it gets there, and a punch means stepping into its path. A shot takes
 * about a second to reach the end of its range (the further a blaster reaches, the faster its shots), so fired
 * from `frac` of its range it misses as often as the vehicle moves next to a MARGIN m margin of error in that
 * time: from half its range, half of all shots miss a vehicle doing 30 m/s. Half of all blows miss one doing
 * STEP m/s, and an area blast misses half as often as a shot from half its range. A Thinker reads where it's
 * going and cuts the chance by 8% a rating, to a fifth of it at most.
 */
export function evasion(v: Unit, kind: ActionKind, thinker = 0, frac = 0.5): number {
  if (v.kind !== 'vehicle') return 0;
  const s = Math.abs(speedOf(v));
  const moved = s * (kind === 'ranged' ? frac : 0.5);
  const base = kind === 'melee' ? s / (s + STEP) : (moved / (moved + MARGIN)) * (kind === 'aoe' ? 0.5 : 1);
  return base * Math.max(0.2, 1 - 0.08 * thinker);
}
const MARGIN = 15;
const STEP = 10;

/**
 * How much of its chance to dodge a target keeps against a shot fired from `frac` of the weapon's range. From half
 * its range or more there's time to see it coming. Every ten times closer than that takes 60% off the chance, as
 * the shot gets there that much sooner, and from within about a seventieth of its range there's none: a big
 * blaster at what is, for it, close quarters never misses.
 */
export const dodgeAt = (frac: number): number => clamp(1 + 0.6 * Math.log10(2 * frac), 0, 1);

/**
 * Small arms riddle a vehicle without wrecking it. A hit takes structure off it in proportion to how big the hit
 * is next to the whole vehicle: one worth a fifth of a car's HP takes off barely a twentieth, while anything bigger
 * than the car all but wrecks it. The rest goes into its engine, tyres and steering, and it handles worse.
 */
function vehicleHit(v: Unit, amount: number): { structure: number; wear: number } {
  const f = amount / unitStats(v).maxHp;
  return { structure: (amount * f) / (f + SHRUG), wear: f * WEAR_PER_HIT };
}
const SHRUG = 0.5;
const WEAR_PER_HIT = 0.5;

/** How much of a hit this big would go into `v`'s structure, for weighing up shots at it. */
export const structureHit = (v: Unit, amount: number): number => (v.kind === 'vehicle' ? vehicleHit(v, amount).structure : amount);

/** What jumping out of `v` would do now: how far it'd throw you, and how much it'd hurt. */
export function jumpRisk(v: Unit): { dist: number; hurt: number } {
  const s = speedOf(v);
  return { dist: (s * s) / (2 * TUMBLE), hurt: FLING_HURT * s * s };
}

const poseOf = (v: Unit): Pose => ({ x: v.x + 0.5, y: v.y + 0.5, h: v.facing ?? 0, v: speedOf(v) });

/** One way a vehicle's round can end: in which cell, pointing which way, going how fast, and how far off it may be. */
export interface DriveEnd {
  i: number;
  x: number;
  y: number;
  h: number;
  v: number;
  slack: number;
}

/** Everywhere a vehicle can be when this round is over. `radius` is the furthest of them. */
export interface DriveOptions {
  reach: Reach;
  ends: DriveEnd[];
  radius: number;
}

/** A drive: the way it goes, where it ends up, and how it's going when it gets there. */
export interface DriveRoute extends PathResult {
  at: P;
  end: { h: number; v: number };
}

/** Of the ways a drive could end up somewhere, the slowest or the fastest. */
export type Arrival = 'slow' | 'fast';

/** `ground` is compared by identity: CityState replaces the array whenever a field comes or goes. */
const driveCache = new WeakMap<Unit, { key: string; ground: readonly Field[]; opts: DriveOptions }>();

/** Everywhere `v` can be when this round is over, given how it's going now. Worked out in drive.ts. */
export function driveOptions(b: Battle, v: Unit): DriveOptions {
  const key = `${v.x},${v.y},${v.facing},${v.speed},${v.wear},${b.city.hits.length}`;
  const cached = driveCache.get(v);
  if (cached?.key === key && cached.ground === b.city.ground) return cached.opts;
  const k = handling(v);
  const far = vehicleSpeed(vehicleKind(v)) + 10;
  const reach = reachOf(k, poseOf(v), k.air ? null : new Terrain(b.city, moveProfile(v), v, far));
  // Where all of it fits: open ground, dry unless it can hover over the water (lazy so flying aircraft skip allocating it).
  let ground: Terrain | null = null;
  const fit = new Map<number, boolean>();
  const fits = (x: number, y: number, h: number, speed: number): boolean => {
    if (k.air && Math.abs(speed) > STOPPED) return true;
    // Its place relative to where it is now, and its heading to the nearest 15°.
    const key = (Math.round(h / (Math.PI / 12)) * 8192 + x - v.x + 4096) * 8192 + y - v.y + 4096;
    let ok = fit.get(key);
    if (ok === undefined) {
      ground ??= new Terrain(b.city, { fly: false, aquatic: k.air, breakPower: 0, wheels: true }, v, far);
      ok = bodyCells(k, h).every((c) => ground!.at(x + c.x + 0.5, y + c.y + 0.5) !== 0);
      fit.set(key, ok);
    }
    return ok;
  };
  const ends: DriveEnd[] = [];
  let radius = 0;
  for (const i of reach.ends) {
    const h = reach.hs[i];
    const speed = reach.vs[i];
    const x = Math.floor(reach.xs[i]);
    const y = Math.floor(reach.ys[i]);
    if (!fits(x, y, h, speed)) continue;
    const slack = slackAt(speed);
    ends.push({ i, x, y, h, v: speed, slack });
    radius = Math.max(radius, Math.ceil(S.euclid(reach.xs[i], reach.ys[i], v.x + 0.5, v.y + 0.5) + slack));
  }
  const opts = { reach, ends, radius };
  driveCache.set(v, { key, ground: b.city.ground, opts });
  return opts;
}

const pathLength = (path: P[]): number => path.slice(1).reduce((n, q, i) => n + Math.hypot(q.x - path[i].x, q.y - path[i].y), 0);

/** The drive along the way to end `e` of `opts`, finishing on `at`. */
function driveVia(opts: DriveOptions, e: DriveEnd, at: P): DriveRoute {
  const path = pathTo(opts.reach, e.i);
  path[path.length - 1] = { x: at.x, y: at.y };
  return { path, cost: pathLength(path), breaks: [], at: { x: at.x, y: at.y }, end: { h: e.h, v: e.v } };
}

/** A drive this round that ends on `to`, getting there as slowly (or as fast) as `v` can; null if it can't. */
function driveRoute(b: Battle, v: Unit, to: P, prefer: Arrival = 'slow'): DriveRoute | null {
  const opts = driveOptions(b, v);
  const off = (e: DriveEnd) => S.cheb(e.x, e.y, to.x, to.y);
  const near = opts.ends.filter((e) => off(e) <= Math.ceil(e.slack));
  near.sort((p, q) => (prefer === 'slow' ? Math.abs(p.v) - Math.abs(q.v) : Math.abs(q.v) - Math.abs(p.v)) || off(p) - off(q));
  for (const e of near.slice(0, 40)) {
    // It was only ever a step or two off: it ends on the cell asked for, if there's room for it there.
    for (const at of [to, e]) if (!parkError(b, v, at.x, at.y, e.h, e.v)) return driveVia(opts, e, at);
  }
  return null;
}

/** Drive `v` along `r`. Everyone inside goes with it, and has ridden rather than run this round. */
function driveAlong(b: Battle, v: Unit, r: DriveRoute): BattleEvent[] {
  const ev: BattleEvent[] = [{ t: 'move', id: v.id, from: { x: v.x, y: v.y }, to: { ...r.at }, path: r.path }];
  setPos(b, v, r.at);
  v.facing = r.end.h;
  v.speed = Math.abs(r.end.v) <= STOPPED ? 0 : r.end.v;
  v.moveLeft = 0;
  for (const o of riders(b, v)) o.moveLeft = 0;
  b.version++;
  updateSightings(b, ev);
  return ev;
}

/**
 * How much further `v` would have to go to reach `goal` from (x, y): along the streets for a car, as the crow flies
 * for an aircraft.
 */
function distanceLeft(b: Battle, v: Unit, goal: P): (x: number, y: number) => number {
  const crow = (x: number, y: number) => Math.hypot(goal.x - x, goal.y - y);
  const k = vehicleKind(v);
  if (k.air) return crow;
  const route = findPath(b.city, moveProfile(v), v, goal, Math.max(4 * vehicleSpeed(k), 2 * dist(v, goal) + 60), { partial: true, nodeLimit: 25_000 });
  const pts = route?.path;
  if (!pts || pts.length < 2) return crow;
  // How far there is still to go from each corner, and from the end of the route to the goal.
  const rest = new Array<number>(pts.length).fill(0);
  for (let i = pts.length - 2; i >= 0; i--) rest[i] = rest[i + 1] + Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
  const tail = crow(pts[pts.length - 1].x, pts[pts.length - 1].y);
  // Many of the places it could end up are on the same cell.
  const known = new Map<number, number>();
  return (x, y) => {
    const key = (x - v.x + 4096) * 8192 + y - v.y + 4096;
    const was = known.get(key);
    if (was !== undefined) return was;
    let best = Infinity;
    for (let i = 0; i + 1 < pts.length; i++) {
      // It can't be any nearer by this leg than from its far end on, so if that's further already, skip it.
      const bx = pts[i + 1].x;
      const by = pts[i + 1].y;
      if (rest[i + 1] + Math.max(Math.abs(x - bx), Math.abs(y - by)) > best + 1e-6) continue;
      const ax = pts[i].x;
      const ay = pts[i].y;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
      const qx = ax + dx * t;
      const qy = ay + dy * t;
      best = Math.min(best, Math.hypot(x - qx, y - qy) + rest[i + 1] + Math.hypot(bx - qx, by - qy));
    }
    known.set(key, best + tail);
    return best + tail;
  };
}

/**
 * Drive `v` toward `goal` for a round, aiming to stop `standoff` short of it: flat out while it's a long way off,
 * and slowing in time not to overshoot as it gets close. On wheels it follows the streets.
 */
export function driveToward(b: Battle, v: Unit, goal: P, standoff: number): BattleEvent[] {
  if (v.moveLeft < 1 || !riders(b, v).length) return [];
  const k = handling(v);
  const opts = driveOptions(b, v);
  const left = distanceLeft(b, v, goal);
  const score = new Float64Array(opts.ends.length);
  opts.ends.forEach((e, i) => {
    const d = Math.max(0, left(e.x, e.y) - standoff);
    // Going too fast to stop in time means overshooting, and coming back.
    const over = Math.max(0, stoppingDistance(k, e.v) - d);
    score[i] = d + 2 * over + (e.v < 0 ? 3 : 0);
  });
  // The best that it could still stop from next round without running into anything; failing that, anywhere it
  // can be left, rather than not driving at all and carrying on regardless.
  let fallback: DriveEnd | null = null;
  let best: DriveEnd | null = null;
  for (const i of lowestFirst(score)) {
    const e = opts.ends[i];
    if (parkError(b, v, e.x, e.y, e.h, e.v)) continue;
    if (canStop(opts, k, e)) {
      best = e;
      break;
    }
    fallback ??= e;
  }
  const e = best ?? fallback;
  if (!e) return [];
  // Already there, and stopped.
  if (e.x === v.x && e.y === v.y && Math.abs(e.v) <= STOPPED && Math.abs(speedOf(v)) <= STOPPED) return [];
  return driveAlong(b, v, driveVia(opts, e, e));
}

/**
 * The indices of `score`, lowest first and ties in order, as sorting them would give them; but one at a time, from a
 * heap, since whoever asks usually only wants the first few.
 */
function* lowestFirst(score: Float64Array): Generator<number> {
  const heap = Int32Array.from(score.keys());
  const before = (a: number, b: number) => score[a] < score[b] || (score[a] === score[b] && a < b);
  const sink = (i: number, n: number) => {
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) return;
      if (c + 1 < n && before(heap[c + 1], heap[c])) c++;
      if (!before(heap[c], heap[i])) return;
      [heap[i], heap[c]] = [heap[c], heap[i]];
      i = c;
    }
  };
  for (let i = (heap.length >> 1) - 1; i >= 0; i--) sink(i, heap.length);
  for (let n = heap.length; n > 0; n--) {
    yield heap[0];
    heap[0] = heap[n - 1];
    sink(0, n - 1);
  }
}

/** Could it brake to a stop in a straight line from end `e`, next round, without running into anything? */
function canStop(opts: DriveOptions, k: VehicleKind, e: DriveEnd): boolean {
  const ground = opts.reach.ground;
  if (!ground) return true;
  const p = poseAt(opts.reach, e.i);
  const far = stoppingDistance(k, p.v) + k.length / 2;
  const dir = Math.sign(p.v) || 1;
  for (let d = 1; d <= far; d += 0.7) if (!ground.at(p.x + Math.cos(p.h) * d * dir, p.y + Math.sin(p.h) * d * dir)) return false;
  return true;
}

/**
 * A vehicle nobody drove this round carries on the way it was going: straight on at the same speed if there's
 * someone at the wheel, rolling to a stop by itself if there isn't, and crashing into whatever's in the way. An
 * aircraft with nobody flying it comes down.
 */
function carryOn(b: Battle, v: Unit, ev: BattleEvent[]): void {
  const k = handling(v);
  const crew = riders(b, v);
  const falls = k.air && !crew.length;
  const was = speedOf(v);
  const ground = k.air ? null : new Terrain(b.city, moveProfile(v), v, vehicleSpeed(k) + 10);
  const ride = rideOn(k, poseOf(v), ground, crew.length ? 0 : falls ? k.brake : COAST);
  const speed = ride.hit ? 0 : Math.abs(ride.pose.v) <= STOPPED ? 0 : ride.pose.v;
  // Somewhere there's room for all of it, backing up along the way it went if need be.
  let at = { x: Math.floor(ride.pose.x), y: Math.floor(ride.pose.y) };
  if (!falls) {
    for (let i = ride.path.length - 1; parkError(b, v, at.x, at.y, ride.pose.h, speed); i--) {
      at = i >= 0 ? { x: Math.round(ride.path[i].x), y: Math.round(ride.path[i].y) } : { x: v.x, y: v.y };
      if (i < 0) break;
    }
  }
  ev.push({ t: 'move', id: v.id, from: { x: v.x, y: v.y }, to: { ...at }, path: ride.path });
  setPos(b, v, at);
  v.facing = ride.pose.h;
  v.speed = speed;
  v.moveLeft = 0;
  if (falls) {
    log(b, ev, strings.battle.comesDown(theVehicle(v)), v.id);
    b.actor = undefined;
    structural(b, ev, { x: at.x + 0.5, y: at.y + 0.5, r: bodyReach(v), square: false, dmg: CRASH_HURT * k.mass * was * was });
    v.health = 0;
    ev.push({ t: 'damage', id: v.id, amount: hpOf(v), health: 0 });
    knockDown(b, v, ev);
    return;
  }
  if (ride.hit) {
    const ahead = { x: Math.floor(ride.pose.x + Math.cos(ride.pose.h) * 1.5), y: Math.floor(ride.pose.y + Math.sin(ride.pose.h) * 1.5) };
    crash(b, v, ride.hit, ev, ahead);
  } else if (!crew.length) {
    log(b, ev, strings.battle.rollsOn(theVehicle(v)), v.id);
  }
}

/** It runs into something at `speed`: it and whatever it hit take the brunt, and everyone strapped in is shaken up. */
function crash(b: Battle, v: Unit, speed: number, ev: BattleEvent[], at: P): void {
  const k = vehicleKind(v);
  log(b, ev, strings.battle.crashes(theVehicle(v), kmh(speed)), v.id);
  b.actor = sideOf(v);
  structural(b, ev, { x: at.x + 0.5, y: at.y + 0.5, r: 1.5, square: false, dmg: CRASH_HURT * k.mass * speed * speed });
  for (const r of riders(b, v)) applyDamage(b, r, BELTED_HURT * speed * speed, ev);
  applyDamage(b, v, CRASH_HURT * speed * speed, ev);
  b.actor = undefined;
}

/** Whatever of this side's nobody drove this round carries on the way it was going. */
function momentum(b: Battle, side: (v: Unit) => boolean, ev: BattleEvent[]): void {
  for (const v of b.units) {
    if (v.kind === 'vehicle' && !v.down && side(v) && v.moveLeft >= 1 && Math.abs(speedOf(v)) > STOPPED) carryOn(b, v, ev);
  }
}

export const vehicleKind = (v: Unit): VehicleKind => VEHICLES[v.model ?? 'car'];

/** Wear can't take a vehicle past this: shot to pieces, it still limps along. */
export const WEAR_MAX = 0.9;

/**
 * How it handles now, worn as it is: with its engine, tyres and steering shot up it has a lower top speed, pulls
 * away and corners worse, and brakes a bit worse.
 */
export function handling(v: Unit): VehicleKind {
  const k = vehicleKind(v);
  const w = v.wear ?? 0;
  if (!w) return k;
  return { ...k, kmh: k.kmh * runningAt(w), accel: k.accel * (1 - 0.7 * w), grip: k.grip * (1 - 0.5 * w), brake: k.brake * (1 - 0.3 * w), yaw: k.yaw * (1 - 0.5 * w) };
}

/** Top speed with this much wear, as a share of what it was new. */
export const runningAt = (wear = 0): number => 1 - 0.6 * wear;
/** Its top speed now, as a share of what it was new. */
export const running = (v: Unit): number => runningAt(v.wear);
/** "the car": what the battle log calls a vehicle. */
export const theVehicle = (v: Unit): string => strings.battle.theVehicle(vehicleKind(v).noun);
/** Who's riding in `v`. */
export const riders = (b: Battle, v: Unit): Unit[] => b.units.filter((u) => u.aboard === v.id && !u.down);
const seatsLeft = (b: Battle, v: Unit): number => vehicleKind(v).seats - riders(b, v).length;
/** The vehicle `u` is riding in, if any. */
export const vehicleOf = (b: Battle, u: Unit): Unit | undefined => (u.aboard ? unitById(b, u.aboard) : undefined);

/**
 * How far `u` can still go this turn. Riders ride rather than run, so once their vehicle has moved they've no
 * movement of their own left; they can always step out of it, though, and getting to its edge costs nothing.
 */
export function moveBudget(b: Battle, u: Unit): number {
  if (u.kind === 'vehicle') return u.moveLeft >= 1 && riders(b, u).length ? driveOptions(b, u).radius : 0;
  const v = vehicleOf(b, u);
  if (!v) return u.moveLeft;
  // Going too fast to step out: they'd have to jump.
  return Math.abs(speedOf(v)) > SAFE_EXIT ? 0 : bodyReach(v) + Math.max(u.moveLeft, EXIT_STEP);
}

/** Put `u` somewhere, taking anyone riding in it along. */
function setPos(b: Battle, u: Unit, p: P): void {
  u.x = p.x;
  u.y = p.y;
  if (u.kind !== 'vehicle') return;
  for (const r of riders(b, u)) {
    r.x = p.x;
    r.y = p.y;
  }
}

/** Can `u` end a move at (x, y)? Returns an error message or null. */
export function standError(b: Battle, u: Unit, x: number, y: number): string | null {
  if (!inBounds(x, y)) return strings.battle.outOfBounds;
  if (u.kind === 'vehicle') return parkError(b, u, x, y, u.facing ?? 0, speedOf(u));
  const o = occupant(b, x, y);
  if (o && o !== u) return strings.battle.occupied;
  const kind = b.city.cell(x, y).kind;
  if (kind === 'wall') return strings.battle.wall;
  if (kind === 'open' && b.city.isWater(x, y) && !unitStats(u).aquatic) return strings.battle.waterNeedsPower;
  return b.city.ground.length ? blockedAt(b.city.ground, x, y) : null;
}

/** The terrain that reaches whoever stands at (x, y). */
export const groundAt = (b: Battle, x: number, y: number): Field[] =>
  b.city.ground.length ? fieldsAt(b.city.ground, x, y, !!b.city.inside(x, y)) : [];

/** Is (x, y) out in a glare, where nobody can hide or dodge? */
export const inGlare = (b: Battle, x: number, y: number): boolean => groundAt(b, x, y).some((f) => FIELD_INFO[f.kind].exposes);

/** Does standing at (x, y) hurt at the start of a turn (fire, lightning)? */
export const hazardAt = (b: Battle, x: number, y: number): boolean => groundAt(b, x, y).some((f) => FIELD_INFO[f.kind].hazard);

/** Nearest cell to (x, y) where `u` can stand, searching outward. */
export function findStandable(b: Battle, u: Unit, x: number, y: number, maxR = 24, within?: (x: number, y: number) => boolean): P | null {
  x = Math.round(x);
  y = Math.round(y);
  for (let r = 0; r <= maxR; r++) {
    let bestP: P | null = null;
    let bestD = Infinity;
    const consider = (dx: number, dy: number) => {
      const d = dx * dx + dy * dy;
      if (d >= bestD) return;
      const px = x + dx;
      const py = y + dy;
      if (within && !within(px, py)) return;
      if (standError(b, u, px, py)) return;
      bestD = d;
      bestP = { x: px, y: py };
    };
    if (r === 0) consider(0, 0);
    for (let i = -r; i <= r && r > 0; i++) {
      consider(i, -r);
      consider(i, r);
      if (i !== -r && i !== r) {
        consider(-r, i);
        consider(r, i);
      }
    }
    if (bestP) return bestP;
  }
  return null;
}

/** Search outward with growing steps for land; used for deployment over large distances. */
function findLandNear(b: Battle, u: Unit, p: P): P {
  for (let r = 0; r < 40_000; r = r === 0 ? 8 : r * 1.5) {
    const n = r === 0 ? 1 : 16;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      const q = findStandable(b, u, p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, 6, (x, y) => b.city.cell(x, y).kind === 'open');
      if (q) return q;
    }
  }
  return { x: Math.round(p.x), y: Math.round(p.y) };
}

// ------------------------------------------------------------------ visibility

/** How much stealth shrinks the distances at which `obs` notices `tgt`. */
function stealthDivisor(obs: Unit, tgt: Unit): number {
  const st = unitStats(tgt);
  const gap = Math.max(0, st.best.Stranger - unitStats(obs).best.Thinker);
  let k = 1;
  if (st.best.Stranger > 0) k *= Math.pow(10, gap / 4);
  if (tgt.hidden) k *= Math.pow(10, Math.max(1, gap) / 4) * 3;
  return k;
}

/** How close `obs` must be to notice `tgt` in plain sight. Big powers are loud; Strangers are quiet. */
export function detectRange(obs: Unit, tgt: Unit): number {
  return Math.max(1.5, (unitStats(obs).vision + unitStats(tgt).signature) / stealthDivisor(obs, tgt));
}

/** How close `obs` must be to hear `tgt` through walls. An engine carries a lot further than a power does. */
export function hearingRange(obs: Unit, tgt: Unit): number {
  const carries = tgt.kind === 'vehicle' ? 0.5 : 0.03;
  return Math.max(1.5, (8 + carries * unitStats(tgt).signature) / stealthDivisor(obs, tgt));
}

/**
 * A Thinker's power senses roughly where people are as far off as anyone's eyes would notice them, and exactly where
 * they are PINPOINT times closer. It knows what the buildings are like inside within its vision over LAYOUT.
 */
export const PINPOINT = 20;
export const LAYOUT = 50;

const thinks = (u: Unit): boolean => unitStats(u).best.Thinker > 0;

/** How close `obs` must be to notice `tgt` at all. A loud superhuman is felt coming whatever they're riding in. */
function noticeRange(b: Battle, obs: Unit, tgt: Unit): number {
  let range = detectRange(obs, tgt);
  if (tgt.kind === 'vehicle') for (const r of riders(b, tgt)) range = Math.max(range, detectRange(obs, r));
  return range;
}

/** How close Thinker `obs` must be to `tgt` to know exactly where it is, walls or no walls. */
export const pinpointRange = (b: Battle, obs: Unit, tgt: Unit): number => noticeRange(b, obs, tgt) / PINPOINT;

/** How close a Thinker must be to a building to know its floor plan. */
export const layoutRange = (u: Unit): number => unitStats(u).vision / LAYOUT;

/**
 * How big the squares are that Thinker `u` senses people in, when it can't tell exactly where they are: as big as
 * it can pinpoint someone quiet from, so an Analyze anywhere in the square finds them.
 */
export const blurOf = (u: Unit): number => Math.max(1, Math.round(unitStats(u).vision / PINPOINT));

/** How well a unit (or side) can target someone: direct/linked sight, heard-only (blind-fire penalty), or unaware. */
export type Awareness = 'none' | 'heard' | 'seen';

/** How close (Chebyshev, in metres) a teammate must be to hear someone shouting out a target. */
export const SHOUT_RANGE = 20;
/** Miss chance for single-target non-Heaven attacks against a target you only hear. */
export const BLIND_MISS = 0.6;
/** Maximum combined blind-fire miss and dodge chance (vehicle speed evasion is separate). */
export const MAX_DODGE = 0.6;

/** Does `o` have a direct visual line of sight on `t` from `from` (no walls, partitions, doorways, cover or mist)? */
export function hasVisual(b: Battle, o: Unit, t: Unit, from: P = o): boolean {
  if (o.down || o.kind === 'vehicle') return false;
  const d = dist(from, t);
  const range = noticeRange(b, o, t);
  if (d > range && t.revealed <= 0) return false;
  const up = aloft(b, t);
  if (aloft(b, o)) return up || skyClear(b.city, t, from, false);
  return up ? skyClear(b.city, from, t, false) : lineOfSight(b.city, from, t);
}

/** What `o` directly notices of `t` from `from` by its own senses alone (visual, Thinker pinpoint, hearing or loud shot). */
function ownAwareness(b: Battle, o: Unit, t: Unit, from: P = o): Awareness {
  if (o.down || o.kind === 'vehicle') return 'none';
  const d = dist(from, t);
  const range = noticeRange(b, o, t);
  if (d <= range / PINPOINT && thinks(o)) return 'seen';
  if (d <= range || t.revealed > 0) {
    const up = aloft(b, t);
    const vis = aloft(b, o) ? up || skyClear(b.city, t, from, false) : up ? skyClear(b.city, from, t, false) : lineOfSight(b.city, from, t);
    if (vis) return 'seen';
  }
  if (d <= Math.min(range, hearingRange(o, t))) return 'heard';
  // A loud shot/attack behind walls or cover gives away roughly where they are, within un-stealthed earshot.
  if (t.revealed > 0 && d <= unitStats(o).vision + unitStats(t).signature) return 'heard';
  return 'none';
}

/**
 * What `o` directly knows of `t` from `from`: its own senses, plus for a Master anything their drones or minions see
 * or hear.
 */
export function directAwareness(b: Battle, o: Unit, t: Unit, from: P = o): Awareness {
  let best = ownAwareness(b, o, t, from);
  if (best === 'seen') return 'seen';
  for (const m of b.units) {
    if (m.down || m.kind !== 'minion' || m.ownerId !== o.id) continue;
    const ma = ownAwareness(b, m, t);
    if (ma === 'seen') return 'seen';
    if (ma === 'heard') best = 'heard';
  }
  return best;
}

/**
 * Can `o` (standing at `from`) get a Thinker callout from allied Thinker `k`: it's `k` itself, within shouting range
 * of `k`, or a Thinker in range to read and predict `k`?
 */
export function linkedToThinker(b: Battle, o: Unit, k: Unit, from: P = o): boolean {
  if (o.down || o.kind === 'vehicle' || k.down || k.kind === 'vehicle' || !thinks(k) || !isAlly(o, k)) return false;
  if (o === k) return true;
  if (dist(from, k) <= SHOUT_RANGE) return true;
  return thinks(o) && dist(from, k) <= noticeRange(b, o, k);
}

/** All alive Thinkers on `(team, crew)` who currently have `'seen'` on `t` (direct, drone/minion, Analyze, or via another Thinker). */
function thinkersSeeing(b: Battle, team: Team, crew: number | undefined, t: Unit): Unit[] {
  const thinkers = b.units.filter((u) => u.team === team && u.crew === crew && !u.down && u.kind !== 'vehicle' && thinks(u));
  if (!thinkers.length) return [];
  const pinners = b.located[team].get(t.id);
  const seen = new Set<Unit>();
  for (const k of thinkers) {
    if (directAwareness(b, k, t) === 'seen' || pinners?.has(k.id)) seen.add(k);
  }
  if (!seen.size) return [];
  // Propagate Thinker-to-Thinker predictions within Thinker sensing range.
  let grew = true;
  while (grew) {
    grew = false;
    for (const k of thinkers) {
      if (seen.has(k)) continue;
      for (const s of seen) {
        if (dist(k, s) <= noticeRange(b, k, s)) {
          seen.add(k);
          grew = true;
          break;
        }
      }
    }
  }
  return [...seen];
}

/**
 * How well unit `o` (standing at `from`) is aware of `t`:
 * - `'seen'`: glare, direct visual, own Thinker pinpointing, Master's drone/minion sight, or a link to an allied Thinker
 *   who sees, pinpoints or analyzed `t` (within shouting range, or Thinker-to-Thinker prediction).
 * - `'heard'`: hearing through walls, loud attack behind cover, Master's drone/minion hearing, or within shouting range
 *   of a non-Thinker teammate who directly sees `t`.
 * - `'none'`: unaware (no radios).
 */
export function awarenessAt(b: Battle, o: Unit, from: P, t: Unit): Awareness {
  if (isAlly(o, t)) return 'seen';
  if (t.down || t.aboard || o.down || o.kind === 'vehicle') return 'none';
  if (inGlare(b, t.x, t.y)) return 'seen';
  let best = directAwareness(b, o, t, from);
  if (best === 'seen') return 'seen';
  if (o.team !== NEUTRAL) {
    for (const k of thinkersSeeing(b, o.team, o.crew, t)) {
      if (linkedToThinker(b, o, k, from)) return 'seen';
    }
    if (best === 'none') {
      for (const a of b.units) {
        if (a === o || a.down || a.kind === 'vehicle' || !isAlly(o, a)) continue;
        if (dist(from, a) <= SHOUT_RANGE && directAwareness(b, a, t) === 'seen') return 'heard';
      }
    }
  }
  return best;
}

/** How well unit `o` is aware of `t` from where `o` currently stands. */
export const awarenessOf = (b: Battle, o: Unit, t: Unit): Awareness => awarenessAt(b, o, o, t);

/**
 * Does `o` directly notice `t` (visual, Thinker pinpointing, drone/minion sight, hearing, or loud shot)?
 */
export function canSee(b: Battle, o: Unit, t: Unit): boolean {
  return directAwareness(b, o, t) !== 'none';
}

/** Does Thinker `o` sense that `t` is out there, if not exactly where? */
export const senses = (b: Battle, o: Unit, t: Unit): boolean =>
  !o.down && o.kind !== 'vehicle' && thinks(o) && dist(o, t) <= noticeRange(b, o, t);

/** Best awareness any alive observer on `team` currently has of `u`. */
export function teamAwareness(b: Battle, team: Side, u: Unit): Awareness {
  if (u.team === team) return 'seen';
  if (u.down || u.aboard) return 'none';
  if (inGlare(b, u.x, u.y)) return 'seen';
  // Any linked Thinker / shouting ally can only propagate sight that an alive teammate already directly has or pinned.
  if (team !== NEUTRAL) {
    const pinners = b.located[team].get(u.id);
    if (pinners?.size) {
      for (const id of pinners) {
        const k = unitById(b, id);
        if (k && !k.down && k.kind !== 'vehicle' && k.team === team && thinks(k)) return 'seen';
      }
    }
  }
  let best: Awareness = 'none';
  for (let i = 0; i < b.units.length; i++) {
    const o = b.units[i];
    if (o.team !== team || o.down || o.kind === 'vehicle') continue;
    const a = ownAwareness(b, o, u);
    if (a === 'seen') return 'seen';
    if (a === 'heard') best = 'heard';
  }
  return best;
}

export function visibleTo(b: Battle, team: Side, u: Unit): boolean {
  return teamAwareness(b, team, u) !== 'none';
}

/** Somewhere in this square there are people a Thinker senses but can't see. */
export interface Blip {
  /** The square: its corner and how big it is. */
  x: number;
  y: number;
  size: number;
  /** How many people: everyone in a vehicle counts. */
  people: number;
  /** Who they are, which the rules and the AI may know but the player may not. */
  ids: string[];
}

/** Roughly where `team`'s Thinkers sense the people it can't see are: in the smallest square any of them manages. */
export function blips(b: Battle, team: Team): Blip[] {
  const thinkers = b.units.filter((o) => o.team === team && !o.down && o.kind !== 'vehicle' && thinks(o));
  if (!thinkers.length) return [];
  const out = new Map<string, Blip>();
  for (const u of b.units) {
    if (u.team === team || u.down || u.aboard) continue;
    // Thinkers sense people, not machinery.
    const people = u.kind === 'vehicle' ? riders(b, u).length : 1;
    if (!people || visibleTo(b, team, u)) continue;
    let size = Infinity;
    for (const o of thinkers) if (senses(b, o, u)) size = Math.min(size, blurOf(o));
    if (size === Infinity) continue;
    const x = Math.floor(u.x / size) * size;
    const y = Math.floor(u.y / size) * size;
    const key = `${size}:${x}:${y}`;
    let blip = out.get(key);
    if (!blip) out.set(key, (blip = { x, y, size, people: 0, ids: [] }));
    blip.people += people;
    blip.ids.push(u.id);
  }
  return [...out.values()];
}

/** Add a building to the floor plans `team` knows; whether it didn't know it already. */
function mapBuilding(b: Battle, team: Team, bd: Building): boolean {
  if (b.mapped[team].has(bd.id)) return false;
  b.mapped[team].add(bd.id);
  return true;
}

/** Add the buildings within `r` of `p` to the floor plans `team` knows; how many it didn't know already. */
function mapAround(b: Battle, team: Team, p: P, r: number): number {
  let n = 0;
  for (const bd of buildingsInRect(p.x - r, p.y - r, p.x + r, p.y + r, b.city.seed)) if (mapBuilding(b, team, bd)) n++;
  return n;
}

/** Where each Thinker last took in the floor plans around it, so standing still doesn't mean doing it again. */
const lastMapped = new WeakMap<Unit, string>();

/**
 * Pin down everyone within `u`'s pinpointing range of `at`: `u`'s side knows exactly where they are until they next
 * move, and what the buildings they're in are like inside. Returns the people it couldn't see before, and how many
 * floor plans it learned.
 */
function pinDown(b: Battle, u: Unit, at: P): { found: Unit[]; plans: number } {
  const team = u.team as Team;
  const found: Unit[] = [];
  let plans = 0;
  for (const o of b.units) {
    if (o.team === team || o.down || o.aboard || dist(at, o) > pinpointRange(b, u, o)) continue;
    if (awarenessOf(b, u, o) !== 'seen' && (o.kind !== 'vehicle' || riders(b, o).length)) found.push(o);
    let pinners = b.located[team].get(o.id);
    if (!pinners) b.located[team].set(o.id, (pinners = new Set()));
    pinners.add(u.id);
    const bd = b.city.inside(o.x, o.y);
    if (bd && mapBuilding(b, team, bd)) plans++;
  }
  return { found, plans };
}

/** Does `team` know what room `room` of `bd` is like: its Thinkers mapped the building, or someone has seen into it? */
export const knowsRoom = (b: Battle, team: Team, bd: Building, room: number): boolean =>
  b.mapped[team].has(bd.id) || !!b.rooms[team].get(bd.id)?.has(room);

/** The rooms of `bd` beside its cell (x, y): either side of a doorway, a breach or a wall. */
function roomsBeside(bd: Building, x: number, y: number): number[] {
  const out: number[] = [];
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < bd.x0 || ny < bd.y0 || nx >= bd.x1 || ny >= bd.y1) continue;
      const r = roomAt(bd, nx, ny);
      if (r >= 0 && !out.includes(r)) out.push(r);
    }
  }
  return out;
}

/**
 * Does `team` know what's at the cell (x, y) of `bd`? Everyone can see the outside walls, and what's left once it's
 * come down; inside, it takes knowing the room, or for a wall or a doorway, a room beside it.
 */
export function knowsCell(b: Battle, team: Team, bd: Building, x: number, y: number): boolean {
  if (b.mapped[team].has(bd.id) || onRing(bd, x, y) || b.city.collapsed(bd)) return true;
  const known = b.rooms[team].get(bd.id);
  if (!known) return false;
  const r = roomAt(bd, x, y);
  return r >= 0 ? known.has(r) : roomsBeside(bd, x, y).some((k) => known.has(k));
}

/** The stretches of `bd`'s inside `team` doesn't know, row by row: x0, y, x1 for each, x1 not included. */
export function unknownRuns(b: Battle, team: Team, bd: Building): number[] {
  const runs: number[] = [];
  for (let y = bd.y0 + 1; y < bd.y1 - 1; y++) {
    let start: number | null = null;
    for (let x = bd.x0 + 1; x <= bd.x1 - 1; x++) {
      const hidden = x < bd.x1 - 1 && !knowsCell(b, team, bd, x, y);
      if (hidden && start === null) start = x;
      else if (!hidden && start !== null) {
        runs.push(start, y, x);
        start = null;
      }
    }
  }
  return runs;
}

/** `team` has seen into room `room` of `bd`. */
function seeRoom(b: Battle, team: Team, bd: Building, room: number): void {
  if (b.mapped[team].has(bd.id)) return;
  let known = b.rooms[team].get(bd.id);
  if (!known) b.rooms[team].set(bd.id, (known = new Set()));
  known.add(room);
}

/** Whoever is at (x, y) sees the room they're in, or the rooms either side of the doorway or breach they're standing in. */
function seeFrom(b: Battle, team: Team, x: number, y: number): void {
  const bd = b.city.inside(x, y);
  if (!bd) return;
  const r = roomAt(bd, x, y);
  if (r >= 0) seeRoom(b, team, bd, r);
  else for (const k of roomsBeside(bd, x, y)) seeRoom(b, team, bd, k);
}

/** How far off anyone can make out a room through a breach in its walls. */
const LOOK_IN = 100;
/** Sight lines `lookAround` tries at most, nearest breaches first. */
const LOOKS = 48;

/** By city, the holes knocked in each building's walls, doorways and partitions, and the damage on it when they were found. */
const breachCache = new WeakMap<CityState, { rev: number; map: Map<string, { dmg: number; holes: P[] }> }>();

function holesIn(city: CityState, bd: Building): P[] {
  const dmg = city.hits.length ? city.damageOn(bd) : 0;
  if (!dmg) return [];
  let entry = breachCache.get(city);
  if (!entry || entry.rev !== city.rev) {
    entry = { rev: city.rev, map: new Map() };
    breachCache.set(city, entry);
  }
  const cache = entry.map;
  const c = cache.get(bd.id);
  if (c && c.dmg === dmg) return c.holes;
  const holes: P[] = [];
  if (!city.collapsed(bd)) {
    const { parts } = planOf(bd);
    for (let y = bd.y0, i = 0; y < bd.y1; y++) {
      for (let x = bd.x0; x < bd.x1; x++, i++) if (parts[i] !== Part.Floor && city.wallBroken(bd, x, y)) holes.push({ x, y });
    }
  }
  cache.set(bd.id, { dmg, holes });
  return holes;
}

/**
 * `u`'s side sees into the room `u` is in, or either side of the doorway or breach it's in, and into any room nearby
 * it can see the floor of through a breach.
 */
function lookAround(b: Battle, u: Unit): void {
  const team = u.team as Team;
  seeFrom(b, team, u.x, u.y);
  if (!b.city.hits.length) return;
  const looks: { bd: Building; room: number; floor: P; d: number }[] = [];
  for (const bd of buildingsInRect(u.x - LOOK_IN, u.y - LOOK_IN, u.x + LOOK_IN, u.y + LOOK_IN, b.city.seed)) {
    if (b.mapped[team].has(bd.id)) continue;
    for (const h of holesIn(b.city, bd)) {
      // The floor right behind the breach, in any room on either side of it we haven't seen.
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const f = { x: h.x + dx, y: h.y + dy };
          if (f.x < bd.x0 || f.y < bd.y0 || f.x >= bd.x1 || f.y >= bd.y1) continue;
          const room = roomAt(bd, f.x, f.y);
          if (room >= 0 && !knowsRoom(b, team, bd, room)) looks.push({ bd, room, floor: f, d: dist(u, f) });
        }
      }
    }
  }
  looks.sort((p, q) => p.d - q.d);
  let tries = 0;
  for (const l of looks) {
    if (knowsRoom(b, team, l.bd, l.room)) continue;
    if (++tries > LOOKS) break;
    if (lineOfSight(b.city, u, l.floor)) seeRoom(b, team, l.bd, l.room);
  }
}

/** Where each unit last looked around, and how many hits the city had taken then. */
const lastLooked = new WeakMap<Unit, string>();

/**
 * The cells of a route along which `u` is inside a building, seeing the rooms it goes through. Walking, that's all of
 * them. A Mover could be flying over the buildings on the way or passing through their walls, so only the last
 * stretch counts, inside the building it ends up in: however it got in, it's under that roof.
 */
function roomsOnTheWay(b: Battle, u: Unit, path: P[], to: P): P[] {
  const cells = [...cellsAlong(path)];
  if (!moveProfile(u).fly) return cells;
  const bd = b.city.inside(to.x, to.y);
  if (!bd) return [];
  let i = cells.length;
  while (i > 0 && cells[i - 1].x >= bd.x0 && cells[i - 1].x < bd.x1 && cells[i - 1].y >= bd.y0 && cells[i - 1].y < bd.y1) i--;
  return cells.slice(i);
}

/** Every cell along a route's straight legs. */
function* cellsAlong(path: P[]): Generator<P> {
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1];
    const c = path[i];
    const n = Math.max(1, Math.abs(c.x - a.x), Math.abs(c.y - a.y));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) yield { x: Math.round(a.x + ((c.x - a.x) * k) / n), y: Math.round(a.y + ((c.y - a.y) * k) / n) };
  }
}

export function updateSightings(b: Battle, ev?: BattleEvent[]): void {
  for (const team of [0, 1] as Team[]) {
    const seen = b.lastSeen[team];
    for (const u of b.units) {
      if (u.team === team || u.team === NEUTRAL) continue;
      if (u.down) seen.delete(u.id);
      else if (visibleTo(b, team, u)) seen.set(u.id, { x: u.x, y: u.y, turn: b.turn });
    }
  }
  // Thinkers know what the buildings around them are like inside.
  for (const u of b.units) {
    if (u.down || u.team === NEUTRAL || u.kind === 'vehicle' || !thinks(u)) continue;
    const r = Math.floor(layoutRange(u));
    const key = `${u.x},${u.y},${r}`;
    if (lastMapped.get(u) === key) continue;
    lastMapped.set(u, key);
    mapAround(b, u.team, u, r);
  }
  // Everyone sees the room they're in, and through breaches into rooms nearby.
  for (const u of b.units) {
    if (u.down || u.aboard || u.team === NEUTRAL || u.kind === 'vehicle') continue;
    const key = `${u.x},${u.y},${b.city.hits.length}`;
    if (lastLooked.get(u) === key) continue;
    lastLooked.set(u, key);
    lookAround(b, u);
  }
  if (b.lastSeen[1].size) raiseAlarm(b, ev);
}

/** The villains realise the heroes are here, and stop what they were doing. */
function raiseAlarm(b: Battle, ev?: BattleEvent[]): void {
  if (!b.scene || b.scene.alerted) return;
  b.scene.alerted = true;
  const text = strings.battle.alarm;
  if (ev) log(b, ev, text);
  else b.log.push(text);
}

/** Is this villain still busy with the job, not yet aware of the heroes? */
export const onTheJob = (b: Battle, u: Unit): boolean => u.team === 1 && !!b.scene && !b.scene.alerted;

/** Is `a` out to get `o`? Any foe, except that villains still on the job only go after the rival crew, if there is one. */
export const goesAfter = (b: Battle, a: Unit, o: Unit): boolean => isFoe(a, o) && (o.team === a.team || !onTheJob(b, a));

// ------------------------------------------------------------------ actions

export const minionCap = (rating: number): number => 1 + Math.floor(rating / 3);
const turretCap = (rating: number): number => 1 + Math.floor(rating / 5);

const ownedBy = (b: Battle, u: Unit, kind: Unit['kind']): Unit[] =>
  b.units.filter((m) => !m.down && m.ownerId === u.id && m.kind === kind);
/** The minions one of `u`'s Master powers is keeping going: a power and a drone kit each have their own. */
const minionsOf = (b: Battle, u: Unit, p: Power): Unit[] => ownedBy(b, u, 'minion').filter((m) => m.fromPower === p.id);

/** The turret `u` builds with Tinker power `p`, at `at` but not yet on the field. A probe uses up no ids. */
function turretFor(b: Battle, u: Unit, p: Power, at: P, probe = false): Unit {
  return newUnit(b, {
    id: probe ? 'probe' : undefined,
    name: strings.battle.turret(u.name), team: u.team, crew: u.crew, kind: 'turret', ownerId: u.id, x: at.x, y: at.y,
    powers: [{ id: `turret-${b.nextId}`, cls: 'Blaster', rating: Math.max(1, p.rating - 1), element: p.element, subelement: p.subelement, desc: strings.battle.turretPower }],
  });
}

/** Why `u` can't set a turret from Tinker power `p` down at (x, y), wherever they stand, or null if it can. */
export function turretSpotError(b: Battle, u: Unit, p: Power, x: number, y: number): string | null {
  const err = standError(b, turretFor(b, u, p, { x, y }, true), x, y);
  return err === strings.battle.waterNeedsPower ? strings.battle.water : err;
}

/** The nearest spot to (x, y), within `maxR`, where `u` could set down a turret from Tinker power `p`. */
export const turretSpotNear = (b: Battle, u: Unit, p: Power, x: number, y: number, maxR: number): P | null =>
  findStandable(b, turretFor(b, u, p, { x, y }, true), x, y, maxR);

const effectLine = (e: Element, chance: number): string =>
  strings.actions.effect(strings.elements[e].effectName, Math.round(chance * 100), strings.elements[e].effectDesc);

export function actionsFor(b: Battle, u: Unit): ActionDef[] {
  if (u.kind === 'vehicle') return [];
  const ps = effectivePowers(u);
  const st = unitStats(u);
  const out: ActionDef[] = [];
  // Weapons go by their name; armour just hits harder.
  const { actions } = strings;
  const label = (p: Power): string => actions.label(p.gear && p.cls !== 'Brute' ? gearName(p.gear) : actions.verbs[p.cls]!, p.rating);
  const melee = (p: Power, mult: number, proc: number): ActionDef => ({
    id: `melee:${p.id}`, kind: 'melee', label: label(p), power: p, rating: p.rating,
    element: p.element, range: 1, mult, proc, target: 'enemy',
    desc: actions.melee(formatNum(S.damageFor(p.rating) * mult), effectLine(p.element, proc)),
  });
  for (const p of ps) {
    switch (p.cls) {
      case 'Brute':
        out.push(melee(p, 1, 0.5));
        break;
      case 'Striker':
        out.push(melee(p, 1.3, 1));
        break;
      case 'Blaster':
        out.push({
          id: `ranged:${p.id}`, kind: 'ranged', label: label(p), power: p, rating: p.rating, element: p.element,
          range: S.blastRange(p.rating), mult: 0.8, proc: 0.35, target: 'enemy',
          desc: actions.ranged(formatNum(S.damageFor(p.rating) * 0.8), formatMeters(S.blastRange(p.rating)), effectLine(p.element, 0.35)),
        });
        break;
      case 'Shaker': {
        const field = FIELD_INFO[FIELD_OF[p.element]];
        const lasts = field.turns ? actions.forTurns(field.turns(p.rating)) : actions.forGood;
        out.push({
          id: `aoe:${p.id}`, kind: 'aoe', label: label(p), power: p, rating: p.rating, element: p.element,
          range: S.shakeRange(p.rating), radius: S.shakeRadius(p.rating), mult: SHAKE_MULT, proc: 0.25, target: 'point',
          desc: actions.shake(formatMeters(S.shakeRadius(p.rating)), formatMeters(S.shakeRange(p.rating)), formatNum(S.damageFor(p.rating) * SHAKE_MULT), lasts, field.rules, effectLine(p.element, 0.25)),
        });
        break;
      }
      case 'Master': {
        const have = minionsOf(b, u, p).length;
        if (have < minionCap(p.rating)) {
          const n = minionCap(p.rating) - have;
          const template = strings.list((p.sub ?? []).map(powerTitle));
          out.push({
            id: `summon:${p.id}`, kind: 'summon', label: p.gear ? label(p) : actions.label(actions.summon, p.rating), power: p, rating: p.rating, element: p.element,
            range: 0, target: 'self',
            desc: p.gear ? actions.drones(n, template) : actions.minions(n, template),
          });
        }
        break;
      }
      case 'Tinker': {
        const have = ownedBy(b, u, 'turret').length;
        if (have < turretCap(p.rating)) {
          out.push({
            id: `turret:${p.id}`, kind: 'turret', label: actions.label(actions.turret, p.rating), power: p, rating: p.rating, element: p.element,
            range: 1, target: 'point',
            desc: actions.turretDesc(powerTitle({ cls: 'Blaster', element: p.element, subelement: p.subelement, rating: Math.max(1, p.rating - 1) })),
          });
        }
        break;
      }
      case 'Thinker': {
        const area = blurOf(u);
        out.push({
          id: `analyze:${p.id}`, kind: 'analyze', label: actions.label(actions.analyze, p.rating), power: p, rating: p.rating, element: p.element,
          range: Math.round(st.vision), radius: area, target: 'enemy',
          desc: actions.analyzeDesc(formatMeters(area), formatMeters(st.vision), formatMeters(layoutRange(u)), Math.round(analyzeBonus(p.rating) * 100)),
        });
        break;
      }
      case 'Trump': {
        const v = p.variant ?? 'suppress';
        if (v === 'mimic' && u.mimic) break;
        out.push({
          id: `${v}:${p.id}`, kind: v, label: actions.label(actions[v], p.rating), power: p, rating: p.rating,
          element: p.element, range: S.trumpRange(p.rating), target: v === 'empower' ? 'ally' : v === 'mimic' ? 'other' : 'enemy',
          desc: actions.trump(strings.powers.trumpRules[v], formatMeters(S.trumpRange(p.rating)), v === 'suppress' ? suppressAmount(p.rating) : v === 'empower' ? empowerAmount(p.rating) : p.rating),
        });
        break;
      }
      case 'Stranger':
        if (!u.hidden) {
          out.push({
            id: `vanish:${p.id}`, kind: 'vanish', label: actions.label(actions.vanish, p.rating), power: p, rating: p.rating, element: p.element,
            range: 0, target: 'self', desc: actions.vanishDesc,
          });
        }
        break;
      case 'Breaker':
        if (!u.breaker) {
          out.push({
            id: `breaker:${p.id}`, kind: 'breaker', label: actions.label(actions.break, p.rating), power: p, rating: p.rating, element: p.element,
            range: 0, target: 'self', desc: actions.breaker(strings.list((p.sub ?? []).map(powerTitle))),
          });
        }
        break;
      case 'Changer':
        if (!u.changed) {
          out.push({
            id: `changer:${p.id}`, kind: 'changer', label: actions.label(actions.transform, p.rating), power: p, rating: p.rating, element: p.element,
            range: 0, target: 'self', desc: actions.changer(strings.list((p.sub ?? []).map(powerTitle))),
          });
        }
        break;
      case 'Mover':
        break;
    }
  }
  // Turrets and drones are machines, with no fists to punch with.
  if (u.kind !== 'turret' && !isDrone(u) && !out.some((a) => a.kind === 'melee')) {
    out.unshift({
      id: 'melee:punch', kind: 'melee', label: actions.punch, rating: 2, range: 1, mult: 1, proc: 0, target: 'enemy',
      desc: actions.punchDesc(formatNum(S.damageFor(2))),
    });
  }
  return out;
}

export const analyzeBonus = (r: number): number => 0.2 + 0.03 * r;
export const suppressAmount = (r: number): number => Math.ceil(r / 3);
export const empowerAmount = (r: number): number => Math.ceil(r / 4);

/** Why `u` can't do `a` to `t` from where it stands, or null if it can. */
export function targetError(b: Battle, u: Unit, a: ActionDef, t: Target): string | null {
  if (u.acted) return strings.battle.acted;
  if (u.aboard) return strings.battle.getOutFirst(theVehicle(vehicleOf(b, u) ?? u));
  if (a.target === 'self') return null;
  const attack = a.kind === 'melee' || a.kind === 'ranged';
  // An attack with nobody to aim at hits a wall; an Analyze with nobody to aim at looks around a spot.
  if (a.target === 'point' || ((attack || a.kind === 'analyze') && !t.unit)) {
    if (t.x === undefined || t.y === undefined) return strings.battle.pickPoint;
    if (S.cheb(u.x, u.y, t.x, t.y) > a.range) return strings.battle.outOfRange;
    if (attack) {
      const kind = b.city.cell(t.x, t.y).kind;
      if (kind !== 'wall' && kind !== 'door' && !b.city.coverStanding(t.x, t.y)) return strings.battle.pickWall;
      if (a.kind === 'ranged') return shotError(b, u, { x: t.x, y: t.y });
    }
    return a.kind === 'turret' ? turretSpotError(b, u, a.power!, t.x, t.y) : null;
  }
  const v = t.unit;
  if (!v || v.down) return strings.battle.pickTarget;
  if (v.aboard) return strings.battle.inside(v.name, theVehicle(vehicleOf(b, v) ?? v));
  if (v.kind === 'vehicle' && !attack) return strings.battle.pickPerson;
  if (a.target === 'enemy' && isAlly(u, v)) return strings.battle.pickEnemy;
  if (a.target === 'ally' && !isAlly(u, v)) return strings.battle.pickAlly;
  if (a.target === 'other' && v === u) return strings.battle.pickOther;
  if ((a.kind === 'suppress' || a.kind === 'empower' || a.kind === 'mimic') && !trumpAffected(v)) {
    return strings.battle.unaffected;
  }
  if (!isAlly(u, v) && awarenessOf(b, u, v) === 'none') return strings.battle.cantSee;
  if (reachDist(u, v) > a.range) return strings.battle.outOfRange;
  return a.kind === 'ranged' ? shotError(b, u, v) : null;
}

/**
 * Shots go through trees, hedges and fences, so a target someone else has spotted can be hit through them. An aircraft
 * up in the air can be hit over the rooftops from anywhere out of doors (see skyClear).
 */
function shotError(b: Battle, from: P, to: P): string | null {
  const up = aloft(b, to);
  if (!(up ? skyClear(b.city, from, to, true) : lineClear(b.city, from, to))) return strings.battle.noLineOfFire;
  if (!lineOfFire(b.city, from, to, up)) return strings.battle.gale;
  return null;
}

export interface Approach extends P {
  /** Route to take first, or null if already in position. */
  path: PathResult | null;
}

/** How far from where it stands `approachFor` tries every spot; beyond that it tries a grid about this many spots across. */
const APPROACH_SEARCH = 40;
/** Fast movers try every spot only this close, for a sidestep; the grid covers the rest of their move. */
const APPROACH_NEAR = 10;
/** Walkers moving at most this far flood their whole move to see which grid spots they can actually get to. */
const APPROACH_FLOOD = 150;

/**
 * How hard to look for a route on the player's orders: long walks get a long
 * search that settles for a nearly cheapest route (see findPath). The AI makes
 * do with the cheapest route a quick search can find, to keep its turns quick.
 */
export const ORDERS: PathOpts = { exactNodes: 20_000, nodeLimit: 100_000 };
/** The AI's search for a route to a spot to attack from. */
const AI_APPROACH: PathOpts = { nodeLimit: 15_000 };
/** Cells the search for a spot to attack from may look at in all, on the player's orders. */
const ORDERS_APPROACH = 100_000;

/**
 * Where `u` should move so that `a` can reach the target point (in range, and
 * with line of sight for ranged attacks), or null if it can't this turn.
 * Prefers the spot that costs the least movement. `orders`: it's for the
 * player, who gets a longer search (see ORDERS).
 */
export function approachFor(b: Battle, u: Unit, a: ActionDef, tp: P, orders = false): Approach | null {
  const los = a.kind === 'ranged';
  // A vehicle can be reached anywhere along its body.
  const body = vehicleAt(tp);
  const tgt = 'team' in tp ? (tp as Unit) : undefined;
  const needAware = !!tgt && !isAlly(u, tgt);
  const near = (x: number, y: number) => (body ? reachDist({ x, y }, body) : S.cheb(x, y, tp.x, tp.y)) <= a.range;
  const up = los && aloft(b, tp);
  const fits = (x: number, y: number) =>
    near(x, y) && (!los || lineOfFire(b.city, { x, y }, tp, up)) && (!needAware || awarenessAt(b, u, { x, y }, tgt!) !== 'none');
  // Riders get out first: nobody fights from inside a vehicle, and nobody steps out of one going at speed.
  if (u.aboard && Math.abs(speedOf(vehicleOf(b, u) ?? u)) > SAFE_EXIT) return null;
  if (!u.aboard && fits(u.x, u.y)) return { x: u.x, y: u.y, path: null };
  const budget = moveBudget(b, u);
  const d = body ? reachDist(u, body) : dist(u, tp);
  if (d - a.range > budget) return null;
  const prof = moveProfile(u);
  const moveMin = prof.fly ? S.euclid : S.octile;
  const walk: PathOpts = orders ? { ...ORDERS, budget: { nodes: ORDERS_APPROACH } } : AI_APPROACH;
  let tries = 0;
  // Walkers can't always get as far as the crow flies; once a grid spot is worth reaching, flood the whole move
  // so the grid doesn't waste path searches on spots they can't get to this turn.
  let far: Flood | undefined;
  const reaches = (c: P): boolean => {
    if (prof.fly || budget > APPROACH_FLOOD) return true;
    far ??= flood(b.city, prof, u, budget);
    const fx = c.x - far.x0;
    const fy = c.y - far.y0;
    return fx >= 0 && fy >= 0 && fx < far.size && fy < far.size && far.cost[fy * far.size + fx] >= 0;
  };
  const route = (c: P, known: boolean): Approach | null => {
    if (standError(b, u, c.x, c.y) || !fits(c.x, c.y) || (!known && !reaches(c))) return null;
    tries++;
    const path = findPath(b.city, prof, u, c, budget, walk);
    return path && { x: c.x, y: c.y, path };
  };
  // Spots within this many metres that `u` can reach for no more movement than that have been tried already.
  let searched = -1;
  let tried: Uint8Array | undefined;
  const fresh = (c: P) => S.cheb(c.x, c.y, u.x, u.y) > searched || !tried![(c.y - u.y + searched) * (2 * searched + 1) + c.x - u.x + searched];
  const candidates: P[] = [];
  if (a.range <= 1 && body) {
    // All the way round it.
    const seen = new Set<string>();
    for (const c of bodyOf(body)) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const q = { x: c.x + dx, y: c.y + dy };
          const key = `${q.x},${q.y}`;
          if (seen.has(key) || covers(body, q.x, q.y)) continue;
          seen.add(key);
          candidates.push(q);
        }
      }
    }
  } else if (a.range <= 1) {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) candidates.push({ x: tp.x + dx, y: tp.y + dy });
  } else {
    // Every spot a short move reaches, cheapest first, so a step round a corner for a clear shot isn't missed.
    const searchedBudget = budget > 2 * APPROACH_SEARCH ? APPROACH_NEAR : Math.min(budget, APPROACH_SEARCH);
    searched = Math.floor(searchedBudget);
    tried = new Uint8Array((2 * searched + 1) ** 2);
    for (const c of reachable(b.city, prof, u, searchedBudget)) {
      tried[(c.y - u.y + searched) * (2 * searched + 1) + c.x - u.x + searched] = 1;
      if (!near(c.x, c.y)) continue;
      const at = route(c, true);
      if (at) return at;
      if (tries >= 6) return null;
    }
    if (searchedBudget >= budget - 1e-9) return null;
    // Further than that, try a grid over the ground that's both within reach and within range.
    const m = Math.floor(budget);
    const r = Math.floor(a.range) + (body ? bodyReach(body) : 0);
    const x0 = Math.max(u.x - m, tp.x - r);
    const x1 = Math.min(u.x + m, tp.x + r);
    const y0 = Math.max(u.y - m, tp.y - r);
    const y1 = Math.min(u.y + m, tp.y + r);
    const step = Math.max(1, Math.ceil(Math.max(x1 - x0, y1 - y0) / APPROACH_SEARCH));
    for (let x = x0; x <= x1; x += step) for (let y = y0; y <= y1; y += step) candidates.push({ x, y });
  }
  const options = candidates
    .filter((c) => moveMin(c.x, c.y, u.x, u.y) <= budget + 1e-9 && fresh(c))
    .sort((p, q) => moveMin(p.x, p.y, u.x, u.y) - moveMin(q.x, q.y, u.x, u.y));
  for (const c of options) {
    const at = route(c, searched < 0);
    if (at) return at;
    if (tries >= 6) break;
  }
  return null;
}

/** The melee and ranged attacks `u` can make on `t` this turn, moving into reach first if need be. `orders`: as for approachFor. */
export const attacksOn = (b: Battle, u: Unit, t: Unit, orders = false): ActionDef[] =>
  actionsFor(b, u).filter((a) => (a.kind === 'melee' || a.kind === 'ranged') && approachFor(b, u, a, t, orders));

/** The one of `options` that hits hardest. */
export const hardest = (options: ActionDef[]): ActionDef =>
  options.reduce((x, y) => (S.damageFor(y.rating) * (y.mult ?? 1) > S.damageFor(x.rating) * (x.mult ?? 1) ? y : x));

// ------------------------------------------------------------------ execution

/** Log a line. `ids` are the units involved, actor first, so the UI can hide what the player can't see. */
function log(b: Battle, ev: BattleEvent[], text: string, ...ids: string[]): void {
  b.log.push(text);
  ev.push({ t: 'log', text, ids });
}

/**
 * Route `u` would take to `to` this turn on the player's orders, or null if it can't get there. A vehicle arrives as
 * `prefer` says.
 */
export function routeTo(b: Battle, u: Unit, to: P, prefer: Arrival = 'slow'): PathResult | null {
  if (u.kind === 'vehicle') return driveRoute(b, u, to, prefer);
  return findPath(b.city, moveProfile(u), u, to, moveBudget(b, u), ORDERS);
}

/** Move `u` to `to`. A vehicle takes its riders with it; a rider moving gets out of their vehicle. */
export function moveUnit(b: Battle, u: Unit, to: P, route?: PathResult | null): BattleEvent[] {
  if (u.kind === 'vehicle') {
    if (!riders(b, u).length) throw new Error(strings.battle.nobodyToDrive(theVehicle(u)));
    if (u.moveLeft < 1) throw new Error(strings.battle.alreadyMoved(theVehicle(u)));
    const r = route && 'end' in route ? (route as DriveRoute) : driveRoute(b, u, to);
    if (!r) throw new Error(strings.battle.cantGetThere(theVehicle(u)));
    return driveAlong(b, u, r);
  }
  const ride = vehicleOf(b, u);
  if (ride && Math.abs(speedOf(ride)) > SAFE_EXIT) throw new Error(strings.battle.tooFastToStepOut(theVehicle(ride)));
  const err = standError(b, u, to.x, to.y);
  if (err) throw new Error(err);
  const r = route ?? routeTo(b, u, to);
  if (!r) {
    const minCost = moveProfile(u).fly ? S.euclid(u.x, u.y, to.x, to.y) : S.octile(u.x, u.y, to.x, to.y);
    throw new Error(minCost > moveBudget(b, u) + 1e-9 ? strings.battle.tooFar : strings.battle.noWay);
  }
  const from = { x: u.x, y: u.y };
  const path = r.path.length > 2 ? r.path.map((p) => ({ x: p.x, y: p.y })) : undefined;
  const v = vehicleOf(b, u);
  const ev: BattleEvent[] = [
    v ? { t: 'alight', id: u.id, vehicleId: v.id, from, to: { x: to.x, y: to.y }, path } : { t: 'move', id: u.id, from, to: { x: to.x, y: to.y }, path },
  ];
  // Getting from the middle of a vehicle to its edge costs nothing.
  u.moveLeft = Math.max(0, u.moveLeft - Math.max(0, r.cost - (v ? bodyReach(v) : 0)));
  if (v) {
    u.aboard = undefined;
    log(b, ev, strings.battle.getsOut(u.name, theVehicle(v)), u.id);
  }
  if (u.team !== NEUTRAL) for (const c of roomsOnTheWay(b, u, r.path, to)) seeFrom(b, u.team, c.x, c.y);
  setPos(b, u, to);
  if (r.breaks.length) {
    const power = wallBreakPower(u);
    b.actor = sideOf(u);
    for (const c of r.breaks) structural(b, ev, { x: c.x + 0.5, y: c.y + 0.5, r: 1, square: true, dmg: power });
    b.actor = undefined;
    log(b, ev, strings.battle.smashesThrough(u.name, r.breaks.length), u.id);
  }
  b.version++;
  updateSightings(b, ev);
  return ev;
}

/** Only look at buildings near an impact: a rating-10 Shaker zone can span the whole city. */
const NEAR_HIT = 600;

/** The buildings near enough a hit to take its damage. */
const touchedBy = (city: CityState, hit: StructHit): Building[] => {
  const R = Math.min(hit.r, NEAR_HIT);
  return buildingsInRect(hit.x - R, hit.y - R, hit.x + R, hit.y + R, city.seed, 5_000).filter((bd) => touchesRect(hit, bd));
};

/** Where an area attack lands on the city, aimed at `at`. */
const aoeHit = (u: Unit, a: ActionDef, at: P): StructHit =>
  ({ x: at.x + 0.5, y: at.y + 0.5, r: (a.radius ?? 1) + 0.5, square: true, dmg: S.damageFor(a.rating) * (a.mult ?? 1) * structMult(u, a) });

/** How many buildings an area attack aimed at `at` would bring down, for the targeting preview. */
export function wouldTopple(b: Battle, u: Unit, a: ActionDef, at: P): number {
  const hit = aoeHit(u, a, at);
  return touchedBy(b.city, hit).filter((bd) => {
    const dmg = b.city.damageOn(bd);
    return dmg < bd.structHp && dmg + hit.dmg >= bd.structHp;
  }).length;
}

/**
 * Damage the city. Buildings whose accumulated damage passes their structure HP
 * collapse, crushing anyone sheltering inside.
 */
function structural(b: Battle, ev: BattleEvent[], hit: StructHit): void {
  if (hit.dmg <= 0) return;
  const city = b.city;
  const sheltering = alive(b)
    .map((u) => ({ u, bd: city.inside(u.x, u.y) }))
    .filter((s) => s.bd && touchesRect(hit, s.bd));
  city.addHit(hit);
  ev.push({ t: 'struct', count: city.hits.length });
  const touched = touchedBy(city, hit);
  let fell = 0;
  let breach: P | null = null;
  for (const bd of touched) {
    const dmg = city.damageOn(bd);
    if (dmg >= bd.structHp) {
      if (dmg - hit.dmg < bd.structHp) {
        if (++fell <= 24) ev.push({ t: 'collapse', x0: bd.x0, y0: bd.y0, x1: bd.x1, y1: bd.y1, height: bd.height });
        if (b.actor !== undefined) b.razed[b.actor].push(bd);
      }
      continue;
    }
    if (breach) continue;
    // The wall cell nearest the impact: keep an interior wall, partition or door if hit directly.
    let wx = Math.max(bd.x0, Math.min(bd.x1 - 1, Math.floor(hit.x)));
    let wy = Math.max(bd.y0, Math.min(bd.y1 - 1, Math.floor(hit.y)));
    if (partAt(bd, wx, wy) === Part.Floor) {
      const toEdge = [wx - bd.x0, bd.x1 - 1 - wx, wy - bd.y0, bd.y1 - 1 - wy];
      const m = toEdge.indexOf(Math.min(...toEdge));
      if (m === 0) wx = bd.x0;
      else if (m === 1) wx = bd.x1 - 1;
      else if (m === 2) wy = bd.y0;
      else wy = bd.y1 - 1;
    }
    if (hitCovers(hit, wx, wy)) {
      const hp = city.wallHpAt(bd, wx, wy);
      const dmgAt = city.damageAt(wx, wy);
      if (dmgAt >= hp && dmgAt - hit.dmg < hp) breach = { x: wx, y: wy };
    }
  }
  if (breach) ev.push({ t: 'breach', ...breach });
  b.toppled += fell;
  if (fell) {
    const wide = hit.r > NEAR_HIT;
    log(b, ev, fell === 1 && !wide ? strings.battle.collapses : strings.battle.manyCollapse(fell, wide ? formatMeters(2 * hit.r) : null));
  }
  for (const { u, bd } of sheltering) {
    if (u.down || !city.collapsed(bd!)) continue;
    const crush = S.damageFor(4 + bd!.height / 15);
    log(b, ev, strings.battle.caughtInCollapse(u.name), u.id);
    applyDamage(b, u, crush, ev);
  }
}

/** A fresh unit; it takes the next free id unless given one. */
function newUnit(b: Battle, partial: Omit<Unit, 'id' | 'statuses' | 'moveLeft' | 'acted' | 'hidden' | 'revealed' | 'down' | 'known' | 'analyzed' | 'breaker' | 'changed' | 'health'> & { id?: string }): Unit {
  return {
    statuses: [], moveLeft: 0, acted: true, hidden: false, revealed: 0, down: false,
    known: new Set(), analyzed: false, breaker: false, changed: false, health: 1, ...partial, id: partial.id ?? `u${b.nextId++}`,
  };
}

function knockDown(b: Battle, u: Unit, ev: BattleEvent[]): void {
  if (u.down) return;
  u.down = true;
  u.health = 0;
  if (u.kind === 'civilian') u.harmedBy = b.actor;
  ev.push({ t: 'down', id: u.id });
  if (u.kind === 'vehicle') {
    const broken = u.id === b.scene?.prize && b.actor === 1;
    log(b, ev, broken ? strings.battle.brokenInto(theVehicle(u)) : strings.battle.wrecked(theVehicle(u)), u.id);
    wreck(b, u, ev);
    return;
  }
  log(b, ev, (u.kind === 'minion' || u.kind === 'turret' ? strings.battle.destroyed : u.kind === 'civilian' ? strings.battle.badlyHurt : strings.battle.down)(u.name), u.id);
  for (const m of b.units) {
    if (m.ownerId === u.id && !m.down) {
      m.down = true;
      ev.push({ t: 'down', id: m.id });
    }
  }
}

export const capital = (s: string): string => s[0].toUpperCase() + s.slice(1);

/** Everyone in a wrecked vehicle is thrown out of it, hurt by the crash, and if it was going at speed, flung. */
function wreck(b: Battle, v: Unit, ev: BattleEvent[]): void {
  const hurt = vehicleKind(v).crash;
  const fast = Math.abs(speedOf(v)) > SAFE_EXIT;
  for (const r of riders(b, v)) {
    log(b, ev, strings.battle.thrownFromWreck(r.name), r.id);
    if (fast) {
      fling(b, r, v, ev);
    } else {
      r.aboard = undefined;
      const from = { x: v.x, y: v.y };
      const to = findStandable(b, r, v.x, v.y, bodyReach(v) + 6) ?? from;
      ev.push({ t: 'alight', id: r.id, vehicleId: v.id, from, to });
      setPos(b, r, to);
    }
    if (!r.down) applyDamage(b, r, S.damageFor(hurt) * (0.85 + 0.3 * b.rng.next()), ev);
  }
  v.speed = 0;
}

/** Throw `u` out of `v` the way it's going, as fast as it's going: they tumble along the ground, and it hurts. */
function fling(b: Battle, u: Unit, v: Unit, ev: BattleEvent[]): void {
  const s = speedOf(v);
  const h = (v.facing ?? 0) + (s < 0 ? Math.PI : 0);
  const { dist: far, hurt } = jumpRisk(v);
  u.aboard = undefined;
  ev.push({ t: 'alight', id: u.id, vehicleId: v.id, from: { x: v.x, y: v.y }, to: { x: v.x, y: v.y } });
  hurl(b, u, Math.cos(h), Math.sin(h), Math.max(bodyReach(v) + 2, far), hurt, '#ffb27f', ev);
  // Not left lying under it.
  if (occupant(b, u.x, u.y) !== u) {
    const p = findStandable(b, u, u.x, u.y, bodyReach(v) + 8);
    if (p) setPos(b, u, p);
  }
  applyDamage(b, u, hurt, ev);
}

/** Returns how much of `amount` landed: all of it, less whatever went past what `u` had left to lose. */
function applyDamage(b: Battle, u: Unit, amount: number, ev: BattleEvent[], extra: Partial<Extract<BattleEvent, { t: 'damage' }>> = {}): number {
  const shield = hasStatus(u, 'shield');
  let absorbed = 0;
  if (shield) {
    absorbed = Math.min(shield.value, amount);
    shield.value -= absorbed;
    amount -= absorbed;
    if (shield.value <= 0) u.statuses = u.statuses.filter((s) => s !== shield);
  }
  const through = amount;
  // A hit mostly shoots a vehicle up, rather than wrecking it.
  const was = running(u);
  if (u.kind === 'vehicle' && amount > 0) {
    const hit = vehicleHit(u, amount);
    u.wear = Math.min(WEAR_MAX, (u.wear ?? 0) + hit.wear);
    amount = hit.structure;
  }
  const left = Math.max(0, u.health) * unitStats(u).maxHp;
  const landed = absorbed + (amount > left ? (through * left) / amount : through);
  u.health -= amount / unitStats(u).maxHp;
  ev.push({ t: 'damage', id: u.id, amount, health: Math.max(0, u.health), absorbed: absorbed || undefined, ...extra });
  if (u.health <= 1e-9) knockDown(b, u, ev);
  else if (u.kind === 'vehicle' && Math.floor((1 - running(u)) * 10) > Math.floor((1 - was) * 10)) {
    // Every ten points off its top speed.
    const pct = Math.round(running(u) * 100);
    ev.push({ t: 'status', id: u.id, text: strings.statuses.runningAt(pct), color: '#ffb27f' });
    log(b, ev, strings.battle.slowed(theVehicle(u), pct), u.id);
  }
  return landed;
}

function addStatus(u: Unit, s: Status): void {
  const existing = hasStatus(u, s.kind);
  if (existing && s.kind !== 'burn') {
    existing.turns = Math.max(existing.turns, s.turns);
    existing.value = s.kind === 'shield' ? existing.value + s.value : Math.max(existing.value, s.value);
  } else {
    u.statuses.push(s);
  }
}

interface StrikeOpts {
  mult?: number;
  splash?: boolean;
}

function strike(b: Battle, att: Unit, tgt: Unit, a: ActionDef, ev: BattleEvent[], opts: StrikeOpts = {}): void {
  if (tgt.down) return;
  const rng = b.rng;
  const sa = unitStats(att);
  const st = unitStats(tgt);
  const el = a.element;
  const splash = opts.splash ?? false;
  let dodge = clamp(st.dodge - 0.03 * sa.best.Thinker, 0, MAX_DODGE);
  if (a.kind === 'aoe') dodge *= 0.5;
  // The closer in, the sooner the shot gets there.
  const frac = a.kind === 'ranged' ? reachDist(att, tgt) / a.range : 0.5;
  if (a.kind === 'ranged') dodge *= dodgeAt(frac);
  if (el === '天' || splash || hasStatus(tgt, 'stun') || inGlare(b, tgt.x, tgt.y)) dodge = 0;
  // A moving vehicle is hard to hit however stunned or lit up it is; only a Heaven attack never misses.
  const evade = el === '天' || splash ? 0 : evasion(tgt, a.kind, sa.best.Thinker, frac);
  // Firing blind at someone you only hear (no visual or Thinker link) misses most of the time; Heaven still never misses.
  const blind = el === '天' || splash || a.kind === 'aoe' || awarenessOf(b, att, tgt) === 'seen' ? 0 : BLIND_MISS;
  // Blind-fire miss and dodging never stack past MAX_DODGE.
  const miss = Math.min(Math.max(MAX_DODGE, blind), 1 - (1 - blind) * (1 - dodge));
  const remDodge = blind < 1 ? Math.max(0, (miss - blind) / (1 - blind)) : 0;
  // A blow or a shot goes through whatever's in the way first, hit or miss; an area attack bursts where it lands.
  const through = !splash && a.kind !== 'aoe';
  const base = S.damageFor(a.rating) * (opts.mult ?? a.mult ?? 1);
  if (blind > 0 && rng.chance(blind)) {
    const note = through ? coverNote(throughCover(b, att, tgt, base, ev)) : '';
    ev.push({ t: 'damage', id: tgt.id, amount: 0, health: tgt.health, dodged: true, blind: true });
    log(b, ev, strings.battle.missesBlind(att.name, a.label, tgt.kind === 'vehicle' ? theVehicle(tgt) : tgt.name, note), att.id, tgt.id);
    return;
  }
  if (rng.chance(evade ? 1 - (1 - remDodge) * (1 - evade) : remDodge)) {
    const note = through ? coverNote(throughCover(b, att, tgt, base, ev)) : '';
    ev.push({ t: 'damage', id: tgt.id, amount: 0, health: tgt.health, dodged: true });
    if (evade) log(b, ev, strings.battle.misses(att.name, a.label, theVehicle(tgt), kmh(speedOf(tgt)), note), att.id, tgt.id);
    else log(b, ev, strings.battle.dodges(tgt.name, att.name, a.label, note), att.id, tgt.id);
    return;
  }
  let dmg = base * (0.85 + 0.3 * rng.next());
  const soaked = through ? throughCover(b, att, tgt, dmg, ev) : null;
  // Brought down on the way, by a building the shot went through falling on them.
  if (tgt.down) return;
  if (soaked) dmg -= soaked.took;
  const crit = !splash && rng.chance(sa.crit);
  if (crit) dmg *= 1.75;
  const ambush = !splash && att.hidden;
  if (ambush) dmg *= 2;
  const exposed = hasStatus(tgt, 'exposed');
  if (exposed) dmg *= 1 + exposed.value;
  const proc = !splash && !!el && rng.chance(a.proc ?? 0);
  if (proc && el === '天') dmg *= 1.5;
  const note = soaked ? coverNote(soaked) : '';
  if (!splash) log(b, ev, strings.battle.hits(att.name, ambush, crit, tgt.name, a.label, formatNum(dmg), note), att.id, tgt.id);
  const landed = applyDamage(b, tgt, dmg, ev, { crit, ambush, element: el, proc, cover: note ? soaked!.took : undefined });

  if (proc && el) applyElement(b, att, tgt, a, dmg, landed, ev);

  if (!splash && a.kind !== 'aoe') {
    const r = S.craterRadius(a.rating);
    if (r > 0.25) {
      const crater = { x: tgt.x + 0.5, y: tgt.y + 0.5, r, element: el };
      b.craters.push(crater);
      ev.push({ t: 'crater', crater });
    }
    if (r >= 1) structural(b, ev, { x: tgt.x + 0.5, y: tgt.y + 0.5, r, square: false, dmg: S.damageFor(a.rating) * (a.mult ?? 1) * structMult(att, a) });
  }
}

/** A shot soaking into a cell hits that cell alone, and none of the buildings beside it. */
const SOAK_R = 0.45;

/**
 * An attack on `tgt` going through trees, hedges, fences, doorways or partition walls loses a share of what's left of
 * it to each metre of them (see COVER_SOAK), which takes that much damage, up to what it has left. Returns how much
 * they soaked up altogether, and what they were, nearest first.
 */
function throughCover(b: Battle, att: Unit, tgt: Unit, dmg: number, ev: BattleEvent[]): { took: number; names: string[] } {
  let took = 0;
  const names: string[] = [];
  for (const c of concealing(b.city, att, tgt, aloft(b, tgt))) {
    const s = b.city.soaker(c.x, c.y);
    if (!s) continue;
    const soak = Math.min(s.left, s.share * (dmg - took));
    took += soak;
    if (!names.includes(s.name)) names.push(s.name);
    structural(b, ev, { x: c.x + 0.5, y: c.y + 0.5, r: SOAK_R, square: false, dmg: soak });
  }
  return { took, names };
}

/** " (the tree and the fence in the way took 12)", for the log, or nothing if they took next to nothing. */
function coverNote({ took, names }: { took: number; names: string[] }): string {
  if (took < 0.5) return '';
  return strings.battle.inTheWay(names, formatNum(took));
}

/** A melee or ranged attack aimed at a wall, or at a tree, hedge or fence. */
function hitWall(b: Battle, u: Unit, a: ActionDef, x: number, y: number, ev: BattleEvent[]): void {
  const dmg = S.damageFor(a.rating) * (a.mult ?? 1) * structMult(u, a);
  const r = Math.max(0.75, S.craterRadius(a.rating));
  const bd = b.city.cell(x, y).building;
  const cover = bd ? 0 : b.city.coverStanding(x, y);
  if (cover) {
    const name = strings.terrain.covers[cover];
    const left = COVER_HP[cover] - (b.city.hits.length ? b.city.damageAt(x, y) : 0);
    log(b, ev, dmg >= left ? strings.battle.tearsThrough(u.name, name, a.label) : strings.battle.hitsCover(u.name, name, a.label, formatNum(dmg), COVER_HP[cover]), u.id);
  } else {
    const c = b.city.cell(x, y);
    const { terrain } = strings;
    const what = c.kind === 'door' ? terrain.door : c.partition ? terrain.partition : terrain.wall;
    log(b, ev, strings.battle.hitsWall(u.name, what, a.label, formatNum(dmg), bd ? formatNum(b.city.wallHpAt(bd, x, y)) : null), u.id);
  }
  if (r > 0.25 && S.craterRadius(a.rating) > 0.25) {
    const crater = { x: x + 0.5, y: y + 0.5, r: S.craterRadius(a.rating), element: a.element };
    b.craters.push(crater);
    ev.push({ t: 'crater', crater });
  }
  structural(b, ev, { x: x + 0.5, y: y + 0.5, r, square: false, dmg });
}

/** `landed` is how much of `dmg` the target actually had left to take: Drain only gets a share of that. */
function applyElement(b: Battle, att: Unit, tgt: Unit, a: ActionDef, dmg: number, landed: number, ev: BattleEvent[]): void {
  const el = a.element!;
  const info = ELEMENT_INFO[el];
  const say = (u: Unit, text: string) => ev.push({ t: 'status', id: u.id, text, color: info.color });
  switch (info.effect) {
    case 'exalt':
      say(tgt, strings.statuses.exalted);
      break;
    case 'mire':
      if (!tgt.down) {
        addStatus(tgt, { kind: 'mire', turns: 1, value: 0.25 });
        say(tgt, strings.statuses.mired);
      }
      break;
    case 'burn':
      if (!tgt.down) {
        addStatus(tgt, { kind: 'burn', turns: 2, value: dmg * 0.25, by: b.actor });
        say(tgt, strings.statuses.burning);
      }
      break;
    case 'shock':
      if (!tgt.down) {
        addStatus(tgt, { kind: 'stun', turns: 1, value: 0 });
        say(tgt, strings.statuses.shocked);
      }
      break;
    case 'gust':
      if (!tgt.down) knockBack(b, tgt, tgt.x - att.x, tgt.y - att.y, S.knockbackDist(a.rating), S.damageFor(a.rating), info.color, ev);
      break;
    case 'drain': {
      // A share of what the hit actually took out of them: overkill drains nothing.
      const heal = landed * 0.3;
      const sa = unitStats(att);
      att.health = Math.min(1, att.health + heal / sa.maxHp);
      ev.push({ t: 'heal', id: att.id, amount: heal, health: att.health });
      break;
    }
    case 'bulwark':
      addStatus(att, { kind: 'shield', turns: 1, value: dmg * 0.4 });
      say(att, strings.statuses.shield(formatNum(dmg * 0.4)));
      break;
    case 'quake': {
      const radius = Math.max(2, S.craterRadius(a.rating) * 3);
      say(tgt, strings.statuses.quake);
      for (const o of alive(b)) {
        if (o === att || o === tgt) continue;
        if (reachDist(tgt, o) <= radius) strike(b, att, o, a, ev, { mult: (a.mult ?? 1) * 0.3, splash: true });
      }
      break;
    }
  }
}

/** In tonnes, like a vehicle's: what anyone on foot weighs, however strong or tough they are. */
const PERSON_MASS = 0.08;
const TURRET_MASS = 0.2;
const massOf = (u: Unit): number => (u.kind === 'vehicle' ? vehicleKind(u).mass : u.kind === 'turret' ? TURRET_MASS : PERSON_MASS);

/** Breakers in breaker state can't be knocked about. */
const standsFirm = (u: Unit): boolean => u.breaker && effectivePowers(u).some((p) => p.cls === 'Breaker');

/**
 * Knock `u` away along (dx, dy), `force` behind it, with a blow that would send a person `kb` metres. It's the
 * blow's energy that's fixed, so something twice as heavy goes half as far: a car a seventeenth as far as its
 * driver would. A Breaker in breaker state stands firm.
 */
function knockBack(b: Battle, u: Unit, dx: number, dy: number, kb: number, force: number, color: string, ev: BattleEvent[]): void {
  if (standsFirm(u)) {
    ev.push({ t: 'status', id: u.id, text: strings.statuses.standsFirm, color });
    return;
  }
  hurl(b, u, dx, dy, (kb * PERSON_MASS) / massOf(u), force, color, ev);
}

/** How much a flung body is hurt for every point of force a wall takes out of it. */
const WALL_HURT = 0.5;

/**
 * Fling `u` up to `kb` metres along (dx, dy), `force` behind it. It crashes through the walls it still has the force
 * to break and is stopped by the rest (see `castFlight`), and every one of them hurts: it isn't braced for them, the
 * way someone smashing through walls on their own two feet is. A vehicle keeps going, turned the way it was flung.
 */
function hurl(b: Battle, u: Unit, dx: number, dy: number, kb: number, force: number, color: string, ev: BattleEvent[]): void {
  const len = Math.hypot(dx, dy) || 1;
  const lim = S.REGION_HALF - 2;
  const aim = { x: Math.round(clamp(u.x + (dx / len) * kb, -lim, lim)), y: Math.round(clamp(u.y + (dy / len) * kb, -lim, lim)) };
  // An aircraft up in the air goes over everything.
  const flight = castFlight(b.city, { fly: airborne(u), aquatic: true, breakPower: 0 }, u, aim, (kb * Math.max(Math.abs(dx), Math.abs(dy))) / len, force);
  const from = { x: u.x, y: u.y };
  const broke = flight.hits.filter((h) => h.broke);
  for (const h of broke) structural(b, ev, { x: h.at.x + 0.5, y: h.at.y + 0.5, r: 1, square: true, dmg: force });
  const was = { facing: u.facing, speed: u.speed };
  if (u.kind === 'vehicle') deflect(u, dx / len, dy / len, kb);
  let to = findStandable(b, u, flight.end.x, flight.end.y, 6);
  if (!to) {
    // Nowhere for it to fetch up, turned the way it is now: it stays where it was, as it was.
    if (u.kind === 'vehicle') Object.assign(u, was);
    to = from;
  }
  ev.push({ t: 'knockback', id: u.id, from, to, ...(u.facing !== was.facing ? { facing: u.facing } : {}) });
  setPos(b, u, to);
  const walls = broke.length;
  const stop = flight.hits.find((h) => !h.broke);
  const say = strings.battle;
  const what = say.flungPath(walls, stop ? (b.city.cell(stop.at.x, stop.at.y).kind !== 'wall' ? say.rock : walls ? say.anotherWall : say.aWall) : null);
  const moved = dist(from, to);
  ev.push({ t: 'status', id: u.id, text: moved ? strings.statuses.hurled(formatMeters(moved), what) : what ? strings.statuses.slammed(what) : strings.statuses.barelyBudges, color });
  const hurt = WALL_HURT * flight.hits.reduce((sum, h) => sum + h.force, 0);
  if (hurt > 0) {
    log(b, ev, strings.battle.flung(u.kind === 'vehicle' ? capital(theVehicle(u)) : u.name, what, formatNum(hurt)), u.id);
    applyDamage(b, u, hurt, ev);
  }
}

/**
 * Knocked `kb` metres along the unit vector (dx, dy), a vehicle doesn't stop dead: it carries on with its own
 * momentum, turned toward the way it was knocked. The knock's push all goes into the shove, so it's going no faster
 * than it was; a light knock barely turns it, and a hard one can turn it right round, or stop it dead head on.
 * Going backwards, it keeps going backwards.
 */
function deflect(v: Unit, dx: number, dy: number, kb: number): void {
  const s = speedOf(v);
  if (Math.abs(s) <= STOPPED) return;
  const f = v.facing ?? 0;
  // As fast as it'd have to be skidding to go that far, the way a body thrown along the ground does.
  const kick = Math.sqrt(2 * TUMBLE * kb);
  const vx = s * Math.cos(f) + dx * kick;
  const vy = s * Math.sin(f) + dy * kick;
  const now = Math.min(Math.abs(s), Math.hypot(vx, vy));
  if (now <= STOPPED) {
    v.speed = 0;
    return;
  }
  v.facing = s > 0 ? Math.atan2(vy, vx) : Math.atan2(-vy, -vx);
  v.speed = Math.sign(s) * now;
}

// ------------------------------------------------------------------ terrain

/**
 * A Shake changes the ground it lands on. Rock and fissures open under whoever
 * is standing there and throw them clear (into the rift first, if it's a
 * rift); water puts out fires; light finds anyone hiding.
 */
function raiseField(b: Battle, u: Unit, a: ActionDef, at: P, ev: BattleEvent[]): void {
  const kind = FIELD_OF[a.element!];
  const info = FIELD_INFO[kind];
  const f: Field = {
    kind, element: a.element!, x: at.x, y: at.y, r: a.radius ?? 1, rating: a.rating, seed: b.rng.int(0, 1 << 30),
    until: info.turns ? b.turn + info.turns(a.rating) : undefined, by: b.actor,
  };
  if (kind === 'flood' || kind === 'marsh') {
    for (const g of b.city.ground) {
      if (g.kind === 'fire' && S.cheb(g.x, g.y, f.x, f.y) <= g.r + f.r) {
        b.city.endField(g);
        log(b, ev, strings.battle.firePutOut);
      }
    }
  }
  b.city.addField(f);
  ev.push({ t: 'field', field: f });
  log(b, ev, info.rises, u.id);
  const reach = kind === 'crags' ? cragSize(f) + 4 : kind === 'rift' ? Math.ceil(riftCracks(f).half) + 4 : 0;
  for (const o of alive(b)) {
    if (reachDist(f, o) > f.r) continue;
    const stuck = o.kind === 'vehicle' ? bodyOf(o).some((c) => blockedAt([f], c.x, c.y)) : blockedAt([f], o.x, o.y);
    if (reach && stuck) {
      if (kind === 'rift') {
        log(b, ev, strings.battle.fallsIntoRift(o.name), o.id);
        applyDamage(b, o, S.damageFor(a.rating) * SHAKE_MULT * 0.4 * (0.85 + 0.3 * b.rng.next()), ev, { element: a.element });
        if (o.down) continue;
      }
      const from = { x: o.x, y: o.y };
      const to = findStandable(b, o, o.x, o.y, reach + (o.kind === 'vehicle' ? bodyReach(o) : 0));
      if (to) {
        ev.push({ t: 'knockback', id: o.id, from, to });
        setPos(b, o, to);
        if (o.kind === 'vehicle') o.speed = 0;
        ev.push({ t: 'status', id: o.id, text: kind === 'rift' ? strings.statuses.climbsOut : strings.statuses.thrownClear, color: ELEMENT_INFO[f.element].color });
      }
    }
    if (info.exposes && o.hidden && inGlare(b, o.x, o.y)) {
      o.hidden = false;
      ev.push({ t: 'state', id: o.id, text: strings.statuses.revealed, hidden: false });
    }
  }
}

/** A new round: weather that has run its course passes, and fires keep eating the buildings they're in. */
function weatherRound(b: Battle, ev: BattleEvent[]): void {
  for (const f of b.city.ground) {
    const info = FIELD_INFO[f.kind];
    if (f.until !== undefined && b.turn >= f.until) {
      b.city.endField(f);
      if (info.passes) log(b, ev, info.passes);
    } else if (info.burns) {
      const dmg = S.damageFor(f.rating) * SHAKE_MULT * STRUCT_MULT.aoe * info.burns;
      b.actor = f.by;
      structural(b, ev, { x: f.x + 0.5, y: f.y + 0.5, r: f.r + 0.5, square: true, dmg });
      b.actor = undefined;
    }
  }
}

/** What the ground does to `u` as its turn starts. */
function groundTurn(b: Battle, u: Unit, ev: BattleEvent[]): void {
  for (const f of groundAt(b, u.x, u.y)) {
    if (u.down) break;
    b.actor = f.by;
    const info = FIELD_INFO[f.kind];
    const color = ELEMENT_INFO[f.element].color;
    if (info.hazard) {
      const dmg = S.damageFor(f.rating) * SHAKE_MULT * info.hazard * (0.85 + 0.3 * b.rng.next());
      log(b, ev, (f.kind === 'fire' ? strings.battle.caughtInFire : strings.battle.struckByLightning)(u.name, formatNum(dmg)), u.id);
      applyDamage(b, u, dmg, ev, { element: f.element });
      if (info.stun && !u.down && b.rng.chance(info.stun)) {
        addStatus(u, { kind: 'stun', turns: 1, value: 0 });
        ev.push({ t: 'status', id: u.id, text: strings.statuses.shocked, color });
      }
    }
    if (info.blows && !u.down) {
      // Out from the eye and round with the wind.
      const ang = u.x === f.x && u.y === f.y ? b.rng.next() * Math.PI * 2 : Math.atan2(u.y - f.y, u.x - f.x) + 0.9;
      log(b, ev, standsFirm(u) ? strings.battle.standsFirmInGale(u.name) : strings.battle.galeThrows(u.name), u.id);
      knockBack(b, u, Math.cos(ang), Math.sin(ang), Math.max(2, f.r * 0.5), S.damageFor(f.rating) * SHAKE_MULT, color, ev);
    }
    if (info.exposes && u.hidden) {
      u.hidden = false;
      ev.push({ t: 'state', id: u.id, text: strings.statuses.revealed, hidden: false });
    }
  }
  b.actor = undefined;
}

function placeNear(b: Battle, u: Unit, owner: Unit): boolean {
  const p = findStandable(b, u, owner.x, owner.y, 8);
  if (!p) return false;
  u.x = p.x;
  u.y = p.y;
  return true;
}

/** Perform an action from the unit's current position. */
export function doAction(b: Battle, u: Unit, a: ActionDef, t: Target): BattleEvent[] {
  const err = targetError(b, u, a, t);
  if (err) throw new Error(err);
  b.actor = sideOf(u);
  const ev: BattleEvent[] = [];
  const at: P = t.unit ? { x: t.unit.x, y: t.unit.y } : t.x !== undefined && t.y !== undefined ? { x: t.x, y: t.y } : { x: u.x, y: u.y };
  ev.push({ t: 'attack', id: u.id, targetId: t.unit?.id, from: { x: u.x, y: u.y }, at, kind: a.kind, rating: a.rating, element: a.element, subelement: a.power?.subelement, radius: a.radius, label: a.label });
  if (a.power) u.known.add(a.power.id);
  const wasHidden = u.hidden;

  switch (a.kind) {
    case 'melee':
    case 'ranged':
      if (t.unit) strike(b, u, t.unit, a, ev);
      else hitWall(b, u, a, at.x, at.y, ev);
      break;
    case 'aoe': {
      log(b, ev, strings.battle.unleashes(u.name, a.label), u.id);
      const r = a.radius ?? 1;
      for (const o of alive(b)) {
        if (o === u) continue;
        if (reachDist(at, o) <= r) strike(b, u, o, a, ev);
      }
      structural(b, ev, aoeHit(u, a, at));
      if (a.element) raiseField(b, u, a, at, ev);
      break;
    }
    case 'summon': {
      const p = a.power!;
      const n = minionCap(p.rating) - minionsOf(b, u, p).length;
      const names = affinityText(p).lex.minion;
      // Minions called up by a suppressed Master are suppressed along with them, until it wears off.
      const smothered = hasStatus(u, 'suppress');
      for (let i = 0; i < n; i++) {
        const m = newUnit(b, {
          name: p.gear ? gearName(p.gear) : b.rng.pick(names), team: u.team, crew: u.crew, kind: 'minion', ownerId: u.id, fromPower: p.id, x: u.x, y: u.y,
          powers: (p.sub ?? []).map((s) => ({ ...s, id: `${s.id}-${b.nextId}` })),
        });
        if (smothered && trumpAffected(m)) m.statuses.push({ ...smothered });
        if (!placeNear(b, m, u)) break;
        b.units.push(m);
        ev.push({ t: 'spawn', id: m.id });
      }
      log(b, ev, p.gear ? strings.battle.launches(u.name, n, gearName(p.gear)) : strings.battle.summons(u.name, n), u.id);
      break;
    }
    case 'turret': {
      const m = turretFor(b, u, a.power!, at);
      b.units.push(m);
      ev.push({ t: 'spawn', id: m.id });
      log(b, ev, strings.battle.deploysTurret(u.name), u.id);
      break;
    }
    case 'analyze': {
      const v = t.unit;
      if (v) {
        v.analyzed = true;
        for (const p of v.powers) v.known.add(p.id);
        addStatus(v, { kind: 'exposed', turns: 2, value: analyzeBonus(a.rating) });
        ev.push({ t: 'status', id: v.id, text: strings.statuses.analyzed, color: '#ffd76a' });
        const list = v.powers.length ? strings.list(v.powers.map(powerTitle)) : strings.battle.noPowers;
        log(b, ev, strings.battle.analyzes(u.name, v.name, list), u.id, v.id);
      }
      const pinned = pinDown(b, u, at);
      const found = pinned.found.filter((o) => o !== v);
      for (const o of found) ev.push({ t: 'status', id: o.id, text: strings.statuses.located, color: '#ffd76a' });
      const plans = pinned.plans + mapAround(b, u.team as Team, at, Math.floor(layoutRange(u)));
      const people = found.reduce((n, o) => n + (o.kind === 'vehicle' ? riders(b, o).length : 1), 0);
      const who = strings.battle.people(people);
      const maps = plans ? strings.battle.maps(plans) : '';
      if (!v) log(b, ev, strings.battle.analyzesArea(u.name, who, maps), u.id);
      else if (people) log(b, ev, strings.battle.alsoFinds(u.name, who, maps), u.id);
      else if (plans) log(b, ev, strings.battle.alsoMaps(u.name, maps), u.id);
      break;
    }
    case 'suppress': {
      const v = t.unit!;
      const amount = suppressAmount(a.rating);
      // A Master's minions are their power at work: smother it and they weaken with it. Drones are only machines.
      const minions = ownedBy(b, v, 'minion').filter(trumpAffected);
      for (const o of [v, ...minions]) {
        addStatus(o, { kind: 'suppress', turns: 2, value: amount });
        ev.push({ t: 'status', id: o.id, text: strings.statuses.suppressed(amount), color: '#ff8aa0' });
      }
      log(b, ev, strings.battle.suppresses(u.name, v.name, minions.length), u.id, v.id);
      break;
    }
    case 'empower': {
      const v = t.unit!;
      addStatus(v, { kind: 'empower', turns: 2, value: empowerAmount(a.rating) });
      ev.push({ t: 'status', id: v.id, text: strings.statuses.empowered(empowerAmount(a.rating)), color: '#8affc1' });
      log(b, ev, strings.battle.empowers(u.name, v.name), u.id, v.id);
      break;
    }
    case 'mimic': {
      const v = t.unit!;
      const src = mimicSource(v);
      if (src) {
        // Nested powers (breaker state, changed form, minions) are rated relative to their parent, so shift them along with it.
        const base = [...v.powers, v.mimic].find((p) => p?.id === src.id)?.rating ?? src.rating;
        const rating = Math.min(a.rating, src.rating);
        const sub = src.sub?.map((s) => ({ ...s, rating: clamp(s.rating + rating - base, 1, 10) }));
        u.mimic = { ...src, id: `mimic-${b.nextId++}`, rating, sub, element: a.element ?? src.element, subelement: a.element ? a.power?.subelement : src.subelement };
        v.known.add(src.id);
        const cls = strings.classes[src.cls].name;
        ev.push({ t: 'status', id: u.id, text: strings.statuses.mimics(cls), color: '#c9a6ff' });
        log(b, ev, strings.battle.copies(u.name, v.name, cls, powerTitle(u.mimic)), u.id, v.id);
      } else {
        log(b, ev, strings.battle.nothingToCopy(u.name, v.name), u.id, v.id);
      }
      break;
    }
    case 'vanish':
      u.hidden = true;
      ev.push({ t: 'state', id: u.id, text: strings.statuses.vanished, hidden: true });
      log(b, ev, strings.battle.vanishes(u.name), u.id);
      break;
    case 'breaker':
    case 'changer': {
      const before = u.health * unitStats(u).maxHp;
      if (a.kind === 'breaker') u.breaker = true;
      else u.changed = true;
      ev.push({ t: 'state', id: u.id, text: a.kind === 'breaker' ? strings.statuses.breakerState : strings.statuses.transformed });
      const after = hpOf(u);
      const hp: [string, string] | null = Math.round(after) !== Math.round(before) ? [formatNum(before), formatNum(after)] : null;
      log(b, ev, (a.kind === 'breaker' ? strings.battle.entersBreaker : strings.battle.transforms)(u.name, hp), u.id);
      break;
    }
  }

  u.acted = true;
  if (wasHidden && (a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe')) {
    u.hidden = false;
    ev.push({ t: 'state', id: u.id, text: strings.statuses.revealed, hidden: false });
  }
  if (a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe' || a.kind === 'suppress') {
    u.revealed = 1;
    // Fighting is loud: whoever is still on the job hears it.
    if (u.team === 0 && alive(b).some((o) => o.team === 1)) raiseAlarm(b, ev);
  }
  b.actor = undefined;
  checkWinner(b, ev);
  b.version++;
  updateSightings(b, ev);
  return ev;
}

/** Move into range if needed (getting out of any vehicle first), then act. `orders`: as for approachFor. */
export function approachAndAct(b: Battle, u: Unit, a: ActionDef, t: Target, orders = false): BattleEvent[] {
  const tp: P | null = t.unit ? t.unit : t.x !== undefined && t.y !== undefined ? { x: t.x, y: t.y } : null;
  const ev: BattleEvent[] = [];
  // No walking all the way over only to find there's no room for the turret.
  const spot = a.kind === 'turret' && tp ? turretSpotError(b, u, a.power!, tp.x, tp.y) : null;
  if (spot) throw new Error(spot);
  if (tp && a.target !== 'self') {
    const at = approachFor(b, u, a, tp, orders);
    if (!at) throw new Error(a.kind === 'ranged' ? strings.battle.noLineInReach : strings.battle.outOfReach);
    if (at.path) ev.push(...moveUnit(b, u, at, at.path));
  } else if (u.aboard) {
    ev.push(...getOut(b, u));
  }
  ev.push(...doAction(b, u, a, t));
  return ev;
}

/** Getting into a vehicle works like a punch: walk up to it, if it's in reach. */
const BOARD: ActionDef = { id: 'board', kind: 'melee', label: strings.actions.getIn, desc: '', rating: 0, range: 1, target: 'other' };

/** Why `u` can't get into `v`, wherever they're standing, or null if it can. */
export function boardError(b: Battle, u: Unit, v: Unit): string | null {
  if (v.kind !== 'vehicle' || v.down) return strings.battle.notAVehicle;
  if (u.kind === 'vehicle' || u.kind === 'turret' || u.kind === 'civilian') return strings.battle.cantRide(u.name, theVehicle(v));
  if (u.aboard === v.id) return strings.battle.alreadyIn(theVehicle(v));
  if (Math.abs(speedOf(v)) > SAFE_EXIT) return strings.battle.tooFastToGetInto(theVehicle(v));
  const crew = riders(b, v);
  if (crew.some((r) => !isAlly(r, u))) return strings.battle.somebodyElse(theVehicle(v));
  if (crew.length >= vehicleKind(v).seats) return strings.battle.full(theVehicle(v));
  // No stepping out to shoot and ducking back in: a parked car is no bunker.
  if (u.acted) return strings.battle.actedCantGetIn(theVehicle(v));
  return null;
}

/** Where `u` would stand to get into `v` this turn, or null if it can't get there. */
export const boardingSpot = (b: Battle, u: Unit, v: Unit): Approach | null => approachFor(b, u, BOARD, v);

/**
 * Walk up to a vehicle and get in, getting out of any other first. That's the rest of the turn's movement; an empty
 * vehicle is yours once you're in it.
 */
export function board(b: Battle, u: Unit, v: Unit): BattleEvent[] {
  const err = boardError(b, u, v);
  if (err) throw new Error(err);
  const at = boardingSpot(b, u, v);
  if (!at) throw new Error(strings.battle.cantGetTo(theVehicle(v)));
  const ev = at.path ? moveUnit(b, u, at, at.path) : [];
  u.aboard = v.id;
  u.x = v.x;
  u.y = v.y;
  u.moveLeft = 0;
  v.team = u.team;
  v.crew = u.crew;
  ev.push({ t: 'board', id: u.id, vehicleId: v.id });
  log(b, ev, strings.battle.getsInto(u.name, theVehicle(v)), u.id);
  b.version++;
  updateSightings(b, ev);
  return ev;
}

/** The nearest spot a rider can step out onto, or null if there's nowhere (a helicopter hovering over the river). */
function exitSpot(b: Battle, u: Unit): P | null {
  const v = vehicleOf(b, u);
  for (const c of reachable(b.city, moveProfile(u), u, (v ? bodyReach(v) : 0) + EXIT_STEP)) if (!standError(b, u, c.x, c.y)) return c;
  return null;
}

/** Step out of the vehicle onto the nearest free spot. Going at any speed, you'd have to jump. */
export function getOut(b: Battle, u: Unit): BattleEvent[] {
  const v = vehicleOf(b, u);
  if (!v) throw new Error(strings.battle.notInVehicle(u.name));
  if (Math.abs(speedOf(v)) > SAFE_EXIT) throw new Error(strings.battle.tooFastToStepOut(theVehicle(v)));
  const spot = exitSpot(b, u);
  if (!spot) throw new Error(strings.battle.nowhereToGetOut(theVehicle(v)));
  return moveUnit(b, u, spot);
}

/**
 * Jump out of a moving vehicle. You carry on at the speed it was going, hit the ground and tumble along it, hurt
 * in proportion to the speed squared: at 90 km/h that puts down anyone ordinary, though a Brute can walk it off.
 */
export function jumpOut(b: Battle, u: Unit): BattleEvent[] {
  const v = vehicleOf(b, u);
  if (!v) throw new Error(strings.battle.notInVehicle(u.name));
  const ev: BattleEvent[] = [];
  log(b, ev, strings.battle.jumps(u.name, theVehicle(v), kmh(speedOf(v))), u.id);
  fling(b, u, v, ev);
  u.moveLeft = 0;
  b.version++;
  checkWinner(b, ev);
  updateSightings(b, ev);
  return ev;
}

export function checkWinner(b: Battle, ev?: BattleEvent[]): Team | null {
  if (b.winner !== null) return b.winner;
  for (const team of [0, 1] as Team[]) {
    // An ally can't win it for you: once your squad is down, the fight's lost.
    const standing = b.units.some((u) => u.team === team && !u.down && !u.ally && (u.kind === 'hero' || u.kind === 'mook'));
    if (!standing) {
      b.winner = (1 - team) as Team;
      for (const u of b.units) if (u.team === team && !u.down) u.down = true;
      if (ev) log(b, ev, team === 0 ? strings.battle.teamFallen : strings.battle.victory);
      return b.winner;
    }
  }
  return null;
}

// ------------------------------------------------------------------ turns

export function beginTurn(b: Battle, team: Team): BattleEvent[] {
  const ev: BattleEvent[] = [];
  // The other side's round is over: whatever of theirs nobody drove carries on the way it was going.
  momentum(b, (v) => v.team === 1 - team || (team === 0 && v.team === NEUTRAL), ev);
  b.active = team;
  // Whoever the other side pinned down is about to move: it'll have to find them again.
  b.located[1 - team].clear();
  if (team === 0) {
    b.turn++;
    weatherRound(b, ev);
  }
  for (const u of b.units) {
    // Civilians go at the top of each round.
    if ((u.team !== team && !(team === 0 && u.team === NEUTRAL)) || u.down) continue;
    if (u.revealed > 0) u.revealed--;
    for (const s of u.statuses) {
      if (s.kind === 'burn' && !u.down) {
        b.actor = s.by;
        applyDamage(b, u, s.value, ev, { element: '火' });
        b.actor = undefined;
        log(b, ev, strings.battle.burns(u.name, formatNum(s.value)), u.id);
      }
    }
    // Riders are inside: whatever the ground does, it does to the vehicle.
    if (!u.down && !u.aboard) groundTurn(b, u, ev);
    if (u.down) continue;
    const st = unitStats(u);
    u.moveLeft = st.move * (hasStatus(u, 'mire') ? 0.25 : 1);
    u.acted = !!hasStatus(u, 'stun');
    if (u.acted) log(b, ev, strings.battle.stunned(u.name), u.id);
    for (const s of u.statuses) s.turns--;
    u.statuses = u.statuses.filter((s) => s.turns > 0);
  }
  if (team === 0) civiliansRound(b, ev);
  checkWinner(b, ev);
  b.version++;
  updateSightings(b, ev);
  return ev;
}

// ------------------------------------------------------------------ civilians

/** Hostages don't try anything with a villain this close. */
export const GUARD_RANGE = 12;
/** Outside, and this far from every villain still standing, a civilian has got clear. */
const CLEAR_RANGE = 40;

/** Is a villain standing over this hostage? */
export function guarded(b: Battle, u: Unit): boolean {
  return !!b.scene?.held && alive(b).some((o) => o.team === 1 && reachDist(o, u) <= GUARD_RANGE);
}

/**
 * Hostages stay put while they're guarded; everyone else runs for safety, and drops out of the fight once clear,
 * except security guards, who draw their guns and come back to help. Anyone locked in a vehicle drives it out of
 * there instead.
 */
function civiliansRound(b: Battle, ev: BattleEvent[]): void {
  const sc = b.scene;
  if (!sc) return;
  for (const u of b.units) {
    if (u.team !== NEUTRAL || u.down || u.acted || u.aboard || guarded(b, u)) continue;
    const crew = u.kind === 'vehicle' ? riders(b, u) : [u];
    if (!crew.length) continue;
    if (u.kind === 'vehicle') ev.push(...driveToward(b, u, sc.safe, 0));
    else flee(b, u, sc.safe, ev);
    const villains = alive(b).filter((o) => o.team === 1);
    if (b.city.inside(u.x, u.y) || villains.some((o) => reachDist(o, u) < CLEAR_RANGE)) continue;
    if (u.kind !== 'vehicle' && u.name === strings.people.guard.name) {
      enlist(b, u, ev);
      continue;
    }
    for (const o of new Set([u, ...crew])) {
      o.down = true;
      o.safe = true;
      ev.push({ t: 'down', id: o.id, safe: true });
    }
    // The police at the cordon let you know, whether or not you saw it.
    log(b, ev, u.kind === 'vehicle' ? strings.battle.getsClearWith(theVehicle(u), crew.map((o) => o.name)) : strings.battle.getsClear(u.name));
  }
}

/**
 * A security guard who got clear: they've done their running, and now they're on your side, with the sidearm they
 * carry on every shift and the training that came with the job. They count as brought out safe whatever happens to
 * them from here on.
 */
function enlist(b: Battle, u: Unit, ev: BattleEvent[]): void {
  const g = strings.people.guard;
  u.team = 0;
  u.kind = 'mook';
  u.ally = true;
  u.powers = [
    { id: `${u.id}-gun`, cls: 'Blaster', rating: 2, element: '山', desc: g.gun.desc, mundane: true, gear: g.gun.name },
    { id: `${u.id}-training`, cls: 'Striker', rating: 2, element: '地', desc: g.training, mundane: true },
  ];
  ev.push({ t: 'status', id: u.id, text: strings.statuses.joins, color: '#8affb0' });
  log(b, ev, strings.battle.joinsFight(u.name), u.id);
}

/** Run as far as one turn allows toward `to`, out through the doors. */
function flee(b: Battle, u: Unit, to: P, ev: BattleEvent[]): void {
  if (u.moveLeft < 1) return;
  const prof = moveProfile(u);
  const route = findPath(b.city, prof, u, to, u.moveLeft * 4, { partial: true, nodeLimit: 10_000 });
  if (!route) return;
  const walked = walkPath(b.city, prof, route, u.moveLeft);
  for (let i = walked.cells.length - 1; i > 0; i--) {
    const c = walked.cells[i];
    if (standError(b, u, c.x, c.y)) continue;
    const r = i === walked.cells.length - 1 ? walked.result : walkPath(b.city, prof, walked.result, Infinity, (p) => p.x === c.x && p.y === c.y).result;
    ev.push(...moveUnit(b, u, c, r));
    return;
  }
}

export function endTurn(b: Battle): BattleEvent[] {
  return beginTurn(b, (1 - b.active) as Team);
}

// ------------------------------------------------------------------ setup

export interface Combatant {
  hero: Hero;
  /** Gadgets and equipment this hero is carrying. */
  kit?: Power[];
  /** Ids of this hero's powers the other side has seen in earlier fights. */
  known?: string[];
  /** At a turf war, which of the two rival crews they fight for. */
  crew?: number;
}

function unitFromHero(b: Battle, c: Combatant, team: Team): Unit {
  const u = newUnit(b, {
    name: c.hero.name, team, kind: c.hero.mook ? 'mook' : 'hero', heroId: c.hero.id, x: 0, y: 0,
    powers: [...c.hero.powers, ...(c.kit ?? [])],
  });
  if (c.crew !== undefined) u.crew = c.crew;
  // Wounds from earlier fights carry over.
  u.health = c.hero.health ?? 1;
  for (const id of c.known ?? []) u.known.add(id);
  return u;
}

const teamTier = (units: Unit[]): number => Math.max(1, ...units.map((u) => unitStats(u).maxRating));

/** Distance between the two squads at the start: grows with how strong they are. */
export const startSeparation = (tierA: number, tierB: number): number =>
  clamp(2.2 * S.moveRange(Math.max(1, (tierA + tierB) / 2 - 2)), 40, 60_000);

/** The crime the villains are in the middle of when the heroes turn up, at the battle's centre. */
export interface SceneSetup {
  /** In the building at the centre, if it's still standing; otherwise out in the open. */
  indoors: boolean;
  /** What the map calls it: "the bank". */
  label: string;
  /** Who's caught up in it: "Bank teller", "Customer". */
  civilians: string[];
  /** Hostages, held where they are, rather than bystanders who run for it. */
  held: boolean;
  /** The opening line of the battle log. */
  brief: string;
  /** They were expecting the heroes: already alert when the fight starts. */
  alerted?: boolean;
  /** The vehicle they're breaking into, with the civilians locked inside it. */
  vehicle?: VehicleModel;
  /** At a turf war, what each crew is called, by their `crew`. */
  crews?: string[];
}

/** A vehicle the squad brings along: one from the garage (see OwnedVehicle). */
export interface Ride {
  /** The garage's id for it. */
  id: string;
  model: VehicleModel;
  name: string;
  /** Fraction of its HP left after the last fight. Missing means good as new. */
  health?: number;
  /** How shot up its engine, tyres and steering still are, slowing it down. Missing means it runs like new. */
  wear?: number;
}

export interface BattleSetup {
  worldSeed: number;
  seed: number;
  center: P;
  player: Combatant[];
  enemy: Combatant[];
  /** Damage the city still shows from earlier fights. */
  scars?: { hits: StructHit[]; craters: Crater[]; fields?: Field[] };
  /** Catch the villains in the act: they start at the scene, and the heroes arrive from a distance. */
  scene?: SceneSetup;
  /** The squad's vehicles. Everyone gets a seat in the order given, as far as the seats go. */
  rides?: Ride[];
}

export function createBattle(opts: BattleSetup): Battle {
  const rng = makeRng(opts.seed);
  const b: Battle = {
    worldSeed: opts.worldSeed, rng, units: [], turn: 0, active: 0, craters: [...(opts.scars?.craters ?? [])], log: [], winner: null,
    center: opts.center, lastSeen: [new Map(), new Map()], located: [new Map(), new Map()], mapped: [new Set(), new Set()], rooms: [new Map(), new Map()], nextId: 1, city: new CityState(opts.worldSeed), toppled: 0, razed: [[], []], version: 0,
  };
  for (const h of opts.scars?.hits ?? []) b.city.addHit({ ...h });
  for (const f of opts.scars?.fields ?? []) b.city.addField({ ...f });
  const teams: Unit[][] = [opts.player.map((c) => unitFromHero(b, c, 0)), opts.enemy.map((c) => unitFromHero(b, c, 1))];
  const rides = (opts.rides ?? []).map((r) => {
    const v = newUnit(b, { name: r.name, team: 0, kind: 'vehicle', model: r.model, garageId: r.id, x: 0, y: 0, powers: [] });
    v.health = r.health ?? 1;
    if (r.wear) v.wear = r.wear;
    return v;
  });
  const sep = startSeparation(teamTier(teams[0]), teamTier(teams[1]));
  const ang = rng.next() * Math.PI * 2;
  const dir = { x: Math.cos(ang), y: Math.sin(ang) };
  const lim = S.REGION_HALF - 100;
  const outdoors = (x: number, y: number) => b.city.cell(x, y).kind === 'open';
  // Line up side by side, perpendicular to the axis between the squads, out in the open.
  const lineUp = (units: Unit[], anchor: P) => {
    units.forEach((u, i) => {
      const off = (i - (units.length - 1) / 2) * 2;
      const at = { x: anchor.x - dir.y * off, y: anchor.y + dir.x * off };
      const p = findStandable(b, u, at.x, at.y, 40, outdoors) ?? findStandable(b, u, at.x, at.y, 30) ?? anchor;
      u.x = p.x;
      u.y = p.y;
      b.units.push(u);
    });
  };
  // The vehicles pull up side by side, facing the fight, with everyone who fits inside and the rest on foot beside them.
  const drive = (units: Unit[], anchor: P) => {
    const gap = (v: Unit) => vehicleKind(v).width + 3;
    // Facing the fight: aircraft straight at it, cars along whichever way the street runs.
    const toward = Math.atan2(-dir.y, -dir.x);
    const axis = Math.round(toward / (Math.PI / 2)) * (Math.PI / 2);
    let off = -rides.reduce((sum, v) => sum + gap(v), 0) / 2;
    for (const v of rides) {
      off += gap(v) / 2;
      const at = { x: anchor.x - dir.y * off, y: anchor.y + dir.x * off };
      const p = park(b, v, at, vehicleKind(v).air ? [toward] : [axis, axis + Math.PI / 2]);
      v.x = p.x;
      v.y = p.y;
      b.units.push(v);
      off += gap(v) / 2;
    }
    const walking: Unit[] = [];
    for (const u of units) {
      const v = rides.find((r) => seatsLeft(b, r) > 0);
      if (!v) {
        walking.push(u);
        continue;
      }
      u.aboard = v.id;
      u.x = v.x;
      u.y = v.y;
      b.units.push(u);
    }
    if (walking.length) lineUp(walking, { x: Math.round(anchor.x - dir.y * (off + walking.length + 2)), y: Math.round(anchor.y + dir.x * (off + walking.length + 2)) });
  };
  // Caught in the act, the villains are at the scene and the heroes arrive the whole separation away.
  const reach = opts.scene ? sep : sep / 2;
  teams.forEach((units, team) => {
    if (team === 1 && opts.scene) {
      // Civilians run back the way the heroes came.
      stageScene(b, opts.scene, units, { x: Math.round(opts.center.x), y: Math.round(opts.center.y) }, { x: b.units[0].x, y: b.units[0].y });
      return;
    }
    const sgn = team === 0 ? 1 : -1;
    const anchor = findLandNear(b, units[0], {
      x: clamp(opts.center.x + dir.x * sgn * reach, -lim, lim),
      y: clamp(opts.center.y + dir.y * sgn * reach, -lim, lim),
    });
    if (team === 0 && rides.length) drive(units, anchor);
    else lineUp(units, anchor);
  });
  for (const u of b.units) u.acted = true;
  beginTurn(b, 0);
  return b;
}

/**
 * Somewhere near `p` to leave a vehicle, facing `v.facing`: on a road for a car; on dry land for an aircraft, which
 * could hover over the river, but then nobody could get out.
 */
function parkingNear(b: Battle, v: Unit, p: P): P | null {
  const road = (x: number, y: number) => b.city.cell(x, y).kind === 'open' && onRoad(b, v, { x, y });
  const dry = (x: number, y: number) => !b.city.isWater(x, y) && bodyOf(v, { x, y }).every((c) => !b.city.isWater(c.x, c.y));
  return findStandable(b, v, p.x, p.y, 60, vehicleKind(v).air ? dry : road) || findStandable(b, v, p.x, p.y, 60);
}

/** Is all of `v` on the street, parked at `p` facing `facing`? */
const onRoad = (b: Battle, v: Unit, p: P, facing = v.facing ?? 0): boolean => bodyOf(v, p, facing).every((c) => onStreet(c.x, c.y, b.city.seed));

/** Which way the street runs at `p`: along x (0) or along y (π/2). */
function streetAxis(b: Battle, p: P): number {
  let along = 0;
  for (let d = -20; d <= 20; d++) along += (onStreet(p.x + d, p.y, b.city.seed) ? 1 : 0) - (onStreet(p.x, p.y + d, b.city.seed) ? 1 : 0);
  return along >= 0 ? 0 : Math.PI / 2;
}

/**
 * Leave `v` near `p`, facing the first of `facings` there's room for. A car then straightens up to run along the
 * street, nose the way it was facing, if there's room.
 */
function park(b: Battle, v: Unit, p: P, facings: number[]): P {
  let at: P | null = null;
  for (const f of facings) {
    v.facing = f;
    at = parkingNear(b, v, p);
    if (at) break;
  }
  if (!at) {
    v.facing = facings[0];
    return findLandNear(b, v, p);
  }
  if (!vehicleKind(v).air) {
    const axis = streetAxis(b, at);
    const nose = Math.cos(facings[0] - axis) >= 0 ? axis : axis + Math.PI;
    if (!parkError(b, v, at.x, at.y, nose) && onRoad(b, v, at, nose)) v.facing = nose;
  }
  return at;
}

/** How far either side of the spot rival crews square up at a turf war: in easy reach of each other's guns. */
const TURF_FRONT = 15;

/**
 * Put the villains where they're pulling the job: inside the building if it's standing, the hostages huddled
 * together with someone standing over them, the goons on the doors and the superhumans wherever the job has taken them.
 * Out in the open they're gathered round the spot, or at a turf war round either end of it, with any bystanders
 * scattered about.
 */
function stageScene(b: Battle, setup: SceneSetup, villains: Unit[], at: P, safe: P): void {
  const rng = b.rng;
  const cell = b.city.cell(at.x, at.y);
  const bd = setup.indoors && cell.kind === 'floor' ? cell.building : null;
  b.scene = { x: at.x, y: at.y, label: setup.label, building: bd, held: setup.held, safe, alerted: !!setup.alerted, ...(setup.crews && { crews: setup.crews }) };
  b.log.push(setup.brief);
  const civilians = setup.civilians.map((name) => newUnit(b, { name, team: NEUTRAL, kind: 'civilian', x: 0, y: 0, powers: [] }));
  // The vehicle they're after, stopped in the street and already dented, with whoever was in it locked inside.
  let prize: Unit | null = null;
  if (setup.vehicle) {
    prize = newUnit(b, { name: VEHICLES[setup.vehicle].name, team: NEUTRAL, kind: 'vehicle', model: setup.vehicle, x: 0, y: 0, powers: [] });
    // Stopped along the street, a little askew.
    const along = rng.int(0, 3) * (Math.PI / 2);
    const p = park(b, prize, at, [along, along + Math.PI / 2]);
    prize.x = p.x;
    prize.y = p.y;
    const askew = (prize.facing ?? 0) + (rng.next() - 0.5) * 0.3;
    if (!parkError(b, prize, p.x, p.y, askew)) prize.facing = askew;
    prize.health = 0.55 + 0.2 * rng.next();
    b.units.push(prize);
    b.scene.prize = prize.id;
    for (const u of civilians) {
      u.aboard = prize.id;
      u.x = prize.x;
      u.y = prize.y;
      b.units.push(u);
    }
  }
  const where = bd
    ? (x: number, y: number) => x > bd.x0 && x < bd.x1 - 1 && y > bd.y0 && y < bd.y1 - 1 && b.city.cell(x, y).kind === 'floor'
    : (x: number, y: number) => ['open', 'rubble'].includes(b.city.cell(x, y).kind);
  const R = bd ? Math.max(bd.x1 - bd.x0, bd.y1 - bd.y0) : 40;
  const somewhere = (around = at): P => (bd ? { x: rng.int(bd.x0 + 1, bd.x1 - 2), y: rng.int(bd.y0 + 1, bd.y1 - 2) } : { x: around.x + rng.int(-12, 12), y: around.y + rng.int(-12, 12) });
  const put = (u: Unit, p: P, within = where) => {
    const q = findStandable(b, u, p.x, p.y, R, within) ?? findStandable(b, u, p.x, p.y, R, where) ?? findStandable(b, u, p.x, p.y, R) ?? findLandNear(b, u, p);
    u.x = q.x;
    u.y = q.y;
    b.units.push(u);
  };
  // Standing at the door of the vehicle they're after, not in the cell beside it: it's a lot bigger than that.
  const door = (v: Unit): P => {
    const a = (v.facing ?? 0) + Math.PI / 2;
    const r = vehicleKind(v).width / 2 + 1.5;
    return { x: Math.round(v.x + Math.cos(a) * r), y: Math.round(v.y + Math.sin(a) * r) };
  };
  const pen = prize ? door(prize) : bd ? somewhere() : at;
  const goons = villains.filter((u) => u.kind === 'mook');
  // A goon keeps an eye on the hostages if there is one; otherwise the boss does it personally.
  const guard = setup.held && civilians.length ? (goons[0] ?? villains[0]) : null;
  if (guard) put(guard, pen);
  // Hostages are herded into the room they're guarded in.
  const room = bd && guard && guard.x >= bd.x0 && guard.x < bd.x1 && guard.y >= bd.y0 && guard.y < bd.y1 ? roomAt(bd, guard.x, guard.y) : -1;
  const herded = room >= 0 ? (x: number, y: number) => where(x, y) && roomAt(bd!, x, y) === room : where;
  if (!prize) for (const u of civilians) put(u, setup.held ? pen : somewhere(), setup.held ? herded : where);
  const doors = bd ? bd.doors.filter((_, i) => i % 2 === 0) : [];
  // At a turf war each crew holds its own end of the street, facing the other across it.
  const ends = new Map<number | undefined, P>();
  const crews = [...new Set(villains.map((u) => u.crew))];
  if (crews.length > 1) {
    const a = rng.next() * Math.PI * 2;
    crews.forEach((k, i) => {
      const r = i % 2 ? TURF_FRONT : -TURF_FRONT;
      ends.set(k, { x: Math.round(at.x + Math.cos(a) * r), y: Math.round(at.y + Math.sin(a) * r) });
    });
  }
  let d = 0;
  for (const u of villains) {
    if (u === guard) continue;
    if (u.kind === 'mook' && doors.length) {
      const door = doors[d++ % doors.length];
      put(u, { x: clamp(door.x, bd!.x0 + 1, bd!.x1 - 2), y: clamp(door.y, bd!.y0 + 1, bd!.y1 - 2) });
    } else {
      put(u, somewhere(ends.get(u.crew)));
    }
  }
}

export const classSymbol = (u: Unit): string =>
  u.kind === 'vehicle' ? vehicleKind(u).icon : u.kind === 'turret' ? '⌖' : u.kind === 'civilian' ? '☺' : CLASS_INFO[primaryPower(u).cls].symbol;

// ------------------------------------------------------------------ snapshots (undo)

/** A point-in-time snapshot of a battle's mutable state, for undoing orders within a turn. */
export interface BattleSnapshot {
  rng: number;
  units: Unit[];
  turn: number;
  active: Team;
  cratersLen: number;
  logLen: number;
  winner: Team | null;
  lastSeen: [Map<string, Sighting>, Map<string, Sighting>];
  located: [Map<string, Set<string>>, Map<string, Set<string>>];
  mapped: [Set<string>, Set<string>];
  rooms: [Map<string, Set<number>>, Map<string, Set<number>>];
  nextId: number;
  hitsLen: number;
  fieldsLen: number;
  fieldsEnded: boolean[];
  toppled: number;
  razedLens: [number, number];
  sceneAlerted?: boolean;
}

function cloneUnit(u: Unit): Unit {
  return {
    ...u,
    powers: [...u.powers],
    statuses: u.statuses.map((s) => ({ ...s })),
    known: new Set(u.known),
  };
}

function cloneSightings(m: Map<string, Sighting>): Map<string, Sighting> {
  const out = new Map<string, Sighting>();
  for (const [k, v] of m) out.set(k, { ...v });
  return out;
}

function cloneSetMap<V>(m: Map<string, Set<V>>): Map<string, Set<V>> {
  const out = new Map<string, Set<V>>();
  for (const [k, v] of m) out.set(k, new Set(v));
  return out;
}

/** Capture a lossless snapshot of `b` before a player order. */
export function snapshotBattle(b: Battle): BattleSnapshot {
  return {
    rng: b.rng.state(),
    units: b.units.map(cloneUnit),
    turn: b.turn,
    active: b.active,
    cratersLen: b.craters.length,
    logLen: b.log.length,
    winner: b.winner,
    lastSeen: [cloneSightings(b.lastSeen[0]), cloneSightings(b.lastSeen[1])],
    located: [cloneSetMap(b.located[0]), cloneSetMap(b.located[1])],
    mapped: [new Set(b.mapped[0]), new Set(b.mapped[1])],
    rooms: [cloneSetMap(b.rooms[0]), cloneSetMap(b.rooms[1])],
    nextId: b.nextId,
    hitsLen: b.city.hits.length,
    fieldsLen: b.city.fields.length,
    fieldsEnded: b.city.fields.map((f) => !!f.ended),
    toppled: b.toppled,
    razedLens: [b.razed[0].length, b.razed[1].length],
    sceneAlerted: b.scene?.alerted,
  };
}

/**
 * Restore `b` in place to an earlier snapshot, preserving the `Battle` and `CityState` object identities while
 * bumping `b.version` monotonically so every derived cache invalidates.
 */
export function restoreBattle(b: Battle, snap: BattleSnapshot): void {
  b.rng.restore(snap.rng);
  b.units = snap.units.map(cloneUnit);
  b.turn = snap.turn;
  b.active = snap.active;
  b.craters.length = snap.cratersLen;
  b.log.length = snap.logLen;
  b.winner = snap.winner;
  b.lastSeen = [cloneSightings(snap.lastSeen[0]), cloneSightings(snap.lastSeen[1])];
  b.located = [cloneSetMap(snap.located[0]), cloneSetMap(snap.located[1])];
  b.mapped = [new Set(snap.mapped[0]), new Set(snap.mapped[1])];
  b.rooms = [cloneSetMap(snap.rooms[0]), cloneSetMap(snap.rooms[1])];
  b.nextId = snap.nextId;
  b.city.rollback(snap.hitsLen, snap.fieldsLen, snap.fieldsEnded);
  b.toppled = snap.toppled;
  b.razed[0].length = snap.razedLens[0];
  b.razed[1].length = snap.razedLens[1];
  if (b.scene && snap.sceneAlerted !== undefined) b.scene.alerted = snap.sceneAlerted;
  b.actor = undefined;
  b.version++;
}
