// Automated playtest: drives the dev server in headless Chrome and saves screenshots.
//   node scripts/playtest.mjs <scenario> [outdir]
// Scenarios: tour (title → starter → city zooms), punch (Mover 10 + Brute 10 cinematic), battle (ordinary fight),
// underworld (days pass, gangs, a fight that goes badly, and what it leaves behind), ruins (a flattened district
// from street level out to the whole city, and along a river), hire (the hire board, the armoury, dragging kit between
// people, and a hired badass and a superhuman in body armour in a fight), heist (a crew caught robbing a bank, with
// hostages, played out on Auto), convoy (the garage, picking vehicles to deploy, swapping from the helicopter to the
// car, driving, and an armoured-car hijacking played out on Auto), tutorial (the tutorial, done as it counsels, with
// its first fight played out on Auto), saves (saving to slots, loading them, deleting them, and a great many of them),
// sense (a Thinker senses a crew in a bank, Analyzes the square they're in, and the floor plan comes up), rooms (a
// squad with no Thinker sees into the bank's rooms one at a time: stepping in, and through a breach), camera (Region
// from street level at HQ, and the camera getting back from a NaN, with and without a flight under way), turf (two
// neighbouring gangs caught fighting a turf war, each crew's panel, played out on Auto).
// URL=... points it at another dev server (e.g. one running from a worktree). MOBILE=1 plays it on a phone-sized
// touchscreen instead (412 × 730, as a phone browser leaves it), or MOBILE=340x600 on one that size.
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const scenario = process.argv[2] ?? 'tour';
const out = process.argv[3] ?? `/tmp/sh-shots/${scenario}`;
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function phone(size) {
  const [width, height] = size.split('x').map(Number);
  return height ? { width, height } : { width: 412, height: 730 };
}

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome',
  headless: true,
  args: ['--window-size=1600,900', '--no-first-run', '--no-sandbox'],
  defaultViewport: process.env.MOBILE ? { ...phone(process.env.MOBILE), isMobile: true, hasTouch: true, deviceScaleFactor: 1 } : { width: 1600, height: 900 },
});
const page = await browser.newPage();
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warn') console.log(`[console.${m.type()}]`, m.text());
});
page.on('pageerror', (e) => console.log('[pageerror]', e.message));

let n = 0;
const shot = async (name) => {
  const file = `${out}/${String(++n).padStart(2, '0')}-${name}.png`;
  await page.screenshot({ path: file });
  console.log('shot', file);
};
const clickText = async (selector, text) => {
  const ok = await page.evaluate((sel, t) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(t) && !e.disabled);
    if (el) el.click();
    return !!el;
  }, selector, text);
  if (!ok) console.log(`!! no ${selector} containing "${text}"`);
  return ok;
};

await page.evaluateOnNewDocument(() => localStorage.clear());
await page.goto(process.env.URL ?? 'http://localhost:5173/superhumans/', { waitUntil: 'networkidle0' });
await sleep(1500);

async function newGame() {
  await clickText('button', 'New game');
  await sleep(400);
  await clickText('button', 'Choose');
  await sleep(2500);
}

if (scenario === 'tour') {
  await shot('title');
  await clickText('button', 'New game');
  await sleep(500);
  await shot('starter');
  await clickText('button', 'Choose');
  await sleep(3500);
  await shot('hub-city');
  for (const lvl of [5, 3, 2, 1, 0]) {
    await page.keyboard.press(String(lvl + 1));
    await sleep(2200);
    await shot(`hub-level${lvl}`);
  }
  await page.keyboard.press('4');
  await sleep(2500);
  await shot('hub-district-after');
  await page.evaluate(() => document.querySelector('.srow')?.click());
  await sleep(2500);
  await shot('hub-selected');
} else if (scenario === 'punch' || scenario === 'battle') {
  await newGame();
  await page.evaluate((kind) => {
    const sh = window.__sh;
    const c = sh.campaign();
    const P = (cls, rating, element, desc, extra = {}) => ({ id: `t-${cls}-${rating}-${Math.random()}`, cls, rating, element, desc, ...extra });
    let squad, members;
    if (kind === 'punch') {
      squad = [
        { id: 'hA', name: 'Thunderclap', bio: '', powers: [P('Mover', 10, '雷', 'Steps into lightning and steps out somewhere else.'), P('Brute', 10, '山', 'Skin of granite armor and crushing strength.')] },
        { id: 'hB', name: 'Lumen', bio: '', powers: [P('Thinker', 6, '天', 'Perceives the world as radiant patterns.'), P('Blaster', 5, '天', 'Projects a radiant beam.')] },
      ];
      members = [
        { id: 'e1', name: 'Monolith', bio: '', powers: [P('Brute', 9, '地', 'Body hardened with bedrock.'), P('Shaker', 7, '地', 'Turns the ground into a field of sand.')] },
        { id: 'e2', name: 'Mercenary', bio: '', mook: true, powers: [P('Blaster', 3, '雷', 'Carries a shock-rifle.')] },
      ];
    } else {
      squad = c.roster;
      members = c.sightings.find((s) => s.kind === 'threat').threat.members;
    }
    const s = { id: 'test', kind: 'threat', x: 2000, y: 1500, expires: 99, found: true, threat: { name: 'Test threat', tier: 9, members, reward: 100, desc: '' } };
    c.sightings.push(s);
    sh.startBattle(s, squad);
  }, scenario);
  await sleep(1200);
  await shot('battle-opening');
  await sleep(3500);
  await shot('battle-start');

  if (scenario === 'punch') {
    // Find the Mover/Brute and an enemy, then click the enemy to attack-move.
    const info = await page.evaluate(() => {
      const scr = window.__sh.screen();
      const b = scr.b;
      const me = b.units.find((u) => u.name === 'Thunderclap');
      scr.select(me);
      const foe = b.units.find((u) => u.team === 1 && u.name === 'Monolith');
      const view = window.__sh.view;
      return { dist: Math.max(Math.abs(me.x - foe.x), Math.abs(me.y - foe.y)), visible: scr.playback.shown(foe), move: me.moveLeft };
    });
    console.log('punch setup', info);
    await page.evaluate(() => window.__sh.view.flyTo(window.__sh.view.regionView()));
    await sleep(2000);
    await shot('region-before-punch');
    const pos = await page.evaluate(() => {
      const scr = window.__sh.screen();
      const foe = scr.b.units.find((u) => u.name === 'Monolith');
      const cam = window.__sh.view.cam;
      return { x: cam.sx(foe.x + 0.5), y: cam.sy(foe.y + 0.5) };
    });
    console.log('click enemy at', pos);
    await page.mouse.move(pos.x, pos.y);
    await sleep(300);
    await shot('hover-enemy');
    await page.mouse.click(pos.x, pos.y);
    for (let i = 0; i < 14; i++) {
      await sleep(450);
      await shot(`punch-${i}`);
    }
    await sleep(1500);
    await shot('after-punch');
    console.log(await page.evaluate(() => window.__sh.screen().b.log.join('\n')));
  } else {
    await page.keyboard.press('Tab');
    await sleep(1500);
    await shot('selected');
    await page.evaluate(() => {
      const scr = window.__sh.screen();
      void scr.endTurn();
    });
    for (let i = 0; i < 8; i++) {
      await sleep(1200);
      await shot(`enemy-turn-${i}`);
    }
    console.log(await page.evaluate(() => window.__sh.screen()?.b?.log.join('\n')));
  }
}

if (scenario === 'ui') {
  await newGame();
  await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    c.roster.push(sh.hero(6, 'Tinker'), sh.hero(5, 'Breaker'), sh.hero(4, 'Trump'));
    sh.screen().render();
  });
  await clickText('button', 'Roster');
  await sleep(600);
  await shot('roster');
  await page.keyboard.press('Escape');
  await sleep(300);
  await page.evaluate(() => {
    const c = window.__sh.campaign();
    const t = c.sightings.find((s) => s.kind === 'threat');
    t.found = true;
    window.__sh.screen().render();
  });
  await page.evaluate(() => [...document.querySelectorAll('.srow.threat')][0]?.click());
  await sleep(2200);
  await shot('threat-card');
  await clickText('button', 'Deploy squad');
  await sleep(500);
  await shot('squad-pick');
  await page.keyboard.press('Escape');
  await clickText('button', 'Help');
  await sleep(500);
  await shot('help');
}

