import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import {
  BEACH_MARGIN, BLOCK, Part, RIVER_HALF_WIDTH, SEA_LEVEL, SUBURB_IN, Zone, blockZone, buildingAt, buildingsInBlock,
  elevation, hqBlock, hqSpot, isDoor, isPaved, onRing, partAt, planOf, riverValue, type Building,
} from '../src/world/city';
import { GRASS_COST, findPath, flood, lineOfSight, walkPath } from '../src/battle/nav';
import {
  actionsFor, approachAndAct, approachFor, canBreakWalls, canSee, createBattle, doAction, moveProfile, moveUnit, routeTo,
  setAvoidWalls, standError, targetError,
} from '../src/battle/rules';
import type { Battle, Unit } from '../src/battle/types';

const SEED = 1234;
let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山', extra: Partial<Power> = {}): Power => ({ id: `p${n++}`, cls, rating, element, desc: '', ...extra });
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/** A decent-sized office building with open ground on its west and east sides and an unobstructed middle row. */
function findBuilding(b: Battle): Building {
  for (let bx = 5; bx < 60; bx++) {
    for (let by = 5; by < 60; by++) {
      for (const bd of buildingsInBlock(bx, by, SEED)) {
        if (bd.house || bd.x1 - bd.x0 < 20 || bd.y1 - bd.y0 < 20) continue;
        const my = Math.floor((bd.y0 + bd.y1) / 2);
        if (b.city.cell(bd.x0 - 2, my).kind !== 'open' || b.city.cell(bd.x1 + 1, my).kind !== 'open') continue;
        if (partAt(bd, bd.x0, my) !== Part.Wall || partAt(bd, bd.x1 - 1, my) !== Part.Wall) continue;
        let clear = true;
        for (let x = bd.x0 + 1; x < bd.x1 - 1 && clear; x++) {
          if (partAt(bd, x, my) !== Part.Floor) clear = false;
        }
        if (clear) return bd;
      }
    }
  }
  throw new Error('no building found');
}

function setup(me: Hero, foe: Hero): { b: Battle; u: Unit; v: Unit; bd: Building; my: number } {
  const b = createBattle({ worldSeed: SEED, seed: 7, center: { x: 3_000, y: 3_000 }, player: [{ hero: me }], enemy: [{ hero: foe }] });
  const bd = findBuilding(b);
  const my = Math.floor((bd.y0 + bd.y1) / 2);
  const [u, v] = b.units;
  return { b, u, v, bd, my };
}

const place = (u: Unit, x: number, y: number) => {
  u.x = x;
  u.y = y;
};

