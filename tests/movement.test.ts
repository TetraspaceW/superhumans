import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { euclid, octile } from '../src/core/scale';
import { GRASS_COST, findPath, flood, reachable, walkPath, type MoveProfile } from '../src/battle/nav';
import { Surface } from '../src/battle/structures';
import { createBattle, moveProfile, moveUnit } from '../src/battle/rules';
import type { Battle, P } from '../src/battle/types';

const SEED = 1234;
let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山'): Power => ({ id: `p${n++}`, cls, rating, element, desc: '' });
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/** Find a square of open, dry, paved ground (e.g. an intersection or plaza) of at least `size × size`. */
function findPavedSquare(b: Battle, size: number): P {
  for (let gx = -2_000; gx <= 4_000; gx += 40) {
    for (let gy = -2_000; gy <= 4_000; gy += 40) {
      let ok = true;
      for (let dy = 0; dy < size && ok; dy++) {
        for (let dx = 0; dx < size && ok; dx++) {
          const x = gx + dx;
          const y = gy + dy;
          if (b.city.cell(x, y).kind !== 'open' || b.city.isWater(x, y) || b.city.surface(x, y) !== Surface.Paved) ok = false;
        }
      }
      if (ok) return { x: gx, y: gy };
    }
  }
  throw new Error('no paved square found');
}

/** Find a square of open, dry grass of at least `size × size`. */
function findGrassSquare(b: Battle, size: number): P {
  for (let gx = 10_000; gx <= 26_000; gx += 120) {
    for (let gy = 5_000; gy <= 15_000; gy += 120) {
      let ok = true;
      for (let dy = 0; dy < size && ok; dy++) {
        for (let dx = 0; dx < size && ok; dx++) {
          const x = gx + dx;
          const y = gy + dy;
          if (b.city.cell(x, y).kind !== 'open' || b.city.isWater(x, y) || b.city.surface(x, y) !== Surface.Grass) ok = false;
        }
      }
      if (ok) return { x: gx, y: gy };
    }
  }
  throw new Error('no grass square found');
}