if (scenario === 'hire') {
  await newGame();
  // Put a badass on the board, with the renown to hire them and someone else, and to go shopping.
  const badass = await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    let x = sh.human();
    while (Math.max(...x.hero.powers.map((p) => p.rating)) < 4) x = sh.human();
    c.forHire.unshift({ ...x, cost: 50, expires: c.day + 3 });
    c.renown = 400;
    sh.screen().render();
    return x.hero.name;
  });
  console.log('badass', badass);
  await clickText('button', 'Hire');
  await sleep(600);
  await shot('for-hire');
  // The badass first, then whoever is next on the board.
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => document.querySelector('.modal .hero-card button.primary:not([disabled])')?.click());
    await sleep(300);
  }
  await shot('after-hiring');
  await page.keyboard.press('Escape');
  // Buy body armour and a shock-rifle, and hand them to the starter superhuman.
  await clickText('button', 'Armoury');
  await sleep(600);
  for (const item of ['Body armour', 'Shock-rifle']) {
    await page.evaluate((name) => [...document.querySelectorAll('.modal .subrow')].find((r) => !r.querySelector('select') && r.textContent.includes(name))?.querySelector('button')?.click(), item);
    await sleep(300);
  }
  const superhuman = await page.evaluate(() => window.__sh.campaign().roster[0].name);
  for (const item of ['Body armour', 'Shock-rifle']) {
    await page.evaluate((name) => {
      const id = window.__sh.campaign().roster[0].id;
      const sel = [...document.querySelectorAll('.modal .subrow')].filter((r) => r.textContent.includes(name)).map((r) => r.querySelector('select')).find((s) => s && s.value === 'armoury');
      if (!sel) return;
      sel.value = id;
      sel.dispatchEvent(new Event('change'));
    }, item);
    await sleep(300);
  }
  await shot('armoury');
  await page.keyboard.press('Escape');
  // What everyone is carrying, from the campaign itself.
  const holdings = () => page.evaluate(() => {
    const c = window.__sh.campaign();
    const name = (id) => c.roster.find((r) => r.id === id)?.name ?? 'armoury';
    return c.gear.map((g) => `${g.gear} → ${name(c.equip[g.id])}`).join('; ');
  });
  // Drag a pill (by name) from `from` onto the card or squad row whose name is `onto`, with the events a mouse drag
  // fires. With `drop` false it stops while hovering, to show the highlight.
  const drag = (item, from, onto, drop = true) => page.evaluate((item, from, onto, drop) => {
    const zones = [...document.querySelectorAll('.modal .hero-card, .modal .pick')];
    const named = (nm) => zones.find((z) => z.querySelector('.hero-name, .pick-head b')?.textContent === nm);
    const chip = [...(named(from)?.querySelectorAll('.draggable') ?? [])].find((c) => c.textContent.includes(item));
    const zone = named(onto);
    if (!chip || !zone) return `no ${chip ? 'target' : 'pill'}`;
    const dataTransfer = new DataTransfer();
    chip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }));
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    if (!drop) return zone.className;
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    chip.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
    return 'dropped';
  }, item, from, onto, drop);
  const last = await page.evaluate(() => window.__sh.campaign().roster.at(-1).name);
  console.log('holdings', await holdings());
  await clickText('button', 'Roster');
  await sleep(600);
  // The shock-rifle goes from the superhuman to the last person hired. Then hover the superhuman's armour over the
  // badass: the card lights up green if they have room, red if their hands are full.
  console.log('roster: drag rifle to', last, await drag('Shock-rifle', superhuman, last));
  await sleep(300);
  console.log('holdings', await holdings());
  console.log('roster: hover armour over', badass, await drag('Body armour', superhuman, badass, false));
  await shot('roster-dragging');
  await page.evaluate(() => document.querySelector('.draggable.dragging')?.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
  await page.keyboard.press('Escape');
  // And back again while picking the squad.
  await page.evaluate(() => {
    const c = window.__sh.campaign();
    for (const s of c.sightings) if (s.kind === 'threat') s.found = true;
    window.__sh.screen().render();
  });
  await page.evaluate(() => document.querySelector('.srow.threat')?.click());
  await sleep(1500);
  await clickText('button', 'Deploy squad');
  await sleep(500);
  console.log('picker: drag rifle back to', superhuman, await drag('Shock-rifle', last, superhuman));
  await sleep(300);
  console.log('holdings', await holdings());
  await shot('deploy-picker');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    const s = c.sightings.find((x) => x.kind === 'threat');
    sh.startBattle(s, c.roster);
  });
  await sleep(4500);
  for (const [name, label] of [[badass, 'badass'], [superhuman, 'armoured-superhuman']]) {
    await page.evaluate((nm) => [...document.querySelectorAll('.squad-row')].find((r) => r.textContent.includes(nm))?.click(), name);
    await sleep(2500);
    await shot(`battle-${label}`);
  }
}

if (scenario === 'buildings') {
  await newGame();
  const info = await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    const P = (cls, rating, element, extra = {}) => ({ id: `t-${cls}-${Math.random()}`, cls, rating, element, desc: `${cls} power.`, ...extra });
    const squad = [
      { id: 'w1', name: 'Wrecker', bio: '', powers: [P('Brute', 7, '山')] },
      { id: 'g1', name: 'Gunner', bio: '', powers: [P('Blaster', 6, '火')] },
      { id: 'q1', name: 'Quaker', bio: '', powers: [P('Shaker', 9, '地')] },
      { id: 's1', name: 'Seer', bio: '', powers: [P('Thinker', 5, '天')] },
    ];
    const members = [
      { id: 'e1', name: 'Lurker', bio: '', powers: [P('Brute', 9, '水'), P('Striker', 5, '水')] },
      { id: 'e2', name: 'Sniper', bio: '', powers: [P('Blaster', 5, '雷')] },
    ];
    const s = { id: 'bt', kind: 'threat', x: 2050, y: 1550, expires: 99, found: true, threat: { name: 'Building test', tier: 6, members, reward: 50, desc: '' } };
    c.sightings.push(s);
    sh.startBattle(s, squad);
    // Find a big office block near the fight and arrange everyone around it.
    const scr = sh.screen();
    const b = scr.b;
    let bd = null;
    for (let bx = 18; bx < 40 && !bd; bx++) for (let by = 13; by < 40 && !bd; by++) {
      for (const cand of sh.buildingsInBlock(bx, by, b.worldSeed)) {
        const my = Math.floor((cand.y0 + cand.y1) / 2);
        if (!cand.house && cand.x1 - cand.x0 >= 30 && cand.y1 - cand.y0 >= 25 && b.city.cell(cand.x0 - 3, my).kind === 'open') { bd = cand; break; }
      }
    }
    const my = Math.floor((bd.y0 + bd.y1) / 2);
    const [w, g, q, se, lurker, sniper] = b.units;
    const put = (u, x, y) => { u.x = x; u.y = y; };
    put(w, bd.x0 - 3, my); put(g, bd.x0 - 3, my + 2); put(q, bd.x0 - 3, my - 2); put(se, bd.x0 - 4, my + 4);
    put(lurker, bd.x0 + 6, my); put(sniper, bd.x1 + 30, my + 5);
    b.version++;
    scr.select(w);
    return { bd: [bd.x0, bd.y0, bd.x1, bd.y1, bd.doors.length / 2, bd.wallHp, bd.structHp], my };
  });
  console.log('building', info);
  await sleep(4000);
  await page.evaluate(({ bd, my }) => {
    const v = window.__sh.view;
    v.cam.set({ x: (bd[0] + bd[2]) / 2 - 10, y: my, mpp: 1 / 9 });
    v.requestRender();
  }, info);
  await sleep(1500);
  await shot('walker-reach');
  // Hover a point across the building: route goes around (or through a door).
  const across = await page.evaluate(({ bd, my }) => {
    const cam = window.__sh.view.cam;
    return { x: cam.sx(bd[2] + 4), y: cam.sy(my + 0.5) };
  }, info);
  await page.mouse.move(across.x, across.y);
  await sleep(500);
  await shot('route-preview');
  // Hide the Thinker from the view of the hider check: who can the player see?
  console.log('player sees lurker?', await page.evaluate(() => { const s = window.__sh.screen(); return s.playback.shown(s.b.units[4]); }));
  // Wrecker smashes the wall in front of it.
  await page.evaluate(({ bd, my }) => {
    const scr = window.__sh.screen();
    const w = scr.b.units[0];
    const a = scr.b && window.__sh.screen().b && null;
    scr.select(w);
    const smash = [...document.querySelectorAll('button.act')].find((b) => b.textContent.includes('Smash'));
    smash.click();
  }, info);
  await sleep(300);
  const wallPt = await page.evaluate(({ bd, my }) => {
    const cam = window.__sh.view.cam;
    return { x: cam.sx(bd[0] + 0.5), y: cam.sy(my + 0.5) };
  }, info);
  await page.mouse.move(wallPt.x, wallPt.y);
  await sleep(300);
  await shot('wall-target');
  await page.mouse.click(wallPt.x, wallPt.y);
  for (let i = 0; i < 6; i++) {
    await sleep(500);
    await shot(`smash-${i}`);
  }
  console.log('wall cell now', await page.evaluate(({ bd, my }) => window.__sh.screen().b.city.cell(bd[0], my).kind, info));
  // Quaker collapses the building.
  await page.evaluate(({ bd, my }) => {
    const scr = window.__sh.screen();
    scr.select(scr.b.units[2]);
    [...document.querySelectorAll('button.act')].find((b) => b.textContent.includes('Shake')).click();
  }, info);
  await sleep(300);
  const mid = await page.evaluate(({ bd, my }) => {
    const v = window.__sh.view;
    v.cam.set({ x: (bd[0] + bd[2]) / 2, y: my, mpp: 1 / 3 });
    const cam = v.cam;
    return { x: cam.sx((bd[0] + bd[2]) / 2), y: cam.sy(my) };
  }, info);
  await sleep(800);
  await page.mouse.move(mid.x, mid.y);
  await sleep(300);
  await shot('shake-target');
  await page.mouse.click(mid.x, mid.y);
  for (let i = 0; i < 8; i++) {
    await sleep(500);
    await shot(`shake-${i}`);
  }
  console.log(await page.evaluate(() => window.__sh.screen()?.b.log.join('\n')));
}

