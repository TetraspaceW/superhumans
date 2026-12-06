import './styles.css';
import { ELEMENTS, ELEMENT_INFO } from './core/elements';
import { CLASSES, CLASS_INFO, RATING_LABELS, type PowerClass } from './core/powers';
import { hashStr, makeRng } from './core/rng';
import { blastRange, damageFor, formatMeters, formatNum, hpFor, moveRange } from './core/scale';
import { createBattle } from './battle/rules';
import {
  advanceDay, clearSave, gadgetsFor, load, newCampaign, populateCity, save, starterChoices,
  type Campaign, type ThreatSighting,
} from './campaign/state';
import { generateHero, generateThreat, type Hero } from './core/generate';
import { MapView } from './render/mapview';
import { buildingsInBlock } from './world/city';
import { BattleScreen, type BattleOutcome } from './ui/battleScreen';
import { heroCard } from './ui/cards';
import { h, modal, toast } from './ui/dom';
import { HubScreen, MAX_ROSTER } from './ui/hubScreen';

const canvas = document.getElementById('map') as HTMLCanvasElement;
let campaign: Campaign | null = load();
const view = new MapView(canvas, campaign?.worldSeed ?? 1234);
view.cam.set(view.regionView());
let screen: HubScreen | BattleScreen | null = null;

const hubHooks = {
  startBattle,
  showHelp,
  newGame: () => {
    const body = h('div');
    const dlg = modal(body);
    body.append(
      h('h2', null, 'Start over?'),
      h('p', null, 'Your current city, roster and renown will be lost.'),
      h('div', { class: 'card-foot' }, h('button', { class: 'primary', onclick: () => { dlg.close(); startNew(); } }, 'New game'), h('button', { class: 'ghost', onclick: () => dlg.close() }, 'Cancel')),
    );
  },
};

function enterHub(focus?: { x: number; y: number }): void {
  screen?.destroy();
  const c = campaign!;
  screen = new HubScreen(view, c, hubHooks);
  if (focus) void view.flyTo({ ...focus, mpp: Math.max(view.cam.mpp, 8) }, { maxMs: 2000 });
  else void view.flyTo(view.cam.fit(-20_000, -20_000, 20_000, 20_000, 40), { maxMs: 2000 });
}

function showTitle(): void {
  const c = campaign;
  const body = h(
    'div',
    { class: 'title' },
    h('h1', null, 'SUPERHUMANS'),
    h('p', { class: 'lead' }, 'Find capes. Recruit them. Fight at every scale — from two fists at arm\'s reach to a hundred kilometres of city.'),
    h(
      'div',
      { class: 'card-foot center' },
      c && c.roster.length ? h('button', { class: 'primary', onclick: () => { dlg.close(); enterHub(); } }, `Continue · day ${c.day}, ${c.roster.length} capes`) : null,
      h('button', { class: c && c.roster.length ? '' : 'primary', onclick: () => { dlg.close(); startNew(); } }, 'New game'),
      h('button', { class: 'ghost', onclick: () => showHelp() }, 'How to play'),
    ),
  );
  const dlg = modal(body, { dismissable: false });
}

function startNew(): void {
  clearSave();
  const seed = (Math.random() * 2 ** 31) | 0;
  campaign = newCampaign(seed);
  view.setWorld(seed);
  screen?.destroy();
  screen = null;
  const choices = starterChoices(campaign);
  const body = h('div');
  const dlg = modal(body, { wide: true, dismissable: false });
  const pick = (hero: Hero) => {
    dlg.close();
    campaign!.roster.push(hero);
    populateCity(campaign!);
    save(campaign!);
    enterHub();
    toast('Scroll in on the city to find capes and threats.', 'info', 5000);
  };
  body.append(
    h('h2', null, 'Choose your first cape'),
    h('p', { class: 'muted' }, 'Every power has a class, a rating from 1 to 10, and one of eight elements. Any element can go with any power.'),
    h('div', { class: 'roster-grid' }, choices.map((hero) => heroCard(hero, { footer: [h('button', { class: 'primary', onclick: () => pick(hero) }, 'Choose')] }))),
  );
}

function startBattle(s: ThreatSighting, squad: Hero[]): void {
  const c = campaign!;
  screen?.destroy();
  const b = createBattle({
    worldSeed: c.worldSeed,
    seed: hashStr(`${s.id}:${c.day}:${c.nonce++}`),
    center: { x: s.x, y: s.y },
    player: squad.map((hero) => ({ hero, gadgets: gadgetsFor(c, hero.id) })),
    enemy: s.threat.members.map((hero) => ({ hero })),
  });
  const bs = new BattleScreen(view, b, (o) => endBattle(s, o));
  screen = bs;
  void bs.start();
}

