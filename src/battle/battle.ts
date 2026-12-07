import { TRUMP_VARIANT_DESC, powerTitle, type Power, type PowerClass } from '../core/powers';
import { ELEMENT_INFO, type Element } from '../core/elements';
import { clamp, makeRng, type Rng } from '../core/rng';
import * as S from '../core/scale';
import type { Hero } from '../core/generate';
import { buildingsInRect } from '../world/city';
import { FIELD_INFO, FIELD_OF, SHAKE_MULT, blockedAt, cragSize, fieldsAt, riftCracks, type Field } from './fields';
import { castLine, findPath, lineOfFire, lineOfSight, type PathResult } from './nav';
import { CityState, touchesRect, type StructHit } from './structures';
import type { ActionDef, BattleEvent, Crater, P, Sighting, Target, Team, UnitKind } from './types';
import { STRUCT_MULT, Unit, type UnitInit } from './unit';

export const dist = (a: P, b: P): number => S.cheb(a.x, a.y, b.x, b.y);

const ATTACK_VERBS: Partial<Record<PowerClass, string>> = {
  Brute: 'Smash', Striker: 'Strike', Blaster: 'Blast', Shaker: 'Shake',
};

export const minionCap = (rating: number): number => 1 + Math.floor(rating / 3);
export const turretCap = (rating: number): number => 1 + Math.floor(rating / 5);
export const analyzeBonus = (r: number): number => 0.2 + 0.03 * r;
export const suppressAmount = (r: number): number => Math.ceil(r / 3);
export const empowerAmount = (r: number): number => Math.ceil(r / 4);

const effectLine = (e: Element, chance: number): string =>
  `${ELEMENT_INFO[e].effectName} (${Math.round(chance * 100)}%): ${ELEMENT_INFO[e].effectDesc}`;

export const teamTier = (units: Unit[]): number => Math.max(1, ...units.map((u) => u.stats.maxRating));

/** Distance between the two squads at the start: grows with how strong they are. */
export const startSeparation = (tierA: number, tierB: number): number =>
  clamp(2.2 * S.moveRange(Math.max(1, (tierA + tierB) / 2 - 2)), 40, 60_000);

export interface Combatant {
  hero: Hero;
  /** Gadgets and equipment this hero is carrying. */
  kit?: Power[];
  /** Ids of this hero's powers the other side has seen in earlier fights. */
  known?: string[];
}

export interface BattleSetup {
  worldSeed: number;
  seed: number;
  center: P;
  player: Combatant[];
  enemy: Combatant[];
  /** Damage the city still shows from earlier fights. */
  scars?: { hits: StructHit[]; craters: Crater[]; fields?: Field[] };
}

export interface Approach extends P {
  /** Route to take first, or null if already in position. */
  path: PathResult | null;
}

interface StrikeOpts {
  mult?: number;
  splash?: boolean;
}

/**
 * One fight, and the rules it runs by. Everything that can happen in a battle
 * (moving, acting, taking damage, the ground changing, turns passing) goes
 * through here and comes back as a list of events for the UI to animate.
 */
export class Battle {
  readonly worldSeed: number;
  readonly rng: Rng;
  readonly units: Unit[] = [];
  turn = 0;
  active: Team = 0;
  readonly craters: Crater[];
  readonly log: string[] = [];
  winner: Team | null = null;
  readonly center: P;
  /** lastSeen[team] maps enemy unit id → where that team last saw it. */
  readonly lastSeen: [Map<string, Sighting>, Map<string, Sighting>] = [new Map(), new Map()];
  private nextId = 1;
  /** Buildings and the damage done to them. */
  readonly city: CityState;
  /** Buildings brought down during this battle. */
  toppled = 0;
  /** Bumped on every state change, for caches. */
  version = 0;

  constructor(setup: BattleSetup) {
    this.worldSeed = setup.worldSeed;
    this.rng = makeRng(setup.seed);
    this.center = setup.center;
    this.craters = [...(setup.scars?.craters ?? [])];
    this.city = new CityState(setup.worldSeed);
    for (const h of setup.scars?.hits ?? []) this.city.addHit({ ...h });
    for (const f of setup.scars?.fields ?? []) this.city.addField({ ...f });
    const teams: Unit[][] = [setup.player.map((c) => this.enlist(c, 0)), setup.enemy.map((c) => this.enlist(c, 1))];
    const sep = startSeparation(teamTier(teams[0]), teamTier(teams[1]));
    const ang = this.rng.next() * Math.PI * 2;
    const dir = { x: Math.cos(ang), y: Math.sin(ang) };
    teams.forEach((units, team) => {
      const sgn = team === 0 ? 1 : -1;
      const lim = S.REGION_HALF - 100;
      const anchor = this.findLandNear(units[0], {
        x: clamp(setup.center.x + dir.x * sgn * sep / 2, -lim, lim),
        y: clamp(setup.center.y + dir.y * sgn * sep / 2, -lim, lim),
      });
      // Line up side by side, perpendicular to the axis between the squads, out in the open.
      const outdoors = (x: number, y: number) => this.city.cell(x, y).kind === 'open';
      units.forEach((u, i) => {
        const off = (i - (units.length - 1) / 2) * 2;
        const at = { x: anchor.x - dir.y * off, y: anchor.y + dir.x * off };
        const p = this.findStandable(u, at.x, at.y, 40, outdoors) ?? this.findStandable(u, at.x, at.y, 30) ?? anchor;
        u.x = p.x;
        u.y = p.y;
        this.units.push(u);
      });
    });
    for (const u of this.units) u.acted = true;
    this.beginTurn(0);
  }