if (scenario === 'play') {
  await newGame();
  await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    const squad = [sh.hero(5, 'Blaster'), sh.hero(5, 'Shaker'), sh.hero(5, 'Thinker'), sh.hero(5, 'Master')];
    const t = sh.threat(5);
    const s = { id: 'test', kind: 'threat', x: 3000, y: -2000, expires: 99, found: true, threat: t };
    c.sightings.push(s);
    sh.startBattle(s, squad);
  });
  await sleep(4500);
  await shot('start');
  // Manual move: hover then click a point inside the selected unit's move square.
  const target = await page.evaluate(() => {
    const scr = window.__sh.screen();
    const u = scr.selected;
    const cam = window.__sh.view.cam;
    const d = Math.floor(u.moveLeft * 0.6);
    return { name: u.name, x: cam.sx(u.x + d), y: cam.sy(u.y - d / 2), move: u.moveLeft };
  });
  console.log('manual move', target);
  await page.mouse.move(target.x, target.y);
  await sleep(300);
  await shot('move-preview');
  await page.mouse.click(target.x, target.y);
  await sleep(2500);
  await shot('after-move');
  await page.evaluate(() => (window.__sh.view.speed = 4));
  const idle = async () => {
    for (let i = 0; i < 200; i++) {
      const done = await page.evaluate(() => { const s = window.__sh.screen(); return !s || !s.busy; });
      if (done) return;
      await sleep(150);
    }
    console.log('!! timed out waiting for idle');
  };
  for (let turn = 0; turn < 8; turn++) {
    const over = await page.evaluate(() => { const s = window.__sh.screen(); return !s || s.ended; });
    if (over) break;
    const ids = await page.evaluate(() => window.__sh.screen().b.units.filter((u) => u.team === 0 && !u.down).map((u) => u.id));
    for (const id of ids) {
      await page.evaluate((id) => {
        const scr = window.__sh.screen();
        const u = scr.b.units.find((x) => x.id === id);
        if (!u || u.down || scr.ended) return;
        scr.select(u);
        [...document.querySelectorAll('button')].find((b) => b.textContent === 'Auto' && !b.disabled)?.click();
      }, id);
      await sleep(200);
      await idle();
    }
    await shot(`turn${turn + 1}-player-done`);
    await page.evaluate(() => { const s = window.__sh.screen(); if (s && !s.ended) void s.endTurn(); });
    await sleep(300);
    await idle();
    await shot(`turn${turn + 1}-enemy-done`);
  }
  await sleep(2000);
  await shot('end');
  console.log(await page.evaluate(() => [...document.querySelectorAll('.log > div')].map((d) => d.textContent).join('\n')));
  console.log('modal:', await page.evaluate(() => document.querySelector('.modal')?.textContent?.slice(0, 300)));
}

if (scenario === 'underworld') {
  /** The Underworld is a tab on the Caseboard. */
  const openUnderworld = async () => {
    await clickText('.topbar button', 'Caseboard');
    await sleep(400);
    await clickText('.modal button', 'Underworld (');
  };
  await newGame();
  await page.evaluate(() => window.__sh.days(8));
  await sleep(800);
  await page.evaluate(() => window.__sh.view.flyTo(window.__sh.view.regionView()));
  await sleep(2200);
  await shot('city-turf-news');
  await openUnderworld();
  await sleep(600);
  await shot('underworld');
  await page.keyboard.press('Escape');
  // Pick a threat with a superhuman in it, reveal it and open its card.
  const target = await page.evaluate(() => {
    const c = window.__sh.campaign();
    const s = c.sightings.find((x) => x.kind === 'threat' && x.threat.members.some((m) => !m.mook));
    for (const x of c.sightings) x.found = true;
    window.__sh.screen().render();
    return s && { id: s.id, name: s.threat.name, members: s.threat.members.map((m) => `${m.name}${m.mook ? ' (goon)' : ''}`) };
  });
  console.log('target', target);
  await page.evaluate((id) => [...document.querySelectorAll('.srow.threat')].find((r) => r.textContent.includes(window.__sh.campaign().sightings.find((s) => s.id === id).threat.name))?.click(), target.id);
  await sleep(2500);
  await shot('threat-card');
  // Fight it with the starter, leave scars, then pull out.
  await page.evaluate((id) => {
    const sh = window.__sh;
    const c = sh.campaign();
    const s = c.sightings.find((x) => x.id === id);
    sh.startBattle(s, c.roster);
  }, target.id);
  await sleep(4500);
  await shot('battle-start');
  const hurt = await page.evaluate(() => {
    const scr = window.__sh.screen();
    const b = scr.b;
    // Rough the fight up: knock one villain down, hurt our superhuman, flatten the block they're on.
    const foe = b.units.find((u) => u.team === 1 && u.kind === 'hero');
    foe.down = true; foe.health = 0;
    const me = b.units.find((u) => u.team === 0);
    me.health = 0.35;
    b.city.addHit({ x: foe.x + 0.5, y: foe.y + 0.5, r: 220, square: true, dmg: 50_000 });
    b.craters.push({ x: foe.x + 0.5, y: foe.y + 0.5, r: 30, element: '火' });
    b.version++;
    return { foe: foe.name, at: [foe.x, foe.y] };
  });
  console.log('roughed up', hurt);
  await sleep(600);
  await clickText('button', 'Retreat');
  await sleep(1000);
  await shot('result');
  console.log('result:', await page.evaluate(() => document.querySelector('.result')?.innerText));
  await clickText('button', 'Back to the city');
  await sleep(3000);
  await shot('back-in-city');
  const after = await page.evaluate((id) => {
    const c = window.__sh.campaign();
    const s = c.sightings.find((x) => x.id === id);
    return {
      day: c.day,
      stillThere: !!s,
      members: s?.threat.members.map((m) => `${m.name} ${m.health ?? 1}`),
      roster: c.roster.map((h) => `${h.name} health=${h.health ?? 1} out=${h.outUntil ?? '-'}`),
      scars: c.damage.hits.length,
      news: c.news.slice(-3).map((n) => n.text),
    };
  }, target.id);
  console.log('after', JSON.stringify(after, null, 2));
  // Zoom in on the ruins.
  await page.evaluate(([x, y]) => window.__sh.view.flyTo({ x, y, mpp: 1.5 }), hurt.at);
  await sleep(2500);
  await shot('ruins-close');
  await page.evaluate(([x, y]) => window.__sh.view.flyTo({ x, y, mpp: 6 }), hurt.at);
  await sleep(2000);
  await shot('ruins-wide');
  // A week later the city has rebuilt the edges.
  await page.evaluate(() => window.__sh.days(7));
  await sleep(1200);
  await shot('ruins-week-later');
  console.log('scars after a week', await page.evaluate(() => window.__sh.campaign().damage.hits.length));
  await clickText('button', 'Roster');
  await sleep(500);
  await shot('roster');
  await page.keyboard.press('Escape');
  // Now win one: the crew goes down and into custody, and the powers they used are remembered.
  const second = await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    const s = c.sightings.find((x) => x.kind === 'threat' && x.threat.members.some((m) => !m.mook));
    sh.startBattle(s, c.roster);
    return s.threat.name;
  });
  console.log('second fight', second);
  await sleep(4000);
  await page.evaluate(() => {
    const scr = window.__sh.screen();
    for (const u of scr.b.units) {
      if (u.team !== 1) continue;
      u.known.add(u.powers[0].id);
      u.down = true;
      u.health = 0;
    }
    scr.b.winner = 0;
    scr.b.version++;
    scr.checkEnd();
  });
  await sleep(2500);
  await shot('victory');
  console.log('victory:', await page.evaluate(() => document.querySelector('.result')?.innerText));
  const offered = await page.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Decline'));
  await clickText('button', offered ? 'Decline' : 'Back to the city');
  await sleep(2500);
  await openUnderworld();
  await sleep(600);
  await shot('underworld-after-capture');
}

