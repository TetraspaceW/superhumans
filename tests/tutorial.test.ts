import { describe, expect, it } from 'vitest';
import { heroThinkerRating, startFactionInvestigation } from '../src/campaign/arcs';
import {
  MAX_KIT, advanceDay, buyGear, campaignRng, canCarry, defaultSquad, dismissMember, hireHuman, kitFor, newCampaign, offerHire,
  populateCity, type Campaign,
} from '../src/campaign/state';
import {
  GOGGLES, HANDS, backTutorial, crewFrom, firstSuperhuman, frontline, gogglesFor, hiredHands, hiredThinker, judgeCrews, layOnFirstFight,
  planFirstFight, playouts, recommended, squadGoggled, squadKit, stillToPay, stockTutorialBoard, thinks, trialWon, tutorialHires,
  tutorialStarters,
} from '../src/campaign/tutorial';
import { GEAR, gearCost, gearKind, generateHuman, heroTier } from '../src/core/generate';
import { makeRng } from '../src/core/rng';

/** A city at the start of the tutorial's second step: the recommended superhuman chosen, the hire board up. */
function begun(seed: number): Campaign {
  const c = newCampaign(seed);
  c.tutorial = { step: 'hero', hires: [] };
  c.roster.push(tutorialStarters(c).find(recommended)!);
  populateCity(c);
  Object.assign(c.tutorial, { step: 'hire', hires: tutorialHires(c) });
  return c;
}