  // ------------------------------------------------------------------ units

  alive(): Unit[] {
    return this.units.filter((u) => !u.down);
  }

  unitById(id: string): Unit | undefined {
    return this.units.find((u) => u.id === id);
  }

  occupant(x: number, y: number): Unit | undefined {
    return this.units.find((u) => !u.down && u.x === x && u.y === y);
  }

  /** Toggle whether `u` paths around walls instead of crashing through them. */
  setAvoidWalls(u: Unit, avoid: boolean): void {
    if (!!u.avoidWalls === avoid) return;
    u.avoidWalls = avoid;
    this.version++;
  }

  private ownedBy(u: Unit, kind: UnitKind): Unit[] {
    return this.units.filter((m) => !m.down && m.ownerId === u.id && m.kind === kind);
  }

  private newUnit(init: UnitInit): Unit {
    return new Unit(`u${this.nextId++}`, init);
  }

  private enlist(c: Combatant, team: Team): Unit {
    const u = this.newUnit({
      name: c.hero.name, team, kind: c.hero.mook ? 'mook' : 'hero', heroId: c.hero.id, x: 0, y: 0,
      powers: [...c.hero.powers, ...(c.kit ?? [])],
    });
    // Wounds from earlier fights carry over.
    u.health = c.hero.health ?? 1;
    for (const id of c.known ?? []) u.known.add(id);
    return u;
  }

  // ------------------------------------------------------------------ ground

  /** Can `u` end a move at (x, y)? Returns an error message or null. */
  standError(u: Unit, x: number, y: number): string | null {
    if (!this.city.inBounds(x, y)) return 'Out of bounds';
    const o = this.occupant(x, y);
    if (o && o !== u) return 'Occupied';
    const kind = this.city.cell(x, y).kind;
    if (kind === 'wall') return 'Wall';
    if (kind === 'open' && this.city.isWater(x, y) && !u.stats.aquatic) return 'Water — needs a Mover or a 水/澤 power';
    return this.city.ground.length ? blockedAt(this.city.ground, x, y) : null;
  }

  /** The terrain that reaches whoever stands at (x, y). */
  groundAt(x: number, y: number): Field[] {
    return this.city.ground.length ? fieldsAt(this.city.ground, x, y, !!this.city.inside(x, y)) : [];
  }

  /** Is (x, y) out in a glare, where nobody can hide or dodge? */
  inGlare(x: number, y: number): boolean {
    return this.groundAt(x, y).some((f) => FIELD_INFO[f.kind].exposes);
  }

  /** Does standing at (x, y) hurt at the start of a turn (fire, lightning)? */
  hazardAt(x: number, y: number): boolean {
    return this.groundAt(x, y).some((f) => FIELD_INFO[f.kind].hazard);
  }

  /** Nearest cell to (x, y) where `u` can stand, searching outward. */
  findStandable(u: Unit, x: number, y: number, maxR = 24, within?: (x: number, y: number) => boolean): P | null {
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
        if (this.standError(u, px, py)) return;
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
  private findLandNear(u: Unit, p: P): P {
    for (let r = 0; r < 40_000; r = r === 0 ? 8 : r * 1.5) {
      const n = r === 0 ? 1 : 16;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const q = this.findStandable(u, p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, 6, (x, y) => this.city.cell(x, y).kind === 'open');
        if (q) return q;
      }
    }
    return { x: Math.round(p.x), y: Math.round(p.y) };
  }

  private placeNear(u: Unit, owner: Unit): boolean {
    const p = this.findStandable(u, owner.x, owner.y, 8);
    if (!p) return false;
    u.x = p.x;
    u.y = p.y;
    return true;
  }

  // ------------------------------------------------------------------ visibility

  /**
   * Does `o` notice `t`? Needs detection range, then either a clear line of
   * sight, being close enough to hear, or being a Thinker (who see through walls).
   */
  canSee(o: Unit, t: Unit): boolean {
    if (o.down) return false;
    const d = dist(o, t);
    if (d > o.detectRange(t)) return false;
    if (d <= o.hearingRange(t) || o.stats.best.Thinker > 0) return true;
    return lineOfSight(this.city, o, t);
  }

