import './styles.css';
import { ELEMENTS, ELEMENT_INFO, SUBELEMENT_INFO, subelementsOf } from './core/elements';
import { CLASSES, CLASS_INFO, type PowerClass } from './core/powers';
import { hashStr, makeRng } from './core/rng';
import { formatMeters, formatNum } from './core/format';
import { ROUND_SECONDS, blastRange, damageFor, hpFor, moveRange } from './core/scale';
import { FOR_SALE, VEHICLES, vehicleSpeed } from './core/vehicles';
import { PINPOINT, createBattle, runningAt } from './battle/rules';
import { acceptDefector, resolveBattle, type ScarBase } from './campaign/aftermath';
import { liveCraters, liveFields, liveHits } from './campaign/damage';
import { landPoint, placeName } from './campaign/places';
import { battleScene, civilianNote, planCrime, turfCrew } from './campaign/scenes';
import {
  advanceDay, kitFor, load, newCampaign, populateCity, save, starterChoices,
  type Campaign, type OwnedVehicle, type ThreatSighting,
} from './campaign/state';
import { tutorialHires, tutorialStarters } from './campaign/tutorial';
import { turfCrews, villainById } from './campaign/underworld';
import { OUTDOORS, generateHero, generateHuman, generateThreat, type Hero } from './core/generate';
import { strings } from './i18n';
import { MapView } from './render/mapview';
import { buildingAt, buildingsInBlock } from './world/city';
import { BattleScreen, type BattleOutcome } from './ui/battleScreen';
import { heroCard } from './ui/cards';
import { showEndgameVictory } from './ui/caseboard';
import { ask, h, modal, toast } from './ui/dom';
import { HubScreen } from './ui/hubScreen';
import { openSaves } from './ui/saves';
import { Tutorial, firstSuperhumanNote } from './ui/tutorial';

// The stylesheet's one piece of text: the badge on what the tutorial recommends.
document.documentElement.style.setProperty('--recommended', JSON.stringify(strings.cards.recommended));

const canvas = document.getElementById('map') as HTMLCanvasElement;
let campaign: Campaign | null = load();
const view = new MapView(canvas, campaign?.worldSeed ?? 1234);
view.cam.set(view.regionView());
let screen: HubScreen | BattleScreen | null = null;
/** The tutorial's coach, while the campaign is playing through it. */
let tutorial: Tutorial | null = null;

const hubHooks = {
  startBattle,
  showHelp,
  changed: () => tutorial?.refresh(),
  saves: () =>
    openSaves({
      current: campaign!, replaces: true, load: resume,
      newGame: () => ask(strings.title.startOver, strings.title.startOverText, strings.title.newGame, () => startNew()),
    }),
};

function enterHub(focus?: { x: number; y: number }): void {
  screen?.destroy();
  const c = campaign!;
  const hub = new HubScreen(view, c, hubHooks);
  screen = hub;
  if (c.tutorial && !tutorial) tutorial = new Tutorial(c, () => (tutorial = null));
  // Coming back from a fight, stay close enough to see what it did to the city.
  if (focus) void view.flyTo({ ...focus, mpp: Math.min(60, Math.max(view.cam.mpp * 1.5, 1)) }, { maxMs: 2000 });
  else void view.flyTo(view.cam.fit(-20_000, -20_000, 20_000, 20_000, 40), { maxMs: 2000 });
  tutorial?.atHq(hub);
}

