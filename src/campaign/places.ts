// Where things happen in the city, and what the news calls those places.

import type { Rng } from '../core/rng';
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

const DIRS = ['eastern', 'north-eastern', 'northern', 'north-western', 'western', 'south-western', 'southern', 'south-eastern'];

/** "downtown", "the northern suburbs", "the south-western outskirts". North is up the map (−y). */
export function placeName(x: number, y: number, seed: number): string {
  if (Math.hypot(x, y) < 4_000) return 'downtown';
  const dir = DIRS[Math.round(Math.atan2(-y, x) / (Math.PI / 4) + 8) % 8];
  const zone = zoneOf(x, y, seed);
  return `the ${dir} ${zone === Zone.Core ? 'inner city' : zone === Zone.Suburb ? 'suburbs' : 'outskirts'}`;
}
