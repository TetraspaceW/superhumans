import { strings } from '../i18n';
import { clamp, type Rng } from './rng';
import { ELEMENTS, subelementsOf, type Affinity, type Element, type Subelement } from './elements';
import { affinityText, CLASSES, describePower, type Power, type PowerClass, type TrumpVariant } from './powers';
import type { VehicleModel } from './vehicles';

export interface Hero {
  id: string;
  name: string;
  powers: Power[];
  bio: string;
  /** An unpowered human: a villain's goon, or someone you hired. Their powers are all mundane training and kit. */
  mook?: boolean;
  /** Fraction of max HP, carried from one fight to the next. Missing means unhurt. */
  health?: number;
  /** Went down in a fight: laid up until this day. */
  outUntil?: number;
}

export interface Threat {
  name: string;
  tier: number;
  members: Hero[];
  reward: number;
  desc: string;
}

const newId = (rng: Rng, prefix: string): string => `${prefix}${rng.seed().toString(36)}`;

const BREAKER_POOL: PowerClass[] = ['Brute', 'Mover', 'Striker', 'Blaster', 'Shaker', 'Stranger', 'Thinker'];
const GADGET_POOL: PowerClass[] = ['Blaster', 'Mover', 'Brute', 'Thinker', 'Stranger', 'Shaker', 'Striker'];
const FORM_EXTRAS: [PowerClass, number][] = [['Striker', -1], ['Mover', -2], ['Blaster', -2], ['Stranger', -2]];
const MINION_TEMPLATES: [PowerClass, number][][] = [
  [['Brute', -2], ['Striker', -3]],
  [['Blaster', -2]],
  [['Mover', -2], ['Striker', -2]],
  [['Brute', -1]],
  [['Shaker', -3], ['Brute', -3]],
];

const r10 = (n: number): number => clamp(Math.round(n), 1, 10);

function pickDistinct(rng: Rng, pool: readonly PowerClass[], n: number): PowerClass[] {
  return rng.shuffle([...pool]).slice(0, n);
}

/** How often an element that has subelements comes up as one of them, each as likely as the others. */
const SUBELEMENT_CHANCE = 0.5;

/** Roll for an element, or for which kind of `element`: half the time the plain one, otherwise one of its subelements. */
export function rollAffinity(rng: Rng, element: Element = rng.pick(ELEMENTS)): Affinity {
  const kinds = subelementsOf(element);
  return kinds.length && rng.chance(SUBELEMENT_CHANCE) ? { element, subelement: rng.pick(kinds) } : { element };
}

export function generatePower(rng: Rng, cls: PowerClass, rating: number, element: Element, subelement?: Subelement, nested = false): Power {
  const own: Affinity = { element, ...(subelement && { subelement }) };
  const p: Power = { id: newId(rng, 'p'), cls, rating: r10(rating), ...own, desc: '' };
  const part = (c: PowerClass, r: number, a: Affinity = own): Power => generatePower(rng, c, r, a.element, a.subelement, true);
  if (cls === 'Trump') {
    p.variant = rng.weighted<TrumpVariant>([['suppress', 4], ['empower', 3], ['mimic', 2]]);
  }
  p.desc = describePower(cls, own, rng.pick, p.variant);
  if (nested) return p;

  const partAffinity = (): Affinity => (rng.chance(0.7) ? own : rollAffinity(rng));
  switch (cls) {
    case 'Breaker': {
      const n = rng.weighted([[1, 4], [2, 4], [3, 2]]);
      p.sub = pickDistinct(rng, BREAKER_POOL, n).map((c) => part(c, rating + rng.int(-2, 1), partAffinity()));
      break;
    }
    case 'Changer': {
      const [extra, delta] = rng.pick(FORM_EXTRAS);
      p.sub = [
        part('Brute', rating - 1),
        part(extra, rating + delta),
      ];
      break;
    }
    case 'Tinker': {
      const n = 1 + Math.floor(rating / 4);
      p.sub = pickDistinct(rng, GADGET_POOL, n).map((c) => part(c, rating - 1 + rng.int(-1, 1), partAffinity()));
      break;
    }
    case 'Master': {
      p.sub = rng.pick(MINION_TEMPLATES).map(([c, d]) => part(c, rating + d));
      break;
    }
    default:
      break;
  }
  return p;
}

