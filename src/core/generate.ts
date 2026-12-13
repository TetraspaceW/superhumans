import { clamp, type Rng } from './rng';
import { ELEMENTS, ELEMENT_INFO, type Element } from './elements';
import { CLASSES, CLASS_INFO, describePower, type Power, type PowerClass, type TrumpVariant } from './powers';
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

export function generatePower(rng: Rng, cls: PowerClass, rating: number, element: Element, nested = false): Power {
  const p: Power = { id: newId(rng, 'p'), cls, rating: r10(rating), element, desc: '' };
  if (cls === 'Trump') {
    p.variant = rng.weighted<TrumpVariant>([['suppress', 4], ['empower', 3], ['mimic', 2]]);
  }
  p.desc = describePower(cls, element, rng.pick, p.variant);
  if (nested) return p;

  const subEl = (): Element => (rng.chance(0.7) ? element : rng.pick(ELEMENTS));
  switch (cls) {
    case 'Breaker': {
      const n = rng.weighted([[1, 4], [2, 4], [3, 2]]);
      p.sub = pickDistinct(rng, BREAKER_POOL, n).map((c) => generatePower(rng, c, rating + rng.int(-2, 1), subEl(), true));
      break;
    }
    case 'Changer': {
      const [extra, delta] = rng.pick(FORM_EXTRAS);
      p.sub = [
        generatePower(rng, 'Brute', rating - 1, element, true),
        generatePower(rng, extra, rating + delta, element, true),
      ];
      break;
    }
    case 'Tinker': {
      const n = 1 + Math.floor(rating / 4);
      p.sub = pickDistinct(rng, GADGET_POOL, n).map((c) => generatePower(rng, c, rating - 1 + rng.int(-1, 1), subEl(), true));
      break;
    }
    case 'Master': {
      p.sub = rng.pick(MINION_TEMPLATES).map(([c, d]) => generatePower(rng, c, rating + d, element, true));
      break;
    }
    default:
      break;
  }
  return p;
}

const TITLES = ['Lady', 'Captain', 'Doctor', 'Mister', 'Miss', 'Sister', 'Brother', 'Major', 'Saint', 'Baron', 'Madame', 'The'];
const NAME_ADJS = ['Iron', 'Black', 'Silver', 'Red', 'Quiet', 'Last', 'Hollow', 'Bright', 'Crimson', 'Grey', 'Golden', 'Broken', 'Little', 'Grand', 'Glass', 'Paper'];

export function superhumanName(rng: Rng, element: Element, cls: PowerClass): string {
  const elName = rng.pick(ELEMENT_INFO[element].lex.name);
  const word = rng.pick(CLASS_INFO[cls].words);
  const r = rng.next();
  if (r < 0.35) return elName;
  if (r < 0.55) return elName + word.toLowerCase();
  if (r < 0.75) return `${rng.pick(TITLES)} ${elName}`;
  return `${rng.pick(NAME_ADJS)} ${word}`;
}

const OCCUPATIONS = [
  'paramedic', 'bike courier', 'retired boxer', 'grad student', 'dockworker', 'line cook',
  'high-school teacher', 'ex-soldier', 'street artist', 'night-shift nurse', 'stockbroker',
  'runaway', 'firefighter', 'librarian', 'session drummer', 'lifeguard', 'crane operator', 'tattoo artist',
];
const TRIGGERS = [
  'during a building collapse', 'after being trapped in a flood', 'in the middle of a bank robbery',
  'during a lightning storm', 'when their car went off a bridge', 'after three days lost in the hills',
  'during a gang shootout', 'when a chemical plant caught fire', 'on the worst day of their life',
  'while trying to save a stranger', 'during the blackout last winter',
];

export interface HeroOptions {
  cls?: PowerClass;
  element?: Element;
}

export function generateHero(rng: Rng, tier: number, opts: HeroOptions = {}): Hero {
  const n = rng.weighted([[1, 45], [2, 38], [3, 17]]);
  const primaryRating = r10(rng.normal(tier, 0.6));
  const primaryEl = opts.element ?? rng.pick(ELEMENTS);
  const primaryCls = opts.cls ?? rng.pick(CLASSES);
  const powers = [generatePower(rng, primaryCls, primaryRating, primaryEl)];
  const used = new Set<PowerClass>([primaryCls]);
  for (let i = 1; i < n; i++) {
    const cls = rng.pick(CLASSES.filter((c) => !used.has(c)));
    used.add(cls);
    const el = rng.chance(0.6) ? primaryEl : rng.pick(ELEMENTS);
    powers.push(generatePower(rng, cls, primaryRating - rng.int(1, 4), el));
  }
  const name = superhumanName(rng, primaryEl, primaryCls);
  for (const p of powers) {
    if (p.cls === 'Tinker') for (const g of p.sub ?? []) g.builtBy = name;
  }
  return {
    id: newId(rng, 'h'),
    name,
    powers,
    bio: `Former ${rng.pick(OCCUPATIONS)} who triggered ${rng.pick(TRIGGERS)}.`,
  };
}

