import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/rng';
import { generateHero, generateThreat } from '../src/core/generate';
import { damageFor, hpFor, REGION_HALF } from '../src/core/scale';
import { aiTurn } from '../src/battle/ai';
import { beginTurn, createBattle, detectRange, hpOf, unitStats } from '../src/battle/rules';
import type { Battle } from '../src/battle/types';

const WORLD = 1234;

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

describe('scale', () => {
  it('takes about four same-rated hits to drop a unit', () => {
    for (let r = 2; r <= 10; r++) expect(hpFor(r) / damageFor(r)).toBeCloseTo(4, 0);
  });
});

describe('battles', () => {
  it('AI vs AI battles run to completion without errors', () => {
    let finished = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const rng = makeRng(seed * 77);
      const tier = 1 + (seed % 10);
      const player = Array.from({ length: rng.int(1, 4) }, () => ({ hero: generateHero(rng, tier) }));
      const enemy = generateThreat(rng, tier + rng.int(-1, 1)).members.map((hero) => ({ hero }));
      const b = createBattle({ worldSeed: WORLD, seed, center: { x: 1_000, y: 500 }, player, enemy });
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
    expect(finished).toBeGreaterThan(32);
  }, 300_000);

  it('stealth shrinks detection range', () => {
    const rng = makeRng(3);
    const sneak = generateHero(rng, 6, { cls: 'Stranger' });
    const plain = generateHero(rng, 6, { cls: 'Blaster' });
    const b = createBattle({ worldSeed: WORLD, seed: 3, center: { x: 0, y: 2000 }, player: [{ hero: plain }], enemy: [{ hero: sneak }] });
    const [obs, tgt] = b.units;
    const open = detectRange(obs, tgt);
    tgt.hidden = true;
    expect(detectRange(obs, tgt)).toBeLessThan(open);
    expect(unitStats(tgt).best.Stranger).toBeGreaterThan(0);
  });
});
