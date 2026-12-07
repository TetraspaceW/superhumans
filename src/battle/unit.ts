import { CLASSES, CLASS_INFO, type Power, type PowerClass } from '../core/powers';
import { ELEMENT_INFO } from '../core/elements';
import * as S from '../core/scale';
import type { MoveProfile } from './nav';
import type { ActionDef, Status, StatusKind, Team, UnitKind } from './types';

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

/** Structural damage multipliers: Shakers bring buildings down, Brutes and Breakers punch through walls. */
export const STRUCT_MULT = { breaker: 3, melee: 1, ranged: 0.5, aoe: 6 };

/** What a unit is when it joins a battle; everything else starts fresh. */
export interface UnitInit {
  name: string;
  team: Team;
  kind: UnitKind;
  heroId?: string;
  /** Minions and turrets belong to the unit that created them. */
  ownerId?: string;
  powers: Power[];
  x: number;
  y: number;
}

/** Someone (or something) on the field. Knows what its powers add up to; the Battle decides what happens to it. */
export class Unit {
  readonly id: string;
  name: string;
  team: Team;
  kind: UnitKind;
  heroId?: string;
  /** Minions and turrets belong to the unit that created them. */
  ownerId?: string;
  powers: Power[];
  mimic?: Power;
  /** Position of the unit's 1 m cell (integers, metres). */
  x: number;
  y: number;
  /** Fraction of max HP remaining. Max HP depends on current (possibly suppressed) powers. */
  health = 1;
  breaker = false;
  changed = false;
  statuses: Status[] = [];
  moveLeft = 0;
  acted = true;
  hidden = false;
  /** Turns during which the unit is visible regardless of stealth (after attacking). */
  revealed = 0;
  down = false;
  /** Ids of this unit's powers that the opposing team has seen in action. */
  known = new Set<string>();
  analyzed = false;
  /** When set, a Brute (or Breaker in breaker state) paths around walls instead of crashing through them. */
  avoidWalls?: boolean;

  constructor(id: string, init: UnitInit) {
    this.id = id;
    this.name = init.name;
    this.team = init.team;
    this.kind = init.kind;
    this.heroId = init.heroId;
    this.ownerId = init.ownerId;
    this.powers = init.powers;
    this.x = init.x;
    this.y = init.y;
  }

  // ---------------------------------------------------------------- powers & stats

  private get ratingDelta(): number {
    let d = 0;
    for (const s of this.statuses) {
      if (s.kind === 'empower') d += s.value;
      else if (s.kind === 'suppress') d -= s.value;
    }
    return d;
  }

  /**
   * The powers the unit can use right now: base powers, plus anything appended by
   * breaker state / changed form / mimicry, with Trump modifiers applied.
   * Powers pushed below rating 1 stop working entirely.
   */
  get effectivePowers(): Power[] {
    const delta = this.ratingDelta;
    const out: Power[] = [];
    const add = (p: Power): boolean => {
      const r = Math.min(10, p.rating + delta);
      if (r < 1) return false;
      out.push(r === p.rating ? p : { ...p, rating: r });
      return true;
    };
    const visit = (p: Power) => {
      if (!add(p)) return;
      if ((p.cls === 'Breaker' && this.breaker) || (p.cls === 'Changer' && this.changed)) {
        for (const s of p.sub ?? []) add(s);
      }
    };
    for (const p of this.powers) visit(p);
    if (this.mimic) visit(this.mimic);
    return out;
  }

  get stats(): Stats {
    const ps = this.effectivePowers;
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
    const para = this.kind === 'mook' ? 0 : powered;
    const dur = this.kind === 'turret' ? Math.max(2, maxRating - 2) : Math.max(2, best.Brute, para - 3);
    const moveRating = Math.max(best.Mover, leap - 2, para - 4, 0);
    return {
      best,
      maxRating,
      dur,
      maxHp: S.hpFor(dur),
      move: this.kind === 'turret' ? 0 : S.moveRange(moveRating),
      vision: S.visionRange(best.Thinker),
      signature: S.signatureRange(maxRating),
      dodge: 0.03 * Math.max(best.Mover, best.Thinker),
      crit: 0.04 * best.Thinker,
      aquatic: aquatic || best.Mover > 0,
    };
  }

  get hp(): number {
    return Math.max(0, this.health * this.stats.maxHp);
  }

