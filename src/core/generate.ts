import { clamp, type Rng } from './rng';
import { ELEMENTS, ELEMENT_INFO, type Element } from './elements';
import { CLASSES, CLASS_INFO, describePower, type Power, type PowerClass, type TrumpVariant } from './powers';

export interface Hero {
  id: string;
  name: string;
  powers: Power[];
  bio: string;
  /** Unpowered armed humans that pad out villain teams. */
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

export function capeName(rng: Rng, element: Element, cls: PowerClass): string {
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
  const name = capeName(rng, primaryEl, primaryCls);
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
    powers: [{ id: newId(rng, 'p'), cls: armed ? 'Blaster' : 'Striker', rating: armed ? 3 : 2, element, desc }],
  };
}

const GANG_A = ['Iron', 'Black', 'Red', 'Merchant', 'Hollow', 'Ninth', 'Night', 'Gold', 'Dragon', 'Ghost', 'Salt', 'Ash'];
const GANG_B = ['Saints', 'Dogs', 'Syndicate', 'Court', 'Teeth', 'Brigade', 'Cartel', 'Choir', 'Hand', 'Union', 'Lanterns'];
const CRIMES = [
  'robbing a bank', 'holding a ferry hostage', 'tearing up the docks', 'fighting a turf war',
  'extorting the district', 'kidnapping a city councillor', 'rampaging through downtown',
  'raiding a PRT evidence locker', 'trying to steal a Tinker\'s workshop',
];

/** A gang name without the article: "Cinder Syndicate", "Iron Teeth". Sometimes themed on the founder's element. */
export function gangName(rng: Rng, element?: Element): string {
  const first = element && rng.chance(0.5) ? rng.pick(ELEMENT_INFO[element].lex.name) : rng.pick(GANG_A);
  return `${first} ${rng.pick(GANG_B)}`;
}

export const crimeReport = (rng: Rng): string => rng.pick(CRIMES);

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
  const capes = members.filter((m) => !m.mook);
  const gang = gangName(rng);
  let name: string;
  if (capes.length === 0) name = `The ${gang}`;
  else if (capes.length === 1 && members.length === 1) name = tier >= 9 ? `${capes[0].name}, a walking catastrophe` : `${capes[0].name}, gone rogue`;
  else name = rng.pick([`${capes[0].name}'s crew`, `${capes[0].name} and the ${gang}`, `The ${gang}`]);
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
  return Math.max(10, Math.round(cost));
}