export function renameHero(hero: Hero, name: string): void {
  for (const p of hero.powers) {
    for (const g of p.sub ?? []) if (g.builtBy === hero.name) g.builtBy = name;
  }
  hero.name = name;
}

const MOOK_KINDS: [string, Element, string][] = [
  ['Gang enforcer', '火', 'Carries a rifle loaded with incendiary rounds.'],
  ['Mercenary', '雷', 'Carries a shock-rifle and body armour.'],
  ['Cult gunman', '風', 'Carries a shotgun and a lot of conviction.'],
];
const THUG_KINDS: [string, Element, string][] = [
  ['Street thug', '山', 'Swings a length of pipe.'],
  ['Brawler', '地', 'Fights dirty with a knife.'],
];

/** Unpowered goons: rating 3 "armed trained humans", or rating 2 thugs for the weakest threats. */
export function generateMook(rng: Rng, rating = 3): Hero {
  const armed = rating >= 3;
  const [name, element, desc] = rng.pick(armed ? MOOK_KINDS : THUG_KINDS);
  return {
    id: newId(rng, 'm'),
    name,
    mook: true,
    bio: armed ? 'An armed, trained, entirely unpowered human.' : 'An unpowered tough with a weapon and a grudge.',
    powers: [{ id: newId(rng, 'p'), cls: armed ? 'Blaster' : 'Striker', rating: armed ? 3 : 2, element, desc, mundane: true }],
  };
}

/** [class, rating, element, what it is]. Never 水/澤 for anything mundane: those would let people stand on water. */
type Skill = [PowerClass, number, Element, string];

/** Category of buyable equipment, used to group the armoury and unequipped kit. */
export type GearType = 'firearms' | 'melee' | 'grenades' | 'armour' | 'goggles' | 'drones';

export const GEAR_TYPES: readonly { id: GearType; label: string }[] = [
  { id: 'firearms', label: 'Firearms' },
  { id: 'melee', label: 'Melee' },
  { id: 'grenades', label: 'Grenades' },
  { id: 'armour', label: 'Armour' },
  { id: 'goggles', label: 'Thermal goggles' },
  { id: 'drones', label: 'Drones' },
];

/** A piece of equipment you can buy. Ratings are the item's, whoever carries it. */
export interface GearKind {
  name: string;
  type: GearType;
  cls: PowerClass;
  rating: number;
  element: Element;
  desc: string;
  /** Drones: a Master power, and what each drone it launches has. Every drone flies, so each has a Mover rating. */
  drone?: Skill[];
}

export const GEAR: GearKind[] = [
  { name: 'Combat knife', type: 'melee', cls: 'Striker', rating: 2, element: '天', desc: 'Short, sharp and easy to hide.' },
  { name: 'Riot baton', type: 'melee', cls: 'Striker', rating: 2, element: '山', desc: 'Blocks as well as it hits.' },
  { name: 'Pistol', type: 'firearms', cls: 'Blaster', rating: 3, element: '天', desc: 'Quiet, accurate, and easy to hide.' },
  { name: 'Assault rifle', type: 'firearms', cls: 'Blaster', rating: 3, element: '山', desc: 'Suppressing fire keeps heads down.' },
  { name: 'Incendiary rifle', type: 'firearms', cls: 'Blaster', rating: 3, element: '火', desc: 'A rifle loaded with incendiary rounds.' },
  { name: 'Shock-rifle', type: 'firearms', cls: 'Blaster', rating: 3, element: '雷', desc: 'Fires tethered shock darts.' },
  { name: 'Combat shotgun', type: 'firearms', cls: 'Blaster', rating: 3, element: '風', desc: 'Knocks people off their feet.' },
  { name: 'Sniper rifle', type: 'firearms', cls: 'Blaster', rating: 4, element: '天', desc: 'Scoped, long-barrelled, and rarely misses.' },
  { name: 'Incendiary grenades', type: 'grenades', cls: 'Shaker', rating: 2, element: '火', desc: 'Sets a room alight.' },
  { name: 'Flash-bangs', type: 'grenades', cls: 'Shaker', rating: 2, element: '天', desc: 'Nobody can hide or dodge in the glare.' },
  { name: 'Body armour', type: 'armour', cls: 'Brute', rating: 3, element: '山', desc: 'Ceramic plates over Kevlar, and an armoured elbow to hit back with.' },
  { name: 'Thermal goggles', type: 'goggles', cls: 'Thinker', rating: 2, element: '天', desc: 'Shows body heat, even through walls.' },
  {
    name: 'Recon drone', type: 'drones', cls: 'Master', rating: 2, element: '天', desc: 'A quadcopter with a camera, to fly ahead and see who is there.',
    drone: [['Mover', 2, '風', 'Four rotors and a battery.']],
  },
  {
    name: 'Strike drone', type: 'drones', cls: 'Master', rating: 3, element: '火', desc: 'Two armed quadcopters that dive on whoever you point them at.',
    drone: [['Mover', 2, '風', 'Four rotors and a racing motor.'], ['Striker', 2, '火', 'Drops an incendiary charge from point-blank range.']],
  },
];