describe('city layout', () => {
  it('buildings sit inside their blocks with doors on their walls', () => {
    let count = 0;
    for (let bx = -30; bx < 30; bx += 3) {
      for (let by = -30; by < 30; by += 3) {
        const list = buildingsInBlock(bx, by, SEED);
        for (const bd of list) {
          count++;
          expect(bd.x0).toBeGreaterThanOrEqual(bx * BLOCK);
          expect(bd.x1).toBeLessThanOrEqual((bx + 1) * BLOCK);
          expect(bd.doors.length).toBeGreaterThanOrEqual(2);
          for (const d of bd.doors) expect(onRing(bd, d.x, d.y) && isDoor(bd, d.x, d.y)).toBe(true);
          for (const o of list) {
            if (o === bd) continue;
            const overlap = bd.x0 < o.x1 && o.x0 < bd.x1 && bd.y0 < o.y1 && o.y0 < bd.y1;
            expect(overlap).toBe(false);
          }
        }
      }
    }
    expect(count).toBeGreaterThan(100);
  });

  it('places a bespoke Headquarters compound on a dry urban block with a multi-room Citadel', () => {
    for (const seed of [1234, 42, 229, 645, 879, 1511]) {
      const { bx, by } = hqBlock(seed);
      const spot = hqSpot(seed);
      const bd = buildingAt(spot.x, spot.y, seed);
      expect(bd).not.toBeNull();
      expect(bd!.kind).toBe('hq');
      expect(bd!.height).toBeGreaterThanOrEqual(70);
      expect(bd!.doors.length).toBe(8);
      expect(planOf(bd!).rooms.length).toBe(9);
      for (let dx = -40; dx <= 40; dx += 20) {
        for (let dy = -40; dy <= 40; dy += 20) {
          expect(elevation(spot.x + dx, spot.y + dy, seed)).toBeGreaterThanOrEqual(SEA_LEVEL);
          expect(riverValue(spot.x + dx, spot.y + dy, seed, 1)).toBeGreaterThanOrEqual(RIVER_HALF_WIDTH);
        }
      }
      expect(buildingsInBlock(bx, by, seed).length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('buildings in battle', () => {
  it('walls block line of sight, holes open it again', () => {
    const { b, bd, my } = setup(H('A', P('Blaster', 5)), H('B', P('Blaster', 5)));
    const west = { x: bd.x0 - 2, y: my };
    const east = { x: bd.x1 + 1, y: my };
    const inside = { x: bd.x0 + 3, y: my };
    const inside2 = { x: bd.x1 - 4, y: my };
    expect(lineOfSight(b.city, west, east)).toBe(false);
    expect(lineOfSight(b.city, west, inside)).toBe(false);
    expect(lineOfSight(b.city, inside, inside2)).toBe(true);
    b.city.addHit({ x: bd.x0 + 0.5, y: my + 0.5, r: 1, square: true, dmg: 1e9 });
    expect(b.city.cell(bd.x0, my).kind === 'rubble' || b.city.cell(bd.x0, my).kind === 'hole').toBe(true);
    expect(lineOfSight(b.city, west, inside)).toBe(true);
  });

  it('walkers go around buildings; Brutes go through them', () => {
    const { b, u, bd, my } = setup(H('Walker', P('Blaster', 5)), H('B', P('Blaster', 3)));
    const from = { x: bd.x0 - 2, y: my };
    const to = { x: bd.x1 + 1, y: my };
    const straightCost = to.x - from.x;
    const walk = findPath(b.city, moveProfile(u), from, to, 2_000)!;
    expect(walk).not.toBeNull();
    expect(walk.breaks.length).toBe(0);
    // Around the building, or in one door and out another: never a straight line through two walls.
    expect(walk.path.length).toBeGreaterThan(2);
    const brute = { ...u, powers: [P('Brute', 8)] };
    const smash = findPath(b.city, moveProfile(brute), from, to, 2_000)!;
    expect(smash.breaks.length).toBe(2);
    expect(smash.cost).toBe(straightCost + 2 * 2);
    expect(standError(b, u, bd.x0, bd.y0 + 1)).toBe('Wall');
  });

  it('Brutes can be told to path around walls instead of smashing through them, and Breakers only smash if their state grants Brute', () => {
    const { b, u, v, bd, my } = setup(H('Wrecker', P('Brute', 8)), H('Foe', P('Blaster', 3)));
    const from = { x: bd.x0 - 2, y: my };
    const to = { x: bd.x1 + 1, y: my };
    place(u, from.x, from.y);
    place(v, to.x + 1, to.y);
    u.moveLeft = 2_000;
    expect(canBreakWalls(u)).toBe(true);
    expect(canBreakWalls(v)).toBe(false);
    // Movers fly over buildings so the wall-smashing toggle does not apply to them.
    expect(canBreakWalls({ ...u, powers: [P('Brute', 8), P('Mover', 3)] })).toBe(false);
    // A Breaker without a Brute sub-power cannot smash walls even in breaker state.
    const brk = { ...u, powers: [{ ...P('Breaker', 8), sub: [P('Blaster', 6)] }], breaker: false };
    expect(canBreakWalls(brk)).toBe(false);
    brk.breaker = true;
    expect(canBreakWalls(brk)).toBe(false);
    // A Breaker whose breaker state grants Brute can smash walls only once in breaker state.
    const bruteBrk = { ...u, powers: [{ ...P('Breaker', 8), sub: [P('Brute', 7)] }], breaker: false };
    expect(canBreakWalls(bruteBrk)).toBe(false);
    bruteBrk.breaker = true;
    expect(canBreakWalls(bruteBrk)).toBe(true);

    const through = routeTo(b, u, to)!;
    expect(through.breaks.length).toBe(2);

    const ver = b.version;
    setAvoidWalls(b, u, true);
    expect(b.version).toBe(ver + 1);
    const around = routeTo(b, u, to)!;
    expect(around.breaks.length).toBe(0);
    expect(around.path.length).toBeGreaterThan(2);

    // Auto-approach for attacks also respects avoidWalls.
    const melee = actionsFor(b, u).find((a) => a.kind === 'melee')!;
    const app = approachFor(b, u, melee, v)!;
    expect(app.path?.breaks.length).toBe(0);

    // Moving with avoidWalls leaves the building untouched.
    moveUnit(b, u, to, around);
    expect(b.city.hits.length).toBe(0);
    expect(b.city.cell(bd.x0, my).kind).toBe('wall');

    // Deliberately attacking a wall still works even with avoidWalls enabled.
    place(u, bd.x0 - 1, my);
    doAction(b, u, melee, { x: bd.x0, y: my });
    expect(['hole', 'rubble']).toContain(b.city.cell(bd.x0, my).kind);
  });

  it('hiding inside: hidden from sight, but heard up close and seen by Thinkers', () => {
    const { b, u, v, bd, my } = setup(H('Watcher', P('Blaster', 4)), H('Hider', P('Striker', 4)));
    place(v, bd.x0 + 4, my);
    place(u, bd.x0 - 30, my);
    expect(canSee(b, u, v)).toBe(false);
    place(u, bd.x0 - 1, my); // right outside the wall: close enough to hear
    expect(canSee(b, u, v)).toBe(true);
    place(u, bd.x0 - 30, my);
    u.powers = [P('Thinker', 3)];
    expect(canSee(b, u, v)).toBe(true);
  });

  it('Blasters need a clear line of fire', () => {
    const { b, u, v, bd, my } = setup(H('Gunner', P('Blaster', 6)), H('Hider', P('Striker', 4)));
    place(v, bd.x0 + 4, my);
    place(u, bd.x0 - 3, my); // can hear them, can't shoot them
    const blast = actionsFor(b, u).find((a) => a.kind === 'ranged')!;
    expect(targetError(b, u, blast, { unit: v })).toBe('No line of fire');
  });

  it('Blasters step round a corner for a clear shot', () => {
    const b = createBattle({ worldSeed: SEED, seed: 7, center: { x: 3_000, y: 3_000 }, player: [{ hero: H('Gunner', P('Blaster', 3)) }], enemy: [{ hero: H('Target', P('Striker', 3)) }] });
    const [u, v] = b.units;
    // A building with open ground all along its north side.
    const open = (x: number, y: number) => b.city.cell(x, y).kind === 'open' && !b.city.isWater(x, y);
    let bd: Building | undefined;
    for (let bx = 25; bx < 40 && !bd; bx++) {
      for (let by = 25; by < 40 && !bd; by++) {
        for (const c of buildingsInBlock(bx, by, SEED)) {
          if (c.x1 - c.x0 < 20) continue;
          let clear = open(c.x0 - 2, c.y0) && open(c.x0 - 2, c.y0 + 1) && open(c.x0 - 2, c.y0 + 2);
          for (let x = c.x0 - 3; x <= c.x1 + 3 && clear; x++) for (let y = c.y0 - 4; y < c.y0; y++) clear &&= open(x, y);
          if (clear) bd = c;
        }
      }
    }
    if (!bd) throw new Error('no building found');
    // Off the north-east corner, with the building between them; a few steps north clears it.
    place(v, bd.x1 + 3, bd.y0 - 3);
    place(u, bd.x0 - 2, bd.y0 + 2);
    v.revealed = 1; // spotted by someone else
    const blast = actionsFor(b, u).find((a) => a.kind === 'ranged')!;
    expect(targetError(b, u, blast, { unit: v })).toBe('No line of fire');
    const at = approachFor(b, u, blast, v)!;
    expect(at).not.toBeNull();
    expect(at.path!.cost).toBeLessThanOrEqual(3);
    moveUnit(b, u, at, at.path);
    expect(targetError(b, u, blast, { unit: v })).toBeNull();
  });

  it('Brutes punch holes in walls', () => {
    const { b, u, bd, my } = setup(H('Wrecker', P('Brute', 6)), H('B', P('Blaster', 3)));
    place(u, bd.x0 - 1, my);
    const smash = actionsFor(b, u).find((a) => a.kind === 'melee')!;
    expect(b.city.cell(bd.x0, my).kind).toBe('wall');
    doAction(b, u, smash, { x: bd.x0, y: my });
    expect(['hole', 'rubble']).toContain(b.city.cell(bd.x0, my).kind);
  });

  it('Shakers bring buildings down on the people inside', () => {
    const { b, u, v, bd, my } = setup(H('Quaker', P('Shaker', 10, '地')), H('Hider', P('Brute', 10)));
    const mx = Math.floor((bd.x0 + bd.x1) / 2);
    place(v, mx, my);
    place(u, bd.x0 - 200, my);
    const hpBefore = v.health;
    const shake = actionsFor(b, u).find((a) => a.kind === 'aoe')!;
    const ev = doAction(b, u, shake, { x: mx, y: my });
    expect(b.city.collapsed(bd)).toBe(true);
    expect(ev.some((e) => e.t === 'collapse')).toBe(true);
    expect(b.log.some((l) => l.includes('caught in the collapse'))).toBe(true);
    expect(v.health).toBeLessThan(hpBefore);
  });

  it('walking on the sidewalk is faster than walking on the grass', () => {
    const b = createBattle({ worldSeed: SEED, seed: 7, center: { x: 10_000, y: 10_000 }, player: [{ hero: H('Walker', P('Blaster', 3)) }], enemy: [{ hero: H('B', P('Blaster', 3)) }] });
    const prof = moveProfile(b.units[0]);
    // Find a dry suburban block whose west sidewalk and adjacent grass strip are clear of houses.
    let ox = 0;
    let oy = 0;
    let found = false;
    for (let bx = 50; bx < 180 && !found; bx++) {
      for (let by = 50; by < 180 && !found; by++) {
        if (blockZone(bx, by, SEED) !== Zone.Suburb) continue;
        const x0 = bx * BLOCK;
        const y0 = by * BLOCK;
        let ok = true;
        for (let dy = 10; dy <= 35 && ok; dy++) {
          for (let dx = 4; dx <= 11 && ok; dx++) {
            if (b.city.cell(x0 + dx, y0 + dy).kind !== 'open' || b.city.isWater(x0 + dx, y0 + dy)) ok = false;
          }
        }
        for (let dx = 1; dx <= 5 && ok; dx++) {
          if (isPaved(x0 + SUBURB_IN + dx, y0 + 20, SEED)) ok = false;
        }
        if (ok && isPaved(x0 + SUBURB_IN - 1, y0 + 20, SEED) && !isPaved(x0 + SUBURB_IN + 2, y0 + 20, SEED)) {
          ox = x0;
          oy = y0;
          found = true;
        }
      }
    }
    expect(found).toBe(true);
    const sx = ox + SUBURB_IN - 1; // sidewalk
    const gx = ox + SUBURB_IN + 2; // grass yard just inside the block
    const sidewalk = findPath(b.city, prof, { x: sx, y: oy + 12 }, { x: sx, y: oy + 32 }, 100)!;
    expect(sidewalk.cost).toBe(20);
    // Walking straight through grass for 8 m (far from sidewalk or short hop across grass) costs GRASS_COST per metre.
    const shortGrass = findPath(b.city, prof, { x: ox + SUBURB_IN + 1, y: oy + 20 }, { x: ox + SUBURB_IN + 5, y: oy + 20 }, 100)!;
    expect(shortGrass.cost).toBe(4 * GRASS_COST);
    // Going 20 m along the grass edge is cheaper by stepping onto the sidewalk than slogging straight through grass.
    const yard = findPath(b.city, prof, { x: gx, y: oy + 12 }, { x: gx, y: oy + 32 }, 100)!;
    expect(yard.cost).toBeLessThan(20 * GRASS_COST);
    expect(yard.cost).toBeGreaterThan(sidewalk.cost);
    // Flood reach matches findPath accurately on mixed sidewalk/grass terrain.
    const f = flood(b.city, prof, { x: gx, y: oy + 12 }, 30);
    expect(f.cost[(oy + 32 - f.y0) * f.size + (gx - f.x0)]).toBeCloseTo(yard.cost, 9);
  });
});

describe('long walks', () => {
  // Find open countryside: dry, unpaved, building-free fields for 1.5 km east and 1 km north, with no road near enough to help.
  const findOpenFields = (): { x: number; y: number } => {
    for (let gx = 20_000; gx <= 42_000; gx += 1_000) {
      for (let gy = -35_000; gy <= 25_000; gy += 1_000) {
        if (blockZone(Math.floor(gx / BLOCK), Math.floor(gy / BLOCK), SEED) !== Zone.Rural) continue;
        let ok = true;
        for (let bx = Math.floor((gx - 200) / BLOCK); bx <= Math.floor((gx + 1_700) / BLOCK) && ok; bx++) {
          for (let by = Math.floor((gy - 200) / BLOCK); by <= Math.floor((gy + 200) / BLOCK) && ok; by++) {
            if (blockZone(bx, by, SEED) !== Zone.Rural || buildingsInBlock(bx, by, SEED).length > 0) ok = false;
          }
        }
        for (let bx = Math.floor((gx - 200) / BLOCK); bx <= Math.floor((gx + 200) / BLOCK) && ok; bx++) {
          for (let by = Math.floor((gy - 1_200) / BLOCK); by <= Math.floor((gy + 200) / BLOCK) && ok; by++) {
            if (blockZone(bx, by, SEED) !== Zone.Rural || buildingsInBlock(bx, by, SEED).length > 0) ok = false;
          }
        }
        for (let dx = -100; dx <= 1_600 && ok; dx += 8) {
          for (let dy = -100; dy <= 100 && ok; dy += 20) {
            if (elevation(gx + dx, gy + dy, SEED) < SEA_LEVEL + 0.02 || riverValue(gx + dx, gy + dy, SEED, 1) < RIVER_HALF_WIDTH + 0.02 || isPaved(gx + dx, gy + dy, SEED)) ok = false;
          }
        }
        for (let dy = -1_100; dy <= 100 && ok; dy += 8) {
          for (let dx = -100; dx <= 100 && ok; dx += 20) {
            if (elevation(gx + dx, gy + dy, SEED) < SEA_LEVEL + 0.02 || riverValue(gx + dx, gy + dy, SEED, 1) < RIVER_HALF_WIDTH + 0.02 || isPaved(gx + dx, gy + dy, SEED)) ok = false;
          }
        }
        if (ok) return { x: gx + 50, y: gy + 50 };
      }
    }
    throw new Error('no open countryside found');
  };
  const FIELDS = findOpenFields();
  const fields = (): { b: Battle; u: Unit; v: Unit } => {
    const b = createBattle({ worldSeed: SEED, seed: 7, center: FIELDS, player: [{ hero: H('Wrecker', P('Brute', 6)) }], enemy: [{ hero: H('Foe', P('Blaster', 3)) }] });
    const [u, v] = b.units;
    place(u, FIELDS.x, FIELDS.y);
    u.moveLeft = 3_000;
    return { b, u, v };
  };

  it('someone with a 3 km move can be ordered kilometres across the fields, by the cheapest route', () => {
    const { b, u } = fields();
    expect(blockZone(Math.floor(FIELDS.x / BLOCK), Math.floor(FIELDS.y / BLOCK), SEED)).toBe(Zone.Rural);
    for (const to of [{ x: FIELDS.x + 1_500, y: FIELDS.y }, { x: FIELDS.x, y: FIELDS.y - 1_000 }]) {
      const d = Math.max(Math.abs(to.x - u.x), Math.abs(to.y - u.y));
      const route = routeTo(b, u, to)!;
      expect(route).not.toBeNull();
      expect(route.cost).toBe(d * GRASS_COST);
      // The route really goes there, for what it says it costs.
      const walked = walkPath(b.city, moveProfile(u), route, Infinity);
      expect(walked.cells.at(-1)).toEqual(to);
      expect(walked.result.cost).toBe(route.cost);
    }
    const to = { x: FIELDS.x + 1_500, y: FIELDS.y };
    moveUnit(b, u, to, routeTo(b, u, to));
    expect(u.moveLeft).toBe(3_000 - 1_500 * GRASS_COST);
  });

  it('and can be sent to hit someone a kilometre away', () => {
    const { b, u, v } = fields();
    place(v, FIELDS.x + 1_200, FIELDS.y);
    const melee = actionsFor(b, u).find((a) => a.kind === 'melee')!;
    expect(approachFor(b, u, melee, v, true)).not.toBeNull();
    approachAndAct(b, u, melee, { unit: v }, true);
    expect(Math.max(Math.abs(u.x - v.x), Math.abs(u.y - v.y))).toBe(1);
  });
});

describe('shorelines', () => {
  it('no building stands on the beach or in the water', () => {
    let coastal = 0;
    const bad: string[] = [];
    for (let bx = -300; bx < 300; bx += 2) {
      for (let by = -300; by < 300; by += 2) {
        const list = buildingsInBlock(bx, by, SEED);
        if (!list.length) continue;
        // Only bother with blocks near the shore or a river.
        const e = elevation(bx * BLOCK + 50, by * BLOCK + 50, SEED);
        if (e > SEA_LEVEL + 0.04 && riverValue(bx * BLOCK + 50, by * BLOCK + 50, SEED, 1) > RIVER_HALF_WIDTH + 0.04) continue;
        coastal++;
        for (const bd of list) {
          const margin = SEA_LEVEL + (bd.house ? BEACH_MARGIN : 0);
          for (let x = bd.x0; x < bd.x1; x++) {
            for (let y = bd.y0; y < bd.y1; y++) {
              const ex = elevation(x + 0.5, y + 0.5, SEED);
              if (ex < margin || riverValue(x + 0.5, y + 0.5, SEED, 1) < RIVER_HALF_WIDTH) {
                bad.push(`${bd.id} cell ${x},${y}`);
                x = bd.x1;
                break;
              }
            }
          }
        }
      }
    }
    expect(coastal).toBeGreaterThan(20);
    expect(bad.slice(0, 5)).toEqual([]);
  }, 120_000);
});