if (scenario === 'ruins') {
  // A district flattened by a big fight, from street level out to the whole city, before and after.
  // Always the same world (WORLD=<seed> to pick another), so runs can be compared.
  await page.evaluate((seed) => {
    const random = Math.random;
    Math.random = () => ((Math.random = random), (seed + 0.5) / 2 ** 31);
  }, Number(process.env.WORLD ?? 370871244));
  await newGame();
  const at = { x: -3_000, y: 2_500 };
  const zooms = [0.15, 0.6, 1.5, 2.5, 6, 11, 14, 20, 60];
  const tour = async (label) => {
    for (const mpp of zooms) {
      await page.evaluate(({ x, y }, m) => window.__sh.view.flyTo({ x, y, mpp: m }), at, mpp);
      await sleep(2500);
      await shot(`${label}-${mpp}`);
    }
  };
  await tour('intact');
  await page.evaluate(({ x, y }) => {
    const c = window.__sh.campaign();
    c.damage.hits.push({ x, y, r: 1_200, square: true, dmg: 400_000, day: c.day });
    // Smaller fights scattered around the edge of the blast zone.
    for (let i = 0; i < 12; i++) {
      c.damage.hits.push({ x: x + 1_900 * Math.cos(i), y: y + 1_900 * Math.sin(i * 1.7), r: 126, square: false, dmg: 63_000, day: c.day });
    }
    window.__sh.screen().render();
  }, at);
  await tour('flattened');
  // Debris stays on dry land: flatten a stretch of city along a river.
  const shore = await page.evaluate(async () => {
    const city = await import('/src/world/city.ts');
    const seed = window.__sh.campaign().worldSeed;
    for (let r = 1_000; r < 12_000; r += 250) {
      for (let a = 0; a < Math.PI * 2; a += 0.05) {
        const x = Math.round(r * Math.cos(a));
        const y = Math.round(r * Math.sin(a));
        if (city.zoneOf(x, y, seed) === city.Zone.Core && city.isWater(x, y, seed)) {
          const c = window.__sh.campaign();
          c.damage.hits.push({ x, y, r: 700, square: true, dmg: 400_000, day: c.day });
          window.__sh.screen().render();
          return { x, y };
        }
      }
    }
    return null;
  });
  console.log('world', await page.evaluate(() => window.__sh.campaign().worldSeed), 'river at', shore);
  if (shore) {
    for (const mpp of [1.5, 6]) {
      await page.evaluate(({ x, y }, m) => window.__sh.view.flyTo({ x, y, mpp: m }), shore, mpp);
      await sleep(2500);
      await shot(`river-${mpp}`);
    }
  }
}

if (scenario === 'turf') {
  await newGame();
  const job = await page.evaluate(async () => {
    const sh = window.__sh;
    const c = sh.campaign();
    const uw = await import('/superhumans/src/campaign/underworld.ts');
    const { makeRng } = await import('/superhumans/src/core/rng.ts');
    // Two gangs working next door to each other: sooner or later one of their jobs is a turf war.
    const [f, g] = c.factions;
    Object.assign(g, { x: f.x + 800, y: f.y });
    const rng = makeRng(Date.now() >>> 0);
    let s = null;
    for (let i = 0; i < 500 && !s; i++) {
      const j = uw.planJob(c, rng, 3 + (i % 3));
      if (j.act === 'turf-war') s = j;
    }
    if (!s) return null;
    s.found = true;
    c.sightings.push(s);
    const squad = [sh.hero(5, 'Thinker'), sh.hero(5, 'Brute'), sh.hero(5, 'Blaster')];
    sh.startBattle(s, squad);
    return { name: s.threat.name, desc: s.threat.desc, sides: uw.turfSides(s).map((side) => side.map((m) => m.name)) };
  });
  console.log('job', job);
  if (!job) console.log('!! no turf war planned');
  await sleep(4500);
  await shot('opening');
  const gangs = () => page.evaluate(() => {
    const b = window.__sh.screen().b;
    const us = b.units.filter((u) => u.team === 1 && !u.down);
    if (us.length) window.__sh.view.flyTo(window.__sh.view.fitPoints(us.map((u) => ({ x: u.x, y: u.y })), 140, 1 / 40), { maxMs: 600 });
  });
  await gangs();
  await sleep(2200);
  await shot('gangs-closeup');
  // Each crew's panel says whose side they're on, once there's someone from it in sight.
  const panelled = new Set();
  const panels = async () => {
    for (const crew of [0, 1]) {
      if (panelled.has(crew)) continue;
      const pos = await page.evaluate((k) => {
        const scr = window.__sh.screen();
        const u = scr?.b.units.find((x) => x.team === 1 && x.crew === k && !x.down && scr.playback.shown(x));
        if (!u) return null;
        scr.select(u);
        const cam = window.__sh.view.cam;
        return { x: cam.sx(u.x + 0.5), y: cam.sy(u.y + 0.5), name: u.name, label: document.querySelector('.unit-head .team')?.textContent };
      }, crew);
      if (!pos) continue;
      panelled.add(crew);
      console.log(`crew ${crew}`, pos);
      await page.mouse.move(pos.x, pos.y);
      await sleep(500);
      await shot(`crew${crew}-panel`);
    }
  };
  await panels();
  let log = '';
  await page.evaluate(() => (window.__sh.view.speed = 4));
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      const done = await page.evaluate(() => { const s = window.__sh.screen(); return !s || !s.busy; });
      if (done) return;
      await sleep(150);
    }
    console.log('!! timed out waiting for idle');
  };
  for (let turn = 0; turn < 8; turn++) {
    const over = await page.evaluate(() => { const s = window.__sh.screen(); return !s || s.ended; });
    if (over) break;
    const ids = await page.evaluate(() => window.__sh.screen().b.units.filter((u) => u.team === 0 && !u.down).map((u) => u.id));
    for (const id of ids) {
      await page.evaluate((id) => {
        const scr = window.__sh.screen();
        const u = scr.b.units.find((x) => x.id === id);
        if (!u || u.down || scr.ended) return;
        scr.select(u);
        [...document.querySelectorAll('button')].find((b) => b.textContent === 'Auto' && !b.disabled)?.click();
      }, id);
      await sleep(200);
      await idle();
    }
    await page.evaluate(() => { const s = window.__sh.screen(); if (s && !s.ended) void s.endTurn(); });
    await sleep(300);
    await idle();
    log = (await page.evaluate(() => window.__sh.screen()?.b.log.join('\n'))) ?? log;
    if (await page.evaluate(() => { const s = window.__sh.screen(); return !!s && !s.ended; })) await gangs();
    await sleep(900);
    await shot(`turn${turn + 1}`);
    await panels();
  }
  await sleep(2000);
  await shot('end');
  if (panelled.size < 2) console.log(`!! only saw crews ${[...panelled]}`);
  console.log(log);
}

if (scenario === 'heist') {
  await newGame();
  const job = await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    const s = c.sightings.find((x) => x.kind === 'threat' && x.threat.members.length >= 2) ?? c.sightings.find((x) => x.kind === 'threat');
    s.found = true;
    const p = sh.stage(s, 'bank');
    const squad = [sh.hero(5, 'Thinker'), sh.hero(5, 'Brute'), sh.hero(5, 'Blaster')];
    sh.startBattle(s, squad);
    return { at: p.at, desc: s.threat.desc, civilians: p.civilians, crew: s.threat.members.map((m) => m.name), squad: squad.map((h) => `${h.name}: ${h.powers.map((x) => `${x.cls} ${x.rating}`).join(', ')}`) };
  });
  console.log('job', job);
  await sleep(4500);
  await shot('opening');
  const bank = await page.evaluate(() => {
    const b = window.__sh.screen().b;
    const bd = b.scene.building;
    return bd && { x0: bd.x0, y0: bd.y0, x1: bd.x1, y1: bd.y1 };
  });
  console.log('bank', bank);
  if (bank) {
    await page.evaluate((bd) => window.__sh.view.flyTo(window.__sh.view.fitPoints([{ x: bd.x0, y: bd.y0 }, { x: bd.x1, y: bd.y1 }], 140, 1 / 40)), bank);
    await sleep(2200);
    await shot('bank-closeup');
    // Hover a hostage if we can see one.
    const pos = await page.evaluate(() => {
      const scr = window.__sh.screen();
      const u = scr.b.units.find((x) => x.kind === 'civilian' && scr.playback.shown(x));
      const cam = window.__sh.view.cam;
      return u && { x: cam.sx(u.x + 0.5), y: cam.sy(u.y + 0.5), name: u.name };
    });
    console.log('hostage', pos);
    if (pos) {
      await page.mouse.move(pos.x, pos.y);
      await sleep(400);
      await shot('hostage-tip');
    }
  }
  await page.evaluate(() => (window.__sh.view.speed = 4));
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      const done = await page.evaluate(() => { const s = window.__sh.screen(); return !s || !s.busy; });
      if (done) return;
      await sleep(150);
    }
    console.log('!! timed out waiting for idle');
  };
  for (let turn = 0; turn < 10; turn++) {
    const over = await page.evaluate(() => { const s = window.__sh.screen(); return !s || s.ended; });
    if (over) break;
    const ids = await page.evaluate(() => window.__sh.screen().b.units.filter((u) => u.team === 0 && !u.down).map((u) => u.id));
    for (const id of ids) {
      await page.evaluate((id) => {
        const scr = window.__sh.screen();
        const u = scr.b.units.find((x) => x.id === id);
        if (!u || u.down || scr.ended) return;
        scr.select(u);
        [...document.querySelectorAll('button')].find((b) => b.textContent === 'Auto' && !b.disabled)?.click();
      }, id);
      await sleep(200);
      await idle();
    }
    await page.evaluate(() => { const s = window.__sh.screen(); if (s && !s.ended) void s.endTurn(); });
    await sleep(300);
    await idle();
    if (bank) await page.evaluate((bd) => window.__sh.view.flyTo(window.__sh.view.fitPoints([{ x: bd.x0 - 40, y: bd.y0 - 40 }, { x: bd.x1 + 40, y: bd.y1 + 40 }], 140, 1 / 40), { maxMs: 600 }), bank);
    await sleep(900);
    await shot(`turn${turn + 1}`);
  }
  await sleep(2000);
  await shot('end');
  console.log(await page.evaluate(() => [...document.querySelectorAll('.log > div')].map((d) => d.textContent).join('\n')));
  console.log('modal:', await page.evaluate(() => document.querySelector('.modal')?.textContent?.slice(0, 500)));
}

