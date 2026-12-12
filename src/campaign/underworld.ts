// The city's villains are a persistent cast. Each has a record that outlives
// any one fight: wounds, notoriety, which of their powers you've seen, time in
// custody. Every day loners team up or found gangs once they're notorious,
// gangs recruit, squabble, split and fight each other over turf, and prisoners
// get out. Every threat on the map is a job pulled by someone from this cast,
// so the same faces keep coming back.

import type { Element } from '../core/elements';
import { gangName, generateHero, generateMook, heroTier, renameHero, threatReward, type Hero, type Threat } from '../core/generate';
import type { Rng } from '../core/rng';
import { damageFor } from '../core/scale';
import {
  applyOrgJobEffects, isDistantVillain, orgBlocksTurfWar, orgBreakoutMultiplier,
} from './arcs';
import { scuffle } from './damage';
import { landPoint, placeName, type Spot } from './places';
import { civilianNote, planCrime } from './scenes';
import type { Campaign, ThreatSighting } from './state';

export interface Villain {
  hero: Hero;
  factionId?: string;
  /** In custody until this day. */
  jailedUntil?: number;
  /** Jobs pulled off and heroes beaten. Notorious loners found gangs; notorious gangs draw recruits. */
  notoriety: number;
  /** Times your team has put them away. */
  beaten: number;
  /** Ids of their powers you've seen in action. */
  known: string[];
  /** Where a loner works. Gang members work their gang's turf. */
  x: number;
  y: number;
}

export interface Faction {
  id: string;
  /** Without the article: "Cinder Syndicate". */
  name: string;
  element: Element;
  leaderId: string;
  /** Centre of their turf. */
  x: number;
  y: number;
  /** Unpowered muscle on the payroll. */
  goons: number;
  notoriety: number;
  founded: number;
}

export type NewsTone = 'bad' | 'good' | 'info';

export interface NewsItem {
  day: number;
  text: string;
  tone: NewsTone;
  x?: number;
  y?: number;
}

/** Days a superhuman who went down in a fight spends laid up. */
export const DOWN_DAYS = 3;
const MAX_GANG = 6;
const MAX_FACTIONS = 8;
/** New loners stop turning up once this many villains are at large. */
const MAX_AT_LARGE = 36;
const NEWS_KEPT = 60;

export function news(c: Campaign, text: string, tone: NewsTone = 'info', at?: Spot): void {
  c.news.push({ day: c.day, text, tone, ...(at ? { x: Math.round(at.x), y: Math.round(at.y) } : {}) });
  if (c.news.length > NEWS_KEPT) c.news.splice(0, c.news.length - NEWS_KEPT);
}

export const villainById = (c: Campaign, id: string | undefined): Villain | undefined =>
  id === undefined ? undefined : c.villains.find((v) => v.hero.id === id);
export const factionById = (c: Campaign, id: string | undefined): Faction | undefined =>
  id === undefined ? undefined : c.factions.find((f) => f.id === id);
export const factionMembers = (c: Campaign, f: Faction): Villain[] => c.villains.filter((v) => v.factionId === f.id);
export const laidUp = (h: Hero, day: number): boolean => (h.outUntil ?? 0) > day;
export const inCustody = (v: Villain): boolean => v.jailedUntil !== undefined;
export const isLeader = (c: Campaign, v: Villain): boolean => factionById(c, v.factionId)?.leaderId === v.hero.id;
export const turfRadius = (c: Campaign, f: Faction): number => Math.min(7_000, 2_500 + 600 * factionMembers(c, f).length);
const maxGoons = (c: Campaign, f: Faction): number => 3 + 2 * factionMembers(c, f).length;

const tierOf = (v: Villain): number => heroTier(v.hero);
const strongest = (vs: Villain[]): Villain => vs.reduce((a, b) => (tierOf(b) > tierOf(a) ? b : a));
const far = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y);
const primaryElement = (h: Hero): Element => h.powers.reduce((a, b) => (b.rating > a.rating ? b : a)).element;

/** Villains tied up in a job that's on the map. */
export function onJob(c: Campaign): Set<string> {
  const out = new Set<string>();
  for (const s of c.sightings) if (s.kind === 'threat') for (const m of s.threat.members) out.add(m.id);
  return out;
}

const ready = (c: Campaign, v: Villain, busy: Set<string>): boolean =>
  !inCustody(v) && !laidUp(v.hero, c.day) && !busy.has(v.hero.id) && !isDistantVillain(c, v.hero.id);

