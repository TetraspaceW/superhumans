import { readFileSync } from 'fs';
import * as S from '../src/core/scale';
import type { Power } from '../src/core/powers';
import { FIELD_OF } from '../src/battle/fields';
import {
  concealing, findPath, flood, lineOfFire, walkPath, type PathOpts,
} from '../src/battle/nav';
import {
  BLIND_MISS, actionsFor, airborne, alive, analyzeBonus, approachAndAct, approachFor,
  awarenessAt, awarenessOf, blips, dist, doAction, dodgeAt, empowerAmount, evasion,
  goesAfter, hasStatus, hazardAt, hpOf, inGlare, isAlly,
  mimicSource, moveBudget, moveProfile, moveUnit, reachDist, riders,
  standError, structureHit, suppressAmount, trumpAffected, turretSpotError,
  unitStats, visibleTo, type Approach,
} from '../src/battle/rules';
import {
  NEUTRAL, type ActionDef, type Battle, type BattleEvent, type P, type Target, type Team, type Unit,
} from '../src/battle/types';

export const MODEL_ID = 'typesafe/jev-1.14';
const DECISIONS_URL = 'https://openrouter.ai/api/v1/decisions';
const ENV_URL = new URL('../.env', import.meta.url);

let cachedApiKey: string | null = null;
function getApiKey(): string {
  if (cachedApiKey) return cachedApiKey;
  if (process.env.OPENROUTER_API_KEY) {
    cachedApiKey = process.env.OPENROUTER_API_KEY;
    return cachedApiKey;
  }
  const txt = readFileSync(ENV_URL, 'utf8');
  for (const line of txt.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    if (trimmed.slice(0, eq).trim() === 'OPENROUTER_API_KEY') {
      let v = trimmed.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      cachedApiKey = v;
      return v;
    }
  }
  throw new Error('OPENROUTER_API_KEY not found in .env');
}

export interface DecisionTrace {
  turn: number;
  kind: 'unit_order' | 'unit_action' | 'late_action' | 'post_regroup';
  unit: string;
  optionsCount: number;
  chosenKey: string;
  chosenLabel: string;
  prob: number;
  confidence: number;
  regroup?: string;
  regroupProb?: number;
  valid: boolean;
  latencyMs: number;
  error?: string;
}

export interface LlmStats {
  requestedModel: string;
  resolvedModels: Set<string>;
  calls: number;
  validCalls: number;
  invalidCalls: number;
  fallbackExecutions: number;
  skippedTrivialSteps: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  latenciesMs: number[];
  traces: DecisionTrace[];
}

export function createLlmStats(): LlmStats {
  return {
    requestedModel: MODEL_ID,
    resolvedModels: new Set(),
    calls: 0,
    validCalls: 0,
    invalidCalls: 0,
    fallbackExecutions: 0,
    skippedTrivialSteps: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    latenciesMs: [],
    traces: [],
  };
}

interface JevChoiceAnswer {
  type: 'choice';
  choice?: string;
  probabilities?: Record<string, number>;
  confidence?: number;
}

interface JevResponse {
  model?: string;
  answers?: Record<string, JevChoiceAnswer>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    prompt_tokens?: number;
    completion_tokens?: number;
    cost?: number;
  };
}

async function callJev(
  state: string,
  questions: Record<string, { type: 'choice'; instructions: string; criteria: Record<string, string> }>,
  stats: LlmStats,
): Promise<{ ok: boolean; answers?: Record<string, JevChoiceAnswer>; latencyMs: number; error?: string }> {
  const apiKey = getApiKey();
  const body = JSON.stringify({ model: MODEL_ID, state, questions });
  let lastErr = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const t0 = Date.now();
    try {
      const res = await fetch(DECISIONS_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body,
      });
      const dt = Date.now() - t0;
      if (res.status === 429 || res.status >= 500) {
        lastErr = `HTTP ${res.status}`;
        await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
        continue;
      }
      stats.calls++;
      stats.latenciesMs.push(dt);
      const raw = await res.text();
      if (!res.ok) {
        stats.invalidCalls++;
        return { ok: false, latencyMs: dt, error: `HTTP ${res.status}: ${raw.slice(0, 200)}` };
      }
      const parsed = JSON.parse(raw) as JevResponse;
      if (parsed.model) stats.resolvedModels.add(parsed.model);
      if (parsed.usage) {
        stats.inputTokens += parsed.usage.input_tokens ?? parsed.usage.prompt_tokens ?? 0;
        stats.outputTokens += parsed.usage.output_tokens ?? parsed.usage.completion_tokens ?? 0;
        stats.costUsd += parsed.usage.cost ?? 0;
      }
      if (!parsed.answers) {
        stats.invalidCalls++;
        return { ok: false, latencyMs: dt, error: 'Missing answers field' };
      }
      // Validate every question returned a valid option key from its criteria
      let allValid = true;
      for (const [qk, qdef] of Object.entries(questions)) {
        const ans = parsed.answers[qk];
        if (!ans || typeof ans.choice !== 'string' || !(ans.choice in qdef.criteria)) {
          allValid = false;
          lastErr = `Invalid choice for ${qk}: ${String(ans?.choice)}`;
          break;
        }
      }
      if (allValid) {
        stats.validCalls++;
        return { ok: true, answers: parsed.answers, latencyMs: dt };
      } else {
        stats.invalidCalls++;
        return { ok: false, answers: parsed.answers, latencyMs: dt, error: lastErr };
      }
    } catch (err: any) {
      lastErr = err?.message ?? String(err);
      await new Promise((r) => setTimeout(r, 350 * Math.pow(2, attempt)));
    }
  }
  stats.calls++;
  stats.invalidCalls++;
  return { ok: false, latencyMs: 0, error: lastErr || 'Unknown fetch error' };
}

// ------------------------------------------------------------------ Fog-of-war-legal helpers

const isAttack = (a: ActionDef): boolean => a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe';
const emptyVehicle = (b: Battle, t?: Unit): boolean => t?.kind === 'vehicle' && !riders(b, t).length;

/** Powers of `t` that `viewerTeam` legally knows (own team: all; enemy: analyzed or seen in action). */
function legallyKnownPowers(t: Unit, viewerTeam: Team): Power[] {
  if (t.team === viewerTeam) return t.powers;
  if (t.analyzed) return t.powers;
  const out = t.powers.filter((p) => t.known.has(p.id));
  if (t.mimic && t.known.has(t.mimic.id)) out.push(t.mimic);
  return out;
}

