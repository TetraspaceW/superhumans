// Campaign arcs: hidden overarching organisations, autonomous wings, player-driven
// lead analysis, reactive mastermind pushback, and villain-side power shifts.
//
// Each arc centres the city's main threats and recruits on its era's tier band
// (Street -> City -> Regional -> Endgame, then cycling indefinitely as Postgame)
// while keeping lower-tier street jobs and recruits around so a smaller outfit
// always has work.

import {
  GEAR, generateHuman, generateMook, heroTier, makeGear, threatReward,
  type Hero, type Threat,
} from '../core/generate';
import type { Rng } from '../core/rng';
import { landPoint, placeName, type Spot } from './places';
import { civilianNote, planCrime } from './scenes';
import type { Campaign, ThreatSighting } from './state';
import {
  factionById, factionMembers, foundFaction, inCustody, isLeader, laidUp, news, onJob, spawnVillain,
  turfRadius, turfSpot, villainById, type Faction, type Villain,
} from './underworld';

export type OrgTraitId =
  | 'arms'
  | 'cutouts'
  | 'pipeline'
  | 'contractors'
  | 'pockets'
  | 'coercive'
  | 'low-profile'
  | 'zealous';

export interface OrgTraitInfo {
  id: OrgTraitId;
  name: string;
  short: string;
  desc: string;
}

export const ORG_TRAITS: Record<OrgTraitId, OrgTraitInfo> = {
  arms: {
    id: 'arms',
    name: 'Arms Patron',
    short: 'Shared gear pipeline',
    desc: 'Quietly funnels a signature piece of equipment to its wings.',
  },
  cutouts: {
    id: 'cutouts',
    name: 'Cutouts',
    short: 'Compartmentalised cells',
    desc: 'Wings operate blind to each other, still fight over turf, and plant false trails when pressed.',
  },
  pipeline: {
    id: 'pipeline',
    name: 'Prison Pipeline',
    short: 'Coordinated breakouts',
    desc: 'Springs captured wing bosses and key superhumans out of custody.',
  },
  contractors: {
    id: 'contractors',
    name: 'Contractors',
    short: 'Hired rogues',
    desc: 'Contracts independent solo villains for deniable jobs and retaliation hits.',
  },
  pockets: {
    id: 'pockets',
    name: 'Deep Pockets',
    short: 'Trained pros & fronts',
    desc: 'Replaces lost goons fast and puts trained human operatives on wing jobs.',
  },
  coercive: {
    id: 'coercive',
    name: 'Coercive',
    short: 'Hostile absorption',
    desc: 'Leans on independent gangs to fall in line, absorbing new wings if old ones break.',
  },
  'low-profile': {
    id: 'low-profile',
    name: 'Low Profile',
    short: 'Tight operational security',
    desc: 'Dampens sighting signatures on linked jobs and burns dead drops quickly once alerted.',
  },
  zealous: {
    id: 'zealous',
    name: 'Hardliners',
    short: 'Fierce internal discipline',
    desc: 'Wing superhumans rarely flip sides and defend their strongholds fanatically.',
  },
};

export const ALL_TRAITS = Object.keys(ORG_TRAITS) as OrgTraitId[];

export type ArcEra = 'street' | 'city' | 'regional' | 'endgame' | 'postgame';

export interface EraBand {
  era: ArcEra;
  label: string;
  minTier: number;
  maxTier: number;
  bossTier: number;
  mastermindTier: number;
  wings: number;
  traits: number;
}

export function eraBand(index: number, rng?: Rng): EraBand {
  if (index <= 1) return { era: 'street', label: 'Street', minTier: 3, maxTier: 4, bossTier: 5, mastermindTier: 5, wings: 3, traits: 2 };
  if (index === 2) return { era: 'city', label: 'City', minTier: 5, maxTier: 6, bossTier: 7, mastermindTier: 7, wings: 3, traits: 2 };
  if (index === 3) return { era: 'regional', label: 'Regional', minTier: 7, maxTier: 8, bossTier: 9, mastermindTier: 9, wings: 3, traits: 2 };
  if (index === 4) return { era: 'endgame', label: 'Endgame', minTier: 9, maxTier: 10, bossTier: 10, mastermindTier: 10, wings: 4, traits: 3 };
  // Postgame cycles indefinitely across varied upper-tier profiles.
  const profiles: EraBand[] = [
    { era: 'postgame', label: 'Postgame', minTier: 8, maxTier: 10, bossTier: 10, mastermindTier: 10, wings: 3, traits: 3 },
    { era: 'postgame', label: 'Postgame', minTier: 7, maxTier: 9, bossTier: 9, mastermindTier: 10, wings: 4, traits: 3 },
    { era: 'postgame', label: 'Postgame', minTier: 9, maxTier: 10, bossTier: 10, mastermindTier: 10, wings: 3, traits: 3 },
  ];
  return rng ? rng.pick(profiles) : profiles[(index - 5) % profiles.length];
}

export type WingStatus = 'hidden' | 'suspected' | 'exposed' | 'broken';

export interface WingRecord {
  factionId: string;
  /** Autonomous street-level business: mooks think this is all they do. */
  flavour: string;
  status: WingStatus;
  /** 0 = hidden, 1 = suspected, 2 = exposed. */
  exposure: number;
  brokenDay?: number;
  /** Currently active Wing Stronghold mission id on the map, if any. */
  strongholdId?: string;
}

export interface Organization {
  id: string;
  name: string;
  traits: OrgTraitId[];
  /** Signature equipment distributed by Arms Patron orgs. */
  signatureGear?: string;
  /** Distant mastermind: stays out of random street jobs until HQ is raided. */
  mastermindId: string;
  /** Elite inner circle guarding HQ. */
  innerCircleIds: string[];
  hq: Spot;
  wings: WingRecord[];
  knownTraits: OrgTraitId[];
  orgNameKnown: boolean;
  mastermindKnown: boolean;
  hqRevealed: boolean;
  hqSightingId?: string;
  /** 0..100: rises as you expose and break wings, triggering mastermind pushback. */
  heat: number;
  /** Independent gangs cleared by investigation (false positives). */
  clearedFactions: string[];
  /** Independent loners cleared by investigation. */
  clearedVillains: string[];
  /** Independent loners exposed as hired Contractors. */
  contractorIds: string[];
  /** How this organisation rose to power after the previous arc. */
  shiftNote?: string;
}

export type LeadKind = 'wing-clue' | 'stronghold' | 'mastermind-trace' | 'false-positive' | 'ambush' | 'twist-link';

export interface Lead {
  id: string;
  title: string;
  detail: string;
  sourceFactionId?: string;
  sourceVillainId?: string;
  createdDay: number;
  /** Unanalysed leads go cold after this day. Assigning someone pauses expiry. */
  expiresDay: number;
  assignedHeroId?: string;
  workRequired: number;
  workDone: number;
  /** Hidden true outcome, resolved when analysis finishes. */
  kind: LeadKind;
  targetFactionId?: string;
  targetVillainId?: string;
  /** True once a lead has finished analysis (kept briefly or archived in history). */
  resolved?: boolean;
  outcomeNote?: string;
}

export interface CaseEdge {
  from: string;
  to: string;
  kind: 'confirmed' | 'suspected' | 'broken' | 'contractor' | 'cleared';
  label?: string;
}

export interface ArchivedArc {
  index: number;
  era: ArcEra;
  eraLabel: string;
  orgName: string;
  mastermindName: string;
  traits: OrgTraitId[];
  wings: { name: string; flavour: string; broken: boolean }[];
  startedDay: number;
  endedDay: number;
  shiftNote?: string;
}

export interface ArcState {
  index: number;
  band: EraBand;
  phase: 'active' | 'vacuum';
  startedDay: number;
  /** During vacuum, the day the next power settles in. */
  vacuumUntil?: number;
  /** Pending narrative reason for the upcoming power shift. */
  nextShift?: 'takeover' | 'sleeper' | 'succession';
  /** Surviving villain id who may ascend in a 'succession' shift. */
  successorId?: string;
  org: Organization;
  leads: Lead[];
  /** Recent resolved findings for the holographic caseboard log. */
  notes: { day: number; text: string; tone: 'good' | 'warn' | 'info' }[];
  archive: ArchivedArc[];
  /** Set when Arc 4 (Endgame) is completed for the first time. */
  endgameWon: boolean;
  /** One-shot flag so the UI can show the Endgame celebration modal once. */
  endgamePending?: boolean;
}

