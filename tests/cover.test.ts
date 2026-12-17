import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { hash2 } from '../src/core/rng';
import {
  BLOCK, COVER_HP, COVER_SLOW, COVER_SOAK, Cover, FIELD, Zone, bigPark, blockZone, buildingsInBlock, coverAt, forestAt, yardEdge,
} from '../src/world/city';
import { COVER_COLOR, baseColor } from '../src/world/terrain';
import { GRASS_COST, concealing, findPath, flood, lineOfFire, lineOfSight, stepCost, walkPath } from '../src/battle/nav';
import { actionsFor, canSee, createBattle, doAction, moveProfile, targetError } from '../src/battle/rules';
import type { CityState } from '../src/battle/structures';
import type { Battle, BattleEvent, Unit } from '../src/battle/types';

const SEED = 1234;
let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山'): Power => ({ id: `p${n++}`, cls, rating, element, desc: '' });
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/** The first block, working out from the middle of the city, that `pred` likes. */
function findBlock(pred: (bx: number, by: number) => boolean): [number, number] {
  for (let r = 0; r < 200; r++) {
    for (let bx = -r; bx <= r; bx++) {
      for (let by = -r; by <= r; by++) {
        if (Math.max(Math.abs(bx), Math.abs(by)) === r && pred(bx, by)) return [bx, by];
      }
    }
  }
  throw new Error('no such block');
}

const mid = (bx: number, by: number): [number, number] => [bx * BLOCK + 50, by * BLOCK + 50];

/**
 * A hedgerow along the west edge of a field, at row y, with nothing else in
 * the way for 20 m either side of it. Its cells are x - 2 to x + 1.
 */
function findHedgerow(city: CityState): { x: number; y: number } {
  for (let k = 3; k < 80; k++) {
    for (const x of [k * FIELD, -k * FIELD]) {
      for (let y = -12_000; y < 12_000; y += 211) {
        let clear = true;
        for (let dx = -20; dx <= 20 && clear; dx++) {
          const hedge = dx >= -2 && dx <= 1;
          for (const dy of [-6, 0]) {
            if (city.cover(x + dx, y + dy) !== (hedge ? Cover.Hedge : Cover.None) || city.isWater(x + dx, y + dy)) clear = false;
          }
        }
        if (clear) return { x, y };
      }
    }
  }
  throw new Error('no hedgerow found');
}

function setup(...heroes: Hero[]): { b: Battle; units: Unit[]; x: number; y: number } {
  const [me, foe, ...rest] = heroes;
  const b = createBattle({
    worldSeed: SEED, seed: 7, center: { x: 3_000, y: 3_000 },
    player: [me, ...rest].map((hero) => ({ hero })), enemy: [{ hero: foe }],
  });
  const { x, y } = findHedgerow(b.city);
  // Everyone else is well out of the way.
  for (const u of b.units) place(u, x + 2_000, y + 2_000 + b.units.indexOf(u) * 3);
  return { b, units: b.units, x, y };
}

const place = (u: Unit, x: number, y: number) => {
  u.x = x;
  u.y = y;
};

/** The hit `v` took in these events. */
const hitOn = (ev: BattleEvent[], v: Unit) => ev.find((e): e is Extract<BattleEvent, { t: 'damage' }> => e.t === 'damage' && e.id === v.id)!;

/** A Gunner 12 m west of the hedgerow shooting at a Lurker 12 m east of it, whom a Thinker beside them pinpoints, and who can't dodge. */
function shootThrough(rating: number) {
  const { b, units, x, y } = setup(H('Gunner', P('Blaster', rating)), H('Lurker', P('Striker', 2)), H('Spotter', P('Thinker', 2)));
  const [u, v, w] = ['Gunner', 'Lurker', 'Spotter'].map((name) => units.find((o) => o.name === name)!);
  place(u, x - 12, y);
  place(v, x + 12, y);
  place(w, x - 10, y);
  v.statuses.push({ kind: 'stun', turns: 1, value: 0 });
  const blast = actionsFor(b, u).find((a) => a.kind === 'ranged')!;
  return { b, u, v, x, y, blast };
}