/** Estimate an enemy's durability, maxHP, dodge, move, and max attack reach using ONLY legally known powers. */
function legalEnemyProfile(t: Unit, viewerTeam: Team): {
  knownPowers: Power[];
  knownComplete: boolean;
  estDur: number;
  estMaxHp: number;
  estHp: number;
  estDodge: number;
  estMove: number;
  estMaxRange: number;
  estMaxDmg: number;
  estRanged: boolean;
} {
  const knownPowers = legallyKnownPowers(t, viewerTeam);
  const knownComplete = t.team === viewerTeam || t.analyzed || t.kind === 'mook' || t.kind === 'turret' || t.kind === 'vehicle';
  let delta = 0;
  for (const s of t.statuses) {
    if (s.kind === 'empower') delta += s.value;
    else if (s.kind === 'suppress') delta -= s.value;
  }
  const eff: Power[] = [];
  for (const p of knownPowers) {
    const tp = !!(p.mundane || p.gear || p.builtBy);
    const r = tp ? p.rating : Math.min(10, p.rating + delta);
    if (r >= 1) eff.push(r === p.rating ? p : { ...p, rating: r });
    if ((p.cls === 'Breaker' && t.breaker) || (p.cls === 'Changer' && t.changed)) {
      for (const s of p.sub ?? []) {
        const sr = tp ? s.rating : Math.min(10, s.rating + delta);
        if (sr >= 1) eff.push(sr === s.rating ? s : { ...s, rating: sr });
      }
    }
  }
  let bestBrute = 0;
  let bestMover = 0;
  let bestThinker = 0;
  let maxRating = 0;
  let powered = 0;
  let leap = 0;
  let estMaxRange = 1;
  let estMaxDmg = t.kind === 'turret' ? 0 : S.damageFor(2);
  let estRanged = false;

  for (const p of eff) {
    if (p.rating > maxRating) maxRating = p.rating;
    if (p.cls === 'Brute') {
      bestBrute = Math.max(bestBrute, p.rating);
      estMaxDmg = Math.max(estMaxDmg, S.damageFor(p.rating));
    } else if (p.cls === 'Striker') {
      estMaxDmg = Math.max(estMaxDmg, S.damageFor(p.rating) * 1.3);
    } else if (p.cls === 'Blaster') {
      const rng = S.blastRange(p.rating);
      if (rng > estMaxRange) { estMaxRange = rng; estRanged = true; }
      estMaxDmg = Math.max(estMaxDmg, S.damageFor(p.rating) * 0.8);
    } else if (p.cls === 'Shaker') {
      const rng = S.shakeRange(p.rating) + S.shakeRadius(p.rating);
      if (rng > estMaxRange) { estMaxRange = rng; estRanged = false; }
      estMaxDmg = Math.max(estMaxDmg, S.damageFor(p.rating) * 0.6);
    } else if (p.cls === 'Mover') {
      bestMover = Math.max(bestMover, p.rating);
    } else if (p.cls === 'Thinker') {
      bestThinker = Math.max(bestThinker, p.rating);
    }
    if (!p.mundane) {
      powered = Math.max(powered, p.rating);
      if (p.cls === 'Brute') leap = Math.max(leap, p.rating);
    }
  }

  const para = t.kind === 'mook' ? 0 : powered;
  const estDur = t.kind === 'turret' ? Math.max(2, maxRating - 2) : Math.max(2, bestBrute, para - 3);
  const estMaxHp = S.hpFor(estDur);
  const estHp = Math.max(0, t.health * estMaxHp);
  const moveRating = Math.max(bestMover, leap - 2, para - 4, 0);
  const estMove = (t.kind === 'turret' ? 0 : S.moveRange(moveRating)) * (hasStatus(t, 'mire') ? 0.25 : 1);
  const estDodge = Math.max(0.06 * bestMover, 0.03 * bestThinker);
  return {
    knownPowers: eff,
    knownComplete,
    estDur,
    estMaxHp,
    estHp,
    estDodge,
    estMove,
    estMaxRange,
    estMaxDmg,
    estRanged,
  };
}

/** Legally estimate expected damage of `u` using `a` from position `from` against visible target `t`. */
function legalExpectedDamage(b: Battle, u: Unit, from: P, t: Unit, a: ActionDef): {
  expDmg: number;
  rawDmg: number;
  hitProb: number;
  blind: boolean;
  coverCount: number;
  estHp: number;
  estHpPctDmg: number;
  knownComplete: boolean;
} {
  const sa = unitStats(u);
  const prof = legalEnemyProfile(t, u.team as Team);
  const el = a.element;
  const frac = a.kind === 'ranged' ? Math.max(0.01, reachDist(from, t) / Math.max(1, a.range)) : 0.5;
  let dodge = Math.max(0, Math.min(0.6, prof.estDodge - 0.03 * sa.best.Thinker));
  if (a.kind === 'aoe') dodge *= 0.5;
  if (a.kind === 'ranged') dodge *= dodgeAt(frac);
  if (el === '天' || hasStatus(t, 'stun') || inGlare(b, t.x, t.y)) dodge = 0;
  const evade = el === '天' ? 0 : evasion(t, a.kind, sa.best.Thinker, frac);
  const aware = awarenessAt(b, u, from, t);
  const blind = !(el === '天' || a.kind === 'aoe' || aware === 'seen');
  const blindMiss = blind ? BLIND_MISS : 0;
  const hitProb = (1 - dodge) * (1 - evade) * (1 - blindMiss);

  const exposed = hasStatus(t, 'exposed');
  const critMult = 1 + 0.75 * sa.crit;
  const exaltMult = el === '天' ? 1 + 0.5 * (a.proc ?? 0) : 1;
  const rawBase = S.damageFor(a.rating) * (a.mult ?? 1) * (exposed ? 1 + exposed.value : 1) * (u.hidden ? 2 : 1);
  const coverCells = a.kind !== 'aoe' ? concealing(b.city, from, t, airborne(t)).length : 0;
  const rawDmg = structureHit(t, rawBase * critMult * exaltMult);
  const expDmg = rawDmg * hitProb;
  const estHp = Math.max(1, prof.estHp);
  return {
    expDmg,
    rawDmg,
    hitProb,
    blind,
    coverCount: coverCells,
    estHp,
    estHpPctDmg: Math.round((expDmg / estHp) * 100),
    knownComplete: prof.knownComplete,
  };
}

interface LegalMenace {
  foe: Unit;
  move: number;
  range: number;
  ranged: boolean;
  hitFrac: number;
  knownComplete: boolean;
}

/** Legally computed threats to `u` from visible enemies using only legally known powers. */
function legalMenaces(b: Battle, u: Unit): LegalMenace[] {
  const hp = Math.max(1, hpOf(u));
  // Own team's max power rating (100% fog-of-war legal prior for unanalyzed enemy heroes)
  const ownTeamScale = Math.max(
    2,
    ...b.units.filter((o) => o.team === u.team && o.kind === 'hero').map((o) => unitStats(o).maxRating),
  );
  const priorRange = S.blastRange(ownTeamScale);
  const priorMove = S.moveRange(Math.max(0, ownTeamScale - 3));
  const priorDmg = S.damageFor(ownTeamScale) * 0.7;

  const out: LegalMenace[] = [];
  for (const e of alive(b)) {
    if (!goesAfter(b, e, u) || hasStatus(e, 'stun') || !visibleTo(b, u.team, e) || emptyVehicle(b, e)) continue;
    const p = legalEnemyProfile(e, u.team as Team);
    if (e.kind === 'minion' && p.knownComplete && p.estMaxDmg <= 0) continue;
    if (!p.knownComplete && p.knownPowers.length === 0 && e.kind === 'hero') {
      // Unanalyzed enemy hero with no powers seen yet: conservatively treat as dangerous ranged/mobile threat at our battle scale
      out.push({
        foe: e,
        move: Math.max(p.estMove, priorMove),
        range: priorRange,
        ranged: true,
        hitFrac: Math.min(1.2, priorDmg / hp),
        knownComplete: false,
      });
    } else {
      out.push({
        foe: e,
        move: p.estMove,
        range: p.estMaxRange,
        ranged: p.estRanged,
        hitFrac: p.estMaxDmg / hp,
        knownComplete: p.knownComplete,
      });
    }
  }
  return out;
}