// ------------------------------------------------------------------ naming & flavour

const ORG_ADJ = [
  'Meridian', 'Pale', 'Glass', 'Ninth', 'Velvet', 'Quiet', 'Second', 'Northern', 'Sovereign', 'Black-Box',
  'Civic', 'Keystone', 'Redline', 'Gilded', 'Hollow', 'Crossroads', 'Harbour', 'Vanguard', 'Apex', 'Axiom',
];
const ORG_NOUN = [
  'Compact', 'Directorate', 'Ledger', 'Clearinghouse', 'Consortium', 'Board', 'Exchange', 'Trust',
  'Commission', 'Syndicate', 'Combine', 'Table', 'Registry', 'Bureau', 'Network', 'Council',
];

const WING_FLAVOURS = [
  'dockside smuggling ring',
  'protection & extortion racket',
  'high-end heist crew',
  'black-market fence network',
  'underground fight-club front',
  'street-level enforcer crew',
  'armoured-transit hijackers',
  'warehouse & cargo skimmers',
  'nightlife & money-laundering front',
  'stolen-tech brokerage',
];

const ARMS_GEAR_POOL = ['Shock-rifle', 'Thermal goggles', 'Body armour', 'Flash-bangs', 'Assault rifle', 'Combat shotgun'];

function orgName(rng: Rng, taken: Set<string>): string {
  for (let i = 0; i < 30; i++) {
    const name = `The ${rng.pick(ORG_ADJ)} ${rng.pick(ORG_NOUN)}`;
    if (!taken.has(name)) return name;
  }
  return `The ${rng.pick(ORG_ADJ)} Directorate`;
}

// ------------------------------------------------------------------ helpers

export const hasTrait = (org: Organization | undefined, t: OrgTraitId): boolean => !!org?.traits.includes(t);

export const wingForFaction = (c: Campaign, factionId: string | undefined): WingRecord | undefined =>
  factionId ? c.arc?.org.wings.find((w) => w.factionId === factionId) : undefined;

export const isDistantVillain = (c: Campaign, villainId: string): boolean => {
  const org = c.arc?.org;
  if (!org || c.arc?.phase !== 'active') return false;
  return org.mastermindId === villainId || org.innerCircleIds.includes(villainId);
};

export const heroThinkerRating = (h: Hero): number =>
  h.powers.reduce((best, p) => (p.cls === 'Thinker' ? Math.max(best, p.rating) : best), 0);

/** Daily analysis progress a roster member contributes to a lead. */
export function leadWorkPerDay(h: Hero): number {
  const tr = heroThinkerRating(h);
  return tr > 0 ? 2 + tr * 1.15 : 1.5;
}

/** Days needed for `h` to finish `lead` from its current progress. */
export function leadDaysRemaining(lead: Lead, h: Hero): number {
  return Math.max(1, Math.ceil((lead.workRequired - lead.workDone) / leadWorkPerDay(h)));
}

/** Active lead this hero is currently assigned to analyse, if any. */
export function assignedLead(c: Campaign, heroId: string): Lead | undefined {
  return c.arc?.leads.find((l) => !l.resolved && l.assignedHeroId === heroId);
}

/** Is this hero currently busy analysing a lead at HQ (blocked from combat)? */
export function isInvestigating(c: Campaign, heroId: string): boolean {
  return assignedLead(c, heroId) !== undefined;
}

export function assignLead(c: Campaign, leadId: string, heroId: string | undefined): boolean {
  const arc = c.arc;
  if (!arc) return false;
  const lead = arc.leads.find((l) => l.id === leadId && !l.resolved);
  if (!lead) return false;
  if (heroId === undefined) {
    lead.assignedHeroId = undefined;
    return true;
  }
  const hero = c.roster.find((h) => h.id === heroId);
  if (!hero) return false;
  // Laid-up superhumans can't work a lead; also free them from any other lead first.
  if ((hero.outUntil ?? 0) > c.day) return false;
  for (const other of arc.leads) if (other.assignedHeroId === heroId) other.assignedHeroId = undefined;
  lead.assignedHeroId = heroId;
  return true;
}

/**
 * Put a roster member directly on investigating a gang from the Caseboard.
 * If an open lead already targets that gang, assigns them to it; otherwise
 * opens a fresh surveillance lead (which can expose a wing, locate a stronghold,
 * trigger an ambush at high heat, or clear an independent gang).
 */
export function startFactionInvestigation(c: Campaign, rng: Rng, factionId: string, heroId: string): Lead | null {
  const arc = c.arc;
  if (!arc || arc.phase !== 'active') return null;
  const f = factionById(c, factionId);
  const hero = c.roster.find((h) => h.id === heroId);
  if (!f || !hero || (hero.outUntil ?? 0) > c.day) return null;

  const existing = arc.leads.find((l) => !l.resolved && l.sourceFactionId === factionId);
  if (existing) {
    assignLead(c, existing.id, heroId);
    return existing;
  }

  const org = arc.org;
  const wing = wingForFaction(c, factionId);
  let kind: LeadKind;
  if (wing && wing.status !== 'broken') {
    if (org.heat >= 35 && rng.chance(hasTrait(org, 'cutouts') ? 0.25 : 0.12)) {
      kind = 'ambush';
    } else {
      kind = wing.status === 'exposed' && !wing.strongholdId ? 'stronghold' : 'wing-clue';
    }
  } else {
    kind = 'false-positive';
  }

  const lead = makeLead(c, rng, {
    kind,
    title: `Surveillance on ${f.name}`,
    detail: `Direct investigation into ${f.name}'s backing and operations in ${placeName(f.x, f.y, c.worldSeed)}.`,
    sourceFactionId: f.id,
    targetFactionId: f.id,
    workRequired: 7,
  });
  assignLead(c, lead.id, heroId);
  addCaseNote(arc, c.day, `${hero.name} began investigating ${f.name}.`, 'info');
  return lead;
}

function addCaseNote(arc: ArcState, day: number, text: string, tone: 'good' | 'warn' | 'info' = 'info'): void {
  arc.notes.push({ day, text, tone });
  if (arc.notes.length > 24) arc.notes.splice(0, arc.notes.length - 24);
}

function revealTrait(c: Campaign, rng: Rng, preferred?: OrgTraitId): OrgTraitId | null {
  const org = c.arc?.org;
  if (!org) return null;
  const hidden = org.traits.filter((t) => !org.knownTraits.includes(t));
  if (!hidden.length) return null;
  const pick = preferred && hidden.includes(preferred) ? preferred : rng.pick(hidden);
  org.knownTraits.push(pick);
  addCaseNote(c.arc!, c.day, `Pattern confirmed: the organisation uses ${ORG_TRAITS[pick].name} (${ORG_TRAITS[pick].short.toLowerCase()}).`, 'info');
  return pick;
}

/** How many wings must be broken before the Mastermind can be traced. */
export function wingsNeededForCore(org: Organization): number {
  return Math.max(2, org.wings.length - 1);
}

export function brokenWingCount(org: Organization): number {
  return org.wings.filter((w) => w.status === 'broken').length;
}

/** Check if an active wing still exists as a live Faction; if all its superhumans vanished, mark broken. */
function syncWings(c: Campaign): void {
  const arc = c.arc;
  if (!arc || arc.phase !== 'active') return;
  for (const w of arc.org.wings) {
    if (w.status === 'broken') continue;
    const f = factionById(c, w.factionId);
    if (!f || factionMembers(c, f).length === 0) {
      w.status = 'broken';
      w.exposure = 2;
      w.brokenDay = c.day;
    }
  }
}

// ------------------------------------------------------------------ arc creation

function pickTraits(rng: Rng, count: number, avoid: OrgTraitId[]): OrgTraitId[] {
  const pool = ALL_TRAITS.map((t) => [t, avoid.includes(t) ? 1 : 4] as [OrgTraitId, number]);
  const chosen: OrgTraitId[] = [];
  while (chosen.length < count && pool.length) {
    const pick = rng.weighted(pool);
    chosen.push(pick);
    const idx = pool.findIndex(([id]) => id === pick);
    if (idx >= 0) pool.splice(idx, 1);
  }
  return chosen;
}

