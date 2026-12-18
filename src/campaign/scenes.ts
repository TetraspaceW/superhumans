// Crime scenes. Every job happens somewhere in particular: a bank downtown, a house in the suburbs, the
// waterfront. When you turn up the crew is there in the middle of it, along with whoever they've caught up in it.

import type { SceneSetup } from '../battle/rules';
import { AIRPORT_CRIMES, AIRPORT_SHARE, CRIMES, OUTDOORS, TOWN_CRIMES, canPull, type Crime, type Hero, type Venue } from '../core/generate';
import { hashStr, makeRng, type Rng } from '../core/rng';
import { strings } from '../i18n';
import { Ground, airportGround, airportSite, gateScenes, hangarScenes, type AirportSite } from '../world/airport';
import { BLOCK, blockDistrict, blockNoCurvedRoad, blockZone, buildingAt, buildingsInBlock, hospitals, hqBlock, isWater, onStreet, type Building } from '../world/city';
import { District, Zone } from '../world/geography';
import type { Spot } from './places';
import type { ThreatSighting } from './state';

/** How far a crew will go from where it works to find the right kind of place. */
const SEARCH = 1_500;

/** How far a crew will go for a hospital job: there are only a handful of hospitals, kilometres apart. */
const HOSPITAL_SEARCH = 4_000;
/** How far a crew will go to find a road to block. */
const ROAD_SEARCH = 400;

/**
 * Only the tissue-sample theft suits a hospital, and none of the crimes in town suits the airport's buildings: no bank
 * jobs in a hangar. Smugglers keep to the apron.
 */
const LANDMARK = new Set<Building['kind']>(['hospital', 'terminal', 'hangar', 'control']);

const FITS: Record<Exclude<Venue, 'open' | 'road' | 'shore' | 'hospital' | 'apron' | 'gates' | 'hangars'>, (b: Building) => boolean> = {
  tower: (b) => !b.house && !LANDMARK.has(b.kind),
  house: (b) => b.house,
  building: (b) => !LANDMARK.has(b.kind),
  warehouse: (b) => b.kind === 'warehouse',
};

/**
 * The blocks worth laying out to look for a venue's buildings, where only a few kinds of block have any: warehouses
 * are in the industrial district, or the sheds out of town by the slip roads, on blocks a curved road cuts across.
 */
const BLOCKS: Partial<Record<keyof typeof FITS, (bx: number, by: number, seed: number) => boolean>> = {
  warehouse: (bx, by, seed) =>
    blockDistrict(bx, by, seed) === District.Industrial || (blockZone(bx, by, seed) === Zone.Suburb && !blockNoCurvedRoad(bx, by, seed)),
};

/** The blocks on the square ring `r` blocks out from (bx, by). */
function* ring(bx: number, by: number, r: number): Generator<[number, number]> {
  if (r === 0) {
    yield [bx, by];
    return;
  }
  for (let i = -r; i <= r; i++) {
    yield [bx + i, by - r];
    yield [bx + i, by + r];
    if (Math.abs(i) < r) {
      yield [bx - r, by + i];
      yield [bx + r, by + i];
    }
  }
}

/** The middle of a building. */
const middle = (b: Building): Spot => ({ x: Math.floor((b.x0 + b.x1) / 2), y: Math.floor((b.y0 + b.y1) / 2) });

/**
 * The middle of the nearest building that suits, searching outward block by block (only those `blocks` passes, if
 * given). Nobody pulls a job in your HQ.
 */
function buildingNear(seed: number, near: Spot, fits: (b: Building) => boolean, blocks?: (bx: number, by: number, seed: number) => boolean): Spot | null {
  const bx = Math.floor(near.x / BLOCK);
  const by = Math.floor(near.y / BLOCK);
  const hq = hqBlock(seed);
  for (let r = 0; r <= SEARCH / BLOCK; r++) {
    let best: Spot | null = null;
    let bestD = Infinity;
    for (const [x, y] of ring(bx, by, r)) {
      if ((x === hq.bx && y === hq.by) || (blocks && !blocks(x, y, seed))) continue;
      for (const b of buildingsInBlock(x, y, seed)) {
        if (!fits(b)) continue;
        const mid = middle(b);
        const d = Math.hypot(mid.x - near.x, mid.y - near.y);
        if (d < bestD) [best, bestD] = [mid, d];
      }
    }
    if (best) return best;
  }
  return null;
}