export function superhumanName(rng: Rng, affinity: Affinity, cls: PowerClass): string {
  const { names } = strings;
  const elName = rng.pick(affinityText(affinity).lex.name);
  const word = rng.pick(strings.classes[cls].words);
  const r = rng.next();
  if (r < 0.35) return elName;
  if (r < 0.55) return names.compound(elName, word);
  if (r < 0.75) return names.titled(rng.pick(names.titles), elName);
  return names.described(rng.pick(names.adjs), word);
}

export interface HeroOptions {
  cls?: PowerClass;
  element?: Element;
}

export function generateHero(rng: Rng, tier: number, opts: HeroOptions = {}): Hero {
  const n = rng.weighted([[1, 45], [2, 38], [3, 17]]);
  const primaryRating = r10(rng.normal(tier, 0.6));
  const primary = rollAffinity(rng, opts.element);
  const primaryCls = opts.cls ?? rng.pick(CLASSES);
  const powers = [generatePower(rng, primaryCls, primaryRating, primary.element, primary.subelement)];
  const used = new Set<PowerClass>([primaryCls]);
  for (let i = 1; i < n; i++) {
    const cls = rng.pick(CLASSES.filter((c) => !used.has(c)));
    used.add(cls);
    const a = rng.chance(0.6) ? primary : rollAffinity(rng);
    powers.push(generatePower(rng, cls, primaryRating - rng.int(1, 4), a.element, a.subelement));
  }
  const name = superhumanName(rng, primary, primaryCls);
  for (const p of powers) {
    if (p.cls === 'Tinker') for (const g of p.sub ?? []) g.builtBy = name;
  }
  return {
    id: newId(rng, 'h'),
    name,
    powers,
    bio: strings.people.bio(rng.pick(strings.people.occupations), rng.pick(strings.people.triggers)),
  };
}

export function renameHero(hero: Hero, name: string): void {
  for (const p of hero.powers) {
    for (const g of p.sub ?? []) if (g.builtBy === hero.name) g.builtBy = name;
  }
  hero.name = name;
}

/** Kinds of goon. What they're called and carry is in strings.people.mooks. */
export type MookKind = 'enforcer' | 'mercenary' | 'cultist' | 'thug' | 'brawler';
const MOOK_KINDS: [MookKind, Element][] = [['enforcer', '火'], ['mercenary', '雷'], ['cultist', '風']];
const THUG_KINDS: [MookKind, Element][] = [['thug', '山'], ['brawler', '地']];

/** Unpowered goons: rating 3 "armed trained humans", or rating 2 thugs for the weakest threats. */
export function generateMook(rng: Rng, rating = 3): Hero {
  const armed = rating >= 3;
  const [kind, element] = rng.pick(armed ? MOOK_KINDS : THUG_KINDS);
  const { name, desc } = strings.people.mooks[kind];
  return {
    id: newId(rng, 'm'),
    name,
    mook: true,
    bio: armed ? strings.people.armedBio : strings.people.thugBio,
    powers: [{ id: newId(rng, 'p'), cls: armed ? 'Blaster' : 'Striker', rating: armed ? 3 : 2, element, desc, mundane: true }],
  };
}

/** [class, rating, element]. Never 水/澤 for anything mundane: those would let people stand on water. */
type Skill = [PowerClass, number, Element];

/** Category of buyable equipment, used to group the armoury and unequipped kit. */
export type GearType = 'firearms' | 'melee' | 'grenades' | 'armour' | 'goggles' | 'drones';

export const GEAR_TYPES: readonly { id: GearType; label: string }[] = (['firearms', 'melee', 'grenades', 'armour', 'goggles', 'drones'] as const)
  .map((id) => ({ id, label: strings.gearTypes[id] }));

