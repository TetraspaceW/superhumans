// Play the tutorial through for a run of cities, doing as it counsels, and print the first fight the simulator lays
// on for each and how long it took to choose. bun scripts/tutorial-fights.ts [cities] [first seed]
import { startFactionInvestigation } from '../src/campaign/arcs';
import { buyGear, campaignRng, defaultSquad, hireHuman, kitFor, newCampaign, populateCity } from '../src/campaign/state';
import {
  GOGGLES, hiredThinker, judgeCrews, layOnFirstFight, planFirstFight, recommended, tutorialHires, tutorialStarters,
} from '../src/campaign/tutorial';
import { heroTier, type Hero } from '../src/core/generate';
import { powerTitle } from '../src/core/powers';

const N = Number(process.argv[2] ?? 8);
const first = Number(process.argv[3] ?? 1);
const powers = (h: Hero) => h.powers.map(powerTitle).join(', ');
let total = 0;
let worst = 0;
for (let seed = first; seed < first + N; seed++) {
  const c = newCampaign(seed);
  c.tutorial = { step: 'hero', hires: [] };
  const choices = tutorialStarters(c);
  const hero = choices.find(recommended)!;
  c.roster.push(hero);
  populateCity(c);
  c.tutorial.hires = tutorialHires(c);
  for (const id of c.tutorial.hires) hireHuman(c, c.forHire.find((x) => x.hero.id === id)!);
  startFactionInvestigation(c, campaignRng(c), c.factions[0].id, hiredThinker(c)!.id);
  c.equip[buyGear(c, GOGGLES)!.id] = hero.id;
  const ff = planFirstFight(c);
  const t0 = performance.now();
  const crew = judgeCrews(ff.trial);
  const ms = performance.now() - t0;
  total += ms;
  worst = Math.max(worst, ms);
  const s = layOnFirstFight(c, ff, crew);
  console.log(`city ${seed}: ${choices.filter(recommended).length} of 3 recommended · ◆ ${c.renown} left`);
  console.log(`  ${hero.name}: ${powers(hero)}; carrying ${kitFor(c, hero.id).map(powerTitle).join(', ')}`);
  for (const h of defaultSquad(c).slice(1)) console.log(`  ${h.name}, ${h.bio.split('.')[0].toLowerCase()} (tier ${heroTier(h)}): ${powers(h)}`);
  console.log(`  crew ${crew}: ${s.threat.name}, threat ${s.threat.tier} [${s.threat.members.map(powers).join(' | ')}] · chosen in ${ms.toFixed(0)} ms`);
}
console.log(`${N} cities: ${(total / N).toFixed(0)} ms each on average to choose, worst ${worst.toFixed(0)} ms`);
