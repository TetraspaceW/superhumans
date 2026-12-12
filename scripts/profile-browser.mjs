// Frame times and main-thread CPU profiles of the running dev server in headless Chrome.
//   node scripts/profile-browser.mjs [url] [outdir]
// For each scenario prints frame-interval stats, long tasks and how long the map took to finish loading
// its tiles, and saves a .cpuprofile (open it in Chrome DevTools' Performance panel) to outdir.
// Headless Chrome draws with a software GPU unless told otherwise; GPU=0 keeps it that way,
// otherwise it uses the real GPU through ANGLE's OpenGL backend.
// To play an old, slow PC: THROTTLE=6 slows the page's main thread six times over, CORES=2 tells the game it has
// two cores (for its worker pools), and running it under `taskset -c 0,1` gives Chrome only two. `busy` is how much
// of the scenario the main thread spent working.
import puppeteer from 'puppeteer-core';
import { mkdirSync, writeFileSync } from 'node:fs';

const url = process.argv[2] ?? 'http://localhost:5173/';
const out = process.argv[3] ?? '/tmp/sh-prof';
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  headless: true,
  args: [
    '--window-size=1600,900', '--no-first-run',
    ...(process.env.GPU === '0' ? [] : ['--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']),
  ],
  defaultViewport: { width: 1600, height: 900 },
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
page.on('console', (m) => {
  if (m.type() === 'error') console.log('[console.error]', m.text());
});
const cdp = await page.createCDPSession();
if (process.env.THROTTLE) await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.THROTTLE) });
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 200 });

if (process.env.CORES) {
  await page.evaluateOnNewDocument((n) => Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => n }), Number(process.env.CORES));
}
await page.evaluateOnNewDocument(() => {
  localStorage.clear();
  // Same world every run, so runs can be compared.
  const random = Math.random;
  Math.random = () => ((Math.random = random), 0.1724);
  // Record every animation frame and every long task while `__rec` is set.
  window.__frames = [];
  window.__long = [];
  const loop = (t) => {
    if (window.__rec) window.__frames.push(t);
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  new PerformanceObserver((list) => {
    if (window.__rec) for (const e of list.getEntries()) window.__long.push(e.duration);
  }).observe({ type: 'longtask', buffered: false });
});
await page.goto(url, { waitUntil: 'networkidle0' });
await sleep(1000);

const clickText = (selector, text) =>
  page.evaluate((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(t) && !e.disabled);
    el?.click();
    return !!el;
  }, selector, text);

/** Wait until the map has every tile it wants; returns how long that took. */
const tilesSettled = async (limit = 20_000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < limit) {
    if (!(await page.evaluate(() => window.__sh.view.tiles.pending || window.__sh.view.flying))) break;
    await sleep(50);
  }
  return Date.now() - t0;
};

const results = [];
async function scenario(name, run) {
  await page.evaluate(() => {
    window.__frames = [];
    window.__long = [];
    window.__rec = true;
  });
  await cdp.send('Profiler.start');
  const t0 = Date.now();
  const extra = (await run()) ?? {};
  // Whether the map has given up on pulsing things, finding frames too dear on this machine.
  extra.calm = await page.evaluate(() => window.__sh.view.calm);
  const wall = Date.now() - t0;
  const { profile } = await cdp.send('Profiler.stop');
  const { frames, long } = await page.evaluate(() => {
    window.__rec = false;
    return { frames: window.__frames, long: window.__long };
  });
  writeFileSync(`${out}/${name}.cpuprofile`, JSON.stringify(profile));
  const idleId = new Set(profile.nodes.filter((n) => n.callFrame.functionName === '(idle)').map((n) => n.id));
  let idle = 0;
  let total = 0;
  profile.samples.forEach((id, i) => {
    total += profile.timeDeltas[i] ?? 0;
    if (idleId.has(id)) idle += profile.timeDeltas[i] ?? 0;
  });
  const dt = frames.slice(1).map((t, i) => t - frames[i]).sort((a, b) => a - b);
  const q = (p) => (dt.length ? dt[Math.min(dt.length - 1, Math.floor(p * dt.length))] : NaN);
  const r = {
    name, wall, frames: dt.length, fps: (dt.length / wall) * 1000, busy: `${((100 * (total - idle)) / Math.max(1, total)).toFixed(0)}%`,
    p50: q(0.5), p95: q(0.95), max: dt.at(-1) ?? NaN,
    longTasks: long.length, longMs: long.reduce((a, b) => a + b, 0), ...extra,
  };
  results.push(r);
  const f = (v) => (typeof v === 'number' ? v.toFixed(1) : v);
  console.log(Object.entries(r).map(([k, v]) => `${k} ${f(v)}`).join('  '));
}

// ------------------------------------------------------------------ hub

