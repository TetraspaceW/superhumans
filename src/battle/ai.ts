import type { Power, PowerClass } from '../core/powers';
import * as S from '../core/scale';
import { FIELD_INFO, FIELD_OF } from './fields';
import { findPath, flood, lineOfFire, lineOfSight, reachable, walkPath, type MoveProfile, type PathOpts, type PathResult } from './nav';
import {
  BLIND_MISS, MAX_DODGE, SAFE_EXIT, actionsFor, airborne, alive, analyzeBonus, approachFor, approachAndAct, attacksOn, awarenessAt, awarenessOf, blips, dist, doAction, dodgeAt, driveToward, effectivePowers, empowerAmount, evasion, getOut, hardest,
  hasVisual, inGlare, linkedToThinker, mimicSource, pinpointRange, running, reachDist as gap, structureHit, hasStatus, hazardAt, hpOf, goesAfter, isAlly, isFoe, moveBudget, moveProfile, moveUnit, onTheJob,
  reachDist, riders, speedOf, standError, suppressAmount, trumpAffected, turretSpotError, unitById, unitStats, vehicleOf, visibleTo, type Approach, type Blip,
} from './rules';
import { NEUTRAL, type ActionDef, type Battle, type BattleEvent, type P, type Status, type Target, type Team, type Unit } from './types';

export interface Plan {
  action?: ActionDef;
  target?: Target;
  score: number;
  /** Pre-validated approach from `planFor`, reused by `tryAct` to avoid re-running `approachFor`. */
  approach?: Approach;
}

/** How many of the best-scoring plans get checked against real paths and sight lines. */
const VALIDATE = 8;
/** How many validated plans are compared on post-action survival before picking the best. */
const COMPARE_VALID = 4;

// ------------------------------------------------------------------ fog-of-war intel helpers

/** Whether `obs` has full intel on `t` (ally, analyzed, or unpowered bystander/vehicle). */
const knowsAll = (obs: Unit, t: Unit): boolean =>
  isAlly(obs, t) || t.analyzed || t.kind === 'civilian' || t.kind === 'vehicle';

/** Powers of `t` legally known to `obs` (all effective powers for allies/analyzed units, otherwise only `t.known`). */
function knownPowers(obs: Unit, t: Unit): Power[] {
  const ps = effectivePowers(t);
  return knowsAll(obs, t) ? ps : ps.filter((p) => t.known.has(p.id));
}

/** Whether `t` still has unrevealed powers (matches the `[?]` chip shown in the HUD). */
const hasUnknownPowers = (obs: Unit, t: Unit): boolean =>
  !knowsAll(obs, t) && t.kind !== 'turret' && effectivePowers(t).some((p) => !t.known.has(p.id));

/** Highest known rating of class `cls` on `t` (0 if unrevealed). */
function knownClassRating(obs: Unit, t: Unit, cls: PowerClass): number {
  let best = 0;
  for (const p of knownPowers(obs, t)) if (p.cls === cls && p.rating > best) best = p.rating;
  return best;
}

/** Visible threat tier (`Threat N` shown in the HUD for every visible unit). */
const visibleTier = (t: Unit): number => unitStats(t).maxRating;

/** Known attack actions of `t` (all actions if `knowsAll`, otherwise only actions from known powers plus default Punch). */
function knownAttacks(b: Battle, obs: Unit, t: Unit): ActionDef[] {
  if (knowsAll(obs, t)) return actionsFor(b, t).filter(isAttack);
  const kp = new Set(knownPowers(obs, t).map((p) => p.id));
  return actionsFor(b, t).filter((a) => isAttack(a) && (!a.power || kp.has(a.power.id)));
}

/** Estimated movement of `t` using only intel legally available to `obs` (known powers + visible threat tier). */
function knownMoveOf(obs: Unit, t: Unit): number {
  if (t.kind === 'turret') return 0;
  if (knowsAll(obs, t)) return unitStats(t).move;
  let mover = 0;
  let leap = 0;
  for (const p of knownPowers(obs, t)) {
    if (p.cls === 'Mover' && p.rating > mover) mover = p.rating;
    if (!p.mundane && p.cls === 'Brute' && p.rating > leap) leap = p.rating;
  }
  const tier = visibleTier(t);
  const para = t.kind === 'mook' ? 0 : tier;
  let moveRating = Math.max(mover, leap - 2, para - 4, 0);
  if (hasUnknownPowers(obs, t) && t.kind !== 'mook' && tier >= 2) {
    // Unknown cape: assume moderate cape mobility without hallucinating Mover-level reach on high-tier capes.
    moveRating = Math.max(moveRating, Math.max(1, tier - 3));
  }
  return S.moveRange(moveRating);
}

function hitChance(b: Battle, u: Unit, t: Unit, a: ActionDef, assumeSeen = false, obs: Unit = u): number {
  const atkThinker = knowsAll(obs, u) ? unitStats(u).best.Thinker : knownClassRating(obs, u, 'Thinker');
  const defDodge = knowsAll(obs, t)
    ? unitStats(t).dodge
    : Math.max(0.06 * knownClassRating(obs, t, 'Mover'), 0.03 * knownClassRating(obs, t, 'Thinker'));
  const el = a.element;
  // The closer in a shot is, the less chance there is of dodging it; and a moving vehicle is hard to hit.
  const frac = a.kind === 'ranged' ? gap(u, t) / a.range : 0.5;
  let dodge = Math.max(0, Math.min(MAX_DODGE, defDodge - 0.03 * atkThinker));
  if (a.kind === 'aoe') dodge *= 0.5;
  if (a.kind === 'ranged') dodge *= dodgeAt(frac);
  if (el === '天' || hasStatus(t, 'stun') || inGlare(b, t.x, t.y)) dodge = 0;
  const evade = el === '天' ? 0 : evasion(t, a.kind, atkThinker, frac);
  const blind = assumeSeen || el === '天' || a.kind === 'aoe' || awarenessOf(b, u, t) === 'seen' ? 0 : BLIND_MISS;
  const miss = Math.min(Math.max(MAX_DODGE, blind), 1 - (1 - blind) * (1 - dodge));
  return (1 - miss) * (1 - evade);
}

function expectedDamage(b: Battle, u: Unit, t: Unit, a: ActionDef, assumeSeen = false, obs: Unit = u): number {
  const atkCrit = knowsAll(obs, u) ? unitStats(u).crit : 0.04 * knownClassRating(obs, u, 'Thinker');
  const exposed = hasStatus(t, 'exposed');
  const critMult = 1 + 0.75 * atkCrit;
  const exaltMult = a.element === '天' ? 1 + 0.5 * (a.proc ?? 0) : 1;
  const hit = S.damageFor(a.rating) * (a.mult ?? 1) * critMult * exaltMult * (exposed ? 1 + exposed.value : 1) * (u.hidden ? 2 : 1);
  // Against a vehicle, what counts is what gets through to its structure.
  return structureHit(t, hit) * hitChance(b, u, t, a, assumeSeen, obs);
}

/** Extra tactical value from an attack's elemental on-hit effect (Shock, Burn, Bulwark, Drain, Mire, Gust, Quake). */
function elementBonus(
  b: Battle, u: Unit, t: Unit, a: ActionDef, exp: number, w: number,
  value: (o: Unit, d: number) => number, assumeSeen = false,
): number {
  const el = a.element;
  const proc = a.proc ?? 0;
  if (!el || proc <= 0 || exp <= 0) return 0;
  const ep = hitChance(b, u, t, a, assumeSeen, u) * proc;
  if (ep <= 0) return 0;
  const hp = Math.max(1, hpOf(t));
  const survives = exp < hp;
  switch (el) {
    case '火':
      // Burn deals +50% of the hit over 2 turns if the target survives the initial blow.
      return survives ? (hitValue(t, exp * (1 + 0.5 * ep), w, hp) - hitValue(t, exp, w, hp)) * worth(b, u, t) : 0;
    case '雷':
      // Shock denies the target's entire next action: huge against unstunned dangerous foes.
      return survives && t.kind !== 'vehicle' && !hasStatus(t, 'stun') ? ep * w * 3.0 : 0;
    case '澤':
      // Mire quarters movement: most valuable against fast or melee foes.
      return survives && t.kind !== 'vehicle' && !hasStatus(t, 'mire') ? ep * w * 1.1 : 0;
    case '山':
      // Bulwark grants a 40% damage shield to the attacker.
      return ep * Math.min(1, (exp * 0.4) / Math.max(1, hpOf(u))) * 2.0;
    case '水': {
      // Drain heals the attacker for 30% of damage dealt, and overkill isn't dealt.
      const missing = Math.max(0, 1 - u.health);
      if (missing < 0.05) return 0;
      const healFrac = Math.min(missing, (Math.min(exp, hp) * 0.3) / Math.max(1, unitStats(u).maxHp));
      return ep * healFrac * 3.5;
    }
    case '風':
      // Gust knocks threats away and slams them into walls.
      return survives && t.kind !== 'vehicle' && gap(u, t) <= 12 ? ep * w * 0.7 : 0;
    case '地': {
      // Quake splashes 30% damage to everyone visible nearby (careful with allies and civilians).
      const r = Math.max(2, S.craterRadius(a.rating) * 3);
      let bonus = 0;
      for (const o of alive(b)) {
        if (o === u || o === t || reachDist(t, o) > r) continue;
        if (!isAlly(u, o) && !visibleTo(b, u.team, o)) continue;
        const splashDmg = exp * 0.3 * ep;
        const v = value(o, splashDmg) * worth(b, u, o);
        const ours = isAlly(u, o) || (o.team === NEUTRAL && u.team === 0);
        bonus += ours ? -2 * v - (splashDmg >= hpOf(o) ? 10 : 0) : o.team === NEUTRAL ? 0 : v;
      }
      return bonus;
    }
    default:
      return 0;
  }
}

