// The tutorial: a first superhuman who can fight, three people hired to back them up, a Thinker put on a case, a pair
// of goggles, and a first fight that the simulator has played out with that squad and seen them win.

import { aiTurn, runUnit } from '../battle/ai';
import { beginTurn, createBattle, type BattleSetup } from '../battle/rules';
import type { Battle } from '../battle/types';
import { gearCost, gearKind, gearPower, generateHero, generateHuman, generateMook, heroTier, threatReward, type Hero } from '../core/generate';
import type { Power, PowerClass } from '../core/powers';
import { hashStr, type Rng } from '../core/rng';
import { assignedLead, heroThinkerRating, isInvestigating } from './arcs';
import { liveCraters, liveFields, liveHits } from './damage';
import { landPoint, placeName } from './places';
import { battleScene, civilianNote, planCrime } from './scenes';
import {
  MAX_KIT, campaignRng, defaultRides, defaultSquad, kitFor, offerHire, starterChoices, totalUpkeep,
  type Campaign, type ThreatSighting,
} from './state';
import { crewName, factionById, nameTaken, news, turfCrews, turfRadius, type Faction } from './underworld';

export type TutorialStep = 'hero' | 'hire' | 'investigate' | 'gear' | 'fight' | 'done';

export interface TutorialState {
  step: TutorialStep;
  /** Who the tutorial counsels hiring: a Thinker, then two people trained to tier 3. */
  hires: string[];
  /** The job laid on for the first fight, once the simulator has found a crew the squad beats. */
  jobId?: string;
  /** The battle seed it was first played out with, so the real fight starts the same way. */
  seed?: number;
  /** How the first fight went, once it's over. */
  won?: boolean;
}

/** Until the first fight, the tutorial only lets you do what it counsels. */
export const railroaded = (c: Campaign): boolean => !!c.tutorial && c.tutorial.step !== 'done';

/** What makes a good first fighter: one of these classes at this rating or better. */
const FIGHTERS: PowerClass[] = ['Blaster', 'Brute', 'Striker'];
export const FIRST_RATING = 4;
/** How many people the tutorial has you hire to fight beside your superhuman, as well as a Thinker. */
export const HANDS = 2;
/** What the tutorial has you buy. */
export const GOGGLES = 'Thermal goggles';

export interface Frontline {
  /** The Blaster, Brute or Striker power. */
  power: Power;
  /** The Tinker, Breaker or Changer power it comes with, if it isn't the superhuman's own. */
  via?: Power;
}

const fights = (p: Power): boolean => FIGHTERS.includes(p.cls) && p.rating >= FIRST_RATING;

/**
 * What makes a superhuman a good first fighter: a Blaster, Brute or Striker 4 or better, their own, or from a gadget
 * they built, their breaker state or their changed form.
 */
export function frontline(h: Hero): Frontline | null {
  const own = h.powers.find(fights);
  if (own) return { power: own };
  for (const via of h.powers) {
    if (via.cls !== 'Tinker' && via.cls !== 'Breaker' && via.cls !== 'Changer') continue;
    const power = via.sub?.find(fights);
    if (power) return { power, via };
  }
  return null;
}

const gadgets = (h: Hero): number => h.powers.reduce((n, p) => n + (p.cls === 'Tinker' ? (p.sub?.length ?? 0) : 0), 0);

/** A superhuman the tutorial recommends: a good first fighter, with a hand free for the goggles. */
export const recommended = (h: Hero): boolean => !!frontline(h) && gadgets(h) < MAX_KIT;

/** A Tinker who fights with a gadget keeps just that one, so they have a hand free for the goggles. */
function oneGadget(h: Hero): Hero {
  const f = frontline(h);
  if (f?.via?.cls === 'Tinker') f.via.sub = [f.power];
  return h;
}

/** A superhuman who can fight: classes that can, tried until one comes out at rating 4 or better. */
function firstFighter(rng: Rng): Hero {
  const classes: PowerClass[] = [...FIGHTERS, ...FIGHTERS, 'Tinker', 'Breaker', 'Changer'];
  let h = oneGadget(generateHero(rng, FIRST_RATING, { cls: rng.pick(classes) }));
  for (let i = 0; i < 1000 && !recommended(h); i++) h = oneGadget(generateHero(rng, FIRST_RATING, { cls: rng.pick(classes) }));
  return h;
}

/** The first superhumans to choose from, at least one of them a superhuman the tutorial can recommend. */
export function tutorialStarters(c: Campaign): Hero[] {
  const choices = starterChoices(c).map(oneGadget);
  if (!choices.some(recommended)) {
    const rng = campaignRng(c);
    choices[rng.int(0, choices.length - 1)] = firstFighter(rng);
  }
  return choices;
}

