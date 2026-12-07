import * as S from '../core/scale';
import { findPath, lineOfFire, walkPath } from './nav';
import { dist, type Battle } from './battle';
import type { ActionDef, BattleEvent, P, Target, Team } from './types';
import type { Unit } from './unit';

export interface Plan {
  action?: ActionDef;
  target?: Target;
  score: number;
}

/** How many of the best-scoring plans get checked against real paths and sight lines. */
const VALIDATE = 8;

function expectedDamage(u: Unit, t: Unit, a: ActionDef): number {
  const dodge = Math.max(0, t.stats.dodge - 0.03 * u.stats.best.Thinker);
  const exposed = t.status('exposed');
  return S.damageFor(a.rating) * (a.mult ?? 1) * (1 - dodge) * (exposed ? 1 + exposed.value : 1) * (u.hidden ? 2 : 1);
}

/** How much the AI wants to deal `exp` damage to `t`. */
function hitValue(t: Unit, exp: number): number {
  const hp = Math.max(1, t.hp);
  const frac = Math.min(1, exp / hp);
  const kill = exp >= hp ? 4 : 0;
  const threat = t.stats.maxRating * 0.15;
  const fodder = t.kind === 'minion' || t.kind === 'turret' ? 0.6 : 1;
  return (frac * 10 + kill + threat) * fodder;
}

export function planFor(b: Battle, u: Unit): Plan | null {
  if (u.acted) return null;
  const enemies = b.alive().filter((o) => o.team !== u.team && b.visibleTo(u.team, o));
  const allies = b.alive().filter((o) => o.team === u.team);
  const plans: Plan[] = [];
  const consider = (p: Plan) => {
    plans.push(p);
  };
  // Cheap optimistic test first; the best plans are checked properly below.
  const reach = (a: ActionDef, t: P) => dist(u, t) - a.range <= u.moveLeft;

  for (const a of b.actionsFor(u)) {
    switch (a.kind) {
      case 'melee':
      case 'ranged':
        for (const t of enemies) {
          if (reach(a, t)) consider({ action: a, target: { unit: t }, score: hitValue(t, expectedDamage(u, t, a)) });
        }
        break;
      case 'aoe':
        for (const c of enemies) {
          if (!reach(a, c)) continue;
          let score = 0;
          for (const o of b.alive()) {
            if (o === u || S.cheb(o.x, o.y, c.x, c.y) > (a.radius ?? 1)) continue;
            const exp = expectedDamage(u, o, a);
            const v = hitValue(o, exp);
            // Friendly fire is acceptable only when the payoff is much larger.
            score += o.team === u.team ? -2 * v - (exp >= o.hp ? 12 : 0) : v;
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
          if (!t.analyzed && reach(a, t)) consider({ action: a, target: { unit: t }, score: 2.5 + t.stats.maxRating * 0.25 });
        }
        break;
      case 'suppress':
        for (const t of enemies) {
          if (!t.status('suppress') && reach(a, t)) consider({ action: a, target: { unit: t }, score: t.stats.maxRating * 0.9 });
        }
        break;
      case 'empower':
        for (const t of allies) {
          if (!t.status('empower') && reach(a, t)) consider({ action: a, target: { unit: t }, score: 2 + t.stats.maxRating * 0.3 });
        }
        break;
      case 'mimic':
        for (const t of enemies) {
          if (reach(a, t)) consider({ action: a, target: { unit: t }, score: 3 + t.stats.maxRating * 0.4 });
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
    if (b.approachFor(u, p.action!, tp)) return p;
    if (++checked >= VALIDATE) break;
  }
  return null;
}

/** Where the unit should head when it has nothing to do in range, and whether an enemy is actually there. */
function goalFor(b: Battle, u: Unit): (P & { visible?: boolean }) | null {
  const enemies = b.alive().filter((o) => o.team !== u.team && b.visibleTo(u.team, o));
  if (enemies.length) {
    const t = enemies.reduce((a, c) => (dist(u, c) / (1 + c.stats.maxRating) < dist(u, a) / (1 + a.stats.maxRating) ? c : a));
    return { x: t.x, y: t.y, visible: true };
  }
  // Last known positions; once we're standing there and they're gone, forget them.
  const memory = b.lastSeen[u.team];
  for (const [id, s] of memory) if (dist(u, s) <= 12) memory.delete(id);
  const seen = [...memory.values()];
  if (seen.length) return seen.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
  // Nobody in sight: head toward where the enemy came from.
  const others = b.alive().filter((o) => o.team !== u.team);
  if (!others.length) return null;
  return {
    x: others.reduce((s, o) => s + o.x, 0) / others.length,
    y: others.reduce((s, o) => s + o.y, 0) / others.length,
  };
}

function bestAttack(b: Battle, u: Unit): ActionDef | null {
  const attacks = b.actionsFor(u).filter((a) => a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe');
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
  const prof = u.moveProfile;
  // Plan further than one turn so a wall between us and the goal doesn't trap us against it.
  const route = findPath(b.city, prof, u, g, Math.max(u.moveLeft * 4, d * 2 + 60), { partial: true, nodeLimit: 25_000 });
  if (!route) return [];
  const walked = walkPath(b.city, prof, route, u.moveLeft, inPosition);
  // Back up along the walk until there's somewhere free to stand, out of the fire if we can help it.
  for (const careful of [true, false]) {
    for (let i = walked.cells.length - 1; i > 0; i--) {
      const c = walked.cells[i];
      if (b.standError(u, c.x, c.y) || (careful && b.hazardAt(c.x, c.y))) continue;
      const r = i === walked.cells.length - 1 ? walked.result : walkPath(b.city, prof, walked.result, Infinity, (p) => p.x === c.x && p.y === c.y).result;
      return b.moveUnit(u, c, r);
    }
  }
  return [];
}

function tryAct(b: Battle, u: Unit): BattleEvent[] | null {
  const plan = planFor(b, u);
  if (!plan?.action || plan.score <= 1) return null;
  try {
    return b.approachAndAct(u, plan.action, plan.target ?? {});
  } catch {
    return null; // plan went stale (e.g. target knocked away)
  }
}

/** One unit's whole turn: act if worthwhile, otherwise advance and look again. */
export function runUnit(b: Battle, u: Unit): BattleEvent[] {
  if (u.down || b.winner !== null) return [];
  const acted = tryAct(b, u);
  if (acted) return acted;
  const moved = advance(b, u);
  return [...moved, ...(tryAct(b, u) ?? [])];
}

/** Yields each unit's events in turn so the UI can animate between steps. */
export function* aiTurn(b: Battle, team: Team): Generator<BattleEvent[]> {
  const order = (u: Unit) => (u.kind === 'hero' ? 0 : u.kind === 'mook' ? 1 : 2);
  const units = b.units.filter((u) => u.team === team && !u.down).sort((a, c) => order(a) - order(c));
  for (const u of units) {
    if (b.winner !== null) return;
    const ev = runUnit(b, u);
    if (ev.length) yield ev;
  }
}