/** Every piece of equipment there is, by its English name: what saves and kit lists call it. */
export type GearId =
  | 'Combat knife' | 'Riot baton' | 'Pistol' | 'Incendiary rifle' | 'Shock-rifle' | 'Combat shotgun' | 'Sniper rifle'
  | 'Incendiary grenades' | 'Flash-bangs' | 'Body armour' | 'Thermal goggles' | 'Recon drone' | 'Strike drone';

/** A piece of equipment you can buy. Ratings are the item's, whoever carries it. */
export interface GearKind {
  /** What saves call it. What players see it called, and what it does, is in strings.gear. */
  name: GearId;
  type: GearType;
  cls: PowerClass;
  rating: number;
  element: Element;
  /** Drones: a Master power, and what each drone it launches has. Every drone flies, so each has a Mover rating. */
  drone?: Skill[];
}

export const GEAR: GearKind[] = [
  { name: 'Combat knife', type: 'melee', cls: 'Striker', rating: 2, element: '天' },
  { name: 'Riot baton', type: 'melee', cls: 'Striker', rating: 2, element: '山' },
  { name: 'Pistol', type: 'firearms', cls: 'Blaster', rating: 3, element: '山' },
  { name: 'Incendiary rifle', type: 'firearms', cls: 'Blaster', rating: 3, element: '火' },
  { name: 'Shock-rifle', type: 'firearms', cls: 'Blaster', rating: 3, element: '雷' },
  { name: 'Combat shotgun', type: 'firearms', cls: 'Blaster', rating: 3, element: '風' },
  { name: 'Sniper rifle', type: 'firearms', cls: 'Blaster', rating: 4, element: '山' },
  { name: 'Incendiary grenades', type: 'grenades', cls: 'Shaker', rating: 2, element: '火' },
  { name: 'Flash-bangs', type: 'grenades', cls: 'Shaker', rating: 2, element: '天' },
  { name: 'Body armour', type: 'armour', cls: 'Brute', rating: 3, element: '山' },
  { name: 'Thermal goggles', type: 'goggles', cls: 'Thinker', rating: 2, element: '天' },
  { name: 'Recon drone', type: 'drones', cls: 'Master', rating: 2, element: '天', drone: [['Mover', 2, '風']] },
  { name: 'Strike drone', type: 'drones', cls: 'Master', rating: 3, element: '火', drone: [['Mover', 2, '風'], ['Striker', 2, '火']] },
];

export const gearKind = (name: string): GearKind | undefined => GEAR.find((x) => x.name === name);

/** A piece of equipment as a power: whoever carries it can use it. What its drones have is machinery. */
export const gearPower = (g: GearKind, id: string): Power => ({
  id, cls: g.cls, rating: g.rating, element: g.element, desc: strings.gear[g.name].desc, mundane: true, gear: g.name,
  ...(g.drone && { sub: g.drone.map(([cls, rating, element], i) => ({ id: `${id}-${i}`, cls, rating, element, desc: strings.gear[g.name].drone![i], mundane: true, machine: true })) }),
});

export function makeGear(rng: Rng, name: string): Power {
  const g = gearKind(name);
  if (!g) throw new Error(`no such gear: ${name}`);
  return gearPower(g, newId(rng, 'g'));
}

/** What a piece of equipment costs to buy. */
export const gearCost = (g: Pick<Power, 'rating'>): number => Math.round(12 * Math.pow(2, g.rating - 3));

/** Kinds of people you can hire. Who they are, and a line on each thing they've trained in, is in strings.people.hires. */
export type HireKind =
  | 'tough' | 'bouncer' | 'investigator' | 'gun' | 'contractor' | 'bodyguard' | 'soldier' | 'swat' | 'marksman' | 'burglar'
  | 'prizefighter' | 'agent' | 'master' | 'assassin' | 'commando' | 'vigilante';

interface HumanKind {
  id: HireKind;
  /** What they've learned. It's part of who they are. */
  training: Skill[];
  /** What they bring with them: equipment anyone on the team could carry. At most two pieces. */
  kit: GearId[];
}