function showTitle(): void {
  const c = campaign;
  const { title } = strings;
  /** Start a new city, asking first if there's a game in progress it would replace. */
  const begin = (guided: boolean) => {
    const go = () => {
      dlg.close();
      startNew(guided);
    };
    if (c?.roster.length) ask(title.startOver, title.startOverText, guided ? title.tutorial : title.newGame, go);
    else go();
  };
  const holo = h('div', {
    class: 'title-holo',
    'aria-hidden': 'true',
    html: `<svg viewBox="0 0 240 240" width="100%" height="100%" fill="none" xmlns="http://www.w3.org/2000/svg">
      <circle cx="120" cy="120" r="108" stroke="rgba(56,232,255,0.38)" stroke-width="0.9" stroke-dasharray="4 6"/>
      <circle cx="120" cy="120" r="82" stroke="rgba(220,252,255,0.28)" stroke-width="0.7"/>
      <polygon points="120,18 208,69 208,171 120,222 32,171 32,69" stroke="#38e8ff" stroke-width="1.3"/>
      <polygon points="120,42 188,81 188,159 120,198 52,159 52,81" stroke="#b8fbff" stroke-width="1" stroke-dasharray="6 4"/>
      <polygon points="120,68 165,94 165,146 120,172 75,146 75,94" stroke="#38e8ff" stroke-width="1.2" fill="rgba(56,232,255,0.06)"/>
      <line x1="120" y1="18" x2="120" y2="222" stroke="rgba(56,232,255,0.28)" stroke-width="0.8"/>
      <line x1="32" y1="69" x2="208" y2="171" stroke="rgba(56,232,255,0.28)" stroke-width="0.8"/>
      <line x1="208" y1="69" x2="32" y2="171" stroke="rgba(56,232,255,0.28)" stroke-width="0.8"/>
    </svg>`,
  });
  const body = h(
    'div',
    { class: 'title' },
    holo,
    h('h1', null, title.name),
    h(
      'div',
      { class: 'card-foot center' },
      c && c.roster.length ? h('button', { class: 'primary', onclick: () => { dlg.close(); enterHub(); } }, title.continue(c.day, c.roster.length)) : null,
      h('button', { class: c && c.roster.length ? '' : 'primary', onclick: () => begin(false) }, title.newGame),
      h('button', { onclick: () => openSaves({ replaces: !!c?.roster.length, load: (loaded) => { dlg.close(); resume(loaded); } }) }, title.loadGame),
      h('button', { onclick: () => begin(true) }, title.tutorial),
      h('button', { class: 'ghost', onclick: () => showHelp() }, title.howToPlay),
    ),
  );
  const dlg = modal(body, { dismissable: false });
}

/** Pick up a campaign loaded from a save slot. */
function resume(c: Campaign): void {
  if (c.worldSeed !== campaign?.worldSeed) view.setWorld(c.worldSeed);
  campaign = c;
  save(c);
  tutorial?.destroy();
  tutorial = null;
  enterHub();
}

/** Start a new city, with the tutorial's coach if `guided`. */
function startNew(guided = false): void {
  // The old autosave stays until there's someone on the new roster to save, so closing the page here loses nothing.
  const seed = (Math.random() * 2 ** 31) | 0;
  campaign = newCampaign(seed);
  view.setWorld(seed);
  screen?.destroy();
  screen = null;
  tutorial?.destroy();
  tutorial = null;
  if (guided) {
    campaign.tutorial = { step: 'hero', hires: [] };
    tutorial = new Tutorial(campaign, () => (tutorial = null));
    tutorial.chooseSuperhuman();
  }
  const choices = guided ? tutorialStarters(campaign) : starterChoices(campaign);
  const body = h('div');
  const dlg = modal(body, { wide: true, dismissable: false });
  const pick = (hero: Hero) => {
    dlg.close();
    const c = campaign!;
    c.roster.push(hero);
    populateCity(c);
    if (c.tutorial) Object.assign(c.tutorial, { step: 'hire', hires: tutorialHires(c) });
    save(c);
    enterHub();
    if (!guided) toast(strings.starter.spotted, 'info', 5000);
  };
  const card = (hero: Hero) => {
    const note = guided ? firstSuperhumanNote(hero) : null;
    const el = heroCard(hero, { footer: [note ? h('span', { class: 'small rec-note' }, note) : null, h('button', { class: 'primary', onclick: () => pick(hero) }, strings.starter.choose)] });
    el.classList.toggle('recommended', !!note);
    return el;
  };
  body.append(
    h('h2', null, strings.starter.heading),
    h('p', { class: 'muted' }, strings.starter.intro),
    h('div', { class: 'roster-grid' }, choices.map(card)),
  );
}

