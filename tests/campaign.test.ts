import { describe, expect, it } from 'vitest';
import { createBattle } from '../src/battle/rules';
import type { Battle } from '../src/battle/types';
import { makeRng } from '../src/core/rng';
import { generateHero, generateThreat, heroTier } from '../src/core/generate';
import { acceptDefector, resolveBattle, type ScarBase } from '../src/campaign/aftermath';
import { cityToday, emptyDamage, liveCraters, liveFields, liveHits, recordDamage, repairCity, repairDays } from '../src/campaign/damage';
import {
  advanceDay, newCampaign, parseSave, populateCity, starterChoices, type Campaign, type ThreatSighting,
} from '../src/campaign/state';
import { factionById, factionMembers, inCustody, villainById } from '../src/campaign/underworld';
import { buildingsInBlock, type Building } from '../src/world/city';

function campaign(seed: number): Campaign {
  const c = newCampaign(seed);
  c.roster.push(...starterChoices(c));
  populateCity(c);
  return c;
}

/** A threat with at least one cape in it. */
function capeThreat(c: Campaign): ThreatSighting {
  for (let i = 0; i < 30; i++) {
    const s = c.sightings.find((x): x is ThreatSighting => x.kind === 'threat' && x.threat.members.filter((m) => !m.mook).length >= 1 && x.threat.members.length >= 2);
    if (s) return s;
    advanceDay(c);
  }
  throw new Error('no cape threat');
}

function fight(c: Campaign, s: ThreatSighting): { b: Battle; base: ScarBase } {
  const b = createBattle({
    worldSeed: c.worldSeed, seed: 3, center: s, player: c.roster.map((hero) => ({ hero })),
    enemy: s.threat.members.map((hero) => ({ hero, known: villainById(c, hero.id)?.known })),
    scars: { hits: liveHits(c.damage, c.day), craters: liveCraters(c.damage, c.day), fields: liveFields(c.damage, c.day) },
  });
  return { b, base: { hits: b.city.hits.length, craters: b.craters.length, fields: b.city.fields.length } };
}

function anyBuilding(): Building {
  for (let bx = 5; bx < 40; bx++) for (const bd of buildingsInBlock(bx, 10, 1234)) if (!bd.house) return bd;
  throw new Error('no building');
}

describe('underworld', () => {
  it('keeps a consistent cast over a long campaign, and new gangs form on their own', () => {
    const c = campaign(42);
    const seen = new Set(c.factions.map((f) => f.id));
    let emerged = 0;
    for (let d = 0; d < 150; d++) {
      advanceDay(c);
      for (const f of c.factions) {
        if (!seen.has(f.id)) {
          seen.add(f.id);
          emerged++;
        }
        expect(factionMembers(c, f).length).toBeGreaterThan(0);
        expect(villainById(c, f.leaderId)?.factionId).toBe(f.id);
      }
      for (const v of c.villains) if (v.factionId) expect(factionById(c, v.factionId)).toBeDefined();
      const names = c.villains.map((v) => v.hero.name);
      expect(new Set(names).size).toBe(names.length);
      const villainNames = new Set(names);
      for (const s of c.sightings) if (s.kind === 'recruit') expect(villainNames.has(s.hero.name)).toBe(false);
      // Nobody is on two jobs at once, and crews are the villain records themselves, not copies.
      const crewed = new Set<string>();
      for (const s of c.sightings) {
        if (s.kind !== 'threat') continue;
        for (const m of s.threat.members) {
          if (m.mook) continue;
          expect(crewed.has(m.id)).toBe(false);
          crewed.add(m.id);
          expect(villainById(c, m.id)?.hero).toBe(m);
        }
      }
    }
    expect(emerged).toBeGreaterThan(0);
    expect(c.news.length).toBeGreaterThan(10);
  });

  it('threat tiers still track the roster', () => {
    const c = campaign(5);
    const tiers: number[] = [];
    for (let d = 0; d < 60; d++) {
      advanceDay(c);
      for (const s of c.sightings) if (s.kind === 'threat') tiers.push(s.threat.tier);
    }
    const mean = tiers.reduce((a, b) => a + b, 0) / tiers.length;
    expect(mean).toBeGreaterThan(2.5);
    expect(mean).toBeLessThan(6.5);
  });
});

