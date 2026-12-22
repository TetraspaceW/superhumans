import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/rng';
import { generateHero } from '../src/core/generate';
import { damageFor, hpFor } from '../src/core/scale';
import { createBattle, detectRange, unitStats } from '../src/battle/rules';

const WORLD = 1234;

describe('scale', () => {
  it('takes about four same-rated hits to drop a unit', () => {
    for (let r = 2; r <= 10; r++) expect(hpFor(r) / damageFor(r)).toBeCloseTo(4, 0);
  });
});

describe('battles', () => {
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