/** Dry land at the water's edge near `near`, out of any building, if there's water close enough. */
function shoreNear(seed: number, near: Spot): Spot | null {
  if (isWater(near.x, near.y, seed)) return null;
  for (let r = 60; r <= 3_000; r *= 1.4) {
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const dx = Math.cos(a) * r;
      const dy = Math.sin(a) * r;
      if (!isWater(near.x + dx, near.y + dy, seed)) continue;
      // Close in on the shoreline, then step a few metres back onto land.
      let dry = 0;
      let wet = 1;
      while ((wet - dry) * r > 1) {
        const m = (dry + wet) / 2;
        if (isWater(near.x + dx * m, near.y + dy * m, seed)) wet = m;
        else dry = m;
      }
      const f = Math.max(0, dry - 4 / r);
      const p = { x: Math.round(near.x + dx * f), y: Math.round(near.y + dy * f) };
      if (!isWater(p.x, p.y, seed) && !buildingAt(p.x, p.y, seed)) return p;
    }
  }
  return null;
}

/** The middle of the main building of the nearest hospital, if there's one within reach. */
function hospitalNear(seed: number, near: Spot): Spot | null {
  let best: Spot | null = null;
  let bestD = HOSPITAL_SEARCH;
  for (const h of hospitals(seed)) {
    const main = buildingsInBlock(h.bx, h.by, seed)
      .filter((b) => b.kind === 'hospital')
      .sort((p, q) => (q.x1 - q.x0) * (q.y1 - q.y0) - (p.x1 - p.x0) * (p.y1 - p.y0))[0];
    if (!main) continue;
    const mid = middle(main);
    const d = Math.hypot(mid.x - near.x, mid.y - near.y);
    if (d < bestD) [best, bestD] = [mid, d];
  }
  return best;
}

/** Cars go here: a street or a road, not the runway, a car park or someone's yard. */
function onRoad(seed: number, x: number, y: number): boolean {
  if (!onStreet(x, y, seed) || buildingAt(x, y, seed) || isWater(x, y, seed)) return false;
  const g = airportGround(x + 0.5, y + 0.5, seed);
  return g === Ground.None || g === Ground.Road;
}

/** The nearest spot on a road near `near`, to block it, if there's one close enough. */
function roadNear(seed: number, near: Spot): Spot | null {
  for (let r = 0; r <= ROAD_SEARCH; r += 4) {
    const n = r ? Math.max(12, Math.ceil((2 * Math.PI * r) / 8)) : 1;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const p = { x: Math.round(near.x + Math.cos(a) * r), y: Math.round(near.y + Math.sin(a) * r) };
      if (onRoad(seed, p.x, p.y)) return p;
    }
  }
  return null;
}

/** Somewhere out on the street near `near`, rather than inside a building. */
function openNear(seed: number, near: Spot): Spot {
  for (let r = 0; r <= 240; r += 6) {
    for (let k = 0; k < (r ? 12 : 1); k++) {
      const a = (k / 12) * Math.PI * 2;
      const p = { x: Math.round(near.x + Math.cos(a) * r), y: Math.round(near.y + Math.sin(a) * r) };
      if (!buildingAt(p.x, p.y, seed) && !isWater(p.x, p.y, seed)) return p;
    }
  }
  return near;
}

/** The spots out at the airport for each of its venues. */
const AIRSIDE_SPOTS: Record<'apron' | 'gates' | 'hangars', (s: AirportSite) => Spot[]> = {
  gates: gateScenes,
  hangars: hangarScenes,
  apron: (s) => [...gateScenes(s), ...hangarScenes(s)],
};

/**
 * Out on the airport's apron, between the airliners at the gates or beside a hangar, wherever the crew works from:
 * there's only the one airport. Null if the region hasn't got one.
 */
function airsideNear(seed: number, rng: Rng, venue: 'apron' | 'gates' | 'hangars'): Spot | null {
  const ap = airportSite(seed);
  if (!ap) return null;
  const spots = AIRSIDE_SPOTS[venue](ap).filter((p) => !buildingAt(p.x, p.y, seed) && !isWater(p.x, p.y, seed));
  return spots.length ? rng.pick(spots) : null;
}

