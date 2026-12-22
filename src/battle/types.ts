import type { Element, Subelement } from '../core/elements';
import type { Power } from '../core/powers';
import type { Rng } from '../core/rng';
import type { VehicleModel } from '../core/vehicles';
import type { Building } from '../world/city';
import type { Field } from './fields';
import type { CityState } from './structures';

export type Team = 0 | 1;
/** Civilians caught up in a fight are on nobody's side. */
export const NEUTRAL = 2;
export type Side = Team | typeof NEUTRAL;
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
  /** The side that inflicted it, so whoever a burn hurts later is on their account. */
  by?: Team;
}

export type UnitKind = 'hero' | 'mook' | 'minion' | 'turret' | 'civilian' | 'vehicle';

export interface Unit {
  id: string;
  name: string;
  team: Side;
  /**
   * At a turf war the villains are two rival crews, 0 and 1: they take their turns together, but they're out to get
   * each other as well as the heroes. Minions, turrets and vehicles are in their owner's or driver's crew.
   */
  crew?: number;
  kind: UnitKind;
  /**
   * On your side but not yours to command: a security guard who got clear, drew their gun and came back to help. The
   * AI moves them once you've had your turn, and whatever happens to them isn't held against you.
   */
  ally?: boolean;
  heroId?: string;
  /** Minions and turrets belong to the unit that created them. */
  ownerId?: string;
  /** Minions: the id of the Master power that called them up. Each power keeps only so many going. */
  fromPower?: string;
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
  /** When set, a Brute paths around walls instead of crashing through them. */
  avoidWalls?: boolean;
  /** A civilian who got clear of the fighting: off the board, like anyone who's down, but unhurt. */
  safe?: boolean;
  /** A civilian who got hurt: which side did it, if it was anyone's doing. */
  harmedBy?: Team;
  /** Vehicles only: what it is. Its side is whoever is driving it, or whoever drove it last. */
  model?: VehicleModel;
  /** Vehicles only: the garage's id for it, so the damage goes home with it. */
  garageId?: string;
  /** Vehicles only: which way it's pointing, in radians. */
  facing?: number;
  /** Vehicles only: how fast it's going that way, in m/s (negative in reverse). It carries on into the next round. */
  speed?: number;
  /** Vehicles only: how shot up its engine, tyres and steering are, 0 to WEAR_MAX. It handles worse for it. */
  wear?: number;
  /** Riding in this vehicle (its id): off the board, at the vehicle's cell, until they get out. */
  aboard?: string;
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

/** Where the villains were caught in the act, and how it's going. */
export interface Scene {
  x: number;
  y: number;
  /** What the map calls it: "the bank". */
  label: string;
  /** The building they're in, if it's an inside job. */
  building: Building | null;
  /** Hostages stay put while a villain is close by; bystanders run for it straight away. */
  held: boolean;
  /** Where civilians run to: back the way the heroes came. */
  safe: P;
  /** The villains have noticed the heroes. Until then they get on with the job. */
  alerted: boolean;
  /** The vehicle they're breaking into, if that's the job, with the civilians locked inside. */
  prize?: string;
  /** At a turf war, what each crew is called: "Iron Teeth". Until they notice the heroes, the job is each other. */
  crews?: string[];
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
  /** located[team]: enemy unit id → ids of the Thinkers on `team` who pinned them down with Analyze (until they next move). */
  located: [Map<string, Set<string>>, Map<string, Set<string>>];
  /** mapped[team]: the ids of the buildings whose floor plans that team's Thinkers know. */
  mapped: [Set<string>, Set<string>];
  /** rooms[team]: by building id, the rooms (indices into its plan's) that team has seen into. */
  rooms: [Map<string, Set<number>>, Map<string, Set<number>>];
  nextId: number;
  /** Buildings and the damage done to them. */
  city: CityState;
  /** Buildings brought down during this battle. */
  toppled: number;
  /** The buildings each side brought down, for the papers to hold against them. */
  razed: [Building[], Building[]];
  /** Bumped on every state change, for caches. */
  version: number;
  /** The crime the villains were caught in the middle of, if any. */
  scene?: Scene;
  /** Whose doing the damage being dealt right now is: the side acting, or whoever started the fire. */
  actor?: Team;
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
  | { t: 'board'; id: string; vehicleId: string }
  /** Out of a vehicle: stepping out, or thrown clear of the wreck. */
  | { t: 'alight'; id: string; vehicleId: string; from: P; to: P; path?: P[] }
  | { t: 'attack'; id: string; targetId?: string; from: P; at: P; kind: ActionKind; rating: number; element?: Element; subelement?: Subelement; radius?: number; label: string }
  /** `absorbed`: taken off by a shield. `cover`: soaked up on the way by the trees, hedges, fences, doorways or partitions the attack went through. */
  | { t: 'damage'; id: string; amount: number; health: number; crit?: boolean; dodged?: boolean; blind?: boolean; ambush?: boolean; element?: Element; proc?: boolean; absorbed?: number; cover?: number }
  | { t: 'heal'; id: string; amount: number; health: number }
  /** Flung from `from` to `to`; a vehicle may have been turned to `facing` as well. */
  | { t: 'knockback'; id: string; from: P; to: P; facing?: number }
  | { t: 'crater'; crater: Crater }
  /** A Shake has changed the ground: the map now shows the fields up to and including this one. */
  | { t: 'field'; field: Field }
  /** Structural damage: the city now shows the first `count` structural hits. */
  | { t: 'struct'; count: number }
  | { t: 'collapse'; x0: number; y0: number; x1: number; y1: number; height: number }
  | { t: 'breach'; x: number; y: number }
  | { t: 'status'; id: string; text: string; color?: string }
  /** Out of the fight: knocked down, or a civilian who got clear (`safe`). */
  | { t: 'down'; id: string; safe?: boolean }
  | { t: 'spawn'; id: string }
  | { t: 'state'; id: string; text: string; hidden?: boolean }
  | { t: 'log'; text: string; ids?: string[] };