// ------------------------------------------------------------------ the cast

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'];

/** Is anyone (villain, teammate, recruit or someone for hire) already going by this name? */
export function nameTaken(c: Campaign, name: string): boolean {
  return (
    c.villains.some((v) => v.hero.name === name) ||
    c.roster.some((h) => h.name === name) ||
    c.sightings.some((s) => s.kind === 'recruit' && s.hero.name === name) ||
    c.forHire.some((x) => x.hero.name === name)
  );
}

export function spawnVillain(c: Campaign, rng: Rng, tier: number, at: Spot, factionId?: string): Villain {
  tier = Math.max(1, Math.min(10, tier));
  let hero = generateHero(rng, tier);
  for (let i = 0; i < 5 && nameTaken(c, hero.name); i++) hero = generateHero(rng, tier);
  // Still taken: they've inherited the name.
  const base = hero.name;
  for (let n = 2; nameTaken(c, hero.name); n++) renameHero(hero, `${base} ${ROMAN[n] ?? n}`);
  const v: Villain = { hero, factionId, notoriety: 0, beaten: 0, known: [], x: at.x, y: at.y };
  c.villains.push(v);
  return v;
}

/** A spot for a gang's turf, away from the other gangs where possible. */
export function turfSpot(c: Campaign, rng: Rng, near?: Spot): Spot {
  let best: Spot | null = null;
  let bestGap = -1;
  for (let i = 0; i < 30; i++) {
    const p = near ? landPoint(c.worldSeed, rng, 8_000, near.x, near.y) : landPoint(c.worldSeed, rng, 28_000);
    const gap = Math.min(Infinity, ...c.factions.map((f) => far(f, p)));
    if (gap >= 6_000) return p;
    if (gap > bestGap) {
      best = p;
      bestGap = gap;
    }
  }
  return best!;
}

export function foundFaction(c: Campaign, rng: Rng, boss: Villain, at: Spot): Faction {
  const element = primaryElement(boss.hero);
  // Keep gangs easy to tell apart, and don't name one after a superhuman who isn't in it.
  const first = (name: string) => name.split(' ')[0];
  const clash = (name: string) =>
    c.factions.some((f) => first(f.name) === first(name)) || c.villains.some((v) => name.startsWith(`${v.hero.name} `));
  let name = gangName(rng, element);
  for (let i = 0; i < 20 && clash(name); i++) name = gangName(rng, element);
  const f: Faction = {
    id: `f${c.nonce++}`, name, element, leaderId: boss.hero.id, x: at.x, y: at.y,
    goons: rng.int(2, 4), notoriety: boss.notoriety, founded: c.day,
  };
  boss.factionId = f.id;
  c.factions.push(f);
  return f;
}

function leaveFaction(v: Villain, f: Faction): void {
  v.factionId = undefined;
  v.x = f.x;
  v.y = f.y;
}

/** A new city: a couple of established gangs and a handful of loners around `tier`. */
export function seedUnderworld(c: Campaign, rng: Rng, tier: number): void {
  for (let i = 0; i < 2; i++) {
    const at = turfSpot(c, rng);
    const boss = spawnVillain(c, rng, tier + 1 - i, at);
    boss.notoriety = rng.int(2, 4);
    const f = foundFaction(c, rng, boss, at);
    f.goons = rng.int(4, 7);
    for (let k = rng.int(0, 2); k > 0; k--) spawnVillain(c, rng, tier - rng.int(1, 2), at, f.id);
  }
  for (let i = 0; i < 4; i++) spawnVillain(c, rng, tier + rng.int(-1, 1), landPoint(c.worldSeed, rng, 36_000));
}

/** Put the superhumans from a job that predates the underworld (an old save) on record. */
export function adoptCrew(c: Campaign, rng: Rng, s: ThreatSighting): void {
  const superhumans = s.threat.members.filter((m) => !m.mook && !villainById(c, m.id));
  if (!superhumans.length) return;
  const crew = superhumans.map((hero) => {
    const v: Villain = { hero, notoriety: 1, beaten: 0, known: [], x: s.x, y: s.y };
    c.villains.push(v);
    return v;
  });
  if (crew.length > 1 && c.factions.length < MAX_FACTIONS) {
    const f = foundFaction(c, rng, strongest(crew), { x: s.x, y: s.y });
    for (const v of crew) v.factionId = f.id;
    s.factionId = f.id;
  }
}

