import {
  GEAR, GEAR_TYPES, gearCost, gearKind, gearPower, generateHero, generateHuman, heroTier, makeGear, recruitCost,
  type GearType, type Hero, type Threat,
} from '../core/generate';
import { hashStr, makeRng, type Rng } from '../core/rng';
import { signatureRange } from '../core/scale';
import { strings } from '../i18n';
import type { Power } from '../core/powers';
import { VEHICLES, type VehicleModel } from '../core/vehicles';
import type { Ride } from '../battle/rules';
import {
  arcRecruitTier, arcThreatTier, initArc, isInvestigating, orgSignatureMultiplier, tickArc,
  type ArcState,
} from './arcs';
import { emptyDamage, repairCity, type CityDamage } from './damage';
import { landPoint } from './places';
import type { TutorialState } from './tutorial';
import {
  adoptCrew, jobSucceeded, nameTaken, news, planJob, seedUnderworld, tickUnderworld, type Faction, type NewsItem, type Villain,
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
  /** A turf war: the gang they're fighting, and which of the members are in that crew rather than this one. */
  rival?: { factionId?: string; ids: string[] };
  /** What they're up to, for the news if they get away with it. */
  crime?: string;
  /** Which of the CRIMES it is, so the fight starts at the scene. Missing on jobs from older saves. */
  act?: string;
  /** How many civilians are caught up in it. */
  civilians?: number;
  /** Distinguished investigation mission uncovered by analysing a lead. */
  missionKind?: 'lead' | 'stronghold' | 'hq' | 'false-positive' | 'ambush';
  missionLabel?: string;
  intelNote?: string;
  leadId?: string;
}

export type CitySighting = RecruitSighting | ThreatSighting;

/** An unpowered human looking for work. They come to you, so there's no searching the city for them. */
export interface Hire {
  hero: Hero;
  /** Equipment they bring with them. It joins the armoury, and they carry it to start with. */
  kit: Power[];
  /** Their fee and their kit together. */
  cost: number;
  expires: number;
}

/** A vehicle in the garage: what the squad rides to a fight in. */
export type OwnedVehicle = Ride;

export interface Campaign {
  version: 2;
  worldSeed: number;
  nonce: number;
  day: number;
  renown: number;
  roster: Hero[];
  /**
   * Gadget or equipment id → id of the hero carrying it, or ARMOURY. Unlisted gadgets sit with their Tinker;
   * unlisted equipment stays in the armoury.
   */
  equip: Record<string, string>;
  /** Equipment the team owns, bought or brought along by people you hired. */
  gear: Power[];
  /** What the squad has to get to the fight in. */
  vehicles: OwnedVehicle[];
  sightings: CitySighting[];
  forHire: Hire[];
  victories: number;
  /** Every villain in the city, including the ones in custody. Threat members are these same Hero objects. */
  villains: Villain[];
  factions: Faction[];
  news: NewsItem[];
  /** Damage from past fights that the city hasn't finished repairing. */
  damage: CityDamage;
  /** Overarching organisation arc, investigation leads, and power-shift history. */
  arc?: ArcState;
  /** Consecutive days upkeep could not be covered by renown. */
  upkeepMissed?: number;
  /** How far through the tutorial you are, if you're playing it. */
  tutorial?: TutorialState;
}

export const MAX_SQUAD = 4;
export const MAX_ROSTER = 16;
/** How many people are looking for work at once. */
const HIRE_BOARD = 4;
/** Pieces of kit anyone can carry. A Tinker can carry all of their own gadgets if that's more. */
export const MAX_KIT = 2;
/** Where kit nobody is carrying sits. */
export const ARMOURY = 'armoury';
/** Share of max HP a superhuman gets back each day, and a vehicle in the garage. */
const HEAL_PER_DAY = 0.25;
/**
 * A presence that reaches this far (about a rating-4 superhuman's) is spotted the day it turns up. Quieter ones are
 * less likely to be spotted each day, in proportion.
 */
export const SPOT_RANGE = 500;
const SAVE_KEY = 'superhumans-save-v1';

export function campaignRng(c: Campaign): Rng {
  return makeRng(hashStr(`${c.worldSeed}:${c.nonce++}`));
}

/** What a new outfit has in the garage: one car. */
const starterGarage = (): OwnedVehicle[] => [{ id: 'v0', model: 'car', name: VEHICLES.car.name }];

