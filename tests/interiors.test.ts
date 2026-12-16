import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { DOOR_SOAK, PARTITION_HP, PARTITION_SOAK, PLAN_S, Part, buildingsInBlock, onRing, partAt, planOf, roomAt, type Building } from '../src/world/city';
import { PART_COLOR, baseColor } from '../src/world/terrain';
import { castFlight, findPath, lineOfFire, lineOfSight, stepCost, walkPath } from '../src/battle/nav';
import { actionsFor, createBattle, doAction, moveProfile, targetError } from '../src/battle/rules';
import type { Battle, BattleEvent, P, Unit } from '../src/battle/types';

const SEED = 1234;
let n = 0;
const Pw = (cls: PowerClass, rating: number, element: Element = '山'): Power => ({ id: `p${n++}`, cls, rating, element, desc: '' });
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/** The buildings in a sample of the blocks downtown and in the suburbs west of it. */
function buildings(): Building[] {
  const out: Building[] = [];
  for (let bx = -200; bx < 60; bx += 5) for (let by = -30; by < 30; by += 5) out.push(...buildingsInBlock(bx, by, SEED));
  return out;
}

/**
 * An inner wall cell of this `part` with a room either side of it along its
 * row, at least `room` cells of floor each way: (x, y) is the wall.
 */
function findWall(part: Part, room = 4): { bd: Building; x: number; y: number } {
  for (const bd of buildings()) {
    if (bd.house) continue;
    for (let y = bd.y0 + 1; y < bd.y1 - 1; y++) {
      for (let x = bd.x0 + room + 1; x < bd.x1 - room - 1; x++) {
        if (partAt(bd, x, y) !== part || onRing(bd, x, y)) continue;
        let ok = true;
        for (let d = 1; d <= room && ok; d++) ok = partAt(bd, x - d, y) === Part.Floor && partAt(bd, x + d, y) === Part.Floor;
        if (ok) return { bd, x, y };
      }
    }
  }
  throw new Error('no such wall');
}

function setup(...heroes: Hero[]): { b: Battle; units: Unit[] } {
  const [me, foe, ...rest] = heroes;
  const b = createBattle({ worldSeed: SEED, seed: 7, center: { x: 3_000, y: 3_000 }, player: [me, ...rest].map((hero) => ({ hero })), enemy: [{ hero: foe }] });
  return { b, units: b.units };
}

const place = (u: Unit, p: P) => {
  u.x = p.x;
  u.y = p.y;
};

