import { hash2 } from '../core/rng';

function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Fractal noise in [0,1]. Octaves finer than `minWl` metres are replaced by their mean. */
export function fbm(x: number, y: number, seed: number, wl: number, minWl: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * (wl >= minWl ? vnoise(x / wl + o * 17.3, y / wl - o * 9.1, seed + o * 131) : 0.5);
    norm += amp;
    amp *= 0.5;
    wl *= 0.5;
  }
  return sum / norm;
}

/** Distance from coordinate `c` to the nearest multiple of `period`. */
export function gridDist(c: number, period: number): number {
  const m = ((c % period) + period) % period;
  return m < period - m ? m : period - m;
}
