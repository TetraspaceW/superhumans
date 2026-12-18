import { describe, expect, it } from 'vitest';
import { aiTurn, alliesTurn } from '../src/battle/ai';
import {
  GUARD_RANGE, actionsFor, beginTurn, checkWinner, createBattle, dist, doAction, endTurn, findStandable, guarded, isFoe, startSeparation,
  targetError, unitStats, updateSightings, wouldTopple, yours,
} from '../src/battle/rules';
import { NEUTRAL, type Battle, type Unit } from '../src/battle/types';
import { CRIMES, TOWN_CRIMES, generateMook, generatePower, type Hero } from '../src/core/generate';
import type { Element } from '../src/core/elements';
import type { PowerClass } from '../src/core/powers';
import { makeRng } from '../src/core/rng';
import { buildingWeight, resolveBattle } from '../src/campaign/aftermath';
import { landPoint } from '../src/campaign/places';
import { battleScene, planCrime } from '../src/campaign/scenes';
import { advanceDay, newCampaign, populateCity, starterChoices, type Campaign, type ThreatSighting } from '../src/campaign/state';
import { buildingAt, buildingsInRect, isWater, roomAt } from '../src/world/city';

function campaign(seed: number): Campaign {
  const c = newCampaign(seed);
  c.roster.push(...starterChoices(c));
  populateCity(c);
  return c;
}

let ids = 0;
/** Someone with exactly these powers: no Thinker unless asked for, so nobody sees through walls. */
function person(name: string, powers: [PowerClass, number, Element][]): Hero {
  const rng = makeRng(++ids);
  return { id: `x${ids}`, name, bio: '', powers: powers.map(([cls, r, el]) => generatePower(rng, cls, r, el)) };
}

/** A crew caught robbing a bank: a Brute and two armed goons, holding `hostages` people. */
function bankJob(c: Campaign, hostages = 4, crew?: Hero[]): ThreatSighting {
  const s = c.sightings.find((x): x is ThreatSighting => x.kind === 'threat')!;
  const p = planCrime(c.worldSeed, makeRng(5), landPoint(c.worldSeed, makeRng(6), 5_000), 'bank');
  const rng = makeRng(9);
  s.threat.members = crew ?? [person('Bulwark', [['Brute', 4, '山']]), generateMook(rng), generateMook(rng)];
  Object.assign(s, { x: p.at.x, y: p.at.y, act: 'bank', crime: p.crime.text, civilians: hostages });
  return s;
}

function heist(c: Campaign, s: ThreatSighting, squad = [person('Spark', [['Blaster', 4, '火']]), person('Anvil', [['Brute', 4, '地']])]): Battle {
  return createBattle({
    worldSeed: c.worldSeed, seed: 3, center: s, player: squad.map((hero) => ({ hero })), enemy: s.threat.members.map((hero) => ({ hero })),
    scene: battleScene(s),
  });
}

const team = (b: Battle, t: number): Unit[] => b.units.filter((u) => u.team === t);

