// What a fight leaves behind. Nothing resets afterwards, win or lose: wounds,
// captures, rubble and reputations all carry on into the campaign.

import type { Battle } from '../battle/types';
import { heroTier, type Hero } from '../core/generate';
import { strings } from '../i18n';
import type { Building } from '../world/city';
import { onBattleResolved, orgDefectionMultiplier, type Lead } from './arcs';
import { recordDamage, repairEstimate } from './damage';
import { placeName } from './places';
import { MAX_ROSTER, campaignRng, type Campaign, type OwnedVehicle, type ThreatSighting } from './state';
import { DOWN_DAYS, factionById, isLeader, learnPowers, news, refreshThreat, turfSides, villainById, type Villain } from './underworld';

export interface Aftermath {
  won: boolean;
  retreated: boolean;
  reward: number;
  /** Villains taken into custody. */
  captured: Villain[];
  /** Villains who went down but were carried off by their crew. */
  carriedOff: Hero[];
  /** Your superhumans who got hurt: laid up if they went down, otherwise just wounded. */
  hurt: Hero[];
  /** Your vehicles that came back damaged. */
  dented: OwnedVehicle[];
  /** Your vehicles that were wrecked, and are gone. */
  wrecked: OwnedVehicle[];
  /** Buildings brought down. */
  toppled: number;
  /** Days until the worst of the new damage is repaired (0 if there was none). */
  repair: number;
  /** A beaten superhuman willing to switch sides. */
  offer: Hero | null;
  /** The threat is still on the map. */
  ongoing: boolean;
  /** Civilians who got clear, or were freed when you won. */
  freed: number;
  /** Civilians your side hurt. */
  harmed: number;
  /** Civilians hurt by the villains, or by nobody in particular. */
  harmedByOthers: number;
  /** Renown for the civilians you got out, less what the papers took off for the ones you hurt. */
  civilianRenown: number;
  /** Buildings your side brought down. */
  razed: number;
  /** What the papers took off for them (0 or less). */
  razedRenown: number;
  /** Investigation lead uncovered from this fight, if any. */
  leadDropped?: Lead | null;
  /** Arc milestone message (wing broken, mastermind unmasked, false positive cleared, etc.). */
  arcNote?: string;
  wingBroken?: string;
  orgDefeated?: { name: string; mastermind: string; endgame: boolean };
}

/** Renown per civilian brought out safe, and lost per civilian your side hurt, as a share of the job's reward. */
const FREED_SHARE = 0.1;
const HARMED_SHARE = 0.5;
/**
 * Renown lost per house your side brings down, as a share of the job's reward. A tower costs more by its size: a
 * mid-sized one is worth more than the job, and flattening a city block to win comes out far worse than walking away.
 */
const RAZED_SHARE = 0.15;
/** A suburban house's volume: 12 × 10 m, two storeys. */
const HOUSE = 12 * 10 * 6;

/** How much city a building is, counted in houses: 1 for a house, about 3 to 25 for a downtown tower. */
export const buildingWeight = (bd: Building): number => Math.sqrt(((bd.x1 - bd.x0) * (bd.y1 - bd.y0) * bd.height) / HOUSE);

/** How many hits, craters and fields the battle started with (the scars of earlier fights). */
export interface ScarBase {
  hits: number;
  craters: number;
  fields: number;
}

function injure(c: Campaign, h: Hero, health: number, down: boolean): void {
  if (down) {
    h.health = 0.1;
    h.outUntil = c.day + DOWN_DAYS;
  } else if (health < 0.995) {
    h.health = Math.max(0.05, health);
  } else {
    delete h.health;
  }
}