function canMenaceHit(b: Battle, m: LegalMenace, p: P): boolean {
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

function legalRiskAt(b: Battle, ms: LegalMenace[], p: P): { totalPct: number; count: number } {
  let sum = 0;
  let count = 0;
  for (const m of ms) {
    if (canMenaceHit(b, m, p)) {
      sum += m.hitFrac;
      count++;
    }
  }
  return { totalPct: Math.round(sum * 100), count };
}

function bestAttack(b: Battle, u: Unit): ActionDef | null {
  const attacks = actionsFor(b, u).filter(isAttack);
  return attacks.length ? attacks.reduce((x, y) => (y.range > x.range ? y : x)) : null;
}

function strikeReach(b: Battle, u: Unit): number {
  const a = bestAttack(b, u);
  return unitStats(u).move + (a ? a.range + (a.radius ?? 0) : 0);
}

// ------------------------------------------------------------------ Fog-of-war-legal navigation helpers

const ADVANCE_OPTS: PathOpts = { partial: true, nodeLimit: 25_000, exactNodes: 2_000 };
const BACK_OPTS: PathOpts = { nodeLimit: 15_000 };

/** Fog-of-war-legal movement goal: visible enemy > Thinker blip > lastSeen > battle center. */
function legalGoal(b: Battle, u: Unit): (P & { visible?: boolean; aloft?: boolean; target?: Unit; label: string }) | null {
  const team = u.team as Team;
  const enemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, team, o) && !emptyVehicle(b, o));
  if (enemies.length) {
    const t = enemies.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
    return { x: t.x, y: t.y, visible: true, aloft: airborne(t), target: t, label: t.name };
  }
  const sensed = blips(b, team);
  if (sensed.length) {
    const mids = sensed.map((s) => ({ x: s.x + Math.floor(s.size / 2), y: s.y + Math.floor(s.size / 2), people: s.people }));
    const m = mids.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
    return { x: m.x, y: m.y, label: `blip(${m.people})` };
  }
  const memory = b.lastSeen[team];
  for (const [id, s] of memory) if (dist(u, s) <= 12) memory.delete(id);
  const seen = [...memory.values()];
  if (seen.length) {
    const m = seen.reduce((a, c) => (dist(u, c) < dist(u, a) ? c : a));
    return { x: m.x, y: m.y, label: 'lastSeen' };
  }
  // Completely unseen: head toward battle center (public map center), or search past center if already near it.
  if (dist(u, b.center) > 15) {
    return { x: Math.round(b.center.x), y: Math.round(b.center.y), label: 'battleCenter' };
  }
  // Sweep along a deterministic offset around center if center is empty.
  const angle = ((b.turn * 1.7 + u.x * 0.13) % (Math.PI * 2));
  return {
    x: Math.round(b.center.x + Math.cos(angle) * 60),
    y: Math.round(b.center.y + Math.sin(angle) * 60),
    label: 'searchSector',
  };
}

interface MovePlan {
  to: P;
  route: any;
  cost: number;
  riskPct: number;
  riskCount: number;
  inHazard: boolean;
  distToGoal: number;
}

function computeAdvance(b: Battle, u: Unit, cautious: boolean): MovePlan | null {
  if (u.moveLeft < 1 || u.aboard) return null;
  const goal = legalGoal(b, u);
  if (!goal) return null;
  const g = { x: Math.round(goal.x), y: Math.round(goal.y) };
  const d = dist(u, g);
  const a = bestAttack(b, u);
  const range = a && goal.visible ? a.range : 1;
  const inPos = (p: P) =>
    dist(p, g) <= range &&
    (a?.kind !== 'ranged' || lineOfFire(b.city, p, g, goal.aloft)) &&
    (!goal.target || awarenessAt(b, u, p, goal.target) === 'seen');
  if (inPos(u)) return null;
  const prof = moveProfile(u);
  const route = findPath(b.city, prof, u, g, Math.max(u.moveLeft * 4, d * 2 + 60), ADVANCE_OPTS);
  if (!route) return null;
  const walked = walkPath(b.city, prof, route, u.moveLeft, inPos);
  const cells = walked.cells;
  const free = (c: P, careful: boolean) => !standError(b, u, c.x, c.y) && !(careful && hazardAt(b, c.x, c.y));
  let stop = 0;
  for (const careful of [true, false]) {
    for (let i = cells.length - 1; i > 0 && !stop; i--) if (free(cells[i], careful)) stop = i;
    if (stop) break;
  }
  const ms = legalMenaces(b, u);
  if (cautious && goal.visible && stop > 0) {
    const reach = strikeReach(b, u);
    const endRisk = legalRiskAt(b, ms, cells[stop]);
    if (endRisk.totalPct >= 15) {
      let found = -1;
      for (let i = stop, step = Math.max(1, Math.floor(stop / 48)); i >= 0; i = i > 0 ? Math.max(0, i - step) : -1) {
        const c = cells[i];
        if (dist(c, g) > reach || (i && !free(c, true))) continue;
        if (legalRiskAt(b, ms, c).totalPct < 15) {
          found = i;
          break;
        }
      }
      if (found > 0) stop = found;
      else return null; // No cautious spot distinct from holding/advancing
    } else {
      return null; // Normal advance is already safe
    }
  }
  if (!stop) return null;
  const c = cells[stop];
  const r = stop === cells.length - 1
    ? walked.result
    : walkPath(b.city, prof, walked.result, Infinity, (p) => p.x === c.x && p.y === c.y).result;
  const rk = legalRiskAt(b, ms, c);
  return {
    to: c,
    route: r,
    cost: Math.round(r.cost),
    riskPct: rk.totalPct,
    riskCount: rk.count,
    inHazard: hazardAt(b, c.x, c.y),
    distToGoal: dist(c, g),
  };
}

function computeRetreatCover(b: Battle, u: Unit): MovePlan | null {
  if (u.moveLeft < 1 || u.aboard || u.down) return null;
  const ms = legalMenaces(b, u);
  const inHazNow = hazardAt(b, u.x, u.y);
  if (!ms.length && !inHazNow) return null;
  const reach = strikeReach(b, u);
  const score = (p: P, fracMoved: number) => {
    const rk = legalRiskAt(b, ms, p).totalPct / 100;
    const aloof = ms.length && !ms.some((m) => reachDist(p, m.foe) <= reach) ? 0.3 : 0;
    const haz = hazardAt(b, p.x, p.y) ? 1.2 : 0;
    return rk + aloof + haz + 0.05 * fracMoved;
  };
  const stay = score(u, 0);
  if (stay < 0.15 && !inHazNow) return null;
  const prof = moveProfile(u);
  const R = Math.floor(u.moveLeft);
  const f = prof.fly || R > 150 ? null : flood(b.city, prof, u, R);
  const options: { p: P; s: number }[] = [];
  const BEARINGS = 16;
  const RINGS = 3;
  for (let k = 1; k <= RINGS; k++) {
    for (let i = 0; i < BEARINGS; i++) {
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
    const route = findPath(b.city, prof, u, o.p, u.moveLeft, BACK_OPTS);
    if (route) {
      const rk = legalRiskAt(b, ms, o.p);
      const nearestD = ms.length ? Math.min(...ms.map((m) => reachDist(o.p, m.foe))) : 0;
      return {
        to: o.p,
        route,
        cost: Math.round(route.cost),
        riskPct: rk.totalPct,
        riskCount: rk.count,
        inHazard: hazardAt(b, o.p.x, o.p.y),
        distToGoal: nearestD,
      };
    }
  }
  return null;
}

function bestTurretSpot(b: Battle, u: Unit, a: ActionDef, enemies: Unit[]): { spot: P; lofCount: number; inHazard: boolean } | null {
  const tRange = S.blastRange(Math.max(1, a.rating - 1));
  const foe = enemies.length ? enemies.reduce((p, q) => (dist(u, q) < dist(u, p) ? q : p)) : null;
  let best: { spot: P; lofCount: number; inHazard: boolean; score: number } | null = null;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy) continue;
      const c = { x: u.x + dx, y: u.y + dy };
      if (turretSpotError(b, u, a.power!, c.x, c.y)) continue;
      let shots = 0;
      for (const e of enemies) {
        if (reachDist(c, e) <= tRange && lineOfFire(b.city, c, e, airborne(e))) shots++;
      }
      const haz = hazardAt(b, c.x, c.y);
      const d = (foe ? Math.hypot(c.x - foe.x, c.y - foe.y) : 0) + (haz ? 50 : 0) - shots * 100;
      if (!best || d < best.score) best = { spot: c, lofCount: shots, inHazard: haz, score: d };
    }
  }
  return best ? { spot: best.spot, lofCount: best.lofCount, inHazard: best.inHazard } : null;
}

// ------------------------------------------------------------------ Candidate Actions & State Formatting

const ELEM_SHORT: Record<string, string> = {
  '天': 'Heaven(no-miss,+50%proc)',
  '澤': 'Marsh(mire-75%mv)',
  '火': 'Fire(burn+50%DoT)',
  '雷': 'Thunder(stun)',
  '風': 'Wind(knockback)',
  '水': 'Water(drain30%heal)',
  '山': 'Mountain(40%shield)',
  '地': 'Earth(30%splash)',
};