  visibleTo(team: Team, u: Unit): boolean {
    if (u.team === team) return true;
    if (u.down) return false;
    if (u.revealed > 0 || this.inGlare(u.x, u.y)) return true;
    for (const o of this.units) {
      if (o.team === team && this.canSee(o, u)) return true;
    }
    return false;
  }

  private updateSightings(): void {
    for (const team of [0, 1] as Team[]) {
      const seen = this.lastSeen[team];
      for (const u of this.units) {
        if (u.team === team) continue;
        if (u.down) seen.delete(u.id);
        else if (this.visibleTo(team, u)) seen.set(u.id, { x: u.x, y: u.y, turn: this.turn });
      }
    }
  }

  // ------------------------------------------------------------------ actions

  actionsFor(u: Unit): ActionDef[] {
    const ps = u.effectivePowers;
    const st = u.stats;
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
            desc: `Hits everyone (allies too) within ${S.formatMeters(S.shakeRadius(p.rating))} of a point up to ${S.formatMeters(S.shakeRange(p.rating))} away for ~${S.formatNum(S.damageFor(p.rating) * SHAKE_MULT)}, and changes the ground there ${lasts}. ${field.rules} ${effectLine(p.element, 0.25)}`,
          });
          break;
        }
        case 'Master': {
          const have = this.ownedBy(u, 'minion').length;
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
          const have = this.ownedBy(u, 'turret').length;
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

  /** Why `u` can't do `a` to `t` from where it stands, or null if it can. */
  targetError(u: Unit, a: ActionDef, t: Target): string | null {
    if (u.acted) return 'Already acted this turn';
    if (a.target === 'self') return null;
    const attack = a.kind === 'melee' || a.kind === 'ranged';
    if (a.target === 'point' || (attack && !t.unit)) {
      if (t.x === undefined || t.y === undefined) return 'Pick a point';
      if (S.cheb(u.x, u.y, t.x, t.y) > a.range) return 'Out of range';
      if (attack) {
        const kind = this.city.cell(t.x, t.y).kind;
        if (kind !== 'wall' && kind !== 'door') return 'Pick an enemy or a wall';
        if (a.kind === 'ranged') return this.shotError(u, { x: t.x, y: t.y });
      }
      return null;
    }
    const v = t.unit;
    if (!v || v.down) return 'Pick a target';
    if (a.target === 'enemy' && v.team === u.team) return 'Pick an enemy';
    if (a.target === 'ally' && v.team !== u.team) return 'Pick an ally';
    if (a.target === 'other' && v === u) return 'Pick someone else';
    if (v.team !== u.team && !this.visibleTo(u.team, v)) return 'Cannot see target';
    if (dist(u, v) > a.range) return 'Out of range';
    return a.kind === 'ranged' ? this.shotError(u, v) : null;
  }

  private shotError(from: P, to: P): string | null {
    if (!lineOfSight(this.city, from, to)) return 'No line of sight';
    if (!lineOfFire(this.city, from, to)) return 'The gale would blow the shot off course';
    return null;
  }

  /**
   * Where `u` should move so that `a` can reach the target point (in range, and
   * with line of sight for ranged attacks), or null if it can't this turn.
   */
  approachFor(u: Unit, a: ActionDef, tp: P): Approach | null {
    const los = a.kind === 'ranged';
    const fits = (x: number, y: number) => S.cheb(x, y, tp.x, tp.y) <= a.range && (!los || lineOfFire(this.city, { x, y }, tp));
    if (fits(u.x, u.y)) return { x: u.x, y: u.y, path: null };
    const d = dist(u, tp);
    if (d - a.range > u.moveLeft) return null;
    const candidates: P[] = [];
    if (a.range <= 1) {
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) if (dx || dy) candidates.push({ x: tp.x + dx, y: tp.y + dy });
    } else {
      // Straight toward the target first, then spots around it (to find a clear line of fire).
      const k = a.range / d;
      candidates.push({ x: Math.round(tp.x + (u.x - tp.x) * k), y: Math.round(tp.y + (u.y - tp.y) * k) });
      for (const f of [0.95, 0.6, 0.3, 0.1]) {
        const r = Math.max(2, Math.floor(a.range * f));
        for (let i = 0; i < 16; i++) {
          const ang = (i / 16) * Math.PI * 2;
          candidates.push({ x: Math.round(tp.x + Math.cos(ang) * r), y: Math.round(tp.y + Math.sin(ang) * r) });
        }
      }
    }
    const options = candidates
      .filter((c) => S.cheb(c.x, c.y, u.x, u.y) <= u.moveLeft)
      .sort((p, q) => S.cheb(p.x, p.y, u.x, u.y) - S.cheb(q.x, q.y, u.x, u.y));
    const prof = u.moveProfile;
    let tries = 0;
    for (const c of options) {
      if (this.standError(u, c.x, c.y) || !fits(c.x, c.y)) continue;
      const path = findPath(this.city, prof, u, c, u.moveLeft, { nodeLimit: 15_000 });
      if (path) return { ...c, path };
      if (++tries >= 6) break;
    }
    return null;
  }

  // ------------------------------------------------------------------ execution

  /** Log a line. `ids` are the units involved, actor first, so the UI can hide what the player can't see. */
  private narrate(ev: BattleEvent[], text: string, ...ids: string[]): void {
    this.log.push(text);
    ev.push({ t: 'log', text, ids });
  }

  /** Route `u` would take to `to` this turn, or null if it can't get there. */
  routeTo(u: Unit, to: P): PathResult | null {
    return findPath(this.city, u.moveProfile, u, to, u.moveLeft);
  }

  moveUnit(u: Unit, to: P, route?: PathResult | null): BattleEvent[] {
    const err = this.standError(u, to.x, to.y);
    if (err) throw new Error(err);
    const r = route ?? this.routeTo(u, to);
    if (!r) throw new Error(dist(u, to) > u.moveLeft ? 'Too far this turn' : 'No way through');
    const ev: BattleEvent[] = [{
      t: 'move', id: u.id, from: { x: u.x, y: u.y }, to: { x: to.x, y: to.y },
      path: r.path.length > 2 ? r.path.map((p) => ({ x: p.x, y: p.y })) : undefined,
    }];
    u.moveLeft = Math.max(0, u.moveLeft - r.cost);
    u.x = to.x;
    u.y = to.y;
    if (r.breaks.length) {
      const power = u.wallBreakPower;
      for (const c of r.breaks) this.structural(ev, { x: c.x + 0.5, y: c.y + 0.5, r: 1, square: true, dmg: power });
      this.narrate(ev, `${u.name} smashes through ${r.breaks.length === 1 ? 'a wall' : `${r.breaks.length} walls`}.`, u.id);
    }
    this.version++;
    this.updateSightings();
    return ev;
  }

  /**
   * Damage the city. Buildings whose accumulated damage passes their structure HP
   * collapse, crushing anyone sheltering inside.
   */
  private structural(ev: BattleEvent[], hit: StructHit): void {
    if (hit.dmg <= 0) return;
    const city = this.city;
    const sheltering = this.alive()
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
    this.toppled += fell;
    if (fell) {
      const wide = hit.r > R;
      this.narrate(ev, fell === 1 && !wide ? 'A building collapses.' : `${fell}${wide ? '+' : ''} buildings collapse${wide ? ` across ${S.formatMeters(2 * hit.r)}` : ''}.`);
    }
    for (const { u, bd } of sheltering) {
      if (u.down || !city.collapsed(bd!)) continue;
      const crush = S.damageFor(4 + bd!.height / 15);
      this.narrate(ev, `${u.name} is caught in the collapse!`, u.id);
      this.applyDamage(u, crush, ev);
    }
  }

  private knockDown(u: Unit, ev: BattleEvent[]): void {
    if (u.down) return;
    u.down = true;
    u.health = 0;
    ev.push({ t: 'down', id: u.id });
    this.narrate(ev, `${u.name} is ${u.kind === 'minion' || u.kind === 'turret' ? 'destroyed' : 'down'}!`, u.id);
    for (const m of this.units) {
      if (m.ownerId === u.id && !m.down) {
        m.down = true;
        ev.push({ t: 'down', id: m.id });
      }
    }
  }

  private applyDamage(u: Unit, amount: number, ev: BattleEvent[], extra: Partial<Extract<BattleEvent, { t: 'damage' }>> = {}): void {
    const absorbed = u.takeHit(amount);
    ev.push({ t: 'damage', id: u.id, amount: amount - absorbed, health: Math.max(0, u.health), absorbed: absorbed || undefined, ...extra });
    if (u.health <= 1e-9) this.knockDown(u, ev);
  }

  private reveal(u: Unit, ev: BattleEvent[]): void {
    u.hidden = false;
    ev.push({ t: 'state', id: u.id, text: 'Revealed', hidden: false });
  }

  private strike(att: Unit, tgt: Unit, a: ActionDef, ev: BattleEvent[], opts: StrikeOpts = {}): void {
    if (tgt.down) return;
    const rng = this.rng;
    const sa = att.stats;
    const st = tgt.stats;
    const el = a.element;
    const splash = opts.splash ?? false;
    let dodge = clamp(st.dodge - 0.03 * sa.best.Thinker, 0, 0.45);
    if (a.kind === 'aoe') dodge *= 0.5;
    if (el === '天' || splash || tgt.status('stun') || this.inGlare(tgt.x, tgt.y)) dodge = 0;
    if (rng.chance(dodge)) {
      ev.push({ t: 'damage', id: tgt.id, amount: 0, health: tgt.health, dodged: true });
      this.narrate(ev, `${tgt.name} dodges ${att.name}'s ${a.label}.`, att.id, tgt.id);
      return;
    }
    let dmg = S.damageFor(a.rating) * (opts.mult ?? a.mult ?? 1) * (0.85 + 0.3 * rng.next());
    const crit = !splash && rng.chance(sa.crit);
    if (crit) dmg *= 1.75;
    const ambush = !splash && att.hidden;
    if (ambush) dmg *= 2;
    const exposed = tgt.status('exposed');
    if (exposed) dmg *= 1 + exposed.value;
    const proc = !splash && !!el && rng.chance(a.proc ?? 0);
    if (proc && el === '天') dmg *= 1.5;
    const verb = crit ? 'critically hits' : 'hits';
    if (!splash) this.narrate(ev, `${att.name}${ambush ? ' (from hiding)' : ''} ${verb} ${tgt.name} with ${a.label} for ${S.formatNum(dmg)}.`, att.id, tgt.id);
    this.applyDamage(tgt, dmg, ev, { crit, ambush, element: el, proc });

    if (proc && el) this.applyElement(att, tgt, a, dmg, ev);

    if (!splash && a.kind !== 'aoe') {
      const r = S.craterRadius(a.rating);
      if (r > 0.25) {
        const crater = { x: tgt.x + 0.5, y: tgt.y + 0.5, r, element: el };
        this.craters.push(crater);
        ev.push({ t: 'crater', crater });
      }
      if (r >= 1) this.structural(ev, { x: tgt.x + 0.5, y: tgt.y + 0.5, r, square: false, dmg: S.damageFor(a.rating) * (a.mult ?? 1) * att.structMult(a) });
    }
  }

  /** A melee or ranged attack aimed at a wall. */
  private hitWall(u: Unit, a: ActionDef, x: number, y: number, ev: BattleEvent[]): void {
    const dmg = S.damageFor(a.rating) * (a.mult ?? 1) * u.structMult(a);
    const r = Math.max(0.75, S.craterRadius(a.rating));
    const bd = this.city.cell(x, y).building;
    this.narrate(ev, `${u.name} hits a wall with ${a.label} for ${S.formatNum(dmg)}${bd ? ` (wall ${S.formatNum(bd.wallHp)})` : ''}.`, u.id);
    if (r > 0.25 && S.craterRadius(a.rating) > 0.25) {
      const crater = { x: x + 0.5, y: y + 0.5, r: S.craterRadius(a.rating), element: a.element };
      this.craters.push(crater);
      ev.push({ t: 'crater', crater });
    }
    this.structural(ev, { x: x + 0.5, y: y + 0.5, r, square: false, dmg });
  }

  private applyElement(att: Unit, tgt: Unit, a: ActionDef, dmg: number, ev: BattleEvent[]): void {
    const el = a.element!;
    const info = ELEMENT_INFO[el];
    const say = (u: Unit, text: string) => ev.push({ t: 'status', id: u.id, text, color: info.color });
    switch (info.effect) {
      case 'exalt':
        say(tgt, 'Exalted!');
        break;
      case 'mire':
        if (!tgt.down) {
          tgt.addStatus({ kind: 'mire', turns: 1, value: 0.25 });
          say(tgt, 'Mired');
        }
        break;
      case 'burn':
        if (!tgt.down) {
          tgt.addStatus({ kind: 'burn', turns: 2, value: dmg * 0.25 });
          say(tgt, 'Burning');
        }
        break;
      case 'shock':
        if (!tgt.down) {
          tgt.addStatus({ kind: 'stun', turns: 1, value: 0 });
          say(tgt, 'Shocked');
        }
        break;
      case 'gust':
        if (!tgt.down) this.hurl(tgt, tgt.x - att.x, tgt.y - att.y, S.knockbackDist(a.rating), S.damageFor(a.rating), info.color, ev);
        break;
      case 'drain': {
        const heal = dmg * 0.3;
        att.heal(heal);
        ev.push({ t: 'heal', id: att.id, amount: heal, health: att.health });
        break;
      }
      case 'bulwark':
        att.addStatus({ kind: 'shield', turns: 1, value: dmg * 0.4 });
        say(att, `Shield ${S.formatNum(dmg * 0.4)}`);
        break;
      case 'quake': {
        const radius = Math.max(2, S.craterRadius(a.rating) * 3);
        say(tgt, 'Quake!');
        for (const o of this.alive()) {
          if (o === att || o === tgt) continue;
          if (dist(o, tgt) <= radius) this.strike(att, o, a, ev, { mult: (a.mult ?? 1) * 0.3, splash: true });
        }
        break;
      }
    }
  }

  /** Fling `u` up to `kb` metres along (dx, dy). */
  private hurl(u: Unit, dx: number, dy: number, kb: number, power: number, color: string, ev: BattleEvent[]): void {
    const len = Math.hypot(dx, dy) || 1;
    const lim = S.REGION_HALF - 2;
    const aim = { x: Math.round(clamp(u.x + (dx / len) * kb, -lim, lim)), y: Math.round(clamp(u.y + (dy / len) * kb, -lim, lim)) };
    // Flung bodies crash through walls they're hit hard enough to break, and stop at the rest.
    const flight = castLine(this.city, { fly: false, aquatic: true, breakPower: power }, u, aim, kb);
    const from = { x: u.x, y: u.y };
    for (const c of flight.breaks) this.structural(ev, { x: c.x + 0.5, y: c.y + 0.5, r: 1, square: true, dmg: power });
    const to = this.findStandable(u, flight.end.x, flight.end.y, 6) ?? from;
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
  private raiseField(u: Unit, a: ActionDef, at: P, ev: BattleEvent[]): void {
    const kind = FIELD_OF[a.element!];
    const info = FIELD_INFO[kind];
    const f: Field = {
      kind, element: a.element!, x: at.x, y: at.y, r: a.radius ?? 1, rating: a.rating, seed: this.rng.int(0, 1 << 30),
      until: info.turns ? this.turn + info.turns(a.rating) : undefined,
    };
    if (kind === 'flood' || kind === 'marsh') {
      for (const g of this.city.ground) {
        if (g.kind === 'fire' && S.cheb(g.x, g.y, f.x, f.y) <= g.r + f.r) {
          this.city.endField(g);
          this.narrate(ev, 'The water puts the fire out.');
        }
      }
    }
    this.city.addField(f);
    ev.push({ t: 'field', field: f });
    this.narrate(ev, info.rises, u.id);
    const reach = kind === 'crags' ? cragSize(f) + 4 : kind === 'rift' ? Math.ceil(riftCracks(f).half) + 4 : 0;
    for (const o of this.alive()) {
      if (S.cheb(o.x, o.y, f.x, f.y) > f.r) continue;
      if (reach && blockedAt([f], o.x, o.y)) {
        if (kind === 'rift') {
          this.narrate(ev, `${o.name} falls into the rift.`, o.id);
          this.applyDamage(o, S.damageFor(a.rating) * SHAKE_MULT * 0.4 * (0.85 + 0.3 * this.rng.next()), ev, { element: a.element });
          if (o.down) continue;
        }
        const from = { x: o.x, y: o.y };
        const to = this.findStandable(o, o.x, o.y, reach);
        if (to) {
          ev.push({ t: 'knockback', id: o.id, from, to });
          o.x = to.x;
          o.y = to.y;
          ev.push({ t: 'status', id: o.id, text: kind === 'rift' ? 'Climbs out' : 'Thrown clear', color: ELEMENT_INFO[f.element].color });
        }
      }
      if (info.exposes && o.hidden && this.inGlare(o.x, o.y)) this.reveal(o, ev);
    }
  }

  /** A new round: weather that has run its course passes, and fires keep eating the buildings they're in. */
  private weatherRound(ev: BattleEvent[]): void {
    for (const f of this.city.ground) {
      const info = FIELD_INFO[f.kind];
      if (f.until !== undefined && this.turn >= f.until) {
        this.city.endField(f);
        if (info.passes) this.narrate(ev, info.passes);
      } else if (info.burns) {
        const dmg = S.damageFor(f.rating) * SHAKE_MULT * STRUCT_MULT.aoe * info.burns;
        this.structural(ev, { x: f.x + 0.5, y: f.y + 0.5, r: f.r + 0.5, square: true, dmg });
      }
    }
  }

  /** What the ground does to `u` as its turn starts. */
  private groundTurn(u: Unit, ev: BattleEvent[]): void {
    for (const f of this.groundAt(u.x, u.y)) {
      if (u.down) return;
      const info = FIELD_INFO[f.kind];
      const color = ELEMENT_INFO[f.element].color;
      if (info.hazard) {
        const dmg = S.damageFor(f.rating) * SHAKE_MULT * info.hazard * (0.85 + 0.3 * this.rng.next());
        this.narrate(ev, `${u.name} ${f.kind === 'fire' ? 'is caught in the fire' : 'is struck by lightning'} for ${S.formatNum(dmg)}.`, u.id);
        this.applyDamage(u, dmg, ev, { element: f.element });
        if (info.stun && !u.down && this.rng.chance(info.stun)) {
          u.addStatus({ kind: 'stun', turns: 1, value: 0 });
          ev.push({ t: 'status', id: u.id, text: 'Shocked', color });
        }
      }
      if (info.blows && !u.down) {
        // Out from the eye and round with the wind.
        const ang = u.x === f.x && u.y === f.y ? this.rng.next() * Math.PI * 2 : Math.atan2(u.y - f.y, u.x - f.x) + 0.9;
        this.narrate(ev, `The gale throws ${u.name} about.`, u.id);
        this.hurl(u, Math.cos(ang), Math.sin(ang), Math.max(2, f.r * 0.5), S.damageFor(f.rating), color, ev);
      }
      if (info.exposes && u.hidden) this.reveal(u, ev);
    }
  }

  // ------------------------------------------------------------------ acting

  /** Perform an action from the unit's current position. */
  doAction(u: Unit, a: ActionDef, t: Target): BattleEvent[] {
    const err = this.targetError(u, a, t);
    if (err) throw new Error(err);
    const ev: BattleEvent[] = [];
    const at: P = t.unit ? { x: t.unit.x, y: t.unit.y } : t.x !== undefined && t.y !== undefined ? { x: t.x, y: t.y } : { x: u.x, y: u.y };
    ev.push({ t: 'attack', id: u.id, targetId: t.unit?.id, from: { x: u.x, y: u.y }, at, kind: a.kind, rating: a.rating, element: a.element, radius: a.radius, label: a.label });
    if (a.power) u.known.add(a.power.id);
    const wasHidden = u.hidden;

    switch (a.kind) {
      case 'melee':
      case 'ranged':
        if (t.unit) this.strike(u, t.unit, a, ev);
        else this.hitWall(u, a, at.x, at.y, ev);
        break;
      case 'aoe': {
        this.narrate(ev, `${u.name} unleashes ${a.label}.`, u.id);
        const r = a.radius ?? 1;
        for (const o of this.alive()) {
          if (o === u) continue;
          if (S.cheb(o.x, o.y, at.x, at.y) <= r) this.strike(u, o, a, ev);
        }
        this.structural(ev, { x: at.x + 0.5, y: at.y + 0.5, r: r + 0.5, square: true, dmg: S.damageFor(a.rating) * (a.mult ?? 1) * u.structMult(a) });
        if (a.element) this.raiseField(u, a, at, ev);
        break;
      }
      case 'summon': {
        const p = a.power!;
        const n = minionCap(p.rating) - this.ownedBy(u, 'minion').length;
        const names = ELEMENT_INFO[p.element].lex.minion;
        for (let i = 0; i < n; i++) {
          const m = this.newUnit({
            name: this.rng.pick(names), team: u.team, kind: 'minion', ownerId: u.id, x: u.x, y: u.y,
            powers: (p.sub ?? []).map((s) => ({ ...s, id: `${s.id}-${this.nextId}` })),
          });
          if (!this.placeNear(m, u)) break;
          this.units.push(m);
          ev.push({ t: 'spawn', id: m.id });
        }
        this.narrate(ev, `${u.name} summons ${n} minion${n === 1 ? '' : 's'}.`, u.id);
        break;
      }
      case 'turret': {
        const p = a.power!;
        const m = this.newUnit({
          name: `${u.name}'s turret`, team: u.team, kind: 'turret', ownerId: u.id, x: u.x, y: u.y,
          powers: [{ id: `turret-${this.nextId}`, cls: 'Blaster', rating: Math.max(1, p.rating - 1), element: p.element, desc: 'Automated gun platform.' }],
        });
        if (this.placeNear(m, u)) {
          this.units.push(m);
          ev.push({ t: 'spawn', id: m.id });
          this.narrate(ev, `${u.name} deploys a turret.`, u.id);
        }
        break;
      }
      case 'analyze': {
        const v = t.unit!;
        v.analyzed = true;
        for (const p of v.powers) v.known.add(p.id);
        v.addStatus({ kind: 'exposed', turns: 2, value: analyzeBonus(a.rating) });
        ev.push({ t: 'status', id: v.id, text: 'Analyzed', color: '#ffd76a' });
        this.narrate(ev, `${u.name} analyzes ${v.name}: ${v.powers.map(powerTitle).join(', ')}.`, u.id, v.id);
        break;
      }
      case 'suppress': {
        const v = t.unit!;
        v.addStatus({ kind: 'suppress', turns: 2, value: suppressAmount(a.rating) });
        ev.push({ t: 'status', id: v.id, text: `Suppressed −${suppressAmount(a.rating)}`, color: '#ff8aa0' });
        this.narrate(ev, `${u.name} suppresses ${v.name}'s powers.`, u.id, v.id);
        break;
      }
      case 'empower': {
        const v = t.unit!;
        v.addStatus({ kind: 'empower', turns: 2, value: empowerAmount(a.rating) });
        ev.push({ t: 'status', id: v.id, text: `Empowered +${empowerAmount(a.rating)}`, color: '#8affc1' });
        this.narrate(ev, `${u.name} empowers ${v.name}.`, u.id, v.id);
        break;
      }
      case 'mimic': {
        const v = t.unit!;
        const src = v.effectivePowers.filter((p) => p.cls !== 'Trump').sort((x, y) => y.rating - x.rating)[0];
        if (src) {
          // Nested powers (breaker state, changed form, minions) are rated relative to their parent, so shift them along with it.
          const base = [...v.powers, v.mimic].find((p) => p?.id === src.id)?.rating ?? src.rating;
          const rating = Math.min(a.rating, src.rating);
          const sub = src.sub?.map((s) => ({ ...s, rating: clamp(s.rating + rating - base, 1, 10) }));
          u.mimic = { ...src, id: `mimic-${this.nextId++}`, rating, sub, element: a.element ?? src.element };
          v.known.add(src.id);
          ev.push({ t: 'status', id: u.id, text: `Mimics ${src.cls}`, color: '#c9a6ff' });
          this.narrate(ev, `${u.name} copies ${v.name}'s ${src.cls} power as ${powerTitle(u.mimic)}.`, u.id, v.id);
        }
        break;
      }
      case 'vanish':
        u.hidden = true;
        ev.push({ t: 'state', id: u.id, text: 'Vanished', hidden: true });
        this.narrate(ev, `${u.name} vanishes.`, u.id);
        break;
      case 'breaker':
      case 'changer': {
        const before = u.health * u.stats.maxHp;
        if (a.kind === 'breaker') u.breaker = true;
        else u.changed = true;
        ev.push({ t: 'state', id: u.id, text: a.kind === 'breaker' ? 'Breaker state' : 'Transformed' });
        const after = u.hp;
        const hp = Math.round(after) !== Math.round(before) ? ` (HP ${S.formatNum(before)} → ${S.formatNum(after)})` : '';
        this.narrate(ev, `${u.name} ${a.kind === 'breaker' ? 'enters breaker state' : 'transforms'}${hp}.`, u.id);
        break;
      }
    }

    u.acted = true;
    if (wasHidden && (a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe')) this.reveal(u, ev);
    if (a.kind === 'melee' || a.kind === 'ranged' || a.kind === 'aoe' || a.kind === 'suppress') u.revealed = 1;
    this.checkWinner(ev);
    this.version++;
    this.updateSightings();
    return ev;
  }

  /** Move into range if needed, then act. */
  approachAndAct(u: Unit, a: ActionDef, t: Target): BattleEvent[] {
    const tp: P | null = t.unit ? t.unit : t.x !== undefined && t.y !== undefined ? { x: t.x, y: t.y } : null;
    const ev: BattleEvent[] = [];
    if (tp && a.target !== 'self') {
      const at = this.approachFor(u, a, tp);
      if (!at) throw new Error(a.kind === 'ranged' ? 'No line of fire within reach this turn' : 'Out of reach this turn');
      if (at.path) ev.push(...this.moveUnit(u, at, at.path));
    }
    ev.push(...this.doAction(u, a, t));
    return ev;
  }

  private checkWinner(ev: BattleEvent[]): void {
    if (this.winner !== null) return;
    for (const team of [0, 1] as Team[]) {
      const standing = this.units.some((u) => u.team === team && !u.down && (u.kind === 'hero' || u.kind === 'mook'));
      if (!standing) {
        this.winner = (1 - team) as Team;
        for (const u of this.units) if (u.team === team && !u.down) u.down = true;
        this.narrate(ev, team === 0 ? 'Your team has fallen.' : 'Victory! The enemy is defeated.');
        return;
      }
    }
  }

  // ------------------------------------------------------------------ turns

  beginTurn(team: Team): BattleEvent[] {
    const ev: BattleEvent[] = [];
    this.active = team;
    if (team === 0) {
      this.turn++;
      this.weatherRound(ev);
    }
    for (const u of this.units) {
      if (u.team !== team || u.down) continue;
      if (u.revealed > 0) u.revealed--;
      for (const s of u.statuses) {
        if (s.kind === 'burn' && !u.down) {
          this.applyDamage(u, s.value, ev, { element: '火' });
          this.narrate(ev, `${u.name} burns for ${S.formatNum(s.value)}.`, u.id);
        }
      }
      if (!u.down) this.groundTurn(u, ev);
      if (u.down) continue;
      u.ready();
      if (u.acted) this.narrate(ev, `${u.name} is stunned.`, u.id);
    }
    this.checkWinner(ev);
    this.version++;
    this.updateSightings();
    return ev;
  }

  endTurn(): BattleEvent[] {
    return this.beginTurn((1 - this.active) as Team);
  }
}
