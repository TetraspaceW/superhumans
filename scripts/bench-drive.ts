// Times the tutorial's first-fight playouts, where the squad drives to the fight, and prints a checksum of every log
// and final position, so an optimisation of driving can be checked to leave the game's behaviour unchanged.
// bun scripts/bench-drive.ts [cities] [first seed]
import { startFactionInvestigation } from '../src/campaign/arcs';
import { buyGear, campaignRng, hireHuman, newCampaign, populateCity } from '../src/campaign/state';
import { GOGGLES, hiredThinker, planFirstFight, recommended, tutorialHires, tutorialStarters } from '../src/campaign/tutorial';
import { hashStr } from '../src/core/rng';
import { aiTurn, runUnit } from '../src/battle/ai';
import { beginTurn, createBattle } from '../src/battle/rules';

const N = Number(process.argv[2] ?? 4);
const first = Number(process.argv[3] ?? 1);
let sum = 0;
let worst = 0;
let worstSeed = 0;
const t0 = performance.now();
for (let seed = first; seed < first + N; seed++) {
  const c = newCampaign(seed);
  c.tutorial = { step: 'hero', hires: [] };
  c.roster.push(tutorialStarters(c).find(recommended)!);
  populateCity(c);
  c.tutorial.hires = tutorialHires(c);
  for (const id of c.tutorial.hires) hireHuman(c, c.forHire.find((x) => x.hero.id === id)!);
  startFactionInvestigation(c, campaignRng(c), c.factions[0].id, hiredThinker(c)!.id);
  c.equip[buyGear(c, GOGGLES)!.id] = c.roster[0].id;
  const { trial } = planFirstFight(c);
  const s0 = performance.now();
  // The toughest crew and the weakest, the first seed each way round, as the tutorial plays them.
  for (const crew of new Set([0, trial.crews.length - 1])) {
    for (const oneByOne of [false, true]) {
      const b = createBattle({ ...trial.setup, seed: trial.seeds[0], enemy: trial.crews[crew].map((hero) => ({ hero })) });
      while (b.winner === null && b.turn < 20) {
        if (b.active === 0 && oneByOne) {
          for (const u of b.units.filter((x) => x.team === 0 && !x.down)) if (b.winner === null && !u.down) runUnit(b, u);
        } else {
          for (const _ of aiTurn(b, b.active)) { /* drain */ }
        }
        if (b.winner === null) beginTurn(b, b.active === 0 ? 1 : 0);
      }
      const state = b.units.map((u) => `${u.id}@${u.x},${u.y}:${u.facing ?? ''}:${u.speed ?? ''}:${u.health.toFixed(6)}:${u.down}`).join(';');
      sum = (Math.imul(sum, 31) + hashStr(`${b.log.join('\n')}|${state}|${b.city.hits.length}|${b.winner}|${b.turn}`)) >>> 0;
    }
  }
  const ms = performance.now() - s0;
  if (ms > worst) [worst, worstSeed] = [ms, seed];
}
console.log(`cities ${N}: ${(performance.now() - t0).toFixed(0)} ms, worst ${worst.toFixed(0)} ms (city ${worstSeed}), checksum ${sum}`);
