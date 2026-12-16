import { writeFileSync } from 'fs';
import { aiTurn as baseAiTurn } from '../src/battle/ai';
import { createLlmStats, llmAiTurn, MODEL_ID, type LlmStats } from './jev-ai';
import { beginTurn, createBattle, type Combatant } from '../src/battle/rules';
import { generateHero, generateHuman, gearKind, gearPower } from '../src/core/generate';
import { makeRng } from '../src/core/rng';
import type { Team } from '../src/battle/types';

const WORLD = 1234;

function makeSquad(seed: number, tier: number, n: number): Combatant[] {
  const rng = makeRng(seed);
  const out: Combatant[] = [];
  for (let i = 0; i < n; i++) {
    if (i === n - 1 && tier <= 4 && rng.chance(0.4)) {
      const h = generateHuman(rng);
      out.push({ hero: h.hero, kit: h.kit });
    } else {
      const hero = generateHero(rng, tier);
      const kit = rng.chance(0.25)
        ? [gearPower(gearKind(rng.pick(['Recon drone', 'Shock-rifle', 'Pistol', 'Flash-bangs']))!, `g${seed}_${i}`)]
        : undefined;
      out.push({ hero, kit });
    }
  }
  return out;
}

const cloneEntries = (es: Combatant[], tag: string): Combatant[] =>
  es.map((e, idx) => ({
    hero: { ...e.hero, id: `${e.hero.id}_${tag}_${idx}`, powers: e.hero.powers.map((p) => ({ ...p })) },
    kit: e.kit?.map((k, ki) => ({ ...k, id: `${k.id}_${tag}_${idx}_${ki}` })),
  }));

interface GameResult {
  pairIdx: number;
  side: 'A(LLM=T0)' | 'B(LLM=T1)';
  tier: number;
  squadSize: number;
  llmTeam: Team;
  winner: Team | null;
  outcome: 'LLM' | 'OLD' | 'DRAW';
  turns: number;
  wallMs: number;
  calls: number;
  validCalls: number;
  invalidCalls: number;
  fallbackExecutions: number;
  skippedTrivialSteps: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  avgLatencyMs: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  resolvedModels: string[];
  squadSummary: string[];
  battleLog: string[];
  traces: LlmStats['traces'];
}

function pct(arr: number[], p: number): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

async function runMatch(
  pairIdx: number,
  side: 'A(LLM=T0)' | 'B(LLM=T1)',
  tier: number,
  seed: number,
  center: { x: number; y: number },
  squadA: Combatant[],
  squadB: Combatant[],
  llmIsTeam: Team,
  maxTurns = 60,
): Promise<GameResult> {
  const t0 = Date.now();
  const b = createBattle({ worldSeed: WORLD, seed, center, player: squadA, enemy: squadB });
  const stats = createLlmStats();
  const squadSummary = squadA.map((c) => {
    const ps = [...c.hero.powers, ...(c.kit ?? [])].map((p) => `${p.cls}${p.variant ? ':' + p.variant : ''}-${p.rating}(${p.element})`).join(',');
    return `${c.hero.name}[${ps}]`;
  });

  while (b.winner === null && b.turn < maxTurns) {
    if (b.active === llmIsTeam) {
      await llmAiTurn(b, b.active, stats);
    } else {
      for (const _ of baseAiTurn(b, b.active)) { /* step */ }
    }
    if (b.winner !== null) break;
    beginTurn(b, b.active === 0 ? 1 : 0);
  }

  const wallMs = Date.now() - t0;
  const outcome: 'LLM' | 'OLD' | 'DRAW' =
    b.winner === null ? 'DRAW' : b.winner === llmIsTeam ? 'LLM' : 'OLD';
  const avgLat = stats.latenciesMs.length
    ? stats.latenciesMs.reduce((a, c) => a + c, 0) / stats.latenciesMs.length
    : 0;

  return {
    pairIdx,
    side,
    tier,
    squadSize: squadA.length,
    llmTeam: llmIsTeam,
    winner: b.winner,
    outcome,
    turns: b.turn,
    wallMs,
    calls: stats.calls,
    validCalls: stats.validCalls,
    invalidCalls: stats.invalidCalls,
    fallbackExecutions: stats.fallbackExecutions,
    skippedTrivialSteps: stats.skippedTrivialSteps,
    inputTokens: stats.inputTokens,
    outputTokens: stats.outputTokens,
    costUsd: stats.costUsd,
    avgLatencyMs: Math.round(avgLat),
    p50LatencyMs: Math.round(pct(stats.latenciesMs, 50)),
    p95LatencyMs: Math.round(pct(stats.latenciesMs, 95)),
    resolvedModels: [...stats.resolvedModels],
    squadSummary,
    battleLog: b.log,
    traces: stats.traces,
  };
}