function fmtStatuses(u: Unit): string {
  const parts: string[] = [];
  if (u.hidden) parts.push('hidden(2x-ambush)');
  if (u.breaker) parts.push('breaker-on');
  if (u.changed) parts.push('changed-on');
  for (const s of u.statuses) {
    if (s.kind === 'exposed') parts.push(`exposed+${Math.round(s.value * 100)}%(${s.turns}t)`);
    else if (s.kind === 'suppress') parts.push(`suppressed-${s.value}(${s.turns}t)`);
    else if (s.kind === 'empower') parts.push(`empowered+${s.value}(${s.turns}t)`);
    else if (s.kind === 'shield') parts.push(`shield:${Math.round(s.value)}`);
    else if (s.kind === 'burn') parts.push(`burn:${Math.round(s.value)}/t`);
    else parts.push(`${s.kind}(${s.turns}t)`);
  }
  return parts.length ? parts.join(',') : 'none';
}

function fmtPowers(ps: Power[]): string {
  if (!ps.length) return 'unknown';
  return ps.map((p) => {
    const v = p.cls === 'Trump' && p.variant ? `:${p.variant}` : '';
    return `${p.cls}${v}-${p.rating}(${p.element})`;
  }).join(',');
}

interface CandidateOption {
  key: string;
  label: string;
  desc: string;
  kind: 'action' | 'move' | 'pass';
  action?: ActionDef;
  target?: Target;
  approach?: Approach | null;
  movePlan?: MovePlan;
  priorityHint: number; // only used to deduplicate / cap >16 options without losing tactical diversity
}

function buildStateSummary(
  b: Battle,
  team: Team,
  activeUnit: Unit | null,
  enemies: Unit[],
  enemyTag: Map<string, string>,
  allies: Unit[],
  allyTag: Map<string, string>,
): string {
  const lines: string[] = [];
  lines.push(`Turn ${b.turn}. Superhumans tactical city battle (win by knocking down all enemy heroes/mooks).`);
  lines.push(`Rules: Exposed amplifies dmg; Suppressed reduces all power ratings & maxHP; Stun skips enemy action; Hidden gives 2x ambush dmg; Heard targets have 60% blind-miss on single-target non-Heaven attacks; Breaker/Changer transform unlocks stronger sub-powers; AoE leaves terrain hazards & can hit allies.`);

  if (activeUnit) {
    const st = unitStats(activeUnit);
    const ms = legalMenaces(b, activeUnit);
    const curRisk = legalRiskAt(b, ms, activeUnit);
    const haz = hazardAt(b, activeUnit.x, activeUnit.y) ? 'IN_HAZARD!' : 'safe-tile';
    lines.push(
      `ACTIVE ${allyTag.get(activeUnit.id) ?? 'U0'} ${activeUnit.name} (${activeUnit.kind}): HP ${Math.round(hpOf(activeUnit))}/${st.maxHp} (${Math.round(activeUnit.health * 100)}%), mv ${Math.round(activeUnit.moveLeft)}/${st.move}m${moveProfile(activeUnit).fly ? ' FLY' : ''}, pos(${activeUnit.x},${activeUnit.y}), ${haz}, riskNow=${curRisk.totalPct}% from ${curRisk.count} foes, status=[${fmtStatuses(activeUnit)}], powers=[${fmtPowers(activeUnit.powers)}].`,
    );
  }

  // Allies summary
  const allyLines: string[] = [];
  for (const a of allies) {
    if (a === activeUnit) continue;
    const tag = allyTag.get(a.id)!;
    const dStr = activeUnit ? ` d=${reachDist(activeUnit, a)}m` : '';
    const haz = hazardAt(b, a.x, a.y) ? ' IN_HAZARD' : '';
    allyLines.push(
      `${tag} ${a.name}(${a.kind}): HP ${Math.round(a.health * 100)}% (${Math.round(hpOf(a))}), ${a.acted ? 'acted' : 'unacted'}${dStr}${haz}, st=[${fmtStatuses(a)}], p=[${fmtPowers(a.powers)}]`,
    );
  }
  if (allyLines.length) lines.push(`ALLIES:\n  ${allyLines.join('\n  ')}`);

  // Visible enemies summary (strictly fog-of-war legal!)
  const foeLines: string[] = [];
  for (const e of enemies) {
    const tag = enemyTag.get(e.id)!;
    const prof = legalEnemyProfile(e, team);
    const dStr = activeUnit ? ` d=${reachDist(activeUnit, e)}m` : '';
    const aw = activeUnit ? awarenessOf(b, activeUnit, e) : 'seen';
    const hpStr = prof.knownComplete
      ? `${Math.round(e.health * 100)}% (HP~${Math.round(prof.estHp)})`
      : `${Math.round(e.health * 100)}% (unanalyzed, estHP>=${Math.round(prof.estHp)})`;
    const owner = e.ownerId ? ` owner=${enemyTag.get(e.ownerId) ?? 'foe'}` : '';
    const haz = hazardAt(b, e.x, e.y) ? ' IN_HAZARD' : '';
    foeLines.push(
      `${tag} ${e.name}(${e.kind}${owner}): HP ${hpStr},${dStr} aw=${aw}${haz}, st=[${fmtStatuses(e)}], knownP=[${fmtPowers(prof.knownPowers)}]`,
    );
  }
  lines.push(foeLines.length ? `VISIBLE ENEMIES:\n  ${foeLines.join('\n  ')}` : 'VISIBLE ENEMIES: none currently in sight.');

  // Unseen legal intel: Thinker blips & lastSeen
  const sensed = blips(b, team);
  if (sensed.length) {
    lines.push(`THINKER BLIPS (unseen foes): ${sensed.map((s, i) => `B${i}(~${s.people} people near ${s.x + Math.floor(s.size / 2)},${s.y + Math.floor(s.size / 2)} box ${s.size}m)`).join('; ')}`);
  }
  const visIds = new Set(enemies.map((e) => e.id));
  const memEntries = [...b.lastSeen[team].entries()].filter(([id]) => !visIds.has(id));
  if (memEntries.length) {
    lines.push(`LAST SEEN (not currently visible): ${memEntries.map(([, s]) => `(${s.x},${s.y} t${s.turn})`).join(', ')}`);
  }

  // Nearby active terrain fields
  const refP = activeUnit ?? allies[0] ?? b.center;
  const nearFields = b.city.ground.filter((f) => dist(refP, f) <= f.r + 60);
  if (nearFields.length) {
    lines.push(`FIELDS: ${nearFields.map((f) => `${f.kind}(r=${f.r}m at ${f.x},${f.y})`).join(', ')}`);
  }

  return lines.join('\n');
}

