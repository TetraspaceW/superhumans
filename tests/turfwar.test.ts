import { describe, expect, it } from 'vitest';
import { aiTurn, planFor } from '../src/battle/ai';
import { actionsFor, beginTurn, createBattle, dist, findStandable, goesAfter, isAlly, isFoe, targetError } from '../src/battle/rules';
import type { Battle, P, Unit } from '../src/battle/types';
import { crimeReport, generateMook, generatePower, type Hero } from '../src/core/generate';
import type { Element } from '../src/core/elements';
import type { PowerClass } from '../src/core/powers';
import { makeRng } from '../src/core/rng';
import { resolveBattle, type ScarBase } from '../src/campaign/aftermath';
import { landPoint } from '../src/campaign/places';
import { battleScene, planCrime, turfCrew } from '../src/campaign/scenes';
import { advanceDay, newCampaign, populateCity, starterChoices, type Campaign, type ThreatSighting } from '../src/campaign/state';
import { factionById, jobSucceeded, planJob, turfCrews, turfSides, villainById, type Faction } from '../src/campaign/underworld';
import { buildingAt } from '../src/world/city';

function campaign(seed: number): Campaign {
  const c = newCampaign(seed);
  c.roster.push(...starterChoices(c));
  populateCity(c);
  return c;
}

let ids = 0;
function person(name: string, powers: [PowerClass, number, Element][]): Hero {
  const rng = makeRng(++ids);
  return { id: `tw${ids}`, name, bio: '', powers: powers.map(([cls, r, el]) => generatePower(rng, cls, r, el)) };
}

/** A campaign whose first two gangs work next door to each other, well clear of any others. */
function neighbours(seed: number): { c: Campaign; f: Faction; g: Faction } {
  const c = campaign(seed);
  const [f, g, ...others] = c.factions;
  Object.assign(g, { x: f.x + 800, y: f.y });
  others.forEach((o, i) => Object.assign(o, { x: f.x + 25_000 * (i + 1), y: f.y + 25_000 * (i + 1) }));
  return { c, f, g };
}

/** Plan jobs until one of them is a turf war. */
function turfWar(c: Campaign): ThreatSighting {
  const rng = makeRng(1);
  for (let i = 0; i < 500; i++) {
    const s = planJob(c, rng, 3 + (i % 3));
    if (s.act === 'turf-war') return s;
  }
  throw new Error('no turf war');
}

/** Two crews, both in it, each from its own gang. */
function expectTwoSides(c: Campaign, s: ThreatSighting): void {
  expect(s.rival).toBeDefined();
  expect(s.rival!.factionId).toBeDefined();
  expect(s.rival!.factionId).not.toBe(s.factionId);
  const [ours, theirs] = turfSides(s);
  expect(ours.length).toBeGreaterThan(0);
  expect(theirs.length).toBe(s.rival!.ids.length);
  expect(theirs.length).toBeGreaterThan(0);
  for (const m of ours.filter((x) => !x.mook)) expect(villainById(c, m.id)?.factionId).toBe(s.factionId);
  for (const m of theirs.filter((x) => !x.mook)) expect(villainById(c, m.id)?.factionId).toBe(s.rival!.factionId);
  expect(s.threat.name).toContain(' vs ');
}

function fight(c: Campaign, s: ThreatSighting): { b: Battle; base: ScarBase } {
  const b = createBattle({
    worldSeed: c.worldSeed, seed: 3, center: s, player: c.roster.map((hero) => ({ hero })),
    enemy: s.threat.members.map((hero) => ({ hero, known: villainById(c, hero.id)?.known, crew: turfCrew(s, hero) })),
    scene: battleScene(s, turfCrews(c, s)),
  });
  return { b, base: { hits: b.city.hits.length, craters: b.craters.length, fields: b.city.fields.length } };
}

const middle = (us: Unit[]): P => ({ x: us.reduce((s, u) => s + u.x, 0) / us.length, y: us.reduce((s, u) => s + u.y, 0) / us.length });