async function runPool<T>(tasks: Array<() => Promise<T>>, concurrency: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= tasks.length) break;
      results[idx] = await tasks[idx]();
    }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  const args = process.argv.slice(2);
  const getArg = (name: string, def: string) => {
    const i = args.indexOf(name);
    return i !== -1 && i + 1 < args.length ? args[i + 1] : def;
  };
  const startPair = parseInt(getArg('--start', '1'), 10);
  const numPairs = parseInt(getArg('--pairs', '2'), 10);
  const concurrency = parseInt(getArg('--concurrency', '4'), 10);
  const outFile = getArg('--out', '');

  console.log(`Starting benchmark: ${MODEL_ID} vs Current AI (v3 fog-legal)`);
  console.log(`Pairs ${startPair}..${startPair + numPairs - 1} (${numPairs * 2} games), concurrency=${concurrency}`);

  const tasks: Array<() => Promise<GameResult>> = [];
  for (let i = startPair; i < startPair + numPairs; i++) {
    const rng = makeRng(i * 1009);
    const tier = 2 + (i % 7);
    const n = 3 + (i % 3);
    const squad = makeSquad(i * 31 + 1, tier, n);
    const center = { x: rng.int(-1500, 1500), y: rng.int(-1500, 1500) };

    tasks.push(async () => {
      const r = await runMatch(i, 'A(LLM=T0)', tier, i * 10, center, cloneEntries(squad, 'a0'), cloneEntries(squad, 'a1'), 0);
      console.log(
        `  Pair ${i} A(LLM=T0) [T${tier} ${n}v${n}]: ${r.outcome.padEnd(4)} | turns=${String(r.turns).padStart(2)} | calls=${String(r.calls).padStart(3)} (valid ${r.validCalls}/${r.calls}) | wall=${(r.wallMs / 1000).toFixed(1)}s | avgLat=${r.avgLatencyMs}ms | cost=$${r.costUsd.toFixed(5)}`,
      );
      return r;
    });
    tasks.push(async () => {
      const r = await runMatch(i, 'B(LLM=T1)', tier, i * 10, center, cloneEntries(squad, 'b0'), cloneEntries(squad, 'b1'), 1);
      console.log(
        `  Pair ${i} B(LLM=T1) [T${tier} ${n}v${n}]: ${r.outcome.padEnd(4)} | turns=${String(r.turns).padStart(2)} | calls=${String(r.calls).padStart(3)} (valid ${r.validCalls}/${r.calls}) | wall=${(r.wallMs / 1000).toFixed(1)}s | avgLat=${r.avgLatencyMs}ms | cost=$${r.costUsd.toFixed(5)}`,
      );
      return r;
    });
  }

  const wallStart = Date.now();
  const results = await runPool(tasks, concurrency);
  const totalWallMs = Date.now() - wallStart;

  let llmWins = 0;
  let oldWins = 0;
  let draws = 0;
  let pairLlm20 = 0;
  let pairOld20 = 0;
  let pairSplit = 0;
  let pairOther = 0;

  let totalTurns = 0;
  let totalCalls = 0;
  let totalValid = 0;
  let totalInvalid = 0;
  let totalFallbacks = 0;
  let totalSkipped = 0;
  let totalInTok = 0;
  let totalOutTok = 0;
  let totalCost = 0;
  const allLat: number[] = [];
  const resolvedModels = new Set<string>();

  for (let p = 0; p < numPairs; p++) {
    const a = results[p * 2];
    const b = results[p * 2 + 1];
    for (const r of [a, b]) {
      if (r.outcome === 'LLM') llmWins++;
      else if (r.outcome === 'OLD') oldWins++;
      else draws++;
      totalTurns += r.turns;
      totalCalls += r.calls;
      totalValid += r.validCalls;
      totalInvalid += r.invalidCalls;
      totalFallbacks += r.fallbackExecutions;
      totalSkipped += r.skippedTrivialSteps;
      totalInTok += r.inputTokens;
      totalOutTok += r.outputTokens;
      totalCost += r.costUsd;
      for (const t of r.traces) if (t.latencyMs > 0) allLat.push(t.latencyMs);
      for (const m of r.resolvedModels) resolvedModels.add(m);
    }
    if (a.outcome === 'LLM' && b.outcome === 'LLM') pairLlm20++;
    else if (a.outcome === 'OLD' && b.outcome === 'OLD') pairOld20++;
    else if ((a.outcome === 'LLM' && b.outcome === 'OLD') || (a.outcome === 'OLD' && b.outcome === 'LLM')) pairSplit++;
    else pairOther++;
  }

  const decided = llmWins + oldWins;
  const avgLat = allLat.length ? allLat.reduce((x, y) => x + y, 0) / allLat.length : 0;
  const summary = {
    requestedModel: MODEL_ID,
    resolvedModels: [...resolvedModels],
    pairs: numPairs,
    games: results.length,
    llmWins,
    oldWins,
    draws,
    decidedWinRatePct: Number(((100 * llmWins) / Math.max(1, decided)).toFixed(1)),
    pairLlm20,
    pairOld20,
    pairSplit,
    pairOther,
    avgTurns: Number((totalTurns / results.length).toFixed(1)),
    totalWallSec: Number((totalWallMs / 1000).toFixed(1)),
    avgGameWallSec: Number((results.reduce((s, r) => s + r.wallMs, 0) / results.length / 1000).toFixed(1)),
    totalCalls,
    validCalls: totalValid,
    invalidCalls: totalInvalid,
    validityPct: Number(((100 * totalValid) / Math.max(1, totalCalls)).toFixed(2)),
    fallbackExecutions: totalFallbacks,
    skippedTrivialSteps: totalSkipped,
    avgLatencyMs: Math.round(avgLat),
    p50LatencyMs: Math.round(pct(allLat, 50)),
    p95LatencyMs: Math.round(pct(allLat, 95)),
    totalInputTokens: totalInTok,
    totalOutputTokens: totalOutTok,
    totalCostUsd: Number(totalCost.toFixed(6)),
  };

  console.log('\n=== SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));

  if (outFile) {
    writeFileSync(outFile, JSON.stringify({ summary, results }, null, 2));
    console.log(`Saved full results & logs to ${outFile}`);
  }
}

main().catch((e) => {
  console.error('Fatal error:', e);
  process.exit(1);
});
