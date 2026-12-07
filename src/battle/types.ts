import type { Element } from '../core/elements';
import type { Power } from '../core/powers';
import type { Rng } from '../core/rng';
import type { Field } from './fields';
import type { CityState } from './structures';

export type Team = 0 | 1;
export interface P {
  x: number;
  y: number;
}

export type StatusKind = 'burn' | 'mire' | 'stun' | 'shield' | 'suppress' | 'empower' | 'exposed';
export interface Status {
  kind: StatusKind;
  /** Decremented at the start of the afflicted unit's turn; removed at 0. */
  turns: number;
  value: number;
}

export type UnitKind = 'hero' | 'mook' | 'minion' | 'turret';

export interface Unit {
  id: string;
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
  health: number;
  breaker: boolean;
  changed: boolean;
  statuses: Status[];
  moveLeft: number;
  acted: boolean;
  hidden: boolean;
  /** Turns during which the unit is visible regardless of stealth (after attacking). */
  revealed: number;
  down: boolean;
  /** Ids of this unit's powers that the opposing team has seen in action. */
  known: Set<string>;
  analyzed: boolean;
  /** When set, a Brute (or Breaker in breaker state) paths around walls instead of crashing through them. */
  avoidWalls?: boolean;
}

export interface Crater {
  x: number;
  y: number;
  r: number;
  element?: Element;
  scorch?: boolean;
  /** How far the city has filled it back in: 0 fresh, 1 gone. */
  fade?: number;
}

export interface Sighting {
  x: number;
  y: number;
  turn: number;
}

export interface Battle {
  worldSeed: number;
  rng: Rng;
  units: Unit[];
  turn: number;
  active: Team;
  craters: Crater[];
  log: string[];
  winner: Team | null;
  center: P;
  /** lastSeen[team] maps enemy unit id → where that team last saw it. */
  lastSeen: [Map<string, Sighting>, Map<string, Sighting>];
  nextId: number;
  /** Buildings and the damage done to them. */
  city: CityState;
  /** Buildings brought down during this battle. */
  toppled: number;
  /** Bumped on every state change, for caches. */
  version: number;
}

export type ActionKind =
  | 'melee' | 'ranged' | 'aoe' | 'summon' | 'turret' | 'analyze'
  | 'suppress' | 'empower' | 'mimic' | 'vanish' | 'breaker' | 'changer';

export interface ActionDef {
  id: string;
  kind: ActionKind;
  label: string;
  desc: string;
  power?: Power;
  rating: number;
  element?: Element;
  range: number;
  radius?: number;
  mult?: number;
  proc?: number;
  target: 'enemy' | 'ally' | 'point' | 'self' | 'other';
}

/** A unit, or a point. Melee and ranged attacks aimed at a point (with no unit) hit the wall there. */
export interface Target {
  unit?: Unit;
  x?: number;
  y?: number;
}

export type BattleEvent =
  | { t: 'move'; id: string; from: P; to: P; path?: P[] }
  | { t: 'attack'; id: string; targetId?: string; from: P; at: P; kind: ActionKind; rating: number; element?: Element; radius?: number; label: string }
  | { t: 'damage'; id: string; amount: number; health: number; crit?: boolean; dodged?: boolean; ambush?: boolean; element?: Element; proc?: boolean; absorbed?: number }
  | { t: 'heal'; id: string; amount: number; health: number }
  | { t: 'knockback'; id: string; from: P; to: P }
  | { t: 'crater'; crater: Crater }
  /** A Shake has changed the ground: the map now shows the fields up to and including this one. */
  | { t: 'field'; field: Field }
  /** Structural damage: the city now shows the first `count` structural hits. */
  | { t: 'struct'; count: number }
  | { t: 'collapse'; x0: number; y0: number; x1: number; y1: number; height: number }
  | { t: 'breach'; x: number; y: number }
  | { t: 'status'; id: string; text: string; color?: string }
  | { t: 'down'; id: string }
  | { t: 'spawn'; id: string }
  | { t: 'state'; id: string; text: string; hidden?: boolean }
  | { t: 'log'; text: string; ids?: string[] };
