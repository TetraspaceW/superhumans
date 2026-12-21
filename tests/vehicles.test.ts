import { describe, expect, it } from 'vitest';
import { aiTurn, runUnit } from '../src/battle/ai';
import type { Field } from '../src/battle/fields';
import { findPath, lineOfFire, skyClear, stepCost } from '../src/battle/nav';
import {
  EXIT_STEP, SAFE_EXIT, actionsFor, approachAndAct, approachFor, beginTurn, board, boardError, bodyOf, bodyReach, createBattle, dist, doAction,
  WEAR_MAX, dodgeAt, driveOptions, driveToward, endTurn, evasion, findStandable, handling, running, getOut, guarded, hearingRange, hpOf, jumpOut, jumpRisk, moveProfile, moveUnit,
  canSee, occupant, reachDist, riders, routeTo, speedOf, standError, targetError, unitStats, visibleTo,
  type Ride,
} from '../src/battle/rules';
import { NEUTRAL, type Battle, type P, type Unit } from '../src/battle/types';
import type { Element } from '../src/core/elements';
import { generateMook, generatePower, type Hero } from '../src/core/generate';
import type { PowerClass } from '../src/core/powers';
import { makeRng } from '../src/core/rng';
import { moveRange, perTurn } from '../src/core/scale';
import { VEHICLES, topSpeed, vehicleSpeed, type VehicleModel } from '../src/core/vehicles';
import { landPoint } from '../src/campaign/places';
import { battleScene, planCrime } from '../src/campaign/scenes';
import { resolveBattle } from '../src/campaign/aftermath';
import {
  advanceDay, buyVehicle, defaultRides, newCampaign, parseSave, populateCity, starterChoices, type ThreatSighting,
} from '../src/campaign/state';
import { Cover, buildingsInRect, onStreet } from '../src/world/city';

let ids = 0;
function person(name: string, powers: [PowerClass, number, Element][]): Hero {
  const rng = makeRng(++ids);
  return { id: `x${ids}`, name, bio: '', powers: powers.map(([cls, r, el]) => generatePower(rng, cls, r, el)) };
}
const ride = (model: VehicleModel, health?: number): Ride => ({ id: `g${++ids}`, model, name: VEHICLES[model].name, health });

/** A squad of three arriving in `rides` for a fight with a lone Brute, well out of reach. */
function convoy(rides: Ride[], squad?: Hero[], enemy?: Hero[]): Battle {
  return createBattle({
    worldSeed: 1234, seed: 7, center: { x: 1_000, y: 500 },
    player: (squad ?? [person('Spark', [['Blaster', 4, '火']]), person('Anvil', [['Brute', 4, '地']]), person('Sage', [['Thinker', 4, '天']])]).map((hero) => ({ hero })),
    enemy: (enemy ?? [person('Wall', [['Brute', 5, '山']])]).map((hero) => ({ hero })),
    rides,
  });
}

const vehicles = (b: Battle) => b.units.filter((u) => u.kind === 'vehicle');

/** Somewhere `v` can get to this turn, about `d` metres away: straight ahead if it can. */
function destination(b: Battle, v: Unit, d: number): P {
  for (let k = 0; k < 32; k++) {
    const a = (v.facing ?? 0) + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * ((2 * Math.PI) / 32);
    const p = findStandable(b, v, v.x + Math.cos(a) * d, v.y + Math.sin(a) * d, 8);
    if (p && routeTo(b, v, p)) return p;
  }
  throw new Error('nowhere to go');
}