  get primaryPower(): Power {
    return this.powers.reduce((a, b) => (b.rating > a.rating ? b : a), this.powers[0]);
  }

  get symbol(): string {
    return this.kind === 'turret' ? '⌖' : CLASS_INFO[this.primaryPower.cls].symbol;
  }

  // ---------------------------------------------------------------- walls & movement

  /** Damage the unit does to a wall it barrels into (Brutes, or Breakers in breaker state); 0 if it can't. */
  get wallBreakPower(): number {
    let r = 0;
    for (const p of this.effectivePowers) {
      if (p.mundane) continue; // however tough the training or the armour, people use the door
      if (p.cls === 'Brute' || (p.cls === 'Breaker' && this.breaker)) r = Math.max(r, p.rating);
    }
    return r > 0 ? S.damageFor(r) * STRUCT_MULT.breaker : 0;
  }

  /** Can the unit smash through walls while moving (walking Brute, or Breaker in breaker state)? */
  get canBreakWalls(): boolean {
    return this.stats.best.Mover === 0 && this.wallBreakPower > 0;
  }

  get moveProfile(): MoveProfile {
    const st = this.stats;
    return { fly: st.best.Mover > 0, aquatic: st.aquatic, breakPower: this.avoidWalls ? 0 : this.wallBreakPower };
  }

  /** How hard action `a` hits buildings when this unit uses it. */
  structMult(a: ActionDef): number {
    const base =
      a.kind === 'aoe' ? STRUCT_MULT.aoe : a.kind === 'ranged' ? STRUCT_MULT.ranged : this.wallBreakPower > 0 ? STRUCT_MULT.breaker : STRUCT_MULT.melee;
    return base * (a.element === '地' ? 1.5 : 1);
  }

  // ---------------------------------------------------------------- statuses, damage & turns

  status(kind: StatusKind): Status | undefined {
    return this.statuses.find((s) => s.kind === kind);
  }

  addStatus(s: Status): void {
    const existing = this.status(s.kind);
    if (existing && s.kind !== 'burn') {
      existing.turns = Math.max(existing.turns, s.turns);
      existing.value = s.kind === 'shield' ? existing.value + s.value : Math.max(existing.value, s.value);
    } else {
      this.statuses.push(s);
    }
  }

  /** Lose `amount` HP, a shield soaking up what it can first. Returns how much the shield absorbed. */
  takeHit(amount: number): number {
    const shield = this.status('shield');
    let absorbed = 0;
    if (shield) {
      absorbed = Math.min(shield.value, amount);
      shield.value -= absorbed;
      amount -= absorbed;
      if (shield.value <= 0) this.statuses = this.statuses.filter((s) => s !== shield);
    }
    this.health -= amount / this.stats.maxHp;
    return absorbed;
  }

  heal(amount: number): void {
    this.health = Math.min(1, this.health + amount / this.stats.maxHp);
  }

  /** Start of the unit's own turn: full movement (a quarter if mired), an action unless stunned, and statuses tick down. */
  ready(): void {
    this.moveLeft = this.stats.move * (this.status('mire') ? 0.25 : 1);
    this.acted = !!this.status('stun');
    for (const s of this.statuses) s.turns--;
    this.statuses = this.statuses.filter((s) => s.turns > 0);
  }

  // ---------------------------------------------------------------- noticing others

  /** How much `tgt`'s stealth shrinks the distances at which this unit notices it. */
  private stealthDivisor(tgt: Unit): number {
    const st = tgt.stats;
    const gap = Math.max(0, st.best.Stranger - this.stats.best.Thinker);
    let k = 1;
    if (st.best.Stranger > 0) k *= Math.pow(10, gap / 4);
    if (tgt.hidden) k *= Math.pow(10, Math.max(1, gap) / 4) * 3;
    return k;
  }

  /** How close this unit must be to notice `tgt` in plain sight. Big powers are loud; Strangers are quiet. */
  detectRange(tgt: Unit): number {
    return Math.max(1.5, (this.stats.vision + tgt.stats.signature) / this.stealthDivisor(tgt));
  }

  /** How close this unit must be to hear `tgt` through walls. */
  hearingRange(tgt: Unit): number {
    return Math.max(1.5, (8 + 0.03 * tgt.stats.signature) / this.stealthDivisor(tgt));
  }
}