/** Generate ally-safe & multi-target legal AoE candidate centers using ONLY visible enemies and allies. */
function buildAoeCenters(
  b: Battle,
  u: Unit,
  a: ActionDef,
  enemies: Unit[],
  allies: Unit[],
): { p: P; approach: Approach; hitEnemies: Unit[]; hitAllies: Unit[]; hitCivs: number }[] {
  const R = a.radius ?? 1;
  const budget = moveBudget(b, u);
  const rawPts: P[] = [];
  const seen = new Set<string>();
  const addPt = (x: number, y: number) => {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const k = `${rx},${ry}`;
    if (seen.has(k)) return;
    seen.add(k);
    rawPts.push({ x: rx, y: ry });
  };

  for (const e of enemies) {
    if (emptyVehicle(b, e)) continue;
    const d = reachDist(u, e);
    if (d - a.range - R > budget) continue;
    addPt(e.x, e.y);

    // Standoff edge-clip point (aim R meters short of e along u->e)
    if (d > R) {
      const dx = e.x - u.x;
      const dy = e.y - u.y;
      const maxC = Math.max(Math.abs(dx), Math.abs(dy)) || 1;
      addPt(e.x - (dx / maxC) * R, e.y - (dy / maxC) * R);
    }

    // Ally-avoiding offset if centering on e would clip an ally or self
    const nearAllies = allies.filter((al) => reachDist(e, al) <= R);
    for (const al of nearAllies) {
      const dx = e.x - al.x;
      const dy = e.y - al.y;
      if (dx === 0 && dy === 0) continue;
      const shift = R + 1 - Math.max(Math.abs(dx), Math.abs(dy));
      if (shift > 0 && shift <= R) {
        if (Math.abs(dx) >= Math.abs(dy)) addPt(e.x + Math.sign(dx) * shift, e.y);
        else addPt(e.x, e.y + Math.sign(dy) * shift);
      }
    }
  }

  // Pairwise midpoints of nearby visible enemies
  for (let i = 0; i < enemies.length; i++) {
    for (let j = i + 1; j < enemies.length; j++) {
      const e1 = enemies[i];
      const e2 = enemies[j];
      if (dist(e1, e2) <= 2 * R) {
        addPt((e1.x + e2.x) / 2, (e1.y + e2.y) / 2);
      }
    }
  }

  // Deduplicate by (hitEnemies, hitAllies), preferring lowest move cost
  const bySet = new Map<string, { p: P; approach: Approach; hitEnemies: Unit[]; hitAllies: Unit[]; hitCivs: number; cost: number }>();
  for (const p of rawPts) {
    if (dist(u, p) - a.range > budget) continue;
    const hitEnemies = enemies.filter((e) => !emptyVehicle(b, e) && reachDist(p, e) <= R);
    if (!hitEnemies.length) continue;
    const at = approachFor(b, u, a, p);
    if (!at) continue;
    const hitAllies = allies.filter((al) => {
      if (al === u) return false; // rules.ts skips caster `o === u`
      return reachDist(p, al) <= R;
    });
    const hitCivs = alive(b).filter((o) => o.team === NEUTRAL && reachDist(p, o) <= R).length;
    const cost = at.path?.cost ?? 0;
    const key = `${hitEnemies.map((e) => e.id).sort().join(',')}|${hitAllies.map((al) => al.id).sort().join(',')}`;
    const prev = bySet.get(key);
    if (!prev || cost < prev.cost) {
      bySet.set(key, { p, approach: at, hitEnemies, hitAllies, hitCivs, cost });
    }
  }
  return [...bySet.values()];
}