describe('turf wars', () => {
  it('never come up at random: it takes two gangs', () => {
    const c = campaign(21);
    const rng = makeRng(1);
    const near = landPoint(c.worldSeed, makeRng(6), 5_000);
    for (let i = 0; i < 2_000; i++) expect(planCrime(c.worldSeed, rng, near).crime.rivals).toBeFalsy();
    for (let i = 0; i < 2_000; i++) expect(crimeReport(rng)).not.toContain('turf war');
    for (const seed of [21, 22, 23]) {
      const c = campaign(seed);
      for (let d = 0; d < 40; d++) {
        advanceDay(c);
        for (const s of c.sightings) if (s.kind === 'threat' && s.act === 'turf-war' && !s.missionKind) expectTwoSides(c, s);
      }
    }
  });

  it('are between neighbouring gangs, out on the street, with a crew from each', () => {
    const { c, f, g } = neighbours(5);
    const s = turfWar(c);
    expectTwoSides(c, s);
    expect(new Set([s.factionId, s.rival!.factionId])).toEqual(new Set([f.id, g.id]));
    expect(buildingAt(s.x, s.y, c.worldSeed)).toBeNull();
    expect(s.threat.desc).toContain(`with the ${factionById(c, s.rival!.factionId)!.name}`);

    // Gangs at opposite ends of the city have nothing to fight over.
    Object.assign(g, { x: f.x + 60_000, y: f.y });
    const rng = makeRng(2);
    for (let i = 0; i < 300; i++) expect(planJob(c, rng, 3 + (i % 3)).act).not.toBe('turf-war');
  });

  it('start with the crews squared up, at each other until they notice the heroes', () => {
    const c = campaign(21);
    const p = planCrime(c.worldSeed, makeRng(5), landPoint(c.worldSeed, makeRng(6), 5_000), 'turf-war');
    const ours = [person('Bulwark', [['Brute', 3, '山']]), generateMook(makeRng(1)), generateMook(makeRng(2))];
    const theirs = [person('Cinder', [['Blaster', 3, '火']]), generateMook(makeRng(3)), generateMook(makeRng(4))];
    const s = c.sightings.find((x): x is ThreatSighting => x.kind === 'threat')!;
    s.threat.members = [...ours, ...theirs];
    Object.assign(s, { x: p.at.x, y: p.at.y, act: 'turf-war', crime: p.crime.text, civilians: 0, rival: { ids: theirs.map((h) => h.id) } });
    const b = createBattle({
      worldSeed: c.worldSeed, seed: 3, center: s, player: [person('Spark', [['Blaster', 4, '火']])].map((hero) => ({ hero })),
      enemy: s.threat.members.map((hero) => ({ hero, crew: turfCrew(s, hero) })),
      scene: battleScene(s, ['Iron Teeth', 'Cinder Saints']),
    });
    expect(b.log[0]).toContain('the Iron Teeth and the Cinder Saints fighting a turf war');
    const crew = (k: number) => b.units.filter((u) => u.team === 1 && u.crew === k);
    expect(crew(0).map((u) => u.heroId)).toEqual(ours.map((h) => h.id));
    expect(crew(1).map((u) => u.heroId)).toEqual(theirs.map((h) => h.id));
    // Each crew holds its own end of the street.
    expect(dist(middle(crew(0)), middle(crew(1)))).toBeGreaterThan(15);

    const [brute, cinder] = [crew(0)[0], crew(1)[0]];
    const spark = b.units.find((u) => u.team === 0)!;
    expect(isFoe(brute, cinder)).toBe(true);
    expect(isAlly(brute, cinder)).toBe(false);
    expect(isAlly(brute, crew(0)[1])).toBe(true);
    const smash = actionsFor(b, brute).find((a) => a.kind === 'melee')!;
    brute.acted = false;
    expect(targetError(b, brute, smash, { unit: crew(0)[1] })).toBe('Pick an enemy');
    expect(targetError(b, brute, smash, { unit: cinder })).not.toBe('Pick an enemy');
    brute.acted = true;

    // Out in the open they see the heroes pull up at once. Put the heroes well out of sight, as if they'd come round a
    // corner: until they're noticed, the crews only go at each other.
    const away = findStandable(b, spark, spark.x + 3_000, spark.y, 200)!;
    Object.assign(spark, away);
    b.lastSeen[1].clear();
    b.scene!.alerted = false;
    expect(goesAfter(b, brute, cinder)).toBe(true);
    expect(goesAfter(b, brute, spark)).toBe(false);
    expect(goesAfter(b, spark, brute)).toBe(true);
    for (let round = 0; round < 3; round++) {
      beginTurn(b, 1);
      for (const _ of aiTurn(b, 1)) { /* drain */ }
      beginTurn(b, 0);
    }
    expect(b.scene!.alerted).toBe(false);
    expect(spark.health).toBe(1);
    expect(crew(0).some((u) => u.health < 1)).toBe(true);
    expect(crew(1).some((u) => u.health < 1)).toBe(true);

    // Once they know the heroes are there, they're fair game too.
    b.scene!.alerted = true;
    expect(goesAfter(b, brute, spark)).toBe(true);
    expect(goesAfter(b, brute, cinder)).toBe(true);
  });

  it('turn on the heroes once they come close, and only hit the other crew in passing', () => {
    const c = campaign(21);
    const p = planCrime(c.worldSeed, makeRng(5), landPoint(c.worldSeed, makeRng(6), 5_000), 'turf-war');
    const b = createBattle({
      worldSeed: c.worldSeed, seed: 3, center: p.at, player: [{ hero: person('Spark', [['Brute', 3, '雷']]) }],
      enemy: [{ hero: person('Bulwark', [['Brute', 3, '山']]), crew: 0 }, { hero: person('Cinder', [['Brute', 3, '火']]), crew: 1 }],
    });
    const [me, rival] = b.units.filter((u) => u.team === 1);
    const spark = b.units.find((u) => u.team === 0)!;
    const put = (u: Unit, dx: number, dy: number) => Object.assign(u, findStandable(b, u, p.at.x + dx, p.at.y + dy, 30)!);
    put(me, 0, 0);
    put(spark, me.x - p.at.x + 1, me.y - p.at.y);
    put(rival, me.x - p.at.x, me.y - p.at.y + 12);
    // The other crew's man is on his last legs, an easy kill for anyone who goes after him.
    rival.health = 0.05;
    beginTurn(b, 1);
    expect(dist(me, spark)).toBeLessThanOrEqual(2);
    expect(dist(me, rival)).toBeGreaterThan(4);
    // A hero within arm's reach: never mind going after the other crew.
    expect(planFor(b, me)?.target?.unit).toBe(spark);

    // With the heroes a long way off, it's the other crew they're after.
    put(spark, 1_500, 0);
    expect(dist(me, spark)).toBeGreaterThan(1_000);
    expect(planFor(b, me)?.target?.unit).toBe(rival);

    // But someone from the other crew who's right there is fair game, heroes or no heroes.
    put(spark, me.x - p.at.x + 1, me.y - p.at.y);
    put(rival, me.x - p.at.x - 1, me.y - p.at.y);
    expect(dist(me, rival)).toBeLessThanOrEqual(1);
    expect([spark, rival]).toContain(planFor(b, me)?.target?.unit);
  });

  it('end once either crew is down, and each gang loses its own goons', () => {
    const { c } = neighbours(5);
    const s = turfWar(c);
    c.sightings.push(s);
    const ours = factionById(c, s.factionId)!;
    const theirs = factionById(c, s.rival!.factionId)!;
    const { b, base } = fight(c, s);
    const rivals = b.units.filter((u) => u.team === 1 && u.crew === 1);
    for (const u of rivals) {
      u.down = true;
      u.health = 0;
    }
    const goons = [ours.goons, theirs.goons];
    const lost = rivals.filter((u) => u.kind === 'mook').length;
    const a = resolveBattle(c, s, b, true, base);
    expect(a.won).toBe(false);
    expect(a.ongoing).toBe(false);
    expect(c.sightings).not.toContain(s);
    expect(ours.goons).toBe(goons[0]);
    expect(theirs.goons).toBe(Math.max(0, goons[1] - lost));
  });

  it('carry on if you pull out with both crews still in it, and cost both gangs if you win', () => {
    const { c } = neighbours(5);
    const s = turfWar(c);
    c.sightings.push(s);
    const a = resolveBattle(c, s, fight(c, s).b, true, { hits: 0, craters: 0, fields: 0 });
    expect(a.ongoing).toBe(true);
    expect(c.sightings).toContain(s);
    expectTwoSides(c, s);

    const gangs = [factionById(c, s.factionId)!, factionById(c, s.rival!.factionId)!];
    for (const g of gangs) g.notoriety = 3;
    const { b, base } = fight(c, s);
    for (const u of b.units) if (u.team === 1) u.down = true;
    b.winner = 0;
    expect(resolveBattle(c, s, b, false, base).won).toBe(true);
    expect(gangs.map((g) => g.notoriety)).toEqual([2, 2]);
    expect(c.sightings).not.toContain(s);
  });

  it('nobody stops are settled between the gangs', () => {
    const { c, f, g } = neighbours(5);
    const s = turfWar(c);
    const notoriety = f.notoriety + g.notoriety;
    const goons = f.goons + g.goons;
    jobSucceeded(c, makeRng(2), s);
    expect(f.notoriety + g.notoriety).toBe(notoriety + 1);
    expect(f.goons + g.goons).toBeLessThan(goons);
    const said = c.news.at(-1)!;
    expect(said.text).toContain(f.name);
    expect(said.text).toContain(g.name);
    expect([said.x, said.y]).toEqual([s.x, s.y]);
  });
});
