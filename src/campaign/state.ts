import { generateHero, generateHuman, heroTier, recruitCost, type Hero, type Threat } from '../core/generate';
import { hashStr, makeRng, type Rng } from '../core/rng';
import { signatureRange } from '../core/scale';
import type { Power } from '../core/powers';
import { emptyDamage, repairCity, type CityDamage } from './damage';
import { landPoint } from './places';
import {
  adoptCrew, jobSucceeded, nameTaken, planJob, seedUnderworld, tickUnderworld, type Faction, type NewsItem, type Villain,
} from './underworld';

export interface RecruitSighting {
  id: string;
  kind: 'recruit';
  x: number;
  y: number;
  hero: Hero;
  cost: number;
  expires: number;
  found: boolean;
}

export interface ThreatSighting {
  id: string;
  kind: 'threat';
  x: number;
  y: number;
  threat: Threat;
  expires: number;
  found: boolean;
  /** The gang behind the job, if any. */
  factionId?: string;
  /** What they're up to, for the news if they get away with it. */
  crime?: string;
}

export type CitySighting = RecruitSighting | ThreatSighting;

/** An unpowered human looking for work. They come to you, so there's no searching the city for them. */
export interface Hire {
  hero: Hero;
  cost: number;
  expires: number;
}

export interface Campaign {
  version: 2;
  worldSeed: number;
  nonce: number;
  day: number;
  renown: number;
  roster: Hero[];
  /** gadget power id → hero id it is equipped on. Unlisted gadgets sit with their Tinker. */
  equip: Record<string, string>;
  sightings: CitySighting[];
  forHire: Hire[];
  victories: number;
  /** Every villain in the city, including the ones in custody. Threat members are these same Hero objects. */
  villains: Villain[];
  factions: Faction[];
  news: NewsItem[];
  /** Damage from past fights that the city hasn't finished repairing. */
  damage: CityDamage;
}

export const MAX_SQUAD = 4;
export const MAX_ROSTER = 8;
/** How many people are looking for work at once. */
const HIRE_BOARD = 4;
/** Share of max HP a cape gets back each day. */
const HEAL_PER_DAY = 0.25;
const SAVE_KEY = 'superhumans-save-v1';

export function campaignRng(c: Campaign): Rng {
  return makeRng(hashStr(`${c.worldSeed}:${c.nonce++}`));
}

export function newCampaign(worldSeed: number): Campaign {
  return {
    version: 2, worldSeed, nonce: 1, day: 1, renown: 100, roster: [], equip: {}, sightings: [], forHire: [], victories: 0,
    villains: [], factions: [], news: [], damage: emptyDamage(),
  };
}

export function starterChoices(c: Campaign): Hero[] {
  const rng = campaignRng(c);
  return [generateHero(rng, 4), generateHero(rng, 4), generateHero(rng, 4)];
}

export const rosterTier = (c: Campaign): number => Math.max(3, ...c.roster.map(heroTier));

export function rosterThinker(c: Campaign): number {
  let best = 0;
  for (const h of c.roster) for (const p of h.powers) if (p.cls === 'Thinker') best = Math.max(best, p.rating);
  return best;
}

/** Can this cape fight today? */
export const fitToFight = (c: Campaign, h: Hero): boolean => (h.outUntil ?? 0) <= c.day;

/** How far away a sighting can be noticed, before zoom thresholds. */
export function sightingSignature(s: CitySighting): number {
  const heroes = s.kind === 'recruit' ? [s.hero] : s.threat.members;
  let best = 0;
  for (const h of heroes) {
    let sig = signatureRange(heroTier(h));
    const stranger = Math.max(0, ...h.powers.filter((p) => p.cls === 'Stranger').map((p) => p.rating));
    sig /= Math.pow(10, stranger / 4);
    best = Math.max(best, sig);
  }
  return best;
}

function addRecruit(c: Campaign, rng: Rng): void {
  const t = rosterTier(c);
  const tier = Math.max(1, Math.min(10, rng.weighted([[t - 3, 1], [t - 2, 2], [t - 1, 3], [t, 3], [t + 1, 2], [t + 2, 1]])));
  let hero = generateHero(rng, tier);
  for (let i = 0; i < 5 && nameTaken(c, hero.name); i++) hero = generateHero(rng, tier);
  c.sightings.push({
    id: `s${c.nonce++}`, kind: 'recruit', ...landPoint(c.worldSeed, rng, 40_000), hero, cost: recruitCost(hero),
    expires: c.day + rng.int(3, 6), found: false,
  });
}

function addHire(c: Campaign, rng: Rng): void {
  let hero = generateHuman(rng);
  for (let i = 0; i < 5 && nameTaken(c, hero.name); i++) hero = generateHuman(rng);
  c.forHire.push({ hero, cost: recruitCost(hero), expires: c.day + rng.int(2, 5) });
}