describe('vehicles', () => {
  it('go at their real speeds, against a round as long as it takes to run 25 m', () => {
    expect(moveRange(0)).toBe(25);
    expect(perTurn(22.5)).toBe(25);
    const car = vehicleSpeed(VEHICLES.car);
    const heli = vehicleSpeed(VEHICLES.helicopter);
    const jet = vehicleSpeed(VEHICLES.vtol);
    expect(car).toBe(100);
    expect(heli).toBeGreaterThan(2 * car);
    expect(jet).toBe(1_000);
    // Somewhere between a Mover 1 and a Mover 5: superhumans with real movement powers leave them all behind.
    for (const k of Object.values(VEHICLES)) {
      expect(vehicleSpeed(k)).toBeGreaterThan(moveRange(1));
      expect(vehicleSpeed(k)).toBeLessThan(moveRange(5));
    }
  });

  it('the squad arrives in them, parked in the street, with everyone who fits inside', () => {
    const b = convoy([ride('motorbike'), ride('car')]);
    const [bike, car] = vehicles(b);
    expect(bike.team).toBe(0);
    for (const v of [bike, car]) {
      expect(b.city.cell(v.x, v.y).kind).toBe('open');
      expect(onStreet(v.x, v.y, b.worldSeed)).toBe(true);
      // Square on the street, all of it.
      expect(Math.abs(Math.sin(2 * v.facing!))).toBeLessThan(1e-9);
      for (const c of bodyOf(v)) expect(onStreet(c.x, c.y, b.worldSeed)).toBe(true);
      expect(unitStats(v).move).toBe(vehicleSpeed(VEHICLES[v.model!]));
      expect(actionsFor(b, v)).toEqual([]);
    }
    expect(riders(b, bike).length).toBe(2);
    expect(riders(b, car).length).toBe(1);
    for (const u of b.units.filter((x) => x.aboard)) {
      const v = b.units.find((x) => x.id === u.aboard)!;
      expect([u.x, u.y]).toEqual([v.x, v.y]);
      expect(occupant(b, u.x, u.y)).toBe(v);
      expect(visibleTo(b, 1, u)).toBe(false);
    }
    // Parked clear of each other and of everyone else: a helicopter's rotor doesn't overhang the car.
    const air = convoy([ride('helicopter'), ride('car'), ride('vtol')]);
    const parked = vehicles(air);
    const taken = new Map<string, string>();
    for (const v of parked) {
      for (const c of bodyOf(v)) {
        const key = `${c.x},${c.y}`;
        expect(taken.get(key)).toBeUndefined();
        taken.set(key, v.id);
        expect(air.city.cell(c.x, c.y).kind).toBe('open');
        // Set down on dry land, so the squad can get out.
        expect(air.city.isWater(c.x, c.y)).toBe(false);
      }
    }
    for (const u of air.units) if (!u.aboard && u.kind !== 'vehicle') expect(taken.has(`${u.x},${u.y}`)).toBe(false);
    // Everyone hears a helicopter coming, through walls and all; a car, not so much.
    const foe = air.units.find((u) => u.team === 1)!;
    const [heli, saloon] = parked;
    expect(hearingRange(foe, heli)).toBeGreaterThan(200);
    expect(hearingRange(foe, saloon)).toBeLessThan(50);
    // Not enough seats: the rest walk.
    const walk = convoy([ride('motorbike')]);
    expect(walk.units.filter((u) => u.team === 0 && u.kind !== 'vehicle' && !u.aboard).length).toBe(1);
  });

  it('carries its riders when it drives; once it has moved they can only step out, but can still act', () => {
    const b = convoy([ride('car')]);
    const [car] = vehicles(b);
    const crew = riders(b, car);
    expect(crew[0].moveLeft).toBe(unitStats(crew[0]).move);
    // Close enough to get going and stop again within the round.
    const to = destination(b, car, 15);
    moveUnit(b, car, to);
    expect(speedOf(car)).toBe(0);
    expect([car.x, car.y]).toEqual([to.x, to.y]);
    for (const u of crew) {
      expect([u.x, u.y]).toEqual([to.x, to.y]);
      expect(u.moveLeft).toBe(0);
    }
    const [spark] = crew;
    const far = findStandable(b, spark, car.x + 10, car.y, 4)!;
    expect(routeTo(b, spark, far)).toBeNull();
    const ev = getOut(b, spark);
    expect(ev[0].t).toBe('alight');
    expect(spark.aboard).toBeUndefined();
    expect(reachDist(spark, car)).toBeLessThanOrEqual(EXIT_STEP);
    expect(reachDist(spark, car)).toBeGreaterThan(0);
    expect(standError(b, spark, spark.x, spark.y)).toBeNull();
    expect(spark.acted).toBe(false);
    expect(riders(b, car).length).toBe(2);
  });

  it('nobody can drive an empty vehicle, and riders who get out before it moves keep their own movement', () => {
    const b = convoy([ride('car')]);
    const [car] = vehicles(b);
    const crew = riders(b, car);
    for (const u of crew) {
      const spot = findStandable(b, u, car.x + 6, car.y + 6, 6)!;
      const r = routeTo(b, u, spot);
      if (r) moveUnit(b, u, spot, r);
      else getOut(b, u);
      expect(u.aboard).toBeUndefined();
      expect(u.moveLeft).toBeGreaterThan(0);
    }
    expect(() => moveUnit(b, car, destination(b, car, 30))).toThrow(/Nobody/);
  });

  it('cars keep to open ground and out of buildings; aircraft fly over them', () => {
    const b = convoy([ride('car'), ride('helicopter')]);
    const [car, heli] = vehicles(b);
    expect(moveProfile(car)).toMatchObject({ fly: false, wheels: true });
    expect(moveProfile(heli)).toMatchObject({ fly: true, wheels: false });
    const bd = buildingsInRect(car.x - 300, car.y - 300, car.x + 300, car.y + 300, b.worldSeed)[0];
    expect(bd).toBeDefined();
    const inside = { x: bd.x0 + 2, y: bd.y0 + 2 };
    const door = bd.doors[0];
    expect(standError(b, car, inside.x, inside.y)).toMatch(/No room/);
    expect(standError(b, heli, inside.x, inside.y)).toMatch(/No room/);
    expect(findPath(b.city, moveProfile(car), car, door, 5_000, { nodeLimit: 60_000 })).toBeNull();
    const walker = riders(b, car)[0];
    expect(findPath(b.city, { fly: false, aquatic: false, breakPower: 0 }, car, door, 5_000, { nodeLimit: 60_000 })).not.toBeNull();
    expect(walker).toBeDefined();
  });

  it('takes up as much room as it really does', () => {
    const b = convoy([ride('car'), ride('helicopter')]);
    const [car, heli] = vehicles(b);
    // Facing along an axis, a 4.6 × 1.9 m car covers 5 cells by 3.
    expect(bodyOf(car).length).toBe(15);
    expect(bodyReach(car)).toBe(2);
    expect(bodyOf({ ...car, facing: Math.PI / 2 }).length).toBe(15);
    expect(bodyOf(heli).length).toBeGreaterThan(100);
    // Nobody can stand anywhere under it, and you can reach it from anywhere along its side.
    const walker = b.units.find((u) => u.kind !== 'vehicle' && !u.aboard) ?? riders(b, car)[0];
    for (const c of bodyOf(car)) {
      expect(occupant(b, c.x, c.y)).toBe(car);
      expect(standError(b, walker, c.x, c.y)).toBe('Occupied');
    }
    const tail = bodyOf(car).reduce((a, c) => (Math.abs(c.x - car.x) + Math.abs(c.y - car.y) > Math.abs(a.x - car.x) + Math.abs(a.y - car.y) ? c : a));
    const behind = { x: tail.x + Math.sign(tail.x - car.x), y: tail.y + Math.sign(tail.y - car.y) };
    expect(reachDist(behind, car)).toBe(1);
    expect(dist(behind, car)).toBeGreaterThan(1);
  });

  it("won't park with its body over a building, and needs a road as wide as it is", () => {
    const b = convoy([ride('car')]);
    const [car] = vehicles(b);
    const bd = buildingsInRect(car.x - 300, car.y - 300, car.x + 300, car.y + 300, b.worldSeed).find((x) => x.x1 - x.x0 > 8 && b.city.cell(x.x0 - 2, Math.floor((x.y0 + x.y1) / 2)).kind === 'open')!;
    // Its middle just outside the wall, but its body across it.
    car.facing = 0;
    const y = Math.floor((bd.y0 + bd.y1) / 2);
    expect(standError(b, car, bd.x0 - 2, y)).toMatch(/No room/);
    // A car can't drive along right up against a wall; someone on foot can.
    const prof = moveProfile(car);
    expect(prof.clearance).toBe(1);
    expect(stepCost(b.city, prof, bd.x0 - 1, y)).toBe(0);
    expect(stepCost(b.city, { fly: false, aquatic: false, breakPower: 0 }, bd.x0 - 1, y)).toBeGreaterThan(0);
  });

  it('can be hit anywhere along its body: a punch to the tail lands', () => {
    const b = convoy([ride('car')], undefined, [person('Anvil', [['Brute', 4, '山']])]);
    const [car] = vehicles(b);
    const foe = b.units.find((u) => u.team === 1)!;
    const tail = bodyOf(car).reduce((a, c) => (dist(c, car) > dist(a, car) ? c : a));
    const spot = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dy) => ({ x: tail.x + dx, y: tail.y + dy })))
      .find((p) => !standError(b, foe, p.x, p.y) && dist(p, car) > 1)!;
    foe.x = spot.x;
    foe.y = spot.y;
    foe.acted = false;
    const smash = actionsFor(b, foe).find((a) => a.kind === 'melee')!;
    expect(targetError(b, foe, smash, { unit: car })).toBeNull();
    const before = car.health;
    doAction(b, foe, smash, { unit: car });
    expect(car.health).toBeLessThan(before);
  });

  it('riders getting out of a helicopter step out from under the rotor, and that costs them nothing', () => {
    const b = convoy([ride('helicopter')]);
    const [heli] = vehicles(b);
    for (const u of riders(b, heli)) {
      getOut(b, u);
      expect(occupant(b, u.x, u.y)).toBe(u);
      expect(reachDist(u, heli)).toBeGreaterThan(0);
      expect(reachDist(u, heli)).toBeLessThanOrEqual(EXIT_STEP);
      expect(u.moveLeft).toBeGreaterThanOrEqual(unitStats(u).move - EXIT_STEP * 1.25);
    }
  });

  it('gets people in: up to its seats, and not into one somebody else is driving', () => {
    const squad = [person('A', [['Blaster', 3, '火']]), person('B', [['Brute', 3, '地']]), person('C', [['Striker', 3, '天']])];
    const b = convoy([ride('motorbike')], squad);
    const [bike] = vehicles(b);
    const [a, bb] = riders(b, bike);
    const c = b.units.find((u) => u.name === 'C')!;
    expect(boardError(b, c, bike)).toMatch(/full/);
    getOut(b, bb);
    expect(boardError(b, c, bike)).toBeNull();
    board(b, c, bike);
    expect(c.aboard).toBe(bike.id);
    expect(c.moveLeft).toBe(0);
    expect([c.x, c.y]).toEqual([bike.x, bike.y]);
    const foe = b.units.find((u) => u.team === 1)!;
    expect(boardError(b, foe, bike)).toMatch(/Somebody else/);
    expect(a.aboard).toBe(bike.id);
  });

  it("can't have its riders picked off; wreck it and they're thrown out, hurt", () => {
    const b = convoy([ride('car')], undefined, [person('Lance', [['Blaster', 6, '天']])]);
    const [car] = vehicles(b);
    const crew = riders(b, car);
    const lance = b.units.find((u) => u.team === 1)!;
    const spot = findStandable(b, lance, car.x + 5, car.y, 6)!;
    lance.x = spot.x;
    lance.y = spot.y;
    lance.acted = false;
    const blast = actionsFor(b, lance).find((a) => a.kind === 'ranged')!;
    expect(targetError(b, lance, blast, { unit: crew[0] })).toMatch(/inside the car/);
    const hp = crew.map((u) => u.health);
    doAction(b, lance, blast, { unit: car });
    expect(car.down).toBe(true);
    expect(b.log.join('\n')).toContain('The car is wrecked!');
    crew.forEach((u, i) => {
      expect(u.aboard).toBeUndefined();
      expect(u.health).toBeLessThan(hp[i]);
      if (!u.down) expect(standError(b, u, u.x, u.y)).toBeNull();
    });
  });

  it('riders get out to fight', () => {
    const b = convoy([ride('car')]);
    const [car] = vehicles(b);
    const spark = riders(b, car).find((u) => u.name === 'Spark')!;
    const wall = b.units.find((u) => u.team === 1)!;
    const spot = findStandable(b, wall, car.x + 12, car.y, 16, (x, y) => b.city.cell(x, y).kind === 'open' && lineOfFire(b.city, car, { x, y }))!;
    wall.x = spot.x;
    wall.y = spot.y;
    const blast = actionsFor(b, spark).find((a) => a.kind === 'ranged')!;
    expect(targetError(b, spark, blast, { unit: wall })).toMatch(/Get out/);
    const ev = approachAndAct(b, spark, blast, { unit: wall });
    expect(ev.map((e) => e.t)).toContain('alight');
    expect(spark.aboard).toBeUndefined();
    expect(spark.acted).toBe(true);
    // No ducking back in after the shot: the car is no bunker. Next turn, they can get in again.
    expect(boardError(b, spark, car)).toMatch(/after acting/);
    expect(() => board(b, spark, car)).toThrow(/after acting/);
    endTurn(b);
    endTurn(b);
    expect(boardError(b, spark, car)).toBeNull();
    board(b, spark, car);
    expect(spark.aboard).toBe(car.id);
  });

  it("gets shot at with the squad sitting in it, however little a shot does to it; an empty one is left alone", () => {
    for (const rating of [2, 3]) {
      const b = convoy([ride('car')], undefined, [generateMook(makeRng(rating), rating)]);
      const [car] = vehicles(b);
      const mook = b.units.find((u) => u.team === 1)!;
      const from = { x: mook.x, y: mook.y };
      const spot = findStandable(b, mook, car.x + 5, car.y, 6)!;
      mook.x = spot.x;
      mook.y = spot.y;
      endTurn(b);
      const ev = runUnit(b, mook);
      expect(ev.some((e) => e.t === 'attack' && e.targetId === car.id)).toBe(true);
      expect(car.health).toBeLessThan(1);
      // The squad gets out and goes off where the mook came from: it has nothing better to do, but leaves the car be.
      for (const u of riders(b, car)) {
        const away = findStandable(b, u, from.x, from.y, 12)!;
        u.aboard = undefined;
        u.x = away.x;
        u.y = away.y;
      }
      mook.x = spot.x;
      mook.y = spot.y;
      endTurn(b);
      endTurn(b);
      const health = car.health;
      expect(runUnit(b, mook).some((e) => e.t === 'attack' && e.targetId === car.id)).toBe(false);
      expect(car.health).toBe(health);
    }
  });

  it('on Auto, a vehicle drives its riders toward the fight', () => {
    const b = convoy([ride('car')]);
    const [car] = vehicles(b);
    const foe = b.units.find((u) => u.team === 1)!;
    const before = dist(car, foe);
    runUnit(b, car);
    // From a standstill it can't get far in one round.
    expect(dist(car, foe)).toBeLessThan(before - 15);
    for (const u of riders(b, car)) expect([u.x, u.y]).toEqual([car.x, car.y]);
    // A whole AI turn for a squad that came by car: the car drives, nobody runs off on foot.
    endTurn(b);
    beginTurn(b, 0);
    const ev = [...aiTurn(b, 0)].flat();
    expect(ev.some((e) => e.t === 'move' && e.id === car.id)).toBe(true);
  });
});