await clickText('button', 'New game');
await sleep(300);
await clickText('button', 'Choose');
await sleep(500);
await page.evaluate(() => window.__sh.days(20)); // let the underworld get going, with its scars on the map
await page.evaluate(() => window.__sh.view.flyTo(window.__sh.view.regionView(), { maxMs: 1 }));
await tilesSettled();

await scenario('hub-region-idle', async () => {
  await sleep(2000);
});
await scenario('hub-fly-downtown', async () => {
  await page.evaluate(() => window.__sh.view.flyTo({ x: 600, y: 400, mpp: 0.08 }, { maxMs: 2500 }));
  return { settleMs: await tilesSettled() };
});
await scenario('hub-street-idle', async () => {
  await sleep(2000);
});
await scenario('hub-wheel-zoom-out', async () => {
  for (let i = 0; i < 60; i++) {
    await page.mouse.wheel({ deltaY: 120 });
    await sleep(16);
  }
  return { settleMs: await tilesSettled() };
});
await scenario('hub-drag-pan', async () => {
  await page.mouse.move(800, 450);
  await page.mouse.down();
  for (let i = 0; i < 60; i++) {
    await page.mouse.move(800 - i * 12, 450 - i * 5);
    await sleep(16);
  }
  await page.mouse.up();
  return { settleMs: await tilesSettled() };
});
await scenario('hub-ruins', async () => {
  await page.evaluate(() => {
    const c = window.__sh.campaign();
    const at = { x: -3_000, y: 2_500 };
    c.damage.hits.push({ ...at, r: 1_200, square: true, dmg: 400_000, day: c.day });
    for (let i = 0; i < 12; i++) {
      c.damage.hits.push({ x: at.x + 1_900 * Math.cos(i), y: at.y + 1_900 * Math.sin(i * 1.7), r: 126, square: false, dmg: 63_000, day: c.day });
    }
    window.__sh.screen().render();
  });
  for (const mpp of [0.6, 2.5, 11, 60]) {
    await page.evaluate((m) => window.__sh.view.flyTo({ x: -3_000, y: 2_500, mpp: m }, { maxMs: 600 }), mpp);
    await sleep(700);
  }
  return { settleMs: await tilesSettled() };
});

// ------------------------------------------------------------------ battle

await page.evaluate(() => {
  const sh = window.__sh;
  const c = sh.campaign();
  let n = 0;
  const P = (cls, rating, element) => ({ id: `p${n++}`, cls, rating, element, desc: '' });
  const squad = [
    { id: 'hA', name: 'Bulwark', bio: '', powers: [P('Brute', 6, '山'), P('Striker', 5, '火')] },
    { id: 'hB', name: 'Lumen', bio: '', powers: [P('Thinker', 5, '天'), P('Blaster', 5, '天')] },
    { id: 'hC', name: 'Quill', bio: '', powers: [P('Blaster', 6, '雷')] },
  ];
  const members = [
    { id: 'e1', name: 'Monolith', bio: '', powers: [P('Brute', 6, '地'), P('Shaker', 5, '地')] },
    { id: 'e2', name: 'Cinder', bio: '', powers: [P('Blaster', 6, '火')] },
    { id: 'e3', name: 'Grit', bio: '', mook: true, powers: [P('Blaster', 3, '雷')] },
    { id: 'e4', name: 'Grit II', bio: '', mook: true, powers: [P('Blaster', 3, '雷')] },
  ];
  const s = { id: 'prof', kind: 'threat', x: 600, y: 400, expires: 99, found: true, threat: { name: 'Profile', tier: 6, members, reward: 1, desc: '' } };
  c.sightings.push(s);
  sh.startBattle(s, squad);
});
await sleep(5000);
await tilesSettled();

await scenario('battle-selected-idle', async () => {
  await page.evaluate(() => {
    const scr = window.__sh.screen();
    scr.select(scr.b.units.find((u) => u.team === 0));
  });
  await sleep(2000);
});
await scenario('battle-hover-moves', async () => {
  for (let i = 0; i < 40; i++) {
    await page.mouse.move(700 + (i % 10) * 25, 380 + Math.floor(i / 10) * 25);
    await sleep(30);
  }
});
await scenario('battle-enemy-turn', async () => {
  const t0 = Date.now();
  await page.evaluate(() => {
    const scr = window.__sh.screen();
    scr.view.speed = 4;
    void scr.endTurn();
  });
  while (Date.now() - t0 < 60_000) {
    await sleep(100);
    const done = await page.evaluate(() => {
      const scr = window.__sh.screen();
      return !scr || scr.b.winner !== null || (scr.b.active === 0 && !scr.busy);
    });
    if (done) break;
  }
  return { turnMs: Date.now() - t0 };
});

writeFileSync(`${out}/results.json`, JSON.stringify(results, null, 2));
await browser.close();
