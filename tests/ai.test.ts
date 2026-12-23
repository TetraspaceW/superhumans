import { describe, expect, it } from 'vitest';
import { planFor, runUnit, aiTurn } from '../src/battle/ai';
import {
  awarenessOf, beginTurn, blips, createBattle, dist, doAction, endTurn, findStandable, hazardAt, reachDist, riders, unitStats, updateSightings, visibleTo,
  type Ride,
} from '../src/battle/rules';
import type { Battle, Unit } from '../src/battle/types';
import type { Element } from '../src/core/elements';
import { gearKind, gearPower, generateMook, generatePower, type Hero } from '../src/core/generate';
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
    // Park the empty jet right near the enemy while the hero was last seen out of sight in the opposite direction.
    spark.aboard = undefined;
    place(b, goon, v, 35, 0);
    place(b, spark, goon, 1_200, 0);
    updateSightings(b);
    b.lastSeen[1].set(spark.id, { x: spark.x, y: spark.y, turn: b.turn });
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

  it('values Heaven sure-hit against known high-dodge Movers and Shock against unstunned threats', () => {
    const b = battle(
      [person('Versatile', [['Blaster', 4, '天'], ['Blaster', 4, '山']])],
      [person('Zip', [['Mover', 8, '風']])],
    );
    const [vers, zip] = b.units;
    place(b, zip, vers, 35, 0);
    // Before analyzing Zip, Versatile respects fog of war and doesn't know Zip's hidden Mover dodge.
    expect(planFor(b, vers)?.action?.element).toBe('山');
    // Once analyzed (or Mover is known), Versatile switches to Heaven sure-hit.
    zip.analyzed = true;
    expect(planFor(b, vers)?.action?.element).toBe('天');

    const b2 = battle(
      [person('Tactician', [['Blaster', 4, '雷'], ['Blaster', 4, '風']])],
      [person('Boss', [['Brute', 6, '山']])],
    );
    const [tac, boss] = b2.units;
    place(b2, boss, tac, 30, 0);
    expect(planFor(b2, tac)?.action?.element).toBe('雷');
  });

  it('offsets AoE placement to catch multiple enemies and avoid friendly fire', () => {
    const b = battle(
      [person('Quake', [['Shaker', 4, '火']]), person('Buddy', [['Brute', 4, '山']])],
      [person('Foe1', [['Blaster', 4, '山']]), person('Foe2', [['Blaster', 4, '山']])],
    );
    const [shaker, buddy, f1, f2] = b.units;
    // Place f1 and f2 separated by more than R but less than 2*R so midpoint catches both.
    const r = Math.max(1, Math.round(1.5 * Math.pow(10_000 / 1.5, 0.4)));
    place(b, f1, shaker, 20, 0);
    place(b, f2, f1, r + 2, 0);
    place(b, buddy, shaker, -10, 0);
    const planBoth = planFor(b, shaker);
    expect(planBoth?.action?.kind).toBe('aoe');
    const ptBoth = { x: planBoth!.target!.x!, y: planBoth!.target!.y! };
    expect(reachDist(ptBoth, f1)).toBeLessThanOrEqual(planBoth!.action!.radius!);
    expect(reachDist(ptBoth, f2)).toBeLessThanOrEqual(planBoth!.action!.radius!);

    // Now put Buddy right next to Foe1 (and move Foe2 away): Shaker should offset away from Buddy to avoid friendly fire.
    place(b, f2, shaker, 500, 0);
    place(b, buddy, f1, -2, 0);
    const planSafe = planFor(b, shaker);
    expect(planSafe?.action?.kind).toBe('aoe');
    const ptSafe = { x: planSafe!.target!.x!, y: planSafe!.target!.y! };
    expect(reachDist(ptSafe, f1)).toBeLessThanOrEqual(planSafe!.action!.radius!);
    expect(reachDist(ptSafe, buddy)).toBeGreaterThan(planSafe!.action!.radius!);
  });

  it('steps out of a fire hazard even when no visible enemy threatens it', () => {
    const b = battle([person('Walker', [['Blaster', 3, '山']])], [person('Far', [['Brute', 3, '山']])]);
    const [u, far] = b.units;
    place(b, far, u, 2_000, 0);
    b.city.addField({ kind: 'fire', element: '火', x: u.x, y: u.y, r: 4, rating: 4, seed: 1, until: 5 });
    expect(hazardAt(b, u.x, u.y)).toBeTruthy();
    u.acted = true; // already acted, only regroup/fallBack runs
    runUnit(b, u);
    expect(hazardAt(b, u.x, u.y)).toBe(false);
  });

  it('sidesteps around a doorway to get direct sight instead of firing blind', () => {
    const b = battle([person('Shooter', [['Blaster', 4, '山']])], [person('Inside', [['Brute', 4, '山']])]);
    const [shooter, inside] = b.units;
    const bd = buildingsInRect(shooter.x - 250, shooter.y - 250, shooter.x + 250, shooter.y + 250, b.worldSeed).find(
      (k) => k.x1 - k.x0 >= 10 && k.y1 - k.y0 >= 10 && k.doors.length > 0,
    )!;
    const door = bd.doors[0];
    const dx = door.x === bd.x0 ? -1 : door.x === bd.x1 - 1 ? 1 : 0;
    const dy = door.y === bd.y0 ? -1 : door.y === bd.y1 - 1 ? 1 : 0;
    // Place Shooter 2 m outside the doorway and Inside 2 m inside: heard through the door, clear sight from the doorway!
    shooter.x = door.x + dx * 2;
    shooter.y = door.y + dy * 2;
    inside.x = door.x - dx * 2;
    inside.y = door.y - dy * 2;
    expect(awarenessOf(b, shooter, inside)).toBe('heard');
    const ev = runUnit(b, shooter);
    const atkIdx = ev.findIndex((e) => e.t === 'attack' && e.targetId === inside.id);
    const moveIdx = ev.findIndex((e) => e.t === 'move');
    expect(atkIdx).toBeGreaterThan(-1);
    // Shooter moved BEFORE attacking to establish direct sight rather than blind-firing through the closed doorway.
    expect(moveIdx).toBeGreaterThan(-1);
    expect(moveIdx).toBeLessThan(atkIdx);
  });

  it('does not waste a turn vanishing while standing in glare', () => {
    const b = battle([person('Ghost', [['Stranger', 4, '地']])], [person('Foe', [['Brute', 3, '山']])]);
    const [ghost, foe] = b.units;
    place(b, foe, ghost, 40, 0);
    b.city.addField({ kind: 'glare', element: '天', x: ghost.x, y: ghost.y, r: 5, rating: 4, seed: 1, until: 5 });
    expect(planFor(b, ghost)?.action?.kind).not.toBe('vanish');
  });

  it('runs a Recon drone before its Master in aiTurn so the drone scouts first', () => {
    const b = createBattle({
      worldSeed: 1234, seed: 7, center: { x: 1_000, y: 500 },
      player: [{ hero: person('Operator', [['Blaster', 4, '山']]), kit: [gearPower(gearKind('Recon drone')!, 'd1')] }],
      enemy: [{ hero: person('Target', [['Brute', 4, '山']]) }],
    });
    const op = b.units.find((u) => u.name === 'Operator')!;
    const tgt = b.units.find((u) => u.name === 'Target')!;
    // With Target unseen far away, Operator launches the Recon drone; on the next turn the drone scouts before Operator acts.
    place(b, tgt, op, 1_200, 0);
    const launch = planFor(b, op)!;
    expect(launch.action?.kind).toBe('summon');
    doAction(b, op, launch.action!, {});
    const drone = b.units.find((u) => u.kind === 'minion' && u.ownerId === op.id)!;
    beginTurn(b, 0);
    const order: string[] = [];
    for (const ev of aiTurn(b, 0)) {
      const id = ev.find((e) => 'id' in e)?.id;
      if (id) order.push(id);
    }
    expect(order.indexOf(drone.id)).toBeLessThan(order.indexOf(op.id));
  });

  it('short-aims Shaker AoEs inside radius R to hit enemies beyond center range without moving', () => {
    const b = battle(
      [person('Tremor', [['Shaker', 3, '地']]), person('Spotter', [['Thinker', 5, '山']])],
      [person('Target', [['Brute', 4, '山']])],
    );
    const [shaker, spotter, target] = b.units;
    shaker.moveLeft = 0; // cannot move closer: must short-aim to reach Target
    place(b, target, shaker, 10, 0);
    updateSightings(b);
    const probe = planFor(b, shaker)!;
    expect(probe.action?.kind).toBe('aoe');
    const range = probe.action!.range;
    const radius = probe.action!.radius!;
    // Place Target beyond center range `range` but within `range + radius - 1`; Spotter gives team visibility.
    const step = range + Math.max(1, Math.min(radius - 1, Math.floor(radius / 2)));
    const spot = findStandable(
      b, target, shaker.x + step, shaker.y, 12,
      (x, y) => b.city.cell(x, y).kind === 'open' && dist(shaker, { x, y }) > range && dist(shaker, { x, y }) <= range + radius - 1,
    )!;
    target.x = spot.x;
    target.y = spot.y;
    place(b, spotter, target, 0, radius + 5);
    updateSightings(b);
    expect(visibleTo(b, shaker.team, target)).toBe(true);
    const plan = planFor(b, shaker);
    expect(plan?.action?.kind).toBe('aoe');
    const pt = { x: plan!.target!.x!, y: plan!.target!.y! };
    expect(dist(shaker, pt)).toBeLessThanOrEqual(range);
    expect(reachDist(pt, target)).toBeLessThanOrEqual(radius);
  });

  it('picks a hazard-free adjacent square for melee attacks instead of stepping into fire', () => {
    const b = battle([person('Brawler', [['Brute', 4, '山']])], [person('Foe', [['Blaster', 3, '山']])]);
    const [brawler, foe] = b.units;
    place(b, foe, brawler, 5, 0);
    // Drop a small fire right on the closest adjacent square between Brawler and Foe.
    const hotX = foe.x - Math.sign(foe.x - brawler.x);
    const hotY = foe.y;
    b.city.addField({ kind: 'fire', element: '火', x: hotX, y: hotY, r: 1, rating: 4, seed: 1, until: 5 });
    expect(hazardAt(b, hotX, hotY)).toBeTruthy();
    const plan = planFor(b, brawler);
    expect(plan?.action?.kind).toBe('melee');
    expect(plan?.approach).toBeTruthy();
    expect(hazardAt(b, plan!.approach!.x, plan!.approach!.y)).toBe(false);
  });

  it('does not stall a Thinker on pure-recon Analyze when no linked allies can follow up', () => {
    const b = battle(
      [person('Seer', [['Thinker', 6, '火']])],
      [
        person('F1', [['Brute', 4, '山']]), person('F2', [['Brute', 4, '山']]),
        person('F3', [['Brute', 4, '山']]), person('F4', [['Brute', 4, '山']]),
        person('F5', [['Brute', 4, '山']]), person('F6', [['Brute', 4, '山']]),
        person('F7', [['Brute', 4, '山']]), person('F8', [['Brute', 4, '山']]),
      ],
    );
    const [seer, ...foes] = b.units;
    // Place 8 unseen enemies far away inside Thinker blip range; Seer is alone so zero follow-up exists.
    for (let i = 0; i < foes.length; i++) place(b, foes[i], seer, 250 + i * 2, 0);
    updateSightings(b);
    const plan = planFor(b, seer);
    // Pure-recon Analyze must stay below 1.0 so tryAct advances first before scanning.
    if (plan?.action?.kind === 'analyze') expect(plan.score).toBeLessThan(1);
  });

  it('respects fog of war for hidden Thinker powers and unseen enemy positions', () => {
    // 1. Stranger does not peek at an unanalyzed enemy's hidden Thinker rating when deciding whether to vanish.
    const b = battle([person('Ghost', [['Stranger', 4, '地']])], [person('Watcher', [['Thinker', 6, '山']])]);
    const [ghost, watcher] = b.units;
    place(b, watcher, ghost, 40, 0);
    updateSightings(b);
    expect(planFor(b, ghost)?.action?.kind).toBe('vanish');
    // Once Watcher is analyzed, Ghost knows Watcher can pinpoint it and skips wasting a turn vanishing.
    watcher.analyzed = true;
    expect(planFor(b, ghost)?.action?.kind).not.toBe('vanish');

    // 2. Without visibility, blips, or lastSeen, a unit sweeps toward battle center instead of cheating toward unseen foes.
    const b2 = battle([person('Scout', [['Striker', 3, '山']])], [person('Hidden', [['Brute', 3, '山']])]);
    const [scout, hidden] = b2.units;
    place(b2, scout, b2.center, -100, 0);
    place(b2, hidden, b2.center, -1_500, 0); // far west of Scout, opposite direction from center!
    b2.lastSeen[0].clear();
    updateSightings(b2);
    expect(visibleTo(b2, 0, hidden)).toBe(false);
    const beforeCenter = dist(scout, b2.center);
    runUnit(b2, scout);
    expect(dist(scout, b2.center)).toBeLessThan(beforeCenter);
  });

  // Two spots on opposite banks of a river, about 105 m apart, with the nearest bridge a walk of 800 m or so away.
  const BANKS = [{ x: 1_344, y: -127 }, { x: 1_299, y: -32 }];

  it('goes round by the bridge to get at someone over the river, rather than stand on the bank', () => {
    const b = battle([person('Anvil', [['Brute', 4, '地']])], [person('Wall', [['Brute', 5, '山']])]);
    const [anvil, wall] = b.units;
    Object.assign(anvil, BANKS[0]);
    Object.assign(wall, BANKS[1]);
    updateSightings(b);
    expect(visibleTo(b, 0, wall)).toBe(true);
    // Wall stays put. It's 800 m at 131 m or less a turn, holding back out of reach for a turn or two at the end.
    let hit = false;
    for (let turn = 0; turn < 16 && !hit; turn++) {
      hit = runUnit(b, anvil).some((e) => e.t === 'attack' && e.targetId === wall.id);
      beginTurn(b, 1);
      beginTurn(b, 0);
    }
    expect(hit).toBe(true);
  });

  it('keeps searching when the next place to look is over the river', () => {
    const b = battle([person('Anvil', [['Brute', 4, '地']])], [person('Wisp', [['Stranger', 6, '風']])]);
    const [anvil, wisp] = b.units;
    Object.assign(wisp, { x: 9_000, y: 9_000, hidden: true });
    updateSightings(b);
    b.lastSeen[0].clear();
    b.lastSeen[0].set(wisp.id, { ...BANKS[1], turn: 1 });
    Object.assign(anvil, BANKS[0]);
    let still = 0;
    for (let turn = 0; turn < 25; turn++) {
      const at = { x: anvil.x, y: anvil.y };
      runUnit(b, anvil);
      if (anvil.x === at.x && anvil.y === at.y) still++;
      beginTurn(b, 1);
      beginTurn(b, 0);
    }
    expect(still).toBeLessThanOrEqual(1);
    expect(b.lastSeen[0].has(wisp.id)).toBe(false);
  });

  it('flies in and shoots, rather than fly all that way for a punch', () => {
    const b = battle([person('Flare', [['Blaster', 6, '風'], ['Mover', 5, '風']])], [person('Tremor', [['Breaker', 5, '地']])]);
    const [flare, tremor] = b.units;
    Object.assign(flare, { x: 379, y: 63 });
    // Behind buildings, but it's just made itself heard.
    Object.assign(tremor, { x: 1_619, y: 944, revealed: 1 });
    updateSightings(b);
    expect(visibleTo(b, 0, tremor)).toBe(true);
    expect(planFor(b, flare)?.action?.kind).toBe('ranged');
  });

  it("searches the whole of the square a Thinker senses someone in, not just the middle", () => {
    const b = battle(
      [person('Oracle', [['Thinker', 8, '天']]), person('Swift', [['Mover', 6, '風']])], [person('Wisp', [['Stranger', 6, '風']])],
    );
    const [oracle, swift, wisp] = b.units;
    Object.assign(wisp, { x: oracle.x + 6_000, y: oracle.y });
    updateSightings(b);
    const [square] = blips(b, 0);
    const middle = { x: square.x + Math.floor(square.size / 2), y: square.y + Math.floor(square.size / 2) };
    Object.assign(swift, middle);
    expect(blips(b, 0)[0]).toMatchObject({ x: square.x, y: square.y });
    runUnit(b, swift);
    expect(dist(swift, middle)).toBeGreaterThan(50);
  });
});