function createOrgForArc(
  c: Campaign,
  rng: Rng,
  index: number,
  band: EraBand,
  avoidTraits: OrgTraitId[],
  shiftNote?: string,
  successorId?: string,
): Organization {
  const taken = new Set<string>(c.arc?.archive.map((a) => a.orgName) ?? []);
  if (c.arc) taken.add(c.arc.org.name);
  const name = orgName(rng, taken);
  const traits = pickTraits(rng, band.traits, avoidTraits);
  const signatureGear = traits.includes('arms') ? rng.pick(ARMS_GEAR_POOL) : undefined;

  const hq = landPoint(c.worldSeed, rng, 28_000);
  // Mastermind: either a surviving successor (scaled/existing) or a brand new distant villain.
  let mastermind = successorId ? villainById(c, successorId) : undefined;
  if (!mastermind || inCustody(mastermind) || heroTier(mastermind.hero) < band.mastermindTier - 1) {
    mastermind = spawnVillain(c, rng, band.mastermindTier, hq);
  } else {
    mastermind.factionId = undefined;
    mastermind.x = hq.x;
    mastermind.y = hq.y;
  }
  mastermind.notoriety = Math.max(mastermind.notoriety, 2);

  // Inner circle: 1–2 elite lieutenants protecting HQ.
  const innerCount = index >= 4 ? 2 : rng.chance(0.5) ? 2 : 1;
  const innerCircleIds: string[] = [];
  for (let i = 0; i < innerCount; i++) {
    const guard = spawnVillain(c, rng, Math.max(band.minTier, band.mastermindTier - 1), hq);
    innerCircleIds.push(guard.hero.id);
  }

  // Autonomous wings: built as ordinary Factions in the city.
  const flavours = rng.shuffle([...WING_FLAVOURS]);
  const wings: WingRecord[] = [];
  for (let i = 0; i < band.wings; i++) {
    // Prefer adopting an existing high-enough independent faction on later arcs, or spawn a fresh one.
    let f: Faction | undefined;
    if (index > 1 && i === 0) {
      const candidates = c.factions.filter((fac) => {
        if (wings.some((w) => w.factionId === fac.id)) return false;
        const boss = villainById(c, fac.leaderId);
        return boss && !inCustody(boss) && heroTier(boss.hero) >= band.minTier - 1;
      });
      if (candidates.length && rng.chance(0.6)) f = rng.pick(candidates);
    }
    if (!f) {
      const at = turfSpot(c, rng);
      const bossTier = i === 0 ? band.bossTier : Math.min(band.bossTier, band.maxTier + (rng.chance(0.45) ? 1 : 0));
      const boss = spawnVillain(c, rng, bossTier, at);
      boss.notoriety = rng.int(2, 4);
      f = foundFaction(c, rng, boss, at);
      f.goons = rng.int(4, 7);
      const memberCount = rng.int(1, 2);
      for (let k = 0; k < memberCount; k++) {
        spawnVillain(c, rng, rng.int(band.minTier, band.maxTier), at, f.id);
      }
    } else {
      // Ensure adopted wing has a boss up to the arc's band.
      const boss = villainById(c, f.leaderId);
      if (boss && heroTier(boss.hero) < band.maxTier) {
        const heavy = spawnVillain(c, rng, band.bossTier, f, f.id);
        f.leaderId = heavy.hero.id;
      }
    }
    wings.push({
      factionId: f.id,
      flavour: flavours[i % flavours.length],
      status: 'hidden',
      exposure: 0,
    });
  }

  return {
    id: `org${c.nonce++}`,
    name,
    traits,
    signatureGear,
    mastermindId: mastermind.hero.id,
    innerCircleIds,
    hq,
    wings,
    knownTraits: [],
    orgNameKnown: false,
    mastermindKnown: false,
    hqRevealed: false,
    heat: 0,
    clearedFactions: [],
    clearedVillains: [],
    contractorIds: [],
    shiftNote,
  };
}

/** Seed Arc 1 for a fresh (or upgraded) campaign. */
export function initArc(c: Campaign, rng: Rng): ArcState {
  const band = eraBand(1);
  const org = createOrgForArc(c, rng, 1, band, []);
  const arc: ArcState = {
    index: 1,
    band,
    phase: 'active',
    startedDay: c.day,
    org,
    leads: [],
    notes: [],
    archive: [],
    endgameWon: false,
  };
  c.arc = arc;
  return arc;
}

// ------------------------------------------------------------------ arc-guided tier bands

/** Threat tier for a new normal city job: guided by the arc's band, with lower-tier street jobs still present. */
export function arcThreatTier(c: Campaign, rng: Rng): number {
  const band = c.arc?.band ?? eraBand(1);
  // Keep lesser foes alive so a smaller outfit can always fight and rebuild.
  if (band.minTier > 3 && rng.chance(0.22)) {
    return rng.int(3, Math.max(3, band.minTier - 1));
  }
  if (rng.chance(0.1)) {
    return Math.min(10, band.bossTier);
  }
  const low = Math.max(2, band.minTier - 1);
  return rng.weighted([
    [low, 2],
    [band.minTier, 4],
    [band.maxTier, 4],
    [Math.min(10, band.maxTier + 1), 1],
  ]);
}

/** Recruit tier for a newly spotted superhuman: guided by the arc's band, plus affordable low-tier street rookies. */
export function arcRecruitTier(c: Campaign, rng: Rng): number {
  const band = c.arc?.band ?? eraBand(1);
  if (band.minTier > 3 && rng.chance(0.28)) {
    return rng.int(2, Math.max(3, band.minTier - 1));
  }
  return Math.max(1, Math.min(10, rng.weighted([
    [Math.max(1, band.minTier - 1), 2],
    [band.minTier, 4],
    [band.maxTier, 4],
    [Math.min(10, band.maxTier + 1), 1],
  ])));
}

// ------------------------------------------------------------------ lead creation

const LEAD_TITLES: Record<string, string[]> = {
  arms: ['Unmarked weapons batch', 'Serial-stripped gear crate', 'Quartermaster requisition slip'],
  cutouts: ['Coded dead-drop note', 'Burner phone call log', 'Cutout courier manifest'],
  pipeline: ['Bribed guard transfer sheet', 'Off-the-books bail ledger', 'Breakout route map'],
  contractors: ['Anonymous escrow payout', 'Hired-gun briefing packet', 'Intermediary contract stub'],
  pockets: ['Shell-company payroll', 'Laundered cash ledger', 'Private security invoice'],
  coercive: ['Tribute demand letter', 'Territory ultimatum note', 'Coerced crew ledger'],
  'low-profile': ['Scrubbed surveillance tape', 'Encrypted radio burst', 'Ghost-frequency log'],
  zealous: ['Coded internal directive', 'Cadre muster sheet', 'Cell oath ledger'],
  generic: ['Coded shipping manifest', 'Encrypted burner phone', 'Suspicious broker ledger', 'Intercepted courier chatter', 'Stash-house keycard'],
};

function leadExpiryDays(org: Organization, rng: Rng): number {
  const base = rng.int(5, 8);
  const heatPenalty = org.heat >= 50 ? 2 : org.heat >= 25 ? 1 : 0;
  const opsecPenalty = hasTrait(org, 'low-profile') ? 1 : 0;
  return Math.max(3, base - heatPenalty - opsecPenalty);
}

function makeLead(
  c: Campaign,
  rng: Rng,
  opts: {
    kind: LeadKind;
    title: string;
    detail: string;
    sourceFactionId?: string;
    sourceVillainId?: string;
    targetFactionId?: string;
    targetVillainId?: string;
    workRequired?: number;
  },
): Lead {
  const org = c.arc!.org;
  const lead: Lead = {
    id: `l${c.nonce++}`,
    title: opts.title,
    detail: opts.detail,
    sourceFactionId: opts.sourceFactionId,
    sourceVillainId: opts.sourceVillainId,
    createdDay: c.day,
    expiresDay: c.day + leadExpiryDays(org, rng),
    workRequired: opts.workRequired ?? rng.int(6, 9),
    workDone: 0,
    kind: opts.kind,
    targetFactionId: opts.targetFactionId,
    targetVillainId: opts.targetVillainId,
  };
  c.arc!.leads.push(lead);
  return lead;
}

function activeLeads(arc: ArcState): Lead[] {
  return arc.leads.filter((l) => !l.resolved);
}