function startBattle(s: ThreatSighting, squad: Hero[], rides: OwnedVehicle[] = []): void {
  const c = campaign!;
  screen?.destroy();
  // The tutorial's first fight starts the way the simulator played it out.
  const first = c.tutorial?.jobId === s.id ? c.tutorial : undefined;
  const b = createBattle({
    worldSeed: c.worldSeed,
    seed: first?.seed ?? hashStr(`${s.id}:${c.day}:${c.nonce++}`),
    center: { x: s.x, y: s.y },
    player: squad.map((hero) => ({ hero, kit: kitFor(c, hero.id) })),
    enemy: s.threat.members.map((hero) => ({ hero, known: villainById(c, hero.id)?.known, crew: turfCrew(s, hero) })),
    scars: { hits: liveHits(c.damage, c.day), craters: liveCraters(c.damage, c.day), fields: liveFields(c.damage, c.day) },
    scene: battleScene(s, turfCrews(c, s)),
    rides,
  });
  const base: ScarBase = { hits: b.city.hits.length, craters: b.craters.length, fields: b.city.fields.length };
  const bs = new BattleScreen(view, b, (o) => endBattle(s, o, base));
  screen = bs;
  if (first) tutorial?.inBattle(bs);
  else tutorial?.away();
  void bs.start();
}

const names = (hs: Hero[]): string => strings.list(hs.map((x) => x.name));

function endBattle(s: ThreatSighting, o: BattleOutcome, base: ScarBase): void {
  const c = campaign!;
  const b = o.battle;
  screen?.destroy();
  screen = null;
  const a = resolveBattle(c, s, b, o.retreated, base);
  const { result } = strings;
  const lines: (HTMLElement | null)[] = [];
  if (a.won) {
    lines.push(h('p', { class: 'big' }, result.reward(a.reward)));
    if (a.captured.length) lines.push(h('p', null, result.captured(names(a.captured.map((v) => v.hero)))));
    if (a.arcNote) lines.push(h('p', { class: 'arc-note' }, a.arcNote));
    if (a.leadDropped) lines.push(h('p', { class: 'lead-drop' }, result.lead(a.leadDropped.title, Math.max(1, a.leadDropped.expiresDay - c.day))));
  } else {
    lines.push(h('p', null, a.retreated ? result.pulledOut : result.defeated));
    const carried = a.carriedOff.length ? result.carriedOff(names(a.carriedOff), a.carriedOff.length) : '';
    if (a.ongoing) lines.push(h('p', null, result.stillOut(carried)));
    else if (carried) lines.push(h('p', null, carried));
  }
  if (a.freed || a.harmed) {
    const counts = strings.list([a.freed ? result.freed(a.freed) : '', a.harmed ? result.harmed(a.harmed) : ''].filter(Boolean));
    const sign = a.civilianRenown < 0 ? '−' : '+';
    lines.push(h('p', { class: a.harmed > a.freed ? 'bad' : '' }, result.civilianRenown(counts, sign, Math.abs(a.civilianRenown))));
  }
  if (a.harmedByOthers) lines.push(h('p', { class: 'bad' }, result.harmedByOthers(a.harmedByOthers)));
  if (a.razed) lines.push(h('p', { class: 'bad' }, result.razed(a.razed, -a.razedRenown)));
  const laid = a.hurt.filter((x) => x.outUntil !== undefined);
  const wounded = a.hurt.filter((x) => x.outUntil === undefined);
  if (laid.length) lines.push(h('p', { class: 'bad' }, result.laidUp(Math.max(...laid.map((x) => x.outUntil!)), names(laid))));
  if (wounded.length) lines.push(h('p', null, result.wounded(strings.list(wounded.map((x) => result.hurt(x.name, Math.round((x.health ?? 1) * 100)))))));
  if (a.wrecked.length) lines.push(h('p', { class: 'bad' }, result.wrecked(strings.list(a.wrecked.map((v) => v.name)), a.wrecked.length)));
  const condition = (v: OwnedVehicle) =>
    strings.list([v.health !== undefined ? result.health(Math.round(v.health * 100)) : '', v.wear ? result.runningAt(Math.round(runningAt(v.wear) * 100)) : ''].filter(Boolean));
  if (a.dented.length) lines.push(h('p', null, result.dented(strings.list(a.dented.map((v) => result.dentedOne(v.name, condition(v)))))));
  if (a.toppled) lines.push(h('p', null, result.toppled(a.toppled, a.repair)));
  else if (a.repair) lines.push(h('p', { class: 'muted' }, result.repair(a.repair)));
  const biggest = b.craters.slice(base.craters).filter((x) => !x.scorch).reduce((m, x) => Math.max(m, x.r), 0);
  const fallen = b.units.filter((u) => u.down && u.team === 1 && (u.kind === 'hero' || u.kind === 'mook')).length;
  lines.push(h('p', { class: 'muted' }, result.summary(b.turn, fallen, biggest > 0 ? formatMeters(biggest * 2) : null)));
  if (c.tutorial?.jobId === s.id) tutorial?.fought(a.won);
  advanceDay(c);
  save(c);

  const body = h('div', { class: 'result' }, h('h2', { class: a.won ? 'good' : 'bad' }, a.won ? result.victory : a.retreated ? result.retreat : result.defeat), ...lines);
  const dlg = modal(body, { wide: !!a.offer, dismissable: false });
  const back = () => {
    dlg.close();
    if (c.arc?.endgamePending) {
      showEndgameVictory(c, () => {
        save(c);
        enterHub({ x: s.x, y: s.y });
      });
      return;
    }
    enterHub({ x: s.x, y: s.y });
  };
  if (a.offer) {
    const hero = a.offer;
    body.append(
      h('p', null, result.defector(hero.name)),
      heroCard(hero, {
        footer: [
          h('button', { class: 'primary', onclick: () => { acceptDefector(c, hero); save(c); toast(result.joins(hero.name), 'good'); back(); } }, result.welcome),
          h('button', { class: 'ghost', onclick: back }, result.decline),
        ],
      }),
    );
  } else {
    body.append(h('div', { class: 'card-foot' }, h('button', { class: 'primary', onclick: back }, result.back)));
  }
}

