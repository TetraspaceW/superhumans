import { describe, expect, it } from 'vitest';
import { planFor, runUnit, aiTurn } from '../src/battle/ai';
import { beginTurn, createBattle, dist, endTurn, findStandable, reachDist, riders, unitStats, updateSightings, visibleTo, type Ride } from '../src/battle/rules';
import type { Battle, Unit } from '../src/battle/types';
import type { Element } from '../src/core/elements';
import { generateMook, generatePower, type Hero } from '../src/core/generate';
import type { PowerClass } from '../src/core/powers';
import { makeRng } from '../src/core/rng';
import { buildingsInRect } from '../src/world/city';

let ids = 0;
function person(name: string, powers: [PowerClass, number, Element][]): Hero {
  const rng = makeRng(++ids);
  return { id: `x${ids}`, name, bio: '', powers: powers.map(([cls, r, el]) => generatePower(rng, cls, r, el)) };
}

const car = (): Ride => ({ id: `g${++ids}`, model: 'car', name: 'Car' });
const jet = (): Ride => ({ id: `g${++ids}`, model: 'vtol', name: 'VTOL jet' });
const vehicles = (b: Battle) => b.units.filter((u) => u.kind === 'vehicle');

function battle(player: Hero[], enemy: Hero[], rides?: Ride[]): Battle {
  return createBattle({
    worldSeed: 1234, seed: 7, center: { x: 1_000, y: 500 }, rides,
    player: player.map((hero) => ({ hero })), enemy: enemy.map((hero) => ({ hero })),
  });
}

/** Stand `u` somewhere free about (dx, dy) from `p`. */
function place(b: Battle, u: Unit, p: { x: number; y: number }, dx: number, dy: number): void {
  const at = findStandable(b, u, p.x + dx, p.y + dy, 12, (x, y) => b.city.cell(x, y).kind === 'open')!;
  u.x = at.x;
  u.y = at.y;
}

describe('the AI', () => {
  it('goes for whoever does the most harm, not whoever it can finish off', () => {
    const b = battle([person('Knuckles', [['Striker', 3, '山']])], [generateMook(makeRng(2), 2), person('Flare', [['Blaster', 6, '火']])]);
    const [striker, goon, flare] = b.units;
    place(b, goon, striker, 2, 0);
    place(b, flare, striker, -2, 0);
    // A hit kills the goon outright; it only takes half of what Flare has left. But a goon's punch is nothing to a
    // Blaster 6 that kills someone every turn, and a wound doesn't make Flare hit any softer.
    flare.health = 0.5;
    expect(planFor(b, striker)?.target?.unit).toBe(flare);
  });

  it('hits and runs: after a shot it uses the rest of its move to get out of reach', () => {
    const b = battle([person('Spark', [['Blaster', 4, '火']])], [person('Anvil', [['Brute', 3, '地']])]);
    const [spark, anvil] = b.units;
    place(b, anvil, spark, 40, 0);
    const reach = unitStats(anvil).move + 1;
    expect(reachDist(spark, anvil)).toBeLessThanOrEqual(reach);
    const ev = runUnit(b, spark);
    expect(ev.some((e) => e.t === 'attack' && e.targetId === anvil.id)).toBe(true);
    expect(ev.at(-1)?.t).toBe('move');
    expect(reachDist(spark, anvil)).toBeGreaterThan(reach);
  });

  it('gets out and runs when the car would only slow it down; whoever it does speed up rides on', () => {
    const b = battle([person('Anvil', [['Brute', 4, '地']]), generateMook(makeRng(3), 3)], [person('Wall', [['Brute', 5, '山']])], [car()]);
    const [v] = vehicles(b);
    const [anvil, goon] = riders(b, v);
    const wall = b.units.find((u) => u.team === 1)!;
    expect(unitStats(anvil).move).toBeGreaterThan(unitStats(v).move);
    expect(unitStats(goon).move).toBeLessThan(unitStats(v).move);
    const before = dist(v, wall);
    [...aiTurn(b, 0)];
    expect(anvil.aboard).toBeUndefined();
    expect(dist(anvil, wall)).toBeLessThan(before - unitStats(v).move);
    expect(goon.aboard).toBe(v.id);
  });

  it("gets out once the car has taken it as far as it's going, rather than sit there for good", () => {
    const b = battle([person('Spark', [['Blaster', 4, '火']])], [person('Wall', [['Brute', 5, '山']])], [car()]);
    const [v] = vehicles(b);
    const [spark] = riders(b, v);
    const wall = b.units.find((u) => u.team === 1)!;
    // Wall is indoors, a short drive off: there's no shooting him from the kerb, and the car can't go in.
    const bd = buildingsInRect(v.x - 250, v.y - 250, v.x + 250, v.y + 250, b.worldSeed).find(
      (k) => k.x1 - k.x0 >= 12 && k.y1 - k.y0 >= 12 && dist(v, { x: (k.x0 + k.x1) >> 1, y: (k.y0 + k.y1) >> 1 }) > 80,
    )!;
    const inside = findStandable(b, wall, (bd.x0 + bd.x1) >> 1, (bd.y0 + bd.y1) >> 1, 8, (x, y) => b.city.inside(x, y) === bd)!;
    Object.assign(wall, inside);
    for (let turn = 0; turn < 8 && spark.aboard; turn++) {
      [...aiTurn(b, 0)];
      beginTurn(b, 0);
    }
    expect(spark.aboard).toBeUndefined();
  });

  it("ignores an empty vehicle instead of walking up to it and hanging around", () => {
    const b = battle([person('Spark', [['Striker', 3, '火']])], [generateMook(makeRng(3), 3)], [jet()]);
    const [v] = vehicles(b);
    const [spark] = riders(b, v);
    const goon = b.units.find((u) => u.team === 1)!;
    // Park the empty jet right near the enemy while the hero is out of sight in the opposite direction.
    spark.aboard = undefined;
    place(b, goon, v, 35, 0);
    place(b, spark, goon, 1_200, 0);
    updateSightings(b);
    expect(visibleTo(b, 1, v)).toBe(true);
    expect(visibleTo(b, 1, spark)).toBe(false);
    endTurn(b);
    const before = dist(goon, spark);
    const beforeJet = dist(goon, v);
    runUnit(b, goon);
    // The enemy heads after the hero rather than toward the empty jet.
    expect(dist(goon, spark)).toBeLessThan(before);
    expect(dist(goon, v)).toBeGreaterThan(beforeJet);
  });
});