// People you can hire, from muscle to the kind of operative who fights their way out of a room full of armed
// guards. A gun or body armour makes anyone dangerous; what sets the best of them apart is training, which on the
// rating scale counts as a low Brute rating: a 4 is worth a squad of armed men, with or without the gun.
const HUMAN_KINDS: HumanKind[] = [
  { id: 'tough', training: [['Striker', 2, '地']], kit: [] },
  { id: 'bouncer', training: [['Brute', 2, '風']], kit: [] },
  { id: 'investigator', training: [['Thinker', 2, '天']], kit: ['Pistol'] },
  { id: 'gun', training: [['Striker', 2, '地']], kit: ['Incendiary rifle'] },
  { id: 'contractor', training: [['Brute', 2, '山']], kit: ['Shock-rifle', 'Body armour'] },
  { id: 'bodyguard', training: [['Brute', 2, '山']], kit: ['Combat shotgun', 'Body armour'] },
  { id: 'soldier', training: [['Brute', 2, '山']], kit: ['Pistol', 'Incendiary grenades'] },
  { id: 'swat', training: [['Brute', 2, '山']], kit: ['Combat shotgun', 'Flash-bangs'] },
  { id: 'marksman', training: [['Stranger', 2, '地']], kit: ['Sniper rifle'] },
  { id: 'burglar', training: [['Stranger', 3, '地']], kit: ['Flash-bangs'] },
  { id: 'prizefighter', training: [['Brute', 3, '山']], kit: [] },
  // The badasses: no powers, but they fight their way through rooms full of armed men.
  { id: 'agent', training: [['Brute', 4, '風'], ['Stranger', 2, '地'], ['Thinker', 2, '天']], kit: ['Pistol', 'Flash-bangs'] },
  { id: 'master', training: [['Brute', 4, '山'], ['Striker', 3, '風'], ['Thinker', 2, '天']], kit: [] },
  { id: 'assassin', training: [['Striker', 4, '天'], ['Stranger', 3, '地'], ['Brute', 3, '山']], kit: ['Sniper rifle'] },
  { id: 'commando', training: [['Brute', 4, '山']], kit: ['Pistol', 'Incendiary grenades'] },
  { id: 'vigilante', training: [['Brute', 4, '風'], ['Thinker', 3, '天'], ['Stranger', 3, '地']], kit: ['Flash-bangs'] },
];

/** How often each grade of training turns up looking for work: plenty of muscle, the odd badass. */
const HIRE_ODDS: Record<number, number> = { 2: 3, 3: 2, 4: 1 };

/** An unpowered human looking for work, anywhere from street muscle to a secret agent, and the kit they bring. */
export function generateHuman(rng: Rng): { hero: Hero; kit: Power[] } {
  const kind = rng.weighted(HUMAN_KINDS.map((k) => [k, HIRE_ODDS[Math.max(...k.training.map((s) => s[1]))]] as const));
  const { names } = strings;
  const text = strings.people.hires[kind.id];
  const hero: Hero = {
    id: newId(rng, 'm'),
    name: names.full(rng.pick(names.first), rng.pick(names.last)),
    mook: true,
    bio: strings.people.hireBio(text.role, text.bio),
    powers: kind.training.map(([cls, rating, element], i) => ({ id: newId(rng, 'p'), cls, rating, element, desc: text.training[i], mundane: true })),
  };
  return { hero, kit: kind.kit.map((name) => makeGear(rng, name)) };
}

/**
 * Where a job is pulled: inside an office block or a shop downtown, inside a suburban house or shop, inside any
 * building, out on the street, on the waterfront, or out on the airport's apron: at the gates, round the hangars, or
 * either.
 */
export type Venue = 'tower' | 'house' | 'building' | 'warehouse' | 'hospital' | 'open' | 'road' | 'shore' | 'apron' | 'gates' | 'hangars';

/** The venues out at the airport. */
export const AIRSIDE: ReadonlySet<Venue> = new Set<Venue>(['apron', 'gates', 'hangars']);
/** The venues out in the open air, rather than inside a building. */
export const OUTDOORS: ReadonlySet<Venue> = new Set<Venue>(['open', 'road', 'shore', ...AIRSIDE]);

