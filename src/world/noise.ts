import { hash2 } from '../core/rng';

// The corner hashes of the lattice cell each seed (each octave of each field) last looked at.
// Neighbouring samples nearly always fall in the same cell of the coarser octaves.
const MEMO = 256;
const memoSeed = new Float64Array(MEMO).fill(NaN);
const memoIx = new Float64Array(MEMO);
const memoIy = new Float64Array(MEMO);
const memoCorners = new Float64Array(MEMO * 4);

function vnoise(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const u = fx * fx * (3 - 2 * fx);
  const v = fy * fy * (3 - 2 * fy);
  const m = seed & (MEMO - 1);
  const q = m * 4;
  if (memoSeed[m] !== seed || memoIx[m] !== ix || memoIy[m] !== iy) {
    memoSeed[m] = seed;
    memoIx[m] = ix;
    memoIy[m] = iy;
    memoCorners[q] = hash2(ix, iy, seed);
    memoCorners[q + 1] = hash2(ix + 1, iy, seed);
    memoCorners[q + 2] = hash2(ix, iy + 1, seed);
    memoCorners[q + 3] = hash2(ix + 1, iy + 1, seed);
  }
  const a = memoCorners[q];
  const b = memoCorners[q + 1];
  const c = memoCorners[q + 2];
  const d = memoCorners[q + 3];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/** Fractal noise in [0,1]. Octaves finer than `minWl` metres are replaced by their mean. */
export function fbm(x: number, y: number, seed: number, wl: number, minWl: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    if (wl < minWl) {
      const fullNorm = 1 - 1 / (1 << octaves);
      sum += 0.5 * (fullNorm - norm);
      return sum / fullNorm;
    }
    sum += amp * vnoise(x / wl + o * 17.3, y / wl - o * 9.1, seed + o * 131);
    norm += amp;
    amp *= 0.5;
    wl *= 0.5;
  }
  return sum / norm;
}

/**
 * Bound on how fast `fbm` with these settings can change: |fbm(p) − fbm(q)| ≤
 * slope × (|Δx| + |Δy|). Each octave is bilinear with smoothstep weights, whose
 * slope is at most 1.5 lattice values per cell; octaves below `minWl` are constant.
 */
export function fbmSlope(wl: number, minWl: number, octaves: number): number {
  let slope = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    if (wl >= minWl) slope += (amp * 1.5) / wl;
    norm += amp;
    amp *= 0.5;
    wl *= 0.5;
  }
  return slope / norm;
}

/** Distance from coordinate `c` to the nearest multiple of `period`. */
export function gridDist(c: number, period: number): number {
  // Not `%`: that's a call to fmod in V8, and this runs several times for every map sample.
  let m = c - Math.floor(c / period) * period;
  if (m < 0) m += period;
  else if (m >= period) m -= period;
  return m < period - m ? m : period - m;
}
