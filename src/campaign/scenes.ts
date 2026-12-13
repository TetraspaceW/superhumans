// Crime scenes. Every job happens somewhere in particular: a bank downtown, a house in the suburbs, the
// waterfront. When you turn up the crew is there in the middle of it, along with whoever they've caught up in it.

import type { SceneSetup } from '../battle/rules';
import { CRIMES, type Crime, type Hero, type Venue } from '../core/generate';
import { hashStr, makeRng, type Rng } from '../core/rng';
import { BLOCK, buildingAt, buildingsInBlock, isWater, type Building } from '../world/city';
import type { Spot } from './places';
import type { ThreatSighting } from './state';

/** How far a crew will go from where it works to find the right kind of place. */
const SEARCH = 1_500;

const FITS: Record<Exclude<Venue, 'open' | 'shore'>, (b: Building) => boolean> = {
  tower: (b) => !b.house,
  house: (b) => b.house,
  building: () => true,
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

/** The middle of the nearest building that suits, searching outward block by block. */
function buildingNear(seed: number, near: Spot, fits: (b: Building) => boolean): Spot | null {
  const bx = Math.floor(near.x / BLOCK);
  const by = Math.floor(near.y / BLOCK);
  for (let r = 0; r <= SEARCH / BLOCK; r++) {
    let best: Spot | null = null;
    let bestD = Infinity;
    for (const [x, y] of ring(bx, by, r)) {
      for (const b of buildingsInBlock(x, y, seed)) {
        if (!fits(b)) continue;
        const mid = { x: Math.floor((b.x0 + b.x1) / 2), y: Math.floor((b.y0 + b.y1) / 2) };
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

function venueNear(seed: number, venue: Venue, near: Spot): Spot | null {
  if (venue === 'open') return openNear(seed, near);
  if (venue === 'shore') return shoreNear(seed, near);
  return buildingNear(seed, near, FITS[venue]);
}

export interface CrimePlan {
  crime: Crime;
  /** Where it happens: the middle of the building, or the spot in the open. */
  at: Spot;
  /** How many civilians are caught up in it. */
  civilians: number;
}

/** Every crime one crew can pull alone, in a random order, the likelier ones (by weight) nearer the front. */
const byOdds = (rng: Rng): Crime[] =>
  CRIMES.map((k) => [k, -Math.log(1 - rng.next()) / (k.weight ?? 1)] as const)
    .filter(([k]) => !k.rivals)
    .sort((a, b) => a[1] - b[1])
    .map(([k]) => k);

/**
 * A job a crew working around `near` could pull, and exactly where. Downtown that's mostly banks and offices,
 * in the suburbs houses and corner shops, out in the country whatever can be done in the open. `only` picks the
 * crime (by id) rather than leaving it to chance.
 */
export function planCrime(seed: number, rng: Rng, near: Spot, only?: string): CrimePlan {
  const options = only ? CRIMES.filter((k) => k.id === only) : byOdds(rng);
  for (const crime of options) {
    const at = venueNear(seed, crime.venue, near);
    if (at) return { crime, at, civilians: rng.int(...crime.count) };
  }
  // Only when a crime was asked for by name and there's nowhere for it: pull it off in the street.
  const crime = options[0] ?? CRIMES[0];
  return { crime, at: openNear(seed, near), civilians: rng.int(...crime.count) };
}

/** " (4 hostages)", to follow what they're doing. */
export function civilianNote(crime: Crime, n: number): string {
  if (!n) return '';
  return ` (${n} ${crime.held ? 'hostage' : 'bystander'}${n === 1 ? '' : 's'}${crime.held ? '' : ' caught up in it'})`;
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
  const who = [...new Set(civilians.map((x) => x.toLowerCase()))].join(' and ');
  const named = crews?.length === 2 && crews.every(Boolean);
  const locked = crime.vehicle && n ? ` The ${who} ${n === 1 ? 'has' : 'have'} locked themselves inside ${crime.place} while the villains try to break in.` : '';
  return {
    indoors: crime.venue !== 'open' && crime.venue !== 'shore',
    label: crime.place,
    civilians,
    held: crime.held,
    brief: `Caught in the act: ${named ? `the ${crews![0]} and the ${crews![1]} ` : ''}${crime.text}${civilianNote(crime, n)}.${locked} They haven't seen you yet.`,
    vehicle: crime.vehicle,
    crews,
  };
}