describe('floor plans', () => {
  it('split buildings into rooms you can walk between, with nothing in front of the doors', () => {
    let partitions = 0;
    let bearing = 0;
    let wrong = 0;
    const houseRooms = new Set<number>();
    let offices = 0;
    let bigOffices = 0;
    for (const bd of buildings()) {
      const plan = planOf(bd);
      const w = bd.x1 - bd.x0;
      const at = (x: number, y: number) => (y - bd.y0) * w + x - bd.x0;
      if (bd.house) houseRooms.add(plan.rooms.length);
      else if (offices++, plan.rooms.length >= 6) bigOffices++;
      // From the first front door, every floor cell and doorway can be reached.
      const seen = new Uint8Array(w * (bd.y1 - bd.y0));
      const todo: P[] = [bd.doors[0]];
      seen[at(bd.doors[0].x, bd.doors[0].y)] = 1;
      while (todo.length) {
        const c = todo.pop()!;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = c.x + dx;
          const y = c.y + dy;
          if (x < bd.x0 || y < bd.y0 || x >= bd.x1 || y >= bd.y1 || seen[at(x, y)]) continue;
          const part = partAt(bd, x, y);
          if (part !== Part.Floor && part !== Part.Door) continue;
          seen[at(x, y)] = 1;
          todo.push({ x, y });
        }
      }
      for (let y = bd.y0; y < bd.y1; y++) {
        for (let x = bd.x0; x < bd.x1; x++) {
          const part = partAt(bd, x, y);
          if ((part === Part.Floor || part === Part.Door) && !seen[at(x, y)]) wrong++;
          if (part === Part.Floor && roomAt(bd, x, y) < 0) wrong++;
          if (part === Part.Partition) partitions++;
          if (part === Part.Wall && !onRing(bd, x, y)) bearing++;
          if (onRing(bd, x, y) && part !== Part.Wall && part !== Part.Door) wrong++;
        }
      }
      // Straight in through a front door is always floor.
      for (const d of bd.doors) {
        const x = d.x === bd.x0 ? d.x + 1 : d.x === bd.x1 - 1 ? d.x - 1 : d.x;
        const y = d.y === bd.y0 ? d.y + 1 : d.y === bd.y1 - 1 ? d.y - 1 : d.y;
        if (partAt(bd, x, y) !== Part.Floor) wrong++;
      }
    }
    expect(wrong).toBe(0);
    expect([...houseRooms].sort()).toEqual([2, 3]);
    expect(bigOffices).toBeGreaterThan(offices / 2);
    // Most walls inside are partitions; some hold the building up.
    expect(partitions).toBeGreaterThan(2 * bearing);
    expect(bearing).toBeGreaterThan(0);
  });

  it('come out the same every time a building is worked out afresh', () => {
    for (const bd of buildings().slice(0, 300)) {
      const again = { ...bd, doors: [...bd.doors] };
      expect(planOf(again).parts).toEqual(planOf(bd).parts);
    }
  });

  it('are drawn close in exactly where the rules have them', () => {
    const drawn = new Set(PART_COLOR);
    for (const bd of buildings().slice(0, 60)) {
      for (let y = bd.y0; y < bd.y1; y++) {
        for (let x = bd.x0; x < bd.x1; x++) {
          const part = partAt(bd, x, y);
          const color = baseColor(x + 0.5, y + 0.5, SEED, PLAN_S);
          if (part === Part.Floor ? drawn.has(color) : color !== PART_COLOR[part]) throw new Error(`part ${part} at ${x}, ${y} drawn as ${color.toString(16)}`);
        }
      }
    }
  });

  it('stay under their roofs when floor plans are off, however close in', () => {
    for (const bd of buildings().slice(0, 60)) {
      for (let y = bd.y0; y < bd.y1; y++) {
        for (let x = bd.x0; x < bd.x1; x++) {
          const roof = baseColor(x + 0.5, y + 0.5, SEED, 1);
          expect(baseColor(x + 0.5, y + 0.5, SEED, PLAN_S, 0, false)).toBe(roof);
          expect(baseColor(x + 0.5, y + 0.5, SEED, PLAN_S / 4, 0, false)).toBe(roof);
        }
      }
    }
  });
});