function showHelp(): void {
  const { help } = strings;
  const scale = h(
    'table',
    { class: 'tbl' },
    h('tr', null, help.scale.map((x) => h('th', null, x))),
    Array.from({ length: 10 }, (_, i) => i + 1).map((r) =>
      h('tr', null, h('td', null, h('b', null, String(r))), h('td', null, strings.ratings[r]), h('td', null, formatNum(damageFor(r))), h('td', null, formatNum(hpFor(r))), h('td', null, formatMeters(moveRange(r))), h('td', null, formatMeters(blastRange(r)))),
    ),
  );
  const classes = h('table', { class: 'tbl' }, CLASSES.map((c) => h('tr', null, h('td', { class: 'sym' }, CLASS_INFO[c].symbol), h('td', null, h('b', null, strings.classes[c].name)), h('td', null, strings.classes[c].summary))));
  const elements = h(
    'table',
    { class: 'tbl' },
    ELEMENTS.map((e) => {
      const i = ELEMENT_INFO[e];
      const text = strings.elements[e];
      return h('tr', null, h('td', { class: 'sym', style: { color: i.color } }, `${i.trigram} ${e}`), h('td', null, h('b', null, text.name), ` (${i.pinyin})`), h('td', null, h('b', null, text.effectName), ': ', text.effectDesc, i.aquatic ? help.aquatic : ''), h('td', null, subelementsOf(e).map((s) => h('div', { style: { color: SUBELEMENT_INFO[s].color } }, `${s} ${strings.subelements[s].name}`))));
    }),
  );
  const items = help.items({
    seconds: ROUND_SECONDS,
    run: formatMeters(moveRange(0)),
    car: formatMeters(vehicleSpeed(VEHICLES.car)),
    helicopter: formatMeters(vehicleSpeed(VEHICLES.helicopter)),
    jet: formatMeters(vehicleSpeed(VEHICLES.vtol)),
    garage: FOR_SALE.map((k) => k.name),
    pinpoint: PINPOINT,
  });
  const body = h(
    'div',
    { class: 'help' },
    h('h2', null, help.heading),
    h('ul', null, items.map(([head, text]) => h('li', null, h('b', null, head), text))),
    h('h3', null, help.ratings),
    scale,
    h('h3', null, help.classes),
    classes,
    h('h3', null, help.elements),
    elements,
    h('p', { class: 'muted small' }, help.subelements),
    h('p', { class: 'muted small' }, help.durability(formatNum(hpFor(2)), formatMeters(moveRange(0)), formatNum(hpFor(4)))),
  );
  modal(body, { wide: true });
}

