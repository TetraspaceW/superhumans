// Batch-simulate AI vs AI battles to eyeball pacing and balance.
// bun scripts/sim.ts [battles] [showLogSeed]
import { makeRng } from '../src/core/rng';
import { generateHero, generateThreat } from '../src/core/generate';
import { powerTitle } from '../src/core/powers';
import { aiTurn } from '../src/battle/ai';
import { beginTurn, createBattle, dist } from '../src/battle/rules';

const N = Number(process.argv[2] ?? 200);
const show = Number(process.argv[3] ?? 5);
const turns: number[] = [];
let wins = 0, timeouts = 0;
for (let seed = 1; seed <= N; seed++) {
  const rng = makeRng(seed * 77);
  const tier = 1 + (seed % 10);
  const player = Array.from({ length: rng.int(2, 4) }, () => ({ hero: generateHero(rng, tier) }));
  const enemy = generateThreat(rng, tier).members.map((hero) => ({ hero }));
  const b = createBattle({ worldSeed: 1234, seed, center: { x: 1000, y: 500 }, player, enemy });
  const startD = dist(b.units[0], b.units[b.units.length - 1]);
  while (b.winner === null && b.turn < 80) {
    for (const _ of aiTurn(b, b.active)) { /* drain */ }
    if (b.winner !== null) break;
    beginTurn(b, b.active === 0 ? 1 : 0);
  }
  turns.push(b.turn);
  if (b.winner === 0) wins++;
  if (b.winner === null) timeouts++;
  if (seed === show) {
    console.log(`--- seed ${seed}, tier ${tier}, start separation ${startD} m`);
    for (const u of b.units) console.log(`  [${u.team}] ${u.name} (${u.kind}): ${u.powers.map(powerTitle).join(', ')}`);
    console.log(b.log.slice(0, 60).map((l) => '  ' + l).join('\n'));
  }
}
turns.sort((a, b) => a - b);
console.log(`battles ${N}: player-side wins ${wins}, timeouts ${timeouts}, turns median ${turns[N >> 1]} p90 ${turns[Math.floor(N * 0.9)]}`);