/** Someone looking for work who fits the bill, under a name nobody else has. */
function hireWhere(c: Campaign, rng: Rng, fits: (h: Hero) => boolean): { hero: Hero; kit: Power[] } {
  let x = generateHuman(rng);
  for (let i = 0; i < 1000 && (!fits(x.hero) || nameTaken(c, x.hero.name)); i++) x = generateHuman(rng);
  return x;
}

export const thinks = (h: Hero): boolean => heroThinkerRating(h) > 0;
/** A Thinker cheap enough to hire alongside two fighters: a private investigator. */
const investigator = (h: Hero): boolean => thinks(h) && heroTier(h) < 3;
/** Someone trained to tier 3 who isn't a Thinker. */
const fighter = (h: Hero): boolean => !thinks(h) && heroTier(h) === 3;

/** Put someone the tutorial recommends on the hire board. They stay a few days. */
const recommend = (c: Campaign, rng: Rng, fits: (h: Hero) => boolean): string => offerHire(c, hireWhere(c, rng, fits), c.day + 5).hero.id;

/**
 * The hire board the tutorial starts with: a private investigator, two people trained to tier 3, and someone else.
 * Returns the ids of the three it recommends.
 */
export function tutorialHires(c: Campaign): string[] {
  const rng = campaignRng(c);
  c.forHire = [];
  const picks = [investigator, fighter, fighter].map((fits) => recommend(c, rng, fits));
  offerHire(c, hireWhere(c, rng, () => true), c.day + rng.int(2, 5));
  c.forHire = rng.shuffle(c.forHire);
  return picks;
}

/** The superhuman you started with. */
export const firstSuperhuman = (c: Campaign): Hero | undefined => c.roster.find((h) => !h.mook);

/** The one you hired to be your Thinker: whoever is on a case, or else the one the tutorial recommended, or else the first. */
export function hiredThinker(c: Campaign): Hero | undefined {
  const thinkers = c.roster.filter((h) => h.mook && thinks(h));
  return thinkers.find((h) => isInvestigating(c, h.id)) ?? thinkers.find((h) => c.tutorial?.hires.includes(h.id)) ?? thinkers[0];
}

/** Everyone else you hired, Thinker training or not: they're the ones who fight. */
export function hiredHands(c: Campaign): Hero[] {
  const thinker = hiredThinker(c);
  return c.roster.filter((h) => h.mook && h !== thinker);
}

/** Who the hire step still needs: a Thinker, unless there is one, and how many more to fight. */
function stillToHire(c: Campaign): { thinker: boolean; hands: number } {
  return { thinker: !hiredThinker(c), hands: Math.max(0, HANDS - hiredHands(c).length) };
}

/** Those on the hire board the tutorial recommends: the only ones it lets you hire. */
const recommendedHires = (c: Campaign) => c.forHire.filter((x) => c.tutorial?.hires.includes(x.hero.id));

/**
 * Keep someone recommended on the hire board for every hire the tutorial still needs, whoever has been hired,
 * dismissed or moved on in the meantime.
 */
export function stockTutorialBoard(c: Campaign): void {
  const t = c.tutorial;
  if (t?.step !== 'hire') return;
  const need = stillToHire(c);
  const board = recommendedHires(c);
  const thinkerHere = board.some((x) => thinks(x.hero));
  // Anyone besides whoever would be the Thinker can fight.
  const others = board.length - (need.thinker && thinkerHere ? 1 : 0);
  const wanted = [...(need.thinker && !thinkerHere ? [investigator] : []), ...Array.from({ length: Math.max(0, need.hands - others) }, () => fighter)];
  if (!wanted.length) return;
  const rng = campaignRng(c);
  for (const fits of wanted) t.hires.push(recommend(c, rng, fits));
}

/** The least it will cost to finish setting up: whoever is still to hire, of those recommended, and the goggles. */
export function stillToPay(c: Campaign): number {
  let cost = c.gear.some((g) => g.gear === GOGGLES) ? 0 : gearCost(gearKind(GOGGLES)!);
  if (c.tutorial?.step !== 'hire') return cost;
  const need = stillToHire(c);
  const board = recommendedHires(c).sort((a, b) => a.cost - b.cost);
  const thinker = need.thinker ? board.find((x) => thinks(x.hero)) : undefined;
  if (thinker) cost += thinker.cost;
  for (const x of board.filter((y) => y !== thinker).slice(0, need.hands)) cost += x.cost;
  return cost;
}

/**
 * Until the squad is set up, if you can't afford to finish (you hired someone dear, bought something else, or let the
 * days go by), your backers make up the difference, and a day's upkeep so nobody walks out in the meantime. Returns
 * how much they put in.
 */
