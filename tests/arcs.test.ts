import { describe, expect, it } from 'vitest';
import { createBattle } from '../src/battle/rules';
import {
  ALL_TRAITS, assignLead, brokenWingCount, heroThinkerRating, isDistantVillain, isInvestigating,
  leadDaysRemaining, leadWorkPerDay, startFactionInvestigation, wingsNeededForCore, type Lead,
} from '../src/campaign/arcs';
import { resolveBattle, type ScarBase } from '../src/campaign/aftermath';
import { liveCraters, liveFields, liveHits } from '../src/campaign/damage';
import {
  MAX_ROSTER, advanceDay, dailyUpkeep, dismissMember, fitToFight, newCampaign, parseSave, populateCity,
  starterChoices, totalUpkeep, type Campaign, type ThreatSighting,
} from '../src/campaign/state';
import { factionById, factionMembers, villainById } from '../src/campaign/underworld';
import { generateHero, generateHuman, heroTier } from '../src/core/generate';
import { makeRng } from '../src/core/rng';

function freshCampaign(seed: number): Campaign {
  const c = newCampaign(seed);
  c.roster.push(...starterChoices(c));
  c.renown = 5000;
  populateCity(c);
  return c;
}

function winSighting(c: Campaign, s: ThreatSighting) {
  const b = createBattle({
    worldSeed: c.worldSeed,
    seed: 19,
    center: s,
    player: c.roster.slice(0, 4).map((hero) => ({ hero })),
    enemy: s.threat.members.map((hero) => ({ hero, known: villainById(c, hero.id)?.known })),
    scars: { hits: liveHits(c.damage, c.day), craters: liveCraters(c.damage, c.day), fields: liveFields(c.damage, c.day) },
  });
  const base: ScarBase = { hits: b.city.hits.length, craters: b.craters.length, fields: b.city.fields.length };
  for (const u of b.units) if (u.team === 1) u.down = true;
  b.winner = 0;
  return resolveBattle(c, s, b, false, base);
}

describe('campaign arcs and autonomous wings', () => {
  it('starts in Arc 1 (Street era) with autonomous wings, independent gangs, and a distant mastermind', () => {
    const c = freshCampaign(101);
    const arc = c.arc!;
    expect(arc.index).toBe(1);
    expect(arc.band.era).toBe('street');
    expect(arc.phase).toBe('active');
    expect(arc.org.traits.length).toBe(2);
    for (const t of arc.org.traits) expect(ALL_TRAITS).toContain(t);
    expect(arc.org.wings.length).toBe(3);

    // Every wing is backed by a real Faction, and independent gangs also exist alongside them.
    for (const w of arc.org.wings) {
      const f = factionById(c, w.factionId);
      expect(f).toBeDefined();
      expect(factionMembers(c, f!).length).toBeGreaterThan(0);
      expect(w.status).toBe('hidden');
    }
    const wingIds = new Set(arc.org.wings.map((w) => w.factionId));
    expect(c.factions.some((f) => !wingIds.has(f.id))).toBe(true);

    // Distant mastermind & inner circle stay off normal street jobs.
    expect(isDistantVillain(c, arc.org.mastermindId)).toBe(true);
    for (let d = 0; d < 25; d++) {
      advanceDay(c);
      for (const s of c.sightings) {
        if (s.kind !== 'threat' || s.missionKind === 'hq') continue;
        for (const m of s.threat.members) {
          expect(isDistantVillain(c, m.id)).toBe(false);
        }
      }
    }
  });

  it('paces threats and recruits using the arc tier band while keeping lower-tier street jobs alive', () => {
    const c = freshCampaign(202);
    const streetTiers: number[] = [];
    for (let d = 0; d < 35; d++) {
      advanceDay(c);
      for (const s of c.sightings) if (s.kind === 'threat' && !s.missionKind) streetTiers.push(s.threat.tier);
    }
    const streetMean = streetTiers.reduce((a, b) => a + b, 0) / streetTiers.length;
    expect(streetMean).toBeGreaterThanOrEqual(2.8);
    expect(streetMean).toBeLessThanOrEqual(4.8);
  });
});