function venueNear(seed: number, rng: Rng, venue: Venue, near: Spot): Spot | null {
  if (venue === 'open') return openNear(seed, near);
  if (venue === 'road') return roadNear(seed, near);
  if (venue === 'shore') return shoreNear(seed, near);
  if (venue === 'hospital') return hospitalNear(seed, near);
  if (venue === 'apron' || venue === 'gates' || venue === 'hangars') return airsideNear(seed, rng, venue);
  return buildingNear(seed, near, FITS[venue], BLOCKS[venue]);
}

export interface CrimePlan {
  crime: Crime;
  /** Where it happens: the middle of the building, or the spot in the open. */
  at: Spot;
  /** How many civilians are caught up in it. */
  civilians: number;
}

/** `pool` in a random order, the likelier ones (by weight) nearer the front. */
const race = (rng: Rng, pool: readonly Crime[]): Crime[] =>
  pool
    .map((k) => [k, -Math.log(1 - rng.next()) / (k.weight ?? 1)] as const)
    .sort((a, b) => a[1] - b[1])
    .map(([k]) => k);

/**
 * The crimes one crew can pull alone, in the order it tries them until one has somewhere to happen: one time in
 * AIRPORT_SHARE the airport's first, by weight, then the rest; otherwise just the rest, by weight.
 */
export const crimeOrder = (rng: Rng): Crime[] =>
  rng.next() < AIRPORT_SHARE ? [...race(rng, AIRPORT_CRIMES), ...race(rng, TOWN_CRIMES)] : race(rng, TOWN_CRIMES);

/**
 * A job a crew working around `near` could pull, and exactly where. Downtown that's mostly banks and offices,
 * in the suburbs houses and corner shops, out in the country whatever can be done in the open. `crew`: who's pulling
 * it, so only what they could (canPull): no hacking without a Thinker or a Tinker, and nobody small-time at the
 * airport. Leave it out to consider everything. `only` picks the crime (by id) rather than leaving it to chance,
 * whoever the crew is.
 */
export function planCrime(seed: number, rng: Rng, near: Spot, only?: string, crew?: readonly Hero[]): CrimePlan {
  const options = only ? CRIMES.filter((k) => k.id === only) : crimeOrder(rng).filter((k) => !crew || canPull(k, crew));
  for (const crime of options) {
    const at = venueNear(seed, rng, crime.venue, near) ?? (crime.or ? venueNear(seed, rng, crime.or, near) : null);
    if (at) return { crime, at, civilians: rng.int(...crime.count) };
  }
  // Only when a crime was asked for by name and there's nowhere for it: pull it off in the street.
  const crime = options[0] ?? CRIMES[0];
  return { crime, at: openNear(seed, near), civilians: rng.int(...crime.count) };
}

/** " (4 hostages)", to follow what they're doing. */
export function civilianNote(crime: Crime, n: number): string {
  if (!n) return '';
  return strings.scenes.civilians(crime.held, n);
}

/** At a turf war, which crew `h` fights for: 0 for the one that pulled the job, 1 for their rivals. */
export const turfCrew = (s: ThreatSighting, h: Hero): number | undefined => (s.rival ? (s.rival.ids.includes(h.id) ? 1 : 0) : undefined);

/**
 * The crime a crew is in the middle of when you turn up, for the battle. Jobs from older saves have none. `crews`:
 * at a turf war, what the two crews are called.
 */
export function battleScene(s: ThreatSighting, crews?: string[]): SceneSetup | undefined {
  const crime = CRIMES.find((k) => k.id === s.act);
  if (!crime) return undefined;
  const rng = makeRng(hashStr(`${s.id}:scene`));
  const n = s.civilians ?? 0;
  const [first, ...rest] = crime.civilians;
  const civilians = Array.from({ length: n }, (_, i) => (i === 0 || !rest.length ? first : rng.pick(rest)));
  const named = crews?.length === 2 && crews.every(Boolean);
  const locked = crime.vehicle && n ? strings.scenes.locked(civilians, n, crime.place) : '';
  return {
    indoors: !OUTDOORS.has(crime.venue),
    label: crime.place,
    civilians,
    held: crime.held,
    brief: strings.scenes.brief(named ? crews! : null, crime.text, civilianNote(crime, n), locked, crime.alert),
    alerted: crime.alert,
    vehicle: crime.vehicle,
    crews,
  };
}