export type CrimeId =
  | 'bank' | 'jeweller' | 'councillor' | 'evidence' | 'nightclub' | 'workshop' | 'shakedown' | 'family' | 'ferry' | 'docks'
  | 'armoured-car' | 'rampage' | 'turf-war' | 'tissue' | 'research' | 'hacking' | 'petty' | 'checkpoint' | 'arms' | 'truffle'
  | 'smuggling' | 'parts' | 'freight' | 'meat' | 'travel'
  // The scenes of the missions a Thinker's leads turn up (src/campaign/arcs.ts).
  | 'stash' | 'handover' | 'ambush' | 'meet' | 'shipment' | 'stronghold' | 'headquarters' | 'diversion';

export interface Crime {
  id: CrimeId;
  /** What the news says they're doing: "robbing a bank". From strings.crimes, like `place` and `civilians`. */
  text: string;
  venue: Venue;
  /** Where it goes if there's no `venue` close enough: indoors if `venue` is, outdoors if it isn't. */
  or?: Venue;
  /** What the battle map calls the scene: "the bank". */
  place: string;
  /** Who gets caught up in it. The first is always there. */
  civilians: string[];
  /** How many, at least and at most. */
  count: [number, number];
  /** Hostages, held at the scene, rather than bystanders who run for it. */
  held: boolean;
  /** The vehicle they're breaking into, with the civilians locked inside. */
  vehicle?: VehicleModel;
  /** How often crews go for it, against 1 for an ordinary job of the same kind: in town, or out at the airport. */
  weight?: number;
  /** It takes two crews, at each other's throats: never picked at random, only when there's a rival gang to fight. */
  rivals?: boolean;
  /** The scene of a mission a lead turned up: never picked at random, only staged by name. */
  mission?: boolean;
  /** They're expecting you: the fight starts with them already alert, rather than busy with the job. */
  alert?: boolean;
  /** Only a crew with a superhuman at least this strong goes for it: a big job. */
  minTier?: number;
  /** No crew with a superhuman stronger than this bothers with it: small-time. */
  maxTier?: number;
  /** Only a crew with a superhuman who has one of these powers (training and kit don't count) goes for it. */
  needs?: PowerClass[];
}

const crime = (id: CrimeId, c: Omit<Crime, 'id' | 'text' | 'place' | 'civilians'>): Crime => ({ id, ...strings.crimes[id], ...c });

/** How strong a crew's lead has to be to take on a job at the airport. */
export const AIRPORT_TIER = 6;

