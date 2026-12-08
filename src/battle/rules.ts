import { CLASSES, CLASS_INFO, TRUMP_VARIANT_DESC, powerTitle, type Power, type PowerClass } from '../core/powers';
import { ELEMENT_INFO, type Element } from '../core/elements';
import { clamp, makeRng } from '../core/rng';
import * as S from '../core/scale';
import type { Hero } from '../core/generate';
import { buildingsInRect } from '../world/city';
import { FIELD_INFO, FIELD_OF, SHAKE_MULT, blockedAt, cragSize, fieldsAt, riftCracks, type Field } from './fields';
import {
  castLine, findPath, flood, lineOfFire, lineOfSight, reachable, walkPath, type Flood, type MoveProfile, type PathOpts, type PathResult,
} from './nav';
import { CityState, touchesRect, type StructHit } from './structures';
import {
  NEUTRAL, type ActionDef, type Battle, type BattleEvent, type Crater, type P, type Side, type Status, type Target, type Team, type Unit,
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

const isEquipmentOrMundane = (p: Power): boolean => !!(p.mundane || p.gear);
const isMundaneUnit = (u: Unit): boolean => u.kind === 'mook' || u.kind === 'civilian';

/** Whether Trump powers (suppress, empower, mimic) can affect this unit. Equipment and mundanes are unaffected. */
export function trumpAffected(u: Unit): boolean {
  if (isMundaneUnit(u)) return false;
  return u.powers.some((p) => !isEquipmentOrMundane(p)) || (!!u.mimic && !isEquipmentOrMundane(u.mimic));
}

/**
 * The powers a unit can use right now: base powers, plus anything appended by
 * breaker state / changed form / mimicry, with Trump modifiers applied.
 * Powers pushed below rating 1 stop working entirely. Equipment and mundanes are unaffected.
 */
export function effectivePowers(u: Unit): Power[] {
  const delta = isMundaneUnit(u) ? 0 : ratingDelta(u);
  const out: Power[] = [];
  const add = (p: Power): boolean => {
    if (isEquipmentOrMundane(p)) {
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

export function unitStats(u: Unit): Stats {
  const ps = effectivePowers(u);
  const best = Object.fromEntries(CLASSES.map((c) => [c, 0])) as Record<PowerClass, number>;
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
    dodge: 0.03 * Math.max(best.Mover, best.Thinker),
    crit: 0.04 * best.Thinker,
    aquatic: aquatic || best.Mover > 0,
  };
}

export const hpOf = (u: Unit): number => Math.max(0, u.health * unitStats(u).maxHp);

/** Structural damage multipliers: Shakers bring buildings down, Brutes and Breakers punch through walls. */
const STRUCT_MULT = { breaker: 3, melee: 1, ranged: 0.5, aoe: 6 };

/** Damage a unit does to a wall it barrels into (Brutes, or Breakers in breaker state); 0 if it can't. */
export function wallBreakPower(u: Unit): number {
  let r = 0;
  for (const p of effectivePowers(u)) {
    if (p.mundane) continue; // however tough the training or the armour, people use the door
    if (p.cls === 'Brute' || (p.cls === 'Breaker' && u.breaker)) r = Math.max(r, p.rating);
  }
  return r > 0 ? S.damageFor(r) * STRUCT_MULT.breaker : 0;
}

/** Can this unit smash through walls while moving (walking Brute, or Breaker in breaker state)? */
export const canBreakWalls = (u: Unit): boolean => unitStats(u).best.Mover === 0 && wallBreakPower(u) > 0;

/** Toggle whether `u` paths around walls instead of crashing through them. */
export function setAvoidWalls(b: Battle, u: Unit, avoid: boolean): void {
  if (!!u.avoidWalls === avoid) return;
  u.avoidWalls = avoid;
  b.version++;
}

export function moveProfile(u: Unit): MoveProfile {
  const st = unitStats(u);
  return { fly: st.best.Mover > 0, aquatic: st.aquatic, breakPower: u.avoidWalls ? 0 : wallBreakPower(u) };
}

function structMult(u: Unit, a: ActionDef): number {
  const base =
    a.kind === 'aoe' ? STRUCT_MULT.aoe : a.kind === 'ranged' ? STRUCT_MULT.ranged : wallBreakPower(u) > 0 ? STRUCT_MULT.breaker : STRUCT_MULT.melee;
  return base * (a.element === '地' ? 1.5 : 1);
}
export const hasStatus = (u: Unit, kind: Status['kind']): Status | undefined => u.statuses.find((s) => s.kind === kind);
export const primaryPower = (u: Unit): Power =>
  u.powers.reduce((a, b) => (b.rating > a.rating ? b : a), u.powers[0]);

// ------------------------------------------------------------------ geometry

export const dist = (a: P, b: P): number => S.cheb(a.x, a.y, b.x, b.y);
export const alive = (b: Battle): Unit[] => b.units.filter((u) => !u.down);
/** Are these two on opposite sides? Civilians are nobody's enemy. */
export const isFoe = (a: Unit, o: Unit): boolean => a.team !== o.team && a.team !== NEUTRAL && o.team !== NEUTRAL;
const sideOf = (u: Unit): Team | undefined => (u.team === NEUTRAL ? undefined : u.team);
export const unitById = (b: Battle, id: string): Unit | undefined => b.units.find((u) => u.id === id);

export function inBounds(x: number, y: number): boolean {
  return Math.abs(x) < S.REGION_HALF && Math.abs(y) < S.REGION_HALF;
}

export function occupant(b: Battle, x: number, y: number): Unit | undefined {
  return b.units.find((u) => !u.down && u.x === x && u.y === y);
}

/** Can `u` end a move at (x, y)? Returns an error message or null. */
export function standError(b: Battle, u: Unit, x: number, y: number): string | null {
  if (!inBounds(x, y)) return 'Out of bounds';
  const o = occupant(b, x, y);
  if (o && o !== u) return 'Occupied';
  const kind = b.city.cell(x, y).kind;
  if (kind === 'wall') return 'Wall';
  if (kind === 'open' && b.city.isWater(x, y) && !unitStats(u).aquatic) return 'Water — needs a Mover or a 水/澤 power';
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

/** How close `obs` must be to hear `tgt` through walls. */
export function hearingRange(obs: Unit, tgt: Unit): number {
  return Math.max(1.5, (8 + 0.03 * unitStats(tgt).signature) / stealthDivisor(obs, tgt));
}

/**
 * Does `o` notice `t`? Needs detection range, then either a clear line of
 * sight, being close enough to hear, or being a Thinker (who see through walls).
 */
export function canSee(b: Battle, o: Unit, t: Unit): boolean {
  if (o.down) return false;
  const d = dist(o, t);
  if (d > detectRange(o, t)) return false;
  if (d <= hearingRange(o, t) || unitStats(o).best.Thinker > 0) return true;
  return lineOfSight(b.city, o, t);
}

export function visibleTo(b: Battle, team: Side, u: Unit): boolean {
  if (u.team === team) return true;
  if (u.down) return false;
  if (u.revealed > 0 || inGlare(b, u.x, u.y)) return true;
  for (const o of b.units) {
    if (o.team === team && canSee(b, o, u)) return true;
  }
  return false;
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
  if (b.lastSeen[1].size) raiseAlarm(b, ev);
}

/** The villains realise the heroes are here, and stop what they were doing. */
function raiseAlarm(b: Battle, ev?: BattleEvent[]): void {
  if (!b.scene || b.scene.alerted) return;
  b.scene.alerted = true;
  const text = "The villains know you're here.";
  if (ev) log(b, ev, text);
  else b.log.push(text);
}

/** Is this villain still busy with the job, not yet aware of the heroes? */
export const onTheJob = (b: Battle, u: Unit): boolean => u.team === 1 && !!b.scene && !b.scene.alerted;

// ------------------------------------------------------------------ actions

const ATTACK_VERBS: Partial<Record<PowerClass, string>> = {
  Brute: 'Smash', Striker: 'Strike', Blaster: 'Blast', Shaker: 'Shake',
};

export const minionCap = (rating: number): number => 1 + Math.floor(rating / 3);
export const turretCap = (rating: number): number => 1 + Math.floor(rating / 5);

const ownedBy = (b: Battle, u: Unit, kind: Unit['kind']): Unit[] =>
  b.units.filter((m) => !m.down && m.ownerId === u.id && m.kind === kind);

const effectLine = (e: Element, chance: number): string =>
  `${ELEMENT_INFO[e].effectName} (${Math.round(chance * 100)}%): ${ELEMENT_INFO[e].effectDesc}`;

export function actionsFor(b: Battle, u: Unit): ActionDef[] {
  const ps = effectivePowers(u);
  const st = unitStats(u);
  const out: ActionDef[] = [];
  // Weapons go by their name; armour just hits harder.
  const label = (p: Power): string => `${p.gear && p.cls !== 'Brute' ? p.gear : ATTACK_VERBS[p.cls]} ${p.rating}`;
  const melee = (p: Power, mult: number, proc: number): ActionDef => ({
    id: `melee:${p.id}`, kind: 'melee', label: label(p), power: p, rating: p.rating,
    element: p.element, range: 1, mult, proc, target: 'enemy',
    desc: `Melee hit for ~${S.formatNum(S.damageFor(p.rating) * mult)}. ${effectLine(p.element, proc)}`,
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
          desc: `Ranged hit for ~${S.formatNum(S.damageFor(p.rating) * 0.8)} up to ${S.formatMeters(S.blastRange(p.rating))}. ${effectLine(p.element, 0.35)}`,
        });
        break;
      case 'Shaker': {
        const field = FIELD_INFO[FIELD_OF[p.element]];
        const lasts = field.turns ? `for ${field.turns(p.rating)} turns` : 'for good';
        out.push({
          id: `aoe:${p.id}`, kind: 'aoe', label: label(p), power: p, rating: p.rating, element: p.element,
          range: S.shakeRange(p.rating), radius: S.shakeRadius(p.rating), mult: SHAKE_MULT, proc: 0.25, target: 'point',
          desc: `Hits everyone within ${S.formatMeters(S.shakeRadius(p.rating))} of a point up to ${S.formatMeters(S.shakeRange(p.rating))} away for ~${S.formatNum(S.damageFor(p.rating) * SHAKE_MULT)}, and changes the ground there ${lasts}. ${field.rules} ${effectLine(p.element, 0.25)}`,
        });
        break;
      }
      case 'Master': {
        const have = ownedBy(b, u, 'minion').length;
        if (have < minionCap(p.rating)) {
          out.push({
            id: `summon:${p.id}`, kind: 'summon', label: `Summon ${p.rating}`, power: p, rating: p.rating, element: p.element,
            range: 0, target: 'self',
            desc: `Summon ${minionCap(p.rating) - have} minion(s) with ${(p.sub ?? []).map(powerTitle).join(', ')}.`,
          });
        }
        break;
      }
      case 'Tinker': {
        const have = ownedBy(b, u, 'turret').length;
        if (have < turretCap(p.rating)) {
          out.push({
            id: `turret:${p.id}`, kind: 'turret', label: `Turret ${p.rating}`, power: p, rating: p.rating, element: p.element,
            range: 1, target: 'self',
            desc: `Deploy a stationary turret with ${ELEMENT_INFO[p.element].adj} Blaster ${Math.max(1, p.rating - 1)}.`,
          });
        }
        break;
      }
      case 'Thinker':
        out.push({
          id: `analyze:${p.id}`, kind: 'analyze', label: `Analyze ${p.rating}`, power: p, rating: p.rating, element: p.element,
          range: Math.round(st.vision), target: 'enemy',
          desc: `Reveal all of a target's powers and expose it: +${Math.round(analyzeBonus(p.rating) * 100)}% damage taken for 2 turns.`,
        });
        break;
      case 'Trump': {
        const v = p.variant ?? 'suppress';
        if (v === 'mimic' && u.mimic) break;
        out.push({
          id: `${v}:${p.id}`, kind: v, label: `${v[0].toUpperCase()}${v.slice(1)} ${p.rating}`, power: p, rating: p.rating,
          element: p.element, range: S.trumpRange(p.rating), target: v === 'empower' ? 'ally' : v === 'mimic' ? 'other' : 'enemy',
          desc: `${TRUMP_VARIANT_DESC[v]} Range ${S.formatMeters(S.trumpRange(p.rating))}. Strength ${v === 'suppress' ? suppressAmount(p.rating) : v === 'empower' ? empowerAmount(p.rating) : p.rating}.`,
        });
        break;
      }
      case 'Stranger':
        if (!u.hidden) {
          out.push({
            id: `vanish:${p.id}`, kind: 'vanish', label: `Vanish ${p.rating}`, power: p, rating: p.rating, element: p.element,
            range: 0, target: 'self', desc: 'Hide. Enemies must get much closer to notice you. Your next attack from hiding deals double damage.',
          });
        }
        break;
      case 'Breaker':
        if (!u.breaker) {
          out.push({
            id: `breaker:${p.id}`, kind: 'breaker', label: `Break ${p.rating}`, power: p, rating: p.rating, element: p.element,
            range: 0, target: 'self', desc: `Enter breaker state, gaining ${(p.sub ?? []).map(powerTitle).join(', ')}.`,
          });
        }
        break;
      case 'Changer':
        if (!u.changed) {
          out.push({
            id: `changer:${p.id}`, kind: 'changer', label: `Transform ${p.rating}`, power: p, rating: p.rating, element: p.element,
            range: 0, target: 'self', desc: `Change form, gaining ${(p.sub ?? []).map(powerTitle).join(', ')}.`,
          });
        }
        break;
      case 'Mover':
        break;
    }
  }
  if (u.kind !== 'turret' && !out.some((a) => a.kind === 'melee')) {
    out.unshift({
      id: 'melee:punch', kind: 'melee', label: 'Punch', rating: 2, range: 1, mult: 1, proc: 0, target: 'enemy',
      desc: `An ordinary punch for ~${S.formatNum(S.damageFor(2))}.`,
    });
  }
  return out;
}

export const analyzeBonus = (r: number): number => 0.2 + 0.03 * r;
export const suppressAmount = (r: number): number => Math.ceil(r / 3);
export const empowerAmount = (r: number): number => Math.ceil(r / 4);

/** Why `u` can't do `a` to `t` from where it stands, or null if it can. */
export function targetError(b: Battle, u: Unit, a: ActionDef, t: Target): string | null {
  if (u.acted) return 'Already acted this turn';
  if (a.target === 'self') return null;
  const attack = a.kind === 'melee' || a.kind === 'ranged';
  if (a.target === 'point' || (attack && !t.unit)) {
    if (t.x === undefined || t.y === undefined) return 'Pick a point';
    if (S.cheb(u.x, u.y, t.x, t.y) > a.range) return 'Out of range';
    if (attack) {
      const kind = b.city.cell(t.x, t.y).kind;
      if (kind !== 'wall' && kind !== 'door') return 'Pick an enemy or a wall';
      if (a.kind === 'ranged') return shotError(b, u, { x: t.x, y: t.y });
    }
    return null;
  }
  const v = t.unit;
  if (!v || v.down) return 'Pick a target';
  if (a.target === 'enemy' && v.team === u.team) return 'Pick an enemy';
  if (a.target === 'ally' && v.team !== u.team) return 'Pick an ally';
  if (a.target === 'other' && v === u) return 'Pick someone else';
  if ((a.kind === 'suppress' || a.kind === 'empower' || a.kind === 'mimic') && !trumpAffected(v)) {
    return 'Unaffected by Trump powers';
  }
  if (v.team !== u.team && !visibleTo(b, u.team, v)) return 'Cannot see target';
  if (dist(u, v) > a.range) return 'Out of range';
  return a.kind === 'ranged' ? shotError(b, u, v) : null;
}

function shotError(b: Battle, from: P, to: P): string | null {
  if (!lineOfSight(b.city, from, to)) return 'No line of sight';
  if (!lineOfFire(b.city, from, to)) return 'The gale would blow the shot off course';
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
  const fits = (x: number, y: number) => S.cheb(x, y, tp.x, tp.y) <= a.range && (!los || lineOfFire(b.city, { x, y }, tp));
  if (fits(u.x, u.y)) return { x: u.x, y: u.y, path: null };
  const d = dist(u, tp);
  if (d - a.range > u.moveLeft) return null;
  const prof = moveProfile(u);
  const walk: PathOpts = orders ? { ...ORDERS, budget: { nodes: ORDERS_APPROACH } } : AI_APPROACH;
  let tries = 0;
  // Walkers can't always get as far as the crow flies; once a grid spot is worth reaching, flood the whole move
  // so the grid doesn't waste path searches on spots they can't get to this turn.
  let far: Flood | undefined;
  const reaches = (c: P): boolean => {
    if (prof.fly || u.moveLeft > APPROACH_FLOOD) return true;
    far ??= flood(b.city, prof, u, u.moveLeft);
    return far.cost[(c.y - far.y0) * far.size + c.x - far.x0] >= 0;
  };
  const route = (c: P, known: boolean): Approach | null => {
    if (standError(b, u, c.x, c.y) || !fits(c.x, c.y) || (!known && !reaches(c))) return null;
    tries++;
    const path = findPath(b.city, prof, u, c, u.moveLeft, walk);
    return path && { x: c.x, y: c.y, path };
  };
  // Spots within this many metres that `u` can reach for no more movement than that have been tried already.
  let searched = -1;
  let tried: Uint8Array | undefined;
  const fresh = (c: P) => S.cheb(c.x, c.y, u.x, u.y) > searched || !tried![(c.y - u.y + searched) * (2 * searched + 1) + c.x - u.x + searched];
  const candidates: P[] = [];
  if (a.range <= 1) {
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) candidates.push({ x: tp.x + dx, y: tp.y + dy });
  } else {
    // Every spot a short move reaches, cheapest first, so a step round a corner for a clear shot isn't missed.
    searched = Math.min(Math.floor(u.moveLeft), u.moveLeft > 2 * APPROACH_SEARCH ? APPROACH_NEAR : APPROACH_SEARCH);
    tried = new Uint8Array((2 * searched + 1) ** 2);
    for (const c of reachable(b.city, prof, u, searched)) {
      tried[(c.y - u.y + searched) * (2 * searched + 1) + c.x - u.x + searched] = 1;
      if (S.cheb(c.x, c.y, tp.x, tp.y) > a.range) continue;
      const at = route(c, true);
      if (at) return at;
      if (tries >= 6) return null;
    }
    if (u.moveLeft < searched + 1) return null;
    // Further than that, try a grid over the ground that's both within reach and within range.
    const m = Math.floor(u.moveLeft);
    const r = Math.floor(a.range);
    const x0 = Math.max(u.x - m, tp.x - r);
    const x1 = Math.min(u.x + m, tp.x + r);
    const y0 = Math.max(u.y - m, tp.y - r);
    const y1 = Math.min(u.y + m, tp.y + r);
    const step = Math.max(1, Math.ceil(Math.max(x1 - x0, y1 - y0) / APPROACH_SEARCH));
    for (let x = x0; x <= x1; x += step) for (let y = y0; y <= y1; y += step) candidates.push({ x, y });
  }
  const options = candidates
    .filter((c) => S.cheb(c.x, c.y, u.x, u.y) <= u.moveLeft && fresh(c))
    .sort((p, q) => S.cheb(p.x, p.y, u.x, u.y) - S.cheb(q.x, q.y, u.x, u.y));
  for (const c of options) {
    const at = route(c, searched < 0);
    if (at) return at;
    if (tries >= 6) break;
  }
  return null;
}

// ------------------------------------------------------------------ execution

/** Log a line. `ids` are the units involved, actor first, so the UI can hide what the player can't see. */
function log(b: Battle, ev: BattleEvent[], text: string, ...ids: string[]): void {
  b.log.push(text);
  ev.push({ t: 'log', text, ids });
}

/** Route `u` would take to `to` this turn on the player's orders, or null if it can't get there. */
export function routeTo(b: Battle, u: Unit, to: P): PathResult | null {
  return findPath(b.city, moveProfile(u), u, to, u.moveLeft, ORDERS);
}

export function moveUnit(b: Battle, u: Unit, to: P, route?: PathResult | null): BattleEvent[] {
  const err = standError(b, u, to.x, to.y);
  if (err) throw new Error(err);
  const r = route ?? routeTo(b, u, to);
  if (!r) throw new Error(dist(u, to) > u.moveLeft ? 'Too far this turn' : 'No way through');
  const ev: BattleEvent[] = [{
    t: 'move', id: u.id, from: { x: u.x, y: u.y }, to: { x: to.x, y: to.y },
    path: r.path.length > 2 ? r.path.map((p) => ({ x: p.x, y: p.y })) : undefined,
  }];
  u.moveLeft = Math.max(0, u.moveLeft - r.cost);
  u.x = to.x;
  u.y = to.y;
  if (r.breaks.length) {
    const power = wallBreakPower(u);
    b.actor = sideOf(u);
    for (const c of r.breaks) structural(b, ev, { x: c.x + 0.5, y: c.y + 0.5, r: 1, square: true, dmg: power });
    b.actor = undefined;
    log(b, ev, `${u.name} smashes through ${r.breaks.length === 1 ? 'a wall' : `${r.breaks.length} walls`}.`, u.id);
  }
  b.version++;
  updateSightings(b, ev);
  return ev;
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
  // Only look at buildings near the impact: a rating-10 Shaker zone can span the whole city.
  const R = Math.min(hit.r, 600);
  const touched = buildingsInRect(hit.x - R, hit.y - R, hit.x + R, hit.y + R, city.seed, 5_000).filter((bd) => touchesRect(hit, bd));
  let fell = 0;
  let breach: P | null = null;
  for (const bd of touched) {
    const dmg = city.damageOn(bd);
    if (dmg >= bd.structHp) {
      if (dmg - hit.dmg < bd.structHp && ++fell <= 24) {
        ev.push({ t: 'collapse', x0: bd.x0, y0: bd.y0, x1: bd.x1, y1: bd.y1, height: bd.height });
      }
      continue;
    }
    if (breach) continue;
    // The wall cell nearest the impact.
    let wx = Math.max(bd.x0, Math.min(bd.x1 - 1, Math.floor(hit.x)));
    let wy = Math.max(bd.y0, Math.min(bd.y1 - 1, Math.floor(hit.y)));
    if (wx > bd.x0 && wx < bd.x1 - 1 && wy > bd.y0 && wy < bd.y1 - 1) {
      const toEdge = [wx - bd.x0, bd.x1 - 1 - wx, wy - bd.y0, bd.y1 - 1 - wy];
      const m = toEdge.indexOf(Math.min(...toEdge));
      if (m === 0) wx = bd.x0;
      else if (m === 1) wx = bd.x1 - 1;
      else if (m === 2) wy = bd.y0;
      else wy = bd.y1 - 1;
    }
    if (city.wallBroken(bd, wx, wy) && city.damageAt(wx, wy) - hit.dmg < bd.wallHp) breach = { x: wx, y: wy };
  }
  if (breach) ev.push({ t: 'breach', ...breach });
  b.toppled += fell;
  if (fell) {
    const wide = hit.r > R;
    log(b, ev, fell === 1 && !wide ? 'A building collapses.' : `${fell}${wide ? '+' : ''} buildings collapse${wide ? ` across ${S.formatMeters(2 * hit.r)}` : ''}.`);
  }
  for (const { u, bd } of sheltering) {
    if (u.down || !city.collapsed(bd!)) continue;
    const crush = S.damageFor(4 + bd!.height / 15);
    log(b, ev, `${u.name} is caught in the collapse!`, u.id);
    applyDamage(b, u, crush, ev);
  }
}

function newUnit(b: Battle, partial: Omit<Unit, 'id' | 'statuses' | 'moveLeft' | 'acted' | 'hidden' | 'revealed' | 'down' | 'known' | 'analyzed' | 'breaker' | 'changed' | 'health'>): Unit {
  return {
    id: `u${b.nextId++}`, statuses: [], moveLeft: 0, acted: true, hidden: false, revealed: 0, down: false,
    known: new Set(), analyzed: false, breaker: false, changed: false, health: 1, ...partial,
  };
}

function knockDown(b: Battle, u: Unit, ev: BattleEvent[]): void {
  if (u.down) return;
  u.down = true;
  u.health = 0;
  if (u.kind === 'civilian') u.harmedBy = b.actor;
  ev.push({ t: 'down', id: u.id });
  log(b, ev, `${u.name} is ${u.kind === 'minion' || u.kind === 'turret' ? 'destroyed' : u.kind === 'civilian' ? 'badly hurt' : 'down'}!`, u.id);
  for (const m of b.units) {
    if (m.ownerId === u.id && !m.down) {
      m.down = true;
      ev.push({ t: 'down', id: m.id });
    }
  }
}

function applyDamage(b: Battle, u: Unit, amount: number, ev: BattleEvent[], extra: Partial<Extract<BattleEvent, { t: 'damage' }>> = {}): void {
  const shield = hasStatus(u, 'shield');
  let absorbed = 0;
  if (shield) {
    absorbed = Math.min(shield.value, amount);
    shield.value -= absorbed;
    amount -= absorbed;
    if (shield.value <= 0) u.statuses = u.statuses.filter((s) => s !== shield);
  }
  u.health -= amount / unitStats(u).maxHp;
  ev.push({ t: 'damage', id: u.id, amount, health: Math.max(0, u.health), absorbed: absorbed || undefined, ...extra });
  if (u.health <= 1e-9) knockDown(b, u, ev);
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
  let dodge = clamp(st.dodge - 0.03 * sa.best.Thinker, 0, 0.45);
  if (a.kind === 'aoe') dodge *= 0.5;
  if (el === '天' || splash || hasStatus(tgt, 'stun') || inGlare(b, tgt.x, tgt.y)) dodge = 0;
  if (rng.chance(dodge)) {
    ev.push({ t: 'damage', id: tgt.id, amount: 0, health: tgt.health, dodged: true });
    log(b, ev, `${tgt.name} dodges ${att.name}'s ${a.label}.`, att.id, tgt.id);
    return;
  }
  let dmg = S.damageFor(a.rating) * (opts.mult ?? a.mult ?? 1) * (0.85 + 0.3 * rng.next());
  const crit = !splash && rng.chance(sa.crit);
  if (crit) dmg *= 1.75;
  const ambush = !splash && att.hidden;
  if (ambush) dmg *= 2;
  const exposed = hasStatus(tgt, 'exposed');
  if (exposed) dmg *= 1 + exposed.value;
  const proc = !splash && !!el && rng.chance(a.proc ?? 0);
  if (proc && el === '天') dmg *= 1.5;
  const verb = crit ? 'critically hits' : 'hits';
  if (!splash) log(b, ev, `${att.name}${ambush ? ' (from hiding)' : ''} ${verb} ${tgt.name} with ${a.label} for ${S.formatNum(dmg)}.`, att.id, tgt.id);
  applyDamage(b, tgt, dmg, ev, { crit, ambush, element: el, proc });

  if (proc && el) applyElement(b, att, tgt, a, dmg, ev);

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

/** A melee or ranged attack aimed at a wall. */
function hitWall(b: Battle, u: Unit, a: ActionDef, x: number, y: number, ev: BattleEvent[]): void {
  const dmg = S.damageFor(a.rating) * (a.mult ?? 1) * structMult(u, a);
  const r = Math.max(0.75, S.craterRadius(a.rating));
  const bd = b.city.cell(x, y).building;
  log(b, ev, `${u.name} hits a wall with ${a.label} for ${S.formatNum(dmg)}${bd ? ` (wall ${S.formatNum(bd.wallHp)})` : ''}.`, u.id);
  if (r > 0.25 && S.craterRadius(a.rating) > 0.25) {
    const crater = { x: x + 0.5, y: y + 0.5, r: S.craterRadius(a.rating), element: a.element };
    b.craters.push(crater);
    ev.push({ t: 'crater', crater });
  }
  structural(b, ev, { x: x + 0.5, y: y + 0.5, r, square: false, dmg });
}

function applyElement(b: Battle, att: Unit, tgt: Unit, a: ActionDef, dmg: number, ev: BattleEvent[]): void {
  const el = a.element!;
  const info = ELEMENT_INFO[el];
  const say = (u: Unit, text: string) => ev.push({ t: 'status', id: u.id, text, color: info.color });
  switch (info.effect) {
    case 'exalt':
      say(tgt, 'Exalted!');
      break;
    case 'mire':
      if (!tgt.down) {
        addStatus(tgt, { kind: 'mire', turns: 1, value: 0.25 });
        say(tgt, 'Mired');
      }
      break;
    case 'burn':
      if (!tgt.down) {
        addStatus(tgt, { kind: 'burn', turns: 2, value: dmg * 0.25, by: b.actor });
        say(tgt, 'Burning');
      }
      break;
    case 'shock':
      if (!tgt.down) {
        addStatus(tgt, { kind: 'stun', turns: 1, value: 0 });
        say(tgt, 'Shocked');
      }
      break;
    case 'gust':
      if (!tgt.down) hurl(b, tgt, tgt.x - att.x, tgt.y - att.y, S.knockbackDist(a.rating), S.damageFor(a.rating), info.color, ev);
      break;
    case 'drain': {
      const heal = dmg * 0.3;
      const sa = unitStats(att);
      att.health = Math.min(1, att.health + heal / sa.maxHp);
      ev.push({ t: 'heal', id: att.id, amount: heal, health: att.health });
      break;
    }
    case 'bulwark':
      addStatus(att, { kind: 'shield', turns: 1, value: dmg * 0.4 });
      say(att, `Shield ${S.formatNum(dmg * 0.4)}`);
      break;
    case 'quake': {
      const radius = Math.max(2, S.craterRadius(a.rating) * 3);
      say(tgt, 'Quake!');
      for (const o of alive(b)) {
        if (o === att || o === tgt) continue;
        if (dist(o, tgt) <= radius) strike(b, att, o, a, ev, { mult: (a.mult ?? 1) * 0.3, splash: true });
      }
      break;
    }
  }
}

/** Fling `u` up to `kb` metres along (dx, dy). */
function hurl(b: Battle, u: Unit, dx: number, dy: number, kb: number, power: number, color: string, ev: BattleEvent[]): void {
  const len = Math.hypot(dx, dy) || 1;
  const lim = S.REGION_HALF - 2;
  const aim = { x: Math.round(clamp(u.x + (dx / len) * kb, -lim, lim)), y: Math.round(clamp(u.y + (dy / len) * kb, -lim, lim)) };
  // Flung bodies crash through walls they're hit hard enough to break, and stop at the rest.
  const flight = castLine(b.city, { fly: false, aquatic: true, breakPower: power }, u, aim, kb);
  const from = { x: u.x, y: u.y };
  for (const c of flight.breaks) structural(b, ev, { x: c.x + 0.5, y: c.y + 0.5, r: 1, square: true, dmg: power });
  const to = findStandable(b, u, flight.end.x, flight.end.y, 6) ?? from;
  ev.push({ t: 'knockback', id: u.id, from, to });
  u.x = to.x;
  u.y = to.y;
  const walls = flight.breaks.length;
  ev.push({ t: 'status', id: u.id, text: `Hurled ${S.formatMeters(dist(from, to))}${walls ? ` through ${walls} wall${walls === 1 ? '' : 's'}` : ''}`, color });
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
        log(b, ev, 'The water puts the fire out.');
      }
    }
  }
  b.city.addField(f);
  ev.push({ t: 'field', field: f });
  log(b, ev, info.rises, u.id);
  const reach = kind === 'crags' ? cragSize(f) + 4 : kind === 'rift' ? Math.ceil(riftCracks(f).half) + 4 : 0;
  for (const o of alive(b)) {
    if (S.cheb(o.x, o.y, f.x, f.y) > f.r) continue;
    if (reach && blockedAt([f], o.x, o.y)) {
      if (kind === 'rift') {
        log(b, ev, `${o.name} falls into the rift.`, o.id);
        applyDamage(b, o, S.damageFor(a.rating) * SHAKE_MULT * 0.4 * (0.85 + 0.3 * b.rng.next()), ev, { element: a.element });
        if (o.down) continue;
      }
      const from = { x: o.x, y: o.y };
      const to = findStandable(b, o, o.x, o.y, reach);
      if (to) {
        ev.push({ t: 'knockback', id: o.id, from, to });
        o.x = to.x;
        o.y = to.y;
        ev.push({ t: 'status', id: o.id, text: kind === 'rift' ? 'Climbs out' : 'Thrown clear', color: ELEMENT_INFO[f.element].color });
      }
    }
    if (info.exposes && o.hidden && inGlare(b, o.x, o.y)) {
      o.hidden = false;
      ev.push({ t: 'state', id: o.id, text: 'Revealed', hidden: false });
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
      log(b, ev, `${u.name} ${f.kind === 'fire' ? 'is caught in the fire' : 'is struck by lightning'} for ${S.formatNum(dmg)}.`, u.id);
      applyDamage(b, u, dmg, ev, { element: f.element });
      if (info.stun && !u.down && b.rng.chance(info.stun)) {
        addStatus(u, { kind: 'stun', turns: 1, value: 0 });
        ev.push({ t: 'status', id: u.id, text: 'Shocked', color });
      }
    }
    if (info.blows && !u.down) {
      // Out from the eye and round with the wind.
      const ang = u.x === f.x && u.y === f.y ? b.rng.next() * Math.PI * 2 : Math.atan2(u.y - f.y, u.x - f.x) + 0.9;
      log(b, ev, `The gale throws ${u.name} about.`, u.id);
      hurl(b, u, Math.cos(ang), Math.sin(ang), Math.max(2, f.r * 0.5), S.damageFor(f.rating), color, ev);
    }
    if (info.exposes && u.hidden) {
      u.hidden = false;
      ev.push({ t: 'state', id: u.id, text: 'Revealed', hidden: false });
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
  ev.push({ t: 'attack', id: u.id, targetId: t.unit?.id, from: { x: u.x, y: u.y }, at, kind: a.kind, rating: a.rating, element: a.element, radius: a.radius, label: a.label });
  if (a.power) u.known.add(a.power.id);
  const wasHidden = u.hidden;

  switch (a.kind) {
    case 'melee':
    case 'ranged':
      if (t.unit) strike(b, u, t.unit, a, ev);
      else hitWall(b, u, a, at.x, at.y, ev);
      break;
    case 'aoe': {
      log(b, ev, `${u.name} unleashes ${a.label}.`, u.id);
      const r = a.radius ?? 1;
      for (const o of alive(b)) {
        if (o === u) continue;
        if (S.cheb(o.x, o.y, at.x, at.y) <= r) strike(b, u, o, a, ev);
      }
      structural(b, ev, { x: at.x + 0.5, y: at.y + 0.5, r: r + 0.5, square: true, dmg: S.damageFor(a.rating) * (a.mult ?? 1) * structMult(u, a) });
      if (a.element) raiseField(b, u, a, at, ev);
      break;
    }
    case 'summon': {
      const p = a.power!;
      const n = minionCap(p.rating) - ownedBy(b, u, 'minion').length;
      const names = ELEMENT_INFO[p.element].lex.minion;
      for (let i = 0; i < n; i++) {
        const m = newUnit(b, {
          name: b.rng.pick(names), team: u.team, kind: 'minion', ownerId: u.id, x: u.x, y: u.y,
          powers: (p.sub ?? []).map((s) => ({ ...s, id: `${s.id}-${b.nextId}` })),
        });
        if (!placeNear(b, m, u)) break;
        b.units.push(m);
        ev.push({ t: 'spawn', id: m.id });
      }
      log(b, ev, `${u.name} summons ${n} minion${n === 1 ? '' : 's'}.`, u.id);
      break;
    }
    case 'turret': {
      const p = a.power!;
      const m = newUnit(b, {
        name: `${u.name}'s turret`, team: u.team, kind: 'turret', ownerId: u.id, x: u.x, y: u.y,
        powers: [{ id: `turret-${b.nextId}`, cls: 'Blaster', rating: Math.max(1, p.rating - 1), element: p.element, desc: 'Automated gun platform.' }],
      });
      if (placeNear(b, m, u)) {
        b.units.push(m);
        ev.push({ t: 'spawn', id: m.id });
        log(b, ev, `${u.name} deploys a turret.`, u.id);
      }
      break;
    }
    case 'analyze': {
      const v = t.unit!;
      v.analyzed = true;
      for (const p of v.powers) v.known.add(p.id);
      addStatus(v, { kind: 'exposed', turns: 2, value: analyzeBonus(a.rating) });
      ev.push({ t: 'status', id: v.id, text: 'Analyzed', color: '#ffd76a' });
      const list = v.powers.length ? v.powers.map(powerTitle).join(', ') : 'no powers';
      log(b, ev, `${u.name} analyzes ${v.name}: ${list}.`, u.id, v.id);
      break;
    }
    case 'suppress': {
      const v = t.unit!;
      addStatus(v, { kind: 'suppress', turns: 2, value: suppressAmount(a.rating) });
      ev.push({ t: 'status', id: v.id, text: `Suppressed −${suppressAmount(a.rating)}`, color: '#ff8aa0' });
      log(b, ev, `${u.name} suppresses ${v.name}'s powers.`, u.id, v.id);
      break;
    }
    case 'empower': {
      const v = t.unit!;
      addStatus(v, { kind: 'empower', turns: 2, value: empowerAmount(a.rating) });
      ev.push({ t: 'status', id: v.id, text: `Empowered +${empowerAmount(a.rating)}`, color: '#8affc1' });
      log(b, ev, `${u.name} empowers ${v.name}.`, u.id, v.id);
      break;
    }
    case 'mimic': {
      const v = t.unit!;
      const src = isMundaneUnit(v)
        ? undefined
        : effectivePowers(v).filter((p) => p.cls !== 'Trump' && !isEquipmentOrMundane(p)).sort((x, y) => y.rating - x.rating)[0];
      if (src) {
        // Nested powers (breaker state, changed form, minions) are rated relative to their parent, so shift them along with it.
        const base = [...v.powers, v.mimic].find((p) => p?.id === src.id)?.rating ?? src.rating;
        const rating = Math.min(a.rating, src.rating);
        const sub = src.sub?.map((s) => ({ ...s, rating: clamp(s.rating + rating - base, 1, 10) }));
        u.mimic = { ...src, id: `mimic-${b.nextId++}`, rating, sub, element: a.element ?? src.element };
        v.known.add(src.id);
        ev.push({ t: 'status', id: u.id, text: `Mimics ${src.cls}`, color: '#c9a6ff' });
        log(b, ev, `${u.name} copies ${v.name}'s ${src.cls} power as ${powerTitle(u.mimic)}.`, u.id, v.id);
      } else {
        log(b, ev, `${u.name} finds no powers to copy from ${v.name}.`, u.id, v.id);
      }
      break;
    }
    case 'vanish':
      u.hidden = true;
      ev.push({ t: 'state', id: u.id, text: 'Vanished', hidden: true });
      log(b, ev, `${u.name} vanishes.`, u.id);
      break;
    case 'breaker':
    case 'changer': {
      const before = u.health * unitStats(u).maxHp;
      if (a.kind === 'breaker') u.breaker = true;
      else u.changed = true;
      ev.push({ t: 'state', id: u.id, text: a.kind === 'breaker' ? 'Breaker state' : 'Transformed' });
      const after = hpOf(u);
      const hp = Math.round(after) !== Math.round(before) ? ` (HP ${S.formatNum(before)} → ${S.formatNum(after)})` : '';
      log(b, ev, `${u.name} ${a.kind === 'breaker' ? 'enters breaker state' : 'transforms'}${hp}.`, u.id);
      break;
    }
  }

  u.acted = true;
  if (wasHidden && (a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe')) {
    u.hidden = false;
    ev.push({ t: 'state', id: u.id, text: 'Revealed', hidden: false });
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

/** Move into range if needed, then act. `orders`: as for approachFor. */
export function approachAndAct(b: Battle, u: Unit, a: ActionDef, t: Target, orders = false): BattleEvent[] {
  const tp: P | null = t.unit ? t.unit : t.x !== undefined && t.y !== undefined ? { x: t.x, y: t.y } : null;
  const ev: BattleEvent[] = [];
  if (tp && a.target !== 'self') {
    const at = approachFor(b, u, a, tp, orders);
    if (!at) throw new Error(a.kind === 'ranged' ? 'No line of fire within reach this turn' : 'Out of reach this turn');
    if (at.path) ev.push(...moveUnit(b, u, at, at.path));
  }
  ev.push(...doAction(b, u, a, t));
  return ev;
}

export function checkWinner(b: Battle, ev?: BattleEvent[]): Team | null {
  if (b.winner !== null) return b.winner;
  for (const team of [0, 1] as Team[]) {
    const standing = b.units.some((u) => u.team === team && !u.down && (u.kind === 'hero' || u.kind === 'mook'));
    if (!standing) {
      b.winner = (1 - team) as Team;
      for (const u of b.units) if (u.team === team && !u.down) u.down = true;
      if (ev) log(b, ev, team === 0 ? 'Your team has fallen.' : 'Victory! The enemy is defeated.');
      return b.winner;
    }
  }
  return null;
}

// ------------------------------------------------------------------ turns

export function beginTurn(b: Battle, team: Team): BattleEvent[] {
  const ev: BattleEvent[] = [];
  b.active = team;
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
        log(b, ev, `${u.name} burns for ${S.formatNum(s.value)}.`, u.id);
      }
    }
    if (!u.down) groundTurn(b, u, ev);
    if (u.down) continue;
    const st = unitStats(u);
    u.moveLeft = st.move * (hasStatus(u, 'mire') ? 0.25 : 1);
    u.acted = !!hasStatus(u, 'stun');
    if (u.acted) log(b, ev, `${u.name} is stunned.`, u.id);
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
  return !!b.scene?.held && alive(b).some((o) => o.team === 1 && dist(o, u) <= GUARD_RANGE);
}

/** Hostages stay put while they're guarded; everyone else runs for safety, and drops out of the fight once clear. */
function civiliansRound(b: Battle, ev: BattleEvent[]): void {
  const sc = b.scene;
  if (!sc) return;
  for (const u of b.units) {
    if (u.team !== NEUTRAL || u.down || u.acted || guarded(b, u)) continue;
    flee(b, u, sc.safe, ev);
    const villains = alive(b).filter((o) => o.team === 1);
    if (b.city.inside(u.x, u.y) || villains.some((o) => dist(o, u) < CLEAR_RANGE)) continue;
    u.down = true;
    u.safe = true;
    ev.push({ t: 'down', id: u.id, safe: true });
    // The police at the cordon let you know, whether or not you saw it.
    log(b, ev, `${u.name} gets clear.`);
  }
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
}

export function unitFromHero(b: Battle, c: Combatant, team: Team): Unit {
  const u = newUnit(b, {
    name: c.hero.name, team, kind: c.hero.mook ? 'mook' : 'hero', heroId: c.hero.id, x: 0, y: 0,
    powers: [...c.hero.powers, ...(c.kit ?? [])],
  });
  // Wounds from earlier fights carry over.
  u.health = c.hero.health ?? 1;
  for (const id of c.known ?? []) u.known.add(id);
  return u;
}

export const teamTier = (units: Unit[]): number => Math.max(1, ...units.map((u) => unitStats(u).maxRating));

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
}

export function createBattle(opts: BattleSetup): Battle {
  const rng = makeRng(opts.seed);
  const b: Battle = {
    worldSeed: opts.worldSeed, rng, units: [], turn: 0, active: 0, craters: [...(opts.scars?.craters ?? [])], log: [], winner: null,
    center: opts.center, lastSeen: [new Map(), new Map()], nextId: 1, city: new CityState(opts.worldSeed), toppled: 0, version: 0,
  };
  for (const h of opts.scars?.hits ?? []) b.city.addHit({ ...h });
  for (const f of opts.scars?.fields ?? []) b.city.addField({ ...f });
  const teams: Unit[][] = [opts.player.map((c) => unitFromHero(b, c, 0)), opts.enemy.map((c) => unitFromHero(b, c, 1))];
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
  // Caught in the act, the villains are at the scene and the heroes arrive the whole separation away.
  const reach = opts.scene ? sep : sep / 2;
  teams.forEach((units, team) => {
    if (team === 1 && opts.scene) {
      // Civilians run back the way the heroes came.
      stageScene(b, opts.scene, units, { x: Math.round(opts.center.x), y: Math.round(opts.center.y) }, { x: b.units[0].x, y: b.units[0].y });
      return;
    }
    const sgn = team === 0 ? 1 : -1;
    lineUp(units, findLandNear(b, units[0], {
      x: clamp(opts.center.x + dir.x * sgn * reach, -lim, lim),
      y: clamp(opts.center.y + dir.y * sgn * reach, -lim, lim),
    }));
  });
  for (const u of b.units) u.acted = true;
  beginTurn(b, 0);
  return b;
}

/**
 * Put the villains where they're pulling the job: inside the building if it's standing, the hostages huddled
 * together with someone standing over them, the goons on the doors and the capes wherever the job has taken them.
 * Out in the open they're gathered round the spot, with any bystanders scattered about.
 */
function stageScene(b: Battle, setup: SceneSetup, villains: Unit[], at: P, safe: P): void {
  const rng = b.rng;
  const cell = b.city.cell(at.x, at.y);
  const bd = setup.indoors && cell.kind === 'floor' ? cell.building : null;
  b.scene = { x: at.x, y: at.y, label: setup.label, building: bd, held: setup.held, safe, alerted: false };
  b.log.push(setup.brief);
  const civilians = setup.civilians.map((name) => newUnit(b, { name, team: NEUTRAL, kind: 'civilian', x: 0, y: 0, powers: [] }));
  const where = bd
    ? (x: number, y: number) => x > bd.x0 && x < bd.x1 - 1 && y > bd.y0 && y < bd.y1 - 1 && b.city.cell(x, y).kind === 'floor'
    : (x: number, y: number) => ['open', 'rubble'].includes(b.city.cell(x, y).kind);
  const R = bd ? Math.max(bd.x1 - bd.x0, bd.y1 - bd.y0) : 40;
  const somewhere = (): P => (bd ? { x: rng.int(bd.x0 + 1, bd.x1 - 2), y: rng.int(bd.y0 + 1, bd.y1 - 2) } : { x: at.x + rng.int(-12, 12), y: at.y + rng.int(-12, 12) });
  const put = (u: Unit, p: P) => {
    const q = findStandable(b, u, p.x, p.y, R, where) ?? findStandable(b, u, p.x, p.y, R) ?? findLandNear(b, u, p);
    u.x = q.x;
    u.y = q.y;
    b.units.push(u);
  };
  const pen = bd ? somewhere() : at;
  const goons = villains.filter((u) => u.kind === 'mook');
  // A goon keeps an eye on the hostages if there is one; otherwise the boss does it personally.
  const guard = setup.held && civilians.length ? (goons[0] ?? villains[0]) : null;
  if (guard) put(guard, pen);
  for (const u of civilians) put(u, setup.held ? pen : somewhere());
  const doors = bd ? bd.doors.filter((_, i) => i % 2 === 0) : [];
  let d = 0;
  for (const u of villains) {
    if (u === guard) continue;
    if (u.kind === 'mook' && doors.length) {
      const door = doors[d++ % doors.length];
      put(u, { x: clamp(door.x, bd!.x0 + 1, bd!.x1 - 2), y: clamp(door.y, bd!.y0 + 1, bd!.y1 - 2) });
    } else {
      put(u, somewhere());
    }
  }
}

export const classSymbol = (u: Unit): string =>
  u.kind === 'turret' ? '⌖' : u.kind === 'civilian' ? '☺' : CLASS_INFO[primaryPower(u).cls].symbol;