describe('player-driven leads, false positives, twists, and Thinker analysis', () => {
  it('blocks assigned investigators from combat, accelerates with Thinker rating, and expires cold leads', () => {
    const c = freshCampaign(303);
    const rng = makeRng(303);
    const thinker = generateHero(rng, 4, { cls: 'Thinker' });
    const brute = generateHero(rng, 4, { cls: 'Brute' });
    // Ensure brute has no Thinker power.
    brute.powers = brute.powers.filter((p) => p.cls !== 'Thinker');
    c.roster = [thinker, brute];

    const wing = c.arc!.org.wings[0];
    const hotLead: Lead = {
      id: 'l-test-1',
      title: 'Coded manifest',
      detail: 'Test lead',
      sourceFactionId: wing.factionId,
      targetFactionId: wing.factionId,
      createdDay: c.day,
      expiresDay: c.day + 4,
      workRequired: 8,
      workDone: 0,
      kind: 'wing-clue',
    };
    const coldLead: Lead = {
      id: 'l-test-2',
      title: 'Stale rumour',
      detail: 'Left unworked',
      createdDay: c.day,
      expiresDay: c.day + 2,
      workRequired: 8,
      workDone: 0,
      kind: 'wing-clue',
    };
    c.arc!.leads.push(hotLead, coldLead);

    expect(heroThinkerRating(thinker)).toBeGreaterThan(0);
    expect(leadWorkPerDay(thinker)).toBeGreaterThan(leadWorkPerDay(brute));
    expect(leadDaysRemaining(hotLead, thinker)).toBeLessThan(leadDaysRemaining(hotLead, brute));

    expect(assignLead(c, hotLead.id, thinker.id)).toBe(true);
    expect(isInvestigating(c, thinker.id)).toBe(true);
    expect(fitToFight(c, thinker)).toBe(false);
    expect(fitToFight(c, brute)).toBe(true);

    // Advance days: hotLead completes and spawns a distinguished mission; coldLead expires!
    for (let i = 0; i < 4; i++) advanceDay(c);
    expect(hotLead.resolved).toBe(true);
    expect(isInvestigating(c, thinker.id)).toBe(false);
    expect(fitToFight(c, thinker)).toBe(true);
    expect(coldLead.resolved).toBe(true);
    expect(coldLead.outcomeNote).toMatch(/cold/i);

    const mission = c.sightings.find((s): s is ThreatSighting => s.kind === 'threat' && s.leadId === hotLead.id);
    expect(mission).toBeDefined();
    expect(mission!.found).toBe(true);
    expect(mission!.missionKind).toBe('lead');
    expect(mission!.act).toBe('shipment');
  });

  it('supports false positives (clearing independent gangs) and planted ambushes', () => {
    const c = freshCampaign(404);
    const rng = makeRng(404);
    const wingIds = new Set(c.arc!.org.wings.map((w) => w.factionId));
    const indep = c.factions.find((f) => !wingIds.has(f.id))!;

    // High-rated Thinker catches a false positive and clears the gang cleanly.
    const sharpThinker = generateHero(rng, 5, { cls: 'Thinker' });
    c.roster = [sharpThinker];
    const fpLead: Lead = {
      id: 'l-fp',
      title: 'Suspicious fence',
      detail: 'Might be independent',
      sourceFactionId: indep.id,
      targetFactionId: indep.id,
      createdDay: c.day,
      expiresDay: c.day + 5,
      workRequired: 4,
      workDone: 0,
      kind: 'false-positive',
    };
    const ambushLead: Lead = {
      id: 'l-ambush',
      title: 'Too-clean drop',
      detail: 'Staged trap',
      sourceFactionId: c.arc!.org.wings[0].factionId,
      targetFactionId: c.arc!.org.wings[0].factionId,
      createdDay: c.day,
      expiresDay: c.day + 6,
      workRequired: 4,
      workDone: 0,
      kind: 'ambush',
    };
    c.arc!.leads.push(fpLead, ambushLead);

    assignLead(c, fpLead.id, sharpThinker.id);
    advanceDay(c);
    expect(fpLead.resolved).toBe(true);
    expect(c.arc!.org.clearedFactions).toContain(indep.id);

    assignLead(c, ambushLead.id, sharpThinker.id);
    advanceDay(c);
    const ambush = c.sightings.find((s): s is ThreatSighting => s.kind === 'threat' && s.leadId === ambushLead.id);
    expect(ambush).toBeDefined();
    expect(ambush!.missionKind).toBe('ambush');
    expect(ambush!.missionLabel).toBe('Trap Detected');
    expect(ambush!.act).toBe('ambush');
  });

  it('lets you put a Thinker directly on investigating a gang (exposing a wing or clearing an independent)', () => {
    const c = freshCampaign(455);
    const rng = makeRng(455);
    const thinker = generateHero(rng, 5, { cls: 'Thinker' });
    c.roster = [thinker];

    const wing = c.arc!.org.wings[0];
    const wingIds = new Set(c.arc!.org.wings.map((w) => w.factionId));
    const indep = c.factions.find((f) => !wingIds.has(f.id))!;

    // Investigating a hidden wing opens a surveillance lead, blocks combat, and spawns a traced op.
    const wingLead = startFactionInvestigation(c, rng, wing.factionId, thinker.id)!;
    expect(wingLead).not.toBeNull();
    expect(wingLead.sourceFactionId).toBe(wing.factionId);
    expect(isInvestigating(c, thinker.id)).toBe(true);
    expect(fitToFight(c, thinker)).toBe(false);
    for (let i = 0; i < 3 && !wingLead.resolved; i++) advanceDay(c);
    expect(wingLead.resolved).toBe(true);
    expect(wing.status).not.toBe('hidden');
    expect(c.sightings.some((s) => s.kind === 'threat' && s.leadId === wingLead.id)).toBe(true);

    // Investigating an independent gang clears it cleanly with a sharp Thinker.
    const indepLead = startFactionInvestigation(c, rng, indep.id, thinker.id)!;
    expect(indepLead).not.toBeNull();
    for (let i = 0; i < 3 && !indepLead.resolved; i++) advanceDay(c);
    expect(indepLead.resolved).toBe(true);
    expect(c.arc!.org.clearedFactions).toContain(indep.id);
  });
});