export function backTutorial(c: Campaign): number {
  const step = c.tutorial?.step;
  if (step !== 'hire' && step !== 'investigate' && step !== 'gear') return 0;
  const short = stillToPay(c) + totalUpkeep(c) - c.renown;
  if (short <= 0) return 0;
  c.renown += short;
  news(c, `Your backers chipped in ◆ ${short} so you could finish setting up.`, 'info');
  return short;
}

const goggled = (c: Campaign, h: Hero): boolean => kitFor(c, h.id).some((g) => g.gear === GOGGLES);
/** Is anyone in the squad that would deploy today wearing goggles? */
export const squadGoggled = (c: Campaign): boolean => defaultSquad(c).some((h) => goggled(c, h));

/** Who the goggles are for: whoever has them on already, or else the superhuman, unless their hands are full of gadgets. */
export function gogglesFor(c: Campaign): Hero | undefined {
  const squad = defaultSquad(c);
  const superhuman = firstSuperhuman(c);
  const free = (h: Hero) => kitFor(c, h.id).length < MAX_KIT;
  return squad.find((h) => goggled(c, h)) ?? (superhuman && squad.includes(superhuman) && free(superhuman) ? superhuman : squad.find(free));
}

/**
 * The squad that would deploy today and what they'd carry. If nobody in it has goggles on yet, `wearer` is counted
 * as wearing a pair, as the tutorial is about to have them do, so the first fight can be found in the meantime.
 */
export function squadKit(c: Campaign, wearer?: Hero): { hero: Hero; kit: Power[] }[] {
  const squad = defaultSquad(c);
  const lend = !squad.some((h) => goggled(c, h)) && wearer;
  return squad.map((hero) => ({ hero, kit: [...kitFor(c, hero.id), ...(hero === lend ? [gearPower(gearKind(GOGGLES)!, GOGGLES)] : [])] }));
}

// ------------------------------------------------------------------ the first fight

/** Everything the simulator needs to play out the first fight against each crew it could be. */
export interface Trial {
  setup: Omit<BattleSetup, 'seed' | 'enemy'>;
  /** The crews it could be, toughest first. */
  crews: Hero[][];
  /** The rival crew they're fighting over the turf, whichever crew it is. */
  rivals: Hero[];
  /** Battle seeds to play each crew out with. The real fight uses the first. */
  seeds: number[];
}

/** The first fight, planned but not yet on the map: which crew it is is up to the simulator. */
export interface FirstFight {
  sighting: ThreatSighting;
  faction?: Faction;
  trial: Trial;
}

/** How many times each crew is played out. */
const TRIALS = 4;

/**
 * A turf war on the patch of the gang your Thinker is looking into (or failing that, the city's most notorious), with
 * a few goons from the nearest other gang, against the squad that would deploy today, kit, car and all, with goggles
 * on `wearer` if nobody has them on yet.
 */
export function planFirstFight(c: Campaign, wearer?: Hero): FirstFight {
  const rng = campaignRng(c);
  const thinker = hiredThinker(c);
  const lead = thinker && assignedLead(c, thinker.id);
  const faction = factionById(c, lead?.sourceFactionId) ?? [...c.factions].sort((a, b) => b.notoriety - a.notoriety)[0];
  const near = faction ? landPoint(c.worldSeed, rng, turfRadius(c, faction), faction.x, faction.y) : landPoint(c.worldSeed, rng, 3_000);
  const rival = c.factions.filter((g) => g !== faction).sort((a, b) => Math.hypot(a.x - near.x, a.y - near.y) - Math.hypot(b.x - near.x, b.y - near.y))[0];
  const { crime, at, civilians } = planCrime(c.worldSeed, rng, near, 'turf-war');
  let superhuman = generateHero(rng, 3);
  for (let i = 0; i < 5 && nameTaken(c, superhuman.name); i++) superhuman = generateHero(rng, 3);
  const goons = (n: number, rating: number) => Array.from({ length: n }, () => generateMook(rng, rating));
  const rivals = goons(2, 3);
  const sighting: ThreatSighting = {
    id: `s${c.nonce++}`, kind: 'threat', x: at.x, y: at.y, expires: c.day + 3, found: true, factionId: faction?.id,
    crime: crime.text, act: crime.id, civilians, rival: { factionId: rival?.id, ids: rivals.map((h) => h.id) },
    threat: {
      name: '', tier: 0, members: [], reward: 0,
      desc: `Reported ${crime.text}${rival ? ` with the ${rival.name}` : ''} in ${placeName(at.x, at.y, c.worldSeed)}${civilianNote(crime, civilians)}.`,
    },
  };
  const player = squadKit(c, wearer);
  return {
    sighting,
    faction,
    trial: {
      setup: {
        worldSeed: c.worldSeed,
        center: { x: at.x, y: at.y },
        player,
        scars: { hits: liveHits(c.damage, c.day), craters: liveCraters(c.damage, c.day), fields: liveFields(c.damage, c.day) },
        scene: battleScene(sighting, turfCrews(c, sighting)),
        rides: defaultRides(c, player.length),
      },
      rivals,
      crews: [[superhuman, ...goons(2, 3)], [superhuman, ...goons(1, 3)], goons(3, 3), goons(2, 3), goons(3, 2), goons(2, 2), goons(1, 2)],
      seeds: Array.from({ length: TRIALS }, (_, i) => hashStr(`${sighting.id}:first fight:${i}`)),
    },
  };
}

