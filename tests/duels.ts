import { expect, it } from 'vitest';
import { aiTurn } from '../src/battle/ai';
import { beginTurn, createBattle, hpOf } from '../src/battle/rules';
import type { Battle } from '../src/battle/types';
import { generateHero, generateThreat } from '../src/core/generate';
import { makeRng } from '../src/core/rng';
import { REGION_HALF } from '../src/core/scale';

/** How many battles there are, and how many files (duels-*.test.ts) they're split over, which vitest runs side by side. */
const BATTLES = 40;
const PARTS = 4;
/** How many of each part's 10 battles have to be over inside 80 turns: 33 of the 40 in all. */
const MUST_FINISH = [9, 8, 8, 8];

function runToEnd(b: Battle, maxTurns = 80): void {
  while (b.winner === null && b.turn < maxTurns) {
    for (const events of aiTurn(b, b.active)) {
      for (const e of events) {
        if (e.t === 'move' && e.path) {
          expect(e.path[0]).toEqual(e.from);
          expect(e.path[e.path.length - 1]).toEqual(e.to);
        }
      }
    }
    if (b.winner !== null) break;
    beginTurn(b, b.active === 0 ? 1 : 0);
  }
}

/** Fight out part `part` (0 to PARTS - 1) of the AI vs AI battles. */
export function duels(part: number): void {
  it(`AI vs AI battles run to completion without errors (part ${part + 1} of ${PARTS})`, () => {
    let finished = 0;
    for (let seed = part + 1; seed <= BATTLES; seed += PARTS) {
      const rng = makeRng(seed * 77);
      const tier = 1 + (seed % 10);
      const player = Array.from({ length: rng.int(1, 4) }, () => ({ hero: generateHero(rng, tier) }));
      const enemy = generateThreat(rng, tier + rng.int(-1, 1)).members.map((hero) => ({ hero }));
      const b = createBattle({ worldSeed: 1234, seed, center: { x: 1_000, y: 500 }, player, enemy });
      runToEnd(b);
      if (b.winner !== null) finished++;
      for (const u of b.units) {
        expect(Number.isFinite(u.x) && Number.isFinite(u.y)).toBe(true);
        expect(Math.abs(u.x)).toBeLessThan(REGION_HALF);
        expect(Math.abs(u.y)).toBeLessThan(REGION_HALF);
        expect(Number.isFinite(u.health)).toBe(true);
        if (!u.down) expect(hpOf(u)).toBeGreaterThan(0);
      }
      const cells = new Set(b.units.filter((u) => !u.down).map((u) => `${u.x},${u.y}`));
      expect(cells.size).toBe(b.units.filter((u) => !u.down).length);
    }
    // Most fights should resolve inside 80 turns.
    expect(finished).toBeGreaterThanOrEqual(MUST_FINISH[part]);
  }, 300_000);
}
