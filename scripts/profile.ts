// Times AI unit turns to find slow pathfinding cases. bun scripts/profile.ts [battles]
import { makeRng } from '../src/core/rng';
import { generateHero, generateThreat } from '../src/core/generate';
import { powerTitle } from '../src/core/powers';
import { runUnit } from '../src/battle/ai';
import { beginTurn, createBattle, unitStats } from '../src/battle/rules';

const N = Number(process.argv[2] ?? 6);
const slow: string[] = [];
let total = 0;
for (let seed = 1; seed <= N; seed++) {
  const rng = makeRng(seed * 77);
  const tier = 1 + (seed % 10);
  const player = Array.from({ length: rng.int(2, 4) }, () => ({ hero: generateHero(rng, tier) }));
  const enemy = generateThreat(rng, tier).members.map((hero) => ({ hero }));
  const t0 = performance.now();
  const b = createBattle({ worldSeed: 1234, seed, center: { x: 1000, y: 500 }, player, enemy });
  const setup = performance.now() - t0;
  while (b.winner === null && b.turn < 40) {
    for (const u of b.units.filter((x) => x.team === b.active && !x.down)) {
      if (performance.now() - t0 > 60_000) { console.log(`seed ${seed} TIMEOUT at turn ${b.turn}`); b.winner = 0; break; }
      const s = performance.now();
      runUnit(b, u);
      const ms = performance.now() - s;
      total += ms;
      if (ms > 1000) console.log(`  slow ${ms.toFixed(0)} ms ${u.name} [${u.powers.map(powerTitle).join(", ")}]`);
      if (ms > 200) slow.push(`${ms.toFixed(0)} ms seed ${seed} turn ${b.turn} ${u.name} move ${unitStats(u).move} [${u.powers.map(powerTitle).join(', ')}]`);
    }
    if (b.winner !== null) break;
    beginTurn(b, b.active === 0 ? 1 : 0);
  }
  console.log(`seed ${seed} tier ${tier} (${((performance.now() - t0) / 1000).toFixed(1)} s): setup ${setup.toFixed(0)} ms, turns ${b.turn}, winner ${b.winner}, hits ${b.city.hits.length}`);
}
console.log(`total AI ${total.toFixed(0)} ms`);
console.log(slow.slice(0, 20).join('\n'));