describe('arc completion, power shifts, Endgame, and Postgame cycling', () => {
  function clearCurrentArc(c: Campaign): void {
    const arc = c.arc!;
    const rng = makeRng(arc.index * 999);
    const investigator = generateHero(rng, 10, { cls: 'Thinker' });
    c.roster = [investigator, generateHero(rng, 10, { cls: 'Brute' })];
    c.renown = 100_000;

    // Break enough wings to unlock Mastermind trace.
    const needed = wingsNeededForCore(arc.org);
    for (let i = 0; i < needed; i++) {
      const w = arc.org.wings[i];
      w.status = 'exposed';
      w.exposure = 2;
      const lead: Lead = {
        id: `l-str-${arc.index}-${i}`,
        title: 'Safehouse trail',
        detail: 'Direct trail',
        sourceFactionId: w.factionId,
        targetFactionId: w.factionId,
        createdDay: c.day,
        expiresDay: c.day + 5,
        workRequired: 5,
        workDone: 0,
        kind: 'stronghold',
      };
      arc.leads.push(lead);
      assignLead(c, lead.id, investigator.id);
      advanceDay(c);
      const stronghold = c.sightings.find((s): s is ThreatSighting => s.kind === 'threat' && s.missionKind === 'stronghold' && s.factionId === w.factionId)!;
      expect(stronghold).toBeDefined();
      expect(stronghold.act).toBe('stronghold');
      const res = winSighting(c, stronghold);
      expect(res.wingBroken).toBeDefined();
    }
    expect(brokenWingCount(arc.org)).toBeGreaterThanOrEqual(needed);
    expect(arc.org.orgNameKnown).toBe(true);
    expect(arc.org.heat).toBeGreaterThan(0);

    // Trace the Mastermind and assault Org HQ.
    const coreLead: Lead = {
      id: `l-core-${arc.index}`,
      title: 'Upstream trace',
      detail: 'Points to HQ',
      createdDay: c.day,
      expiresDay: c.day + 5,
      workRequired: 5,
      workDone: 0,
      kind: 'mastermind-trace',
    };
    arc.leads.push(coreLead);
    assignLead(c, coreLead.id, investigator.id);
    advanceDay(c);
    expect(arc.org.mastermindKnown).toBe(true);
    expect(arc.org.hqRevealed).toBe(true);

    const hq = c.sightings.find((s): s is ThreatSighting => s.kind === 'threat' && s.missionKind === 'hq')!;
    expect(hq).toBeDefined();
    expect(hq.act).toBe('headquarters');
    const res = winSighting(c, hq);
    expect(res.orgDefeated).toBeDefined();
    expect(arc.phase).toBe('vacuum');
  }

  it('gives you another shot at the Mastermind if the HQ mission expires', () => {
    const c = freshCampaign(606);
    const arc = c.arc!;
    for (const w of arc.org.wings) Object.assign(w, { status: 'broken', exposure: 2 });
    // The trail to HQ was traced, and then went cold: the mission is no longer on the map.
    Object.assign(arc.org, { hqRevealed: true, mastermindKnown: true, orgNameKnown: true, hqSightingId: 'gone' });
    const traced = () => arc.leads.some((l) => l.kind === 'mastermind-trace');
    for (let d = 0; d < 60 && !traced(); d++) advanceDay(c);
    expect(arc.org.hqRevealed).toBe(false);
    expect(traced()).toBe(true);
  });

  it('climbs Street -> City -> Regional -> Endgame and cycles indefinitely into Postgame', () => {
    const c = freshCampaign(505);
    const eras: string[] = [];

    for (let expectedArc = 1; expectedArc <= 5; expectedArc++) {
      expect(c.arc!.index).toBe(expectedArc);
      eras.push(c.arc!.band.era);
      clearCurrentArc(c);
      if (expectedArc === 4) {
        expect(c.arc!.endgameWon).toBe(true);
        expect(c.arc!.endgamePending).toBe(true);
        c.arc!.endgamePending = false;
      }
      // Wait out the power vacuum until the next organisation settles in.
      for (let d = 0; d < 8 && c.arc!.phase === 'vacuum'; d++) advanceDay(c);
      expect(c.arc!.phase).toBe('active');
    }

    expect(eras).toEqual(['street', 'city', 'regional', 'endgame', 'postgame']);
    expect(c.arc!.index).toBe(6);
    expect(c.arc!.band.era).toBe('postgame');
    expect(c.arc!.archive.length).toBe(5);
  });
});