// ------------------------------------------------------------------ the daily round

/** One day in the underworld. `tier` is roughly how strong newcomers should be. */
export function tickUnderworld(c: Campaign, rng: Rng, tier: number): void {
  releasePrisoners(c, rng);
  const busy = onJob(c);
  for (const f of [...c.factions]) runFaction(c, rng, f, busy);
  turfWars(c, rng, busy);
  emerge(c, rng, busy);
  // Fresh triggers keep the cast topped up.
  const atLarge = c.villains.filter((v) => !inCustody(v)).length;
  if (atLarge < Math.min(MAX_AT_LARGE, 6 + c.day / 5) && rng.chance(0.3)) {
    const at = landPoint(c.worldSeed, rng, 36_000);
    const v = spawnVillain(c, rng, tier + rng.int(-2, 1), at);
    news(c, `A new villain calling themselves ${v.hero.name} has surfaced in ${placeName(at.x, at.y, c.worldSeed)}.`, 'info', at);
  }
}

function releasePrisoners(c: Campaign, rng: Rng): void {
  for (const v of c.villains) {
    if (v.jailedUntil === undefined) continue;
    // The strongest superhumans are the hardest to hold.
    const breakout = rng.chance(0.004 * tierOf(v) * orgBreakoutMultiplier(c, v));
    if (!breakout && v.jailedUntil > c.day) continue;
    v.jailedUntil = undefined;
    const f = factionById(c, v.factionId);
    if (!f) v.factionId = undefined;
    news(c, `${v.hero.name} ${breakout ? 'has broken out of custody' : 'is out of custody'}${f ? ` and back with the ${f.name}` : ''}.`, breakout ? 'bad' : 'info', f ?? v);
  }
}

function runFaction(c: Campaign, rng: Rng, f: Faction, busy: Set<string>): void {
  const crew = factionMembers(c, f);
  if (!crew.length) {
    c.factions = c.factions.filter((x) => x !== f);
    news(c, `The ${f.name} has broken up.`, 'good', f);
    return;
  }
  const free = crew.filter((v) => !inCustody(v));
  let boss = villainById(c, f.leaderId);
  // Someone has to run things while the boss is inside.
  if (!boss || boss.factionId !== f.id || (inCustody(boss) && free.length)) {
    const next = strongest(free.length ? free : crew);
    if (next !== boss) {
      const away = boss && boss.factionId === f.id && inCustody(boss) ? ` while ${boss.hero.name} is in custody` : '';
      news(c, `${next.hero.name} now runs the ${f.name}${away}.`, 'info', f);
      f.leaderId = next.hero.id;
      boss = next;
    }
  }
  if (!boss) return;
  // A stronger superhuman won't take orders for long.
  const rivals = free.filter((v) => v !== boss && !busy.has(v.hero.id) && tierOf(v) > tierOf(boss));
  if (rivals.length && !inCustody(boss) && !busy.has(boss.hero.id) && rng.chance(0.06)) {
    const rival = strongest(rivals);
    f.leaderId = rival.hero.id;
    if (rng.chance(0.5)) {
      leaveFaction(boss, f);
      news(c, `${rival.hero.name} has taken over the ${f.name}. ${boss.hero.name} walked out and is working alone.`, 'info', f);
    } else {
      news(c, `${rival.hero.name} has taken over the ${f.name} from ${boss.hero.name}.`, 'info', f);
    }
    return;
  }
  if (free.length && crew.length < MAX_GANG && rng.chance(Math.min(0.2, 0.05 + 0.015 * f.notoriety))) recruit(c, rng, f, boss, busy);
  if (f.goons < maxGoons(c, f) && rng.chance(0.4)) f.goons++;
  if (crew.length >= 4 && c.factions.length < MAX_FACTIONS && rng.chance(0.03)) splitFaction(c, rng, f, busy);
}

function recruit(c: Campaign, rng: Rng, f: Faction, boss: Villain, busy: Set<string>): void {
  const loners = c.villains.filter((v) => !v.factionId && ready(c, v, busy) && tierOf(v) <= tierOf(boss) + 1 && far(v, f) < 15_000);
  if (loners.length && rng.chance(0.6)) {
    const v = rng.pick(loners);
    v.factionId = f.id;
    news(c, `${v.hero.name} has joined the ${f.name}.`, 'info', f);
    return;
  }
  const v = spawnVillain(c, rng, tierOf(boss) - rng.int(0, 2), f, f.id);
  news(c, `A new superhuman, ${v.hero.name}, has been seen running with the ${f.name}.`, 'info', f);
}

