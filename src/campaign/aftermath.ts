// What a fight leaves behind. Nothing resets afterwards, win or lose: wounds,
// captures, rubble and reputations all carry on into the campaign.

import type { Battle } from '../battle/types';
import { heroTier, type Hero } from '../core/generate';
import { recordDamage, repairEstimate } from './damage';
import { placeName } from './places';
import { MAX_ROSTER, campaignRng, type Campaign, type ThreatSighting } from './state';
import { DOWN_DAYS, factionById, isLeader, learnPowers, news, refreshThreat, villainById, type Villain } from './underworld';

export interface Aftermath {
  won: boolean;
  retreated: boolean;
  reward: number;
  /** Villains taken into custody. */
  captured: Villain[];
  /** Villains who went down but were carried off by their crew. */
  carriedOff: Hero[];
  /** Your capes who got hurt: laid up if they went down, otherwise just wounded. */
  hurt: Hero[];
  /** Buildings brought down. */
  toppled: number;
  /** Days until the worst of the new damage is repaired (0 if there was none). */
  repair: number;
  /** A beaten cape willing to switch sides. */
  offer: Hero | null;
  /** The threat is still on the map. */
  ongoing: boolean;
}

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
    won, retreated, reward: 0, captured: [], carriedOff: [], hurt: [], toppled: b.toppled, repair: hits.length ? repairEstimate(hits) : 0,
    offer: null, ongoing: false,
  };

  for (const u of b.units) {
    if (u.team !== 0 || u.kind !== 'hero') continue;
    const hero = c.roster.find((h) => h.id === u.heroId);
    if (!hero) continue;
    injure(c, hero, u.health, u.down);
    if (hero.health !== undefined) out.hurt.push(hero);
  }

  const f = factionById(c, s.factionId);
  const standing = new Set<string>();
  const beaten: Hero[] = [];
  let goonsLost = 0;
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
      goonsLost++;
    } else {
      injure(c, hero, 0, true);
      beaten.push(hero);
    }
  }
  if (f) f.goons = Math.max(0, f.goons - goonsLost);
  const who = s.threat.name;
  const where = placeName(s.x, s.y, c.worldSeed);

  if (won) {
    out.reward = s.threat.reward;
    c.renown += out.reward;
    c.victories++;
    c.sightings = c.sightings.filter((x) => x !== s);
    if (f) f.notoriety = Math.max(0, f.notoriety - 1);
    for (const hero of rng.shuffle([...beaten])) {
      if (c.roster.length >= MAX_ROSTER) break;
      const v = villainById(c, hero.id);
      // Loners are the easiest to turn; a gang boss almost never switches sides.
      const chance = !v ? 0.4 : isLeader(c, v) ? 0.15 : v.factionId ? 0.3 : 0.45;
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
    news(c, `Your team stopped ${who} in ${where}.${out.captured.length ? ` ${out.captured.map((v) => v.hero.name).join(', ')} taken into custody.` : ''}`, 'good', s);
    return out;
  }

  // The crew saw you off. Whoever went down is carried away to recover; the rest stay on the job.
  out.carriedOff = beaten;
  const capes = s.threat.members.filter((m) => !m.mook);
  const formerLead = capes.length ? capes.reduce((x, y) => (heroTier(y) > heroTier(x) ? y : x)).name : undefined;
  s.threat.members = s.threat.members.filter((m) => standing.has(m.id));
  for (const m of s.threat.members) {
    const v = villainById(c, m.id);
    if (v) v.notoriety++;
  }
  if (f) f.notoriety++;
  if (s.threat.members.length) {
    refreshThreat(c, s, formerLead);
    out.ongoing = true;
  } else {
    c.sightings = c.sightings.filter((x) => x !== s);
  }
  news(c, `${who} ${retreated ? 'saw off' : 'beat'} your team in ${where}.`, 'bad', s);
  return out;
}

/** A beaten villain takes up the offer to join you, wounds and all. */
export function acceptDefector(c: Campaign, hero: Hero): void {
  c.villains = c.villains.filter((v) => v.hero !== hero);
  c.roster.push(hero);
}
