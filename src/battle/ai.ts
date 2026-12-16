import * as S from '../core/scale';
import { findPath, flood, lineOfFire, walkPath, type PathOpts } from './nav';
import {
  BLIND_MISS, SAFE_EXIT, actionsFor, airborne, alive, analyzeBonus, approachFor, approachAndAct, attacksOn, awarenessAt, awarenessOf, blips, dist, dodgeAt, driveToward, empowerAmount, evasion, getOut, hardest,
  linkedToThinker, mimicSource, pinpointRange, running, reachDist as gap, structureHit, hasStatus, hazardAt, hpOf, goesAfter, isAlly, isFoe, moveBudget, moveProfile, moveUnit, onTheJob,
  reachDist, riders, speedOf, standError, suppressAmount, trumpAffected, turretSpotError, unitById, unitStats, vehicleOf, visibleTo, type Blip,
} from './rules';
import { NEUTRAL, type ActionDef, type Battle, type BattleEvent, type P, type Status, type Target, type Team, type Unit } from './types';

export interface Plan {
  action?: ActionDef;
  target?: Target;
  score: number;
}

/** How many of the best-scoring plans get checked against real paths and sight lines. */
const VALIDATE = 8;

function expectedDamage(b: Battle, u: Unit, t: Unit, a: ActionDef, assumeSeen = false): number {
  // The closer in a shot is, the less chance there is of dodging it; and a moving vehicle is hard to hit.
  const frac = a.kind === 'ranged' ? gap(u, t) / a.range : 0.5;
  const dodge = Math.max(0, unitStats(t).dodge - 0.03 * unitStats(u).best.Thinker) * (a.kind === 'ranged' ? dodgeAt(frac) : 1);
  const evade = a.element === '天' ? 0 : evasion(t, a.kind, unitStats(u).best.Thinker, frac);
  const blind = assumeSeen || a.element === '天' || a.kind === 'aoe' || awarenessOf(b, u, t) === 'seen' ? 0 : BLIND_MISS;
  const exposed = hasStatus(t, 'exposed');
  const hit = S.damageFor(a.rating) * (a.mult ?? 1) * (exposed ? 1 + exposed.value : 1) * (u.hidden ? 2 : 1);
  // Against a vehicle, what counts is what gets through to its structure.
  return structureHit(t, hit) * (1 - dodge) * (1 - evade) * (1 - blind);
}

/** How much a target is worth hitting at all: an empty vehicle is just a vehicle. */
const worth = (b: Battle, t: Unit): number => (t.kind !== 'vehicle' ? 1 : riders(b, t).length ? 1 : 0.15);
const emptyVehicle = (b: Battle, t?: Unit): boolean => t?.kind === 'vehicle' && !riders(b, t).length;

/** How dangerous `t` is: a vehicle is as dangerous as whoever is riding in it. */
const dangerOf = (b: Battle, t: Unit): number =>
  t.kind === 'vehicle' ? Math.max(0, ...riders(b, t).map((r) => unitStats(r).maxRating)) : unitStats(t).maxRating;

const isAttack = (a: ActionDef): boolean => a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe';
const fodder = (t: Unit): boolean => t.kind === 'minion' || t.kind === 'turret';

/** How hard `t` hits: the most damage any one of its attacks does. A vehicle hits as hard as whoever is in it. */
function firepower(b: Battle, t: Unit): number {
  if (t.kind === 'vehicle') return Math.max(0, ...riders(b, t).map((r) => firepower(b, r)));
  let best = 0;
  for (const a of actionsFor(b, t)) if (isAttack(a)) best = Math.max(best, S.damageFor(a.rating) * (a.mult ?? 1));
  return best;
}

/**
 * How much harm `t` will go on doing until it's down: its own attacks, and its minions' and turrets', which go down
 * with it. Minions and turrets themselves count for less, since there are more where they came from.
 */
function threatOf(b: Battle, t: Unit): number {
  let sum = firepower(b, t);
  for (const m of b.units) if (m.ownerId === t.id && !m.down) sum += firepower(b, m);
  return fodder(t) ? sum * 0.6 : sum;
}