/** Pick what kind of lead a fight or tip produces, keeping the arc moving while allowing twists & false positives. */
export function maybeDropLeadFromBattle(
  c: Campaign,
  rng: Rng,
  s: ThreatSighting,
  won: boolean,
  captured: Villain[],
): Lead | null {
  const arc = c.arc;
  if (!arc || arc.phase !== 'active' || !won) return null;
  syncWings(c);
  const org = arc.org;
  const open = activeLeads(arc);
  if (open.length >= 4) return null;

  const wing = wingForFaction(c, s.factionId);
  const faction = factionById(c, s.factionId);
  const capturedBoss = captured.find((v) => isLeader(c, v));
  const broken = brokenWingCount(org);
  const needCore = wingsNeededForCore(org);
  const coreReady = broken >= needCore;

  // 1. Finishing a distinguished mission has clear, rewarding follow-ups.
  if (s.missionKind === 'hq') return null; // Handled by completeOrgArc
  if (s.missionKind === 'stronghold' && wing) {
    // Breaking a wing drops a hot trail toward the next wing or the Mastermind!
    if (coreReady && !org.hqRevealed && !open.some((l) => l.kind === 'mastermind-trace')) {
      return makeLead(c, rng, {
        kind: 'mastermind-trace',
        title: 'Encrypted upstream routing',
        detail: `Pulled from ${faction?.name ?? 'the wing'}'s stronghold — points above the local bosses.`,
        sourceFactionId: wing.factionId,
        workRequired: 9,
      });
    }
    const nextWing = org.wings.find((w) => w.status !== 'broken' && w.factionId !== wing.factionId);
    if (nextWing && !open.some((l) => l.targetFactionId === nextWing.factionId)) {
      const title = rng.pick(LEAD_TITLES[rng.pick(org.traits)] ?? LEAD_TITLES.generic);
      return makeLead(c, rng, {
        kind: nextWing.status === 'exposed' ? 'stronghold' : 'wing-clue',
        title,
        detail: `Cross-referenced contacts recovered from ${faction?.name ?? 'the broken wing'}'s stronghold.`,
        sourceFactionId: wing.factionId,
        targetFactionId: nextWing.factionId,
        workRequired: 7,
      });
    }
    return null;
  }

  if (s.missionKind === 'ambush') {
    // Surviving a planted ambush yields a real lead on whoever set it!
    const targetWing = org.wings.find((w) => w.status !== 'broken');
    const kind: LeadKind = coreReady && !org.hqRevealed
      ? 'mastermind-trace'
      : targetWing?.status === 'exposed'
        ? 'stronghold'
        : 'wing-clue';
    return makeLead(c, rng, {
      kind,
      title: 'Ambush handler comms',
      detail: `Recovered off the hit squad in ${placeName(s.x, s.y, c.worldSeed)}.`,
      sourceFactionId: s.factionId,
      targetFactionId: targetWing?.factionId,
      workRequired: 6,
    });
  }

  if (s.missionKind === 'lead' && wing && wing.status === 'exposed' && !wing.strongholdId) {
    if (!open.some((l) => l.kind === 'stronghold' && l.targetFactionId === wing.factionId)) {
      return makeLead(c, rng, {
        kind: 'stronghold',
        title: `${faction?.name ?? 'Wing'} safehouse trail`,
        detail: `Recovered from the intercept in ${placeName(s.x, s.y, c.worldSeed)}.`,
        sourceFactionId: wing.factionId,
        targetFactionId: wing.factionId,
        workRequired: 7,
      });
    }
  }

  if (s.missionKind === 'false-positive') return null;

  // 2. Normal street crime pulled by a hidden or active wing!
  if (wing && wing.status !== 'broken') {
    const chance = capturedBoss ? 0.95 : captured.length ? 0.65 : 0.35;
    if (!rng.chance(chance)) return null;
    const trait = rng.pick(org.traits);
    const title = capturedBoss ? `Encrypted burner from ${capturedBoss.hero.name}` : rng.pick(LEAD_TITLES[trait] ?? LEAD_TITLES.generic);

    // Occasional twist: a lead from one wing unexpectedly links to ANOTHER unexposed wing (or is a planted trap at high heat).
    const otherHidden = org.wings.find((w) => w.factionId !== wing.factionId && w.status === 'hidden');
    if (org.heat >= 30 && rng.chance(hasTrait(org, 'cutouts') ? 0.25 : 0.14)) {
      return makeLead(c, rng, {
        kind: 'ambush',
        title: rng.pick(LEAD_TITLES.cutouts),
        detail: `Left behind by ${faction?.name ?? 'the crew'} in ${placeName(s.x, s.y, c.worldSeed)} — almost too easy to find.`,
        sourceFactionId: wing.factionId,
        targetFactionId: wing.factionId,
        workRequired: 6,
      });
    }
    if (otherHidden && rng.chance(0.2)) {
      return makeLead(c, rng, {
        kind: 'twist-link',
        title: 'Cross-town drop coordinates',
        detail: `Found on ${faction?.name ?? 'the crew'} in ${placeName(s.x, s.y, c.worldSeed)} — points somewhere unexpected.`,
        sourceFactionId: wing.factionId,
        targetFactionId: otherHidden.factionId,
        workRequired: 7,
      });
    }

    const kind: LeadKind = wing.status === 'exposed'
      ? (wing.strongholdId ? 'wing-clue' : 'stronghold')
      : 'wing-clue';
    if (kind === 'stronghold' && open.some((l) => l.kind === 'stronghold' && l.targetFactionId === wing.factionId)) return null;
    return makeLead(c, rng, {
      kind,
      title,
      detail: `Recovered after stopping ${s.threat.name} in ${placeName(s.x, s.y, c.worldSeed)}.`,
      sourceFactionId: wing.factionId,
      sourceVillainId: captured[0]?.hero.id,
      targetFactionId: wing.factionId,
      workRequired: capturedBoss ? 5 : 7,
    });
  }

  // 3. Normal street crime pulled by an independent gang or solo rogue:
  //    can drop a Contractors twist, a Mastermind trace if ready, or a False Positive!
  const soloSuperhumans = captured.filter((v) => !v.factionId);
  if (hasTrait(org, 'contractors') && soloSuperhumans.length && rng.chance(0.45)) {
    const targetWing = org.wings.find((w) => w.status !== 'broken');
    const contractor = soloSuperhumans[0];
    if (!org.contractorIds.includes(contractor.hero.id)) org.contractorIds.push(contractor.hero.id);
    return makeLead(c, rng, {
      kind: 'twist-link',
      title: rng.pick(LEAD_TITLES.contractors),
      detail: `${contractor.hero.name} wasn't working alone — someone paid them for the job in ${placeName(s.x, s.y, c.worldSeed)}.`,
      sourceVillainId: contractor.hero.id,
      targetFactionId: targetWing?.factionId,
      targetVillainId: contractor.hero.id,
      workRequired: 6,
    });
  }

  if (faction && !org.clearedFactions.includes(faction.id) && rng.chance(0.28)) {
    // False positive: looks suspicious, will clear this gang as independent when investigated!
    return makeLead(c, rng, {
      kind: 'false-positive',
      title: 'Suspicious fence contact',
      detail: `${faction.name} was spotted moving unusual hardware in ${placeName(s.x, s.y, c.worldSeed)}.`,
      sourceFactionId: faction.id,
      targetFactionId: faction.id,
      workRequired: 6,
    });
  }

  // Keep the arc gently moving if player has zero open leads and has been fighting independents.
  if (open.length === 0 && rng.chance(0.35)) {
    if (coreReady && !org.hqRevealed && !org.hqSightingId) {
      return makeLead(c, rng, {
        kind: 'mastermind-trace',
        title: 'Chatter about the top brass',
        detail: `Word on the street after the fight in ${placeName(s.x, s.y, c.worldSeed)} — the people behind the wings are relocating.`,
        sourceFactionId: s.factionId,
        workRequired: 8,
      });
    }
    const targetWing = org.wings.find((w) => w.status !== 'broken');
    if (targetWing) {
      return makeLead(c, rng, {
        kind: targetWing.status === 'exposed' ? 'stronghold' : 'wing-clue',
        title: rng.pick(LEAD_TITLES.generic),
        detail: `Picked up from street talk after stopping ${s.threat.name}.`,
        sourceFactionId: s.factionId,
        targetFactionId: targetWing.factionId,
        workRequired: 7,
      });
    }
  }

  return null;
}

