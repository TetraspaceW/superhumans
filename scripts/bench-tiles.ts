// Times terrain tile rendering at the zoom levels the map uses. bun scripts/bench-tiles.ts [reps]
// Prints ms per 128×128 tile per level and a checksum, so a speed-up can be checked to draw the same pixels.
import { renderTile } from '../src/world/terrain';

const reps = Number(process.argv[2] ?? 1);
const TILE = 128;
const seed = 1234;
const buf = new Uint8ClampedArray(TILE * TILE * 4);
// Places worth sampling: downtown, suburbs, the ring road, countryside, the coast.
const spots = [
  [600, 400], [9_000, -6_000], [14_000, 200], [-30_000, 25_000], [45_000, -40_000], [-3_000, 12_000],
];
let total = 0;
let sum = 0;
const levels = [9, 8, 6, 4, 2, 0, -1, -2, -3, -4, -6];
// Warm up the JIT (and the block caches, as a worker that has been running would have) before timing.
for (const k of levels) for (const [x, y] of spots) renderTile(buf, Math.floor(x / (TILE * 2 ** k)) * TILE * 2 ** k, Math.floor(y / (TILE * 2 ** k)) * TILE * 2 ** k, 2 ** k, TILE, seed);
for (const k of levels) {
  const span = TILE * 2 ** k;
  let n = 0;
  const t0 = performance.now();
  for (let r = 0; r < reps; r++) {
    for (const [x, y] of spots) {
      for (let j = 0; j < 2; j++) {
        for (let i = 0; i < 2; i++) {
          const tx = Math.floor(x / span) + i;
          const ty = Math.floor(y / span) + j;
          renderTile(buf, tx * span, ty * span, 2 ** k, TILE, seed);
          n++;
          if (r === 0) for (let p = 0; p < buf.length; p += 97) sum = (sum * 31 + buf[p]) >>> 0;
        }
      }
    }
  }
  const ms = performance.now() - t0;
  total += ms;
  console.log(`k=${String(k).padStart(3)}  ${(ms / n).toFixed(2).padStart(7)} ms/tile`);
}
console.log(`total ${total.toFixed(0)} ms  checksum ${sum}`);
