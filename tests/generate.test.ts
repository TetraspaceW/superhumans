import { describe, expect, it } from 'vitest';
import { makeRng } from '../src/core/rng';
import { ELEMENTS, ELEMENT_INFO, SUBELEMENTS, SUBELEMENT_INFO, subelementsOf } from '../src/core/elements';
import { CLASSES, powerName } from '../src/core/powers';
import { GEAR, GEAR_TYPES, gearCost, generateHero, generateHuman, generatePower, generateThreat, heroTier, recruitCost, rollAffinity } from '../src/core/generate';

describe('hero generation', () => {
  it('produces valid heroes across many seeds', () => {
    for (let seed = 1; seed < 400; seed++) {
      const rng = makeRng(seed);
      const h = generateHero(rng, 1 + (seed % 10));
      expect(h.powers.length).toBeGreaterThanOrEqual(1);
      expect(h.powers.length).toBeLessThanOrEqual(3);
      expect(new Set(h.powers.map((p) => p.cls)).size).toBe(h.powers.length);
      for (const p of h.powers) {
        expect(p.rating).toBeGreaterThanOrEqual(1);
        expect(p.rating).toBeLessThanOrEqual(10);
        expect(ELEMENTS).toContain(p.element);
        for (const s of p.sub ?? []) {
          expect(s.rating).toBeGreaterThanOrEqual(1);
          expect(s.rating).toBeLessThanOrEqual(10);
          expect(s.sub).toBeUndefined();
        }
      }
      expect(h.name.length).toBeGreaterThan(1);
      expect(recruitCost(h)).toBeGreaterThan(0);
    }
  });

  it('can put any element on any power class', () => {
    const rng = makeRng(7);
    for (const cls of CLASSES) {
      for (const el of ELEMENTS) {
        const p = generatePower(rng, cls, 6, el);
        expect(p.cls).toBe(cls);
        expect(p.element).toBe(el);
        expect(p.desc).not.toMatch(/[{}]/);
        if (cls === 'Breaker' || cls === 'Changer' || cls === 'Tinker' || cls === 'Master') {
          expect(p.sub?.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it('rolls the plain element half the time and otherwise any of its subelements', () => {
    const rng = makeRng(11);
    const n = 4000;
    for (const el of ELEMENTS) {
      const kinds = subelementsOf(el);
      const counts = new Map<string | undefined, number>();
      for (let i = 0; i < n; i++) {
        const a = rollAffinity(rng, el);
        expect(a.element).toBe(el);
        counts.set(a.subelement, (counts.get(a.subelement) ?? 0) + 1);
      }
      expect(counts.size).toBe(kinds.length + 1);
      expect(Math.abs(counts.get(undefined)! / n - (kinds.length ? 0.5 : 1))).toBeLessThan(0.04);
      for (const s of kinds) expect(Math.abs(counts.get(s)! / n - 0.5 / kinds.length)).toBeLessThan(0.04);
    }
  });

  it('gives heroes every subelement, always under its own element', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed < 400; seed++) {
      const h = generateHero(makeRng(seed), 5);
      for (const p of h.powers.flatMap((x) => [x, ...(x.sub ?? [])])) {
        if (!p.subelement) continue;
        seen.add(p.subelement);
        expect(SUBELEMENT_INFO[p.subelement].element).toBe(p.element);
      }
    }
    expect([...seen].sort()).toEqual([...SUBELEMENTS].sort());
  });

  it('can put any subelement on any power class', () => {
    const rng = makeRng(7);
    for (const cls of CLASSES) {
      for (const s of SUBELEMENTS) {
        const p = generatePower(rng, cls, 6, SUBELEMENT_INFO[s].element, s);
        expect(p.subelement).toBe(s);
        expect(powerName(p)).not.toBe(powerName({ ...p, subelement: undefined }));
        expect(p.desc).not.toMatch(/[{}]/);
        if (cls === 'Changer' || cls === 'Master') for (const x of p.sub!) expect(x.subelement).toBe(s);
      }
    }
  });

  it('has humans for hire from street muscle up to badasses who count as low Brutes', () => {
    const tiers = new Set<number>();
    for (let seed = 1; seed < 300; seed++) {
      const { hero: h, kit } = generateHuman(makeRng(seed));
      const tier = heroTier(h);
      tiers.add(tier);
      expect(h.mook).toBe(true);
      expect(tier).toBeGreaterThanOrEqual(2);
      expect(tier).toBeLessThanOrEqual(4);
      for (const p of h.powers) {
        expect(p.mundane).toBe(true);
        expect(p.gear).toBeUndefined();
        expect(ELEMENT_INFO[p.element].aquatic).toBe(false);
        expect(p.sub).toBeUndefined();
      }
      // What they bring is equipment from the catalogue, and no more than anyone can carry.
      expect(kit.length).toBeLessThanOrEqual(2);
      for (const g of kit) {
        expect(g.mundane).toBe(true);
        expect(GEAR.map((x) => x.name)).toContain(g.gear);
      }
      // Holding your own against a squad of armed men takes being hard to put down.
      if (tier === 4) expect(Math.max(0, ...h.powers.filter((p) => p.cls === 'Brute').map((p) => p.rating))).toBeGreaterThanOrEqual(3);
      expect(recruitCost(h)).toBeGreaterThan(0);
    }
    expect([...tiers].sort()).toEqual([2, 3, 4]);
    const validTypes = new Set(GEAR_TYPES.map((t) => t.id));
    const gearKeys = new Set<string>();
    for (const g of GEAR) {
      expect(ELEMENT_INFO[g.element].aquatic).toBe(false);
      expect(gearCost(g)).toBeGreaterThan(0);
      expect(validTypes.has(g.type)).toBe(true);
      const key = `${g.cls}:${g.rating}:${g.element}`;
      expect(gearKeys.has(key), `duplicate gear profile ${g.name} (${key})`).toBe(false);
      gearKeys.add(key);
    }
    for (const t of GEAR_TYPES) {
      expect(GEAR.some((g) => g.type === t.id)).toBe(true);
    }
  });

  it('builds threats around the requested tier', () => {
    for (let seed = 1; seed < 200; seed++) {
      const tier = 1 + (seed % 10);
      const t = generateThreat(makeRng(seed), tier);
      expect(t.members.length).toBeGreaterThan(0);
      const top = Math.max(...t.members.map(heroTier));
      expect(Math.abs(top - tier)).toBeLessThanOrEqual(3);
      expect(t.reward).toBeGreaterThan(0);
    }
  });
});