export const gearKind = (name: string): GearKind | undefined => GEAR.find((x) => x.name === name);

/** A piece of equipment as a power: whoever carries it can use it. What its drones have is machinery. */
export const gearPower = (g: GearKind, id: string): Power => ({
  id, cls: g.cls, rating: g.rating, element: g.element, desc: g.desc, mundane: true, gear: g.name,
  ...(g.drone && { sub: g.drone.map(([cls, rating, element, desc], i) => ({ id: `${id}-${i}`, cls, rating, element, desc, mundane: true, machine: true })) }),
});

export function makeGear(rng: Rng, name: string): Power {
  const g = gearKind(name);
  if (!g) throw new Error(`no such gear: ${name}`);
  return gearPower(g, newId(rng, 'g'));
}

/** What a piece of equipment costs to buy. */
export const gearCost = (g: Pick<Power, 'rating'>): number => Math.round(12 * Math.pow(2, g.rating - 3));

interface HumanKind {
  role: string;
  bio: string;
  /** What they've learned. It's part of who they are. */
  training: Skill[];
  /** What they bring with them: equipment anyone on the team could carry. At most two pieces. */
  kit: string[];
}

// People you can hire, from muscle to the kind of operative who fights their way out of a room full of armed
// guards. A gun or body armour makes anyone dangerous; what sets the best of them apart is training, which on the
// rating scale counts as a low Brute rating: a 4 is worth a squad of armed men, with or without the gun.
const HUMAN_KINDS: HumanKind[] = [
  { role: 'Street tough', bio: 'Will hit whoever you point at, for cash.', training: [['Striker', 2, '地', 'Fights dirty: headbutts, elbows, whatever is to hand.']], kit: [] },
  { role: 'Bouncer', bio: 'Has thrown out drunks, gangsters and, once, briefly, a superhuman.', training: [['Brute', 2, '風', 'Big, and very good at throwing people out of places.']], kit: [] },
  { role: 'Private investigator', bio: 'Knows the city, its gangs, and who owes whom.', training: [['Thinker', 2, '天', 'Notices everything and forgets none of it.']], kit: ['Pistol'] },
  { role: 'Hired gun', bio: 'Used to enforce for a gang; now works for whoever pays.', training: [['Striker', 2, '地', 'Fights dirty when the ammo runs out.']], kit: ['Incendiary rifle'] },
  { role: 'Security contractor', bio: 'Spent ten years guarding oil fields and embassies.', training: [['Brute', 2, '山', 'Drilled to hold a position.']], kit: ['Shock-rifle', 'Body armour'] },
  { role: 'Bodyguard', bio: 'Has kept three diplomats and a pop star alive.', training: [['Brute', 2, '山', 'The habit of stepping in front of bullets.']], kit: ['Combat shotgun', 'Body armour'] },
  { role: 'Ex-soldier', bio: 'Two tours abroad; came home to a city full of superhumans.', training: [['Brute', 2, '山', 'Basic training, and two tours of using it.']], kit: ['Assault rifle', 'Incendiary grenades'] },
  { role: 'SWAT veteran', bio: 'Twenty years of kicking in doors.', training: [['Brute', 2, '山', 'Goes through a door first and stays standing.']], kit: ['Combat shotgun', 'Flash-bangs'] },
  { role: 'Marksman', bio: 'Former police sniper.', training: [['Stranger', 2, '地', 'Lies still under a tarp for hours.']], kit: ['Sniper rifle'] },
  { role: 'Cat burglar', bio: 'Never been caught, and would like to keep it that way.', training: [['Stranger', 3, '地', 'Gets in through skylights, vents and windows nobody locks.']], kit: ['Flash-bangs'] },
  { role: 'Prizefighter', bio: 'Undefeated on the underground circuit.', training: [['Brute', 3, '山', 'Takes a punch and gives back worse.']], kit: [] },
  // The badasses: no powers, but they fight their way through rooms full of armed men.
  {
    role: 'Secret agent', bio: 'Officially retired. Unofficially, nobody retires.',
    training: [
      ['Brute', 4, '風', 'Fights through rooms full of armed guards and walks out without a crease.'],
      ['Stranger', 2, '地', 'Passes for a waiter, a guest or a guard.'],
      ['Thinker', 2, '天', 'Clocks every exit and every gun on the way in.'],
    ],
    kit: ['Pistol', 'Flash-bangs'],
  },
  {
    role: 'Martial arts master', bio: 'Runs a dojo downtown. The gangs give it a wide berth.',
    training: [
      ['Brute', 4, '山', 'Decades of training: turns aside blows that should break bones.'],
      ['Striker', 3, '風', 'Throws attackers twice their size across the room.'],
      ['Thinker', 2, '天', 'Sees the punch before it is thrown.'],
    ],
    kit: [],
  },
  {
    role: 'Assassin', bio: 'Retired from the trade, with a long list of old contracts and a new conscience.',
    training: [
      ['Striker', 4, '天', 'Knows exactly where to strike.'],
      ['Stranger', 3, '地', 'Nobody remembers seeing them arrive.'],
      ['Brute', 3, '山', 'Hard to kill, and harder to catch.'],
    ],
    kit: ['Sniper rifle'],
  },
  {
    role: 'Commando', bio: 'Special forces veteran, worth a squad on their own.',
    training: [['Brute', 4, '山', 'Has walked away from fights that killed whole squads.']],
    kit: ['Assault rifle', 'Incendiary grenades'],
  },
  {
    role: 'Masked vigilante', bio: 'Has been cleaning up the docks for years without a single power.',
    training: [
      ['Brute', 4, '風', 'Years of training: takes on whole gangs alone.'],
      ['Thinker', 3, '天', 'A detective first: studies every enemy before the fight.'],
      ['Stranger', 3, '地', 'Strikes from the shadows.'],
    ],
    kit: ['Flash-bangs'],
  },
];

