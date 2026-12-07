// Vehicles get a squad to the fight. A combat round is only a few seconds long (an ordinary human running flat out
// covers 25 m in one), so vehicles go at their real speeds: a car on city streets does four times what a runner
// does, a helicopter ten times, a VTOL jet forty. That's somewhere between a Mover 2 and a Mover 5: capes with
// real movement powers soon leave all of them behind.

import { perTurn } from './scale';

export type VehicleModel = 'car' | 'motorbike' | 'interceptor' | 'armoured-car' | 'helicopter' | 'vtol';

/** What it looks like from above. */
export type VehicleShape = 'car' | 'bike' | 'interceptor' | 'armoured' | 'heli' | 'jet';

export interface VehicleKind {
  model: VehicleModel;
  name: string;
  /** What the battle log calls it: "the car". */
  noun: string;
  shape: VehicleShape;
  icon: string;
  desc: string;
  /** Cruising speed in km/h: on the streets for cars, in the air for aircraft. */
  kmh: number;
  /** Seats, the driver's included. */
  seats: number;
  /** Durability rating: it has the HP of a Brute this strong. */
  armour: number;
  /** How far off it's heard, as a rating. Helicopters and jets are loud. */
  noise: number;
  /** Flies over buildings and water. Everything else drives, and only on open ground. */
  air: boolean;
  /** Rating of the damage done to everyone inside when it's wrecked. */
  crash: number;
  /** Size in metres: the body, or for aircraft the rotor or wingspan. */
  length: number;
  width: number;
  /** Price in renown; 0 if it isn't for sale. */
  cost: number;
}

export const VEHICLES: Record<VehicleModel, VehicleKind> = {
  car: {
    model: 'car', name: 'Car', noun: 'car', shape: 'car', icon: '🚗', kmh: 90, seats: 4, armour: 3, noise: 1, air: false, crash: 2,
    length: 4.6, width: 1.9, cost: 20,
    desc: 'An unmarked saloon. Gets four people across town without anyone looking twice, and folds up like paper under fire.',
  },
  motorbike: {
    model: 'motorbike', name: 'Motorbike', noun: 'motorbike', shape: 'bike', icon: '🏍', kmh: 120, seats: 2, armour: 2, noise: 2, air: false, crash: 3,
    length: 2.2, width: 0.8, cost: 12,
    desc: 'Faster than a car through traffic, with room for a passenger and nothing between either of you and the bullets.',
  },
  interceptor: {
    model: 'interceptor', name: 'Interceptor', noun: 'interceptor', shape: 'interceptor', icon: '🏎', kmh: 160, seats: 4, armour: 5, noise: 2, air: false, crash: 1,
    length: 5.2, width: 2.2, cost: 120,
    desc: 'An armoured pursuit car built by someone who has watched too many films. Shrugs off small arms.',
  },
  'armoured-car': {
    model: 'armoured-car', name: 'Armoured car', noun: 'armoured car', shape: 'armoured', icon: '🚚', kmh: 70, seats: 6, armour: 5, noise: 1, air: false, crash: 1,
    length: 6.5, width: 2.5, cost: 0,
    desc: 'A cash-in-transit truck: slow and heavy, and built to keep robbers out.',
  },
  helicopter: {
    model: 'helicopter', name: 'Helicopter', noun: 'helicopter', shape: 'heli', icon: '🚁', kmh: 240, seats: 6, armour: 3, noise: 4, air: true, crash: 4,
    length: 12, width: 11, cost: 150,
    desc: "Flies straight over the city at ten times a runner's pace and sets down on any street corner. Everyone hears it coming.",
  },
  vtol: {
    model: 'vtol', name: 'VTOL jet', noun: 'jet', shape: 'jet', icon: '🛩', kmh: 900, seats: 6, armour: 5, noise: 5, air: true, crash: 3,
    length: 15, width: 10, cost: 600,
    desc: 'A tinkertech jump-jet: a kilometre a round, lands on a street corner, and has ejection seats for when it doesn\'t.',
  },
};

/** Metres it covers in a round. */
export const vehicleSpeed = (k: VehicleKind): number => perTurn(k.kmh);

/** What the garage can buy, cheapest first. */
export const FOR_SALE: VehicleKind[] = Object.values(VEHICLES).filter((k) => k.cost > 0).sort((a, b) => a.cost - b.cost);
