// Run the city for a while with nobody fighting back and print what happened:
// the news, the gangs, and the cast. bun scripts/chronicle.ts [days] [seed]
import { heroTier } from '../src/core/generate';
import { advanceDay, newCampaign, populateCity, starterChoices } from '../src/campaign/state';
import { factionMembers, inCustody, villainById } from '../src/campaign/underworld';

const days = Number(process.argv[2] ?? 60);
const seed = Number(process.argv[3] ?? 1);
const c = newCampaign(seed);
c.roster.push(...starterChoices(c));
populateCity(c);
const tiers: number[] = [];
for (let d = 0; d < days; d++) {
  advanceDay(c);
  for (const s of c.sightings) if (s.kind === 'threat') tiers.push(s.threat.tier);
  for (const n of c.news) if (n.day === c.day) console.log(`day ${String(n.day).padStart(3)}  ${n.tone.padEnd(4)}  ${n.text}`);
}
console.log(`\n--- day ${c.day}: ${c.factions.length} gangs, ${c.villains.length} villains (${c.villains.filter(inCustody).length} in custody), ${c.damage.hits.length} scars`);
for (const f of c.factions) {
  const boss = villainById(c, f.leaderId)!;
  const crew = factionMembers(c, f).map((v) => `${v.hero.name} ${heroTier(v.hero)}`).join(', ');
  console.log(`  ${f.name} (founded day ${f.founded}, notoriety ${f.notoriety}, ${f.goons} goons) boss ${boss.hero.name}: ${crew}`);
}
console.log(`  loners: ${c.villains.filter((v) => !v.factionId).map((v) => `${v.hero.name} ${heroTier(v.hero)}`).join(', ')}`);
const hist = new Map<number, number>();
for (const t of tiers) hist.set(t, (hist.get(t) ?? 0) + 1);
console.log(`  threat tiers seen: ${[...hist].sort((a, b) => a[0] - b[0]).map(([t, n]) => `T${t}×${n}`).join(' ')}`);