describe('city damage', () => {
  it('collapsed buildings stay down for a while, then get rebuilt', () => {
    const d = emptyDamage();
    const bd = anyBuilding();
    const hit = { x: (bd.x0 + bd.x1) / 2, y: (bd.y0 + bd.y1) / 2, r: 1, square: false, dmg: 2 * bd.structHp };
    recordDamage(d, 10, [hit], [{ x: hit.x, y: hit.y, r: 3 }]);
    expect(cityToday(1234, d, 10).collapsed(bd)).toBe(true);
    expect(cityToday(1234, d, 11).collapsed(bd)).toBe(true);
    expect(liveCraters(d, 11)[0].fade).toBeGreaterThan(0);
    // Half its force is gone by halfway through the repair time.
    expect(liveHits(d, 10 + repairDays(1) / 2)[0].dmg).toBeCloseTo(bd.structHp, 0);
    expect(cityToday(1234, d, 10 + repairDays(1) * 0.75).collapsed(bd)).toBe(false);
    repairCity(d, 10 + Math.ceil(repairDays(3)));
    expect(d.hits.length).toBe(0);
    expect(d.craters.length).toBe(0);
  });

  it('bigger damage takes longer to repair', () => {
    expect(repairDays(1)).toBeLessThan(4);
    expect(repairDays(1_000)).toBeGreaterThan(repairDays(10));
    expect(repairDays(10_000)).toBeLessThan(25);
  });
});

describe('battle aftermath', () => {
  it('a lost fight keeps its wounds, its rubble and the threat on the map', () => {
    const c = campaign(7);
    const s = capeThreat(c);
    const { b, base } = fight(c, s);
    const foe = b.units.find((u) => u.team === 1 && u.kind === 'hero')!;
    const others = b.units.filter((u) => u.team === 1 && u !== foe);
    const mine = b.units.find((u) => u.team === 0)!;
    foe.down = true;
    foe.health = 0;
    foe.known.add(s.threat.members.find((m) => m.id === foe.heroId)!.powers[0].id);
    mine.down = true;
    mine.health = 0;
    for (const o of others) o.health = 0.5;
    b.city.addHit({ x: s.x, y: s.y, r: 40, square: false, dmg: 123_456 });
    const day = c.day;
    const a = resolveBattle(c, s, b, true, base);

    expect(a.won).toBe(false);
    expect(a.carriedOff.map((x) => x.id)).toContain(foe.heroId);
    const villain = villainById(c, foe.heroId)!;
    expect(villain.hero.outUntil).toBeGreaterThan(day);
    expect(villain.known.length).toBe(1);
    expect(inCustody(villain)).toBe(false);
    const hero = c.roster.find((x) => x.id === mine.heroId)!;
    expect(hero.outUntil).toBeGreaterThan(day);
    expect(c.sightings).toContain(s);
    expect(s.threat.members.some((m) => m.id === foe.heroId)).toBe(false);
    for (const m of s.threat.members) expect(m.health).toBeCloseTo(0.5);
    expect(c.damage.hits.some((x) => x.dmg === 123_456 && x.day === day)).toBe(true);

    // Time moves on: the damage is still there tomorrow and everyone heals a bit.
    advanceDay(c);
    expect(liveHits(c.damage, c.day).some((x) => x.dmg > 100_000)).toBe(true);
    expect(hero.outUntil).toBeGreaterThan(c.day);
    expect(hero.health).toBeGreaterThan(0.1);
    for (let i = 0; i < 4; i++) advanceDay(c);
    expect(hero.outUntil).toBeUndefined();
  });

  it('a won fight puts the villains away, and they remember nothing of being reset', () => {
    const c = campaign(11);
    const s = capeThreat(c);
    const { b, base } = fight(c, s);
    for (const u of b.units) if (u.team === 1) u.down = true;
    b.winner = 0;
    const renown = c.renown;
    const a = resolveBattle(c, s, b, false, base);
    expect(a.won).toBe(true);
    expect(c.renown).toBe(renown + s.threat.reward);
    expect(c.sightings).not.toContain(s);
    const capes = s.threat.members.filter((m) => !m.mook);
    expect(a.captured.length).toBe(capes.filter((m) => villainById(c, m.id)).length);
    for (const v of a.captured) {
      expect(inCustody(v)).toBe(true);
      expect(v.beaten).toBe(1);
    }
    if (a.offer) {
      acceptDefector(c, a.offer);
      expect(villainById(c, a.offer.id)).toBeUndefined();
      expect(c.roster).toContain(a.offer);
    }
  });

  it('wounds and old damage carry into the next battle', () => {
    const c = campaign(3);
    const s = capeThreat(c);
    c.roster[0].health = 0.4;
    recordDamage(c.damage, c.day, [{ x: s.x, y: s.y, r: 5, square: false, dmg: 1e6 }], [{ x: s.x, y: s.y, r: 5 }]);
    const { b } = fight(c, s);
    expect(b.units.find((u) => u.heroId === c.roster[0].id)!.health).toBeCloseTo(0.4);
    expect(b.city.hits.length).toBeGreaterThanOrEqual(1);
    expect(b.craters.length).toBeGreaterThanOrEqual(1);
    expect(b.toppled).toBe(0);
  });
});