/**
 * How much it matters to hit each of `foes`, from 0.25 for the least dangerous to 1 for the most. A wound doesn't
 * make anyone hit any softer, only putting them down does, so the hits that count are the ones that bring the
 * deadliest down soonest: damage is worth its share of the target's health times how much harm the target does.
 */
function weigh(b: Battle, foes: Unit[]): Map<Unit, number> {
  const threat = new Map(foes.map((t) => [t, threatOf(b, t)]));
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
  return (frac * 10 + kill) * w;
}

/** Where `u` sets a turret down: right beside them, on the side facing the nearest enemy if there is one. */
function turretSpot(b: Battle, u: Unit, a: ActionDef, enemies: Unit[]): P | null {
  const foe = enemies.length ? enemies.reduce((p, q) => (dist(u, q) < dist(u, p) ? q : p)) : null;
  let best: P | null = null;
  let bestD = Infinity;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const c = { x: u.x + dx, y: u.y + dy };
      if ((!dx && !dy) || turretSpotError(b, u, a.power!, c.x, c.y)) continue;
      const d = foe ? Math.hypot(c.x - foe.x, c.y - foe.y) : 0;
      if (d < bestD) {
        best = c;
        bestD = d;
      }
    }
  }
  return best;
}

export function planFor(b: Battle, u: Unit): Plan | null {
  if (u.acted) return null;
  const enemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, u.team, o));
  const allies = alive(b).filter((o) => isAlly(u, o));
  const weights = weigh(b, enemies);
  // Anyone else hit (a bystander, a teammate, someone out of sight) counts in full, less if they're fodder.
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
        if (reachDist(o, t) - a.range <= move) best = Math.max(best, expectedDamage(b, o, t, a, !!linkedTo));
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
  /** The best hit `o` could make. */
  const bestHit = (o: Unit, now: boolean): number => {
    let best = 0;
    strikes(o, now, (a, move) => {
      for (const t of enemies) if (reachDist(o, t) - a.range <= move) best = Math.max(best, value(t, expectedDamage(b, o, t, a)));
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
  const reach = (a: ActionDef, t: Unit) => reachDist(u, t) - a.range <= (sideshow(t) ? 0 : budget);

  for (const a of actionsFor(b, u)) {
    // Nobody gets out of a vehicle just to power up: they wait until there's something to hit.
    if (u.aboard && (a.target === 'self' || a.kind === 'turret')) continue;
    switch (a.kind) {
      case 'melee':
      case 'ranged':
        for (const t of enemies) {
          if (reach(a, t)) consider({ action: a, target: { unit: t }, score: value(t, expectedDamage(b, u, t, a)) * worth(b, t) }, t);
        }
        break;
      case 'aoe':
        for (const c of enemies) {
          if (emptyVehicle(b, c) || !reach(a, c)) continue;
          let score = 0;
          for (const o of alive(b)) {
            if (o === u || reachDist(c, o) > (a.radius ?? 1)) continue;
            const exp = expectedDamage(b, u, o, a);
            const v = value(o, exp) * worth(b, o);
            // Friendly fire is acceptable only when the payoff is much larger. Heroes count bystanders as their own;
            // villains don't care either way.
            const ours = isAlly(u, o) || (o.team === NEUTRAL && u.team === 0);
            score += ours ? -2 * v - (exp >= hpOf(o) ? 12 : 0) : o.team === NEUTRAL ? 0 : v;
          }
          consider({ action: a, target: { x: c.x, y: c.y }, score }, c);
        }
        break;
      case 'summon':
        consider({ action: a, target: {}, score: 7 });
        break;
      case 'turret': {
        const foes = enemies.filter((e) => !emptyVehicle(b, e));
        const at = turretSpot(b, u, a, foes);
        if (at) consider({ action: a, target: at, score: foes.length ? 5.5 : 2 });
        break;
      }
      case 'analyze': {
        // Anyone it pins down that its linked teammates can't already see is worth what their hits on them this turn are worth.
        const pinned = (at: P): number => {
          let sum = 0;
          for (const o of alive(b)) {
            if (!goesAfter(b, u, o) || emptyVehicle(b, o) || awarenessOf(b, u, o) === 'seen' || dist(at, o) > pinpointRange(b, u, o)) continue;
            sum += value(o, followUp(o, true, u)) + 0.5;
          }
          return sum;
        };
        for (const t of enemies) {
          if (t.kind === 'vehicle' || !reach(a, t)) continue;
          // Worth what it adds to everyone else's hits on them while it lasts, and a little for what it tells us.
          const was = hasStatus(t, 'exposed')?.value ?? 0;
          const score = sharper(t, (1 + Math.max(was, analyzeBonus(a.rating))) / (1 + was)) + (t.analyzed ? 0 : 1) + pinned(t);
          if (score > 0) consider({ action: a, target: { unit: t }, score });
        }
        // Wherever a Thinker senses foes it can't see.
        for (const s of foesSensed(b, u)) {
          const at = middleOf(s);
          if (dist(u, at) - a.range > budget) continue;
          const score = pinned(at);
          if (score > 0) consider({ action: a, target: at, score });
        }
        break;
      }
      case 'suppress':
        for (const t of enemies) {
          if (!trumpAffected(t) || hasStatus(t, 'suppress') || !reach(a, t)) continue;
          // It blunts their attacks on their next turn, and takes the toughness out of them for the others to hit.
          const s: Status = { kind: 'suppress', turns: 2, value: suppressAmount(a.rating) };
          const [fp, hp] = under(t, s, () => [firepower(b, t), hpOf(t)]);
          const blunt = 1 - fp / Math.max(1e-9, firepower(b, t));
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
          consider({ action: a, target: { unit: t }, score: 1 + gain });
        }
        break;
      case 'mimic':
        for (const t of enemies) {
          if (trumpAffected(t) && mimicSource(t) && reach(a, t)) {
            consider({ action: a, target: { unit: t }, score: 3 + unitStats(t).maxRating * 0.4 });
          }
        }
        break;
      case 'vanish':
        consider({ action: a, target: {}, score: 4.5 });
        break;
      case 'breaker':
      case 'changer':
        consider({ action: a, target: {}, score: 9 });
        break;
    }
  }
  plans.sort((p, q) => q.score - p.score);
  let checked = 0;
  for (const p of plans) {
    const tp = p.target?.unit ?? (p.target?.x !== undefined ? { x: p.target.x, y: p.target.y! } : null);
    if (!tp || p.action!.target === 'self') return p;
    const at = approachFor(b, u, p.action!, tp);
    if (at && !(at.path && inPassing.has(p))) return p;
    if (++checked >= VALIDATE) break;
  }
  return null;
}

/** The squares where `u`'s side senses foes it can't see. */
function foesSensed(b: Battle, u: Unit): Blip[] {
  if (u.team === NEUTRAL) return [];
  return blips(b, u.team).filter((s) => s.ids.some((id) => {
    const o = unitById(b, id);
    return !!o && goesAfter(b, u, o) && !emptyVehicle(b, o);
  }));
}

const middleOf = (s: Blip): P => ({ x: s.x + Math.floor(s.size / 2), y: s.y + Math.floor(s.size / 2) });

/**
 * Where the unit should head when it has nothing to do in range, whether an enemy is actually there, and whether
 * that's an aircraft up in the air, which can be shot over the rooftops.
 */
function goalFor(b: Battle, u: Unit): (P & { visible?: boolean; aloft?: boolean; target?: Unit }) | null {
  const enemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, u.team, o) && !emptyVehicle(b, o));
  if (enemies.length) {
    // At a turf war, once the heroes are close it's them the crews go for.
    const close = heroesClose(b, u) ? enemies.filter((o) => o.team !== u.team) : enemies;
    const t = close.reduce((a, c) => (dist(u, c) / (1 + dangerOf(b, c)) < dist(u, a) / (1 + dangerOf(b, a)) ? c : a));
    return { x: t.x, y: t.y, visible: true, aloft: airborne(t), target: t };
  }
  // Roughly where a Thinker senses them.
  const sensed = foesSensed(b, u).map(middleOf);
  if (sensed.length) return sensed.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
  // Last known positions; once we're standing there and they're gone, forget them.
  const memory = b.lastSeen[u.team as Team];
  for (const [id, s] of memory) if (dist(u, s) <= 12) memory.delete(id);
  const seen = [...memory.entries()].filter(([id]) => !emptyVehicle(b, unitById(b, id))).map(([, s]) => s);
  if (seen.length) return seen.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
  // Nobody in sight: head toward where the enemy came from.
  const others = alive(b).filter((o) => goesAfter(b, u, o) && !emptyVehicle(b, o));
  if (!others.length) return null;
  return {
    x: others.reduce((s, o) => s + o.x, 0) / others.length,
    y: others.reduce((s, o) => s + o.y, 0) / others.length,
  };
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

/** Turns in a row anyone holds back out of reach before going in anyway, so two careful sides don't wait forever. */
const PATIENCE = 2;
/** How many turns in a row each unit has held back. */
const holding = new WeakMap<Unit, number>();

/**
 * Head toward the goal along a real route (around buildings, through doors,
 * possibly over several turns), stopping early once in range with a clear shot,
 * or short of where a foe could strike first.
 */
function advance(b: Battle, u: Unit): BattleEvent[] {
  if (u.moveLeft < 1) return [];
  const goal = goalFor(b, u);
  if (!goal) return [];
  const g = { x: Math.round(goal.x), y: Math.round(goal.y) };
  const d = dist(u, g);
  const a = bestAttack(b, u);
  // Searching for someone out of sight means going to look, not stopping at weapon range.
  const range = a && goal.visible ? a.range : 1;
  const inPosition = (p: P) =>
    dist(p, g) <= range &&
    (a?.kind !== 'ranged' || lineOfFire(b.city, p, g, goal.aloft)) &&
    (!goal.target || awarenessAt(b, u, p, goal.target) === 'seen');
  if (inPosition(u)) return [];
  const prof = moveProfile(u);
  // Plan further than one turn so a wall between us and the goal doesn't trap us against it.
  const route = findPath(b.city, prof, u, g, Math.max(u.moveLeft * 4, d * 2 + 60), ADVANCE);
  if (!route) return [];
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
  // can still strike from next turn, wait there for it to come to us.
  const held = holding.get(u) ?? 0;
  holding.delete(u);
  if (goal.visible && held < PATIENCE) {
    const ms = menaces(b, u);
    if (riskAt(b, ms, cells[stop]) >= WARY) {
      const reach = strikeReach(b, u);
      for (let i = stop, step = Math.max(1, Math.floor(stop / 48)); i >= 0; i = i > 0 ? Math.max(0, i - step) : -1) {
        const c = cells[i];
        if (dist(c, g) > reach || (i && !free(c, true)) || riskAt(b, ms, c) >= WARY) continue;
        holding.set(u, held + 1);
        stop = i;
        break;
      }
    }
  }
  if (!stop) return [];
  const c = cells[stop];
  const r = stop === cells.length - 1 ? walked.result : walkPath(b.city, prof, walked.result, Infinity, (p) => p.x === c.x && p.y === c.y).result;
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
  /** The share of `u`'s health its hardest hit would take, expected. */
  hit: number;
}

/** Everyone in sight who could hurt `u` in their coming turn: not the stunned, nor anyone with other things on their mind. */
function menaces(b: Battle, u: Unit): Menace[] {
  const hp = Math.max(1, hpOf(u));
  const out: Menace[] = [];
  for (const e of alive(b)) {
    if (!goesAfter(b, e, u) || hasStatus(e, 'stun') || !visibleTo(b, u.team, e)) continue;
    let range = 0;
    let ranged = false;
    let hit = 0;
    // A vehicle strikes with whoever is riding in it, once they're out.
    for (const r of e.kind === 'vehicle' ? riders(b, e) : [e]) {
      for (const a of actionsFor(b, r)) {
        if (!isAttack(a)) continue;
        hit = Math.max(hit, expectedDamage(b, r, u, a) / hp);
        const reach = a.range + (a.radius ?? 0);
        if (reach > range) [range, ranged] = [reach, a.kind === 'ranged'];
      }
    }
    if (hit > 0) out.push({ foe: e, move: unitStats(e).move * (hasStatus(e, 'mire') ? 0.25 : 1), range, ranged, hit });
  }
  return out;
}

/**
 * Could `m` strike someone standing at `p`? Anyone who can get right up to them can; a shot needs a clear line from
 * where the shooter stands, or from somewhere it can step to: nobody can see round a building they can't get past.
 */
function canHit(b: Battle, m: Menace, p: P): boolean {
  const d = reachDist(p, m.foe);
  if (d > m.move + m.range) return false;
  if (!m.ranged || d <= m.move + 1) return true;
  if (d <= m.range && lineOfFire(b.city, m.foe, p)) return true;
  if (m.move < 1) return false;
  const ang = Math.atan2(p.y - m.foe.y, p.x - m.foe.x);
  for (const turn of [0, Math.PI / 2, -Math.PI / 2]) {
    const q = { x: Math.round(m.foe.x + Math.cos(ang + turn) * m.move), y: Math.round(m.foe.y + Math.sin(ang + turn) * m.move) };
    if (dist(q, p) <= m.range && lineOfFire(b.city, q, p)) return true;
  }
  return false;
}

/** The share of its health a unit standing at `p` could lose to `ms` (it can come to more than all of it). */
const riskAt = (b: Battle, ms: Menace[], p: P): number => ms.reduce((s, m) => (canHit(b, m, p) ? s + m.hit : s), 0);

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
  if (!ms.length) return [];
  const reach = strikeReach(b, u);
  const score = (p: P, moved: number) =>
    riskAt(b, ms, p) + (ms.some((m) => reachDist(p, m.foe) <= reach) ? 0 : ALOOF) + (hazardAt(b, p.x, p.y) ? 1 : 0) + 0.05 * moved;
  const stay = score(u, 0);
  if (stay < WARY) return [];
  const prof = moveProfile(u);
  const R = Math.floor(u.moveLeft);
  const f = prof.fly || R > FALLBACK_FLOOD ? null : flood(b.city, prof, u, R);
  const options: { p: P; s: number }[] = [];
  for (let k = 1; k <= RINGS; k++) {
    for (let i = 0; i < BEARINGS; i++) {
      // Round a square, since a step along the diagonal costs no more.
      const ang = (2 * Math.PI * i) / BEARINGS;
      const r = (R * k) / RINGS / Math.max(Math.abs(Math.cos(ang)), Math.abs(Math.sin(ang)));
      const p = { x: u.x + Math.round(Math.cos(ang) * r), y: u.y + Math.round(Math.sin(ang) * r) };
      if ((p.x === u.x && p.y === u.y) || standError(b, u, p.x, p.y)) continue;
      if (f && f.cost[(p.y - f.y0) * f.size + p.x - f.x0] < 0) continue;
      options.push({ p, s: score(p, k / RINGS) });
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
 * Carry out the best plan, if it's worth doing. Before moving, a feeble one can wait in case there's something better
 * further on; once `settled` (moved as far as it's going), anything that does some good beats standing about, even
 * chipping at a car the heroes are sitting in. Nobody bothers chipping at an empty one, though.
 */
function tryAct(b: Battle, u: Unit, settled = false): BattleEvent[] | null {
  const plan = planFor(b, u);
  const min = settled && !emptyVehicle(b, plan?.target?.unit) ? 0 : 1;
  if (!plan?.action || plan.score <= min) return null;
  try {
    return approachAndAct(b, u, plan.action, plan.target ?? {});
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

/** Yields each unit's events in turn so the UI can animate between steps. */
export function* aiTurn(b: Battle, team: Team): Generator<BattleEvent[]> {
  // Whoever can Analyze, Suppress or Empower goes first, so the others' hits land on the exposed and the weakened.
  const support = (u: Unit) => actionsFor(b, u).some((a) => a.kind === 'analyze' || a.kind === 'suppress' || a.kind === 'empower');
  const order = (u: Unit) => (u.kind === 'hero' ? 0 : u.kind === 'mook' ? 1 : u.kind === 'vehicle' ? 3 : 2) - (support(u) ? 4 : 0);
  const units = b.units.filter((u) => u.team === team && !u.down).sort((a, c) => order(a) - order(c));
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