// ------------------------------------------------------------------ distinguished missions

function attachSignatureGear(rng: Rng, members: Hero[], gearName: string): void {
  const kind = GEAR.find((g) => g.name === gearName);
  if (!kind) return;
  for (const m of members) {
    if (m.powers.some((p) => p.gear === gearName)) continue;
    if (m.mook || rng.chance(0.5)) {
      m.powers.push(makeGear(rng, gearName));
    }
  }
}

function addOrgPros(rng: Rng, members: Hero[], count: number): void {
  for (let i = 0; i < count; i++) {
    const h = generateHuman(rng);
    for (const g of h.kit) h.hero.powers.push(g);
    members.push(h.hero);
  }
}

function makeDistinguishedSighting(
  c: Campaign,
  rng: Rng,
  opts: {
    name: string;
    desc: string;
    members: Hero[];
    at: Spot;
    factionId?: string;
    missionKind: NonNullable<ThreatSighting['missionKind']>;
    missionLabel: string;
    intelNote?: string;
    leadId?: string;
    tier: number;
    rewardMult?: number;
    expiresDays?: number;
    act?: string;
  },
): ThreatSighting {
  const { crime, at, civilians } = planCrime(c.worldSeed, rng, opts.at, opts.act);
  const reward = Math.round(threatReward(rng, opts.tier, 3) * (opts.rewardMult ?? 1.25));
  const threat: Threat = {
    name: opts.name,
    tier: opts.tier,
    members: opts.members,
    reward,
    desc: `${opts.desc} (${placeName(at.x, at.y, c.worldSeed)}${civilianNote(crime, civilians)}).`,
  };
  const s: ThreatSighting = {
    id: `s${c.nonce++}`,
    kind: 'threat',
    x: at.x,
    y: at.y,
    threat,
    expires: c.day + (opts.expiresDays ?? 5),
    found: true, // Player tracked this down themselves!
    factionId: opts.factionId,
    crime: crime.text,
    act: crime.id,
    civilians,
    missionKind: opts.missionKind,
    missionLabel: opts.missionLabel,
    intelNote: opts.intelNote,
    leadId: opts.leadId,
  };
  c.sightings.push(s);
  return s;
}