describe('hiring', () => {
  it('keeps a few unpowered humans looking for work, and they move on', () => {
    const c = campaign(5);
    expect(c.forHire.length).toBe(4);
    const seen = new Set(c.forHire.map((x) => x.hero.id));
    for (let d = 0; d < 20; d++) {
      advanceDay(c);
      expect(c.forHire.length).toBeLessThanOrEqual(4);
      for (const x of c.forHire) {
        expect(x.expires).toBeGreaterThanOrEqual(c.day);
        expect(x.hero.mook).toBe(true);
        expect(x.cost).toBeGreaterThan(0);
        seen.add(x.hero.id);
      }
    }
    expect(seen.size).toBeGreaterThan(8);
  });

  it('a hired human fights as an unpowered human and is laid up like anyone else', () => {
    const c = campaign(11);
    const hire = c.forHire[0].hero;
    c.roster.push(hire);
    const s = capeThreat(c);
    const { b, base } = fight(c, s);
    const u = b.units.find((x) => x.heroId === hire.id)!;
    expect(u.kind).toBe('mook');
    u.down = true;
    u.health = 0;
    const a = resolveBattle(c, s, b, true, base);
    expect(a.hurt).toContain(hire);
    expect(hire.outUntil).toBeGreaterThan(c.day);
  });
});

describe('saves', () => {
  it('round-trips with threat members still pointing at the villain records', () => {
    const c = campaign(21);
    for (let i = 0; i < 5; i++) advanceDay(c);
    const back = parseSave(JSON.stringify(c))!;
    expect(back.villains.length).toBe(c.villains.length);
    for (const s of back.sightings) {
      if (s.kind !== 'threat') continue;
      for (const m of s.threat.members) if (!m.mook) expect(villainById(back, m.id)?.hero).toBe(m);
    }
  });

  it('upgrades a save from before the underworld', () => {
    const rng = makeRng(9);
    const threat = generateThreat(rng, 6);
    const old = {
      version: 1, worldSeed: 1234, nonce: 40, day: 12, renown: 300, roster: [generateHero(rng, 5)], equip: {}, victories: 2,
      sightings: [{ id: 's1', kind: 'threat', x: 1000, y: 2000, threat, expires: 14, found: true }],
    };
    const c = parseSave(JSON.stringify(old))!;
    expect(c.version).toBe(2);
    expect(c.factions.length).toBeGreaterThan(0);
    const s = c.sightings[0] as ThreatSighting;
    for (const m of s.threat.members) if (!m.mook) expect(villainById(c, m.id)?.hero).toBe(m);
    advanceDay(c);
    expect(c.day).toBe(13);
    expect(heroTier(c.roster[0])).toBeGreaterThan(0);
  });

  it('gives a save from before hiring some people looking for work', () => {
    const c = campaign(21);
    const { forHire: _, ...old } = c;
    const back = parseSave(JSON.stringify(old))!;
    expect(back.forHire.length).toBe(4);
    for (const x of back.forHire) expect(x.hero.mook).toBe(true);
  });
});