describe('momentum', () => {
  /** A squad of one in `model`, already doing `speed` m/s along the street it's parked on. */
  function moving(model: VehicleModel, speed: number, rider?: Hero): { b: Battle; v: Unit } {
    const b = convoy([ride(model)], [rider ?? person('Rock', [['Brute', 5, '山']])]);
    const v = vehicles(b)[0];
    v.speed = speed;
    return { b, v };
  }
  const ahead = (e: { x: number; y: number }, h0: number, x0: number, y0: number) => (e.x - x0) * Math.cos(h0) + (e.y - y0) * Math.sin(h0);

  it("nothing gets up to speed in one round, and nothing at speed can stop dead or double back", () => {
    const b = convoy([ride('car')]);
    const [car] = vehicles(b);
    // From a standstill a car gets about as far as it can accelerate in four seconds: ½ × 4 m/s² × (4 s)².
    const still = driveOptions(b, car);
    expect(still.radius).toBeLessThanOrEqual(34);
    expect(still.ends.some((e) => Math.abs(e.v) <= 0.5)).toBe(true);
    // At 90 km/h it ends the round somewhere ahead, and needs 39 m to stop.
    car.speed = 25;
    const h0 = car.facing!;
    const fast = driveOptions(b, car);
    expect(fast.radius).toBeGreaterThan(80);
    for (const e of fast.ends) {
      expect(ahead(e, h0, car.x, car.y)).toBeGreaterThan(20);
      if (Math.abs(e.v) <= 0.5) expect(Math.hypot(e.x - car.x, e.y - car.y)).toBeGreaterThan(25);
    }
    // And can't get to somewhere just beside it.
    expect(routeTo(b, car, { x: car.x + Math.round(Math.cos(h0 + Math.PI / 2) * 6), y: car.y + Math.round(Math.sin(h0 + Math.PI / 2) * 6) })).toBeNull();
  });

  it('a jet takes rounds to get up to speed, and needs kilometres to stop', () => {
    const { b, v } = moving('vtol', 0);
    expect(driveOptions(b, v).radius).toBeLessThan(130);
    v.speed = 250;
    const o = driveOptions(b, v);
    expect(Math.min(...o.ends.map((e) => Math.hypot(e.x - v.x, e.y - v.y)))).toBeGreaterThan(800);
  });

  it('a helicopter flares hard: from full speed it can stop within two rounds', () => {
    const { b, v } = moving('helicopter', topSpeed(VEHICLES.helicopter));
    const slowest = Math.min(...driveOptions(b, v).ends.map((e) => Math.abs(e.v)));
    expect(slowest).toBeLessThan(30);
    v.speed = slowest;
    expect(driveOptions(b, v).ends.some((e) => Math.abs(e.v) <= 0.5)).toBe(true);
  });

  it('drives end with it going however fast it was going there, and the next round starts from that', () => {
    const { b, v: car } = moving('car', 0);
    const h0 = car.facing!;
    const to = { x: car.x + Math.round(Math.cos(h0) * 28), y: car.y + Math.round(Math.sin(h0) * 28) };
    const slow = routeTo(b, car, to, 'slow') as { end: { v: number } } | null;
    const quick = routeTo(b, car, to, 'fast') as { end: { v: number } } | null;
    expect(slow).not.toBeNull();
    expect(quick!.end.v).toBeGreaterThan(slow!.end.v + 5);
    moveUnit(b, car, to, quick as never);
    expect(speedOf(car)).toBeGreaterThan(10);
    endTurn(b);
    beginTurn(b, 0);
    // Already going, it gets further this round than it could from a standstill.
    expect(driveOptions(b, car).radius).toBeGreaterThan(50);
  });

  it("if you don't drive it, it carries on the way it was going, and if something's in the way it crashes", () => {
    const { b, v } = moving('car', 20);
    const h0 = v.facing!;
    const from = { x: v.x, y: v.y };
    endTurn(b);
    const went = (v.x - from.x) * Math.cos(h0) + (v.y - from.y) * Math.sin(h0);
    if (!b.log.join('\n').includes('crashes')) {
      expect(went).toBeGreaterThan(70);
      expect(speedOf(v)).toBe(20);
    }
    // Now point it at a building, close up, with clear road approaching its west face.
    const bd = buildingsInRect(v.x - 400, v.y - 400, v.x + 400, v.y + 400, b.worldSeed).find((x) => {
      if (x.x1 - x.x0 <= 8 || x.y1 - x.y0 <= 8) return false;
      const my = Math.floor((x.y0 + x.y1) / 2);
      return !!findStandable(b, v, x.x0 - 15, my, 4, (px, py) => px < x.x0 - 8 && py >= x.y0 + 1 && py < x.y1 - 1);
    })!;
    const y = Math.floor((bd.y0 + bd.y1) / 2);
    const spot = findStandable(b, v, bd.x0 - 15, y, 4, (px, py) => px < bd.x0 - 8 && py >= bd.y0 + 1 && py < bd.y1 - 1)!;
    v.x = spot.x;
    v.y = spot.y;
    v.facing = 0;
    v.speed = 20;
    v.moveLeft = 1;
    v.team = 0;
    const hits = b.city.hits.length;
    beginTurn(b, 1);
    expect(b.log.join('\n')).toContain('crashes at');
    expect(speedOf(v)).toBe(0);
    expect(v.x).toBeLessThan(bd.x0);
    expect(v.health).toBeLessThan(1);
    expect(b.city.hits.length).toBeGreaterThan(hits);
  });

  it("can't be got into or stepped out of at speed: jumping out throws you along the road and hurts", () => {
    const { b, v } = moving('car', 20);
    const rock = riders(b, v)[0];
    const walker = person('Late', [['Blaster', 3, '火']]);
    void walker;
    expect(() => getOut(b, rock)).toThrow(/too fast/);
    expect(boardError(b, { ...rock, aboard: undefined, id: 'other' }, v)).toMatch(/too fast/);
    const risk = jumpRisk(v);
    expect(risk.hurt).toBeCloseTo(0.2 * 20 * 20);
    expect(risk.dist).toBeGreaterThan(25);
    const hp = hpOf(rock);
    jumpOut(b, rock);
    expect(rock.aboard).toBeUndefined();
    expect(hp - hpOf(rock)).toBeGreaterThan(risk.hurt * 0.99);
    expect(rock.moveLeft).toBe(0);
    expect(occupant(b, rock.x, rock.y)).toBe(rock);
    const h0 = v.facing!;
    expect((rock.x - v.x) * Math.cos(h0) + (rock.y - v.y) * Math.sin(h0)).toBeGreaterThan(2);
    // Slow enough, and you just step out unhurt.
    const calm = moving('car', SAFE_EXIT - 1);
    const sam = riders(calm.b, calm.v)[0];
    const before = hpOf(sam);
    getOut(calm.b, sam);
    expect(hpOf(sam)).toBe(before);
  });

  it("riders can't jump into the fight from a speeding car: the Auto waits for it to stop", () => {
    const { b, v } = moving('car', 20, person('Spark', [['Blaster', 4, '火']]));
    const spark = riders(b, v)[0];
    const wall = b.units.find((u) => u.team === 1)!;
    const spot = findStandable(b, wall, v.x + 12, v.y + 12, 8)!;
    wall.x = spot.x;
    wall.y = spot.y;
    const blast = actionsFor(b, spark).find((a) => a.kind === 'ranged')!;
    expect(() => approachAndAct(b, spark, blast, { unit: wall })).toThrow();
    expect(runUnit(b, spark)).toEqual([]);
    expect(spark.aboard).toBe(v.id);
  });

  it('a car with nobody in it rolls to a stop; an aircraft with nobody flying it comes down', () => {
    const { b, v } = moving('car', 10);
    for (const r of riders(b, v)) jumpOut(b, r);
    endTurn(b);
    if (!b.log.join('\n').includes('crashes')) {
      expect(b.log.join('\n')).toContain('rolls on with nobody at the wheel');
      expect(speedOf(v)).toBeCloseTo(10 - 1.5 * 4);
    }
    const sky = moving('helicopter', 30);
    for (const r of riders(sky.b, sky.v)) jumpOut(sky.b, r);
    endTurn(sky.b);
    expect(sky.v.down).toBe(true);
    expect(sky.b.log.join('\n')).toContain('comes down');
  });

  it('is hard to hit going at speed: a shot has to lead it, a blow means stepping into its path', () => {
    const { v } = moving('car', 25);
    expect(evasion(v, 'ranged')).toBeCloseTo(25 / 55);
    expect(evasion(v, 'melee')).toBeCloseTo(25 / 35);
    expect(evasion(v, 'aoe')).toBeCloseTo(25 / 110);
    // A Thinker reads where it's going.
    expect(evasion(v, 'ranged', 5)).toBeCloseTo((25 / 55) * 0.6);
    expect(evasion(v, 'ranged', 10)).toBeCloseTo((25 / 55) * 0.2);
    v.speed = 0;
    expect(evasion(v, 'ranged')).toBe(0);
    expect(evasion(moving('vtol', 250).v, 'ranged')).toBeGreaterThan(0.85);
  });

  it("so shots miss it that often from half a gun's range, rarely from close in; never from Heaven; and a parked one never dodges", () => {
    const shoot = (speed: number, el: Element, frac: number): number => {
      const b = convoy([ride('car')], [person('Rock', [['Brute', 5, '山']])], [person('Gunner', [['Blaster', 3, el]])]);
      const car = vehicles(b)[0];
      car.speed = speed;
      const gun = b.units.find((u) => u.team === 1)!;
      const blast = actionsFor(b, gun).find((a) => a.kind === 'ranged')!;
      // Somewhere about that far off with a clear shot.
      const r = Math.round(frac * blast.range);
      let spot: P | null = null;
      for (let k = 0; k < 64 && !spot; k++) {
        const a = (k / 64) * Math.PI * 2;
        const p = findStandable(b, gun, car.x + Math.round(Math.cos(a) * r), car.y + Math.round(Math.sin(a) * r), 2);
        if (p && targetError(b, { ...gun, ...p, acted: false }, blast, { unit: car }) === null) spot = p;
      }
      gun.x = spot!.x;
      gun.y = spot!.y;
      let hits = 0;
      for (let i = 0; i < 300; i++) {
        gun.acted = false;
        car.health = 1;
        car.wear = 0;
        car.statuses = [];
        const ev = doAction(b, gun, blast, { unit: car });
        if (ev.some((e) => e.t === 'damage' && e.id === car.id && !e.dodged)) hits++;
      }
      return hits / 300;
    };
    // From half its range, about 45% of a rifle's shots miss a car doing 90 km/h.
    const far = shoot(25, '火', 0.5);
    expect(far).toBeGreaterThan(0.43);
    expect(far).toBeLessThan(0.67);
    // From a tenth of its range, the shot's there before the car has gone anywhere much.
    expect(shoot(25, '火', 0.1)).toBeGreaterThan(0.75);
    expect(shoot(25, '天', 0.5)).toBe(1);
    expect(shoot(0, '火', 0.5)).toBe(1);
  });

  it('a big blaster at a fraction of its range all but never misses anyone, however quick they are', () => {
    const shot = (gunner: Hero, target: Hero, metres: number): number => {
      // Out on the highway, with a clear view down it.
      const b = createBattle({ worldSeed: 1234, seed: 7, center: { x: 0, y: 5_000 }, player: [{ hero: gunner }], enemy: [{ hero: target }] });
      const [u, v] = b.units;
      const blast = actionsFor(b, u).find((a) => a.kind === 'ranged')!;
      Object.assign(u, findStandable(b, u, 0, 5_000, 4));
      Object.assign(v, findStandable(b, v, 0, 5_000 + metres, 4));
      expect(targetError(b, u, blast, { unit: v })).toBeNull();
      let hits = 0;
      for (let i = 0; i < 400; i++) {
        u.acted = false;
        v.health = 1;
        v.statuses = [];
        const ev = doAction(b, u, blast, { unit: v });
        if (ev.some((e) => e.t === 'damage' && e.id === v.id && !e.dodged)) hits++;
      }
      return hits / 400;
    };
    // A Mover 8 gets out of the way of 48% of a Blaster 4's shots from 200 m, two thirds of its range, but none of
    // a Blaster 9's, which reaches 21 km.
    const quick = () => person('Flit', [['Mover', 8, '風'], ['Brute', 9, '山']]);
    expect(unitUnderTest(quick()).dodge).toBeCloseTo(0.48);
    const small = shot(person('Pop', [['Blaster', 4, '火']]), quick(), 200);
    expect(small).toBeLessThan(0.62);
    expect(small).toBeGreaterThan(0.42);
    expect(shot(person('Nova', [['Blaster', 9, '火']]), quick(), 200)).toBe(1);
    expect(dodgeAt(0.5)).toBe(1);
    expect(dodgeAt(0.05)).toBeCloseTo(0.4);
    expect(dodgeAt(0.005)).toBe(0);
  });

  it('a clip of rifle rounds shoots a car up rather than wrecking it: it limps along slower until the garage fixes it', () => {
    const { b, v } = moving('car', 20);
    const gun = b.units.find((u) => u.team === 1)!;
    gun.powers = [generatePower(makeRng(3), 'Blaster', 3, '火')];
    // Point blank, so every round hits.
    const spot = findStandable(b, gun, v.x, v.y + 3, 4)!;
    gun.x = spot.x;
    gun.y = spot.y;
    const blast = actionsFor(b, gun).find((a) => a.kind === 'ranged')!;
    v.speed = 0;
    for (let i = 0; i < 10; i++) {
      gun.acted = false;
      doAction(b, gun, blast, { unit: v });
    }
    expect(v.down).toBe(false);
    expect(v.health).toBeGreaterThan(0.3);
    expect(v.wear).toBeGreaterThan(0.5);
    expect(running(v)).toBeLessThan(0.7);
    expect(handling(v).accel).toBeLessThan(VEHICLES.car.accel * 0.7);
    // It can't get as far as it could new.
    v.wear = 0;
    const fresh = driveOptions(b, v).radius;
    v.wear = WEAR_MAX;
    expect(driveOptions(b, v).radius).toBeLessThan(fresh * 0.8);
    // And at more than its worn top speed it slows down to it.
    v.speed = 25;
    for (const e of driveOptions(b, v).ends) expect(Math.abs(e.v)).toBeLessThan(25);
    // Something bigger than the car still wrecks it.
    const { b: b2, v: v2 } = moving('car', 0);
    const lance = b2.units.find((u) => u.team === 1)!;
    lance.powers = [generatePower(makeRng(4), 'Blaster', 6, '火')];
    const near = findStandable(b2, lance, v2.x, v2.y + 3, 4)!;
    lance.x = near.x;
    lance.y = near.y;
    lance.acted = false;
    doAction(b2, lance, actionsFor(b2, lance).find((a) => a.kind === 'ranged')!, { unit: v2 });
    expect(v2.down).toBe(true);
  });

  it('a wind hit that would throw a person 20 m barely shoves a car, and knocks it off its line without stopping it', () => {
    const { b, v } = moving('car', 20);
    const gale = b.units.find((u) => u.team === 1)!;
    gale.powers = [generatePower(makeRng(5), 'Striker', 3, '風')];
    const blow = actionsFor(b, gale).find((a) => a.kind === 'melee')!;
    // Side on.
    const h0 = v.facing!;
    const side = findStandable(b, gale, Math.round(v.x - Math.sin(h0) * 2), Math.round(v.y + Math.cos(h0) * 2), 1)!;
    Object.assign(gale, side, { acted: false });
    expect(targetError(b, gale, blow, { unit: v })).toBeNull();
    const from = { x: v.x, y: v.y };
    // It's going fast enough to be hard to hit.
    let flung = false;
    for (let i = 0; i < 200 && !flung; i++) {
      gale.acted = false;
      flung = doAction(b, gale, blow, { unit: v }).some((e) => e.t === 'knockback' && e.id === v.id && e.facing === v.facing);
    }
    expect(flung).toBe(true);
    expect(dist(from, v)).toBeLessThanOrEqual(2);
    expect(Math.abs(speedOf(v))).toBeCloseTo(20);
    // Turned away from the blow, by about as much as a 4 m/s shove turns something doing 20 m/s.
    const turn = Math.atan2(Math.sin(v.facing! - h0), Math.cos(v.facing! - h0));
    expect(Math.abs(turn)).toBeGreaterThan(0.1);
    expect(Math.abs(turn)).toBeLessThan(0.3);
    expect(Math.cos(v.facing!) * (from.x - gale.x) + Math.sin(v.facing!) * (from.y - gale.y)).toBeGreaterThan(0);
  });

  it('an aircraft in the air is over everything and covers nothing on the ground; set down, it does', () => {
    const { b, v } = moving('helicopter', 30);
    expect(occupant(b, v.x, v.y)).toBeUndefined();
    expect(standError(b, v, v.x, v.y)).toBeNull();
    v.speed = 0;
    expect(occupant(b, v.x, v.y)).toBe(v);
  });

  it('an aircraft in the air can be seen and shot over the rooftops, though not through a roof, and a tree hides it', () => {
    const b = convoy([ride('helicopter')], [person('Rock', [['Brute', 5, '山']])], [person('Gun', [['Blaster', 6, '火']])]);
    const [heli] = vehicles(b);
    const crew = riders(b, heli)[0];
    const gun = b.units.find((u) => u.team === 1)!;
    gun.acted = false;
    const blast = actionsFor(b, gun).find((a) => a.kind === 'ranged')!;
    const fly = (x: number, y: number, speed = 30) => {
      heli.speed = speed;
      heli.x = crew.x = x;
      heli.y = crew.y = y;
    };
    const stand = (p: P) => {
      gun.x = p.x;
      gun.y = p.y;
    };
    // A building with open ground either side, solid wall on its west side and a room just inside.
    const bd = buildingsInRect(heli.x - 400, heli.y - 400, heli.x + 400, heli.y + 400, b.worldSeed).find((o) => {
      const y = Math.floor((o.y0 + o.y1) / 2);
      const open = (x: number) => b.city.cell(x, y).kind === 'open' && b.city.cover(x, y) === Cover.None;
      return o.x1 - o.x0 > 12 && open(o.x0 - 2) && open(o.x1 + 1) && b.city.cell(o.x0, y).kind === 'wall' && b.city.cell(o.x0 + 1, y).kind === 'floor';
    })!;
    expect(bd).toBeDefined();
    const y = Math.floor((bd.y0 + bd.y1) / 2);
    const out = { x: bd.x0 - 2, y };
    const indoors = { x: bd.x0 + 1, y };
    const middle = { x: Math.floor((bd.x0 + bd.x1) / 2), y };

    // From outside, over the building or beyond it, it's in plain view. Landed beyond it, the building's in the way.
    stand(out);
    fly(bd.x1 + 5, y);
    expect(targetError(b, gun, blast, { unit: heli })).toBeNull();
    expect(approachFor(b, gun, blast, heli)?.path).toBeNull();
    fly(bd.x1 + 5, y, 0);
    expect(targetError(b, gun, blast, { unit: heli })).toBe('No line of fire');
    fly(middle.x, middle.y);
    expect(targetError(b, gun, blast, { unit: heli })).toBeNull();
    // Too far off to hear, it's still seen over the rooftops, and its crew see out.
    fly(bd.x1 + 300, y);
    expect(dist(gun, heli)).toBeGreaterThan(hearingRange(gun, heli));
    expect(canSee(b, gun, heli)).toBe(true);
    expect(canSee(b, crew, gun)).toBe(true);
    fly(bd.x1 + 300, y, 0);
    expect(canSee(b, gun, heli)).toBe(false);

    // Indoors the roof's in the way: the line has to get out through a doorway or a hole.
    stand(indoors);
    fly(middle.x, middle.y);
    expect(targetError(b, gun, blast, { unit: heli })).toBe('No line of fire');
    fly(bd.x0 - 300, y);
    expect(canSee(b, gun, heli)).toBe(false);
    expect(canSee(b, crew, gun)).toBe(false);
    b.city.addHit({ x: bd.x0 + 0.5, y: y + 0.5, r: 0.4, square: true, dmg: bd.wallHp });
    expect(b.city.cell(bd.x0, y).kind).toBe('hole');
    expect(canSee(b, gun, heli)).toBe(true);
    expect(canSee(b, crew, gun)).toBe(true);
    expect(targetError(b, gun, blast, { unit: heli })).toBeNull();
    fly(middle.x, middle.y);
    expect(targetError(b, gun, blast, { unit: heli })).toBe('No line of fire');

    // Under a tree you can't see it, nor it you, but a shot still goes up through the branches.
    let tree: P | null = null;
    for (let dy = -1_500; dy <= 1_500 && !tree; dy += 5) {
      for (let dx = -1_500; dx <= 1_500 && !tree; dx += 5) {
        if (b.city.cover(out.x + dx, out.y + dy) === Cover.Tree && b.city.cell(out.x + dx, out.y + dy).kind === 'open') tree = { x: out.x + dx, y: out.y + dy };
      }
    }
    expect(tree).not.toBeNull();
    stand(tree!);
    fly(tree!.x + 300, tree!.y);
    expect(canSee(b, gun, heli)).toBe(false);
    expect(canSee(b, crew, gun)).toBe(false);
    expect(skyClear(b.city, gun, heli, true)).toBe(true);
  });

  it("on Auto it never ends a round going too fast to stop before a wall, so it doesn't crash", () => {
    for (const model of ['car', 'interceptor'] as VehicleModel[]) {
      for (const seed of [3, 7, 11]) {
        const b = createBattle({
          worldSeed: 1234, seed, center: { x: 1_000, y: 500 }, rides: [ride(model)],
          player: [{ hero: person('Rock', [['Brute', 5, '山']]) }], enemy: [{ hero: person('Wall', [['Brute', 5, '山']]) }],
        });
        const [v] = vehicles(b);
        for (let round = 0; round < 10 && !b.winner; round++) {
          runUnit(b, v);
          endTurn(b);
          beginTurn(b, 0);
        }
        expect(b.log.join('\n')).not.toContain('crashes');
        expect(v.down).toBe(false);
      }
    }
  }, 60_000);

  it('on Auto it builds up speed toward the fight and pulls up in time to let everyone out', () => {
    const b = convoy([ride('car')]);
    const [car] = vehicles(b);
    const foe = b.units.find((u) => u.team === 1)!;
    const goal = { x: foe.x, y: foe.y };
    const top: number[] = [];
    for (let round = 0; round < 14; round++) {
      car.moveLeft = 1;
      driveToward(b, car, goal, 15);
      top.push(speedOf(car));
      if (Math.abs(speedOf(car)) <= SAFE_EXIT && dist(car, goal) <= 40) break;
    }
    expect(Math.max(...top)).toBeGreaterThan(15);
    expect(Math.abs(speedOf(car))).toBeLessThanOrEqual(SAFE_EXIT);
    expect(dist(car, goal)).toBeLessThanOrEqual(40);
  });
});