/** Resolve a completed lead into a distinguished mission (or Thinker insight) and graph updates. */
function resolveLead(c: Campaign, rng: Rng, lead: Lead, analyst: Hero): void {
  const arc = c.arc!;
  const org = arc.org;
  const band = arc.band;
  const tr = heroThinkerRating(analyst);
  lead.resolved = true;
  lead.assignedHeroId = undefined;

  const busy = onJob(c);
  const readyMembers = (f: Faction) =>
    factionMembers(c, f).filter((v) => !inCustody(v) && !laidUp(v.hero, c.day) && !busy.has(v.hero.id));

  if (lead.kind === 'false-positive') {
    const f = factionById(c, lead.targetFactionId);
    if (f && !org.clearedFactions.includes(f.id)) org.clearedFactions.push(f.id);
    // High Thinker can catch the dead end cleanly OR still locate the independent stash for optional raid.
    if (tr >= band.minTier) {
      lead.outcomeNote = `${analyst.name} followed "${lead.title}" to ${f?.name ?? 'a local crew'} — dead end, just fenced hardware.`;
      addCaseNote(arc, c.day, lead.outcomeNote, 'info');
      news(c, `${analyst.name} traced "${lead.title}" to a dead end.`, 'info', f);
      return;
    }
    const members: Hero[] = [];
    if (f) {
      const crew = readyMembers(f).slice(0, 2);
      for (const v of crew) members.push(v.hero);
    }
    const tier = members.length ? Math.max(...members.map(heroTier)) : band.minTier;
    for (let i = 0; i < 3; i++) members.push(generateMook(rng, Math.min(3, tier)));
    const at = f ? landPoint(c.worldSeed, rng, turfRadius(c, f), f.x, f.y) : landPoint(c.worldSeed, rng, 18_000);
    makeDistinguishedSighting(c, rng, {
      name: f ? `${f.name} stash` : 'Suspected fence drop',
      desc: `Tracked from "${lead.title}". Looks like an independent operation, not the larger network`,
      members,
      at,
      factionId: f?.id,
      missionKind: 'false-positive',
      missionLabel: 'Traced Stash',
      intelNote: `${analyst.name} traced the hardware here — likely an unrelated crew, but hitting it will confirm.`,
      leadId: lead.id,
      tier,
      rewardMult: 1.1,
      act: 'workshop',
    });
    lead.outcomeNote = `${analyst.name} tracked "${lead.title}" to ${f?.name ?? 'a local stash'}.`;
    addCaseNote(arc, c.day, lead.outcomeNote, 'info');
    return;
  }

  if (lead.kind === 'ambush') {
    const f = factionById(c, lead.targetFactionId);
    const tier = Math.min(10, band.maxTier + (org.heat >= 60 ? 1 : 0));
    const members: Hero[] = [];
    // Either a hired Contractor or tough operatives from the wing.
    const freeLoners = c.villains.filter((v) => !v.factionId && !isDistantVillain(c, v.hero.id) && !inCustody(v) && !laidUp(v.hero, c.day) && !busy.has(v.hero.id));
    if (hasTrait(org, 'contractors') && freeLoners.length) {
      const hit = rng.pick(freeLoners);
      members.push(hit.hero);
      if (!org.contractorIds.includes(hit.hero.id)) org.contractorIds.push(hit.hero.id);
    } else if (f) {
      const crew = readyMembers(f).slice(0, 2);
      for (const v of crew) members.push(v.hero);
    }
    if (!members.length) members.push(spawnVillain(c, rng, tier, landPoint(c.worldSeed, rng, 18_000)).hero);
    if (hasTrait(org, 'pockets')) addOrgPros(rng, members, 2);
    else for (let i = 0; i < 3; i++) members.push(generateMook(rng, Math.min(3, tier)));
    if (org.signatureGear) attachSignatureGear(rng, members, org.signatureGear);
    const spottedTrap = tr >= band.minTier + 1;
    const at = f ? landPoint(c.worldSeed, rng, 6_000, f.x, f.y) : landPoint(c.worldSeed, rng, 18_000);
    makeDistinguishedSighting(c, rng, {
      name: spottedTrap ? 'Planted ambush' : 'Clandestine courier drop',
      desc: spottedTrap
        ? `${analyst.name} spotted the trap behind "${lead.title}" — a hit squad is waiting`
        : `Tracked from "${lead.title}" — a quiet handover with suspiciously heavy security`,
      members,
      at,
      factionId: f?.id,
      missionKind: 'ambush',
      missionLabel: spottedTrap ? 'Trap Detected' : 'Traced Lead',
      intelNote: spottedTrap
        ? `${analyst.name} flagged this as a staged ambush — taking them down will expose their handler.`
        : `${analyst.name} traced a meet from "${lead.title}".`,
      leadId: lead.id,
      tier: Math.max(tier, ...members.map(heroTier)),
      rewardMult: 1.4,
      act: 'docks',
    });
    lead.outcomeNote = spottedTrap
      ? `${analyst.name} saw through a planted trail ("${lead.title}") — counter-ambush marked on the map.`
      : `${analyst.name} traced "${lead.title}" to a clandestine drop.`;
    addCaseNote(arc, c.day, lead.outcomeNote, spottedTrap ? 'warn' : 'info');
    news(c, lead.outcomeNote, spottedTrap ? 'warn' === 'warn' ? 'bad' : 'info' : 'info', at);
    return;
  }

  if (lead.kind === 'mastermind-trace') {
    org.mastermindKnown = true;
    org.orgNameKnown = true;
    org.hqRevealed = true;
    const mastermind = villainById(c, org.mastermindId)!;
    const members: Hero[] = [mastermind.hero];
    for (const id of org.innerCircleIds) {
      const g = villainById(c, id);
      if (g && !inCustody(g)) members.push(g.hero);
    }
    // Any unbroken wing whose boss is free sends them as backup!
    const backupNames: string[] = [];
    for (const w of org.wings) {
      if (w.status === 'broken') continue;
      const f = factionById(c, w.factionId);
      const boss = f ? villainById(c, f.leaderId) : undefined;
      if (boss && !inCustody(boss) && !busy.has(boss.hero.id)) {
        members.push(boss.hero);
        backupNames.push(boss.hero.name);
      }
    }
    if (hasTrait(org, 'pockets')) addOrgPros(rng, members, 2);
    else if (members.length < 4) for (let i = 0; i < 2; i++) members.push(generateMook(rng, 3));
    if (org.signatureGear) attachSignatureGear(rng, members, org.signatureGear);
    const tier = Math.max(band.mastermindTier, ...members.map(heroTier));
    const s = makeDistinguishedSighting(c, rng, {
      name: `${org.name} HQ — ${mastermind.hero.name}`,
      desc: `The hidden leadership behind the wings${backupNames.length ? `, reinforced by ${backupNames.join(', ')}` : ''}`,
      members,
      at: org.hq,
      missionKind: 'hq',
      missionLabel: 'Org HQ',
      intelNote: `${analyst.name} pinned down ${mastermind.hero.name}'s command centre.${backupNames.length ? ` Unbroken wings are backing them up.` : ' All local wings are broken — they stand alone.'}`,
      leadId: lead.id,
      tier,
      rewardMult: 2.2,
      expiresDays: 9,
      act: 'councillor',
    });
    org.hqSightingId = s.id;
    // Pre-reveal some powers if analysed by a strong Thinker.
    if (tr >= band.minTier) {
      for (const m of members) {
        const v = villainById(c, m.id);
        if (v && m.powers.length && !v.known.includes(m.powers[0].id)) v.known.push(m.powers[0].id);
      }
    }
    lead.outcomeNote = `${analyst.name} unmasked ${org.name} — led from the shadows by ${mastermind.hero.name}. HQ marked on the map!`;
    addCaseNote(arc, c.day, lead.outcomeNote, 'good');
    news(c, `Investigation breakthrough: ${org.name} HQ located in ${placeName(s.x, s.y, c.worldSeed)}.`, 'good', s);
    return;
  }

  // wing-clue, twist-link, or stronghold
  const targetWing =
    org.wings.find((w) => w.factionId === lead.targetFactionId && w.status !== 'broken') ??
    org.wings.find((w) => w.status !== 'broken');
  if (!targetWing) return;
  const f = factionById(c, targetWing.factionId);
  if (!f) return;

  // If this was a cleared faction (e.g. later coerced), remove from cleared list!
  org.clearedFactions = org.clearedFactions.filter((id) => id !== f.id);

  if (lead.kind === 'twist-link') {
    targetWing.exposure = Math.max(targetWing.exposure, 1);
    if (targetWing.status === 'hidden') targetWing.status = 'suspected';
    revealTrait(c, rng);
    const crew = readyMembers(f).slice(0, 2);
    const members = crew.map((v) => v.hero);
    if (!members.length) members.push(spawnVillain(c, rng, band.minTier, f, f.id).hero);
    for (let i = 0; i < 2; i++) members.push(generateMook(rng, Math.min(3, band.minTier)));
    if (org.signatureGear) attachSignatureGear(rng, members, org.signatureGear);
    const at = landPoint(c.worldSeed, rng, turfRadius(c, f), f.x, f.y);
    makeDistinguishedSighting(c, rng, {
      name: `${f.name} cutout meet`,
      desc: `Unexpected link from "${lead.title}" — ${f.name} is tied into the same network`,
      members,
      at,
      factionId: f.id,
      missionKind: 'lead',
      missionLabel: 'Twist Link',
      intelNote: `${analyst.name} followed the trail across town straight to ${f.name} (${targetWing.flavour}).`,
      leadId: lead.id,
      tier: Math.max(band.minTier, ...members.map(heroTier)),
      rewardMult: 1.3,
      act: 'docks',
    });
    lead.outcomeNote = `Twist: ${analyst.name} traced "${lead.title}" to an unexpected branch — ${f.name}!`;
    addCaseNote(arc, c.day, lead.outcomeNote, 'good');
    news(c, lead.outcomeNote, 'info', at);
    return;
  }

  if (lead.kind === 'stronghold' || targetWing.status === 'exposed') {
    targetWing.exposure = 2;
    targetWing.status = 'exposed';
    const boss = villainById(c, f.leaderId);
    const members: Hero[] = [];
    if (boss && !inCustody(boss) && !busy.has(boss.hero.id)) members.push(boss.hero);
    for (const v of readyMembers(f)) {
      if (members.length >= 3) break;
      if (!members.includes(v.hero)) members.push(v.hero);
    }
    if (!members.length) members.push(spawnVillain(c, rng, band.bossTier, f, f.id).hero);
    if (hasTrait(org, 'pockets')) addOrgPros(rng, members, 2);
    else for (let i = 0; i < 3; i++) members.push(generateMook(rng, Math.min(3, band.maxTier)));
    if (org.signatureGear) attachSignatureGear(rng, members, org.signatureGear);
    const tier = Math.max(band.maxTier, ...members.map(heroTier));
    const s = makeDistinguishedSighting(c, rng, {
      name: `${f.name} Stronghold`,
      desc: `Wing base of operations (${targetWing.flavour}). Taking it down will break this branch`,
      members,
      at: f,
      factionId: f.id,
      missionKind: 'stronghold',
      missionLabel: 'Wing Stronghold',
      intelNote: `${analyst.name} pinpointed ${f.name}'s headquarters. Raid it to break this wing.`,
      leadId: lead.id,
      tier,
      rewardMult: 1.6,
      expiresDays: 7,
      act: 'workshop',
    });
    targetWing.strongholdId = s.id;
    lead.outcomeNote = `${analyst.name} located ${f.name}'s stronghold in ${placeName(s.x, s.y, c.worldSeed)}.`;
    addCaseNote(arc, c.day, lead.outcomeNote, 'good');
    news(c, lead.outcomeNote, 'good', s);
    return;
  }

  // wing-clue: raises exposure and spawns an intercept mission.
  targetWing.exposure = Math.min(2, targetWing.exposure + 1);
  targetWing.status = targetWing.exposure >= 2 ? 'exposed' : 'suspected';
  const crew = readyMembers(f).slice(0, 2);
  const members = crew.map((v) => v.hero);
  if (!members.length) members.push(spawnVillain(c, rng, band.minTier, f, f.id).hero);
  for (let i = 0; i < 2; i++) members.push(generateMook(rng, Math.min(3, band.minTier)));
  if (org.signatureGear) attachSignatureGear(rng, members, org.signatureGear);
  const at = landPoint(c.worldSeed, rng, turfRadius(c, f), f.x, f.y);
  makeDistinguishedSighting(c, rng, {
    name: `${f.name} — traced operation`,
    desc: `Tracked from "${lead.title}". Hitting this job will expose ${f.name}'s upstream ties`,
    members,
    at,
    factionId: f.id,
    missionKind: 'lead',
    missionLabel: 'Traced Lead',
    intelNote: `${analyst.name} linked "${lead.title}" to ${f.name} (${targetWing.flavour}).`,
    leadId: lead.id,
    tier: Math.max(band.minTier, ...members.map(heroTier)),
    rewardMult: 1.25,
    act: 'armoured-car',
  });
  lead.outcomeNote = `${analyst.name} traced "${lead.title}" to a ${f.name} operation.`;
  addCaseNote(arc, c.day, lead.outcomeNote, 'good');
  news(c, lead.outcomeNote, 'info', at);
}

// ------------------------------------------------------------------ battle outcomes for distinguished missions

export interface ArcBattleResult {
  leadDropped: Lead | null;
  wingBroken?: string;
  orgDefeated?: { name: string; mastermind: string; endgame: boolean };
  note?: string;
}