export const CRIMES: Crime[] = [
  crime('bank', { venue: 'tower', count: [3, 6], held: true }),
  crime('jeweller', { venue: 'tower', count: [2, 4], held: true }),
  // Taking on the council or the police, or holding up a ferry terminal, is a statement: it takes some muscle.
  crime('councillor', { venue: 'tower', count: [2, 4], held: true, minTier: 4 }),
  crime('evidence', { venue: 'tower', count: [2, 4], held: true, minTier: 4 }),
  crime('nightclub', { venue: 'tower', count: [4, 7], held: true }),
  crime('workshop', { venue: 'building', count: [1, 3], held: true, needs: ['Tinker'] }),
  // Small-time: beneath anyone stronger than a tier 4.
  crime('shakedown', { venue: 'house', count: [1, 3], held: true, maxTier: 4 }),
  crime('family', { venue: 'house', count: [2, 4], held: true }),
  crime('ferry', { venue: 'shore', count: [3, 6], held: true, minTier: 4 }),
  crime('docks', { venue: 'shore', count: [1, 3], held: false }),
  crime('armoured-car', { venue: 'open', count: [2, 2], held: true, vehicle: 'armoured-car' }),
  // It takes a superhuman who can do some damage to rampage through the streets.
  crime('rampage', { venue: 'open', count: [2, 5], held: false, needs: ['Brute', 'Blaster', 'Shaker', 'Breaker', 'Changer'] }),
  crime('turf-war', { venue: 'open', count: [0, 2], held: false, rivals: true }),
  // Jobs for someone who'd know what to do with what they took, or how to get past the locks.
  crime('tissue', { venue: 'hospital', count: [2, 5], held: true, needs: ['Tinker'] }),
  crime('research', { venue: 'tower', count: [2, 4], held: true, needs: ['Thinker', 'Tinker'] }),
  crime('hacking', { venue: 'tower', count: [1, 3], held: true, needs: ['Thinker', 'Tinker'] }),
  crime('petty', { venue: 'open', count: [1, 3], held: false, maxTier: 4 }),
  crime('checkpoint', { venue: 'road', count: [2, 5], held: true }),
  crime('arms', { venue: 'warehouse', count: [1, 2], held: true }),
  crime('truffle', { venue: 'building', count: [2, 5], held: true, weight: 0.01 }),
  // There's only the one airport, so crews come out to it from all over the region: it gets AIRPORT_SHARE of the jobs
  // of the crews big enough to take it on (AIRPORT_TIER).
  crime('smuggling', { venue: 'apron', count: [1, 3], held: false, minTier: AIRPORT_TIER }),
  crime('parts', { venue: 'hangars', count: [1, 3], held: false, minTier: AIRPORT_TIER }),
  crime('freight', { venue: 'apron', count: [1, 3], held: true, minTier: AIRPORT_TIER }),
  crime('meat', { venue: 'apron', count: [1, 3], held: false, weight: 0.01, minTier: AIRPORT_TIER }),
  crime('travel', { venue: 'gates', count: [2, 5], held: true, weight: 0.01, minTier: AIRPORT_TIER }),
  // Where the missions a Thinker's leads turn up are fought.
  crime('stash', { venue: 'warehouse', or: 'tower', count: [1, 3], held: true, mission: true }),
  // The courier drop is the same trap as the ambush, only nobody spotted it.
  crime('handover', { venue: 'shore', or: 'open', count: [1, 3], held: false, mission: true, alert: true }),
  crime('ambush', { venue: 'open', count: [1, 3], held: false, mission: true, alert: true }),
  crime('meet', { venue: 'road', or: 'open', count: [1, 3], held: false, mission: true }),
  crime('shipment', { venue: 'road', or: 'open', count: [1, 2], held: true, mission: true }),
  crime('stronghold', { venue: 'warehouse', or: 'tower', count: [1, 3], held: true, mission: true }),
  crime('headquarters', { venue: 'tower', count: [2, 4], held: true, mission: true }),
  crime('diversion', { venue: 'open', count: [2, 5], held: false, mission: true }),
];

/** Could `crew` pull `k`? Strong enough (and not too strong to bother), with the right kind of superhuman for it. */
export function canPull(k: Crime, crew: readonly Hero[]): boolean {
  const capes = crew.filter((h) => !h.mook);
  if (k.minTier && !capes.some((h) => heroTier(h) >= k.minTier!)) return false;
  if (k.maxTier && capes.some((h) => heroTier(h) > k.maxTier!)) return false;
  if (k.needs && !capes.some((h) => h.powers.some((p) => !p.mundane && k.needs!.includes(p.cls)))) return false;
  return true;
}

/** The share of the jobs crews pull alone that are out at the airport, split between its crimes by their weights. */
export const AIRPORT_SHARE = 0.03;
/** The crimes one crew can pull alone, out at the airport and everywhere else. */
export const AIRPORT_CRIMES: readonly Crime[] = CRIMES.filter((k) => !k.rivals && !k.mission && AIRSIDE.has(k.venue));
export const TOWN_CRIMES: readonly Crime[] = CRIMES.filter((k) => !k.rivals && !k.mission && !AIRSIDE.has(k.venue));

/**
 * How likely each crime one crew can pull alone is, all told: the airport's share split by weight, then the rest. With
 * `crew`, only what they could pull (canPull); a crew that can't take on the airport does the rest all the more.
 */