function buildUnitOptions(
  b: Battle,
  u: Unit,
  enemies: Unit[],
  enemyTag: Map<string, string>,
  allies: Unit[],
  allyTag: Map<string, string>,
): CandidateOption[] {
  const team = u.team as Team;
  const budget = moveBudget(b, u);
  const ms = legalMenaces(b, u);
  const opts: CandidateOption[] = [];
  let seq = 0;
  const nextKey = () => `A${seq++}`;

  const actions = actionsFor(b, u);
  const hasRealMelee = actions.some((a) => a.kind === 'melee' && a.id !== 'melee:punch');

  if (!u.acted) {
    for (const a of actions) {
      if (a.id === 'melee:punch' && hasRealMelee) continue; // strictly dominated

      switch (a.kind) {
        case 'melee':
        case 'ranged': {
          for (const t of enemies) {
            if (emptyVehicle(b, t) || reachDist(u, t) - a.range > budget) continue;
            const at = approachFor(b, u, a, t);
            if (!at) continue;
            const cost = Math.round(at.path?.cost ?? 0);
            const remMove = Math.max(0, Math.round(u.moveLeft - cost));
            const dmg = legalExpectedDamage(b, u, at, t, a);
            const rk = legalRiskAt(b, ms, at);
            const haz = hazardAt(b, at.x, at.y) ? ' HAZARD_SPOT!' : '';
            const elNote = a.element && (a.proc ?? 0) > 0 ? ` ${Math.round((a.proc ?? 0) * 100)}% ${ELEM_SHORT[a.element]}` : '';
            const killTag = dmg.estHpPctDmg >= 100 ? ' LIKELY_KILL!' : dmg.rawDmg >= dmg.estHp ? ' CAN_KILL' : '';
            const blindTag = dmg.blind ? ' BLIND(60%miss)' : '';
            const covTag = dmg.coverCount > 0 ? ` thru-${dmg.coverCount}cover` : '';
            const tag = enemyTag.get(t.id)!;
            opts.push({
              key: nextKey(),
              label: `${a.label} -> ${tag}(${t.name})`,
              desc: `${a.kind.toUpperCase()} ${a.label} on ${tag} ${t.name} (${Math.round(t.health * 100)}%HP): expDmg~${Math.round(dmg.expDmg)} (~${dmg.estHpPctDmg}% of ${dmg.knownComplete ? '' : 'est '}HP${killTag}), hit=${Math.round(dmg.hitProb * 100)}%${blindTag}${covTag}${elNote}; mv=${cost}m(left=${remMove}m), spotRisk=${rk.totalPct}%${haz}`,
              kind: 'action',
              action: a,
              target: { unit: t },
              approach: at,
              priorityHint: dmg.estHpPctDmg + (dmg.estHpPctDmg >= 100 ? 100 : 0) - (t.kind === 'minion' ? 20 : 0),
            });
          }
          break;
        }

        case 'aoe': {
          const centers = buildAoeCenters(b, u, a, enemies, allies);
          const fieldKind = a.element ? FIELD_OF[a.element] : 'area';
          for (const c of centers) {
            const cost = Math.round(c.approach.path?.cost ?? 0);
            const remMove = Math.max(0, Math.round(u.moveLeft - cost));
            const rk = legalRiskAt(b, ms, c.approach);
            const haz = hazardAt(b, c.approach.x, c.approach.y) ? ' HAZARD_SPOT!' : '';
            let totalDmg = 0;
            let heroHits = 0;
            const foeParts = c.hitEnemies.map((e) => {
              const dmg = legalExpectedDamage(b, u, c.approach, e, a);
              totalDmg += dmg.expDmg;
              if (e.kind === 'hero' || e.kind === 'mook') heroHits++;
              return `${enemyTag.get(e.id)}(${e.kind},dmg~${Math.round(dmg.expDmg)}/${dmg.estHpPctDmg}%HP${dmg.estHpPctDmg >= 100 ? ' KILL' : ''})`;
            });
            const allyNote = c.hitAllies.length
              ? ` FRIENDLY_FIRE(${c.hitAllies.map((al) => allyTag.get(al.id)).join(',')})!`
              : ' ally-safe';
            const elNote = a.element ? ` leaves ${fieldKind}` : '';
            opts.push({
              key: nextKey(),
              label: `${a.label} AoE(${c.p.x},${c.p.y}) hits ${c.hitEnemies.length}F/${c.hitAllies.length}A`,
              desc: `AOE ${a.label} (r=${a.radius}m, totalExpDmg~${Math.round(totalDmg)}) at (${c.p.x},${c.p.y}): hits ${c.hitEnemies.length} foes [${foeParts.join(', ')}],${allyNote}${elNote}; mv=${cost}m(left=${remMove}m), spotRisk=${rk.totalPct}%${haz}`,
              kind: 'action',
              action: a,
              target: { x: c.p.x, y: c.p.y },
              approach: c.approach,
              priorityHint: heroHits * 45 + c.hitEnemies.length * 15 + Math.min(80, totalDmg * 0.5) - c.hitAllies.length * 90,
            });
          }
          break;
        }

        case 'analyze': {
          const bonusPct = Math.round(analyzeBonus(a.rating) * 100);
          for (const t of enemies) {
            if (t.kind === 'vehicle' || reachDist(u, t) - a.range > budget) continue;
            const was = hasStatus(t, 'exposed')?.value ?? 0;
            if (t.analyzed && was >= analyzeBonus(a.rating)) continue;
            const at = approachFor(b, u, a, t);
            if (!at) continue;
            const unactedFollowups = allies.filter((al) => al !== u && !al.acted && reachDist(al, t) <= strikeReach(b, al)).length;
            const cost = Math.round(at.path?.cost ?? 0);
            const rk = legalRiskAt(b, ms, at);
            const tag = enemyTag.get(t.id)!;
            opts.push({
              key: nextKey(),
              label: `Analyze ${tag}(${t.name})`,
              desc: `ANALYZE ${tag} ${t.name} (${Math.round(t.health * 100)}%HP): applies Exposed +${bonusPct}% dmg for 2t${t.analyzed ? '' : ' + reveals all powers'} + shares Thinker sight (${unactedFollowups} unacted allies in reach); mv=${cost}m, spotRisk=${rk.totalPct}%`,
              kind: 'action',
              action: a,
              target: { unit: t },
              approach: at,
              priorityHint: 75 + unactedFollowups * 20,
            });
          }
          // Analyze Thinker blips
          for (const [bi, s] of blips(b, team).entries()) {
            const p = { x: s.x + Math.floor(s.size / 2), y: s.y + Math.floor(s.size / 2) };
            if (dist(u, p) - a.range > budget) continue;
            const at = approachFor(b, u, a, p);
            if (!at) continue;
            const cost = Math.round(at.path?.cost ?? 0);
            opts.push({
              key: nextKey(),
              label: `Analyze Blip B${bi}`,
              desc: `ANALYZE Thinker blip B${bi} (~${s.people} unseen people near ${p.x},${p.y}): pinpoints hidden foes so linked allies can see & target without blind-miss; mv=${cost}m`,
              kind: 'action',
              action: a,
              target: p,
              approach: at,
              priorityHint: 70 + s.people * 15,
            });
          }
          break;
        }

        case 'suppress': {
          const amt = suppressAmount(a.rating);
          for (const t of enemies) {
            if (!trumpAffected(t) || hasStatus(t, 'suppress') || reachDist(u, t) - a.range > budget) continue;
            const at = approachFor(b, u, a, t);
            if (!at) continue;
            const cost = Math.round(at.path?.cost ?? 0);
            const rk = legalRiskAt(b, ms, at);
            const tag = enemyTag.get(t.id)!;
            opts.push({
              key: nextKey(),
              label: `Suppress ${tag}(${t.name})`,
              desc: `SUPPRESS ${tag} ${t.name} (${Math.round(t.health * 100)}%HP): -${amt} to all power ratings for 2t (slashes enemy dmg, lowers maxHP, weakens their minions); mv=${cost}m, spotRisk=${rk.totalPct}%`,
              kind: 'action',
              action: a,
              target: { unit: t },
              approach: at,
              priorityHint: 85,
            });
          }
          break;
        }

        case 'empower': {
          const amt = empowerAmount(a.rating);
          for (const al of allies) {
            if (!trumpAffected(al) || hasStatus(al, 'empower') || reachDist(u, al) - a.range > budget) continue;
            const at = approachFor(b, u, a, al);
            if (!at) continue;
            const cost = Math.round(at.path?.cost ?? 0);
            const rk = legalRiskAt(b, ms, at);
            const tag = allyTag.get(al.id)!;
            opts.push({
              key: nextKey(),
              label: `Empower ${tag}(${al.name})`,
              desc: `EMPOWER ally ${tag} ${al.name} (${al.acted ? 'already acted' : 'UNACTED this turn!'}, p=[${fmtPowers(al.powers)}]): +${amt} to all power ratings for 2t (huge dmg & maxHP boost); mv=${cost}m, spotRisk=${rk.totalPct}%`,
              kind: 'action',
              action: a,
              target: { unit: al },
              approach: at,
              priorityHint: al.acted ? 45 : 85,
            });
          }
          break;
        }

        case 'mimic': {
          for (const t of enemies) {
            if (!trumpAffected(t) || !mimicSource(t) || reachDist(u, t) - a.range > budget) continue;
            const at = approachFor(b, u, a, t);
            if (!at) continue;
            const cost = Math.round(at.path?.cost ?? 0);
            const prof = legalEnemyProfile(t, team);
            const tag = enemyTag.get(t.id)!;
            opts.push({
              key: nextKey(),
              label: `Mimic ${tag}(${t.name})`,
              desc: `MIMIC ${tag} ${t.name} (known=[${fmtPowers(prof.knownPowers)}]): copies their strongest power up to rating ${a.rating} for rest of battle; mv=${cost}m`,
              kind: 'action',
              action: a,
              target: { unit: t },
              approach: at,
              priorityHint: 65,
            });
          }
          break;
        }

        case 'summon': {
          opts.push({
            key: nextKey(),
            label: a.label,
            desc: `SUMMON ${a.label}: ${a.desc} (spawns adjacent immediately, 0m move)`,
            kind: 'action',
            action: a,
            target: {},
            approach: null,
            priorityHint: 80,
          });
          break;
        }

        case 'turret': {
          const spot = bestTurretSpot(b, u, a, enemies.filter((e) => !emptyVehicle(b, e)));
          if (spot) {
            opts.push({
              key: nextKey(),
              label: `Deploy Turret (${spot.spot.x},${spot.spot.y})`,
              desc: `DEPLOY TURRET at (${spot.spot.x},${spot.spot.y}): ${a.desc}, clear LoF to ${spot.lofCount} visible foes${spot.inHazard ? ' (HAZARD!)' : ''}, 0m move`,
              kind: 'action',
              action: a,
              target: spot.spot,
              approach: null,
              priorityHint: 70 + spot.lofCount * 10,
            });
          }
          break;
        }

        case 'vanish': {
          const glared = inGlare(b, u.x, u.y);
          opts.push({
            key: nextKey(),
            label: 'Vanish (stealth)',
            desc: `VANISH: become hidden (stealth + 2x ambush dmg on next attack)${glared ? ' WARNING: standing in glare!' : ''}, 0m move`,
            kind: 'action',
            action: a,
            target: {},
            approach: null,
            priorityHint: glared ? 10 : 60,
          });
          break;
        }

        case 'breaker':
        case 'changer': {
          opts.push({
            key: nextKey(),
            label: a.kind === 'breaker' ? 'Enter Breaker State' : 'Transform (Changer)',
            desc: `${a.kind.toUpperCase()}: ${a.desc} (permanent for battle, unlocks sub-powers & boosts stats/durability immediately), 0m move`,
            kind: 'action',
            action: a,
            target: {},
            approach: null,
            priorityHint: 95,
          });
          break;
        }
      }
    }
  }

  // Movement & tactical non-action options
  const adv = computeAdvance(b, u, false);
  if (adv) {
    opts.push({
      key: nextKey(),
      label: `Advance to (${adv.to.x},${adv.to.y})`,
      desc: `MOVE ADVANCE to (${adv.to.x},${adv.to.y}): mv=${adv.cost}m, distToTarget=${adv.distToGoal}m, endRisk=${adv.riskPct}% from ${adv.riskCount} foes${adv.inHazard ? ' IN_HAZARD!' : ''}`,
      kind: 'move',
      movePlan: adv,
      priorityHint: 40,
    });
  }
  const advCaut = computeAdvance(b, u, true);
  if (advCaut && (!adv || advCaut.to.x !== adv.to.x || advCaut.to.y !== adv.to.y)) {
    opts.push({
      key: nextKey(),
      label: `Advance cautiously to (${advCaut.to.x},${advCaut.to.y})`,
      desc: `MOVE STAGE/CAUTIOUS to (${advCaut.to.x},${advCaut.to.y}): closes distance while staying out of enemy reach/behind cover (mv=${advCaut.cost}m, distToTarget=${advCaut.distToGoal}m, endRisk=${advCaut.riskPct}%)`,
      kind: 'move',
      movePlan: advCaut,
      priorityHint: 45,
    });
  }
  const ret = computeRetreatCover(b, u);
  if (ret) {
    opts.push({
      key: nextKey(),
      label: `Retreat to cover (${ret.to.x},${ret.to.y})`,
      desc: `MOVE RETREAT/COVER to (${ret.to.x},${ret.to.y}): lowers danger to endRisk=${ret.riskPct}% (${ret.riskCount} foes) out of hazards, mv=${ret.cost}m, nearestFoe=${ret.distToGoal}m`,
      kind: 'move',
      movePlan: ret,
      priorityHint: 42,
    });
  }

  opts.push({
    key: nextKey(),
    label: 'Hold / End turn',
    desc: 'HOLD position and end this unit turn without acting or moving.',
    kind: 'pass',
    priorityHint: 0,
  });

  // Cap at 16 options if unusually large (always keep all move/pass options and top tactical actions)
  if (opts.length > 16) {
    const keepMoves = opts.filter((o) => o.kind !== 'action');
    const actionsOnly = opts.filter((o) => o.kind === 'action').sort((x, y) => y.priorityHint - x.priorityHint);
    const trimmed = [...actionsOnly.slice(0, 16 - keepMoves.length), ...keepMoves];
    trimmed.forEach((o, i) => { o.key = `A${i}`; });
    return trimmed;
  }
  return opts;
}