describe('the armoured car job', () => {
  function hijack(seed: number, crew?: Hero[]): { b: Battle; s: ThreatSighting } {
    const c = newCampaign(seed);
    c.roster.push(...starterChoices(c));
    populateCity(c);
    const s = c.sightings.find((x): x is ThreatSighting => x.kind === 'threat')!;
    const p = planCrime(c.worldSeed, makeRng(5), landPoint(c.worldSeed, makeRng(6), 5_000), 'armoured-car');
    const rng = makeRng(9);
    s.threat.members = crew ?? [person('Crowbar', [['Brute', 4, '山']]), generateMook(rng), generateMook(rng)];
    Object.assign(s, { x: p.at.x, y: p.at.y, act: 'armoured-car', crime: p.crime.text, civilians: 2 });
    const b = createBattle({
      worldSeed: c.worldSeed, seed: 3, center: s,
      player: [person('Spark', [['Blaster', 4, '火']]), person('Anvil', [['Brute', 4, '地']])].map((hero) => ({ hero })),
      enemy: s.threat.members.map((hero) => ({ hero })),
      scene: battleScene(s),
    });
    return { b, s };
  }

  it('the guard and driver are locked inside a dented armoured car, with the crew round it', () => {
    const { b } = hijack(7);
    const car = vehicles(b)[0];
    expect(car.model).toBe('armoured-car');
    expect(car.team).toBe(NEUTRAL);
    expect(b.scene?.prize).toBe(car.id);
    expect(car.health).toBeLessThan(1);
    expect(b.city.cell(car.x, car.y).kind).toBe('open');
    const inside = riders(b, car);
    expect(inside.map((u) => u.name).sort()).toEqual(['Driver', 'Security guard']);
    expect(guarded(b, car)).toBe(true);
    expect(b.log[0]).toContain('locked themselves inside the armoured car');
  });

  it('until the villains notice the heroes, they keep trying to break in, and when they do the civilians spill out', () => {
    const { b } = hijack(7, [person('Crowbar', [['Brute', 7, '山']])]);
    const car = vehicles(b)[0];
    const before = car.health;
    for (let t = 0; t < 4 && !car.down && !b.scene!.alerted; t++) {
      endTurn(b);
      [...aiTurn(b, 1)];
      beginTurn(b, 0);
    }
    expect(car.health).toBeLessThan(before);
    // A Brute 7 tears it open in one blow.
    expect(car.down).toBe(true);
    expect(b.scene!.alerted).toBe(false);
    expect(b.log.join('\n')).toContain('The villains have broken into the armoured car!');
    const civilians = b.units.filter((u) => u.kind === 'civilian');
    for (const u of civilians) {
      expect(u.aboard).toBeUndefined();
      expect(u.down).toBe(false);
      expect(guarded(b, u)).toBe(true);
    }
  });

  it('a weaker crew takes a while to get in', () => {
    const { b } = hijack(7);
    const car = vehicles(b)[0];
    const before = car.health;
    endTurn(b);
    const ev = [...aiTurn(b, 1)].flat();
    expect(ev.some((e) => e.t === 'attack' && e.targetId === car.id)).toBe(true);
    expect(car.health).toBeLessThan(before);
    expect(car.down).toBe(false);
  });

  it('once nobody is standing over it, the driver gets it out of there', () => {
    const { b } = hijack(11);
    const car = vehicles(b)[0];
    const start = { x: car.x, y: car.y };
    for (const u of b.units) if (u.team === 1) u.down = true;
    b.winner = null;
    for (let t = 0; t < 6 && !car.down; t++) {
      endTurn(b);
      beginTurn(b, 0);
    }
    expect(dist(car, start)).toBeGreaterThan(0);
    expect(car.safe).toBe(true);
    for (const u of b.units.filter((x) => x.kind === 'civilian')) expect(u.safe).toBe(true);
    expect(b.log.join('\n')).toMatch(/The armoured car gets clear with/);
  });
});