describe('cover on the map', () => {
  it('is drawn exactly where it hides people', () => {
    const blocks = [
      findBlock((bx, by) => blockZone(bx, by, SEED) === Zone.Suburb && buildingsInBlock(bx, by, SEED).length === 8),
      findBlock((bx, by) => blockZone(bx, by, SEED) === Zone.Core && bigPark(...mid(bx, by), SEED)),
      findBlock((bx, by) => blockZone(bx, by, SEED) === Zone.Core && !bigPark(...mid(bx, by), SEED) && hash2(bx, by, SEED + 11) < 0.06),
      findBlock((bx, by) => blockZone(bx, by, SEED) === Zone.Rural && forestAt(...mid(bx, by), SEED)),
      findBlock((bx, by) => blockZone(bx, by, SEED) === Zone.Rural && (bx * BLOCK) % FIELD === 0 && !forestAt(...mid(bx, by), SEED)),
    ];
    const kinds = new Set<Cover>();
    const drawn = new Set(COVER_COLOR);
    for (const [bx, by] of blocks) {
      for (let y = by * BLOCK - 2; y < by * BLOCK + BLOCK + 2; y++) {
        for (let x = bx * BLOCK - 2; x < bx * BLOCK + BLOCK + 2; x++) {
          const c = coverAt(x, y, SEED);
          kinds.add(c);
          const color = baseColor(x + 0.5, y + 0.5, SEED, 1);
          if (c ? color !== COVER_COLOR[c] : drawn.has(color)) throw new Error(`cover ${c} at ${x}, ${y} drawn as ${color.toString(16)}`);
        }
      }
    }
    expect([...kinds].sort()).toEqual([Cover.None, Cover.Tree, Cover.Hedge, Cover.Fence]);
  });

  it('puts fences and hedges between back yards, never through a house', () => {
    const counts = [0, 0, 0, 0];
    // The suburbs west of the core.
    for (let bx = -215; bx < -170; bx += 3) {
      for (let by = -30; by < 30; by += 3) {
        if (blockZone(bx, by, SEED) !== Zone.Suburb) continue;
        const houses = buildingsInBlock(bx, by, SEED);
        for (let ly = 0; ly < BLOCK; ly++) {
          for (let lx = 0; lx < BLOCK; lx++) {
            const k = yardEdge(bx, by, lx, ly, SEED);
            if (!k) continue;
            counts[k]++;
            const x = bx * BLOCK + lx;
            const y = by * BLOCK + ly;
            // Clear of every house, and of the shadow it casts.
            for (const o of houses) expect(x >= o.x0 - 1 && x < o.x1 + 2 && y >= o.y0 - 1 && y < o.y1 + 2).toBe(false);
          }
        }
      }
    }
    expect(counts[Cover.Fence]).toBeGreaterThan(counts[Cover.Hedge]);
    expect(counts[Cover.Hedge]).toBeGreaterThan(100);
    expect(counts[Cover.Tree]).toBe(0);
  });
});