function splitFaction(c: Campaign, rng: Rng, f: Faction, busy: Set<string>): void {
  const rebels = factionMembers(c, f)
    .filter((v) => v.hero.id !== f.leaderId && ready(c, v, busy))
    .sort((a, b) => tierOf(b) - tierOf(a));
  if (!rebels.length) return;
  const [boss, ...rest] = rebels;
  const g = foundFaction(c, rng, boss, turfSpot(c, rng, f));
  g.goons = Math.min(f.goons, rng.int(1, 3));
  f.goons -= g.goons;
  const follower = rest.find(() => rng.chance(0.5));
  if (follower) follower.factionId = g.id;
  news(c, `${boss.hero.name} has split from the ${f.name}${follower ? `, taking ${follower.hero.name} along,` : ''} and founded the ${g.name}.`, 'info', g);
}

/** Rough fighting strength of a gang right now. */
function strength(c: Campaign, f: Faction): number {
  let s = f.goons * damageFor(3);
  for (const v of factionMembers(c, f)) if (!inCustody(v) && !laidUp(v.hero, c.day)) s += damageFor(tierOf(v));
  return s;
}

function turfWars(c: Campaign, rng: Rng, busy: Set<string>): void {
  const warChance = c.arc?.phase === 'vacuum' ? 0.16 : 0.03;
  for (let i = 0; i < c.factions.length; i++) {
    for (let j = i + 1; j < c.factions.length; j++) {
      const f = c.factions[i];
      const g = c.factions[j];
      if (orgBlocksTurfWar(c, f, g)) continue;
      if (far(f, g) > turfRadius(c, f) + turfRadius(c, g) + 2_000 || !rng.chance(warChance)) continue;
      clash(c, rng, f, g, busy);
      return; // one gang war a day is plenty
    }
  }
}

function clash(c: Campaign, rng: Rng, f: Faction, g: Faction, busy: Set<string>): void {
  const sf = strength(c, f);
  const sg = strength(c, g);
  if (sf + sg <= 0) return;
  const [win, lose] = rng.chance(sf / (sf + sg)) ? [f, g] : [g, f];
  win.notoriety++;
  lose.goons = Math.max(0, lose.goons - rng.int(1, 3));
  const exposed = factionMembers(c, lose).filter((v) => ready(c, v, busy));
  const victim = exposed.length ? rng.pick(exposed) : null;
  if (victim) {
    victim.hero.health = 0.2;
    victim.hero.outUntil = c.day + 2;
  }
  const at = landPoint(c.worldSeed, rng, 1_500, (f.x + g.x) / 2, (f.y + g.y) / 2);
  const fighters = [...factionMembers(c, f), ...factionMembers(c, g)].filter((v) => !inCustody(v));
  scuffle(c.damage, c.day, rng, at.x, at.y, Math.max(3, ...fighters.map(tierOf)) - 1, win.element);
  const place = placeName(at.x, at.y, c.worldSeed);
  const hurt = victim ? ` ${victim.hero.name} was hurt.` : '';
  news(
    c,
    rng.pick([
      `The ${f.name} and the ${g.name} fought over turf in ${place}. The ${win.name} came out on top.${hurt}`,
      `A gang war between the ${f.name} and the ${g.name} tore up ${place}. The ${lose.name} got the worst of it.${hurt}`,
      `The ${lose.name} tried to muscle in on the ${win.name} in ${place} and were sent packing.${hurt}`,
    ]),
    'bad',
    at,
  );
}

function emerge(c: Campaign, rng: Rng, busy: Set<string>): void {
  if (c.factions.length >= MAX_FACTIONS) return;
  const loners = c.villains.filter((v) => !v.factionId && ready(c, v, busy));
  // A loner with a reputation draws a crew.
  for (const v of loners) {
    if (v.notoriety < 3 || !rng.chance(0.15)) continue;
    const f = foundFaction(c, rng, v, turfSpot(c, rng, v));
    f.goons = rng.int(3, 5);
    news(c, `${v.hero.name}'s reputation has drawn a crew: meet the ${f.name}.`, 'info', f);
    return;
  }
  // Two loners working the same part of town team up.
  if (loners.length < 2 || !rng.chance(0.12)) return;
  const a = rng.pick(loners);
  const b = loners
    .filter((o) => o !== a && Math.abs(tierOf(o) - tierOf(a)) <= 2 && far(o, a) < 15_000)
    .sort((p, q) => far(p, a) - far(q, a))[0];
  if (!b) return;
  const [boss, second] = tierOf(b) > tierOf(a) ? [b, a] : [a, b];
  const f = foundFaction(c, rng, boss, turfSpot(c, rng, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }));
  second.factionId = f.id;
  news(c, `${boss.hero.name} and ${second.hero.name} have teamed up as the ${f.name}.`, 'info', f);
}