/** How often each grade of training turns up looking for work: plenty of muscle, the odd badass. */
const HIRE_ODDS: Record<number, number> = { 2: 3, 3: 2, 4: 1 };

const FIRST_NAMES = [
  'Mara', 'Dale', 'Ines', 'Tomasz', 'Yusuf', 'Keiko', 'Ray', 'Niamh', 'Abel', 'Sasha', 'Devi', 'Joaquín', 'Lena', 'Marcus',
  'Wren', 'Ola', 'Hal', 'Rosa', 'Kwame', 'Petra', 'Jun', 'Teo', 'Bea', 'Ibrahim', 'Freya', 'Sol', 'Anouk', 'Cass', 'Viktor', 'Imani',
];
const SURNAMES = [
  'Voss', 'Okafor', 'Reyes', 'Kowalski', 'Haddad', 'Tanaka', 'Brannigan', 'Doyle', 'Mensah', 'Lindqvist', 'Moreau', 'Castellano',
  'Park', 'Quint', 'Holloway', 'Abara', 'Kerr', 'Delacroix', 'Novak', 'Ferreira', 'Strand', 'Calloway', 'Rourke', 'Varga', 'Ochoa',
];

/** An unpowered human looking for work, anywhere from street muscle to a secret agent, and the kit they bring. */
export function generateHuman(rng: Rng): { hero: Hero; kit: Power[] } {
  const kind = rng.weighted(HUMAN_KINDS.map((k) => [k, HIRE_ODDS[Math.max(...k.training.map((s) => s[1]))]] as const));
  const hero: Hero = {
    id: newId(rng, 'm'),
    name: `${rng.pick(FIRST_NAMES)} ${rng.pick(SURNAMES)}`,
    mook: true,
    bio: `${kind.role}. ${kind.bio} No powers.`,
    powers: kind.training.map(([cls, rating, element, desc]) => ({ id: newId(rng, 'p'), cls, rating, element, desc, mundane: true })),
  };
  return { hero, kit: kind.kit.map((name) => makeGear(rng, name)) };
}

const GANG_A = ['Iron', 'Black', 'Red', 'Merchant', 'Hollow', 'Ninth', 'Night', 'Gold', 'Dragon', 'Ghost', 'Salt', 'Ash'];
const GANG_B = ['Saints', 'Dogs', 'Syndicate', 'Court', 'Teeth', 'Brigade', 'Cartel', 'Choir', 'Hand', 'Union', 'Lanterns'];
/**
 * Where a job is pulled: inside an office block or a shop downtown, inside a suburban house or shop, inside any
 * building, out on the street, or on the waterfront.
 */