describe('cover in battle', () => {
  it('hides people behind it, but not from the edge of it', () => {
    const { b, units: [u, v], x, y } = setup(H('Watcher', P('Striker', 2)), H('Lurker', P('Striker', 2)));
    place(u, x - 12, y);
    place(v, x + 12, y);
    expect(lineOfSight(b.city, u, v)).toBe(false);
    expect(canSee(b, u, v)).toBe(false);
    // Along the field, nothing's in the way.
    place(u, x + 12, y - 6);
    expect(canSee(b, u, v)).toBe(true);
    // Standing in the hedge's last row, you can see out into the field, and be seen.
    place(u, x + 1, y);
    expect(canSee(b, v, u)).toBe(true);
    place(u, x, y);
    expect(canSee(b, v, u)).toBe(false);
    // Thinkers see through it, and anyone close enough hears you.
    place(u, x - 12, y);
    u.powers = [P('Thinker', 2)];
    expect(canSee(b, u, v)).toBe(true);
    u.powers = [P('Striker', 2)];
    place(u, x - 3, y);
    place(v, x + 3, y);
    expect(canSee(b, u, v)).toBe(true);
  });

  it('lets shots through when a nearby Thinker calls out the target (no radios from afar)', () => {
    const { b, units, x, y } = setup(H('Gunner', P('Blaster', 2)), H('Lurker', P('Striker', 2)), H('Spotter', P('Striker', 2)));
    const [u, v, w] = [units.find((o) => o.name === 'Gunner')!, units.find((o) => o.name === 'Lurker')!, units.find((o) => o.name === 'Spotter')!];
    place(u, x - 12, y);
    place(v, x + 12, y);
    place(w, x - 14, y);
    expect(lineOfFire(b.city, u, v)).toBe(true);
    const blast = actionsFor(b, u).find((a) => a.kind === 'ranged')!;
    expect(targetError(b, u, blast, { unit: v })).toBe('Cannot see target');
    // Far off on the other side of the hedge (24 m away, no radio): Gunner still can't target them.
    place(w, x + 12, y - 5);
    expect(targetError(b, u, blast, { unit: v })).toBe('Cannot see target');
    // A Thinker within shouting range pinpointing them lets Gunner shoot straight through the hedge.
    w.powers = [P('Thinker', 2)];
    place(w, x - 10, y);
    expect(targetError(b, u, blast, { unit: v })).toBeNull();
    doAction(b, u, blast, { unit: v });
    expect(b.log.some((l) => l.includes('Gunner') && l.includes('Lurker'))).toBe(true);
  });

  it('can be torn through, cell by cell', () => {
    const { b, units: [u], x, y } = setup(H('Brute', P('Brute', 3)), H('Lurker', P('Striker', 2)));
    place(u, x - 3, y);
    const punch = actionsFor(b, u).find((a) => a.kind === 'melee')!;
    expect(targetError(b, u, punch, { x: x - 3, y: y - 1 })).toBe('Pick an enemy, a wall or cover');
    for (let i = 0; i < 10 && b.city.coverStanding(x - 2, y); i++) {
      u.acted = false;
      expect(targetError(b, u, punch, { x: x - 2, y })).toBeNull();
      doAction(b, u, punch, { x: x - 2, y });
    }
    expect(b.city.coverStanding(x - 2, y)).toBe(Cover.None);
    expect(b.city.cover(x - 2, y)).toBe(Cover.Hedge);
    expect(b.city.coverStanding(x - 1, y)).toBe(Cover.Hedge);
    expect(b.log.some((l) => l.includes('tears through the hedge'))).toBe(true);
  });

  it('is cleared by blasts, opening the sight line through it', () => {
    const { b, x, y } = setup(H('Watcher', P('Striker', 2)), H('Lurker', P('Striker', 2)));
    const a = { x: x - 12, y };
    const c = { x: x + 12, y };
    expect(lineOfSight(b.city, a, c)).toBe(false);
    // Not enough to clear the hedge, then enough between the two.
    b.city.addHit({ x: x + 0.5, y: y + 0.5, r: 3, square: true, dmg: COVER_HP[Cover.Hedge] / 2 });
    expect(lineOfSight(b.city, a, c)).toBe(false);
    b.city.addHit({ x: x + 0.5, y: y + 0.5, r: 3, square: true, dmg: COVER_HP[Cover.Hedge] / 2 });
    expect(lineOfSight(b.city, a, c)).toBe(true);
    expect(lineOfSight(b.city, { x: a.x, y: y - 6 }, { x: c.x, y: y - 6 })).toBe(false);
  });

  it('soaks up a share of a shot that goes through it, and takes that as damage', () => {
    const { b, u, v, x, y, blast } = shootThrough(3);
    const ev = doAction(b, u, blast, { unit: v });
    // Each metre of the hedge, nearest the Gunner first, takes its share of what's left of the shot.
    const share = COVER_SOAK[Cover.Hedge];
    const took = [-2, -1, 0, 1].map((dx) => b.city.damageAt(x + dx, y));
    for (let i = 1; i < 4; i++) expect(took[i]).toBeCloseTo(took[i - 1] * (1 - share));
    const shot = took[0] / share;
    const hit = hitOn(ev, v);
    expect(hit.cover).toBeCloseTo(shot * (1 - (1 - share) ** 4));
    expect(hit.amount).toBeCloseTo(shot * (1 - share) ** 4 * (hit.crit ? 1.75 : 1));
    expect(b.log.some((l) => l.includes('Gunner hits Lurker') && l.includes('(the hedge in the way took'))).toBe(true);
    // It's still there, hiding them.
    for (let dx = -2; dx <= 1; dx++) expect(b.city.coverStanding(x + dx, y)).toBe(Cover.Hedge);
    expect(lineOfSight(b.city, u, v)).toBe(false);
  });

  it('takes its share of a shot that misses, too', () => {
    const { b, u, v, x, y, blast } = shootThrough(3);
    b.rng.chance = () => true;
    const ev = doAction(b, u, blast, { unit: v });
    expect(hitOn(ev, v).dodged).toBe(true);
    expect(b.city.damageAt(x - 2, y)).toBeCloseTo(COVER_SOAK[Cover.Hedge] * 10 ** 1.5 * blast.mult!);
    expect(b.log.some((l) => l.includes("dodges Gunner's") && l.includes('(the hedge in the way took'))).toBe(true);
  });

  it('gives way to a shot with more behind it than it can take, opening the sight line', () => {
    const { b, u, v, x, y, blast } = shootThrough(6);
    expect(lineOfSight(b.city, u, v)).toBe(false);
    const ev = doAction(b, u, blast, { unit: v });
    expect(hitOn(ev, v).cover).toBeCloseTo(4 * COVER_HP[Cover.Hedge]);
    for (let dx = -2; dx <= 1; dx++) {
      expect(b.city.coverStanding(x + dx, y)).toBe(Cover.None);
      // Just along the shot's line.
      expect(b.city.coverStanding(x + dx, y - 1)).toBe(Cover.Hedge);
    }
    expect(lineOfSight(b.city, u, v)).toBe(true);
  });

  it("over the head of someone shooting at an aircraft, it's in the way of the shot as well as the sight line", () => {
    const { b } = setup(H('Gunner', P('Blaster', 3)), H('Lurker', P('Striker', 2)));
    const [bx, by] = findBlock((bx, by) => blockZone(bx, by, SEED) === Zone.Core && bigPark(...mid(bx, by), SEED));
    let tree: { x: number; y: number } | null = null;
    for (let y = by * BLOCK; y < by * BLOCK + BLOCK && !tree; y++) {
      for (let x = bx * BLOCK; x < bx * BLOCK + BLOCK && !tree; x++) if (b.city.cover(x, y) === Cover.Tree) tree = { x, y };
    }
    const sky = { x: tree!.x + 40, y: tree!.y + 30 };
    expect(concealing(b.city, tree!, sky, true)).toEqual([tree]);
    expect(concealing(b.city, { x: tree!.x - 40, y: tree!.y }, sky, true)).toEqual([]);
  });

  it('hedges and fences slow walkers down until cleared, while trees and flyers are unaffected', () => {
    const { b, units: [u], x, y } = setup(H('Runner', P('Striker', 2)), H('Lurker', P('Striker', 2)));
    const walker = moveProfile(u);
    const flyer = moveProfile({ ...u, powers: [P('Mover', 3)] });

    // Pushing through the 4-cell hedgerow (x - 2..x + 1) costs GRASS_COST + COVER_SLOW[Hedge] per cell.
    expect(stepCost(b.city, walker, x - 3, y)).toBe(GRASS_COST);
    expect(stepCost(b.city, walker, x, y)).toBe(GRASS_COST + COVER_SLOW[Cover.Hedge]);
    const across = findPath(b.city, walker, { x: x - 6, y }, { x: x + 6, y }, 200)!;
    expect(across.cost).toBeCloseTo(12 * GRASS_COST + 4 * COVER_SLOW[Cover.Hedge], 9);
    const walked = walkPath(b.city, walker, across, Infinity);
    expect(walked.result.cost).toBeCloseTo(across.cost, 9);
    const f = flood(b.city, walker, { x: x - 6, y }, 30);
    expect(f.cost[(y - f.y0) * f.size + (x + 6 - f.x0)]).toBeCloseTo(across.cost, 9);

    // Flyers glide right over the hedge with no extra slowdown.
    expect(findPath(b.city, flyer, { x: x - 6, y }, { x: x + 6, y }, 200)!.cost).toBe(12);

    // Clearing the hedge removes the movement penalty and walkers speed right through the gap.
    b.city.addHit({ x: x + 0.5, y: y + 0.5, r: 3, square: true, dmg: COVER_HP[Cover.Hedge] });
    expect(stepCost(b.city, walker, x, y)).toBe(GRASS_COST);
    const cleared = findPath(b.city, walker, { x: x - 6, y }, { x: x + 6, y }, 200)!;
    expect(cleared.cost).toBeCloseTo(12 * GRASS_COST, 9);

    // A standing suburban fence also slows walkers down, while a tree canopy does not.
    const [sbx, sby] = findBlock((bx, by) => blockZone(bx, by, SEED) === Zone.Suburb && buildingsInBlock(bx, by, SEED).length === 8);
    let fence: { x: number; y: number } | null = null;
    let tree: { x: number; y: number } | null = null;
    for (let cy = sby * BLOCK; cy < (sby + 1) * BLOCK; cy++) {
      for (let cx = sbx * BLOCK; cx < (sbx + 1) * BLOCK; cx++) {
        const c = b.city.coverStanding(cx, cy);
        if (c === Cover.Fence && !fence) fence = { x: cx, y: cy };
        if (c === Cover.Tree && !tree) tree = { x: cx, y: cy };
      }
    }
    expect(fence).not.toBeNull();
    expect(tree).not.toBeNull();
    expect(stepCost(b.city, walker, fence!.x, fence!.y)).toBe(GRASS_COST + COVER_SLOW[Cover.Fence]);
    expect(stepCost(b.city, walker, tree!.x, tree!.y)).toBe(GRASS_COST);
    b.city.addHit({ x: fence!.x + 0.5, y: fence!.y + 0.5, r: 0.5, square: true, dmg: COVER_HP[Cover.Fence] });
    expect(stepCost(b.city, walker, fence!.x, fence!.y)).toBe(GRASS_COST);
  });
});
