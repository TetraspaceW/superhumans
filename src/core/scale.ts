// Ratings are a logarithmic scale. Every distance and quantity in the game is
// derived from a rating through these functions, which is why a Mover 2 and a
// Mover 10 differ by four orders of magnitude and the map needs a zoomable grid.

/** Geometric interpolation: rating 0 → at0, rating 10 → at10. */
export const geo = (s: number, at0: number, at10: number): number => at0 * Math.pow(at10 / at0, s / 10);

/** Metres a unit can move in one turn. Rating 0 is an ordinary human running flat out. */
export const moveRange = (s: number): number => Math.round(geo(Math.max(0, s), 25, 100_000));
/** How long a combat round lasts: about as long as it takes an ordinary human to run 25 m flat out (22 km/h). */
export const ROUND_SECONDS = 4;
/** Metres covered in one round at a speed in km/h. */
export const perTurn = (kmh: number): number => Math.round((kmh / 3.6) * ROUND_SECONDS);
export const blastRange = (s: number): number => Math.round(geo(s, 10, 50_000));
export const shakeRange = (s: number): number => Math.round(geo(s, 6, 25_000));
export const shakeRadius = (s: number): number => Math.max(1, Math.round(geo(s, 1.5, 10_000)));
export const trumpRange = (s: number): number => Math.round(geo(s, 15, 30_000));
export const visionRange = (thinker: number): number => geo(thinker, 600, 100_000);
/** How far away a hero's presence can be felt. Loud powers are seen from far away. */
export const signatureRange = (maxRating: number): number => geo(maxRating, 30, 30_000);
export const knockbackDist = (s: number): number => geo(s, 1, 20_000);

/** Raw damage of an attack at a rating: ×√10 per step. */
export const damageFor = (s: number): number => Math.pow(10, s / 2);
/** Hit points at a durability rating: four same-rated hits to take down. */
export const hpFor = (dur: number): number => Math.round(4 * Math.pow(10, dur / 2));

/** Cosmetic crater left by a hit. A rating-10 punch leaves a ~400 m crater. */
export const craterRadius = (s: number): number => (s < 4 ? 0 : 0.4 * Math.pow(10, (s - 4) / 2));

export const REGION_HALF = 50_000; // the playable region is 100 km × 100 km

export interface GridLevel {
  level: number;
  size: number; // metres per cell
  name: string;
}

export const GRID_LEVELS: GridLevel[] = [
  { level: 0, size: 1, name: "Arm's reach" },
  { level: 1, size: 10, name: 'Street' },
  { level: 2, size: 100, name: 'Block' },
  { level: 3, size: 1_000, name: 'District' },
  { level: 4, size: 10_000, name: 'City' },
  { level: 5, size: 100_000, name: 'Region' },
];

export function formatMeters(m: number): string {
  const a = Math.abs(m);
  if (a >= 10_000) return `${Math.round(m / 1000)} km`;
  if (a >= 1_000) return `${(m / 1000).toFixed(1).replace(/\.0$/, '')} km`;
  if (a >= 10) return `${Math.round(m)} m`;
  if (a >= 1) return `${m.toFixed(1).replace(/\.0$/, '')} m`;
  return `${Math.round(m * 100)} cm`;
}

export function formatNum(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return `${Math.round(n)}`;
}

/** Chebyshev distance: the grid metric (diagonal steps cost the same as straight). */
export const cheb = (ax: number, ay: number, bx: number, by: number): number =>
  Math.max(Math.abs(ax - bx), Math.abs(ay - by));