/** A hero's stats, as a unit in a battle. */
function unitUnderTest(hero: Hero): ReturnType<typeof unitStats> {
  const b = createBattle({ worldSeed: 1234, seed: 7, center: { x: 1_000, y: 500 }, player: [{ hero }], enemy: [{ hero: person('X', [['Brute', 2, '山']]) }] });
  return unitStats(b.units[0]);
}

describe('the garage', () => {
  it('starts with a car, and sells faster things', () => {
    const c = newCampaign(5);
    expect(c.vehicles.map((v) => v.model)).toEqual(['car']);
    c.renown = 1_000;
    expect(buyVehicle(c, 'armoured-car')).toBeNull();
    const second = buyVehicle(c, 'car')!;
    expect(second.name).toBe('Car 2');
    expect(c.renown).toBe(1_000 - VEHICLES.car.cost);
    buyVehicle(c, 'helicopter');
    c.renown = 10;
    expect(buyVehicle(c, 'vtol')).toBeNull();
    // By default the squad takes the fastest vehicles that seat everyone.
    expect(defaultRides(c, 4).map((v) => v.model)).toEqual(['helicopter']);
    expect(defaultRides(c, 8).map((v) => v.model)).toEqual(['helicopter', 'car']);
    // Saves from before vehicles have the car.
    const old = JSON.parse(JSON.stringify(c));
    delete old.vehicles;
    expect(parseSave(JSON.stringify(old))!.vehicles.map((v) => v.model)).toEqual(['car']);
  });

  it('vehicles come home with their dents, get patched up, and wrecks are gone for good', () => {
    const c = newCampaign(5);
    c.roster.push(...starterChoices(c));
    populateCity(c);
    c.renown = 1_000;
    buyVehicle(c, 'motorbike');
    const s = c.sightings.find((x): x is ThreatSighting => x.kind === 'threat')!;
    const b = createBattle({
      worldSeed: c.worldSeed, seed: 4, center: s, player: c.roster.map((hero) => ({ hero })),
      enemy: s.threat.members.map((hero) => ({ hero })), rides: c.vehicles,
    });
    const [car, bike] = vehicles(b);
    car.health = 0.5;
    car.wear = 0.4;
    bike.health = 0;
    bike.down = true;
    const a = resolveBattle(c, s, b, true, { hits: 0, craters: 0, fields: 0 });
    expect(a.wrecked.map((v) => v.model)).toEqual(['motorbike']);
    expect(a.dented.map((v) => v.model)).toEqual(['car']);
    expect(c.vehicles.map((v) => [v.model, v.health, v.wear])).toEqual([['car', 0.5, 0.4]]);
    advanceDay(c);
    expect(c.vehicles[0].health).toBe(0.75);
    expect(c.vehicles[0].wear).toBeCloseTo(0.15);
    advanceDay(c);
    expect(c.vehicles[0].health).toBeUndefined();
    expect(c.vehicles[0].wear).toBeUndefined();
    // It goes into the next fight still worn, if it's not fixed yet.
    c.vehicles[0].wear = 0.5;
    const next = createBattle({
      worldSeed: c.worldSeed, seed: 5, center: s, player: c.roster.map((hero) => ({ hero })),
      enemy: s.threat.members.map((hero) => ({ hero })), rides: c.vehicles,
    });
    expect(vehicles(next)[0].wear).toBe(0.5);
  });

  it('see new terrain in the way even when as much old terrain has just gone', () => {
    const b = convoy([ride('car')]);
    const [car] = vehicles(b);
    const at = { x: car.x, y: car.y, r: 60, rating: 5, seed: 3 };
    const fire: Field = { kind: 'fire', element: '火', ...at };
    b.city.addField(fire);
    const before = driveOptions(b, car).ends.length;
    // The fire burns out as crags go up: one field gone, one field new.
    b.city.endField(fire);
    b.city.addField({ kind: 'crags', element: '山', ...at });
    expect(driveOptions(b, car).ends.length).toBeLessThan(before);
  });
});