if (scenario === 'convoy') {
  await newGame();
  // The garage: buy a helicopter alongside the starter car.
  await page.evaluate(() => { window.__sh.campaign().renown = 400; });
  await clickText('button', 'Garage');
  await sleep(500);
  await shot('garage');
  await clickText('button', 'Buy · ◆ 150');
  await sleep(400);
  await shot('garage-bought');
  await clickText('button', 'Close');
  // The deploy dialog picks vehicles to seat the squad.
  const job = await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    const s = c.sightings.find((x) => x.kind === 'threat' && x.threat.members.length >= 2) ?? c.sightings.find((x) => x.kind === 'threat');
    s.found = true;
    const p = sh.stage(s, 'armoured-car');
    c.roster.push(sh.hero(3, 'Blaster'), sh.human().hero, sh.human().hero);
    return { id: s.id, at: p.at, desc: s.threat.desc, crew: s.threat.members.map((m) => `${m.name}: ${m.powers.map((x) => `${x.cls} ${x.rating}`).join(', ')}`) };
  });
  console.log('job', job);
  await page.evaluate((id) => window.__sh.screen().select(window.__sh.campaign().sightings.find((s) => s.id === id), false), job.id);
  await sleep(300);
  await clickText('button', 'Deploy squad');
  await sleep(500);
  await shot('deploy-vehicles');
  // Take the car as well as the helicopter that the dialog picked.
  await page.evaluate(() => [...document.querySelectorAll('.modal .pick')].find((p) => p.querySelector('b')?.textContent === 'Car')?.click());
  await sleep(300);
  await shot('deploy-both');
  await clickText('.modal button', 'Deploy');
  await sleep(5000);
  await shot('opening');
  const fit = async (pts, pad = 140, mpp = 1 / 30) => {
    await page.evaluate((p, pad, mpp) => window.__sh.view.flyTo(window.__sh.view.fitPoints(p, pad, mpp), { maxMs: 600 }), pts, pad, mpp);
    await sleep(900);
  };
  await sleep(2500);
  const scene = await page.evaluate(() => { const b = window.__sh.screen().b; const v = b.units.find((u) => u.id === b.scene.prize); return { x: v.x, y: v.y, health: v.health }; });
  console.log('armoured car at the start', scene);
  await fit([{ x: scene.x - 14, y: scene.y - 14 }, { x: scene.x + 14, y: scene.y + 14 }], 120, 1 / 40);
  const tipAt = await page.evaluate((p) => { const cam = window.__sh.view.cam; return { x: cam.sx(p.x + 0.5), y: cam.sy(p.y + 0.5) }; }, scene);
  await page.mouse.move(tipAt.x, tipAt.y);
  await sleep(400);
  await shot('armoured-car-scene');
  await page.mouse.move(5, 450);
  const convoy = await page.evaluate(() => window.__sh.screen().b.units.filter((u) => u.kind === 'vehicle').map((u) => ({ id: u.id, name: u.name, team: u.team, x: u.x, y: u.y })));
  console.log('vehicles', convoy);
  const ours = convoy.filter((v) => v.team === 0);
  await fit(ours.flatMap((v) => [{ x: v.x - 12, y: v.y - 12 }, { x: v.x + 12, y: v.y + 12 }]), 200, 1 / 30);
  await shot('convoy-closeup');
  // Everyone came in the helicopter. Move two of them over to the car by clicking it.
  for (let i = 0; i < 2; i++) {
    const pos = await page.evaluate(() => {
      const scr = window.__sh.screen();
      const b = scr.b;
      const heli = b.units.find((u) => u.kind === 'vehicle' && u.model === 'helicopter');
      const car = b.units.find((u) => u.kind === 'vehicle' && u.model === 'car');
      const rider = b.units.find((u) => u.aboard === heli.id);
      scr.select(rider);
      scr.view.requestRender();
      const cam = window.__sh.view.cam;
      return { x: cam.sx(car.x + 0.5), y: cam.sy(car.y + 0.5), rider: rider.name };
    });
    await sleep(300);
    await page.mouse.move(pos.x, pos.y);
    await sleep(400);
    if (i === 0) await shot('hover-car-to-board');
    await page.mouse.click(pos.x, pos.y);
    await sleep(2500);
    console.log('boarded?', pos.rider, await page.evaluate((name) => { const b = window.__sh.screen().b; const u = b.units.find((x) => x.name === name); return u.aboard && b.units.find((v) => v.id === u.aboard).name; }, pos.rider));
  }
  await shot('switched-vehicles');
  // Select the car and hover somewhere it could drive.
  const hover = await page.evaluate(() => {
    const scr = window.__sh.screen();
    const car = scr.b.units.find((u) => u.kind === 'vehicle' && u.team === 0 && u.model === 'car');
    scr.select(car);
    // Up the street it's parked on: from a standstill it can't get far in a round.
    const to = { x: car.x + Math.cos(car.facing ?? 0) * 20, y: car.y + Math.sin(car.facing ?? 0) * 20 };
    const cam = window.__sh.view.cam;
    return { car, to };
  });
  await fit([{ x: hover.car.x - 40, y: hover.car.y - 40 }, { x: hover.car.x + 40, y: hover.car.y + 40 }], 80, 1 / 10);
  const at = await page.evaluate((to) => { const cam = window.__sh.view.cam; return { x: cam.sx(to.x), y: cam.sy(to.y) }; }, hover.to);
  await page.mouse.move(at.x, at.y);
  await sleep(500);
  await shot('car-drive-preview');
  await page.evaluate(() => (window.__sh.view.speed = 4));
  const idle = async () => {
    for (let i = 0; i < 300; i++) {
      const done = await page.evaluate(() => { const s = window.__sh.screen(); return !s || !s.busy; });
      if (done) return;
      await sleep(150);
    }
    console.log('!! timed out waiting for idle');
  };
  // Play it out on Auto: vehicles drive, riders get out when there's something to do.
  for (let turn = 0; turn < 12; turn++) {
    const over = await page.evaluate(() => { const s = window.__sh.screen(); return !s || s.ended; });
    if (over) break;
    const ids = await page.evaluate(() => {
      const b = window.__sh.screen().b;
      const order = (u) => (u.aboard ? 0 : u.kind === 'vehicle' ? 1 : 2);
      return b.units.filter((u) => u.team === 0 && !u.down).sort((x, y) => order(x) - order(y)).map((u) => u.id);
    });
    for (const id of [...ids, ...ids]) {
      await page.evaluate((id) => {
        const scr = window.__sh.screen();
        const u = scr.b.units.find((x) => x.id === id);
        if (!u || u.down || scr.ended) return;
        scr.select(u);
        [...document.querySelectorAll('button')].find((b) => b.textContent === 'Auto' && !b.disabled)?.click();
      }, id);
      await sleep(150);
      await idle();
    }
    if (turn === 0) {
      const sel = await page.evaluate(() => { const scr = window.__sh.screen(); const v = scr.b.units.find((u) => u.kind === 'vehicle' && u.team === 0 && !u.down); scr.select(v); return v && { x: v.x, y: v.y }; });
      if (sel) await fit([{ x: sel.x - 60, y: sel.y - 60 }, { x: sel.x + 60, y: sel.y + 60 }], 100, 1 / 10);
      await shot('after-first-drive');
    }
    await page.evaluate(() => { const s = window.__sh.screen(); if (s && !s.ended) void s.endTurn(); });
    await sleep(300);
    await idle();
    if (await page.evaluate(() => !window.__sh.screen() || window.__sh.screen().ended)) break;
    // Once something is moving, where it can get to next is a fan ahead of it.
    const going = await page.evaluate(() => {
      const scr = window.__sh.screen();
      const v = scr.b.units.find((u) => u.kind === 'vehicle' && u.team === 0 && !u.down && Math.abs(u.speed ?? 0) > 3 && scr.b.units.some((r) => r.aboard === u.id));
      if (!v) return null;
      scr.select(v);
      return { x: v.x, y: v.y, speed: v.speed, model: v.model };
    });
    if (going) {
      console.log('moving', going);
      await fit([{ x: going.x - 150, y: going.y - 150 }, { x: going.x + 150, y: going.y + 150 }], 60, 1 / 3);
      await shot(`turn${turn + 1}-moving-reach`);
    }
    const pts = await page.evaluate(() => {
      const b = window.__sh.screen()?.b;
      return b && b.units.filter((u) => !u.down && (u.team === 0 || u.kind === 'vehicle')).map((u) => ({ x: u.x, y: u.y })).concat([{ x: b.scene.x, y: b.scene.y }]);
    });
    if (!pts) break;
    await fit(pts, 140, 1 / 25);
    await shot(`turn${turn + 1}`);
  }
  const log = await page.evaluate(() => [...document.querySelectorAll('.log > div')].map((d) => d.textContent).join('\n'));
  const prize = await page.evaluate(() => { const b = window.__sh.screen()?.b; const v = b?.units.find((u) => u.id === b.scene.prize); return v && { x: v.x, y: v.y, down: v.down, safe: v.safe, health: v.health }; });
  console.log('armoured car', prize);
  if (prize) {
    await fit([{ x: prize.x - 20, y: prize.y - 20 }, { x: prize.x + 20, y: prize.y + 20 }], 120, 1 / 40);
    await shot('armoured-car');
  }
  await sleep(2000);
  await shot('end');
  console.log(log);
  console.log('modal:', await page.evaluate(() => document.querySelector('.modal')?.textContent?.slice(0, 600)));
}