describe('bigger roster, daily renown upkeep drain, and walkouts', () => {
  it('supports up to 16 members and drains renown for both superhumans and hired humans', () => {
    expect(MAX_ROSTER).toBe(16);
    const c = freshCampaign(606);
    const rng = makeRng(606);
    const human = generateHuman(rng).hero;
    const superhuman = generateHero(rng, 5);
    c.roster = [human, superhuman];

    expect(dailyUpkeep(human)).toBeGreaterThan(0);
    expect(dailyUpkeep(superhuman)).toBeGreaterThan(dailyUpkeep(human));

    c.renown = 100;
    const drain = totalUpkeep(c);
    advanceDay(c);
    expect(c.renown).toBe(100 - drain);
  });

  it('walks out the highest-upkeep member back to the city when renown stays dry, and prevents softlock', () => {
    const c = freshCampaign(707);
    const rng = makeRng(707);
    const heavy = generateHero(rng, 7);
    const light = generateHero(rng, 3);
    c.roster = [heavy, light];
    c.renown = 0;

    // Day 1 shortfall: warning, nobody walks out yet.
    advanceDay(c);
    expect(c.roster).toContain(heavy);
    expect(c.upkeepMissed).toBe(1);

    // Day 2 shortfall: highest-upkeep member walks out and returns to the city as a recruit sighting.
    advanceDay(c);
    expect(c.roster).not.toContain(heavy);
    expect(c.roster).toContain(light);
    expect(c.sightings.some((s) => s.kind === 'recruit' && s.hero.id === heavy.id && s.found)).toBe(true);

    // Dismissing also returns a member cleanly to the city.
    dismissMember(c, light);
    expect(c.roster.length).toBe(0);
    expect(c.sightings.some((s) => s.kind === 'recruit' && s.hero.id === light.id)).toBe(true);

    // Anti-softlock: with an empty roster and 0 renown, backers scrape together funds to rebuild.
    c.renown = 0;
    advanceDay(c);
    expect(c.renown).toBeGreaterThan(0);
    expect(heroTier(heavy)).toBeGreaterThan(heroTier(light));
  });
});

describe('arc save persistence', () => {
  it('round-trips arcs and upgrades older saves seamlessly', () => {
    const c = freshCampaign(808);
    const raw = JSON.stringify(c);
    const restored = parseSave(raw)!;
    expect(restored.arc?.index).toBe(1);
    expect(restored.arc?.org.name).toBe(c.arc!.org.name);
    expect(restored.arc?.org.wings.length).toBe(c.arc!.org.wings.length);

    // Simulate a pre-arc v2 save.
    const { arc: _, ...oldSave } = c;
    const upgraded = parseSave(JSON.stringify(oldSave))!;
    expect(upgraded.arc).toBeDefined();
    expect(upgraded.arc!.index).toBe(1);
    expect(upgraded.arc!.org.wings.length).toBe(3);
  });
});