export function newCampaign(worldSeed: number): Campaign {
  return {
    version: 2, worldSeed, nonce: 1, day: 1, renown: 100, roster: [], equip: {}, gear: [], vehicles: starterGarage(), sightings: [],
    forHire: [], victories: 0, villains: [], factions: [], news: [], damage: emptyDamage(),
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

/** Daily renown required to retain a roster member (superhumans and unpowered humans alike). */
export function dailyUpkeep(hero: Hero): number {
  return Math.max(1, Math.round(recruitCost(hero) * 0.06));
}

/** Total daily renown drain for the whole roster. */
export function totalUpkeep(c: Campaign): number {
  return c.roster.reduce((sum, h) => sum + dailyUpkeep(h), 0);
}

/** Can this superhuman fight today? Not laid up and not tied up analysing a lead at HQ. */
export const fitToFight = (c: Campaign, h: Hero): boolean => (h.outUntil ?? 0) <= c.day && !isInvestigating(c, h.id);

/** Who deploys unless you choose otherwise: the strongest of those fit to fight, as many as make a squad, in roster order. */
export function defaultSquad(c: Campaign): Hero[] {
  const picked = new Set(c.roster.filter((x) => fitToFight(c, x)).sort((a, b) => heroTier(b) - heroTier(a)).slice(0, MAX_SQUAD));
  return c.roster.filter((x) => picked.has(x));
}

/** How far away a sighting can be noticed, before a Thinker's help. */
export function sightingSignature(s: CitySighting, c?: Campaign): number {
  const heroes = s.kind === 'recruit' ? [s.hero] : s.threat.members;
  let best = 0;
  for (const h of heroes) {
    let sig = signatureRange(heroTier(h));
    const stranger = Math.max(0, ...h.powers.filter((p) => p.cls === 'Stranger').map((p) => p.rating));
    sig /= Math.pow(10, stranger / 4);
    best = Math.max(best, sig);
  }
  if (c && s.kind === 'threat') best *= orgSignatureMultiplier(c, s);
  return best;
}

/** How much further than their signature the team notices things, with the best Thinker on the roster. */
export const spotBoost = (c: Campaign): number => 1 + rosterThinker(c) / 3;

/**
 * The city is searched as days pass, not as you look around the map: everything not yet spotted gets a chance to be,
 * the louder the likelier. Returns what turned up.
 */
function spot(c: Campaign, rng: Rng): CitySighting[] {
  const reach = spotBoost(c) / SPOT_RANGE;
  const spotted = c.sightings.filter((s) => !s.found && rng.chance(sightingSignature(s, c) * reach));
  for (const s of spotted) s.found = true;
  return spotted;
}

function addRecruit(c: Campaign, rng: Rng): void {
  const tier = c.arc
    ? arcRecruitTier(c, rng)
    : Math.max(1, Math.min(10, rng.weighted([[rosterTier(c) - 3, 1], [rosterTier(c) - 2, 2], [rosterTier(c) - 1, 3], [rosterTier(c), 3], [rosterTier(c) + 1, 2], [rosterTier(c) + 2, 1]])));
  let hero = generateHero(rng, tier);
  for (let i = 0; i < 5 && nameTaken(c, hero.name); i++) hero = generateHero(rng, tier);
  c.sightings.push({
    id: `s${c.nonce++}`, kind: 'recruit', ...landPoint(c.worldSeed, rng, 40_000), hero, cost: recruitCost(hero),
    expires: c.day + rng.int(3, 6), found: false,
  });
}

function addHire(c: Campaign, rng: Rng): void {
  let human = generateHuman(rng);
  for (let i = 0; i < 5 && nameTaken(c, human.hero.name); i++) human = generateHuman(rng);
  offerHire(c, human, c.day + rng.int(2, 5));
}

/** Put someone on the hire board, asking their fee and what their kit is worth. */
export function offerHire(c: Campaign, human: { hero: Hero; kit: Power[] }, expires: number): Hire {
  const x: Hire = { ...human, cost: recruitCost(human.hero) + human.kit.reduce((sum, g) => sum + gearCost(g), 0), expires };
  c.forHire.push(x);
  return x;
}

/** Take someone on. Their kit joins the armoury, in their hands. */
export function hireHuman(c: Campaign, x: Hire): boolean {
  if (c.renown < x.cost || c.roster.length >= MAX_ROSTER || !c.forHire.includes(x)) return false;
  c.renown -= x.cost;
  c.roster.push(x.hero);
  c.forHire = c.forHire.filter((y) => y !== x);
  for (const g of x.kit) {
    c.gear.push(g);
    c.equip[g.id] = x.hero.id;
  }
  return true;
}

function addThreat(c: Campaign, rng: Rng): void {
  const tier = c.arc
    ? arcThreatTier(c, rng)
    : rng.chance(0.06)
      ? Math.min(10, rosterTier(c) + 4)
      : Math.max(1, Math.min(10, rng.weighted([[rosterTier(c) - 1, 2], [rosterTier(c), 3], [rosterTier(c) + 1, 2], [rosterTier(c) + 2, 1]])));
  c.sightings.push(planJob(c, rng, tier));
}

export function populateCity(c: Campaign): void {
  const rng = campaignRng(c);
  seedUnderworld(c, rng, rosterTier(c));
  initArc(c, rng);
  for (let i = 0; i < 7; i++) addRecruit(c, rng);
  for (let i = 0; i < 4; i++) addThreat(c, rng);
  for (let i = 0; i < HIRE_BOARD; i++) addHire(c, rng);
  spot(c, rng);
}

/** Return a former roster member to the city pool (as a superhuman sighting or someone looking for work). */
function returnToCity(c: Campaign, rng: Rng, hero: Hero): void {
  if (c.arc) {
    for (const l of c.arc.leads) if (l.assignedHeroId === hero.id) l.assignedHeroId = undefined;
  }
  c.roster = c.roster.filter((x) => x !== hero);
  settleKit(c);
  if (hero.mook) {
    if (c.forHire.length >= HIRE_BOARD) c.forHire.shift();
    c.forHire.push({ hero, kit: [], cost: recruitCost(hero), expires: c.day + 5 });
  } else {
    c.sightings.push({
      id: `s${c.nonce++}`,
      kind: 'recruit',
      ...landPoint(c.worldSeed, rng, 28_000),
      hero,
      cost: recruitCost(hero),
      expires: c.day + 6,
      found: true,
    });
  }
}

/** Voluntarily release someone from the roster; they return to the city. */
export function dismissMember(c: Campaign, hero: Hero): void {
  if (!c.roster.includes(hero)) return;
  returnToCity(c, campaignRng(c), hero);
}

/** Daily reputation drain to retain the team. If renown runs dry, people walk out and return to the city. */
function drainUpkeep(c: Campaign, rng: Rng): void {
  if (c.roster.length === 0) {
    c.upkeepMissed = 0;
    // Anti-softlock: if your outfit collapsed and you're broke, local backers scrape together enough to hire a street rookie.
    if (c.renown < 25) {
      const grant = Math.min(15, 25 - c.renown);
      c.renown += grant;
      news(c, strings.news.backers(grant), 'info');
    }
    return;
  }
  const cost = totalUpkeep(c);
  if (c.renown >= cost) {
    c.renown -= cost;
    c.upkeepMissed = 0;
    return;
  }
  c.renown = 0;
  c.upkeepMissed = (c.upkeepMissed ?? 0) + 1;
  if (c.upkeepMissed === 1) {
    news(c, strings.news.runningDry, 'bad');
    return;
  }
  // Highest-upkeep member walks out first and returns to the city.
  const leaver = c.roster.reduce((a, b) => (dailyUpkeep(b) > dailyUpkeep(a) ? b : a));
  returnToCity(c, rng, leaver);
  c.upkeepMissed = 1;
  news(c, strings.news.walkedOut(leaver.name), 'bad');
}

/** Everyone heals a little each day; superhumans who went down are back on their feet once their time is up. The garage patches up the vehicles. */
function mend(c: Campaign): void {
  for (const v of c.vehicles) {
    if (v.health !== undefined) {
      v.health += HEAL_PER_DAY;
      if (v.health >= 1) delete v.health;
    }
    if (v.wear !== undefined) {
      v.wear -= HEAL_PER_DAY;
      if (v.wear <= 0) delete v.wear;
    }
  }
  const goons = c.sightings.flatMap((s) => (s.kind === 'threat' ? s.threat.members.filter((m) => m.mook) : []));
  for (const h of [...c.roster, ...c.villains.map((v) => v.hero), ...goons]) {
    if (h.outUntil !== undefined && h.outUntil <= c.day) delete h.outUntil;
    if (h.health === undefined) continue;
    h.health += HEAL_PER_DAY;
    if (h.health >= 1) delete h.health;
  }
}

/** Let a day pass. Returns the sightings spotted that day. */
export function advanceDay(c: Campaign): CitySighting[] {
  const alreadyFound = new Set(c.sightings.filter((s) => s.found).map((s) => s.id));
  c.day++;
  const rng = campaignRng(c);
  for (const s of c.sightings) {
    if (s.kind === 'threat' && s.expires < c.day) {
      if (s.missionKind) {
        news(c, strings.news.trailCold(s.threat.name), 'info', s);
      } else {
        jobSucceeded(c, rng, s);
      }
    }
  }
  c.sightings = c.sightings.filter((s) => s.expires >= c.day);
  mend(c);
  repairCity(c.damage, c.day);
  drainUpkeep(c, rng);
  const bandTier = c.arc ? Math.round((c.arc.band.minTier + c.arc.band.maxTier) / 2) : rosterTier(c);
  tickUnderworld(c, rng, bandTier);
  tickArc(c, rng);
  const recruits = c.sightings.filter((s) => s.kind === 'recruit').length;
  const normalThreats = c.sightings.filter((s) => s.kind === 'threat' && !s.missionKind).length;
  for (let i = recruits; i < 7; i++) if (rng.chance(0.6)) addRecruit(c, rng);
  for (let i = normalThreats; i < 4; i++) if (rng.chance(0.7)) addThreat(c, rng);
  if (!c.sightings.some((s) => s.kind === 'threat')) addThreat(c, rng);
  c.forHire = c.forHire.filter((x) => x.expires >= c.day);
  for (let i = c.forHire.length; i < HIRE_BOARD; i++) if (rng.chance(0.5)) addHire(c, rng);
  spot(c, rng);
  return c.sightings.filter((s) => s.found && !alreadyFound.has(s.id));
}

// ------------------------------------------------------------------ kit

/** A gadget or a piece of equipment, and who has it. */
export interface KitRef {
  item: Power;
  /** The Tinker who built it. Bought equipment has none. */
  tinker?: Hero;
  /** Who is carrying it, or null if it's in the armoury. */
  holderId: string | null;
}

export function allKit(c: Campaign): KitRef[] {
  const holder = (id: string, otherwise: string | null): string | null => {
    const to = c.equip[id];
    if (to === ARMOURY) return null;
    return to && c.roster.some((r) => r.id === to) ? to : otherwise;
  };
  const out: KitRef[] = [];
  for (const h of c.roster) {
    for (const p of h.powers) {
      if (p.cls !== 'Tinker') continue;
      for (const g of p.sub ?? []) out.push({ item: g, tinker: h, holderId: holder(g.id, h.id) });
    }
  }
  for (const g of c.gear) out.push({ item: g, holderId: holder(g.id, null) });
  return out;
}

export const kitFor = (c: Campaign, heroId: string): Power[] =>
  allKit(c).filter((k) => k.holderId === heroId).map((k) => k.item);

/** Kit currently sitting in the armoury, not carried by any hero. */
export const unequippedKit = (c: Campaign, kit = allKit(c)): KitRef[] =>
  kit.filter((k) => k.holderId === null);

export interface GearCount {
  total: number;
  unequipped: number;
}

/** How much equipment you own of each category (total and unequipped). */
export function gearCountsByType(c: Campaign, kit = allKit(c)): Record<GearType, GearCount> {
  const counts = Object.fromEntries(GEAR_TYPES.map((t) => [t.id, { total: 0, unequipped: 0 }])) as Record<GearType, GearCount>;
  for (const k of kit) {
    if (k.tinker || !k.item.gear) continue;
    const kind = gearKind(k.item.gear);
    if (!kind) continue;
    counts[kind.type].total++;
    if (k.holderId === null) counts[kind.type].unequipped++;
  }
  return counts;
}

/** How much equipment you own of each specific item name (total and unequipped). */
export function gearCountsByName(c: Campaign, kit = allKit(c)): Record<string, GearCount> {
  const counts: Record<string, GearCount> = {};
  for (const g of GEAR) counts[g.name] = { total: 0, unequipped: 0 };
  for (const k of kit) {
    if (k.tinker || !k.item.gear) continue;
    const entry = counts[k.item.gear] ?? (counts[k.item.gear] = { total: 0, unequipped: 0 });
    entry.total++;
    if (k.holderId === null) entry.unequipped++;
  }
  return counts;
}

/** Can `heroId` carry everything they've got? Two pieces of kit, or all of their own gadgets if that's more. */
function withinLimit(held: KitRef[], heroId: string): boolean {
  return held.length <= Math.max(MAX_KIT, held.filter((k) => k.tinker?.id === heroId).length);
}

/** Could `heroId` take `item` on top of what they're carrying? */
export function canCarry(c: Campaign, heroId: string, item: Power, kit = allKit(c)): boolean {
  const ref = kit.find((k) => k.item === item);
  if (!ref) return false;
  return withinLimit([...kit.filter((k) => k.holderId === heroId && k !== ref), ref], heroId);
}

/**
 * Put anything nobody can carry any more back in the armoury: when the roster changes a gadget can fall back
 * to its Tinker with their hands already full.
 */
export function settleKit(c: Campaign): void {
  const kit = allKit(c);
  const ids = new Set(kit.map((k) => k.item.id));
  for (const id of Object.keys(c.equip)) if (!ids.has(id)) delete c.equip[id];
  for (const h of c.roster) {
    const held = kit.filter((k) => k.holderId === h.id);
    // Someone else's kit goes first; your own gadgets always fit.
    for (const k of held.filter((x) => x.tinker?.id !== h.id).reverse()) {
      if (withinLimit(held, h.id)) break;
      c.equip[k.item.id] = ARMOURY;
      held.splice(held.indexOf(k), 1);
    }
  }
}

/** Buy a piece of equipment. It goes into the armoury. */
export function buyGear(c: Campaign, name: string): Power | null {
  const kind = GEAR.find((g) => g.name === name);
  if (!kind || c.renown < gearCost(kind)) return null;
  c.renown -= gearCost(kind);
  const item = makeGear(campaignRng(c), name);
  c.gear.push(item);
  return item;
}

// ------------------------------------------------------------------ garage

/** A name for a new vehicle: "Car", then "Car 2", "Car 3"… */
function vehicleName(c: Campaign, model: VehicleModel): string {
  const base = VEHICLES[model].name;
  const taken = new Set(c.vehicles.map((v) => v.name));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`)) return `${base} ${i}`;
}

/** Buy a vehicle. It goes in the garage. */
export function buyVehicle(c: Campaign, model: VehicleModel): OwnedVehicle | null {
  const k = VEHICLES[model];
  if (!k?.cost || c.renown < k.cost) return null;
  c.renown -= k.cost;
  const v: OwnedVehicle = { id: `v${c.nonce++}`, model, name: vehicleName(c, model) };
  c.vehicles.push(v);
  return v;
}

/** Seats in these vehicles. */
export const seatsIn = (vs: OwnedVehicle[]): number => vs.reduce((n, v) => n + VEHICLES[v.model].seats, 0);

/** What a squad of `n` takes by default: the fastest vehicles, until everyone has a seat. */
export function defaultRides(c: Campaign, n: number): OwnedVehicle[] {
  const out: OwnedVehicle[] = [];
  for (const v of [...c.vehicles].sort((a, b) => VEHICLES[b.model].kmh - VEHICLES[a.model].kmh)) {
    if (seatsIn(out) >= n) break;
    out.push(v);
  }
  return out;
}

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
    const up = Object.assign(c, { version: 2 as const, villains: [], factions: [], news: [], damage: emptyDamage(), forHire: [], gear: [] });
    const rng = campaignRng(up);
    for (const s of up.sightings) if (s.kind === 'threat') adoptCrew(up, rng, s);
    seedUnderworld(up, rng, rosterTier(up));
  }
  if (c.version !== 2) return null;
  const campaign = c as Campaign;
  // Saves from before Shakers changed the ground.
  campaign.damage.fields ??= [];
  // Saves from before you could hire unpowered help, and from before they brought their own equipment.
  campaign.gear ??= [];
  // Saves from before Assault rifle was replaced by Pistol (or when Pistol was Heaven): migrate both to the current Pistol.
  const migrateFirearm = (p: Power): Power =>
    (p.gear === 'Assault rifle' || (p.gear === 'Pistol' && p.element === '天') ? gearPower(gearKind('Pistol')!, p.id) : p);
  campaign.gear = campaign.gear.map(migrateFirearm);
  // Saves from before vehicles: the outfit has always had a car.
  campaign.vehicles ??= starterGarage();
  if (!campaign.forHire || campaign.forHire.some((x) => !x.kit)) {
    campaign.forHire = [];
    const rng = campaignRng(campaign);
    for (let i = 0; i < HIRE_BOARD; i++) addHire(campaign, rng);
  } else {
    for (const h of campaign.forHire) h.kit = h.kit.map(migrateFirearm);
  }
  // Saves from before carrying had a limit.
  settleKit(campaign);
  // JSON splits shared objects apart: point threat members back at the villain records.
  const heroes = new Map(campaign.villains.map((v) => [v.hero.id, v.hero]));
  for (const s of campaign.sightings) {
    if (s.kind === 'threat') s.threat.members = s.threat.members.map((m) => heroes.get(m.id) ?? m);
  }
  // Saves from before campaign arcs: seed Arc 1 cleanly.
  if (!campaign.arc) {
    const rng = campaignRng(campaign);
    initArc(campaign, rng);
  }
  return campaign;
}

export function clearSave(): void {
  localStorage.removeItem(SAVE_KEY);
}