export function resolveBattle(c: Campaign, s: ThreatSighting, b: Battle, retreated: boolean, base: ScarBase): Aftermath {
  const rng = campaignRng(c);
  const won = b.winner === 0 && !retreated;
  const hits = b.city.hits.slice(base.hits);
  recordDamage(c.damage, c.day, hits, b.craters.slice(base.craters), b.city.fields.slice(base.fields));
  const out: Aftermath = {
    won, retreated, reward: 0, captured: [], carriedOff: [], hurt: [], dented: [], wrecked: [], toppled: b.toppled, repair: hits.length ? repairEstimate(hits) : 0,
    offer: null, ongoing: false, freed: 0, harmed: 0, harmedByOthers: 0, civilianRenown: 0, razed: 0, razedRenown: 0,
  };
  // Paid before the papers have their say, so the damage you did can cost you the whole win.
  if (won) {
    out.reward = s.threat.reward;
    c.renown += out.reward;
  }

  // Whoever got out is safe; win, and so is everyone the crew was still holding. A guard who got out and came back
  // to help (an ally) was safe the moment they got clear: whatever happened to them after that was their own call.
  const civilians = b.units.filter((u) => u.kind === 'civilian' || u.ally);
  const hurt = civilians.filter((u) => u.down && !u.safe && !u.ally);
  out.freed = civilians.filter((u) => u.safe || u.ally || (won && !u.down)).length;
  out.harmed = hurt.filter((u) => u.harmedBy === 0).length;
  out.harmedByOthers = hurt.length - out.harmed;
  const delta = Math.round(s.threat.reward * (FREED_SHARE * out.freed - HARMED_SHARE * out.harmed));
  out.civilianRenown = Math.max(-c.renown, delta);
  c.renown += out.civilianRenown;
  // Every building your side brought down is homes and livelihoods gone, win or lose.
  out.razed = b.razed[0].length;
  const ruin = b.razed[0].reduce((sum, bd) => sum + buildingWeight(bd), 0);
  out.razedRenown = Math.max(-c.renown, -Math.round(s.threat.reward * RAZED_SHARE * ruin));
  c.renown += out.razedRenown;
  const said = strings.news;
  const civilianNews = said.more([
    out.freed ? said.freed(out.freed) : '',
    out.harmed ? said.harmed(out.harmed) : '',
    out.harmedByOthers ? said.harmedBy(out.harmedByOthers, s.threat.name) : '',
    out.razed ? said.razed(out.razed) : '',
  ].filter(Boolean));

  for (const u of b.units) {
    if (u.team !== 0 || !u.heroId) continue;
    const hero = c.roster.find((h) => h.id === u.heroId);
    if (!hero) continue;
    injure(c, hero, u.health, u.down);
    if (hero.health !== undefined) out.hurt.push(hero);
  }

  // Vehicles come home with their dents and bullet holes, win or lose; one that was wrecked doesn't come home at all.
  for (const u of b.units) {
    const v = u.garageId ? c.vehicles.find((x) => x.id === u.garageId) : undefined;
    if (!v) continue;
    if (u.health <= 1e-9) {
      c.vehicles = c.vehicles.filter((x) => x !== v);
      out.wrecked.push(v);
      continue;
    }
    if (u.health < 0.995) v.health = u.health;
    else delete v.health;
    if ((u.wear ?? 0) > 0.005) v.wear = u.wear;
    else delete v.wear;
    if (v.health !== undefined || v.wear !== undefined) out.dented.push(v);
  }

  // At a turf war there are two gangs in it: the one that pulled the job, and their rivals.
  const gangs = [factionById(c, s.factionId), factionById(c, s.rival?.factionId)];
  const rivals = new Set(s.rival?.ids);
  const standing = new Set<string>();
  const beaten: Hero[] = [];
  const goonsLost = [0, 0];
  for (const u of b.units) {
    if (u.team !== 1 || !u.heroId) continue;
    const hero = s.threat.members.find((m) => m.id === u.heroId);
    if (!hero) continue;
    const v = villainById(c, hero.id);
    if (v) learnPowers(v, u.known, u.analyzed);
    if (!u.down) {
      standing.add(hero.id);
      injure(c, hero, u.health, false);
    } else if (hero.mook) {
      goonsLost[rivals.has(hero.id) ? 1 : 0]++;
    } else {
      injure(c, hero, 0, true);
      beaten.push(hero);
    }
  }
  gangs.forEach((g, i) => {
    if (g) g.goons = Math.max(0, g.goons - goonsLost[i]);
  });
  const who = s.threat.name;
  const where = placeName(s.x, s.y, c.worldSeed);

  if (won) {
    c.victories++;
    c.sightings = c.sightings.filter((x) => x !== s);
    for (const g of gangs) if (g) g.notoriety = Math.max(0, g.notoriety - 1);
    for (const hero of rng.shuffle([...beaten])) {
      if (c.roster.length >= MAX_ROSTER) break;
      const v = villainById(c, hero.id);
      // Turning is rare. Loners are the easiest to turn; a gang boss almost never switches sides.
      const baseChance = !v ? 0.12 : isLeader(c, v) ? 0.05 : v.factionId ? 0.1 : 0.15;
      const chance = baseChance * (v ? orgDefectionMultiplier(c, v) : 1);
      if (rng.chance(chance)) {
        out.offer = hero;
        break;
      }
    }
    for (const hero of beaten) {
      const v = villainById(c, hero.id);
      if (!v) continue;
      v.beaten++;
      v.jailedUntil = c.day + rng.int(10, 20);
      out.captured.push(v);
    }
    news(c, said.stopped(who, where, out.captured.length ? strings.list(out.captured.map((v) => v.hero.name)) : null, civilianNews), 'good', s);
    const arcRes = onBattleResolved(c, rng, s, true, out.captured);
    out.leadDropped = arcRes.leadDropped;
    out.arcNote = arcRes.note;
    out.wingBroken = arcRes.wingBroken;
    out.orgDefeated = arcRes.orgDefeated;
    return out;
  }

  // The crew saw you off. Whoever went down is carried away to recover; the rest stay on the job.
  out.carriedOff = beaten;
  const superhumans = s.threat.members.filter((m) => !m.mook);
  const formerLead = superhumans.length ? superhumans.reduce((x, y) => (heroTier(y) > heroTier(x) ? y : x)).name : undefined;
  s.threat.members = s.threat.members.filter((m) => standing.has(m.id));
  for (const m of s.threat.members) {
    const v = villainById(c, m.id);
    if (v) v.notoriety++;
  }
  if (s.rival) s.rival.ids = s.rival.ids.filter((id) => standing.has(id));
  // At a turf war, only a gang with someone still standing gets the credit. And it takes two: once either side is
  // down to nobody, the others have won it and go home.
  const sides = turfSides(s);
  gangs.forEach((g, i) => {
    if (g && (!s.rival || sides[i].length)) g.notoriety++;
  });
  const settled = !!s.rival && sides.some((side) => !side.length);
  if (s.threat.members.length && !settled) {
    refreshThreat(c, s, formerLead);
    out.ongoing = true;
    // They're still holding whoever didn't get out. A guard who came back to help had already got clear.
    if (civilians.length) s.civilians = civilians.filter((u) => !u.down && !u.ally).length;
  } else {
    c.sightings = c.sightings.filter((x) => x !== s);
  }
  news(c, said.beat(who, retreated, where, civilianNews), 'bad', s);
  onBattleResolved(c, rng, s, false, []);
  return out;
}

/** A beaten villain takes up the offer to join you, wounds and all. */
export function acceptDefector(c: Campaign, hero: Hero): void {
  c.villains = c.villains.filter((v) => v.hero !== hero);
  c.roster.push(hero);
}
