import * as S from '../core/scale';
import { findPath, lineOfFire, walkPath, type PathOpts } from './nav';
import {
  actionsFor, alive, analyzeBonus, approachFor, approachAndAct, dist, dodgeAt, driveToward, effectivePowers, empowerAmount, evasion, reachDist as gap, structureHit,
  hasStatus, hazardAt, hpOf, isFoe, moveBudget, moveProfile, moveUnit, onTheJob, reachDist, riders, standError, suppressAmount, trumpAffected, unitById,
  unitStats, visibleTo,
} from './rules';
import { NEUTRAL, type ActionDef, type Battle, type BattleEvent, type P, type Status, type Target, type Team, type Unit } from './types';

export interface Plan {
  action?: ActionDef;
  target?: Target;
  score: number;
}

/** How many of the best-scoring plans get checked against real paths and sight lines. */
const VALIDATE = 8;

function expectedDamage(u: Unit, t: Unit, a: ActionDef): number {
  // The closer in a shot is, the less chance there is of dodging it; and a moving vehicle is hard to hit.
  const frac = a.kind === 'ranged' ? gap(u, t) / a.range : 0.5;
  const dodge = Math.max(0, unitStats(t).dodge - 0.03 * unitStats(u).best.Thinker) * (a.kind === 'ranged' ? dodgeAt(frac) : 1);
  const evade = a.element === '天' ? 0 : evasion(t, a.kind, unitStats(u).best.Thinker, frac);
  const exposed = hasStatus(t, 'exposed');
  const hit = S.damageFor(a.rating) * (a.mult ?? 1) * (exposed ? 1 + exposed.value : 1) * (u.hidden ? 2 : 1);
  // Against a vehicle, what counts is what gets through to its structure.
  return structureHit(t, hit) * (1 - dodge) * (1 - evade);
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

export function planFor(b: Battle, u: Unit): Plan | null {
  if (u.acted) return null;
  const enemies = alive(b).filter((o) => isFoe(u, o) && visibleTo(b, u.team, o));
  const allies = alive(b).filter((o) => o.team === u.team);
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
  const followUp = (t: Unit, now: boolean): number => {
    let sum = 0;
    for (const o of allies) {
      let best = 0;
      strikes(o, now, (a, move) => {
        if (reachDist(o, t) - a.range <= move) best = Math.max(best, expectedDamage(o, t, a));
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
      for (const t of enemies) if (reachDist(o, t) - a.range <= move) best = Math.max(best, value(t, expectedDamage(o, t, a)));
    });
    return best;
  };
  const plans: Plan[] = [];
  const consider = (p: Plan) => {
    plans.push(p);
  };
  // Cheap optimistic test first; the best plans are checked properly below.
  const budget = moveBudget(b, u);
  const reach = (a: ActionDef, t: Unit) => reachDist(u, t) - a.range <= budget;

  for (const a of actionsFor(b, u)) {
    // Nobody gets out of a vehicle just to power up: they wait until there's something to hit.
    if (u.aboard && a.target === 'self') continue;
    switch (a.kind) {
      case 'melee':
      case 'ranged':
        for (const t of enemies) {
          if (reach(a, t)) consider({ action: a, target: { unit: t }, score: value(t, expectedDamage(u, t, a)) * worth(b, t) });
        }
        break;
      case 'aoe':
        for (const c of enemies) {
          if (!reach(a, c)) continue;
          let score = 0;
          for (const o of alive(b)) {
            if (o === u || reachDist(c, o) > (a.radius ?? 1)) continue;
            const exp = expectedDamage(u, o, a);
            const v = value(o, exp) * worth(b, o);
            // Friendly fire is acceptable only when the payoff is much larger. Heroes count bystanders as their own;
            // villains don't care either way.
            const ours = o.team === u.team || (o.team === NEUTRAL && u.team === 0);
            score += ours ? -2 * v - (exp >= hpOf(o) ? 12 : 0) : o.team === NEUTRAL ? 0 : v;
          }
          consider({ action: a, target: { x: c.x, y: c.y }, score });
        }
        break;
      case 'summon':
        consider({ action: a, target: {}, score: 7 });
        break;
      case 'turret':
        consider({ action: a, target: {}, score: enemies.length ? 5.5 : 2 });
        break;
      case 'analyze':
        for (const t of enemies) {
          if (t.kind === 'vehicle' || !reach(a, t)) continue;
          // Worth what it adds to everyone else's hits on them while it lasts, and a little for what it tells us.
          const was = hasStatus(t, 'exposed')?.value ?? 0;
          const score = sharper(t, (1 + Math.max(was, analyzeBonus(a.rating))) / (1 + was)) + (t.analyzed ? 0 : 1);
          if (score > 0) consider({ action: a, target: { unit: t }, score });
        }
        break;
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
          if (trumpAffected(t) && effectivePowers(t).some((p) => p.cls !== 'Trump' && !p.mundane && !p.gear) && reach(a, t)) {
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
    if (approachFor(b, u, p.action!, tp)) return p;
    if (++checked >= VALIDATE) break;
  }
  return null;
}

/** Where the unit should head when it has nothing to do in range, and whether an enemy is actually there. */
function goalFor(b: Battle, u: Unit): (P & { visible?: boolean }) | null {
  const enemies = alive(b).filter((o) => isFoe(u, o) && visibleTo(b, u.team, o));
  if (enemies.length) {
    const t = enemies.reduce((a, c) => (dist(u, c) / (1 + dangerOf(b, c)) < dist(u, a) / (1 + dangerOf(b, a)) ? c : a));
    return { x: t.x, y: t.y, visible: true };
  }
  // Last known positions; once we're standing there and they're gone, forget them.
  const memory = b.lastSeen[u.team as Team];
  for (const [id, s] of memory) if (dist(u, s) <= 12) memory.delete(id);
  const seen = [...memory.values()];
  if (seen.length) return seen.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
  // Nobody in sight: head toward where the enemy came from.
  const others = alive(b).filter((o) => isFoe(u, o));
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
  const attacks = actionsFor(b, u).filter((a) => a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe');
  return attacks.length ? attacks.reduce((x, y) => (y.range > x.range ? y : x)) : null;
}

/**
 * Head toward the goal along a real route (around buildings, through doors,
 * possibly over several turns), stopping early once in range with a clear shot.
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
  const inPosition = (p: P) => dist(p, g) <= range && (a?.kind !== 'ranged' || lineOfFire(b.city, p, g));
  if (inPosition(u)) return [];
  const prof = moveProfile(u);
  // Plan further than one turn so a wall between us and the goal doesn't trap us against it.
  const route = findPath(b.city, prof, u, g, Math.max(u.moveLeft * 4, d * 2 + 60), ADVANCE);
  if (!route) return [];
  const walked = walkPath(b.city, prof, route, u.moveLeft, inPosition);
  // Back up along the walk until there's somewhere free to stand, out of the fire if we can help it.
  for (const careful of [true, false]) {
    for (let i = walked.cells.length - 1; i > 0; i--) {
      const c = walked.cells[i];
      if (standError(b, u, c.x, c.y) || (careful && hazardAt(b, c.x, c.y))) continue;
      const r = i === walked.cells.length - 1 ? walked.result : walkPath(b.city, prof, walked.result, Infinity, (p) => p.x === c.x && p.y === c.y).result;
      return moveUnit(b, u, c, r);
    }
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

/**
 * Drive whoever is aboard toward the fight, to stop where the longest reach among them will tell once they're out;
 * or with nobody to go after, pull up.
 */
function drive(b: Battle, v: Unit): BattleEvent[] {
  const attacks = riders(b, v).map((r) => bestAttack(b, r)).filter((a): a is ActionDef => !!a);
  if (!attacks.length) return [];
  const goal = goalFor(b, v);
  const reach = goal?.visible ? attacks.reduce((x, y) => (y.range > x.range ? y : x)).range : 1;
  return driveToward(b, v, goal ? { x: Math.round(goal.x), y: Math.round(goal.y) } : { x: v.x, y: v.y }, reach);
}

/** Until they notice the heroes, villains get on with the job: if it's a vehicle they're after, they keep at it. */
function workTheJob(b: Battle, u: Unit): BattleEvent[] {
  const prize = b.scene?.prize ? unitById(b, b.scene.prize) : undefined;
  if (!prize || prize.down || u.aboard) return [];
  const options = actionsFor(b, u).filter((a) => (a.kind === 'melee' || a.kind === 'ranged') && approachFor(b, u, a, prize));
  if (!options.length) return [];
  const a = options.reduce((x, y) => (S.damageFor(y.rating) * (y.mult ?? 1) > S.damageFor(x.rating) * (x.mult ?? 1) ? y : x));
  try {
    return approachAndAct(b, u, a, { unit: prize });
  } catch {
    return [];
  }
}

/** One unit's whole turn: act if worthwhile, otherwise advance and look again. */
export function runUnit(b: Battle, u: Unit): BattleEvent[] {
  if (u.down || b.winner !== null) return [];
  // Until they notice the heroes, villains caught in the act carry on with the job.
  if (onTheJob(b, u)) return workTheJob(b, u);
  if (u.kind === 'vehicle') return drive(b, u);
  const acted = tryAct(b, u);
  if (acted) return acted;
  // Riders stay aboard until there's something to do within reach of wherever they've been taken.
  if (u.aboard) return [];
  const moved = advance(b, u);
  return [...moved, ...(tryAct(b, u, true) ?? [])];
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