async function runPostActionRegroup(
  b: Battle,
  u: Unit,
  team: Team,
  stats: LlmStats,
  enemyTag: Map<string, string>,
  allyTag: Map<string, string>,
): Promise<BattleEvent[]> {
  if (u.down || u.aboard || u.moveLeft < 1 || b.winner !== null) return [];
  const enemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, team, o));
  const ms = legalMenaces(b, u);
  const curRisk = legalRiskAt(b, ms, u);
  const inHaz = hazardAt(b, u.x, u.y);

  const ret = computeRetreatCover(b, u);
  const adv = computeAdvance(b, u, false);

  // If safe and no enemies visible, just advance without burning an API call
  if (enemies.length === 0 && !inHaz) {
    if (adv) {
      stats.skippedTrivialSteps++;
      try { return moveUnit(b, u, adv.to, adv.route); } catch { return []; }
    }
    return [];
  }

  // Build concrete post-action movement options with exact end-risks
  const rOpts: { key: string; label: string; desc: string; plan?: MovePlan }[] = [];
  if (ret) {
    rOpts.push({
      key: 'retreat_cover',
      label: `Retreat to cover (${ret.to.x},${ret.to.y})`,
      desc: `RETREAT TO COVER at (${ret.to.x},${ret.to.y}) using ${ret.cost}/${Math.round(u.moveLeft)}m: drops incoming enemy risk from ${curRisk.totalPct}% down to ${ret.riskPct}% (${ret.riskCount} foes in reach), nearestFoe=${ret.distToGoal}m${ret.inHazard ? ' HAZARD!' : ' safe-tile'}.`,
      plan: ret,
    });
  }
  if (adv && (!ret || adv.to.x !== ret.to.x || adv.to.y !== ret.to.y)) {
    rOpts.push({
      key: 'advance_pressure',
      label: `Advance to (${adv.to.x},${adv.to.y})`,
      desc: `ADVANCE CLOSER to (${adv.to.x},${adv.to.y}) using ${adv.cost}/${Math.round(u.moveLeft)}m: distToTarget=${adv.distToGoal}m, incoming enemy risk=${adv.riskPct}% (${adv.riskCount} foes)${adv.inHazard ? ' HAZARD!' : ''}.`,
      plan: adv,
    });
  }
  if (!rOpts.length) return [];

  rOpts.push({
    key: 'hold',
    label: `Hold at (${u.x},${u.y})`,
    desc: `HOLD current position (${u.x},${u.y}): incoming enemy risk=${curRisk.totalPct}% (${curRisk.count} foes)${inHaz ? ' IN_HAZARD!' : ''}.`,
  });

  const allies = alive(b).filter((o) => isAlly(u, o));
  const state = buildStateSummary(b, team, u, enemies, enemyTag, allies, allyTag);
  const criteria: Record<string, string> = {};
  for (const o of rOpts) criteria[o.key] = o.desc;

  const res = await callJev(
    state,
    {
      regroup: {
        type: 'choice',
        instructions:
          'The ACTIVE unit already acted this turn and has remaining movement. Choose where to finish its turn. Strongly prefer RETREAT TO COVER whenever current incoming enemy risk is >=20% or standing in a hazard, so the unit survives enemy counterfire (hit-and-run). Only advance if safe (low risk) or pursuing fleeing/non-threatening foes.',
        criteria,
      },
    },
    stats,
  );

  let chosen = rOpts[0];
  let prob = 0;
  let conf = 0;
  if (res.ok && res.answers?.regroup?.choice) {
    const found = rOpts.find((o) => o.key === res.answers!.regroup!.choice);
    if (found) {
      chosen = found;
      prob = res.answers.regroup.probabilities?.[chosen.key] ?? 0;
      conf = res.answers.regroup.confidence ?? 0;
    }
  }

  stats.traces.push({
    turn: b.turn,
    kind: 'post_regroup',
    unit: `${allyTag.get(u.id) ?? u.id}:${u.name}`,
    optionsCount: rOpts.length,
    chosenKey: chosen.key,
    chosenLabel: chosen.label,
    prob,
    confidence: conf,
    regroup: chosen.key,
    regroupProb: prob,
    valid: res.ok,
    latencyMs: res.latencyMs,
    error: res.error,
  });

  if (chosen.plan) {
    try {
      return moveUnit(b, u, chosen.plan.to, chosen.plan.route);
    } catch {
      stats.fallbackExecutions++;
      return [];
    }
  }
  return [];
}

function executeOption(b: Battle, u: Unit, opt: CandidateOption): BattleEvent[] {
  if (opt.kind === 'pass') return [];
  if (opt.kind === 'move' && opt.movePlan) {
    return moveUnit(b, u, opt.movePlan.to, opt.movePlan.route);
  }
  if (opt.kind === 'action' && opt.action) {
    const ev: BattleEvent[] = [];
    if (opt.approach?.path) {
      ev.push(...moveUnit(b, u, opt.approach, opt.approach.path));
    }
    if (opt.approach !== undefined && opt.action.target !== 'self' && opt.approach?.path === null) {
      ev.push(...doAction(b, u, opt.action, opt.target ?? {}));
    } else if (opt.approach?.path) {
      ev.push(...doAction(b, u, opt.action, opt.target ?? {}));
    } else {
      ev.push(...approachAndAct(b, u, opt.action, opt.target ?? {}));
    }
    return ev;
  }
  return [];
}