describe('crime scenes', () => {
  it('every job on the map happens somewhere that suits it', () => {
    const c = campaign(21);
    const venues = new Set<string>();
    for (let d = 0; d < 25; d++) {
      advanceDay(c);
      for (const s of c.sightings) {
        if (s.kind !== 'threat') continue;
        const crime = CRIMES.find((k) => k.id === s.act)!;
        expect(crime).toBeDefined();
        venues.add(crime.venue);
        const bd = buildingAt(s.x, s.y, c.worldSeed);
        if (crime.venue === 'tower') expect(bd?.house).toBe(false);
        else if (crime.venue === 'house') expect(bd?.house).toBe(true);
        else if (crime.venue === 'building') expect(bd).not.toBeNull();
        else expect(bd).toBeNull();
        if (crime.venue === 'shore') {
          const wet = [2, 4, 6, 8].some((r) => Array.from({ length: 16 }, (_, k) => k).some((k) => isWater(s.x + r * Math.cos(k / 2.5), s.y + r * Math.sin(k / 2.5), c.worldSeed)));
          expect(wet).toBe(true);
        }
        expect(s.civilians).toBeGreaterThanOrEqual(crime.count[0]);
        expect(s.civilians).toBeLessThanOrEqual(crime.count[1]);
        if (crime.held && s.civilians) expect(s.threat.desc).toContain('hostage');
      }
    }
    expect(venues.has('tower') || venues.has('house') || venues.has('building')).toBe(true);
    expect(venues.has('open') || venues.has('shore')).toBe(true);
  });

  it('truffle thefts turn up about 1% as often as any other job, inside a restaurant', () => {
    const c = campaign(21);
    const near = landPoint(c.worldSeed, makeRng(6), 5_000);
    const rng = makeRng(1);
    const counts = new Map<string, number>();
    for (let i = 0; i < 20_000; i++) {
      const id = planCrime(c.worldSeed, rng, near).crime.id;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const truffles = counts.get('truffle') ?? 0;
    // Against the ordinary jobs in town: the airport has a small share of its own.
    const others = [...counts].filter(([id]) => TOWN_CRIMES.some((k) => k.id === id && (k.weight ?? 1) >= 1)).map(([, n]) => n);
    expect(truffles).toBeGreaterThan(0);
    expect(truffles).toBeLessThan(0.03 * Math.min(...others));

    const s = c.sightings.find((x): x is ThreatSighting => x.kind === 'threat')!;
    const p = planCrime(c.worldSeed, makeRng(5), near, 'truffle');
    expect(buildingAt(p.at.x, p.at.y, c.worldSeed)).not.toBeNull();
    Object.assign(s, { x: p.at.x, y: p.at.y, act: 'truffle', crime: p.crime.text, civilians: 3 });
    const scene = battleScene(s)!;
    expect(scene.label).toBe('the restaurant');
    expect(scene.civilians[0]).toBe('Head chef');
    expect(scene.brief).toContain('stealing the truffle from a restaurant (3 hostages)');
  });

  it('a bank job puts the crew inside the bank with the hostages, and the heroes outside', () => {
    const c = campaign(7);
    const s = bankJob(c);
    const bd = buildingAt(s.x, s.y, c.worldSeed)!;
    expect(bd.house).toBe(false);
    const b = heist(c, s);
    expect(b.scene?.building?.id).toBe(bd.id);
    expect(b.scene?.alerted).toBe(false);
    expect(b.log[0]).toContain('robbing a bank (4 hostages)');
    for (const u of team(b, 1)) expect(b.city.inside(u.x, u.y)?.id).toBe(bd.id);
    const civilians = team(b, NEUTRAL);
    expect(civilians.map((u) => u.name)).toContain('Bank manager');
    expect(civilians.length).toBe(4);
    for (const u of civilians) {
      expect(u.kind).toBe('civilian');
      expect(b.city.inside(u.x, u.y)?.id).toBe(bd.id);
      expect(guarded(b, u)).toBe(true);
    }
    // One goon watches the hostages, all in the one room; the other is on a door.
    const goons = team(b, 1).filter((u) => u.kind === 'mook');
    expect(goons.filter((u) => civilians.some((v) => dist(u, v) <= 1)).length).toBeGreaterThanOrEqual(1);
    const room = roomAt(bd, civilians[0].x, civilians[0].y);
    expect(room).toBeGreaterThanOrEqual(0);
    for (const u of civilians) expect(roomAt(bd, u.x, u.y)).toBe(room);
    expect(goons.some((u) => roomAt(bd, u.x, u.y) === room)).toBe(true);
    expect(goons.filter((u) => bd.doors.some((d) => dist(u, d) <= 2)).length).toBeGreaterThanOrEqual(1);
    const sep = startSeparation(4, 4);
    for (const u of team(b, 0)) {
      expect(b.city.cell(u.x, u.y).kind).toBe('open');
      expect(dist(u, b.scene!)).toBeGreaterThan(sep * 0.8);
    }
    // Nobody is standing on anyone else.
    const cells = new Set(b.units.map((u) => `${u.x},${u.y}`));
    expect(cells.size).toBe(b.units.length);
  });

  it('until they notice the heroes, the villains get on with the job', () => {
    const c = campaign(7);
    const b = heist(c, bankJob(c));
    const where = () => team(b, 1).map((u) => `${u.x},${u.y}`).join(';');
    const before = where();
    endTurn(b);
    expect([...aiTurn(b, 1)].flat()).toEqual([]);
    expect(where()).toBe(before);
    beginTurn(b, 0);
    expect(b.scene!.alerted).toBe(false);

    // A fight breaking out down the street is loud enough to give the game away.
    const hero = team(b, 0)[0];
    const sc = b.scene!.building!;
    const other = buildingsInRect(hero.x - 200, hero.y - 200, hero.x + 200, hero.y + 200, c.worldSeed)
      .find((bd) => bd.id !== sc.id && Math.hypot(bd.x0 - b.scene!.x, bd.y0 - b.scene!.y) > 150)!;
    const y = Math.floor((other.y0 + other.y1) / 2);
    const spot = findStandable(b, hero, other.x0 - 1, y, 3, (x) => x < other.x0)!;
    Object.assign(hero, spot);
    const smash = actionsFor(b, hero).find((a) => a.kind === 'melee')!;
    doAction(b, hero, smash, { x: other.x0, y: Math.max(other.y0 + 1, Math.min(other.y1 - 2, spot.y)) });
    expect(b.scene!.alerted).toBe(true);
    expect(b.log).toContain("The villains know you're here.");
    endTurn(b);
    expect([...aiTurn(b, 1)].flat().length).toBeGreaterThan(0);
    expect(where()).not.toBe(before);
  });

  it('seeing a hero raises the alarm too', () => {
    const c = campaign(7);
    const b = heist(c, bankJob(c));
    const villain = team(b, 1)[0];
    const hero = team(b, 0)[0];
    Object.assign(hero, findStandable(b, hero, villain.x + 2, villain.y, 6)!);
    updateSightings(b);
    expect(b.scene!.alerted).toBe(true);
  });

  it("civilians can be targeted like normal NPCs, but don't decide who wins", () => {
    const c = campaign(7);
    const b = heist(c, bankJob(c), [person('Spark', [['Blaster', 4, '火'], ['Thinker', 3, '天']])]);
    const hero = team(b, 0)[0];
    const civilian = team(b, NEUTRAL)[0];
    // Stand next to the civilian so line of sight and melee/ranged reach are clear.
    const spot = findStandable(b, hero, civilian.x + 1, civilian.y, 4)!;
    Object.assign(hero, spot);
    const analyze = actionsFor(b, hero).find((x) => x.kind === 'analyze')!;
    expect(targetError(b, hero, analyze, { unit: civilian })).toBeNull();
    doAction(b, hero, analyze, { unit: civilian });
    expect(civilian.analyzed).toBe(true);
    expect(b.log.some((l) => l.includes('analyzes') && l.includes('no powers'))).toBe(true);

    // Direct attacks work on civilians and attribute the harm to the attacker's side.
    hero.acted = false;
    const blast = actionsFor(b, hero).find((x) => x.kind === 'ranged')!;
    expect(targetError(b, hero, blast, { unit: civilian })).toBeNull();
    doAction(b, hero, blast, { unit: civilian });
    expect(civilian.down).toBe(true);
    expect(civilian.harmedBy).toBe(0);

    // Remaining civilians still don't decide who wins.
    for (const u of team(b, 1)) u.down = true;
    expect(checkWinner(b)).toBe(0);
    expect(team(b, NEUTRAL).filter((u) => !u.down).length).toBeGreaterThan(0);
  });

  it('hostages stay put while guarded, then run for it and get clear', () => {
    const c = campaign(7);
    const b = heist(c, bankJob(c, 5));
    const civilians = team(b, NEUTRAL);
    const at = civilians.map((u) => `${u.x},${u.y}`).join(';');
    beginTurn(b, 0);
    expect(civilians.map((u) => `${u.x},${u.y}`).join(';')).toBe(at);

    // Everyone but one villain goes down, and the last is well away from the hostages.
    const [last, ...rest] = team(b, 1);
    for (const u of rest) u.down = true;
    const away = { x: 2 * b.scene!.x - b.scene!.safe.x, y: 2 * b.scene!.y - b.scene!.safe.y };
    const dx = Math.sign(away.x - b.scene!.x) * 300;
    const dy = Math.sign(away.y - b.scene!.y) * 300;
    Object.assign(last, findStandable(b, last, b.scene!.x + dx, b.scene!.y + dy, 60)!);
    for (const u of civilians) expect(dist(u, last)).toBeGreaterThan(GUARD_RANGE);
    // A security guard who gets clear stays to help (see below); everyone else goes home.
    const guards = civilians.filter((u) => u.name === 'Security guard');
    for (let i = 0; i < 15 && civilians.some((u) => !u.down && !u.ally); i++) beginTurn(b, 0);
    for (const u of civilians) {
      expect(u.health).toBe(1);
      if (guards.includes(u)) expect(u.ally).toBe(true);
      else expect(u.safe).toBe(true);
    }
    expect(b.log.filter((l) => l.endsWith('gets clear.')).length).toBe(5 - guards.length);
    expect(b.log.filter((l) => l.endsWith('turns back to help.')).length).toBe(guards.length);
  });

  it("a security guard who gets clear comes back armed to help, on their own account and at their own risk", () => {
    const c = campaign(7);
    const s = bankJob(c, 4);
    const b = heist(c, s);
    const civilians = team(b, NEUTRAL);
    // However the hostages were drawn, make one of them the guard.
    const guard = civilians[civilians.length - 1];
    guard.name = 'Security guard';
    const others = civilians.filter((u) => u !== guard);
    const [last, ...rest] = team(b, 1);
    for (const u of rest) u.down = true;
    const away = { x: 2 * b.scene!.x - b.scene!.safe.x, y: 2 * b.scene!.y - b.scene!.safe.y };
    const dx = Math.sign(away.x - b.scene!.x) * 300;
    const dy = Math.sign(away.y - b.scene!.y) * 300;
    Object.assign(last, findStandable(b, last, b.scene!.x + dx, b.scene!.y + dy, 60)!);
    for (let i = 0; i < 15 && !guard.ally; i++) beginTurn(b, 0);

    // Off the civilians' books and onto your side, with a gun and the training that came with the job.
    expect(guard.ally).toBe(true);
    expect(guard.down).toBe(false);
    expect(guard.team).toBe(0);
    expect(guard.kind).toBe('mook');
    expect(guard.safe).toBeUndefined();
    const gun = guard.powers.find((p) => p.gear);
    const training = guard.powers.find((p) => !p.gear);
    expect(gun).toMatchObject({ cls: 'Blaster', rating: 2, mundane: true });
    expect(training).toMatchObject({ cls: 'Striker', rating: 2, mundane: true });
    expect(guard.powers.length).toBe(2);
    expect(b.log.some((l) => l === 'Security guard gets clear, draws their gun and turns back to help.')).toBe(true);
    // Yours to fight beside, but not to command.
    expect(yours(guard)).toBe(false);
    expect(team(b, 0).filter(yours).length).toBe(2);

    // They take their turn once you've had yours, and go after the villain still standing.
    guard.acted = false;
    guard.moveLeft = unitStats(guard).move;
    const before = { x: guard.x, y: guard.y };
    const steps = [...alliesTurn(b)];
    expect(steps.length).toBe(1);
    expect(steps[0].some((e) => 'id' in e && e.id === guard.id)).toBe(true);
    expect(dist(guard, last)).toBeLessThan(dist(before, last));
    // Nobody else on your side moves on their own.
    for (const u of team(b, 0)) if (u !== guard) expect(steps.flat().some((e) => e.t === 'move' && e.id === u.id)).toBe(false);

    // The villains treat them like anyone else on your side.
    expect(isFoe(last, guard)).toBe(true);

    // An ally can't hold the fight for you: with the squad down, it's lost.
    const squad = team(b, 0).filter(yours);
    for (const u of squad) u.down = true;
    expect(checkWinner(b)).toBe(1);
    for (const u of squad) u.down = false;
    b.winner = null;

    // Hurt, even by your own side, they still count as brought out safe, and nobody holds it against you.
    Object.assign(guard, { down: true, health: 0 });
    for (const u of others) Object.assign(u, { down: true, safe: true });
    last.down = true;
    b.winner = 0;
    const a = resolveBattle(c, s, b, false, { hits: b.city.hits.length, craters: b.craters.length, fields: b.city.fields.length });
    expect(a.freed).toBe(4);
    expect(a.harmed).toBe(0);
    expect(a.harmedByOthers).toBe(0);
    expect(a.civilianRenown).toBe(Math.round(s.threat.reward * 0.1 * 4));
  });

  it('bystanders in the street run for it straight away', () => {
    const c = campaign(7);
    const s = bankJob(c);
    const p = planCrime(c.worldSeed, makeRng(2), s, 'rampage');
    Object.assign(s, { x: p.at.x, y: p.at.y, act: 'rampage', civilians: 4 });
    const b = heist(c, s);
    expect(b.scene!.building).toBeNull();
    expect(b.scene!.held).toBe(false);
    const civilians = team(b, NEUTRAL);
    for (let i = 0; i < 8 && civilians.some((u) => !u.down); i++) beginTurn(b, 0);
    for (const u of civilians) expect(u.safe).toBe(true);
  });

  it('blasts hurt civilians, and the harm is laid at the door of whoever did it', () => {
    const c = campaign(7);
    const shaker = person('Quake', [['Shaker', 6, '天']]);
    const b = heist(c, bankJob(c), [shaker]);
    const hero = team(b, 0)[0];
    const civilian = team(b, NEUTRAL)[0];
    Object.assign(hero, findStandable(b, hero, b.scene!.x, b.scene!.y - 400, 40, (x, y) => b.city.cell(x, y).kind === 'open')!);
    const shake = actionsFor(b, hero).find((a) => a.kind === 'aoe')!;
    doAction(b, hero, shake, { x: civilian.x, y: civilian.y });
    const hurt = team(b, NEUTRAL).filter((u) => u.down);
    expect(hurt.length).toBeGreaterThan(0);
    for (const u of hurt) expect(u.harmedBy).toBe(0);
    expect(b.log.some((l) => l.endsWith('is badly hurt!'))).toBe(true);

    // The same blast from a villain is on the villains' account.
    const c2 = campaign(7);
    const b2 = heist(c2, bankJob(c2, 4, [person('Tremor', [['Shaker', 6, '天']])]));
    const villain = team(b2, 1)[0];
    villain.acted = false;
    const target = team(b2, NEUTRAL)[0];
    doAction(b2, villain, actionsFor(b2, villain).find((a) => a.kind === 'aoe')!, { x: target.x, y: target.y });
    const hurt2 = team(b2, NEUTRAL).filter((u) => u.down);
    expect(hurt2.length).toBeGreaterThan(0);
    for (const u of hurt2) expect(u.harmedBy).toBe(1);
  });

  it('freed hostages earn renown, the ones you hurt cost it, and the villains get the blame for theirs', () => {
    const c = campaign(7);
    const s = bankJob(c, 5);
    const b = heist(c, s);
    const [safe, yours, theirs] = team(b, NEUTRAL);
    Object.assign(safe, { down: true, safe: true });
    Object.assign(yours, { down: true, health: 0, harmedBy: 0 });
    Object.assign(theirs, { down: true, health: 0, harmedBy: 1 });
    for (const u of team(b, 1)) u.down = true;
    b.winner = 0;
    const renown = c.renown;
    const a = resolveBattle(c, s, b, false, { hits: b.city.hits.length, craters: b.craters.length, fields: b.city.fields.length });
    expect(a.won).toBe(true);
    expect(a.freed).toBe(3);
    expect(a.harmed).toBe(1);
    expect(a.harmedByOthers).toBe(1);
    expect(a.civilianRenown).toBe(Math.round(s.threat.reward * (0.1 * 3 - 0.5)));
    expect(c.renown).toBe(renown + s.threat.reward + a.civilianRenown);
    const story = c.news[c.news.length - 1].text;
    expect(story).toContain('3 civilians brought out safe.');
    expect(story).toContain('1 civilian hurt by your team.');
    expect(story).toContain(`1 civilian hurt by ${s.threat.name}.`);
  });

  it('level the city around the bank to win, and you would have done better to pull out', () => {
    const levelIt = (c: Campaign) => {
      const s = bankJob(c);
      const b = heist(c, s, [person('Quake', [['Shaker', 7, '天']])]);
      const hero = team(b, 0)[0];
      Object.assign(hero, findStandable(b, hero, b.scene!.x, b.scene!.y - 200, 40, (x, y) => b.city.cell(x, y).kind === 'open')!);
      const shake = actionsFor(b, hero).find((a) => a.kind === 'aoe')!;
      const warned = wouldTopple(b, hero, shake, s);
      doAction(b, hero, shake, { x: s.x, y: s.y });
      for (const u of team(b, 1)) u.down = true;
      b.winner = 0;
      return { s, b, warned };
    };
    const c = campaign(7);
    c.renown = 100_000;
    const { s, b, warned } = levelIt(c);
    // The targeting preview warned of exactly what came down, and it's all on your account.
    expect(warned).toBeGreaterThan(1);
    expect(b.razed[0].length).toBe(warned);
    expect(b.razed[1].length).toBe(0);
    const a = resolveBattle(c, s, b, false, { hits: 0, craters: 0, fields: 0 });
    expect(a.won).toBe(true);
    expect(a.razed).toBe(warned);
    expect(a.razedRenown).toBe(-Math.round(s.threat.reward * 0.15 * b.razed[0].reduce((t, bd) => t + buildingWeight(bd), 0)));
    // Pulling out would have left your renown where it was; winning like this costs more than the job was worth.
    expect(a.reward + a.civilianRenown + a.razedRenown).toBeLessThan(-s.threat.reward);
    expect(c.news[c.news.length - 1].text).toContain(`${warned} buildings brought down by your team.`);

    // Even with nothing to lose, the papers take the reward back.
    const broke = campaign(7);
    broke.renown = 0;
    const job = levelIt(broke);
    resolveBattle(broke, job.s, job.b, false, { hits: 0, craters: 0, fields: 0 });
    expect(broke.renown).toBe(0);
  });

  it('pull out and the crew keeps whoever it was still holding', () => {
    const c = campaign(7);
    const s = bankJob(c, 5);
    const b = heist(c, s);
    const [safe, hurt] = team(b, NEUTRAL);
    Object.assign(safe, { down: true, safe: true });
    Object.assign(hurt, { down: true, health: 0, harmedBy: 1 });
    const a = resolveBattle(c, s, b, true, { hits: b.city.hits.length, craters: b.craters.length, fields: b.city.fields.length });
    expect(a.won).toBe(false);
    expect(a.freed).toBe(1);
    expect(a.ongoing).toBe(true);
    expect(s.civilians).toBe(3);
    expect(battleScene(s)!.civilians.length).toBe(3);
  });
});