// ------------------------------------------------------------------ jobs

/** What a crew is called on the map. */
export function crewName(lead: Hero | null, f: Faction | undefined, size: number, tag: string, formerLead?: string): string {
  if (!lead) return f ? `${f.name} goons` : formerLead ? `${formerLead}'s goons` : 'Armed goons';
  if (!f) return size > 1 ? `${lead.name}'s crew` : `${lead.name}${tag}`;
  return size > 1 ? `${lead.name} and the ${f.name}` : `${lead.name} of the ${f.name}`;
}

interface JobSpec {
  lead: Villain | null;
  superhumans: Villain[];
  goons: number;
  at: Spot;
  faction?: Faction;
  tag?: string;
}

function job(c: Campaign, rng: Rng, j: JobSpec): ThreatSighting {
  const tier = j.lead ? tierOf(j.lead) : 3;
  const members: Hero[] = j.superhumans.map((v) => v.hero);
  for (let i = 0; i < j.goons; i++) members.push(generateMook(rng, Math.min(3, tier)));
  // The job itself: a bank, a house, the docks, somewhere near where they work.
  const { crime, at, civilians } = planCrime(c.worldSeed, rng, j.at);
  const threat: Threat = {
    name: crewName(j.lead?.hero ?? null, j.faction, members.length, j.tag ?? ''),
    tier,
    members,
    reward: threatReward(rng, tier, j.faction?.notoriety ?? j.lead?.notoriety ?? 0),
    desc: `Reported ${crime.text} in ${placeName(at.x, at.y, c.worldSeed)}${civilianNote(crime, civilians)}.`,
  };
  const sighting: ThreatSighting = {
    id: `s${c.nonce++}`, kind: 'threat', x: at.x, y: at.y, threat, expires: c.day + rng.int(3, 5), found: false, factionId: j.faction?.id,
    crime: crime.text, act: crime.id, civilians,
  };
  applyOrgJobEffects(c, rng, sighting);
  return sighting;
}

function gangJob(c: Campaign, rng: Rng, f: Faction, lead: Villain | null, crew: Villain[]): ThreatSighting {
  const tier = lead ? tierOf(lead) : 3;
  const superhumans = lead ? [lead, ...rng.shuffle(crew.filter((v) => v !== lead && tierOf(v) <= tier)).slice(0, rng.int(0, 2))] : [];
  let goons = 0;
  if (!lead) goons = Math.min(f.goons, rng.int(3, 5));
  else if (tier <= 6) goons = Math.min(f.goons, rng.int(tier <= 3 ? tier : 0, 3));
  return job(c, rng, { lead, superhumans, goons, at: landPoint(c.worldSeed, rng, turfRadius(c, f), f.x, f.y), faction: f });
}

function soloJob(c: Campaign, rng: Rng, v: Villain): ThreatSighting {
  const tier = tierOf(v);
  const goons = tier <= 3 ? rng.int(tier, tier + 1) : tier <= 6 ? rng.int(0, 2) : 0;
  const tag = tier >= 9 ? ', a walking catastrophe' : v.beaten ? ', back for more' : v.notoriety >= 2 ? ', on a spree' : ', gone rogue';
  return job(c, rng, { lead: v, superhumans: [v], goons, at: landPoint(c.worldSeed, rng, 4_000, v.x, v.y), tag });
}

