// Times the route previews for a walker with a 3 km move: findPath to random spots in its move square, from
// a start in the core, the suburbs and the countryside, for a wall-smashing Brute and for someone who goes
// round. With REF=1, also checks each spot with much bigger searches, to count routes that were missed and
// how much dearer the routes found are than the cheapest (where a million-cell search can find it).
// bun scripts/bench-paths.ts [spots per start] [world seed]
import { CityState } from '../src/battle/structures';
import { findPath, GRASS_COST, stepCost, type MoveProfile } from '../src/battle/nav';
import { makeRng } from '../src/core/rng';
import { ORDERS } from '../src/battle/rules';
import { blockZone, BLOCK, Zone } from '../src/world/city';

const N = Number(process.argv[2] ?? 60);
const seed = Number(process.argv[3] ?? 1234);
const REF = !!process.env.REF;
const MOVE = 3000;
const city = new CityState(seed);
const profs: [string, MoveProfile][] = [['brute', { fly: false, aquatic: false, breakPower: 1e9 }], ['walker', { fly: false, aquatic: false, breakPower: 0 }]];

/** Open ground, paved or not. */
const dry = (x: number, y: number): boolean => {
  const k = stepCost(city, profs[1][1], x, y);
  return k === 1 || k === GRASS_COST;
};

/** Corner of the first dry block of the zone along a spiral out from (x, y). */
function findZone(z: Zone, x: number, y: number): { x: number; y: number } {
  for (let r = 0; r < 200; r++) {
    for (let k = 0; k < 8 * r + 1; k++) {
      const bx = Math.floor(x / BLOCK) + Math.round(r * Math.cos((k / (8 * r + 1)) * 2 * Math.PI));
      const by = Math.floor(y / BLOCK) + Math.round(r * Math.sin((k / (8 * r + 1)) * 2 * Math.PI));
      if (blockZone(bx, by, seed) === z && dry(bx * BLOCK + 2, by * BLOCK + 2)) return { x: bx * BLOCK + 2, y: by * BLOCK + 2 };
    }
  }
  throw new Error(`no zone ${z}`);
}

const pct = (xs: number[], q: number): number => xs[Math.min(xs.length - 1, Math.floor(q * xs.length))] ?? 0;
const starts: [string, { x: number; y: number }][] = [['core', findZone(Zone.Core, 3000, 2000)], ['suburb', findZone(Zone.Suburb, 9000, 5000)], ['rural', findZone(Zone.Rural, 20000, 15000)]];
let total = 0;
for (const [pname, prof] of profs) {
  for (const [zname, a] of starts) {
    const rng = makeRng(seed);
    const times: number[] = [];
    let found = 0;
    let reachable = 0;
    let missed = 0;
    let extra = 0;
    let compared = 0;
    let walls = 0;
    let bestWalls = 0;
    for (let n = 0; n < N; n++) {
      let g = { x: 0, y: 0 };
      do g = { x: a.x + rng.int(-MOVE, MOVE), y: a.y + rng.int(-MOVE, MOVE) };
      while (!dry(g.x, g.y));
      const t = performance.now();
      const r = findPath(city, prof, a, g, MOVE, ORDERS);
      const ms = performance.now() - t;
      times.push(ms);
      total += ms;
      if (r) found++;
      if (!REF) continue;
      const best = findPath(city, prof, a, g, MOVE, { nodeLimit: 1_000_000 });
      if (!best && !findPath(city, prof, a, g, MOVE, { exactNodes: 100_000, nodeLimit: 2_000_000 })) continue;
      reachable++;
      if (!r) missed++;
      else if (best) {
        compared++;
        extra += r.cost / best.cost - 1;
        walls += r.breaks.length;
        bestWalls += best.breaks.length;
      }
    }
    times.sort((p, q) => p - q);
    const refNote = REF ? ` | reachable ${reachable}, missed ${missed}, +${((100 * extra) / Math.max(1, compared)).toFixed(1)}% dearer than the cheapest, smashing ${walls} walls to its ${bestWalls}` : '';
    console.log(`${pname.padEnd(6)} ${zname.padEnd(6)} found ${String(found).padStart(3)}/${N} | ms p50 ${pct(times, 0.5).toFixed(1).padStart(5)} p95 ${pct(times, 0.95).toFixed(1).padStart(5)} max ${times[times.length - 1].toFixed(1).padStart(6)}${refNote}`);
  }
}
console.log(`total ${total.toFixed(0)} ms`);