export function crimeOdds(crew?: readonly Hero[]): (readonly [Crime, number])[] {
  const can = (k: Crime) => !crew || canPull(k, crew);
  const air = AIRPORT_CRIMES.filter(can);
  const town = TOWN_CRIMES.filter(can);
  const total = (pool: readonly Crime[]) => pool.reduce((s, k) => s + (k.weight ?? 1), 0);
  const share = air.length ? AIRPORT_SHARE : 0;
  return [
    ...air.map((k) => [k, (share * (k.weight ?? 1)) / total(air)] as const),
    ...town.map((k) => [k, ((1 - share) * (k.weight ?? 1)) / total(town)] as const),
  ];
}

/** The odds of each crime for a crew nobody knows anything about. */
export const CRIME_ODDS: readonly (readonly [Crime, number])[] = crimeOdds();

/** A gang name without the article: "Cinder Syndicate", "Iron Teeth". Sometimes themed on the founder's element. */
export function gangName(rng: Rng, founder?: Affinity): string {
  const { gangs } = strings;
  const first = founder && rng.chance(0.5) ? rng.pick(affinityText(founder).lex.name) : rng.pick(gangs.first);
  return gangs.name(first, rng.pick(gangs.second));
}

/** What the news says a crew is up to: with `crew`, only what they could pull. */
export const crimeReport = (rng: Rng, crew?: readonly Hero[]): string => rng.weighted(crimeOdds(crew).map(([k, p]) => [k.text, p] as const));

/** Renown for stopping a threat. Notorious villains are worth more. */
export const threatReward = (rng: Rng, tier: number, notoriety = 0): number =>
  Math.round(30 * Math.pow(2, tier - 3) * (0.8 + 0.4 * rng.next()) * (1 + 0.1 * Math.min(10, notoriety)));

export function generateThreat(rng: Rng, tier: number): Threat {
  tier = r10(tier);
  const members: Hero[] = [];
  const mooks = (n: number) => {
    for (let i = 0; i < n; i++) members.push(generateMook(rng, Math.min(3, tier)));
  };
  if (tier <= 3) {
    if (rng.chance(0.7)) members.push(generateHero(rng, tier));
    mooks(rng.int(tier, tier + 1));
  } else if (tier <= 6) {
    members.push(generateHero(rng, tier));
    const extra = rng.int(0, 2);
    for (let i = 0; i < extra; i++) members.push(generateHero(rng, tier - rng.int(1, 2)));
    mooks(rng.int(0, 3));
  } else if (tier <= 8) {
    members.push(generateHero(rng, tier));
    const extra = rng.int(1, 3);
    for (let i = 0; i < extra; i++) members.push(generateHero(rng, tier - rng.int(1, 3)));
  } else {
    members.push(generateHero(rng, tier));
    if (rng.chance(0.5)) {
      const extra = rng.int(1, 2);
      for (let i = 0; i < extra; i++) members.push(generateHero(rng, tier - rng.int(2, 3)));
    }
  }
  const superhumans = members.filter((m) => !m.mook);
  const gang = gangName(rng);
  let name: string;
  const { crews } = strings;
  if (superhumans.length === 0) name = crews.gang(gang);
  else if (superhumans.length === 1 && members.length === 1) name = tier >= 9 ? crews.catastrophe(superhumans[0].name) : crews.rogue(superhumans[0].name);
  else name = rng.pick([crews.crew(superhumans[0].name), crews.withGang(superhumans[0].name, gang), crews.gang(gang)]);
  return {
    name,
    tier,
    members,
    reward: threatReward(rng, tier),
    desc: crews.reported(crimeReport(rng, members)),
  };
}

/** A hero's headline rating: the highest top-level rating. */
export function heroTier(h: Hero): number {
  return Math.max(...h.powers.map((p) => p.rating));
}

export function recruitCost(h: Hero): number {
  const ratings = h.powers.map((p) => p.rating).sort((a, b) => b - a);
  let cost = 20 * Math.pow(2, ratings[0] - 3);
  for (const r of ratings.slice(1)) cost += 6 * Math.pow(2, r - 3);
  // Unpowered help is worth less than a superhuman with the same ratings: they can't leap or smash through walls.
  if (h.mook) cost *= 0.75;
  return Math.max(10, Math.round(cost));
}