function freshJob(c: Campaign, rng: Rng, tier: number): ThreatSighting {
  // Sometimes the newcomer signs on with a gang whose boss can keep them in line.
  const hosts = c.factions.filter((f) => {
    const boss = villainById(c, f.leaderId);
    return boss && tierOf(boss) >= tier && factionMembers(c, f).length < MAX_GANG;
  });
  if (hosts.length && rng.chance(0.25)) {
    const f = rng.pick(hosts);
    const v = spawnVillain(c, rng, tier, f, f.id);
    news(c, `A new superhuman, ${v.hero.name}, has been seen running with the ${f.name}.`, 'info', f);
    return gangJob(c, rng, f, v, [v]);
  }
  return soloJob(c, rng, spawnVillain(c, rng, tier, landPoint(c.worldSeed, rng, 36_000)));
}

/** Pick who pulls the next job, preferring crews whose top superhuman is near `tier`, and put it on the map. */
export function planJob(c: Campaign, rng: Rng, tier: number): ThreatSighting {
  const busy = onJob(c);
  const fit = (t: number) => Math.exp(-1.2 * Math.abs(t - tier));
  const options: [() => ThreatSighting, number][] = [];
  for (const f of c.factions) {
    const crew = factionMembers(c, f).filter((v) => ready(c, v, busy));
    if (crew.length) {
      const lead = crew.reduce((a, b) => (Math.abs(tierOf(b) - tier) < Math.abs(tierOf(a) - tier) ? b : a));
      options.push([() => gangJob(c, rng, f, lead, crew), 1.5 * fit(tierOf(lead)) * (1 + 0.15 * f.notoriety)]);
    } else if (f.goons >= 3 && tier <= 5) {
      options.push([() => gangJob(c, rng, f, null, []), 0.5 * fit(3)]);
    }
  }
  for (const v of c.villains) {
    if (!v.factionId && ready(c, v, busy)) options.push([() => soloJob(c, rng, v), fit(tierOf(v)) * (1 + 0.15 * v.notoriety)]);
  }
  const atLarge = c.villains.filter((v) => !inCustody(v)).length;
  options.push([() => freshJob(c, rng, tier), atLarge >= MAX_AT_LARGE ? 0.02 : atLarge < 8 ? 1 : 0.3]);
  return rng.weighted(options)();
}

/** Who's behind a job, for the news. */
function crewLabel(c: Campaign, s: ThreatSighting): string {
  const superhumans = s.threat.members.filter((m) => !m.mook);
  const f = factionById(c, s.factionId);
  if (!superhumans.length) return f ? `The ${f.name}'s goons` : s.threat.name;
  const lead = superhumans.reduce((a, b) => (heroTier(b) > heroTier(a) ? b : a));
  return f ? `${lead.name} and the ${f.name}` : superhumans.length > 1 ? `${lead.name}'s crew` : lead.name;
}

/** A job nobody stopped: the crew gets away with it and their reputation grows. */
export function jobSucceeded(c: Campaign, rng: Rng, s: ThreatSighting): void {
  const superhumans = s.threat.members.map((m) => villainById(c, m.id)).filter((v): v is Villain => !!v);
  for (const v of superhumans) v.notoriety++;
  const f = factionById(c, s.factionId);
  if (f) {
    f.notoriety++;
    if (f.goons < maxGoons(c, f)) f.goons++;
  }
  // Rampages leave their mark on the city.
  if (s.threat.tier >= 5 && rng.chance(0.5)) {
    const lead = superhumans[0]?.hero;
    scuffle(c.damage, c.day, rng, s.x, s.y, s.threat.tier - 1, lead ? primaryElement(lead) : f?.element);
  }
  news(c, `${crewLabel(c, s)} got away with ${s.crime ?? 'it'}.`, 'bad', s);
}

/** After a fight thins out a crew that's still at large: re-rate it and rename it after whoever leads it now. */
export function refreshThreat(c: Campaign, s: ThreatSighting, formerLead?: string): void {
  const t = s.threat;
  const superhumans = t.members.filter((m) => !m.mook);
  const lead = superhumans.length ? superhumans.reduce((a, b) => (heroTier(b) > heroTier(a) ? b : a)) : null;
  t.tier = Math.max(...t.members.map(heroTier));
  if (lead && t.name.startsWith(lead.name)) return;
  t.name = crewName(lead, factionById(c, s.factionId), t.members.length, ', still at large', formerLead);
}

/** What you've seen of a villain's powers: everything if analyzed, otherwise what they used. */
export function learnPowers(v: Villain, seen: Iterable<string>, analyzed: boolean): void {
  const known = new Set(v.known);
  const used = new Set(seen);
  for (const p of v.hero.powers) if (analyzed || used.has(p.id)) known.add(p.id);
  v.known = [...known];
}
