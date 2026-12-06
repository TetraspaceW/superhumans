import { generateHero, generateThreat, heroTier, recruitCost, type Hero, type Threat } from '../core/generate';
import { hashStr, makeRng, type Rng } from '../core/rng';
import { signatureRange } from '../core/scale';
import type { Power } from '../core/powers';
import { isWater } from '../world/city';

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
}

export type CitySighting = RecruitSighting | ThreatSighting;

export interface Campaign {
  version: 1;
  worldSeed: number;
  nonce: number;
  day: number;
  renown: number;
  roster: Hero[];
  /** gadget power id → hero id it is equipped on. Unlisted gadgets sit with their Tinker. */
  equip: Record<string, string>;
  sightings: CitySighting[];
  victories: number;
}

export const MAX_SQUAD = 4;
const SAVE_KEY = 'superhumans-save-v1';

export function campaignRng(c: Campaign): Rng {
  return makeRng(hashStr(`${c.worldSeed}:${c.nonce++}`));
}

export function newCampaign(worldSeed: number): Campaign {
  return { version: 1, worldSeed, nonce: 1, day: 1, renown: 100, roster: [], equip: {}, sightings: [], victories: 0 };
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

function landPoint(c: Campaign, rng: Rng, maxR: number): { x: number; y: number } {
  for (let i = 0; i < 200; i++) {
    const r = maxR * Math.sqrt(rng.next());
    const a = rng.next() * Math.PI * 2;
    const x = Math.round(Math.cos(a) * r);
    const y = Math.round(Math.sin(a) * r);
    if (!isWater(x, y, c.worldSeed)) return { x, y };
  }
  return { x: 0, y: 0 };
}

function addRecruit(c: Campaign, rng: Rng): void {
  const t = rosterTier(c);
  const tier = Math.max(1, Math.min(10, rng.weighted([[t - 3, 1], [t - 2, 2], [t - 1, 3], [t, 3], [t + 1, 2], [t + 2, 1]])));
  const hero = generateHero(rng, tier);
  c.sightings.push({
    id: `s${c.nonce++}`, kind: 'recruit', ...landPoint(c, rng, 40_000), hero, cost: recruitCost(hero),
    expires: c.day + rng.int(3, 6), found: false,
  });
}

function addThreat(c: Campaign, rng: Rng): void {
  const t = rosterTier(c);
  const tier = rng.chance(0.06) ? Math.min(10, t + 4) : Math.max(1, Math.min(10, rng.weighted([[t - 1, 2], [t, 3], [t + 1, 2], [t + 2, 1]])));
  c.sightings.push({
    id: `s${c.nonce++}`, kind: 'threat', ...landPoint(c, rng, 38_000), threat: generateThreat(rng, tier),
    expires: c.day + rng.int(3, 5), found: false,
  });
}

export function populateCity(c: Campaign): void {
  const rng = campaignRng(c);
  for (let i = 0; i < 7; i++) addRecruit(c, rng);
  for (let i = 0; i < 4; i++) addThreat(c, rng);
}

export function advanceDay(c: Campaign): void {
  c.day++;
  c.sightings = c.sightings.filter((s) => s.expires >= c.day);
  const rng = campaignRng(c);
  const recruits = c.sightings.filter((s) => s.kind === 'recruit').length;
  const threats = c.sightings.length - recruits;
  for (let i = recruits; i < 7; i++) if (rng.chance(0.6)) addRecruit(c, rng);
  for (let i = threats; i < 4; i++) if (rng.chance(0.7)) addThreat(c, rng);
  if (!c.sightings.some((s) => s.kind === 'threat')) addThreat(c, rng);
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
    if (!raw) return null;
    const c = JSON.parse(raw) as Campaign;
    return c.version === 1 ? c : null;
  } catch {
    return null;
  }
}

export function clearSave(): void {
  localStorage.removeItem(SAVE_KEY);
}