function endBattle(s: ThreatSighting, o: BattleOutcome): void {
  const c = campaign!;
  const b = o.battle;
  screen?.destroy();
  screen = null;
  const won = o.winner === 0 && !o.retreated;
  const lines: (HTMLElement | null)[] = [];
  let offer: Hero | null = null;
  if (won) {
    c.renown += s.threat.reward;
    c.victories++;
    c.sightings = c.sightings.filter((x) => x !== s);
    lines.push(h('p', { class: 'big' }, `+◆ ${s.threat.reward} renown`));
    const beaten = s.threat.members.filter((m) => !m.mook);
    if (beaten.length && c.roster.length < MAX_ROSTER && Math.random() < 0.4) offer = beaten[Math.floor(Math.random() * beaten.length)];
  } else {
    lines.push(h('p', null, o.retreated ? 'You pulled out. The threat is still out there.' : 'Your squad was defeated. They\'ll recover, but the threat is still out there.'));
  }
  const biggest = b.craters.filter((x) => !x.scorch).reduce((m, x) => Math.max(m, x.r), 0);
  const fallen = b.units.filter((u) => u.down && u.team === 1 && (u.kind === 'hero' || u.kind === 'mook')).length;
  lines.push(
    h('p', { class: 'muted' }, `${b.turn} turn(s). ${fallen} enemies down. ${biggest > 0 ? `Largest crater: ${formatMeters(biggest * 2)} across.` : ''}`),
  );
  advanceDay(c);
  save(c);

  const body = h('div', { class: 'result' }, h('h2', { class: won ? 'good' : 'bad' }, won ? 'Victory' : o.retreated ? 'Retreat' : 'Defeat'), ...lines);
  const dlg = modal(body, { wide: !!offer, dismissable: false });
  const back = () => {
    dlg.close();
    enterHub({ x: s.x, y: s.y });
  };
  if (offer) {
    const hero = offer;
    body.append(
      h('p', null, `${hero.name} was impressed and offers to join you.`),
      heroCard(hero, {
        footer: [
          h('button', { class: 'primary', onclick: () => { c.roster.push(hero); save(c); toast(`${hero.name} joins your team!`, 'good'); back(); } }, 'Welcome aboard'),
          h('button', { class: 'ghost', onclick: back }, 'Decline'),
        ],
      }),
    );
  } else {
    body.append(h('div', { class: 'card-foot' }, h('button', { class: 'primary', onclick: back }, 'Back to the city')));
  }
}

function showHelp(): void {
  const scale = h(
    'table',
    { class: 'tbl' },
    h('tr', null, h('th', null, 'Rating'), h('th', null, 'Means'), h('th', null, 'Damage'), h('th', null, 'HP (Brute)'), h('th', null, 'Mover range'), h('th', null, 'Blaster range')),
    Array.from({ length: 10 }, (_, i) => i + 1).map((r) =>
      h('tr', null, h('td', null, h('b', null, String(r))), h('td', null, RATING_LABELS[r]), h('td', null, formatNum(damageFor(r))), h('td', null, formatNum(hpFor(r))), h('td', null, formatMeters(moveRange(r))), h('td', null, formatMeters(blastRange(r)))),
    ),
  );
  const classes = h('table', { class: 'tbl' }, CLASSES.map((c) => h('tr', null, h('td', { class: 'sym' }, CLASS_INFO[c].symbol), h('td', null, h('b', null, c)), h('td', null, CLASS_INFO[c].summary))));
  const elements = h(
    'table',
    { class: 'tbl' },
    ELEMENTS.map((e) => {
      const i = ELEMENT_INFO[e];
      return h('tr', null, h('td', { class: 'sym', style: { color: i.color } }, `${i.trigram} ${e}`), h('td', null, h('b', null, i.en), ` (${i.pinyin})`), h('td', null, h('b', null, i.effectName), ': ', i.effectDesc, i.aquatic ? ' Lets the hero stand on water.' : ''));
    }),
  );
  const body = h(
    'div',
    { class: 'help' },
    h('h2', null, 'How to play'),
    h(
      'ul',
      null,
      h('li', null, h('b', null, 'City: '), 'zoom and pan to find sightings. Loud, strong capes show up from across the region; weak or stealthy ones only when you zoom in close. Recruit capes with renown; take on threats to earn it.'),
      h('li', null, h('b', null, 'Battle: '), 'each unit gets one move (any distance up to its range) and one action per turn. Click ground to move — the destination snaps to whatever grid level you are viewing, so zoom out to cross a city, zoom in to step beside someone. Click an enemy to attack; if it is out of range your cape moves in first.'),
      h('li', null, h('b', null, 'Scale: '), 'ratings are logarithmic. Every two ratings is ~10× the damage and HP, and ranges grow from metres to a hundred kilometres. A 10 can only really be hurt by another 10 — or by a Trump who drags its ratings down.'),
      h('li', null, h('b', null, 'Fog: '), 'you see enemies within your vision plus their signature (strong powers are loud). Thinkers see further; Strangers are hard to spot. Enemy powers stay unknown until used or Analyzed.'),
      h('li', null, h('b', null, 'Buildings: '), 'walls block walking and sight. Movers fly over them; everyone else goes around or in through the doors. Brutes, and Breakers in breaker state, crash straight through any wall they can break in one blow. Duck inside to hide: only Thinkers, or enemies close enough to hear you, will notice. Blasters need a clear line of fire. Hit a wall with any melee or ranged attack to breach it (walls have HP). Shakers do ×6 damage to structures and can bring whole blocks down on whoever is inside.'),
      h('li', null, h('b', null, 'Controls: '), 'scroll / Q E to zoom · drag or WASD to pan · 1–6 jump to 1 m … 100 km grids · Tab next unit · Enter end turn · Space skip animation · F fit · Esc / right-click cancel.'),
    ),
    h('h3', null, 'Ratings'),
    scale,
    h('h3', null, 'Classes'),
    classes,
    h('h3', null, 'Elements — any element can go with any power'),
    elements,
    h('p', { class: 'muted small' }, `Durability is max(2, Brute, top rating − 3), so strong capes are tough even without a Brute rating. An unpowered human has ${formatNum(hpFor(2))} HP and runs ${formatMeters(moveRange(0))} a turn.`),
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
    view, campaign: () => campaign, screen: () => screen, startBattle, startNew,
    hero: (tier: number, cls?: PowerClass) => generateHero(rng, tier, { cls }),
    threat: (tier: number) => generateThreat(rng, tier),
    buildingsInBlock,
  };
}