async function runLlmUnit(
  b: Battle,
  u: Unit,
  team: Team,
  stats: LlmStats,
  enemyTag: Map<string, string>,
  allyTag: Map<string, string>,
  isLate = false,
): Promise<BattleEvent[]> {
  if (u.down || b.winner !== null) return [];
  const enemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, team, o));
  const allies = alive(b).filter((o) => isAlly(u, o));

  // If unit already acted (e.g. stunned at turn start), only consider retreating/advancing if it has movement
  const opts = buildUnitOptions(b, u, enemies, enemyTag, allies, allyTag);

  // Skip trivial forced steps (no actions available AND only 1 move option + pass, while not in hazard and safe)
  const hasActionOpt = opts.some((o) => o.kind === 'action');
  const moveOpts = opts.filter((o) => o.kind === 'move');
  if (!hasActionOpt && moveOpts.length === 1 && !hazardAt(b, u.x, u.y) && (enemies.length === 0 || moveOpts[0].movePlan!.riskPct < 15)) {
    stats.skippedTrivialSteps++;
    const adv = moveOpts[0];
    try {
      const ev = executeOption(b, u, adv);
      if (!isLate && !u.acted && !u.down && b.winner === null) {
        const nowEnemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, team, o));
        if (nowEnemies.length > 0) {
          const nowOpts = buildUnitOptions(b, u, nowEnemies, enemyTag, alive(b).filter((o) => isAlly(u, o)), allyTag);
          if (nowOpts.some((o) => o.kind === 'action')) {
            ev.push(...(await runLlmUnit(b, u, team, stats, enemyTag, allyTag, true)));
          }
        }
      }
      return ev;
    } catch {
      return [];
    }
  }

  // If literally only 'pass' exists, skip API call
  if (opts.length <= 1) {
    stats.skippedTrivialSteps++;
    return [];
  }

  const state = buildStateSummary(b, team, u, enemies, enemyTag, allies, allyTag);
  const actionCriteria: Record<string, string> = {};
  for (const o of opts) actionCriteria[o.key] = o.desc;

  const questions: Record<string, { type: 'choice'; instructions: string; criteria: Record<string, string> }> = {
    action: {
      type: 'choice',
      instructions:
        'Choose the single best tactical action for the ACTIVE unit to win the battle. Prioritize: (1) killing wounded or high-threat enemy HEROES over minions/turrets, (2) high-damage single-target hits or kills over low-damage utility AoEs (like Flash-bangs), (3) transforming (Breaker/Changer), summoning, or deploying turrets early when no lethal attack is in range, (4) Analyze/Suppress/Empower on key targets when allies can follow up, (5) avoiding friendly fire in AoEs and avoiding 60% blind-miss when seen targets exist, (6) staging cautiously out of enemy reach when advancing without an attack.',
      criteria: actionCriteria,
    },
  };

  const res = await callJev(state, questions, stats);
  let chosen: CandidateOption | undefined;
  let prob = 0;
  let conf = 0;

  if (res.ok && res.answers?.action?.choice) {
    const key = res.answers.action.choice;
    chosen = opts.find((o) => o.key === key);
    prob = res.answers.action.probabilities?.[key] ?? 0;
    conf = res.answers.action.confidence ?? 0;
  }

  if (!chosen) {
    // Safe fallback if API returned invalid/failed response
    chosen = opts.reduce((a, c) => (c.priorityHint > a.priorityHint ? c : a), opts[0]);
  }

  stats.traces.push({
    turn: b.turn,
    kind: isLate ? 'late_action' : 'unit_action',
    unit: `${allyTag.get(u.id) ?? u.id}:${u.name}`,
    optionsCount: opts.length,
    chosenKey: chosen.key,
    chosenLabel: chosen.label,
    prob,
    confidence: conf,
    valid: res.ok,
    latencyMs: res.latencyMs,
    error: res.error,
  });

  const ev: BattleEvent[] = [];
  try {
    ev.push(...executeOption(b, u, chosen));
  } catch {
    stats.fallbackExecutions++;
    // Safe fallback: try advancing or holding
    const adv = opts.find((o) => o.kind === 'move');
    if (adv) {
      try { ev.push(...executeOption(b, u, adv)); } catch { /* ignore */ }
    }
  }

  if (b.winner !== null || u.down) return ev;

  if (chosen.kind === 'action' && u.moveLeft >= 1) {
    ev.push(...(await runPostActionRegroup(b, u, team, stats, enemyTag, allyTag)));
  } else if (chosen.kind === 'move' && !isLate && !u.acted) {
    // After moving, check if newly revealed enemies give new action options
    const nowEnemies = alive(b).filter((o) => goesAfter(b, u, o) && visibleTo(b, team, o));
    const nowOpts = buildUnitOptions(b, u, nowEnemies, enemyTag, alive(b).filter((o) => isAlly(u, o)), allyTag);
    if (nowOpts.some((o) => o.kind === 'action')) {
      ev.push(...(await runLlmUnit(b, u, team, stats, enemyTag, allyTag, true)));
    }
  }

  return ev;
}

/** Decide which unacted unit should activate next using typesafe/jev-1.14 when order tactically matters. */
async function pickNextUnit(
  b: Battle,
  team: Team,
  remaining: Unit[],
  stats: LlmStats,
  enemyTag: Map<string, string>,
  allyTag: Map<string, string>,
): Promise<Unit> {
  if (remaining.length <= 1) return remaining[0];
  const enemies = alive(b).filter((o) => goesAfter(b, remaining[0], o) && visibleTo(b, team, o));
  // Filter out immobile turrets that have no enemy in range (they can only pass)
  const meaningful = remaining.filter((u) => {
    if (u.moveLeft >= 1) return true;
    const acts = actionsFor(b, u);
    return acts.some((a) => a.target === 'self' || enemies.some((e) => reachDist(u, e) <= a.range + (a.radius ?? 0)));
  });
  if (meaningful.length <= 1) {
    stats.skippedTrivialSteps++;
    return meaningful[0] ?? remaining[0];
  }
  const hasCombatOrSupport = meaningful.some((u) => {
    const acts = actionsFor(b, u);
    const budget = moveBudget(b, u);
    return acts.some((a) =>
      a.kind === 'empower' ||
      ((a.kind === 'analyze' || a.kind === 'suppress' || a.kind === 'aoe' || a.kind === 'melee' || a.kind === 'ranged') &&
        enemies.some((e) => reachDist(u, e) <= budget + a.range + (a.radius ?? 0))),
    );
  });
  // Skip ordering call when nobody can interact with foes or buff allies yet (everyone is just marching/summoning)
  if (!hasCombatOrSupport) {
    stats.skippedTrivialSteps++;
    return meaningful[0];
  }
  const allAllies = alive(b).filter((o) => o.team === team);
  const state = buildStateSummary(b, team, null, enemies, enemyTag, allAllies, allyTag);
  const criteria: Record<string, string> = {};
  const byKey = new Map<string, Unit>();
  for (const u of meaningful) {
    const tag = allyTag.get(u.id)!;
    const acts = actionsFor(b, u).map((a) => `${a.kind}(r${a.rating})`).join(',');
    const canHitNow = enemies.some((e) => reachDist(u, e) <= strikeReach(b, u));
    criteria[tag] = `Activate ${u.name} (${u.kind}, HP ${Math.round(u.health * 100)}%, mv ${Math.round(u.moveLeft)}m, actions=[${acts || 'none'}], foesInReach=${canHitNow ? 'yes' : 'no'})`;
    byKey.set(tag, u);
  }
  const res = await callJev(
    state,
    {
      next_unit: {
        type: 'choice',
        instructions:
          'Choose which unacted ally should activate NEXT this turn. Usually activate support/setup units (Analyze to expose enemies, Suppress to weaken enemy durability/powers, Empower to buff an unacted striker/blaster, or AoE to soften groups) BEFORE single-target finishers; or activate a unit that can immediately eliminate a lethal threat.',
        criteria,
      },
    },
    stats,
  );
  let chosen = meaningful[0];
  let chosenKey = allyTag.get(chosen.id)!;
  let prob = 0;
  let conf = 0;
  if (res.ok && res.answers?.next_unit?.choice && byKey.has(res.answers.next_unit.choice)) {
    chosenKey = res.answers.next_unit.choice;
    chosen = byKey.get(chosenKey)!;
    prob = res.answers.next_unit.probabilities?.[chosenKey] ?? 0;
    conf = res.answers.next_unit.confidence ?? 0;
  }
  stats.traces.push({
    turn: b.turn,
    kind: 'unit_order',
    unit: `${chosenKey}:${chosen.name}`,
    optionsCount: meaningful.length,
    chosenKey,
    chosenLabel: `Order -> ${chosen.name}`,
    prob,
    confidence: conf,
    valid: res.ok,
    latencyMs: res.latencyMs,
    error: res.error,
  });
  return chosen;
}

/** Run one full team turn controlled by typesafe/jev-1.14. */
export async function llmAiTurn(b: Battle, team: Team, stats: LlmStats): Promise<BattleEvent[][]> {
  const allEvs: BattleEvent[][] = [];
  const enemyTag = new Map<string, string>();
  const allyTag = new Map<string, string>();
  let nextAllyIdx = 1;
  let nextEnemyIdx = 1;

  const refreshTags = () => {
    for (const u of b.units) {
      if (u.team === team) {
        if (!allyTag.has(u.id)) allyTag.set(u.id, `A${nextAllyIdx++}`);
      } else if (u.team !== NEUTRAL) {
        if (!enemyTag.has(u.id)) enemyTag.set(u.id, `E${nextEnemyIdx++}`);
      }
    }
  };
  refreshTags();

  const activated = new Set<string>();
  while (b.winner === null) {
    refreshTags();
    const remaining = b.units.filter((u) => u.team === team && !u.down && !u.aboard && !activated.has(u.id) && u.kind !== 'vehicle');
    if (!remaining.length) break;
    const u = await pickNextUnit(b, team, remaining, stats, enemyTag, allyTag);
    activated.add(u.id);
    if (u.down || b.winner !== null) continue;
    const ev = await runLlmUnit(b, u, team, stats, enemyTag, allyTag, false);
    if (ev.length) allEvs.push(ev);
  }
  return allEvs;
}