export function onBattleResolved(
  c: Campaign,
  rng: Rng,
  s: ThreatSighting,
  won: boolean,
  captured: Villain[],
): ArcBattleResult {
  const arc = c.arc;
  const out: ArcBattleResult = { leadDropped: null };
  if (!arc || arc.phase !== 'active') return out;
  const org = arc.org;
  const wing = wingForFaction(c, s.factionId);
  const f = factionById(c, s.factionId);

  if (!won) {
    // Retreating/losing on an org op still raises heat slightly.
    if (s.missionKind && s.missionKind !== 'false-positive') org.heat = Math.min(100, org.heat + 8);
    return out;
  }

  if (s.missionKind === 'hq') {
    // Mastermind defeated! Archive this arc and trigger the Power Vacuum!
    const mastermind = villainById(c, org.mastermindId);
    const mName = mastermind?.hero.name ?? 'the Mastermind';
    const isEndgame = arc.band.era === 'endgame';
    arc.archive.push({
      index: arc.index,
      era: arc.band.era,
      eraLabel: arc.band.label,
      orgName: org.name,
      mastermindName: mName,
      traits: [...org.traits],
      wings: org.wings.map((w) => ({
        name: factionById(c, w.factionId)?.name ?? 'Dissolved crew',
        flavour: w.flavour,
        broken: w.status === 'broken',
      })),
      startedDay: arc.startedDay,
      endedDay: c.day,
      shiftNote: org.shiftNote,
    });
    if (isEndgame && !arc.endgameWon) {
      arc.endgameWon = true;
      arc.endgamePending = true;
    }

    // Enter power vacuum: surviving wings scatter/go independent, pick next shift type.
    const survivingBosses = org.wings
      .filter((w) => w.status !== 'broken')
      .map((w) => {
        const fac = factionById(c, w.factionId);
        return fac ? villainById(c, fac.leaderId) : undefined;
      })
      .filter((v): v is Villain => !!v && !inCustody(v));

    arc.phase = 'vacuum';
    arc.vacuumUntil = c.day + rng.int(3, 5);
    arc.leads = [];
    arc.nextShift = survivingBosses.length && rng.chance(0.45)
      ? 'succession'
      : rng.chance(0.55) ? 'takeover' : 'sleeper';
    arc.successorId = survivingBosses.length ? rng.pick(survivingBosses).hero.id : undefined;

    const msg = `${org.name} has fallen! ${mName} is in custody — the city's underworld is thrown into a power vacuum.`;
    addCaseNote(arc, c.day, msg, 'good');
    news(c, msg, 'good', s);
    out.orgDefeated = { name: org.name, mastermind: mName, endgame: isEndgame };
    out.note = msg;
    return out;
  }

  if (s.missionKind === 'stronghold' && wing) {
    wing.status = 'broken';
    wing.exposure = 2;
    wing.brokenDay = c.day;
    wing.strongholdId = undefined;
    org.heat = Math.min(100, org.heat + 28);
    if (brokenWingCount(org) >= 1) org.orgNameKnown = true;
    revealTrait(c, rng);
    if (f) f.goons = Math.max(0, f.goons - 4);
    const msg = `${f?.name ?? 'The wing'}'s stronghold is broken!${org.orgNameKnown ? ` Documents link them directly to ${org.name}.` : ''}`;
    addCaseNote(arc, c.day, msg, 'good');
    news(c, msg, 'good', s);
    out.wingBroken = f?.name ?? 'Wing';
    out.note = msg;
    out.leadDropped = maybeDropLeadFromBattle(c, rng, s, won, captured);
    return out;
  }

  if (s.missionKind === 'lead' && wing) {
    wing.exposure = 2;
    wing.status = 'exposed';
    org.heat = Math.min(100, org.heat + 15);
    if (org.wings.filter((w) => w.status === 'exposed' || w.status === 'broken').length >= 2) {
      org.orgNameKnown = true;
    }
    revealTrait(c, rng);
    const msg = `Confirmed: ${f?.name ?? 'the crew'} is an active branch of ${org.orgNameKnown ? org.name : 'the hidden organisation'}.`;
    addCaseNote(arc, c.day, msg, 'good');
    news(c, msg, 'good', s);
    out.note = msg;
    out.leadDropped = maybeDropLeadFromBattle(c, rng, s, won, captured);
    return out;
  }

  if (s.missionKind === 'ambush') {
    org.heat = Math.min(100, org.heat + 12);
    revealTrait(c, rng, hasTrait(org, 'cutouts') ? 'cutouts' : hasTrait(org, 'contractors') ? 'contractors' : undefined);
    const msg = 'You fought your way out of the staged ambush and pulled handler comms off the crew.';
    addCaseNote(arc, c.day, msg, 'good');
    out.note = msg;
    out.leadDropped = maybeDropLeadFromBattle(c, rng, s, won, captured);
    return out;
  }

  if (s.missionKind === 'false-positive') {
    if (f && !org.clearedFactions.includes(f.id)) org.clearedFactions.push(f.id);
    const msg = `${f?.name ?? 'That crew'} was a dead end — no outside backing turned up.`;
    addCaseNote(arc, c.day, msg, 'info');
    out.note = msg;
    return out;
  }

  // Ordinary crime — still checks for lead drops & subtle trait clues.
  if (wing && org.signatureGear && rng.chance(0.45)) revealTrait(c, rng, 'arms');
  out.leadDropped = maybeDropLeadFromBattle(c, rng, s, won, captured);
  if (out.leadDropped) {
    addCaseNote(arc, c.day, `New lead: "${out.leadDropped.title}" (goes cold in ${out.leadDropped.expiresDay - c.day}d).`, 'info');
  }
  return out;
}

// ------------------------------------------------------------------ daily arc simulation

export function tickArc(c: Campaign, rng: Rng): void {
  const arc = c.arc;
  if (!arc) return;

  // Power vacuum transition between arcs.
  if (arc.phase === 'vacuum') {
    if (arc.vacuumUntil !== undefined && c.day >= arc.vacuumUntil) {
      const nextIndex = arc.index + 1;
      const band = eraBand(nextIndex, rng);
      const shiftType = arc.nextShift ?? 'takeover';
      const shiftText =
        shiftType === 'succession'
          ? 'In the chaos following the collapse, a surviving veteran consolidated the fractured crews under a new banner.'
          : shiftType === 'sleeper'
            ? 'With the old kingpin gone, a rival faction they had quietly kept at bay has moved out of the shadows.'
            : 'Word of the power vacuum spread beyond the city — a heavier outside organisation has moved in to claim the turf.';
      const nextOrg = createOrgForArc(c, rng, nextIndex, band, arc.org.traits, shiftText, arc.successorId);
      arc.index = nextIndex;
      arc.band = band;
      arc.phase = 'active';
      arc.startedDay = c.day;
      arc.vacuumUntil = undefined;
      arc.nextShift = undefined;
      arc.successorId = undefined;
      arc.org = nextOrg;
      arc.leads = [];
      arc.notes = [];
      news(c, `Power shift: ${shiftText}`, 'bad');
    }
    return;
  }

  syncWings(c);
  const org = arc.org;

  // 1. Clean up stale stronghold/HQ sighting references if they expired.
  for (const w of org.wings) {
    if (w.strongholdId && !c.sightings.some((s) => s.id === w.strongholdId)) w.strongholdId = undefined;
  }
  if (org.hqSightingId && !c.sightings.some((s) => s.id === org.hqSightingId)) org.hqSightingId = undefined;

  // 2. Progress assigned leads & expire cold unanalysed leads.
  for (const lead of activeLeads(arc)) {
    if (lead.assignedHeroId) {
      const hero = c.roster.find((h) => h.id === lead.assignedHeroId);
      if (!hero || (hero.outUntil ?? 0) > c.day) {
        lead.assignedHeroId = undefined;
      } else {
        lead.workDone += leadWorkPerDay(hero);
        if (lead.workDone >= lead.workRequired) {
          resolveLead(c, rng, lead, hero);
        }
        continue;
      }
    }
    if (c.day > lead.expiresDay) {
      lead.resolved = true;
      lead.outcomeNote = `Went cold before anyone analysed it.`;
      addCaseNote(arc, c.day, `Lead went cold: "${lead.title}".`, 'warn');
    }
  }
  // Keep only active leads + last 6 resolved leads so saves stay lean.
  const open = activeLeads(arc);
  const done = arc.leads.filter((l) => l.resolved).slice(-6);
  arc.leads = [...open, ...done];

  // 3. Organic passive hook: if the player has zero open leads for several days and hasn't found HQ yet,
  //    a subtle street tip/anomaly surfaces so the plot never stalls.
  const daysSinceLast = arc.leads.length ? c.day - Math.max(...arc.leads.map((l) => l.createdDay)) : c.day - arc.startedDay;
  if (open.length === 0 && !org.hqSightingId && daysSinceLast >= 6 && rng.chance(0.35)) {
    const broken = brokenWingCount(org);
    const coreReady = broken >= wingsNeededForCore(org);
    if (coreReady && !org.hqRevealed) {
      const l = makeLead(c, rng, {
        kind: 'mastermind-trace',
        title: 'Intercepted high-level comms',
        detail: 'Quiet chatter across the city — whoever ran the broken wings is covering their tracks.',
        workRequired: 8,
      });
      addCaseNote(arc, c.day, `New lead: "${l.title}" (goes cold in ${l.expiresDay - c.day}d).`, 'info');
    } else {
      const w = org.wings.find((x) => x.status !== 'broken');
      const f = w ? factionById(c, w.factionId) : undefined;
      if (w && f) {
        const trait = rng.pick(org.traits);
        const l = makeLead(c, rng, {
          kind: w.status === 'exposed' && !w.strongholdId ? 'stronghold' : 'wing-clue',
          title: rng.pick(LEAD_TITLES[trait] ?? LEAD_TITLES.generic),
          detail: `Street rumour tying unusual movement in ${placeName(f.x, f.y, c.worldSeed)} to ${f.name}.`,
          sourceFactionId: f.id,
          targetFactionId: f.id,
          workRequired: 7,
        });
        addCaseNote(arc, c.day, `New lead: "${l.title}" (goes cold in ${l.expiresDay - c.day}d).`, 'info');
      }
    }
  }

  // 4. Org trait passive effects on wings (subtle, organic!).
  if (hasTrait(org, 'pockets')) {
    for (const w of org.wings) {
      if (w.status === 'broken') continue;
      const f = factionById(c, w.factionId);
      if (f && f.goons < 10 && rng.chance(0.45)) f.goons++;
    }
  }

  // 5. Reactive Mastermind Pushback based on Heat!
  if (org.heat >= 20 && rng.chance(0.06 + org.heat * 0.002)) {
    mastermindPushback(c, rng);
  }
}