// ------------------------------------------------------------------ keyboard

// Don't leave buttons focused: Enter / Space are game shortcuts and would re-click them.
document.addEventListener('click', (e) => (e.target as HTMLElement).closest?.('button')?.blur());

window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA')) return;
  if (document.querySelector('.modal-back')) {
    if (e.key === 'Escape') {
      const back = document.querySelectorAll<HTMLElement>('.modal-back');
      const last = back[back.length - 1];
      if (!last.dataset.locked) last.remove();
    }
    return;
  }
  if (screen?.onKey(e)) {
    e.preventDefault();
    return;
  }
  const pan = 90;
  switch (e.key) {
    case 'w': case 'ArrowUp': view.panBy(0, -pan); break;
    case 's': case 'ArrowDown': view.panBy(0, pan); break;
    case 'a': case 'ArrowLeft': view.panBy(-pan, 0); break;
    case 'd': case 'ArrowRight': view.panBy(pan, 0); break;
    case 'q': case '-': view.zoomBy(1.35); break;
    case 'e': case '=': case '+': view.zoomBy(1 / 1.35); break;
    default:
      if (e.key >= '1' && e.key <= '6') void view.zoomToLevel(Number(e.key) - 1);
      else return;
  }
  e.preventDefault();
});

showTitle();

// Dev-only hook for automated playtesting (scripts/playtest.mjs).
if (import.meta.env.DEV) {
  const rng = makeRng(Date.now() >>> 0);
  (window as unknown as Record<string, unknown>).__sh = {
    view, campaign: () => campaign, screen: () => screen, tutorial: () => tutorial, startBattle, startNew,
    days: (n = 1) => {
      for (let i = 0; i < n; i++) advanceDay(campaign!);
      save(campaign!);
      if (screen instanceof HubScreen) screen.render();
    },
    hero: (tier: number, cls?: PowerClass) => generateHero(rng, tier, { cls }),
    human: () => generateHuman(rng),
    threat: (tier: number) => generateThreat(rng, tier),
    /** Move a job to a place for a given crime ('bank', 'docks', …) somewhere within 8 km of the centre (smuggling: the airport). */
    stage: (s: ThreatSighting, act: string) => {
      const seed = campaign!.worldSeed;
      const indoors = (p: ReturnType<typeof planCrime>) => !OUTDOORS.has(p.crime.venue);
      let p = planCrime(seed, rng, landPoint(seed, rng, 8_000), act);
      for (let i = 0; i < 30 && indoors(p) && !buildingAt(p.at.x, p.at.y, seed); i++) p = planCrime(seed, rng, landPoint(seed, rng, 8_000), act);
      Object.assign(s, { x: p.at.x, y: p.at.y, act: p.crime.id, crime: p.crime.text, civilians: p.civilians });
      s.threat.desc = strings.crews.reportedIn(p.crime.text, placeName(p.at.x, p.at.y, seed), civilianNote(p.crime, p.civilians));
      return p;
    },
    buildingsInBlock,
  };
}