describe('clearing rooms', () => {
  it('a partition hides the next room, but a shot goes straight through it', () => {
    const { b, units: [u, v] } = setup(H('Gunner', Pw('Blaster', 4)), H('Lurker', Pw('Striker', 2)));
    const { x, y } = findWall(Part.Partition);
    place(u, { x: x - 3, y });
    place(v, { x: x + 3, y });
    expect(lineOfSight(b.city, u, v)).toBe(false);
    expect(lineOfFire(b.city, u, v)).toBe(true);
    // Once someone has spotted them (or heard them), the shot can be taken through the wall.
    v.revealed = 1;
    const blast = actionsFor(b, u).find((a) => a.kind === 'ranged')!;
    expect(targetError(b, u, blast, { unit: v })).toBeNull();
    // Their own room is open to them.
    expect(lineOfSight(b.city, u, { x: x - 1, y })).toBe(true);
  });

  it('a partition or a door soaks up a share of a shot through it', () => {
    for (const part of [Part.Partition, Part.Door]) {
      const { b, units: [u, v] } = setup(H('Gunner', Pw('Blaster', 4), Pw('Thinker', 2)), H('Lurker', Pw('Striker', 2)));
      const { x, y } = findWall(part);
      place(u, { x: x - 3, y });
      place(v, { x: x + 3, y });
      v.statuses.push({ kind: 'stun', turns: 1, value: 0 });
      const ev = doAction(b, u, actionsFor(b, u).find((a) => a.kind === 'ranged')!, { unit: v });
      const hit = ev.find((e): e is Extract<BattleEvent, { t: 'damage' }> => e.t === 'damage' && e.id === v.id)!;
      expect(b.city.damageAt(x, y)).toBeCloseTo(hit.cover!);
      const expectedSoak = part === Part.Door ? DOOR_SOAK : PARTITION_SOAK;
      expect(hit.cover! / (hit.cover! + hit.amount / (hit.crit ? 1.75 : 1))).toBeCloseTo(expectedSoak);
      expect(b.log.some((l) => l.includes(`(the ${part === Part.Door ? 'door' : 'partition'} in the way took`))).toBe(true);
    }
  });

  it('a load-bearing wall stops shots as well as sight', () => {
    const { b, units: [u, v] } = setup(H('Gunner', Pw('Blaster', 4)), H('Lurker', Pw('Striker', 2)));
    const { x, y } = findWall(Part.Wall);
    place(u, { x: x - 3, y });
    place(v, { x: x + 3, y });
    expect(lineOfSight(b.city, u, v)).toBe(false);
    expect(lineOfFire(b.city, u, v)).toBe(false);
    v.revealed = 1;
    const blast = actionsFor(b, u).find((a) => a.kind === 'ranged')!;
    expect(targetError(b, u, blast, { unit: v })).toBe('No line of fire');
  });

  it("from a doorway you can see into the rooms either side; from either room, you can't see through it", () => {
    const { b } = setup(H('A', Pw('Striker', 2)), H('B', Pw('Striker', 2)));
    const { x, y } = findWall(Part.Door, 3);
    const door = { x, y };
    const west = { x: x - 3, y };
    const east = { x: x + 3, y };
    expect(lineOfSight(b.city, door, west)).toBe(true);
    expect(lineOfSight(b.city, door, east)).toBe(true);
    expect(lineOfSight(b.city, west, east)).toBe(false);
    expect(lineOfFire(b.city, west, east)).toBe(true);
  });

  it('walkers go through the doorways; a Brute crashes through partitions, but not the walls holding the building up', () => {
    const { b, units: [u] } = setup(H('Walker', Pw('Striker', 2)), H('B', Pw('Striker', 2)));
    const part = findWall(Part.Partition);
    const walker = moveProfile(u);
    expect(stepCost(b.city, walker, part.x, part.y)).toBe(0);
    const route = findPath(b.city, walker, { x: part.x - 3, y: part.y }, { x: part.x + 3, y: part.y }, 500)!;
    expect(route).not.toBeNull();
    expect(route.breaks.length).toBe(0);
    const { cells } = walkPath(b.city, walker, route, route.cost);
    expect(cells.some((c) => partAt(part.bd, c.x, c.y) === Part.Door)).toBe(true);
    const brute = moveProfile({ ...u, powers: [Pw('Brute', 3)] });
    expect(stepCost(b.city, brute, part.x, part.y)).toBeGreaterThan(0);
    const bearing = findWall(Part.Wall);
    expect(stepCost(b.city, brute, bearing.x, bearing.y)).toBe(0);
  });

  it('a partition can be punched through, and then you can see through the hole', () => {
    const { b, units: [u, v] } = setup(H('Striker', Pw('Striker', 3)), H('Lurker', Pw('Striker', 2)));
    const { bd, x, y } = findWall(Part.Partition);
    place(u, { x: x - 1, y });
    place(v, { x: x + 3, y });
    expect(b.city.cell(x, y)).toMatchObject({ kind: 'wall', partition: true });
    const punch = actionsFor(b, u).find((a) => a.kind === 'melee')!;
    const breaches: P[] = [];
    for (let i = 0; i < 10 && b.city.cell(x, y).kind === 'wall'; i++) {
      u.acted = false;
      for (const e of doAction(b, u, punch, { x, y })) if (e.t === 'breach') breaches.push({ x: e.x, y: e.y });
    }
    expect(b.city.cell(x, y).kind).toBe('hole');
    expect(breaches).toEqual([{ x, y }]);
    expect(b.city.inside(x, y)?.id).toBe(bd.id);
    expect(b.log.some((l) => l.includes('hits a partition'))).toBe(true);
    expect(lineOfSight(b.city, u, v)).toBe(true);
  });

  it('a flung body crashes through a partition, but is stopped by a load-bearing wall', () => {
    const { b, units: [u] } = setup(H('A', Pw('Striker', 2)), H('B', Pw('Striker', 2)));
    const part = findWall(Part.Partition);
    const prof = moveProfile(u);
    const through = castFlight(b.city, prof, { x: part.x - 2, y: part.y }, { x: part.x + 3, y: part.y }, 5, 200);
    expect(through.hits).toEqual([{ at: { x: part.x, y: part.y }, force: PARTITION_HP, broke: true }]);
    // Crashing through took force out of the flight, so it lands past the partition but short of the full 5 m.
    expect(through.end).toEqual({ x: part.x + 1, y: part.y });
    const bearing = findWall(Part.Wall);
    const stopped = castFlight(b.city, prof, { x: bearing.x - 2, y: bearing.y }, { x: bearing.x + 3, y: bearing.y }, 5, 200);
    expect(stopped.hits.length).toBe(1);
    expect(stopped.hits[0]).toMatchObject({ at: { x: bearing.x, y: bearing.y }, broke: false });
    expect(stopped.end).toEqual({ x: bearing.x - 1, y: bearing.y });
  });
});