function mastermindPushback(c: Campaign, rng: Rng): void {
  const arc = c.arc!;
  const org = arc.org;
  const band = arc.band;
  const busy = onJob(c);

  // Prison Pipeline: coordinate a breakout for a jailed wing superhuman!
  if (hasTrait(org, 'pipeline')) {
    const jailed = org.wings
      .flatMap((w) => {
        const f = factionById(c, w.factionId);
        return f ? factionMembers(c, f).filter(inCustody) : [];
      });
    if (jailed.length) {
      const v = rng.pick(jailed);
      v.jailedUntil = undefined;
      const f = factionById(c, v.factionId);
      const msg = `Coordinated breakout: ${v.hero.name} was sprung from custody${f ? ` and returned to the ${f.name}` : ''}.`;
      news(c, msg, 'bad', f ?? v);
      addCaseNote(arc, c.day, msg, 'warn');
      revealTrait(c, rng, 'pipeline');
      return;
    }
  }

  // Coercive: lean on an independent gang to replace a broken wing!
  if (hasTrait(org, 'coercive') && brokenWingCount(org) > 0 && org.wings.filter((w) => w.status !== 'broken').length < band.wings) {
    const indeps = c.factions.filter((f) => !org.wings.some((w) => w.factionId === f.id));
    if (indeps.length) {
      const target = rng.pick(indeps);
      const wasCleared = org.clearedFactions.includes(target.id);
      org.clearedFactions = org.clearedFactions.filter((id) => id !== target.id);
      org.wings.push({
        factionId: target.id,
        flavour: rng.pick(WING_FLAVOURS),
        status: wasCleared ? 'suspected' : 'hidden',
        exposure: wasCleared ? 1 : 0,
      });
      const msg = wasCleared
        ? `Word on the street: ${target.name} — previously independent — has suddenly come under new management.`
        : `Rumour has it ${target.name} just struck a deal with shadowy backers in ${placeName(target.x, target.y, c.worldSeed)}.`;
      news(c, msg, 'bad', target);
      addCaseNote(arc, c.day, msg, 'warn');
      revealTrait(c, rng, 'coercive');
      return;
    }
  }

  // Contractors: hire an independent rogue to hit the city hard while you're distracted!
  if (hasTrait(org, 'contractors')) {
    const loners = c.villains.filter((v) => !v.factionId && !isDistantVillain(c, v.hero.id) && !inCustody(v) && !laidUp(v.hero, c.day) && !busy.has(v.hero.id));
    if (loners.length) {
      const hit = rng.pick(loners);
      if (!org.contractorIds.includes(hit.hero.id)) org.contractorIds.push(hit.hero.id);
      const members: Hero[] = [hit.hero, generateMook(rng, 3), generateMook(rng, 3)];
      if (org.signatureGear) attachSignatureGear(rng, members, org.signatureGear);
      const at = landPoint(c.worldSeed, rng, 15_000);
      makeDistinguishedSighting(c, rng, {
        name: `${hit.hero.name} (hired retaliation)`,
        desc: `Contracted to cause chaos and draw your squad off the trail`,
        members,
        at,
        missionKind: 'ambush',
        missionLabel: 'Retaliation',
        intelNote: 'Someone put a contract out to stretch your team thin.',
        tier: Math.max(band.minTier, heroTier(hit.hero)),
        rewardMult: 1.35,
        expiresDays: 3,
        act: 'rampage',
      });
      const msg = `Retaliation: ${hit.hero.name} was hired to tear up ${placeName(at.x, at.y, c.worldSeed)} while you investigate.`;
      news(c, msg, 'bad', at);
      addCaseNote(arc, c.day, msg, 'warn');
      revealTrait(c, rng, 'contractors');
      return;
    }
  }

  // Low-profile / Cutouts / General counter-intel: burn an unanalysed lead early!
  const unworked = activeLeads(arc).filter((l) => !l.assignedHeroId);
  if (unworked.length && (hasTrait(org, 'low-profile') || hasTrait(org, 'cutouts') || org.heat >= 45)) {
    const target = rng.pick(unworked);
    target.expiresDay = Math.min(target.expiresDay, c.day + 1);
    addCaseNote(arc, c.day, `Counter-intel: "${target.title}" is being scrubbed — assign someone now or it goes cold tomorrow.`, 'warn');
    return;
  }
}

/** Trait hooks used by underworld.ts when generating normal jobs, breakouts, and defections. */
export function applyOrgJobEffects(c: Campaign, rng: Rng, s: ThreatSighting): void {
  const org = c.arc?.phase === 'active' ? c.arc.org : undefined;
  if (!org) return;
  const wing = wingForFaction(c, s.factionId);
  if (!wing || wing.status === 'broken') return;
  if (org.signatureGear && rng.chance(0.55)) {
    // At a turf war, not the rival gang.
    const rivals = new Set(s.rival?.ids);
    attachSignatureGear(rng, s.threat.members.filter((m) => !rivals.has(m.id)), org.signatureGear);
  }
  if (hasTrait(org, 'pockets') && rng.chance(0.35)) {
    addOrgPros(rng, s.threat.members, 1);
  }
}

export function orgBreakoutMultiplier(c: Campaign, v: Villain): number {
  const org = c.arc?.phase === 'active' ? c.arc.org : undefined;
  if (!org || !hasTrait(org, 'pipeline')) return 1;
  return wingForFaction(c, v.factionId) ? 2.8 : 1;
}

export function orgDefectionMultiplier(c: Campaign, v: Villain): number {
  const org = c.arc?.phase === 'active' ? c.arc.org : undefined;
  if (!org) return 1;
  if (org.mastermindId === v.hero.id) return 0; // Distant mastermind never casually joins you.
  if (hasTrait(org, 'zealous') && wingForFaction(c, v.factionId)) return 0.15;
  return 1;
}

export function orgSignatureMultiplier(c: Campaign, s: ThreatSighting): number {
  const org = c.arc?.phase === 'active' ? c.arc.org : undefined;
  if (!org || !hasTrait(org, 'low-profile')) return 1;
  return wingForFaction(c, s.factionId) ? 0.6 : 1;
}

export function orgBlocksTurfWar(c: Campaign, a: Faction, b: Faction): boolean {
  const org = c.arc?.phase === 'active' ? c.arc.org : undefined;
  if (!org) return false;
  const wa = wingForFaction(c, a.id);
  const wb = wingForFaction(c, b.id);
  if (!wa || !wb || wa.status === 'broken' || wb.status === 'broken') return false;
  // Cutouts wings don't know about each other so they STILL fight over turf!
  return !hasTrait(org, 'cutouts');
}
