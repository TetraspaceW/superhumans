// Where things happen in the city, and what the news calls those places.

import type { Rng } from '../core/rng';
import { strings } from '../i18n';
import { airportSite, inSite } from '../world/airport';
import { Zone, isWater, zoneOf } from '../world/city';

export interface Spot {
  x: number;
  y: number;
}

const LIMIT = 45_000;

/** A random point on dry land within `maxR` of (cx, cy). */
export function landPoint(seed: number, rng: Rng, maxR: number, cx = 0, cy = 0): Spot {
  for (let i = 0; i < 200; i++) {
    const r = maxR * Math.sqrt(rng.next());
    const a = rng.next() * Math.PI * 2;
    const x = Math.round(cx + Math.cos(a) * r);
    const y = Math.round(cy + Math.sin(a) * r);
    if (Math.abs(x) < LIMIT && Math.abs(y) < LIMIT && !isWater(x, y, seed)) return { x, y };
  }
  return { x: Math.round(cx), y: Math.round(cy) };
}

/** "downtown", "the airport", "the northern suburbs", "the south-western outskirts". North is up the map (−y). */
export function placeName(x: number, y: number, seed: number): string {
  const { places } = strings;
  if (Math.hypot(x, y) < 4_000) return places.downtown;
  const ap = airportSite(seed);
  if (ap && inSite(ap, x, y)) return places.airport;
  const dir = places.dirs[Math.round(Math.atan2(-y, x) / (Math.PI / 4) + 8) % 8];
  const zone = zoneOf(x, y, seed);
  return places.area(dir, zone === Zone.Core ? places.innerCity : zone === Zone.Suburb ? places.suburbs : places.outskirts);
}