function addThreat(c: Campaign, rng: Rng): void {
  const t = rosterTier(c);
  const tier = rng.chance(0.06) ? Math.min(10, t + 4) : Math.max(1, Math.min(10, rng.weighted([[t - 1, 2], [t, 3], [t + 1, 2], [t + 2, 1]])));
  c.sightings.push(planJob(c, rng, tier));
}

export function populateCity(c: Campaign): void {
  const rng = campaignRng(c);
  seedUnderworld(c, rng, rosterTier(c));
  for (let i = 0; i < 7; i++) addRecruit(c, rng);
  for (let i = 0; i < 4; i++) addThreat(c, rng);
  for (let i = 0; i < HIRE_BOARD; i++) addHire(c, rng);
}

/** Everyone heals a little each day; capes who went down are back on their feet once their time is up. */
function mend(c: Campaign): void {
  const goons = c.sightings.flatMap((s) => (s.kind === 'threat' ? s.threat.members.filter((m) => m.mook) : []));
  for (const h of [...c.roster, ...c.villains.map((v) => v.hero), ...goons]) {
    if (h.outUntil !== undefined && h.outUntil <= c.day) delete h.outUntil;
    if (h.health === undefined) continue;
    h.health += HEAL_PER_DAY;
    if (h.health >= 1) delete h.health;
  }
}

export function advanceDay(c: Campaign): void {
  c.day++;
  const rng = campaignRng(c);
  for (const s of c.sightings) if (s.kind === 'threat' && s.expires < c.day) jobSucceeded(c, rng, s);
  c.sightings = c.sightings.filter((s) => s.expires >= c.day);
  mend(c);
  repairCity(c.damage, c.day);
  tickUnderworld(c, rng, rosterTier(c));
  const recruits = c.sightings.filter((s) => s.kind === 'recruit').length;
  const threats = c.sightings.length - recruits;
  for (let i = recruits; i < 7; i++) if (rng.chance(0.6)) addRecruit(c, rng);
  for (let i = threats; i < 4; i++) if (rng.chance(0.7)) addThreat(c, rng);
  if (!c.sightings.some((s) => s.kind === 'threat')) addThreat(c, rng);
  c.forHire = c.forHire.filter((x) => x.expires >= c.day);
  for (let i = c.forHire.length; i < HIRE_BOARD; i++) if (rng.chance(0.5)) addHire(c, rng);
}

// ------------------------------------------------------------------ gadgets

export interface GadgetRef {
  gadget: Power;
  tinker: Hero;
  holderId: string;
}

export function allGadgets(c: Campaign): GadgetRef[] {
  const out: GadgetRef[] = [];
  for (const h of c.roster) {
    for (const p of h.powers) {
      if (p.cls !== 'Tinker') continue;
      for (const g of p.sub ?? []) {
        const holder = c.equip[g.id];
        out.push({ gadget: g, tinker: h, holderId: holder && c.roster.some((r) => r.id === holder) ? holder : h.id });
      }
    }
  }
  return out;
}

export const gadgetsFor = (c: Campaign, heroId: string): Power[] =>
  allGadgets(c).filter((g) => g.holderId === heroId).map((g) => g.gadget);

// ------------------------------------------------------------------ persistence

export function save(c: Campaign): void {
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(c));
  } catch {
    // storage full or unavailable: the game still works, it just won't persist
  }
}

export function load(): Campaign | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    return raw ? parseSave(raw) : null;
  } catch {
    return null;
  }
}

/** Read a saved campaign, upgrading older saves. */
export function parseSave(raw: string): Campaign | null {
  const c = JSON.parse(raw) as Omit<Campaign, 'version'> & { version: number };
  if (c.version === 1) {
    // Before the underworld: put the crews already on the map on record and give the city its gangs.
    const up = Object.assign(c, { version: 2 as const, villains: [], factions: [], news: [], damage: emptyDamage(), forHire: [] });
    const rng = campaignRng(up);
    for (const s of up.sightings) if (s.kind === 'threat') adoptCrew(up, rng, s);
    seedUnderworld(up, rng, rosterTier(up));
  }
  if (c.version !== 2) return null;
  const campaign = c as Campaign;
  // Saves from before Shakers changed the ground.
  campaign.damage.fields ??= [];
  // Saves from before you could hire unpowered help.
  if (!campaign.forHire) {
    campaign.forHire = [];
    const rng = campaignRng(campaign);
    for (let i = 0; i < HIRE_BOARD; i++) addHire(campaign, rng);
  }
  // JSON splits shared objects apart: point threat members back at the villain records.
  const heroes = new Map(campaign.villains.map((v) => [v.hero.id, v.hero]));
  for (const s of campaign.sightings) {
    if (s.kind === 'threat') s.threat.members = s.threat.members.map((m) => heroes.get(m.id) ?? m);
  }
  return campaign;
}

export function clearSave(): void {
  localStorage.removeItem(SAVE_KEY);
}