export type Venue = 'tower' | 'house' | 'building' | 'open' | 'shore';

export interface Crime {
  id: string;
  /** What the news says they're doing: "robbing a bank". */
  text: string;
  venue: Venue;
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
  /** How often crews go for it, against 1 for an ordinary job. */
  weight?: number;
  /** It takes two crews, at each other's throats: never picked at random, only when there's a rival gang to fight. */
  rivals?: boolean;
}

export const CRIMES: Crime[] = [
  { id: 'bank', text: 'robbing a bank', venue: 'tower', place: 'the bank', civilians: ['Bank manager', 'Bank teller', 'Customer', 'Customer', 'Security guard'], count: [3, 6], held: true },
  { id: 'jeweller', text: 'robbing a jewellery store', venue: 'tower', place: 'the jewellery store', civilians: ['Jeweller', 'Customer', 'Security guard'], count: [2, 4], held: true },
  { id: 'councillor', text: 'kidnapping a city councillor', venue: 'tower', place: 'the council offices', civilians: ['City councillor', 'Aide', 'Office worker'], count: [2, 4], held: true },
  { id: 'evidence', text: 'raiding a police evidence locker', venue: 'tower', place: 'the police station', civilians: ['Evidence clerk', 'Police officer'], count: [2, 4], held: true },
  { id: 'nightclub', text: 'holding a nightclub hostage', venue: 'tower', place: 'the nightclub', civilians: ['Bartender', 'Clubgoer', 'Clubgoer', 'Bouncer'], count: [4, 7], held: true },
  { id: 'workshop', text: "trying to steal a Tinker's workshop", venue: 'building', place: 'the workshop', civilians: ['Lab technician', 'Apprentice'], count: [1, 3], held: true },
  { id: 'shakedown', text: 'shaking down a corner shop', venue: 'house', place: 'the corner shop', civilians: ['Shopkeeper', 'Customer'], count: [1, 3], held: true },
  { id: 'family', text: 'holding a family hostage', venue: 'house', place: 'the house', civilians: ['Homeowner', 'Family member'], count: [2, 4], held: true },
  { id: 'ferry', text: 'holding up the ferry terminal', venue: 'shore', place: 'the ferry terminal', civilians: ['Ferry passenger', 'Ferry passenger', 'Deckhand'], count: [3, 6], held: true },
  { id: 'docks', text: 'tearing up the docks', venue: 'shore', place: 'the docks', civilians: ['Dockworker'], count: [1, 3], held: false },
  { id: 'armoured-car', text: 'hijacking an armoured car', venue: 'open', place: 'the armoured car', civilians: ['Security guard', 'Driver'], count: [2, 2], held: true, vehicle: 'armoured-car' },
  { id: 'rampage', text: 'rampaging through the streets', venue: 'open', place: 'the rampage', civilians: ['Bystander', 'Commuter'], count: [2, 5], held: false },
  { id: 'turf-war', text: 'fighting a turf war', venue: 'open', place: 'the turf war', civilians: ['Bystander'], count: [0, 2], held: false, rivals: true },
  { id: 'truffle', text: 'stealing the truffle from a restaurant', venue: 'building', place: 'the restaurant', civilians: ['Head chef', 'Waiter', 'Diner', 'Diner', 'Sommelier'], count: [2, 5], held: true, weight: 0.01 },
];

/** A gang name without the article: "Cinder Syndicate", "Iron Teeth". Sometimes themed on the founder's element. */
export function gangName(rng: Rng, element?: Element): string {
  const first = element && rng.chance(0.5) ? rng.pick(ELEMENT_INFO[element].lex.name) : rng.pick(GANG_A);
  return `${first} ${rng.pick(GANG_B)}`;
}

export const crimeReport = (rng: Rng): string => rng.weighted(CRIMES.filter((k) => !k.rivals).map((k) => [k.text, k.weight ?? 1] as const));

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
  if (superhumans.length === 0) name = `The ${gang}`;
  else if (superhumans.length === 1 && members.length === 1) name = tier >= 9 ? `${superhumans[0].name}, a walking catastrophe` : `${superhumans[0].name}, gone rogue`;
  else name = rng.pick([`${superhumans[0].name}'s crew`, `${superhumans[0].name} and the ${gang}`, `The ${gang}`]);
  return {
    name,
    tier,
    members,
    reward: threatReward(rng, tier),
    desc: `Reported ${crimeReport(rng)}.`,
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