/**
 * Let both sides' AIs fight it out. Did the squad win? Anyone can go down along the way, so long as they do; but a
 * first fight shouldn't drag on. The squad's AI plays its whole side at once, or `oneByOne`, in the order of the squad
 * list, the way you'd press Auto.
 */
function squadWins(b: Battle, oneByOne: boolean, turns = 20): boolean {
  while (b.winner === null && b.turn < turns) {
    if (b.active === 0 && oneByOne) {
      for (const u of b.units.filter((x) => x.team === 0 && !x.down)) if (b.winner === null && !u.down) runUnit(b, u);
    } else {
      for (const _ of aiTurn(b, b.active)) { /* drain */ }
    }
    if (b.winner === null) beginTurn(b, b.active === 0 ? 1 : 0);
  }
  return b.winner === 0;
}

/**
 * How many times each crew is played out: every seed both ways round, since a superhuman who's fragile until they've
 * transformed can win one way and lose the other, and whoever's playing it might do things in either order.
 */
export const playouts = (t: Trial): number => t.seeds.length * 2;

/** Play the first fight out against one of the crews, the `k`th way. Did the squad win? */
export const trialWon = (t: Trial, crew: number, k: number): boolean =>
  squadWins(createBattle({ ...t.setup, seed: t.seeds[k >> 1], enemy: [...t.crews[crew].map((hero) => ({ hero, crew: 0 })), ...t.rivals.map((hero) => ({ hero, crew: 1 }))] }), (k & 1) === 1);

/**
 * Which crew the squad should face, given how each crew's `n` playouts have gone so far (true for won):
 * the toughest that the squad beat every time, once every tougher crew has beaten them at least once. If they all
 * have, the weakest. Null until that's settled.
 */
export function crewFrom(results: (boolean | undefined)[][], n: number): number | null {
  for (let i = 0; i < results.length; i++) {
    if (results[i].includes(false)) continue;
    return results[i].filter(Boolean).length === n ? i : null;
  }
  return results.length - 1;
}

/** Play the first fight out, toughest crew first, until it's settled which one the squad should face. */
export function judgeCrews(t: Trial): number {
  const results = t.crews.map((): boolean[] => []);
  for (;;) {
    const chosen = crewFrom(results, playouts(t));
    if (chosen !== null) return chosen;
    const crew = results.findIndex((r) => !r.includes(false));
    results[crew].push(trialWon(t, crew, results[crew].length));
  }
}

/** Put the first fight on the map, against the crew the simulator picked and their rivals. */
export function layOnFirstFight(c: Campaign, ff: FirstFight, crew: number): ThreatSighting {
  const { sighting: s, faction: f } = ff;
  const members = ff.trial.crews[crew];
  const { rivals } = ff.trial;
  const superhumans = members.filter((m) => !m.mook);
  for (const hero of superhumans) {
    c.villains.push({ hero, factionId: f?.id, notoriety: 0, beaten: 0, known: [], x: s.x, y: s.y });
    if (f) news(c, `A new superhuman, ${hero.name}, has been seen running with the ${f.name}.`, 'info', f);
  }
  const tier = Math.max(...members.map(heroTier), ...rivals.map(heroTier));
  const rng = campaignRng(c);
  const g = factionById(c, s.rival?.factionId);
  Object.assign(s.threat, {
    name: `${crewName(superhumans[0] ?? null, f, members.length, ', gone rogue')} vs ${crewName(null, g, rivals.length, '')}`,
    tier,
    members: [...members, ...rivals],
    reward: threatReward(rng, tier, f?.notoriety ?? 0) + threatReward(rng, Math.max(...rivals.map(heroTier)), g?.notoriety ?? 0),
  });
  c.sightings.push(s);
  if (c.tutorial) Object.assign(c.tutorial, { jobId: s.id, seed: ff.trial.seeds[0] });
  return s;
}