describe('Euclidean movement', () => {
  const b = createBattle({
    worldSeed: SEED, seed: 11, center: { x: 1_000, y: 1_000 },
    player: [{ hero: H('Walker', P('Blaster', 3)) }, { hero: H('Flyer', P('Mover', 3)) }],
    enemy: [{ hero: H('Target', P('Brute', 3)) }],
  });
  const walkProf: MoveProfile = { fly: false, aquatic: false, breakPower: 0 };
  const flyProf: MoveProfile = { fly: true, aquatic: true, breakPower: 0 };

  it('costs 1 per cardinal step and √2 per diagonal step on paved ground', () => {
    const o = findPavedSquare(b, 12);
    const a = { x: o.x + 1, y: o.y + 1 };

    const east = findPath(b.city, walkProf, a, { x: a.x + 8, y: a.y }, 20)!;
    expect(east.cost).toBeCloseTo(8, 9);

    const diag = findPath(b.city, walkProf, a, { x: a.x + 8, y: a.y + 8 }, 20)!;
    expect(diag.cost).toBeCloseTo(8 * Math.SQRT2, 9);

    const mixed = findPath(b.city, walkProf, a, { x: a.x + 8, y: a.y + 3 }, 20)!;
    expect(mixed.cost).toBeCloseTo(octile(a.x, a.y, a.x + 8, a.y + 3), 9);

    // Budget of 10 reaches (8, 0) but NOT (8, 8) since 8√2 ≈ 11.31 > 10.
    expect(findPath(b.city, walkProf, a, { x: a.x + 8, y: a.y + 8 }, 10)).toBeNull();
    // Budget of 11.32 DOES reach (8, 8).
    expect(findPath(b.city, walkProf, a, { x: a.x + 8, y: a.y + 8 }, 11.32)).not.toBeNull();
  });

  it('scales diagonal steps by GRASS_COST × √2 on unpaved ground', () => {
    const o = findGrassSquare(b, 10);
    const a = { x: o.x + 1, y: o.y + 1 };
    const diag = findPath(b.city, walkProf, a, { x: a.x + 6, y: a.y + 6 }, 30)!;
    expect(diag.cost).toBeCloseTo(6 * GRASS_COST * Math.SQRT2, 9);
    const walked = walkPath(b.city, walkProf, diag, diag.cost);
    expect(walked.cells.at(-1)).toEqual({ x: a.x + 6, y: a.y + 6 });
    expect(walked.result.cost).toBeCloseTo(diag.cost, 9);
  });

  it('uses straight-line Euclidean distance for flyers, including partial routes and reachable disks', () => {
    const a = { x: 1_000, y: 1_000 };
    const b1 = { x: 1_000 + 30, y: 1_000 + 40 }; // 3-4-5 triangle -> exact 50 m
    const full = findPath(b.city, flyProf, a, b1, 50)!;
    expect(full).not.toBeNull();
    expect(full.cost).toBeCloseTo(50, 9);
    expect(findPath(b.city, flyProf, a, b1, 49.5)).toBeNull();

    // Partial flying route stays within Euclidean budget.
    const partial = findPath(b.city, flyProf, a, { x: a.x + 100, y: a.y + 100 }, 25, { partial: true })!;
    expect(partial.cost).toBeLessThanOrEqual(25 + 1e-9);
    expect(partial.cost).toBeGreaterThan(23);
    expect(partial.cost).toBeCloseTo(euclid(a.x, a.y, partial.path[1].x, partial.path[1].y), 9);

    // Flying walkPath respects Euclidean budget and produces straight 2-point path.
    const walked = walkPath(b.city, flyProf, { path: [a, { x: a.x + 30, y: a.y + 40 }], cost: 50, breaks: [] }, 25);
    expect(walked.result.path.length).toBe(2);
    expect(walked.result.cost).toBeLessThanOrEqual(25 + 1e-9);
    expect(walked.result.cost).toBeGreaterThan(23);

    // reachable() for flyers is a Euclidean disk (excludes Chebyshev corners).
    const cells = reachable(b.city, flyProf, a, 10);
    for (const c of cells) expect(euclid(a.x, a.y, c.x, c.y)).toBeLessThanOrEqual(10 + 1e-9);
    expect(cells.some((c) => c.x === a.x + 10 && c.y === a.y)).toBe(true);
    expect(cells.some((c) => c.x === a.x + 7 && c.y === a.y + 7)).toBe(true); // 7√2 ≈ 9.90
    expect(cells.some((c) => c.x === a.x + 8 && c.y === a.y + 8)).toBe(false); // 8√2 ≈ 11.31
  });

  it('flood matches findPath and excludes out-of-range diagonal corners', () => {
    const o = findPavedSquare(b, 14);
    const a = { x: o.x + 7, y: o.y + 7 };
    const f = flood(b.city, walkProf, a, 6);
    // Cardinal (6, 0) reachable at cost 6; corner (6, 6) unreachable (6√2 ≈ 8.49 > 6); (4, 4) reachable (4√2 ≈ 5.66).
    expect(f.cost[(a.y - f.y0) * f.size + (a.x + 6 - f.x0)]).toBeCloseTo(6, 9);
    expect(f.cost[(a.y + 4 - f.y0) * f.size + (a.x + 4 - f.x0)]).toBeCloseTo(4 * Math.SQRT2, 9);
    expect(f.cost[(a.y + 6 - f.y0) * f.size + (a.x + 6 - f.x0)]).toBe(-1);

    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const g = { x: a.x + dx, y: a.y + dy };
        const fc = f.cost[(g.y - f.y0) * f.size + (g.x - f.x0)];
        const p = findPath(b.city, walkProf, a, g, 6);
        if (fc < 0) expect(p).toBeNull();
        else expect(p?.cost).toBeCloseTo(fc, 9);
      }
    }
  });

  it('moveUnit deducts Euclidean/octile cost and reports Too far on out-of-range diagonals', () => {
    const battle = createBattle({
      worldSeed: SEED, seed: 12, center: { x: 1_000, y: 1_000 },
      player: [{ hero: H('Walker', P('Blaster', 3)) }],
      enemy: [{ hero: H('Target', P('Brute', 3)) }],
    });
    const [u] = battle.units;
    const o = findPavedSquare(battle, 14);
    u.x = o.x + 1;
    u.y = o.y + 1;
    u.moveLeft = 10;

    // (8, 8) has Chebyshev 8 <= 10, but octile/Euclidean 8√2 ≈ 11.31 > 10 -> Too far!
    expect(() => moveUnit(battle, u, { x: u.x + 8, y: u.y + 8 })).toThrow('Too far');

    // (5, 5) costs 5√2 ≈ 7.071; moveLeft decreases by that exact amount.
    moveUnit(battle, u, { x: u.x + 5, y: u.y + 5 });
    expect(u.moveLeft).toBeCloseTo(10 - 5 * Math.SQRT2, 9);
    expect(moveProfile(u).fly).toBe(false);
  });
});
