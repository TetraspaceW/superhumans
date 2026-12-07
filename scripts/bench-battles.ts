// Times whole AI-vs-AI battles and prints a checksum of every log and final position, so an
// optimisation can be checked to leave the game's behaviour unchanged. bun scripts/bench-battles.ts [battles] [first seed]
import { makeRng, hashStr } from '../src/core/rng';
import { generateHero, generateThreat } from '../src/core/generate';
import { aiTurn } from '../src/battle/ai';
import { beginTurn, createBattle } from '../src/battle/rules';

const N = Number(process.argv[2] ?? 40);
const first = Number(process.argv[3] ?? 1);
let sum = 0;
let worst = 0;
let worstSeed = 0;
const t0 = performance.now();
for (let seed = first; seed < first + N; seed++) {
  const s0 = performance.now();
  const rng = makeRng(seed * 77);
  const tier = 1 + (seed % 10);
  const player = Array.from({ length: rng.int(2, 4) }, () => ({ hero: generateHero(rng, tier) }));
  const enemy = generateThreat(rng, tier).members.map((hero) => ({ hero }));
  const b = createBattle({ worldSeed: 1234, seed, center: { x: 1000, y: 500 }, player, enemy });
  while (b.winner === null && b.turn < 80) {
    for (const _ of aiTurn(b, b.active)) { /* drain */ }
    if (b.winner !== null) break;
    beginTurn(b, b.active === 0 ? 1 : 0);
  }
  const ms = performance.now() - s0;
  if (ms > worst) [worst, worstSeed] = [ms, seed];
  const state = b.units.map((u) => `${u.id}@${u.x},${u.y}:${u.health.toFixed(6)}:${u.down}`).join(';');
  sum = (Math.imul(sum, 31) + hashStr(`${b.log.join('\n')}|${state}|${b.city.hits.length}|${b.winner}|${b.turn}`)) >>> 0;
}
console.log(`battles ${N}: ${(performance.now() - t0).toFixed(0)} ms, worst ${worst.toFixed(0)} ms (seed ${worstSeed}), checksum ${sum}`);