if (scenario === 'tutorial') {
  // Through the tutorial as it counsels, clicking whatever it makes glow: a recommended superhuman, the three hires
  // (with BADASS=1, after renown runs short, to see the backers chip in), the Thinker on a gang, goggles on the
  // superhuman, then the first fight the simulator found, driven and fought on Auto. Along the way it tries what the
  // tutorial doesn't counsel, which should do nothing but shake the coach.
  const coach = () => page.evaluate(() => document.querySelector('.coach')?.innerText ?? '(no coach)');
  const glowing = () => page.evaluate(() => [...document.querySelectorAll('[data-tut]')].filter((e) => getComputedStyle(e).animationName === 'tut-glow').map((e) => e.dataset.tut));
  /** Click the thing the tutorial has glowing under this name: the last, as a dialog's are on top of the page's. */
  const press = async (name, wait = 600) => {
    const ok = await page.evaluate((n) => {
      const el = [...document.querySelectorAll(`[data-tut="${n}"]`)].reverse().find((e) => getComputedStyle(e).animationName === 'tut-glow' && e.offsetParent && !e.disabled);
      el?.click();
      return !!el;
    }, name);
    if (!ok) console.log(`!! nothing glowing for "${name}"`);
    await sleep(wait);
  };
  /** Which corner of the screen the coach has moved to, and whether it has gone green. */
  const corner = () =>
    page.evaluate(() => {
      const el = document.querySelector('.coach');
      if (!el) return '(no coach)';
      const r = el.getBoundingClientRect();
      return `${r.top + r.height / 2 < innerHeight / 2 ? 'top' : 'bottom'}-${r.left + r.width / 2 < innerWidth / 2 ? 'left' : 'right'}${el.classList.contains('complete') ? ', green' : ''}`;
    });
  /** Click something the tutorial doesn't counsel: it should be dimmed, and shake the coach instead. */
  const locked = async (selector, text) => {
    const r = await page.evaluate((sel, t) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(t));
      if (!el) return null;
      if (el.disabled) return { disabled: true };
      const coach = document.querySelector('.coach');
      coach.classList.remove('nudge');
      const modals = document.querySelectorAll('.modal').length;
      el.click();
      return { dimmed: el.classList.contains('tut-locked'), nudged: coach.classList.contains('nudge'), opened: document.querySelectorAll('.modal').length - modals };
    }, selector, text);
    console.log(`locked ${selector} "${text}":`, !r ? '!! not found' : r.disabled ? 'disabled anyway' : `${r.dimmed ? 'dimmed' : '!! not dimmed'}, ${r.nudged ? 'nudged' : '!! no nudge'}${r.opened ? ', !! opened a dialog' : ''}`);
    await sleep(300);
  };
  const next = async (name) => {
    console.log(`--- ${name} (coach ${await corner()})\n${await coach()}`);
    await shot(name);
    await clickText('.coach button', 'Next');
    await sleep(900);
    console.log('glowing:', await glowing());
  };
  await shot('title');
  await clickText('button', 'Tutorial');
  await sleep(600);
  console.log('recommended:', await page.evaluate(() => [...document.querySelectorAll('.hero-card.recommended .rec-note')].map((e) => e.textContent)));
  console.log(`--- hero\n${await coach()}`);
  await shot('hero');
  await page.evaluate(() => document.querySelector('.hero-card.recommended button.primary').click());
  await sleep(2500);
  console.log('glowing:', await glowing());
  await shot('hire-prompt');
  await locked('.topbar button', 'Garage');
  await locked('.topbar button', 'Next day');
  if (process.env.BADASS) {
    // Renown runs short (as it could in a save from before the tutorial locked everything else): the backers chip in.
    await page.evaluate(() => {
      window.__sh.campaign().renown = 5;
      window.__sh.screen().render();
    });
    console.log('renown after running short:', await page.evaluate(() => window.__sh.campaign().renown));
  }
  await press('hire');
  await shot('hire');
  const roster = () => page.evaluate(() => window.__sh.campaign().roster.length);
  const before = await roster();
  await locked('.hero-card:not(.recommended) button', 'Hire');
  if ((await roster()) !== before) console.log('!! hired someone the tutorial does not recommend');
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => [...document.querySelectorAll('.hero-card.recommended button.primary')].find((b) => !b.disabled)?.click());
    await sleep(300);
  }
  console.log('renown after hiring:', await page.evaluate(() => window.__sh.campaign().renown), 'news:', await page.evaluate(() => window.__sh.campaign().news.slice(-1)[0]?.text));
  await next('hired');
  await shot('caseboard-prompt');
  await press('caseboard');
  await locked('.cb-tabs button', 'Board');
  await press('underworld');
  await shot('caseboard');
  console.log('investigate menu:', await page.evaluate(() => [...document.querySelector('select.cb-assign').options].map((o) => `${o.text}${o.disabled ? ' (locked)' : ''}`)));
  const thinker = await page.evaluate(() => window.__sh.campaign().roster.find((h) => h.mook && h.powers.some((p) => p.cls === 'Thinker'))?.id);
  await page.evaluate((id) => {
    const sel = document.querySelector('select.cb-assign');
    sel.value = id;
    sel.dispatchEvent(new Event('change'));
  }, thinker);
  await sleep(600);
  await next('investigating');
  await press('armoury');
  console.log(`armoury: coach ${await corner()}`);
  await shot('armoury');
  await press('buy-goggles', 300);
  await locked('.armoury-row button', 'Buy');
  // Down to Your kit, where the goggles' menu glows: the coach should get out of its way.
  await page.evaluate(() => {
    const m = document.querySelector('.modal');
    m.scrollTop = m.scrollHeight;
  });
  await sleep(700);
  console.log(`your kit: coach ${await corner()}`);
  await shot('your-kit');
  await page.evaluate(() => {
    const c = window.__sh.campaign();
    const superhuman = c.roster.find((h) => !h.mook);
    const sel = [...document.querySelectorAll('.armoury-kit select.equip')].find((s) => s.closest('.subrow').textContent.includes('Thermal goggles'));
    sel.value = superhuman.id;
    sel.dispatchEvent(new Event('change'));
  });
  await sleep(500);
  // Folded, it still goes green when the step is done, and Next is still there to press.
  await page.evaluate(() => document.querySelector('.coach .coach-head button').click());
  await sleep(500);
  console.log(`folded: coach ${await corner()}: ${(await coach()).replace(/\n+/g, ' | ')}`);
  await shot('kitted-folded');
  await page.evaluate(() => document.querySelector('.coach .coach-head button').click());
  await sleep(300);
  await next('kitted');
  const t0 = Date.now();
  for (let i = 0; i < 200 && !(await page.evaluate(() => !!document.querySelector('.srow[data-tut="job"]'))); i++) await sleep(100);
  console.log(`first fight found in ${Date.now() - t0} ms`);
  await sleep(2500);
  console.log(`--- fight\n${await coach()}`);
  console.log('glowing:', await glowing());
  await shot('first-fight');
  console.log('tutorial', await page.evaluate(() => {
    const c = window.__sh.campaign();
    const s = c.sightings.find((x) => x.id === c.tutorial.jobId);
    return { ...c.tutorial, crew: s.threat.members.map((m) => `${m.name}: ${m.powers.map((p) => `${p.cls} ${p.rating}`).join(', ')}`) };
  }));
  // Any other threat's marker on the map can't be picked.
  console.log('other marker picked:', await page.evaluate(() => {
    const hub = window.__sh.screen();
    const other = hub.placed.find((q) => q.s.kind === 'threat' && q.s.id !== window.__sh.campaign().tutorial.jobId);
    if (!other) return '(no other threat on the map)';
    hub.onClick({ sx: other.sx, sy: other.sy, button: 0 });
    return hub.selected ? `!! ${hub.selected.threat.name}` : 'no';
  }));
  await press('job', 1500);
  await shot('job-card');
  await press('deploy');
  await shot('deploy');
  const deploying = () => page.evaluate(() => document.querySelector('.modal [data-tut="deploy"]')?.textContent);
  const squad = await deploying();
  await locked('.modal .pick', '');
  if ((await deploying()) !== squad) console.log(`!! the squad changed: ${squad} → ${await deploying()}`);
  await press('deploy', 5000);
  console.log(`--- battle\n${await coach()}`);
  await shot('battle-drive');
  if (process.env.MOBILE) {
    // On a phone, touching the map folds the coach out of the way, and the next step opens it again.
    await page.touchscreen.tap(30, Math.round(page.viewport().height * 0.6));
    await sleep(600);
    console.log('coach after touching the map:', await page.evaluate(() => document.querySelector('.coach').classList.contains('folded') ? 'folded' : '!! still open'));
    await shot('battle-coach-folded');
  }
  await page.evaluate(() => (window.__sh.view.speed = 4));
  const idle = async () => {
    for (let i = 0; i < 400; i++) {
      if (await page.evaluate(() => { const s = window.__sh.screen(); return !s || !s.busy; })) return;
      await sleep(150);
    }
    console.log('!! timed out waiting for idle');
  };
  let said = await coach();
  let log = '';
  for (let turn = 0; turn < 20; turn++) {
    if (await page.evaluate(() => { const s = window.__sh.screen(); return !s || s.ended || !s.b; })) break;
    const ids = await page.evaluate(() => window.__sh.screen().b.units.filter((u) => u.team === 0 && !u.down).map((u) => u.id));
    for (const id of ids) {
      await page.evaluate((id) => {
        const scr = window.__sh.screen();
        const u = scr.b?.units.find((x) => x.id === id);
        if (!u || u.down || scr.ended) return;
        scr.select(u);
        [...document.querySelectorAll('button')].find((b) => b.textContent === 'Auto' && !b.disabled)?.click();
      }, id);
      await sleep(200);
      await idle();
      const now = await coach();
      if (now !== said) {
        said = now;
        console.log(`--- battle turn ${turn + 1}\n${now}`);
        await shot(`battle-turn${turn + 1}`);
      }
    }
    await page.evaluate(() => { const s = window.__sh.screen(); if (s?.b && !s.ended) void s.endTurn(); });
    await sleep(300);
    await idle();
    log = (await page.evaluate(() => [...document.querySelectorAll('.log > div')].map((d) => d.textContent).join('\n'))) || log;
  }
  await sleep(2500);
  console.log(log);
  console.log('result:', await page.evaluate(() => document.querySelector('.modal')?.innerText?.slice(0, 400)));
  await shot('result');
  // A villain you beat may offer to join: turn them down.
  await clickText('.modal button', (await page.evaluate(() => document.querySelector('.modal')?.innerText.includes('Decline'))) ? 'Decline' : 'Back to the city');
  await sleep(2500);
  console.log(`--- done\n${await coach()}`);
  await shot('done');
  await clickText('.coach button', 'Done');
  await sleep(500);
  console.log('after:', await page.evaluate(() => ({ coach: !!document.querySelector('.coach'), tutorial: window.__sh.campaign().tutorial ?? null })));
}

