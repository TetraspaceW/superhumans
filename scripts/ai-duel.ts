// Pits the AI in the working tree against the AI at a git ref, on the same battles as sim.ts, to tell whether a
// change to the AI makes it win more. Each seed is fought three ways: the old AI on both sides, the new AI for the
// villains only, and the new AI for the heroes only. SCENE=1 catches the villains in the act at a crime scene, with
// the heroes arriving by car, the way battles start in the game. JOBS=n splits the seeds over n processes (default
// 6); SHOW=seed prints that battle's log each way instead.
// bun scripts/ai-duel.ts [ref = HEAD] [battles = 200] [first seed = 1]
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRng } from '../src/core/rng';
import { generateHero, generateThreat } from '../src/core/generate';
import { VEHICLES } from '../src/core/vehicles';
import { landPoint } from '../src/campaign/places';
import { battleScene, planCrime } from '../src/campaign/scenes';
import type { ThreatSighting } from '../src/campaign/state';
import { powerTitle } from '../src/core/powers';
import * as now from '../src/battle/ai';
import { beginTurn, createBattle, type BattleSetup } from '../src/battle/rules';
import type { Battle, Team } from '../src/battle/types';

const ref = process.argv[2] ?? 'HEAD';
const N = Number(process.argv[3] ?? 200);
const first = Number(process.argv[4] ?? 1);
const JOBS = Number(process.env.JOBS ?? 6);
const child = !!process.env.DUEL_CHILD;
const SCENE = !!process.env.SCENE;
const here = fileURLToPath(import.meta.url);

type Ai = typeof now;
interface Outcome {
  winner: Team | null;
  turns: number;
  /** What's left of the winners' health, as a share of what they started with. */
  left: number;
}
interface Results {
  /** By config, then by seed. */
  outcomes: Outcome[][];
  /** By config: milliseconds of AI turns for the heroes and the villains. */
  times: number[][];
}

const CONFIGS = ['old v old', 'old v NEW', 'NEW v old'];