describe('tutorial', () => {
  it('always offers a first superhuman who fights at 4 or better and has a hand free for the goggles', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const c = newCampaign(seed);
      const choices = tutorialStarters(c);
      expect(choices).toHaveLength(3);
      const picks = choices.filter(recommended);
      expect(picks.length).toBeGreaterThan(0);
      for (const h of picks) {
        const f = frontline(h)!;
        expect(['Blaster', 'Brute', 'Striker']).toContain(f.power.cls);
        expect(f.power.rating).toBeGreaterThanOrEqual(4);
        if (f.via) expect(['Tinker', 'Breaker', 'Changer']).toContain(f.via.cls);
        const gadgets = h.powers.filter((p) => p.cls === 'Tinker').flatMap((p) => p.sub ?? []);
        expect(gadgets.length).toBeLessThan(MAX_KIT);
      }
    }
  });

  it('puts a Thinker and two tier-3 hires on the board, affordable along with the goggles', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const c = begun(seed);
      const hires = c.tutorial!.hires.map((id) => c.forHire.find((x) => x.hero.id === id)!);
      expect(hires.every(Boolean)).toBe(true);
      const [thinker, ...fighters] = hires;
      expect(heroThinkerRating(thinker.hero)).toBeGreaterThan(0);
      for (const x of fighters) {
        expect(heroTier(x.hero)).toBe(3);
        expect(heroThinkerRating(x.hero)).toBe(0);
      }
      expect(new Set(c.forHire.map((x) => x.hero.name)).size).toBe(c.forHire.length);
      expect(hires.reduce((sum, x) => sum + x.cost, 0) + gearCost(gearKind(GOGGLES)!)).toBeLessThanOrEqual(c.renown);
    }
  });

  it("can't be stranded at the hire step: whatever you do, the board and your renown can still finish it", () => {
    for (let seed = 1; seed <= 40; seed++) {
      const c = begun(seed);
      const rng = makeRng(seed);
      // What the coach does whenever anything changes at HQ.
      const settle = () => {
        stockTutorialBoard(c);
        backTutorial(c);
      };
      // Someone expensive turns up looking for work, as the tutorial's fourth hire sometimes is.
      let badass = generateHuman(rng);
      while (heroTier(badass.hero) < 4) badass = generateHuman(rng);
      offerHire(c, badass, c.day + 5);
      for (let i = 0; i < 12; i++) {
        const r = rng.next();
        const affordable = c.forHire.filter((x) => x.cost <= c.renown);
        if (r < 0.45 && affordable.length) hireHuman(c, rng.pick(affordable));
        else if (r < 0.6) buyGear(c, rng.pick(GEAR).name);
        else if (r < 0.8) advanceDay(c);
        else if (c.roster.some((h) => h.mook)) dismissMember(c, rng.pick(c.roster.filter((h) => h.mook)));
        settle();
        expect(c.renown).toBeGreaterThanOrEqual(stillToPay(c));
      }
      // Now do as the coach says, the only thing it lets you do: a Thinker and two to fight, of those it recommends,
      // cheapest first, then the goggles.
      for (let i = 0; i < 4 && (!hiredThinker(c) || hiredHands(c).length < HANDS); i++) {
        const board = c.forHire.filter((x) => c.tutorial!.hires.includes(x.hero.id)).sort((a, b) => a.cost - b.cost);
        const x = hiredThinker(c) ? board[0] : board.find((y) => thinks(y.hero));
        expect(x, `city ${seed}: someone to hire`).toBeDefined();
        expect(hireHuman(c, x!), `city ${seed}: can afford ${x!.hero.name}`).toBe(true);
        settle();
      }
      expect(hiredThinker(c)).toBeDefined();
      expect(hiredHands(c).length).toBeGreaterThanOrEqual(HANDS);
      if (!c.gear.some((g) => g.gear === GOGGLES)) expect(buyGear(c, GOGGLES), `city ${seed}: can afford the goggles`).not.toBeNull();
      expect(firstSuperhuman(c), `city ${seed}: the superhuman is still on the team`).toBeDefined();
    }
  });

  it('plays the first fight out while you shop, with the goggles where the coach will say to put them', () => {
    const c = begun(11);
    for (const id of c.tutorial!.hires) hireHuman(c, c.forHire.find((x) => x.hero.id === id)!);
    startFactionInvestigation(c, campaignRng(c), c.factions[0].id, hiredThinker(c)!.id);
    const wearer = gogglesFor(c)!;
    expect(wearer).toBe(firstSuperhuman(c));
    // What each of them carries, by what it is and what it does.
    const carried = (squad: ReturnType<typeof squadKit>) =>
      squad.map(({ hero, kit }) => [hero.id, kit.map((g) => [g.gear ?? g.id, g.cls, g.rating, g.element, g.mundane])]);
    const before = squadKit(c, wearer);
    expect(before.find((x) => x.hero === wearer)!.kit.some((g) => g.gear === GOGGLES)).toBe(true);
    expect(planFirstFight(c, wearer).trial.setup.player).toEqual(before);
    c.equip[buyGear(c, GOGGLES)!.id] = wearer.id;
    expect(gogglesFor(c)).toBe(wearer);
    expect(carried(squadKit(c, gogglesFor(c)))).toEqual(carried(before));
    // Nobody gets a second pair once someone has them on.
    expect(squadKit(c, wearer).flatMap((x) => x.kit).filter((g) => g.gear === GOGGLES)).toHaveLength(1);
  });

  it('counts a second Thinker as one of the fighters', () => {
    const c = begun(3);
    const rng = makeRng(3);
    const pi = c.forHire.find((x) => x.hero.id === c.tutorial!.hires[0])!;
    let agent = generateHuman(rng);
    while (!(thinks(agent.hero) && heroTier(agent.hero) === 4)) agent = generateHuman(rng);
    c.renown = 1000;
    hireHuman(c, pi);
    hireHuman(c, offerHire(c, agent, c.day + 5));
    expect(hiredThinker(c)).toBe(pi.hero);
    expect(hiredHands(c)).toEqual([agent.hero]);
  });

  it('settles on the toughest crew the squad beat every time', () => {
    const t = true;
    const f = false;
    expect(crewFrom([[t, t], [t, t]], 2)).toBe(0);
    expect(crewFrom([[t], [t, t]], 2)).toBeNull();
    expect(crewFrom([[t, f], [t, t]], 2)).toBe(1);
    expect(crewFrom([[f], [, t], []], 2)).toBeNull();
    expect(crewFrom([[f], [f], [f]], 2)).toBe(2);
  });

  it('lays on a first fight the squad wins, whichever way round it is played', () => {
    const c = begun(7);
    for (const id of c.tutorial!.hires) expect(hireHuman(c, c.forHire.find((x) => x.hero.id === id)!)).toBe(true);
    expect(hiredThinker(c)).toBeDefined();
    expect(hiredHands(c)).toHaveLength(2);
    startFactionInvestigation(c, campaignRng(c), c.factions[0].id, hiredThinker(c)!.id);
    const superhuman = c.roster[0];
    const goggles = buyGear(c, GOGGLES)!;
    expect(canCarry(c, superhuman.id, goggles)).toBe(true);
    c.equip[goggles.id] = superhuman.id;
    expect(squadGoggled(c)).toBe(true);
    // The Thinker stays at HQ on the case: the superhuman and the two fighters go.
    expect(defaultSquad(c).map((h) => h.id).sort()).toEqual([superhuman, ...hiredHands(c)].map((h) => h.id).sort());

    const ff = planFirstFight(c);
    expect(ff.trial.setup.player.map((p) => p.hero)).toEqual(defaultSquad(c));
    expect(ff.trial.setup.player[0].kit).toEqual(kitFor(c, superhuman.id));
    const crew = judgeCrews(ff.trial);
    expect(playouts(ff.trial)).toBe(2 * ff.trial.seeds.length);
    // The seed the real fight uses, both ways round.
    for (const k of [0, 1]) expect(trialWon(ff.trial, crew, k)).toBe(true);

    const s = layOnFirstFight(c, ff, crew);
    expect(c.sightings).toContain(s);
    expect(s.found).toBe(true);
    expect(s.act).not.toBe('turf-war');
    expect(s.rival).toBeUndefined();
    expect(s.threat.members).toBe(ff.trial.crews[crew]);
    expect(s.threat.name).not.toContain(' vs ');
    expect(c.tutorial).toMatchObject({ jobId: s.id, seed: ff.trial.seeds[0] });
    for (const m of s.threat.members.filter((x) => !x.mook)) expect(c.villains.some((v) => v.hero === m && v.factionId === s.factionId)).toBe(true);
  }, 60_000);

  it('never lays on a turf war as the first fight', () => {
    for (let seed = 1; seed <= 30; seed++) {
      const c = begun(seed);
      for (const id of c.tutorial!.hires) hireHuman(c, c.forHire.find((x) => x.hero.id === id)!);
      startFactionInvestigation(c, campaignRng(c), c.factions[0].id, hiredThinker(c)!.id);
      const ff = planFirstFight(c, gogglesFor(c));
      expect(ff.sighting.act).not.toBe('turf-war');
      expect(ff.sighting.rival).toBeUndefined();
      expect(ff.trial.setup.scene?.crews).toBeUndefined();
    }
  });
});