if (scenario === 'saves') {
  // Save slots: none at first, two saved from the city days apart, one saved over, one loaded over the game in progress
  // (asking first), one deleted, a reload to load from the title, then four hundred more, far more than localStorage
  // would hold.
  const state = () =>
    page.evaluate(() => {
      const c = window.__sh.campaign();
      return c && { day: c.day, seed: c.worldSeed, roster: c.roster.length, tutorial: c.tutorial?.step ?? null, coach: !!document.querySelector('.coach') };
    });
  const slots = () => page.evaluate(() => [...document.querySelectorAll('.slot')].map((e) => `${e.querySelector('b').textContent} | ${e.querySelector('.slot-main div').textContent}`));
  const top = () => page.evaluate(() => [...document.querySelectorAll('.modal')].pop()?.innerText.replace(/\s+/g, ' ') ?? '(no dialog)');
  const toasts = () => page.evaluate(() => [...document.querySelectorAll('.toast')].map((e) => e.textContent).join(' / '));
  /** Click a button in the row for the slot called `name`. */
  const onSlot = async (name, label) => {
    const ok = await page.evaluate((n, l) => {
      const row = [...document.querySelectorAll('.slot')].find((e) => e.querySelector('b').textContent === n);
      const b = row && [...row.querySelectorAll('button')].find((x) => x.textContent === l);
      b?.click();
      return !!b;
    }, name, label);
    if (!ok) console.log(`!! no "${label}" for slot "${name}"`);
    await sleep(500);
  };
  /** Say yes to the dialog on top. */
  const yes = async (label) => {
    console.log('  asked:', await top());
    await clickText('.modal-back:last-child .modal button', label);
    await sleep(700);
  };
  const open = async () => {
    await clickText('.topbar button', 'Save / load');
    await sleep(600);
  };
  /** Save from the city, typing `name` over the one it suggests, or keeping it. */
  const saveAs = async (name) => {
    await open();
    if (name) await page.keyboard.type(name);
    await page.keyboard.press('Enter');
    await sleep(600);
    console.log(`saved: ${await toasts()}`);
  };

  await shot('title');
  await clickText('button', 'Load game');
  await sleep(600);
  console.log('title, load:', await top());
  await shot('none-yet');
  await clickText('.modal button', 'Close');
  await newGame();
  console.log('new game:', await state());
  await saveAs('Day one');
  await page.evaluate(() => window.__sh.days(3));
  await saveAs();
  await open();
  console.log('slots:', await slots());
  await shot('two-slots');
  await page.keyboard.press('Escape');
  await sleep(300);
  console.log('esc closes it:', !(await page.evaluate(() => document.querySelector('.modal'))));

  await page.evaluate(() => window.__sh.days(1));
  await open();
  await onSlot('Day 4', 'Save here');
  await yes('Save');
  await open();
  console.log('saved over "Day 4" on day 5:', await slots());
  await onSlot('Day one', 'Load');
  await yes('Load');
  console.log('loaded "Day one":', await state(), await toasts());
  await shot('loaded');

  await open();
  await onSlot('Day 4', 'Delete');
  await yes('Delete');
  console.log('deleted "Day 4":', await slots());
  await clickText('.modal button', 'New game…');
  await sleep(400);
  console.log('new game from here:', await top());
  await clickText('.modal button', 'Cancel');
  await sleep(300);
  console.log('cancelled, still:', await state(), 'dialogs open:', await page.evaluate(() => document.querySelectorAll('.modal').length));

  // A fresh page clears localStorage (see above), so there's no game to continue, but the slots are still there.
  await page.reload({ waitUntil: 'networkidle0' });
  await sleep(1500);
  console.log('reloaded, title:', await top());
  await clickText('button', 'Load game');
  await sleep(600);
  console.log('slots:', await slots());
  await onSlot('Day one', 'Load');
  await sleep(2000);
  console.log('loaded from the title without asking:', await state());
  await shot('from-title');

  const bulk = await page.evaluate(async () => {
    const { saveSlot } = await import('/superhumans/src/campaign/slots.ts');
    const c = window.__sh.campaign();
    const t0 = performance.now();
    for (let i = 1; i <= 400; i++) await saveSlot(c, `Copy ${i}`);
    return { ms: Math.round(performance.now() - t0), mb: +((JSON.stringify(c).length * 400) / 1e6).toFixed(1) };
  });
  console.log(`400 more slots, ${bulk.mb} MB of saves, in ${bulk.ms} ms`);
  const t0 = Date.now();
  await open();
  await page.waitForFunction(() => document.querySelectorAll('.slot').length > 400);
  console.log(`listed ${await page.evaluate(() => document.querySelectorAll('.slot').length)} slots in ${Date.now() - t0} ms`);
  await shot('many');
  await onSlot('Copy 1', 'Load');
  await yes('Load');
  console.log('loaded "Copy 1":', await state());
}