/** The old ai.ts, with its imports pointed back at this tree's modules. */
async function oldAi(): Promise<Ai> {
  const src = resolve(dirname(here), '../src');
  const dir = mkdtempSync(join(process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, 'tmp') : tmpdir(), 'ai-duel-'));
  const code = execFileSync('git', ['show', `${ref}:src/battle/ai.ts`], { encoding: 'utf8' })
    .replace(/from '\.\.\/core\//g, `from '${src}/core/`)
    .replace(/from '\.\//g, `from '${src}/battle/`);
  writeFileSync(join(dir, 'ai.ts'), code);
  try {
    return await import(join(dir, 'ai.ts'));
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** The battle for a seed: sim.ts's, or with SCENE, the same sides at a crime scene somewhere in the city. */
function setup(seed: number): BattleSetup {
  const rng = makeRng(seed * 77);
  const tier = 1 + (seed % 10);
  const player = Array.from({ length: rng.int(2, 4) }, () => ({ hero: generateHero(rng, tier) }));
  const threat = generateThreat(rng, tier);
  const enemy = threat.members.map((hero) => ({ hero }));
  if (!SCENE) return { worldSeed: 1234, seed, center: { x: 1000, y: 500 }, player, enemy };
  const plan = planCrime(1234, rng, landPoint(1234, rng, 20_000));
  const s: ThreatSighting = {
    id: `duel${seed}`, kind: 'threat', x: plan.at.x, y: plan.at.y, threat, expires: 0, found: true, act: plan.crime.id, civilians: plan.civilians,
  };
  const rides = Array.from({ length: Math.ceil(player.length / VEHICLES.car.seats) }, (_, i) => ({ id: `car${i}`, model: 'car' as const, name: 'Car' }));
  return { worldSeed: 1234, seed, center: { x: s.x, y: s.y }, player, enemy, scene: battleScene(s), rides };
}

/** Where everyone still in it is, for VERBOSE: "Spark 120,-40 (car)". */
const where = (b: Battle): string =>
  b.units
    .filter((u) => !u.down)
    .map((u) => `${u.name} ${u.x},${u.y}${u.aboard ? ' (aboard)' : ''}${u.kind === 'vehicle' ? ` ${(u.speed ?? 0).toFixed(0)} m/s` : ''}`)
    .join('; ');

function fight(seed: number, heroes: Ai, villains: Ai, time: number[], show?: (b: Battle) => void): Outcome {
  const b: Battle = createBattle(setup(seed));
  const start = b.units.map((u) => u.health);
  while (b.winner === null && b.turn < 80) {
    const ai = b.active === 0 ? heroes : villains;
    if (show) b.log.push(`== turn ${b.turn}, ${b.active === 0 ? 'heroes' : 'villains'}${process.env.VERBOSE ? `: ${where(b)}` : ''}`);
    const t0 = performance.now();
    for (const _ of ai.aiTurn(b, b.active)) { /* drain */ }
    time[b.active] += performance.now() - t0;
    if (b.winner !== null) break;
    beginTurn(b, b.active === 0 ? 1 : 0);
  }
  show?.(b);
  let had = 0;
  let has = 0;
  b.units.forEach((u, i) => {
    if (u.team !== b.winner || (u.kind !== 'hero' && u.kind !== 'mook')) return;
    had += start[i];
    has += u.down ? 0 : u.health;
  });
  return { winner: b.winner, turns: b.turn, left: had ? has / had : 0 };
}

async function fightAll(from: number, n: number, tick: () => void): Promise<Results> {
  const was = await oldAi();
  const sides: [Ai, Ai][] = [[was, was], [was, now], [now, was]];
  const out: Results = { outcomes: sides.map(() => []), times: sides.map(() => [0, 0]) };
  for (let seed = from; seed < from + n; seed++) {
    sides.forEach(([h, v], i) => out.outcomes[i].push(fight(seed, h, v, out.times[i])));
    tick();
  }
  return out;
}

/** Split the seeds over JOBS copies of this script, showing how far they've got between them. */
async function inParallel(): Promise<Results> {
  let done = 0;
  const show = () => process.stderr.write(`\r[${'#'.repeat(Math.round((40 * done) / N)).padEnd(40)}] ${done}/${N} battles`);
  const per = Math.ceil(N / JOBS);
  const parts = await Promise.all(
    Array.from({ length: Math.ceil(N / per) }, async (_, j) => {
      const from = first + j * per;
      const n = Math.min(per, first + N - from);
      const p = spawn(process.execPath, [here, ref, String(n), String(from)], { env: { ...process.env, DUEL_CHILD: '1' } });
      p.stderr.on('data', (chunk: Buffer) => {
        const text = chunk.toString();
        done += (text.match(/\+/g) ?? []).length;
        show();
        const errors = text.replace(/\+/g, '').trim();
        if (errors) process.stderr.write(`\n${errors}\n`);
      });
      let json = '';
      p.stdout.on('data', (chunk: Buffer) => (json += chunk));
      const code = await new Promise<number | null>((ok) => p.on('close', ok));
      if (code !== 0) throw new Error(`seeds ${from}–${from + n - 1} failed`);
      return JSON.parse(json) as Results;
    }),
  );
  process.stderr.write('\n');
  return {
    outcomes: CONFIGS.map((_, i) => parts.flatMap((r) => r.outcomes[i])),
    times: CONFIGS.map((_, i) => [0, 1].map((s) => parts.reduce((t, r) => t + r.times[i][s], 0))),
  };
}

function report({ outcomes, times }: Results): void {
  const pct = (n: number) => `${((100 * n) / N).toFixed(1)}%`;
  const base = outcomes[0];
  console.log(`${N} battles from seed ${first}, against the AI at ${ref}`);
  console.log('                 heroes win  villains win  timeouts  turns  winners keep  ms/turn heroes  villains');
  CONFIGS.forEach((name, i) => {
    const r = outcomes[i];
    const win = (t: Team) => r.filter((o) => o.winner === t).length;
    const turns = r.reduce((s, o) => s + o.turns, 0);
    const keep = r.reduce((s, o) => s + o.left, 0) / N;
    const perTurn = (side: number) => (times[i][side] / turns).toFixed(1);
    console.log(
      `${name.padEnd(16)} ${pct(win(0)).padStart(10)}  ${pct(win(1)).padStart(12)}  ${pct(r.filter((o) => o.winner === null).length).padStart(8)}` +
        `  ${(turns / N).toFixed(1).padStart(5)}  ${(100 * keep).toFixed(0).padStart(11)}%  ${perTurn(0).padStart(14)}  ${perTurn(1).padStart(8)}`,
    );
  });
  // Seeds the new AI turned round, and the ones it threw away, against the old AI playing itself; and by tier.
  for (const [i, side] of [[1, 1], [2, 0]] as const) {
    const flips = (s: number) => (outcomes[i][s].winner === side ? 1 : 0) - (base[s].winner === side ? 1 : 0);
    const seeds = base.map((_, s) => s);
    const gained = seeds.filter((s) => flips(s) > 0).map((s) => first + s);
    const lost = seeds.filter((s) => flips(s) < 0).map((s) => first + s);
    const net = gained.length - lost.length;
    const tiers = Array.from({ length: 10 }, (_, t) => seeds.filter((s) => (first + s) % 10 === t).reduce((n, s) => n + flips(s), 0));
    console.log(
      `${CONFIGS[i]}: the new AI wins ${gained.length} fights the old one lost, and loses ${lost.length} it won (net ${net >= 0 ? '+' : ''}${net});` +
        ` by tier 1–10: ${tiers.map((n) => (n > 0 ? `+${n}` : `${n}`)).join(' ')}`,
    );
    console.log(`  won: ${gained.join(' ') || '-'}\n  lost: ${lost.join(' ') || '-'}`);
  }
}

if (process.env.SHOW) {
  const seed = Number(process.env.SHOW);
  const was = await oldAi();
  ([[was, was], [was, now], [now, was]] as [Ai, Ai][]).forEach(([h, v], i) =>
    fight(seed, h, v, [0, 0], (b) => {
      console.log(`--- seed ${seed}, ${CONFIGS[i]}: ${b.winner === null ? 'nobody' : b.winner === 0 ? 'the heroes' : 'the villains'} win on turn ${b.turn}`);
      if (i === 0) for (const u of b.units) console.log(`  [${u.team}] ${u.name} (${u.kind}): ${u.powers.map(powerTitle).join(', ')}`);
      console.log(b.log.map((l) => `  ${l}`).join('\n'));
    }),
  );
} else if (child) {
  const r = await fightAll(first, N, () => process.stderr.write('+'));
  process.stdout.write(JSON.stringify(r));
} else if (JOBS > 1 && N > 1) {
  report(await inParallel());
} else {
  let done = 0;
  report(await fightAll(first, N, () => process.stderr.write(`\r${++done}/${N} battles`)));
  process.stderr.write('\n');
}