/** How much a target is worth hitting at all: empty vehicles and zero-firepower scouts (Recon drones) are low priority. */
const worth = (b: Battle, obs: Unit, t: Unit): number =>
  t.kind === 'vehicle'
    ? (riders(b, t).length ? 1 : 0.15)
    : t.kind === 'minion' && (t.name === 'Recon drone' || (knowsAll(obs, t) && firepower(b, obs, t) === 0))
      ? 0.08
      : 1;
const emptyVehicle = (b: Battle, t?: Unit): boolean => t?.kind === 'vehicle' && !riders(b, t).length;

/** How dangerous `t` appears to `obs`: vehicles depend on known riders (or fallback tier if occupied & unanalyzed). */
function dangerOf(b: Battle, obs: Unit, t: Unit): number {
  if (t.kind !== 'vehicle') return visibleTier(t);
  const rs = riders(b, t);
  if (!rs.length) return 0;
  return knowsAll(obs, t) || t.analyzed ? Math.max(0, ...rs.map((r) => visibleTier(r))) : Math.max(2, visibleTier(obs));
}

const isAttack = (a: ActionDef): boolean => a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe';
const fodder = (t: Unit): boolean => t.kind === 'minion' || t.kind === 'turret';

/** How hard `t` hits based only on powers legally known to `obs` (plus a tier-based estimate when unrevealed powers exist). */
function firepower(b: Battle, obs: Unit, t: Unit): number {
  if (t.kind === 'vehicle') {
    const rs = riders(b, t);
    if (!rs.length) return 0;
    return knowsAll(obs, t) || t.analyzed
      ? Math.max(0, ...rs.map((r) => firepower(b, obs, r)))
      : S.damageFor(Math.max(2, visibleTier(obs))) * 0.8;
  }
  if (t.kind === 'turret') {
    const r = visibleTier(t);
    return r > 0 ? S.damageFor(r) * 0.8 : 0;
  }
  let best = 0;
  for (const a of knownAttacks(b, obs, t)) best = Math.max(best, S.damageFor(a.rating) * (a.mult ?? 1));
  if (hasUnknownPowers(obs, t)) {
    const tier = visibleTier(t);
    if (tier > 0) best = Math.max(best, S.damageFor(tier) * 0.85);
  }
  return best;
}

/**
 * How much harm `t` will go on doing until it's down: its known/estimated attacks, plus any *visible* minions and
 * turrets owned by it. Minions and turrets themselves count for less, since there are more where they came from.
 */
function threatOf(b: Battle, obs: Unit, t: Unit): number {
  let sum = firepower(b, obs, t);
  for (const m of b.units) {
    if (m.ownerId === t.id && !m.down && (isAlly(obs, m) || visibleTo(b, obs.team, m))) sum += firepower(b, obs, m);
  }
  return fodder(t) ? sum * 0.6 : sum;
}

/**
 * How much it matters to hit each of `foes`, from 0.25 for the least dangerous to 1 for the most. A wound doesn't
 * make anyone hit any softer, only putting them down does, so the hits that count are the ones that bring the
 * deadliest down soonest: damage is worth its share of the target's health times how much harm the target does.
 */
function weigh(b: Battle, obs: Unit, foes: Unit[]): Map<Unit, number> {
  const threat = new Map(foes.map((t) => [t, threatOf(b, obs, t)]));
  const top = Math.max(0, ...threat.values());
  return new Map(foes.map((t) => [t, top > 0 ? 0.25 + (0.75 * threat.get(t)!) / top : 1]));
}

/** Work something out as if `u` had status `s`. */
function under<T>(u: Unit, s: Status, f: () => T): T {
  u.statuses.push(s);
  try {
    return f();
  } finally {
    u.statuses.pop();
  }
}

/** How much the AI wants to deal `exp` damage to `t`, which matters `w` much (see weigh), with `hp` left. */
function hitValue(t: Unit, exp: number, w: number, hp = hpOf(t)): number {
  hp = Math.max(1, hp);
  const frac = Math.min(1, exp / hp);
  const kill = exp >= hp ? 4 : 0;
  // Slight preference against huge overkill when another equal-value kill is available.
  const waste = exp > hp ? 0.35 * (1 - hp / exp) : 0;
  return (frac * 10 + kill - waste) * w;
}

/** Where `u` sets a turret down: right beside them, out of hazards, preferring clear line of fire to foes in range. */
function turretSpot(b: Battle, u: Unit, a: ActionDef, enemies: Unit[]): P | null {
  const foe = enemies.length ? enemies.reduce((p, q) => (dist(u, q) < dist(u, p) ? q : p)) : null;
  const tRange = S.blastRange(Math.max(1, a.rating - 1));
  let best: P | null = null;
  let bestScore = Infinity;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const c = { x: u.x + dx, y: u.y + dy };
      if ((!dx && !dy) || turretSpotError(b, u, a.power!, c.x, c.y)) continue;
      let shots = 0;
      for (const e of enemies) {
        if (reachDist(c, e) <= tRange && lineOfFire(b.city, c, e, airborne(e))) shots++;
      }
      const lofBonus = shots > 0 ? -100 - 10 * (shots - 1) : 0;
      const d = (foe ? Math.hypot(c.x - foe.x, c.y - foe.y) : 0) + (hazardAt(b, c.x, c.y) ? 50 : 0) + lofBonus;
      if (d < bestScore) {
        best = c;
        bestScore = d;
      }
    }
  }
  return best;
}