if (scenario === 'camera') {
  // Zooming right out from close in used to send the camera to NaN for good: a blank map, and flights that never end.
  await newGame();
  const cam = () => page.evaluate(() => {
    const c = window.__sh.view.cam;
    return { x: +c.x.toFixed(2), y: +c.y.toFixed(2), mpp: +c.mpp.toPrecision(3) };
  });
  // In the page: whether a flight is over within five seconds, and where the camera is then.
  await page.evaluate(() => {
    window.__landed = async (flight) => {
      const c = window.__sh.view.cam;
      const done = await Promise.race([flight.then(() => true), new Promise((r) => setTimeout(() => r(false), 5000))]);
      return { done, at: { x: +c.x.toFixed(2), y: +c.y.toFixed(2), mpp: +c.mpp.toPrecision(3) } };
    };
  });
  console.log('street level at HQ:', await page.evaluate(() => window.__landed(window.__sh.view.flyTo({ x: 0.5, y: 0.3, mpp: 1 / 140 }, { maxMs: 400 }))));
  await clickText('button', 'Region');
  await sleep(2500);
  console.log('after Region:', await cam());
  await shot('region-from-hq');
  await page.evaluate(() => {
    window.__sh.view.cam.y = NaN;
    window.__sh.view.requestRender();
  });
  await sleep(500);
  console.log('after a NaN with nothing flying:', await cam());
  console.log('flying from a NaN:', await page.evaluate(() => {
    const v = window.__sh.view;
    v.cam.x = NaN;
    return window.__landed(v.flyTo({ x: 5000, y: 3000, mpp: 0.5 }));
  }));
  console.log('flying to a NaN:', await page.evaluate(() => window.__landed(window.__sh.view.flyTo({ x: NaN, y: 0, mpp: 1 }))));
  await shot('recovered');
}

if (scenario === 'sense') {
  await newGame();
  const job = await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    const s = c.sightings.find((x) => x.kind === 'threat' && x.threat.members.length >= 2) ?? c.sightings.find((x) => x.kind === 'threat');
    s.found = true;
    const p = sh.stage(s, 'bank');
    const squad = [sh.hero(5, 'Thinker'), sh.hero(5, 'Brute'), sh.hero(5, 'Blaster')];
    // As sharp as a pair of thermal goggles: a better Thinker pinpoints the whole crew from where the squad pulls up.
    for (const p of squad[0].powers) if (p.cls === 'Thinker') p.rating = 2;
    sh.startBattle(s, squad);
    return { crew: s.threat.members.map((m) => m.name), squad: squad.map((h) => `${h.name}: ${h.powers.map((x) => `${x.cls} ${x.rating}`).join(', ')}`) };
  });
  console.log('job', job);
  await sleep(4500);
  await shot('opening');
  const info = () => page.evaluate(() => {
    const scr = window.__sh.screen();
    const b = scr.b;
    const bd = b.scene.building;
    return {
      bank: bd && { id: bd.id, x0: bd.x0, y0: bd.y0, x1: bd.x1, y1: bd.y1, mapped: b.mapped[0].has(bd.id) },
      blips: scr.playback.sensed().map((s) => ({ x: s.x, y: s.y, size: s.size, people: s.people })),
      seen: b.units.filter((u) => u.team !== 0 && scr.playback.shown(u)).map((u) => u.name),
      squad: b.units.filter((u) => u.team === 0).map((u) => `${u.name} ${u.x},${u.y}${u.aboard ? ' aboard' : ''}`),
    };
  });
  const before = await info();
  console.log('before', before);
  const bd = before.bank;
  const closeup = async (name) => {
    if (!bd) return;
    await page.evaluate((r) => window.__sh.view.flyTo(window.__sh.view.fitPoints([{ x: r.x0, y: r.y0 }, { x: r.x1, y: r.y1 }], 140, 1 / 40)), bd);
    await sleep(2200);
    await shot(name);
  };
  await closeup('bank-unmapped');
  const blip = before.blips[0];
  if (blip) {
    // Frame the Thinker and the sensed square, pick Analyze, and hover over the square.
    await page.evaluate((s) => {
      const scr = window.__sh.screen();
      const u = scr.b.units.find((x) => x.team === 0 && x.powers.some((p) => p.cls === 'Thinker'));
      scr.select(u);
      const v = window.__sh.view;
      // Leave room at the bottom for the unit panel.
      const pts = [{ x: u.x, y: u.y }, { x: s.x, y: s.y }, { x: s.x + s.size, y: s.y + s.size }];
      const y0 = Math.min(...pts.map((q) => q.y));
      const y1 = Math.max(...pts.map((q) => q.y));
      pts.push({ x: u.x, y: y1 + 0.6 * (y1 - y0 + 50) });
      return v.flyTo(v.fitPoints(pts, 160, 1 / 10));
    }, blip);
    await sleep(2200);
    await clickText('button.act', 'Analyze');
    await sleep(300);
    const at = await page.evaluate((s) => {
      const cam = window.__sh.view.cam;
      return { x: cam.sx(s.x + s.size / 2), y: cam.sy(s.y + s.size / 2) };
    }, blip);
    await page.mouse.move(at.x, at.y);
    await sleep(500);
    await shot('analyze-aim');
    await page.mouse.click(at.x, at.y);
    await sleep(4000);
    await shot('analyzed');
    console.log('after', await info());
    console.log('log', await page.evaluate(() => [...document.querySelectorAll('.log div')].slice(-4).map((d) => d.textContent)));
    await closeup('bank-mapped');
  }
}

if (scenario === 'rooms') {
  await newGame();
  await page.evaluate(() => {
    const sh = window.__sh;
    const c = sh.campaign();
    const s = c.sightings.find((x) => x.kind === 'threat' && x.threat.members.length >= 2) ?? c.sightings.find((x) => x.kind === 'threat');
    s.found = true;
    sh.stage(s, 'bank');
    const squad = [sh.hero(5, 'Brute'), sh.hero(5, 'Blaster')];
    // Nobody who could map the place, so they'll have to look; and nobody who flies, whose reach isn't drawn.
    for (const hero of squad) hero.powers = hero.powers.filter((p) => p.cls !== 'Thinker' && p.cls !== 'Mover');
    sh.startBattle(s, squad);
  });
  await sleep(4500);
  const bd = await page.evaluate(() => {
    const bd = window.__sh.screen().b.scene.building;
    return bd && { x0: bd.x0, y0: bd.y0, x1: bd.x1, y1: bd.y1 };
  });
  console.log('bank', bd);
  if (bd) {
    const closeup = async (name) => {
      await page.evaluate((r) => window.__sh.view.flyTo(window.__sh.view.fitPoints([{ x: r.x0, y: r.y0 }, { x: r.x1, y: r.y1 }], 140, 1 / 40)), bd);
      await sleep(2200);
      await shot(name);
    };
    await closeup('bank-unseen');
    // One of the squad steps in through the front door; the other knocks a hole in a wall and looks through it.
    const seen = await page.evaluate(async () => {
      const R = await import('/superhumans/src/battle/rules.ts');
      const C = await import('/superhumans/src/world/city.ts');
      const scr = window.__sh.screen();
      const b = scr.b;
      const bd = b.scene.building;
      const [walker, looker] = b.units.filter((u) => u.team === 0 && u.kind !== 'vehicle');
      for (const u of [walker, looker]) u.aboard = undefined;
      const door = bd.doors[0];
      const step = { x: door.x === bd.x0 ? 1 : door.x === bd.x1 - 1 ? -1 : 0, y: door.y === bd.y0 ? 1 : door.y === bd.y1 - 1 ? -1 : 0 };
      walker.x = door.x + step.x * 2;
      walker.y = door.y + step.y * 2;
      // A stretch of wall well away from that door, with a room behind it.
      let hole = null;
      for (let y = bd.y0 + 2; y < bd.y1 - 2 && !hole; y++) {
        for (const [x, out, inn] of [[bd.x0, -6, 1], [bd.x1 - 1, 6, -1]]) {
          if (C.partAt(bd, x, y) === C.Part.Wall && C.roomAt(bd, x + inn, y) >= 0 && C.roomAt(bd, x + inn, y) !== C.roomAt(bd, walker.x, walker.y)) {
            hole = { x, y, out };
            break;
          }
        }
      }
      if (hole) {
        b.city.addHit({ x: hole.x + 0.5, y: hole.y + 0.5, r: 0.4, square: true, dmg: bd.wallHp });
        looker.x = hole.x + hole.out;
        looker.y = hole.y;
      }
      b.version++;
      R.updateSightings(b);
      scr.renderHud();
      window.__sh.view.requestRender();
      return { rooms: C.planOf(bd).rooms.length, seen: [...(b.rooms[0].get(bd.id) ?? [])], hole };
    });
    console.log('seen', seen);
    await closeup('bank-two-rooms-seen');
    // Selected with a short move left, the walker's reach is drawn over the map: it mustn't give the rooms away.
    await page.evaluate(() => {
      const scr = window.__sh.screen();
      const walker = scr.b.units.find((u) => u.team === 0 && u.kind !== 'vehicle');
      walker.moveLeft = 40;
      scr.select(walker);
    });
    await closeup('bank-reach');
  }
}

await browser.close();