/** Candidate aim centres for an AoE: direct on enemies, short-aim standoff points, midpoints between enemy pairs, and ally-avoiding offsets. */
function aoeCenters(
  b: Battle, u: Unit, a: ActionDef, enemies: Unit[], reach: (a: ActionDef, t: Unit) => boolean,
): { p: P; foe: Unit }[] {
  const R = a.radius ?? 1;
  const out: { p: P; foe: Unit }[] = [];
  const seen = new Set<string>();
  const add = (x: number, y: number, foe: Unit) => {
    const key = `${x},${y}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ p: { x, y }, foe });
  };
  const targets = enemies.filter((c) => !emptyVehicle(b, c) && reach(a, c));
  const friendlies = alive(b).filter((o) => o !== u && (isAlly(u, o) || (o.team === NEUTRAL && u.team === 0 && visibleTo(b, u.team, o))));
  for (let i = 0; i < targets.length; i++) {
    const c = targets[i];
    add(c.x, c.y, c);
    // Short-aim inside R of `c` toward `u`: extends effective Shaker reach by +R and lets `u` cast from cover without moving out.
    if (R >= 2) {
      const dx = u.x - c.x;
      const dy = u.y - c.y;
      const cheb = Math.max(Math.abs(dx), Math.abs(dy));
      if (cheb > 0) {
        const step = Math.min(R, cheb);
        const sx = c.x + Math.round((dx / cheb) * step);
        const sy = c.y + Math.round((dy / cheb) * step);
        if (S.cheb(sx, sy, c.x, c.y) <= R) add(sx, sy, c);
      }
    }
    // Midpoints to catch clustered enemies in one blast.
    for (let j = i + 1; j < targets.length && j < i + 6; j++) {
      const d = targets[j];
      if (S.cheb(c.x, c.y, d.x, d.y) <= 2 * R) {
        add(Math.round((c.x + d.x) / 2), Math.round((c.y + d.y) / 2), c);
      }
    }
    // If an ally/civilian stands inside R of `c`, try shifting the centre away from them while still catching `c`.
    for (const f of friendlies) {
      const df = S.cheb(c.x, c.y, f.x, f.y);
      if (df > R || df === 0) continue;
      const dx = c.x - f.x;
      const dy = c.y - f.y;
      const shift = R + 1 - df;
      const sx = dx === 0 ? 0 : Math.sign(dx) * Math.min(R, Math.abs(dx) >= Math.abs(dy) ? shift : 0);
      const sy = dy === 0 ? 0 : Math.sign(dy) * Math.min(R, Math.abs(dy) >= Math.abs(dx) ? shift : 0);
      const nx = c.x + sx;
      const ny = c.y + sy;
      if (S.cheb(nx, ny, c.x, c.y) <= R && S.cheb(nx, ny, f.x, f.y) > R) add(nx, ny, c);
    }
  }
  return out;
}

export function planFor(b: Battle, u: Unit): Plan | null {
  if (u.acted) return null;
  const enemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, u.team, o));
  const allies = alive(b).filter((o) => isAlly(u, o));
  const weights = weigh(b, u, enemies);
  // Anyone else hit (a bystander, a teammate) counts in full, less if they're fodder.
  const weight = (t: Unit) => weights.get(t) ?? (fodder(t) ? 0.6 : 1);
  const value = (t: Unit, exp: number) => hitValue(t, exp, weight(t));
  /** Attacks `o` could make this turn (if it has yet to act) or next. */
  const strikes = (o: Unit, now: boolean, f: (a: ActionDef, move: number) => void) => {
    if (now && (o === u || o.acted)) return;
    const move = now ? moveBudget(b, o) : unitStats(o).move;
    for (const a of actionsFor(b, o)) if (isAttack(a)) f(a, move);
  };
  /** What the rest of the side could do to `t`: each one's hardest hit that reaches it. */
  const followUp = (t: Unit, now: boolean, linkedTo?: Unit): number => {
    let sum = 0;
    for (const o of allies) {
      if (linkedTo && !linkedToThinker(b, o, linkedTo)) continue;
      let best = 0;
      strikes(o, now, (a, move) => {
        if (reachDist(o, t) - a.range <= move) best = Math.max(best, expectedDamage(b, o, t, a, !!linkedTo, u));
      });
      sum += best;
    }
    return sum;
  };
  /** What linked unacted allies could deal to an unknown target at `at` (for fog-legal Thinker blip analysis). */
  const followUpPoint = (at: P, linkedTo: Unit): number => {
    let sum = 0;
    for (const o of allies) {
      if (!linkedToThinker(b, o, linkedTo)) continue;
      let best = 0;
      strikes(o, true, (a, move) => {
        const effRange = a.range + (a.kind === 'aoe' ? (a.radius ?? 0) : 0);
        if (dist(o, at) - effRange <= move) {
          const sa = unitStats(o);
          const critMult = 1 + 0.75 * sa.crit;
          const exaltMult = a.element === '天' ? 1 + 0.5 * (a.proc ?? 0) : 1;
          best = Math.max(best, S.damageFor(a.rating) * (a.mult ?? 1) * critMult * exaltMult * (o.hidden ? 2 : 1));
        }
      });
      sum += best;
    }
    return sum;
  };
  /**
   * How much more the others' hits on `t` are worth, this turn and (for half as much) next, if they did `k` times
   * the damage and `t` had `hp` left: it's while the others' hits land that a status helps.
   */
  const sharper = (t: Unit, k: number, hp = hpOf(t)): number => {
    let gain = 0;
    for (const now of [true, false]) {
      const d = followUp(t, now);
      gain += (now ? 1 : 0.5) * (hitValue(t, d * k, weight(t), hp) - value(t, d));
    }
    return gain;
  };
  /** The best hit `o` could make (accounting for multi-target AoEs and stepping out for sight). */
  const bestHit = (o: Unit, now: boolean): number => {
    let best = 0;
    strikes(o, now, (a, move) => {
      if (a.kind === 'aoe') {
        const R = a.radius ?? 1;
        for (const t of enemies) {
          if (reachDist(o, t) - (a.range + R) > move) continue;
          let sum = 0;
          for (const e of enemies) if (reachDist(t, e) <= R) sum += value(e, expectedDamage(b, o, e, a, true, u)) * worth(b, u, e);
          best = Math.max(best, sum);
        }
        return;
      }
      for (const t of enemies) {
        if (reachDist(o, t) - a.range <= move) best = Math.max(best, value(t, expectedDamage(b, o, t, a, true, u)));
      }
    });
    return best;
  };
  // At a turf war, once the heroes are close the crews turn on them: the other crew only gets hit if it's right there.
  const focus = heroesClose(b, u);
  const sideshow = (t: Unit) => focus && t.team === u.team;
  const plans: Plan[] = [];
  /** Plans to hit the other crew while the heroes are close, which are only worth it without going after them. */
  const inPassing = new Set<Plan>();
  const consider = (p: Plan, at?: Unit) => {
    plans.push(p);
    if (at && sideshow(at)) inPassing.add(p);
  };
  // Cheap optimistic test first; the best plans are checked properly below.
  const budget = moveBudget(b, u);
  const reach = (a: ActionDef, t: Unit) =>
    reachDist(u, t) - (a.range + (a.kind === 'aoe' ? (a.radius ?? 0) : 0)) <= (sideshow(t) ? 0 : budget);

  /** How much damage unacted allies can add to `t` this turn (cached per target inside `planFor`). */
  const teamFollowCache = new Map<Unit, number>();
  const teamFollow = (t: Unit): number => {
    let d = teamFollowCache.get(t);
    if (d === undefined) {
      d = followUp(t, true);
      teamFollowCache.set(t, d);
    }
    return d;
  };
  /** Bonus for focusing a target that our squad can actually finish off this turn, and avoiding massive overkill when an ally can clean it up. */
  const focusBonus = (t: Unit, exp: number): number => {
    const hp = Math.max(1, hpOf(t));
    const w = weight(t) * worth(b, u, t);
    if (exp >= hp) {
      // Huge overkill when an unacted ally can already finish this target cleanly: let the lighter unit clean up.
      if (exp > hp * 2.2 && teamFollow(t) >= hp * 1.1) return -2.5 * w;
      return 0;
    }
    // Squad kill-concentration: if our hit + unacted allies' follow-up drops `t` this turn, focus fire on `t`!
    const follow = teamFollow(t);
    if (follow > 0 && exp + follow >= hp) return 2.2 * w;
    return 0;
  };

  /** Score a single-target melee/ranged attack under `assumeSeen`. */
  const scoreSingle = (a: ActionDef, t: Unit, assumeSeen: boolean): { score: number; exp: number } => {
    const exp = expectedDamage(b, u, t, a, assumeSeen, u);
    const score =
      value(t, exp) * worth(b, u, t) +
      elementBonus(b, u, t, a, exp, weight(t), value, assumeSeen) +
      focusBonus(t, exp);
    return { score, exp };
  };
  let cachedMs: Menace[] | undefined;
  const getMs = (): Menace[] => (cachedMs ??= menaces(b, u));

  for (const a of actionsFor(b, u)) {
    // Nobody gets out of a vehicle just to power up: they wait until there's something to hit.
    if (u.aboard && (a.target === 'self' || a.kind === 'turret')) continue;
    switch (a.kind) {
      case 'melee':
      case 'ranged':
        for (const t of enemies) {
          if (!reach(a, t)) continue;
          // Optimistically assume a non-Heaven ranged attacker with movement can step out to get direct sight;
          // validation below checks actual awareness at the firing spot and re-scores if the shot must be blind.
          const optimistic = a.kind === 'ranged' && a.element !== '天' && budget >= 1;
          const { score } = scoreSingle(a, t, optimistic);
          consider({ action: a, target: { unit: t }, score }, t);
        }
        break;
      case 'aoe': {
        const R = a.radius ?? 1;
        const fieldKind = a.element ? FIELD_OF[a.element] : undefined;
        const fieldInfo = fieldKind ? FIELD_INFO[fieldKind] : undefined;
        for (const { p: c, foe } of aoeCenters(b, u, a, enemies, reach)) {
          if (dist(u, c) - a.range > (sideshow(foe) ? 0 : budget)) continue;
          let score = 0;
          for (const o of alive(b)) {
            if (o === u || reachDist(c, o) > R) continue;
            // Only score units legally known to exist (allies and visible non-allies).
            if (!isAlly(u, o) && !visibleTo(b, u.team, o)) continue;
            const exp = expectedDamage(b, u, o, a, false, u);
            const v = value(o, exp) * worth(b, u, o);
            // Friendly fire is acceptable only when the payoff is much larger. Heroes count bystanders as their own;
            // villains don't care either way.
            const ours = isAlly(u, o) || (o.team === NEUTRAL && u.team === 0);
            if (ours) {
              score += -2 * v - (exp >= hpOf(o) ? 12 : 0);
            } else if (o.team !== NEUTRAL) {
              score += v + elementBonus(b, u, o, a, exp, weight(o), value) * 0.5 + focusBonus(o, exp) * 0.6;
              // Value persistent Shaker fields: glare exposes hidden/obscured foes; fire/storm/gale deny area.
              if (fieldInfo?.exposes && (o.hidden || awarenessOf(b, u, o) !== 'seen')) score += 1.2 * weight(o);
              else if (fieldInfo?.hazard) score += 0.45 * weight(o);
              else if (fieldInfo?.deflects) score += 0.35 * weight(o);
            }
          }
          consider({ action: a, target: { x: c.x, y: c.y }, score }, foe);
        }
        break;
      }
      case 'summon': {
        // Combat minions are high-value force multipliers; non-attacking scouts (Recon drones) are urgent when searching.
        const hasAttack = (a.power?.sub ?? []).some((s) => s.cls === 'Brute' || s.cls === 'Striker' || s.cls === 'Blaster' || s.cls === 'Shaker');
        if (hasAttack) {
          consider({ action: a, target: {}, score: 7.5 });
        } else {
          const hasVisibleFoe = enemies.some((e) => !emptyVehicle(b, e));
          const hasUnseenContact = foesSensed(b, u).length > 0 || (u.team !== NEUTRAL && b.lastSeen[u.team].size > 0);
          consider({ action: a, target: {}, score: !hasVisibleFoe || hasUnseenContact ? 5.5 : 1.5 });
        }
        break;
      }
      case 'turret': {
        const foes = enemies.filter((e) => !emptyVehicle(b, e) && worth(b, u, e) > 0.2);
        const at = turretSpot(b, u, a, foes);
        if (at) {
          const tRange = S.blastRange(Math.max(1, a.rating - 1));
          const inRange = foes.some((e) => reachDist(at, e) <= tRange && lineOfFire(b.city, at, e, airborne(e)));
          const close = foes.some((e) => reachDist(at, e) <= tRange + knownMoveOf(u, e));
          consider({ action: a, target: at, score: inRange ? 6.5 : close ? 4.5 : 1.8 });
        }
        break;
      }
      case 'analyze': {
        const sensedBlips = foesSensed(b, u);
        const estHp = Math.max(1, S.hpFor(Math.max(2, visibleTier(u))));
        // Fog-legal pinpointing: evaluate only visible 'heard' enemies and opaque Thinker blips (no peeking at unseen units).
        const scoreBlip = (s: Blip): { follow: number; recon: number } => {
          const at = middleOf(s);
          const follow = followUpPoint(at, u);
          if (follow > 0) {
            const frac = Math.min(1, follow / estHp);
            return { follow: (frac * 10 + (follow >= estHp ? 4 : 0)) * 0.7 + 0.5 * Math.min(3, s.people), recon: 0 };
          }
          return { follow: 0, recon: 0.15 * s.people };
        };
        const pinnedAt = (at: P): number => {
          let followSum = 0;
          let reconSum = 0;
          for (const o of enemies) {
            if (emptyVehicle(b, o) || awarenessOf(b, u, o) === 'seen' || dist(at, o) > pinpointRange(b, u, o)) continue;
            const follow = followUp(o, true, u);
            if (follow > 0) followSum += value(o, follow) + 0.5;
            else reconSum += 0.15;
          }
          const basePin = S.signatureRange(Math.max(2, visibleTier(u)));
          const pinR = Math.max(basePin, unitStats(u).vision * 0.15);
          for (const s of sensedBlips) {
            if (dist(at, middleOf(s)) > pinR + s.size * 0.5) continue;
            const sb = scoreBlip(s);
            followSum += sb.follow;
            reconSum += sb.recon;
          }
          return followSum + Math.min(0.75, reconSum);
        };
        for (const t of enemies) {
          if (t.kind === 'vehicle' || worth(b, u, t) <= 0.2 || !reach(a, t)) continue;
          // Worth what it adds to everyone else's hits on them while it lasts, plus intel value on unanalyzed capes.
          const was = hasStatus(t, 'exposed')?.value ?? 0;
          const infoBonus = t.analyzed || fodder(t) || t.kind === 'mook' ? 0 : 0.85;
          const score = sharper(t, (1 + Math.max(was, analyzeBonus(a.rating))) / (1 + was)) + infoBonus + pinnedAt(t);
          if (score > 0.2) consider({ action: a, target: { unit: t }, score });
        }
        // Wherever a Thinker senses foes it can't see (opaque blips only).
        for (const s of sensedBlips) {
          const at = middleOf(s);
          if (dist(u, at) - a.range > budget) continue;
          const sb = scoreBlip(s);
          const score = sb.follow + Math.min(0.75, sb.recon);
          if (score > 0.2) consider({ action: a, target: at, score });
        }
        break;
      }
      case 'suppress':
        for (const t of enemies) {
          if (!trumpAffected(t) || hasStatus(t, 'suppress') || !reach(a, t)) continue;
          // It blunts their attacks (and visible minions') on their next turn, and takes toughness out of known Brutes.
          const amt = suppressAmount(a.rating);
          const s: Status = { kind: 'suppress', turns: 2, value: amt };
          const mins = b.units.filter((m) => m.ownerId === t.id && m.kind === 'minion' && !m.down && visibleTo(b, u.team, m) && trumpAffected(m));
          let blunt: number;
          let hp = hpOf(t);
          if (knowsAll(u, t)) {
            const before = threatOf(b, u, t);
            for (const m of mins) m.statuses.push(s);
            let after = 0;
            try {
              [after, hp] = under(t, s, () => [threatOf(b, u, t), hpOf(t)]);
            } finally {
              for (const m of mins) m.statuses.pop();
            }
            blunt = (1 - after / Math.max(1e-9, before)) * (hasStatus(t, 'stun') && !mins.length ? 0.35 : 1);
          } else {
            const r = Math.max(1, visibleTier(t));
            blunt = (1 - S.damageFor(Math.max(1, r - amt)) / Math.max(1e-9, S.damageFor(r))) * (hasStatus(t, 'stun') && !mins.length ? 0.35 : 1);
            // Only account for Brute HP reduction if Brute power is already known on `t`.
            const knownBrute = knownClassRating(u, t, 'Brute');
            if (knownBrute > 0) hp = t.health * S.hpFor(Math.max(2, knownBrute - amt));
          }
          consider({ action: a, target: { unit: t }, score: 7 * weight(t) * blunt + sharper(t, 1, hp) });
        }
        break;
      case 'empower':
        for (const t of allies) {
          if (!trumpAffected(t) || hasStatus(t, 'empower') || !reach(a, t)) continue;
          // Worth what the extra strength adds to their best hit: this turn if they've yet to act, and next.
          const s: Status = { kind: 'empower', turns: 2, value: empowerAmount(a.rating) };
          let gain = 0;
          for (const now of [true, false]) gain += (now ? 1 : 0.5) * (under(t, s, () => bestHit(t, now)) - bestHit(t, now));
          if (gain > 0.25) consider({ action: a, target: { unit: t }, score: 1 + gain });
        }
        break;
      case 'mimic':
        for (const t of enemies) {
          if (!trumpAffected(t) || !reach(a, t)) continue;
          if (knowsAll(u, t)) {
            const src = mimicSource(t);
            if (!src) continue;
            const r = Math.min(src.rating, a.rating);
            if (u.mimic && u.mimic.rating >= r) continue;
            consider({ action: a, target: { unit: t }, score: 3 + r * 0.45 });
          } else {
            // Fog-legal: prefer confirmed known non-Trump powers; otherwise estimate from visible threat tier.
            const knownNonTrump = knownPowers(u, t).filter((p) => !p.mundane && !p.machine && p.cls !== 'Trump');
            if (knownNonTrump.length) {
              const bestR = Math.min(a.rating, Math.max(...knownNonTrump.map((p) => p.rating)));
              if (u.mimic && u.mimic.rating >= bestR) continue;
              consider({ action: a, target: { unit: t }, score: 3 + bestR * 0.45 });
            } else if (hasUnknownPowers(u, t)) {
              const estR = Math.min(a.rating, visibleTier(t));
              if (estR < 1 || (u.mimic && u.mimic.rating >= estR)) continue;
              consider({ action: a, target: { unit: t }, score: 2.5 + estR * 0.35 });
            }
          }
        }
        break;
      case 'vanish': {
        // Don't waste an action hiding in glare or right under a *known* enemy Thinker's pinpoint range.
        // Keep vanish below a solid attack so Strangers don't throw away tempo vanishing every turn.
        const pinpointed = enemies.some((e) => knownClassRating(u, e, 'Thinker') > 0 && dist(u, e) <= pinpointRange(b, e, u));
        if (!inGlare(b, u.x, u.y) && !pinpointed) {
          consider({ action: a, target: {}, score: u.health < 0.5 ? 4.8 : 3.6 });
        }
        break;
      }
      case 'breaker':
      case 'changer': {
        const urgent = u.health < 0.7 || riskAt(b, getMs(), u, true) >= 0.6;
        consider({ action: a, target: {}, score: urgent ? 11.5 : 9 });
        break;
      }
    }
  }
  plans.sort((p, q) => q.score - p.score);
  let best: Plan | null = null;
  let bestNet = -Infinity;
  let checked = 0;
  let validated = 0;
  for (const p of plans) {
    if (best && p.score <= bestNet) break;
    const tp = p.target?.unit ?? (p.target?.x !== undefined ? { x: p.target.x, y: p.target.y! } : null);
    if (!tp || p.action!.target === 'self') {
      if (p.score > bestNet) {
        best = p;
        bestNet = p.score;
      }
      break;
    }
    const raw = wayToHit(b, u, p.action!, tp);
    if (!raw || (raw.path && inPassing.has(p))) {
      if (++checked >= VALIDATE) break;
      continue;
    }
    const at = refineApproach(b, u, p.action!, p.target?.unit, raw, budget, getMs);
    const a = p.action!;
    const tgt = p.target?.unit;
    let actualScore = p.score;
    let exp = 0;
    if (tgt && (a.kind === 'melee' || a.kind === 'ranged')) {
      const seenAt = a.kind === 'melee' || a.element === '天' || awarenessAt(b, u, at, tgt) === 'seen';
      const evaled = scoreSingle(a, tgt, seenAt);
      actualScore = evaled.score;
      exp = evaled.exp;
    }
    const cost = at.path?.cost ?? 0;
    const leftMove = Math.max(0, budget - cost);
    const ms = getMs();
    const killsTgt = !!tgt && (a.kind === 'melee' || a.kind === 'ranged') && exp >= hpOf(tgt);
    const msAfter = killsTgt ? ms.filter((m) => m.foe !== tgt) : ms;
    const risk = riskAt(b, msAfter, at, true);
    const trap = leftMove <= 2 ? 1.0 : leftMove >= 16 ? 0.2 : 1.0 - 0.8 * ((leftMove - 2) / 14);
    const haz = hazardAt(b, at.x, at.y) && leftMove < 4 ? 2.5 : 0;
    const penalty = Math.min(1.5, risk) * trap * 1.0 + haz;
    const net = actualScore - penalty;
    if (net > bestNet) {
      bestNet = net;
      best = { ...p, approach: at, score: actualScore };
    }
    if (++checked >= VALIDATE || ++validated >= COMPARE_VALID) break;
  }
  return best;
}

/**
 * Somewhere to do `a` to `tp` from. Someone quick with a long reach has more ground to choose from than approachFor
 * looks at, and it can miss every spot with a clear shot: then go right up to them and shoot from there, rather than
 * go all that way for a punch.
 */
function wayToHit(b: Battle, u: Unit, a: ActionDef, tp: P): Approach | null {
  const at = approachFor(b, u, a, tp);
  return at || a.range <= 1 || (a.kind !== 'ranged' && a.kind !== 'aoe') ? at : approachFor(b, u, { ...a, range: 1 }, tp);
}

/**
 * Improve a validated approach cell:
 * - For melee against a non-vehicle unit, prefer a hazard-free, lower-risk adjacent square.
 * - For non-Heaven ranged attacks that only hear the target from `at`, look for a nearby cell with direct `'seen'` sight.
 */
function refineApproach(
  b: Battle, u: Unit, a: ActionDef, tgt: Unit | undefined, at: Approach, budget: number, getMs: () => Menace[],
): Approach {
  if (u.aboard || !tgt) return at;
  const prof = moveProfile(u);
  if (a.range <= 1 && tgt.kind !== 'vehicle') {
    const ms = getMs();
    const moveMin = prof.fly ? S.euclid : S.octile;
    const cellRisk = (p: P) => (hazardAt(b, p.x, p.y) ? 2 : 0) + riskAt(b, ms, p, true) + 0.02 * moveMin(u.x, u.y, p.x, p.y);
    const baseRisk = cellRisk(at);
    if (baseRisk < WARY + 0.05 && !hazardAt(b, at.x, at.y)) return at;
    const alts: { p: P; s: number }[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (!dx && !dy) continue;
        const p = { x: tgt.x + dx, y: tgt.y + dy };
        if (p.x === at.x && p.y === at.y) continue;
        if (moveMin(u.x, u.y, p.x, p.y) > budget + 1e-9) continue;
        if ((p.x !== u.x || p.y !== u.y) && standError(b, u, p.x, p.y)) continue;
        const s = cellRisk(p);
        if (s < baseRisk - 0.15) alts.push({ p, s });
      }
    }
    alts.sort((p, q) => p.s - q.s);
    for (let i = 0; i < alts.length && i < 3; i++) {
      const p = alts[i].p;
      if (p.x === u.x && p.y === u.y) return { x: p.x, y: p.y, path: null };
      const path = findPath(b.city, prof, u, p, budget, { nodeLimit: 4_000 });
      if (path) return { x: p.x, y: p.y, path };
    }
    return at;
  }
  if (a.kind === 'ranged' && a.element !== '天' && awarenessAt(b, u, at, tgt) !== 'seen') {
    const rem = budget - (at.path?.cost ?? 0);
    const origin: P = at.path && rem >= 2 ? at : u;
    const R = Math.min(at.path && rem >= 2 ? 8 : 10, origin === u ? budget : rem);
    if (R < 1) return at;
    const up = airborne(tgt);
    for (const c of reachable(b.city, prof, origin, R)) {
      if ((c.x === at.x && c.y === at.y) || (c.x === u.x && c.y === u.y)) continue;
      if (standError(b, u, c.x, c.y) || hazardAt(b, c.x, c.y)) continue;
      if (reachDist(c, tgt) > a.range || !lineOfFire(b.city, c, tgt, up) || awarenessAt(b, u, c, tgt) !== 'seen') continue;
      const path = findPath(b.city, prof, u, c, budget, { nodeLimit: 4_000 });
      if (path) return { x: c.x, y: c.y, path };
      break;
    }
  }
  return at;
}

/** The opaque squares where `u`'s side senses people it can't see (never reads hidden `blip.ids`). */
function foesSensed(b: Battle, u: Unit): Blip[] {
  if (u.team === NEUTRAL) return [];
  return blips(b, u.team).filter((s) => s.people > 0);
}

/** How many of the places to look in each sensed square (see lookIn) a side has been to and found nobody. */
const blipSteps = new WeakMap<Battle, Map<string, number>>();
/** Being this close to somewhere to look counts as having looked there. */
const LOOKED = 12;

/**
 * Where to look for whoever is in a sensed square: the middle, then round the quarters. A strong Thinker's squares
 * are kilometres across, so getting to the middle needn't turn anyone up.
 */
function lookIn(b: Battle, u: Unit, s: Blip): P {
  let steps = blipSteps.get(b);
  if (!steps) blipSteps.set(b, (steps = new Map()));
  const key = `${u.team}:${s.size}:${s.x}:${s.y}`;
  const quarter = Math.floor(s.size / 4);
  const spots = [[2, 2], [1, 1], [3, 1], [3, 3], [1, 3]].map(([i, j]) => ({ x: s.x + i * quarter, y: s.y + j * quarter }));
  let k = steps.get(key) ?? 0;
  if (quarter > LOOKED && dist(u, spots[k]) <= LOOKED) steps.set(key, (k = (k + 1) % spots.length));
  return k ? spots[k] : middleOf(s);
}

const middleOf = (s: Blip): P => ({ x: s.x + Math.floor(s.size / 2), y: s.y + Math.floor(s.size / 2) });

/** Expanding fog-of-war patrol waypoints around `b.center` when no enemies are visible, blipped, or in `lastSeen`. */
const SEARCH_RINGS = [120, 320, 750, 1_600, 3_200];
const SEARCH_BEARINGS = 6;
const searchStep = new WeakMap<Battle, [number, number]>();

/** `lost`: there's no getting to the current waypoint, so move on to the next. */
function searchWaypoint(b: Battle, u: Unit, lost = false): P | null {
  if (u.team === NEUTRAL) return null;
  let steps = searchStep.get(b);
  if (!steps) searchStep.set(b, (steps = [0, 0]));
  const total = 1 + SEARCH_RINGS.length * SEARCH_BEARINGS;
  const lim = S.REGION_HALF - 150;
  const clampMap = (v: number) => Math.max(-lim, Math.min(lim, Math.round(v)));
  const scale = Math.max(1, unitStats(u).vision / 600);
  const pointFor = (idx: number): P => {
    const k = idx % total;
    if (k === 0) return { x: clampMap(b.center.x), y: clampMap(b.center.y) };
    const ring = Math.floor((k - 1) / SEARCH_BEARINGS);
    const bearing = (k - 1) % SEARCH_BEARINGS;
    const ang = (2 * Math.PI * bearing) / SEARCH_BEARINGS + (u.team === 1 ? Math.PI : 0);
    const r = SEARCH_RINGS[ring] * scale;
    return { x: clampMap(b.center.x + Math.cos(ang) * r), y: clampMap(b.center.y + Math.sin(ang) * r) };
  };
  let wp = pointFor(steps[u.team]);
  if (lost || dist(u, wp) <= Math.max(25, Math.min(120, unitStats(u).vision * 0.15))) {
    steps[u.team] = (steps[u.team] + 1) % total;
    wp = pointFor(steps[u.team]);
  }
  return wp;
}

type Goal = P & { visible?: boolean; aloft?: boolean; target?: Unit };

/**
 * Where the unit should head when it has nothing to do in range, whether an enemy is actually there, and whether
 * that's an aircraft up in the air, which can be shot over the rooftops. Strictly fog-of-war legal.
 */
function goalFor(b: Battle, u: Unit): Goal | null {
  const enemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, u.team, o) && !emptyVehicle(b, o));
  if (enemies.length) {
    // At a turf war, once the heroes are close it's them the crews go for.
    const close = heroesClose(b, u) ? enemies.filter((o) => o.team !== u.team) : enemies;
    // Ignore zero-firepower scouts (Recon drones) when real foes are visible.
    const real = close.filter((o) => worth(b, u, o) > 0.2);
    // Nor chase anyone there's no getting to, like someone over the water, while there's somebody else.
    const near = real.filter((o) => !cutOff(b, u, o));
    const pool = near.length ? near : real.length ? real : close;
    const pull = (c: Unit) => (1 + dangerOf(b, u, c)) * (1.35 - 0.35 * c.health);
    const t = pool.reduce((a, c) => (dist(u, c) / pull(c) < dist(u, a) / pull(a) ? c : a));
    return { x: t.x, y: t.y, visible: true, aloft: airborne(t), target: t };
  }
  // Roughly where a Thinker senses people it can't see.
  const sensed = foesSensed(b, u).map((s) => lookIn(b, u, s));
  if (sensed.length) return sensed.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
  // Last known positions; once we're standing there and they're gone, forget them.
  if (u.team !== NEUTRAL) {
    const memory = b.lastSeen[u.team];
    for (const [id, s] of memory) if (dist(u, s) <= LOOKED) memory.delete(id);
    const seen = [...memory.entries()]
      .filter(([id]) => {
        const o = unitById(b, id);
        return !(o && visibleTo(b, u.team, o) && emptyVehicle(b, o));
      })
      .map(([, s]) => s);
    if (seen.length) return seen.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
  }
  // Nobody in sight, sensed, or remembered: sweep from the battle center outward without peeking at unseen foes.
  return searchWaypoint(b, u);
}

/**
 * The search for a way toward the goal. Close by it finds the cheapest route; further off it settles for one that's
 * nearly as cheap (see findPath), which looks at fewer cells and gets much further: a search for the cheapest runs
 * out of cells a few hundred metres out, and anyone who can walk further than that would stop there.
 */
const ADVANCE: PathOpts = { partial: true, nodeLimit: 25_000, exactNodes: 2_000 };

function bestAttack(b: Battle, u: Unit): ActionDef | null {
  const attacks = actionsFor(b, u).filter(isAttack);
  return attacks.length ? attacks.reduce((x, y) => (y.range > x.range ? y : x)) : null;
}

/**
 * The search for a way round something the usual search can't see past, like a river with the nearest bridge a few
 * streets off. It looks a lot further, so it's only made once the usual one has got nowhere.
 */
const ROUND: PathOpts = { nodeLimit: 250_000, exactNodes: 2_000 };
/** Somebody going the long way round heads for points about this far apart along it, in metres. */
const VIA_STEP = 100;
/** How many turns to wait before looking again for a way round to somewhere there wasn't one. */
const LOST_FOR = 6;
/** Anywhere this close to where a detour leads is as good as the same place, in metres. */
const NEARBY = 40;
interface Detour {
  /** Where it leads. */
  to: P;
  /** The points still to pass on the way; none if there was no way to get there. */
  via: P[];
  turn: number;
}
/**
 * The long way round each unit is taking. It has to be remembered: it starts by leading away from the goal, and
 * anyone who thought again next turn would walk straight back to the bank.
 */
const detours = new WeakMap<Unit, Detour>();

/** Has `u` looked for a way to `p` lately, and found there wasn't one? */
function cutOff(b: Battle, u: Unit, p: P): boolean {
  const way = detours.get(u);
  return !!way && !way.via.length && b.turn - way.turn < LOST_FOR && dist(way.to, p) <= NEARBY;
}

/** Points along `path`, no more than VIA_STEP apart, ending with its last. */
function waypoints(path: P[]): P[] {
  const out: P[] = [];
  for (let i = 1; i < path.length; i++) {
    const [p, q] = [path[i - 1], path[i]];
    const run = dist(p, q);
    const n = Math.ceil(run / VIA_STEP);
    for (let k = 1; k <= n; k++) {
      // Runs are straight or diagonal, so a whole number of steps along one is a cell the path goes through.
      const m = Math.round((run * k) / n);
      const c = { x: p.x + Math.sign(q.x - p.x) * m, y: p.y + Math.sign(q.y - p.y) * m };
      const last = out[out.length - 1] ?? path[0];
      if (dist(last, c) >= VIA_STEP / 2 || (i === path.length - 1 && k === n)) out.push(c);
    }
  }
  return out;
}

/** The way from `u` toward `g`, going the long way round if need be. Null if there's no getting any closer. */
function routeToward(b: Battle, u: Unit, prof: MoveProfile, g: P): PathResult | null {
  const d = S.euclid(u.x, u.y, g.x, g.y);
  // Plan further than one turn so a wall between us and the goal doesn't trap us against it.
  const direct = () => findPath(b.city, prof, u, g, Math.max(u.moveLeft * 4, d * 2 + 60), ADVANCE);
  if (prof.fly) return direct();
  let way = detours.get(u);
  // Whoever we're after has moved on: think again.
  if (way && dist(way.to, g) > Math.max(NEARBY, dist(u, way.to) / 4)) way = undefined;
  if (way && !way.via.length && b.turn - way.turn >= LOST_FOR) way = undefined;
  if (way?.via.length) {
    while (way.via.length > 1 && dist(u, way.via[0]) <= VIA_STEP / 4) way.via.shift();
    // Far enough along to cover this turn's move.
    let i = 0;
    while (i < way.via.length - 1 && dist(u, way.via[i]) < u.moveLeft) i++;
    for (; i >= 0; i--) {
      const v = way.via[i];
      const leg = findPath(b.city, prof, u, v, Math.max(u.moveLeft * 4, dist(u, v) * 3 + 60), { ...ADVANCE, partial: false });
      if (!leg) continue;
      way.via.splice(0, i);
      // Near enough the end, it's back to the usual search.
      if (way.via.length === 1 && leg.cost <= u.moveLeft) detours.delete(u);
      return leg;
    }
    way = undefined;
  }
  if (!way) detours.delete(u);
  const route = direct();
  const end = route?.path[route.path.length - 1];
  if (end && (end.x !== g.x || end.y !== g.y)) {
    // It gave out on the way, which is fine as long as it's a good way on from here.
    const closer = d - S.euclid(end.x, end.y, g.x, g.y);
    if (closer >= Math.min(u.moveLeft, d) / 2) return route;
  } else if (end) {
    return route;
  }
  if (way) return route;
  const round = findPath(b.city, prof, u, g, Infinity, ROUND);
  detours.set(u, { to: { x: g.x, y: g.y }, via: round ? waypoints(round.path) : [], turn: b.turn });
  return round ?? route;
}

/** There's no getting to `goal`: if it's only somewhere to look, stop looking there. Returns whether there's somewhere else. */
function giveUp(b: Battle, u: Unit, goal: Goal): boolean {
  if (goal.visible || u.team === NEUTRAL) return false;
  const memory = b.lastSeen[u.team];
  let forgot = false;
  for (const [id, s] of memory) if (s.x === goal.x && s.y === goal.y) forgot = memory.delete(id);
  // Not a sighting or a Thinker's blip, then: it's the next place to search.
  if (!forgot && !foesSensed(b, u).length) searchWaypoint(b, u, true);
  return true;
}

/** Turns in a row anyone holds back out of reach before going in anyway, so two careful sides don't wait forever. */
const PATIENCE = 2;
/** How many turns in a row each unit has held back. */
const holding = new WeakMap<Unit, number>();

/**
 * Head toward the goal along a real route (around buildings, through doors,
 * possibly over several turns), stopping early once in range with a clear shot,
 * or short of where a foe could strike first. If there's no getting to it, look
 * for somewhere else to go, once (`retry`).
 */
function advance(b: Battle, u: Unit, retry = true): BattleEvent[] {
  if (u.moveLeft < 1) return [];
  const goal = goalFor(b, u);
  if (!goal) return [];
  const g = { x: Math.round(goal.x), y: Math.round(goal.y) };
  const a = bestAttack(b, u);
  // Searching for someone out of sight means going to look, not stopping at weapon range.
  // Non-attacking scouts (e.g. Recon drones) stop as soon as they establish visual sight instead of flying into melee.
  const range = a && goal.visible ? a.range : 1;
  const inPosition = !a
    ? (p: P) => (goal.target ? hasVisual(b, u, goal.target, p) : dist(p, g) <= Math.max(8, Math.floor(unitStats(u).vision * 0.2)))
    : (p: P) =>
        dist(p, g) <= range &&
        (a.kind !== 'ranged' || lineOfFire(b.city, p, g, goal.aloft)) &&
        (!goal.target || awarenessAt(b, u, p, goal.target) === 'seen');
  if (inPosition(u)) return [];
  const prof = moveProfile(u);
  const route = routeToward(b, u, prof, g);
  if (!route) {
    if (giveUp(b, u, goal)) return retry ? advance(b, u, false) : [];
    // Go for someone else, if there's anyone else in sight.
    if (retry && goalFor(b, u)?.target !== goal.target) return advance(b, u, false);
    // They may be able to get at us even so: don't stand there.
    return fallBack(b, u);
  }
  const walked = walkPath(b.city, prof, route, u.moveLeft, inPosition);
  const cells = walked.cells;
  // Back up along the walk until there's somewhere free to stand, out of the fire if we can help it.
  const free = (c: P, careful: boolean) => !standError(b, u, c.x, c.y) && !(careful && hazardAt(b, c.x, c.y));
  let stop = 0;
  for (const careful of [true, false]) {
    for (let i = cells.length - 1; i > 0 && !stop; i--) if (free(cells[i], careful)) stop = i;
    if (stop) break;
  }
  // If that would leave us where a foe could strike first, and there's somewhere further back it can't reach but we
  // can still strike from next turn, wait there for it to come to us. A unit that already acted this turn never walks
  // into enemy reach for free.
  const held = holding.get(u) ?? 0;
  holding.delete(u);
  if (goal.visible && (u.acted || held < PATIENCE)) {
    const ms = menaces(b, u);
    if (riskAt(b, ms, cells[stop], false) >= WARY) {
      const reach = strikeReach(b, u);
      for (let i = stop, step = Math.max(1, Math.floor(stop / 48)); i >= 0; i = i > 0 ? Math.max(0, i - step) : -1) {
        const c = cells[i];
        if ((!u.acted && dist(c, g) > reach) || (i && !free(c, true)) || riskAt(b, ms, c, false) >= WARY) continue;
        if (!u.acted) holding.set(u, held + 1);
        stop = i;
        break;
      }
    }
  }
  if (!stop) return [];
  const c = cells[stop];
  const r =
    stop === cells.length - 1
      ? walked.result
      : prof.fly
        ? { path: [{ x: u.x, y: u.y }, c], cost: S.euclid(u.x, u.y, c.x, c.y), breaks: [] }
        : walkPath(b.city, prof, walked.result, Infinity, (p) => p.x === c.x && p.y === c.y).result;
  return moveUnit(b, u, c, r);
}

// ------------------------------------------------------------------ keeping out of reach

/** What a foe could do to `u` in its coming turn. */
interface Menace {
  foe: Unit;
  /** How far it can get before it strikes, and how far its strike then carries. */
  move: number;
  range: number;
  /** Its longest reach is a shot, which needs a clear line of fire. */
  ranged: boolean;
  /** Its longest ranged attack is Heaven (sure-hit, ignores blind-fire miss from breaking sight). */
  sureHit: boolean;
  /** Has an area attack (encourages spreading out). */
  hasAoe: boolean;
  /** Largest AoE blast radius this menace has. */
  aoeR: number;
  /** The share of `u`'s health its hardest hit would take, expected. */
  hit: number;
}

/** Everyone in sight who could hurt `u` in their coming turn (using only intel legally known to `u`). */
function menaces(b: Battle, u: Unit): Menace[] {
  const hp = Math.max(1, hpOf(u));
  const ownDodge = Math.min(MAX_DODGE, unitStats(u).dodge);
  const out: Menace[] = [];
  for (const e of alive(b)) {
    if (!goesAfter(b, e, u) || hasStatus(e, 'stun') || !visibleTo(b, u.team, e)) continue;
    let range = 0;
    let ranged = false;
    let sureHit = false;
    let hasAoe = false;
    let aoeR = 0;
    let hit = 0;
    if (e.kind === 'vehicle') {
      const rs = riders(b, e);
      if (!rs.length) continue;
      if (e.analyzed) {
        for (const r of rs) {
          for (const a of knownAttacks(b, u, r)) {
            if (a.kind === 'aoe') {
              hasAoe = true;
              aoeR = Math.max(aoeR, a.radius ?? 1);
            }
            hit = Math.max(hit, expectedDamage(b, r, u, a, true, u) / hp);
            const reach = a.range + (a.radius ?? 0);
            if (reach > range) [range, ranged, sureHit] = [reach, a.kind === 'ranged', a.element === '天'];
          }
        }
      } else {
        const r = Math.max(2, visibleTier(u));
        hit = (S.damageFor(r) * 0.8 * (1 - ownDodge)) / hp;
        range = 1;
      }
    } else if (e.kind === 'turret') {
      const r = visibleTier(e);
      if (r > 0) {
        range = S.blastRange(r);
        ranged = true;
        hit = (S.damageFor(r) * 0.8 * (1 - ownDodge)) / hp;
      }
    } else {
      for (const a of knownAttacks(b, u, e)) {
        if (a.kind === 'aoe') {
          hasAoe = true;
          aoeR = Math.max(aoeR, a.radius ?? 1);
        }
        // Assume foes step out to get direct sight on their own turn instead of discounting by blind-fire miss.
        hit = Math.max(hit, expectedDamage(b, e, u, a, true, u) / hp);
        const reach = a.range + (a.radius ?? 0);
        if (reach > range) [range, ranged, sureHit] = [reach, a.kind === 'ranged', a.element === '天'];
      }
      if (hasUnknownPowers(u, e)) {
        const tier = visibleTier(e);
        if (tier > 0) {
          hit = Math.max(hit, (S.damageFor(tier) * 0.85 * (1 - ownDodge)) / hp);
          range = Math.max(range, 1);
        }
      }
    }
    if (hit > 0) {
      const mv = (e.kind === 'vehicle' ? unitStats(e).move : knownMoveOf(u, e)) * (hasStatus(e, 'mire') ? 0.25 : 1);
      out.push({ foe: e, move: mv, range, ranged, sureHit, hasAoe, aoeR, hit });
    }
  }
  return out;
}

/**
 * How effectively `m` could strike someone standing at `p`: 0 (safe), 1 (clear hit), or a small cover discount
 * (when `softCover` is enabled) if a non-Heaven ranged attacker lacks direct sight through concealment.
 */
function hitFactor(b: Battle, m: Menace, p: P, softCover: boolean): number {
  const d = reachDist(p, m.foe);
  if (d > m.move + m.range) return 0;
  if (!m.ranged || d <= m.move + 1) return 1;
  const checkFrom = (q: P): number => {
    if (!lineOfFire(b.city, q, p)) return 0;
    if (!softCover || m.sureHit || lineOfSight(b.city, q, p)) return 1;
    // Soft cover is better than open ground as a fallback tie-breaker, without fooling advance() into thinking range is safe.
    return 0.85;
  };
  let best = d <= m.range ? checkFrom(m.foe) : 0;
  if (best >= 1 || m.move < 1) return best;
  const ang = Math.atan2(p.y - m.foe.y, p.x - m.foe.x);
  for (const turn of [0, Math.PI / 2, -Math.PI / 2]) {
    const q = { x: Math.round(m.foe.x + Math.cos(ang + turn) * m.move), y: Math.round(m.foe.y + Math.sin(ang + turn) * m.move) };
    if (dist(q, p) <= m.range) {
      best = Math.max(best, checkFrom(q));
      if (best >= 1) return 1;
    }
  }
  return best;
}

/** The share of its health a unit standing at `p` could lose to `ms` (it can come to more than all of it). */
const riskAt = (b: Battle, ms: Menace[], p: P, softCover = true): number => ms.reduce((s, m) => s + m.hit * hitFactor(b, m, p, softCover), 0);

/** How far off `u` could be and still hit someone next turn. */
function strikeReach(b: Battle, u: Unit): number {
  const a = bestAttack(b, u);
  return unitStats(u).move + (a ? a.range + (a.radius ?? 0) : 0);
}

/**
 * At a turf war, are the heroes close: could `u` get to one of them and hit them by next turn? Until then, the crews
 * have each other to deal with.
 */
function heroesClose(b: Battle, u: Unit): boolean {
  if (!rivalry(b, u)) return false;
  const r = strikeReach(b, u);
  return alive(b).some((h) => h.team !== u.team && goesAfter(b, u, h) && !emptyVehicle(b, h) && gap(u, h) <= r && visibleTo(b, u.team, h));
}

/** With less of its health than this at stake, nobody bothers keeping out of reach. */
const WARY = 0.15;
/** What having nobody left in reach for next turn counts for, next to the share of health at stake. */
const ALOOF = 0.3;
/** Spots each way round, and rings of them out to as far as it can go, to consider falling back to. */
const BEARINGS = 16;
const RINGS = 3;
/** Walkers who could go further than this don't flood their move to see where they can get to; they try routes. */
const FALLBACK_FLOOD = 150;
/** The search for a way back. */
const BACK: PathOpts = { nodeLimit: 15_000 };

/**
 * After acting, use what's left of the move to get out of reach of whoever could hit back: behind a building from a
 * Blaster, further off than a Brute can come. Spots that still leave someone in reach for next turn are better, so
 * it's hit and run rather than run away.
 */
function fallBack(b: Battle, u: Unit): BattleEvent[] {
  if (u.moveLeft < 1 || u.aboard || u.down || b.winner !== null) return [];
  const ms = menaces(b, u);
  const inHazard = !!hazardAt(b, u.x, u.y);
  if (!ms.length && !inHazard) return [];
  const reach = strikeReach(b, u);
  const shakerOut = ms.some((m) => m.hasAoe);
  const spreadR = shakerOut ? Math.min(20, Math.max(4, ...ms.map((m) => m.aoeR))) : 4;
  const allies = shakerOut ? alive(b).filter((o) => o !== u && isAlly(u, o)) : [];
  const clump = (p: P) => (allies.length ? allies.reduce((s, o) => s + (dist(p, o) <= spreadR ? 0.12 : 0), 0) : 0);
  const score = (p: P, moved: number) =>
    riskAt(b, ms, p) + (ms.length && !ms.some((m) => reachDist(p, m.foe) <= reach) ? ALOOF : 0) + (hazardAt(b, p.x, p.y) ? 1 : 0) + clump(p) + 0.05 * moved;
  const stay = score(u, 0);
  if (!inHazard && stay < WARY) return [];
  const prof = moveProfile(u);
  const R = u.moveLeft;
  const f = prof.fly || R > FALLBACK_FLOOD ? null : flood(b.city, prof, u, R);
  const options: { p: P; s: number }[] = [];
  // Include a close ring (~6 m) so fast units don't miss a nearby doorway or building corner.
  const radii = R > 18 ? [6, (R * 1) / RINGS, (R * 2) / RINGS, R] : Array.from({ length: RINGS }, (_, idx) => (R * (idx + 1)) / RINGS);
  for (let k = 0; k < radii.length; k++) {
    const baseR = radii[k];
    const frac = baseR / R;
    for (let i = 0; i < BEARINGS; i++) {
      // Sample around the Euclidean circle (shrunk slightly to the octile boundary for walkers).
      const ang = (2 * Math.PI * i) / BEARINGS;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const ac = Math.abs(ca);
      const as = Math.abs(sa);
      const r = prof.fly ? baseR : baseR / (Math.max(ac, as) + (Math.SQRT2 - 1) * Math.min(ac, as));
      const p = { x: u.x + Math.trunc(ca * r), y: u.y + Math.trunc(sa * r) };
      if ((p.x === u.x && p.y === u.y) || standError(b, u, p.x, p.y)) continue;
      if (f) {
        const fx = p.x - f.x0;
        const fy = p.y - f.y0;
        if (fx < 0 || fy < 0 || fx >= f.size || fy >= f.size || f.cost[fy * f.size + fx] < 0) continue;
      }
      options.push({ p, s: score(p, frac) });
    }
  }
  options.sort((p, q) => p.s - q.s);
  let tries = 0;
  for (const o of options) {
    if (o.s > stay - 0.1 || tries++ >= 6) break;
    const route = findPath(b.city, prof, u, o.p, u.moveLeft, BACK);
    if (route) return moveUnit(b, u, o.p, route);
  }
  return [];
}

/**
 * Before firing a non-Heaven single-target ranged attack blind at a target we only hear (e.g. behind a hedge, tree,
 * doorway or partition), check if a short sidestep gives direct `'seen'` sight to avoid the 60% blind-fire penalty.
 */
function sidestepToSee(b: Battle, u: Unit, a: ActionDef, tgt: Unit): BattleEvent[] {
  if (u.aboard || u.moveLeft < 1 || a.kind !== 'ranged' || a.element === '天' || awarenessOf(b, u, tgt) === 'seen') return [];
  const R = Math.min(8, u.moveLeft);
  const prof = moveProfile(u);
  const up = airborne(tgt);
  for (const c of reachable(b.city, prof, u, R)) {
    if ((c.x === u.x && c.y === u.y) || standError(b, u, c.x, c.y) || hazardAt(b, c.x, c.y)) continue;
    if (reachDist(c, tgt) > a.range) continue;
    if (!lineOfFire(b.city, c, tgt, up) || awarenessAt(b, u, c, tgt) !== 'seen') continue;
    const route = findPath(b.city, prof, u, c, u.moveLeft, { nodeLimit: 2_000 });
    if (route) return moveUnit(b, u, c, route);
    break;
  }
  return [];
}

/**
 * Carry out the best plan, if it's worth doing. Before moving, a feeble one can wait in case there's something better
 * further on; once `settled` (moved as far as it's going), anything that does some good beats standing about, even
 * chipping at a car the heroes are sitting in. Nobody bothers chipping at an empty one, though.
 */
function tryAct(b: Battle, u: Unit, settled = false): BattleEvent[] | null {
  const plan = planFor(b, u);
  const min = settled && !emptyVehicle(b, plan?.target?.unit) ? 0 : 1;
  if (!plan?.action || plan.score <= min) return null;
  try {
    const t = plan.target ?? {};
    const ev: BattleEvent[] = [];
    if (plan.approach) {
      if (plan.approach.path) ev.push(...moveUnit(b, u, plan.approach, plan.approach.path));
      if (t.unit) ev.push(...sidestepToSee(b, u, plan.action, t.unit));
      ev.push(...doAction(b, u, plan.action, t));
      return ev;
    }
    if (t.unit) ev.push(...sidestepToSee(b, u, plan.action, t.unit));
    ev.push(...approachAndAct(b, u, plan.action, t));
    return ev;
  } catch {
    return null; // plan went stale (e.g. target knocked away)
  }
}

/** Superhumans who can outrun the vehicle would sooner go on foot. */
const outruns = (r: Unit, v: Unit): boolean => unitStats(r).move > unitStats(v).move * running(v);

/**
 * Where the driver of `v` is taking whoever is aboard and would rather ride: toward the fight, to stop where the
 * longest reach among them will tell once they're out; or with nobody to go after, nowhere. Null if nobody wants a lift.
 */
function destination(b: Battle, v: Unit): { goal: P; reach: number } | null {
  const attacks = riders(b, v)
    .filter((r) => !outruns(r, v))
    .map((r) => bestAttack(b, r))
    .filter((a): a is ActionDef => !!a);
  if (!attacks.length) return null;
  const goal = goalFor(b, v);
  const reach = goal?.visible ? attacks.reduce((x, y) => (y.range > x.range ? y : x)).range : 1;
  return { goal: goal ? { x: Math.round(goal.x), y: Math.round(goal.y) } : { x: v.x, y: v.y }, reach };
}

/** How much closer each vehicle got to where it was going the last time it was driven. */
const headway = new WeakMap<Unit, number>();

/** Drive whoever is aboard toward the fight (see destination); with nobody to go after, or nobody to take, pull up. */
function drive(b: Battle, v: Unit): BattleEvent[] {
  if (!riders(b, v).length) return [];
  const to = destination(b, v) ?? { goal: { x: v.x, y: v.y }, reach: 1 };
  const before = dist(v, to.goal);
  const ev = driveToward(b, v, to.goal, to.reach);
  headway.set(v, before - dist(v, to.goal));
  return ev;
}

/**
 * Has `u`'s vehicle taken it as far as it's going to? It has once it's stopped, either where the driver meant to stop
 * or getting no closer than `u` would on foot: in reach of a Blaster with a building in the way, say, or round the
 * back of a bank. Anyone it would only slow down is better off out of it as soon as it stops.
 */
function dropped(b: Battle, u: Unit): boolean {
  const v = vehicleOf(b, u);
  if (!v || Math.abs(speedOf(v)) > SAFE_EXIT) return false;
  if (outruns(u, v)) return true;
  const to = destination(b, v);
  return !to || dist(v, to.goal) <= to.reach || (headway.get(v) ?? Infinity) < unitStats(u).move;
}

/** Get out of the vehicle, if there's anywhere to. */
function alight(b: Battle, u: Unit): BattleEvent[] | null {
  try {
    return getOut(b, u);
  } catch {
    return null;
  }
}

/** Until they notice the heroes, villains get on with the job: if it's a vehicle they're after, they keep at it. */
function workTheJob(b: Battle, u: Unit): BattleEvent[] {
  const prize = b.scene?.prize ? unitById(b, b.scene.prize) : undefined;
  if (!prize || prize.down || u.aboard) return [];
  const options = attacksOn(b, u, prize);
  if (!options.length) return [];
  const a = hardest(options);
  try {
    return approachAndAct(b, u, a, { unit: prize });
  } catch {
    return [];
  }
}

/** At a turf war: is anyone in the other crew still standing? */
const rivalry = (b: Battle, u: Unit): boolean => b.units.some((o) => !o.down && o.team === u.team && isFoe(u, o));

/** After acting, with movement left: fall back out of reach if need be, or else carry on toward the fight. */
function regroup(b: Battle, u: Unit): BattleEvent[] {
  const back = fallBack(b, u);
  return back.length ? back : advance(b, u);
}

/** One unit's whole turn: act if worthwhile, otherwise advance and look again; then regroup. */
export function runUnit(b: Battle, u: Unit): BattleEvent[] {
  if (u.down || b.winner !== null) return [];
  // Until they notice the heroes, villains caught in the act carry on with the job. At a turf war, the job is the fight.
  if (onTheJob(b, u) && !rivalry(b, u)) return workTheJob(b, u);
  if (u.kind === 'vehicle') return drive(b, u);
  if (u.acted) return u.aboard ? [] : regroup(b, u);
  const acted = tryAct(b, u);
  if (acted) return [...acted, ...regroup(b, u)];
  // Riders stay aboard until there's something to do within reach of wherever they've been taken, or until they've
  // been taken as far as they're going; then they go the rest of the way on foot.
  const out = u.aboard ? (dropped(b, u) ? alight(b, u) : null) : [];
  if (!out) return [];
  const moved = advance(b, u);
  const late = tryAct(b, u, true);
  return [...out, ...moved, ...(late ? [...late, ...regroup(b, u)] : [])];
}

/** Yields each unit's events in turn so the UI can animate between steps. `only`: which of the team's units to run. */
export function* aiTurn(b: Battle, team: Team, only: (u: Unit) => boolean = () => true): Generator<BattleEvent[]> {
  // Ordering within a turn:
  // 1. Support (Analyze, Suppress, Empower) and non-attacking scouts (Recon drones) open up sight and debuffs first.
  // 2. AoE Shakers and Shock (雷) attackers go next so they soften clusters, lay Glare, or stun (0% dodge!) before
  //    single-target attackers focus-fire and light units/turrets finish off low-HP targets without overkill.
  const pri = new Map<Unit, number>();
  const units = b.units.filter((u) => u.team === team && !u.down && only(u));
  for (const u of units) {
    const acts = actionsFor(b, u);
    const sup = acts.some((a) => a.kind === 'analyze' || a.kind === 'suppress' || a.kind === 'empower');
    const scout = u.kind === 'minion' && !acts.some(isAttack);
    const opener = acts.some((a) => a.kind === 'aoe' || (isAttack(a) && a.element === '雷'));
    const base = u.kind === 'hero' ? 0 : u.kind === 'mook' ? 1 : u.kind === 'vehicle' ? 3 : 2;
    pri.set(u, base - (sup || scout ? 4 : opener ? 1.5 : 0));
  }
  units.sort((a, c) => pri.get(a)! - pri.get(c)!);
  for (const u of units) {
    if (b.winner !== null) return;
    const ev = runUnit(b, u);
    if (ev.length) yield ev;
  }
  // Whoever has been driven somewhere gets out if there's something to do there.
  for (const u of units) {
    if (b.winner !== null) return;
    if (!u.aboard) continue;
    const ev = runUnit(b, u);
    if (ev.length) yield ev;
  }
}

/** Your allies' share of your turn, once you've had yours: they fight alongside you, but on their own account. */
export const alliesTurn = (b: Battle): Generator<BattleEvent[]> => aiTurn(b, 0, (u) => !!u.ally);
