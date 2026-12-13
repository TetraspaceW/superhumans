import './styles.css';
import { ELEMENTS, ELEMENT_INFO } from './core/elements';
import { CLASSES, CLASS_INFO, RATING_LABELS, type PowerClass } from './core/powers';
import { hashStr, makeRng } from './core/rng';
import { ROUND_SECONDS, blastRange, damageFor, formatMeters, formatNum, hpFor, moveRange } from './core/scale';
import { FOR_SALE, VEHICLES, vehicleSpeed } from './core/vehicles';
import { PINPOINT, createBattle, runningAt } from './battle/rules';
import { acceptDefector, resolveBattle, type ScarBase } from './campaign/aftermath';
import { liveCraters, liveFields, liveHits } from './campaign/damage';
import { landPoint, placeName } from './campaign/places';
import { battleScene, civilianNote, planCrime, turfCrew } from './campaign/scenes';
import {
  advanceDay, clearSave, kitFor, load, newCampaign, populateCity, save, starterChoices,
  type Campaign, type OwnedVehicle, type ThreatSighting,
} from './campaign/state';
import { tutorialHires, tutorialStarters } from './campaign/tutorial';
import { turfCrews, villainById } from './campaign/underworld';
import { generateHero, generateHuman, generateThreat, type Hero } from './core/generate';
import { MapView } from './render/mapview';
import { buildingAt, buildingsInBlock } from './world/city';
import { BattleScreen, type BattleOutcome } from './ui/battleScreen';
import { heroCard } from './ui/cards';
import { showEndgameVictory } from './ui/caseboard';
import { ask, h, modal, toast } from './ui/dom';
import { HubScreen } from './ui/hubScreen';
import { openSaves } from './ui/saves';
import { Tutorial, firstSuperhumanNote } from './ui/tutorial';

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
      newGame: () => ask('Start over?', "Your current city, roster and renown will be lost, unless you've saved them to a slot.", 'New game', () => startNew()),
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
  const body = h(
    'div',
    { class: 'title' },
    h('h1', null, 'SUPERHUMANS'),
    h('p', { class: 'lead' }, 'Find superhumans. Recruit them. Fight at every scale — from two fists at arm\'s reach to a hundred kilometres of city.'),
    h(
      'div',
      { class: 'card-foot center' },
      c && c.roster.length ? h('button', { class: 'primary', onclick: () => { dlg.close(); enterHub(); } }, `Continue · day ${c.day}, ${c.roster.length} superhumans`) : null,
      h('button', { class: c && c.roster.length ? '' : 'primary', onclick: () => { dlg.close(); startNew(); } }, 'New game'),
      h('button', { onclick: () => openSaves({ replaces: !!c?.roster.length, load: (loaded) => { dlg.close(); resume(loaded); } }) }, 'Load game'),
      h('button', { onclick: () => { dlg.close(); startNew(true); } }, 'Tutorial'),
      h('button', { class: 'ghost', onclick: () => showHelp() }, 'How to play'),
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
  clearSave();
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
    if (!guided) toast("Superhumans and threats you've spotted are on the map. Quiet ones take longer to find: each day you'll spot more.", 'info', 5000);
  };
  const card = (hero: Hero) => {
    const note = guided ? firstSuperhumanNote(hero) : null;
    const el = heroCard(hero, { footer: [note ? h('span', { class: 'small rec-note' }, note) : null, h('button', { class: 'primary', onclick: () => pick(hero) }, 'Choose')] });
    el.classList.toggle('recommended', !!note);
    return el;
  };
  body.append(
    h('h2', null, 'Choose your first superhuman'),
    h('p', { class: 'muted' }, 'Every power has a class, a rating from 1 to 10, and one of eight elements. Any element can go with any power.'),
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

const names = (hs: Hero[]): string => hs.map((x) => x.name).join(', ');

function endBattle(s: ThreatSighting, o: BattleOutcome, base: ScarBase): void {
  const c = campaign!;
  const b = o.battle;
  screen?.destroy();
  screen = null;
  const a = resolveBattle(c, s, b, o.retreated, base);
  const lines: (HTMLElement | null)[] = [];
  if (a.won) {
    lines.push(h('p', { class: 'big' }, `+◆ ${a.reward} renown`));
    if (a.captured.length) lines.push(h('p', null, `Taken into custody: ${names(a.captured.map((v) => v.hero))}.`));
    if (a.arcNote) lines.push(h('p', { class: 'arc-note' }, a.arcNote));
    if (a.leadDropped) lines.push(h('p', { class: 'lead-drop' }, `◈ New lead added to Caseboard: "${a.leadDropped.title}" (goes cold in ${Math.max(1, a.leadDropped.expiresDay - c.day)}d).`));
  } else {
    lines.push(h('p', null, a.retreated ? 'You pulled out.' : 'Your squad was defeated.'));
    const carried = a.carriedOff.length ? `${names(a.carriedOff)} went down and ${a.carriedOff.length === 1 ? 'was' : 'were'} carried off to recover. ` : '';
    if (a.ongoing) lines.push(h('p', null, `${carried}The ${carried ? 'rest of the ' : ''}crew are still out there, wounds and all.`));
    else if (carried) lines.push(h('p', null, carried));
  }
  const people = (n: number) => `${n} ${n === 1 ? 'civilian' : 'civilians'}`;
  if (a.freed || a.harmed) {
    const counts = [a.freed ? `${people(a.freed)} brought out safe` : '', a.harmed ? `${people(a.harmed)} hurt by your team` : ''].filter(Boolean).join(', ');
    const sign = a.civilianRenown < 0 ? '−' : '+';
    lines.push(h('p', { class: a.harmed > a.freed ? 'bad' : '' }, `${counts}: ${sign}◆ ${Math.abs(a.civilianRenown)} renown.`));
  }
  if (a.harmedByOthers) lines.push(h('p', { class: 'bad' }, `${people(a.harmedByOthers)} hurt by the villains.`));
  if (a.razed) lines.push(h('p', { class: 'bad' }, `${a.razed} building${a.razed === 1 ? '' : 's'} brought down by your team: −◆ ${-a.razedRenown} renown.`));
  const laid = a.hurt.filter((x) => x.outUntil !== undefined);
  const wounded = a.hurt.filter((x) => x.outUntil === undefined);
  if (laid.length) lines.push(h('p', { class: 'bad' }, `Laid up until day ${Math.max(...laid.map((x) => x.outUntil!))}: ${names(laid)}.`));
  if (wounded.length) lines.push(h('p', null, `Wounded: ${wounded.map((x) => `${x.name} (${Math.round((x.health ?? 1) * 100)}%)`).join(', ')}.`));
  if (a.wrecked.length) lines.push(h('p', { class: 'bad' }, `Wrecked: ${a.wrecked.map((v) => v.name).join(', ')}. ${a.wrecked.length === 1 ? "It's" : "They're"} gone.`));
  const condition = (v: OwnedVehicle) =>
    [v.health !== undefined ? `${Math.round(v.health * 100)}%` : '', v.wear ? `running at ${Math.round(runningAt(v.wear) * 100)}%` : ''].filter(Boolean).join(', ');
  if (a.dented.length) lines.push(h('p', null, `Damaged, back in the garage: ${a.dented.map((v) => `${v.name} (${condition(v)})`).join(', ')}.`));
  if (a.toppled) lines.push(h('p', null, `${a.toppled} building${a.toppled === 1 ? '' : 's'} came down. Repair crews will need up to ${a.repair} days.`));
  else if (a.repair) lines.push(h('p', { class: 'muted' }, `The damage will take the city up to ${a.repair} days to fix.`));
  const biggest = b.craters.slice(base.craters).filter((x) => !x.scorch).reduce((m, x) => Math.max(m, x.r), 0);
  const fallen = b.units.filter((u) => u.down && u.team === 1 && (u.kind === 'hero' || u.kind === 'mook')).length;
  lines.push(
    h('p', { class: 'muted' }, `${b.turn} turn(s). ${fallen} enemies down. ${biggest > 0 ? `Largest crater: ${formatMeters(biggest * 2)} across.` : ''}`),
  );
  if (c.tutorial?.jobId === s.id) tutorial?.fought(a.won);
  advanceDay(c);
  save(c);

  const body = h('div', { class: 'result' }, h('h2', { class: a.won ? 'good' : 'bad' }, a.won ? 'Victory' : a.retreated ? 'Retreat' : 'Defeat'), ...lines);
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
      h('p', null, `${hero.name} was impressed and offers to join you once they've recovered.`),
      heroCard(hero, {
        footer: [
          h('button', { class: 'primary', onclick: () => { acceptDefector(c, hero); save(c); toast(`${hero.name} joins your team!`, 'good'); back(); } }, 'Welcome aboard'),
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
      h('li', null, h('b', null, 'City: '), 'superhumans and threats turn up around the city as the days pass. Loud, strong ones are spotted the day they arrive; weak or stealthy ones can take days to find, or slip by unnoticed, and a Thinker on your roster finds more. Recruit superhumans with renown; take on threats to earn it.'),
      h('li', null, h('b', null, 'Hire: '), "ordinary humans also look for work, from street toughs and hired guns to secret agents and martial-arts masters. They have no powers: their training is rated like one, and the best are tough enough to count as Brute 3–4, but they run instead of leaping and use the doors."),
      h('li', null, h('b', null, 'Armoury: '), "equipment (guns, grenades, body armour, goggles) is bought, not built, so anyone can carry it, superhumans included. People you hire bring their own. Everyone carries up to two pieces of kit, counting other Tinkers' gadgets, or all of their own gadgets if they have more."),
      h('li', null, h('b', null, 'Vehicles: '), `a round lasts about ${ROUND_SECONDS} seconds, long enough to run ${formatMeters(moveRange(0))} flat out, so vehicles go at their real speeds: a car does ${formatMeters(vehicleSpeed(VEHICLES.car))} a round, a helicopter ${formatMeters(vehicleSpeed(VEHICLES.helicopter))}, a VTOL jet ${formatMeters(vehicleSpeed(VEHICLES.vtol))}. You start with a car; buy more in the Garage (${FOR_SALE.map((k) => k.name.toLowerCase()).join(', ')}) and choose which to take when you deploy. The squad arrives in them. Vehicles are their real size: a car covers 5 × 3 metres, a helicopter's rotor 13 across, and it only parks where all of it fits. Select a vehicle and click the ground to drive (cars keep out of buildings and narrow alleys and are slow off the road; aircraft fly over everything); select someone and click a vehicle to get in. Nobody can be hit inside a vehicle, but nobody can fight from one either: attacking gets you out first, and once it has moved this turn you can only step out. A wrecked vehicle throws everyone out, hurt (a helicopter crash badly), and is gone for good; damage is repaired a quarter a day.`),
      h('li', null, h('b', null, 'Momentum: '), "vehicles keep going from one round to the next, and can only speed up, brake and turn so much in a round: from a standstill a car gets about 32 m, and at full speed it can't stop in under 40 m or turn sharply. The overlay shows everywhere it could be at the end of the round, bright where it can stop; V switches between arriving as slowly or as fast as it can. Leave a moving vehicle alone and it carries straight on, crashing into whatever's in the way. Nobody can get in or out above 11 km/h without jumping, and jumping out at speed throws you along the road and hurts: at 90 km/h, enough to put down anyone ordinary. A moving vehicle is hard to hit: at 90 km/h nearly half of all shots from half a gun's range miss it, fewer from closer in, and most blows do; fewer for a Thinker, and Heaven attacks never miss. Gunfire shoots a vehicle up rather than wrecking it: it slows down and handles worse until the garage fixes it, and it takes something bigger than the vehicle to wreck it outright."),
      h('li', null, h('b', null, 'Battle: '), 'each unit gets one move (any distance up to its range) and one action per turn. Click ground to move — the destination snaps to whatever grid level you are viewing, so zoom out to cross a city, zoom in to step beside someone. Click an enemy to attack; if it is out of range your superhuman moves in first. Movers and Thinkers dodge some attacks, but the closer in a shot is fired next to the range of the weapon, the less time there is to dodge it: a big blaster at close quarters never misses.'),
      h('li', null, h('b', null, 'Scale: '), 'ratings are logarithmic. Every two ratings is ~10× the damage and HP, and ranges grow from metres to a hundred kilometres. A 10 can only really be hurt by another 10 — or by a Trump who drags its ratings down.'),
      h('li', null, h('b', null, 'Fog: '), `you see enemies within your vision plus their signature (strong powers are loud), if nothing is in the way. Thinkers see further, and sense people through walls: roughly where they are (a dashed square marked ?) as far off as they could see them, exactly where from ${PINPOINT} times closer, and the floor plans of buildings closer still. Analyze does at a distance what a Thinker does close by: aim it at a spot to pin down everyone near it until they next move and map the buildings around it, or at someone to reveal all their powers and expose them as well. Strangers are hard to spot. Enemy powers stay unknown until used or Analyzed.`),
      h('li', null, h('b', null, 'Buildings: '), 'walls block walking and sight. Movers fly over them; everyone else goes around or in through the doors. Brutes, and Breakers in breaker state, can crash straight through any wall they can break in one blow (toggle Smash walls or press B to go around walls instead). Duck inside to hide: only a Thinker close by, or enemies close enough to hear you, will know where you are. Zoomed right in you see inside the rooms someone on your side has been in, looked into from a doorway or through a breach, or a Thinker has mapped; the rest is bare floor. Blasters need a clear line of fire, but an aircraft in the air is over the rooftops: from anywhere out of doors you can see it and shoot at it, and its crew can see you, unless you are under a tree; indoors, only out through a doorway or a hole in the wall. Hit a wall with any melee or ranged attack to breach it (walls have HP). Shakers do ×6 damage to structures and can bring whole blocks down on whoever is inside, but every building your team brings down costs renown, the bigger the more.'),
      h('li', null, h('b', null, 'Underworld & Caseboard: '), "villains don't go away. Alongside independent gangs and rogues, larger organisations can operate behind the scenes through autonomous crews whose street muscle often doesn't know who's really paying them. Fighting crimes can turn up expiring leads on your Caseboard. Assign a team member to analyse a lead (pulling them off combat duty; Thinkers, detectives and vigilantes work much faster) to uncover traced operations — including false positives, ambushes, strongholds, and leadership HQs. Toppling a major organisation shifts the balance of power in the city."),
      h('li', null, h('b', null, 'Roster & Retention: '), 'your team can grow up to 16 members, but retaining everyone (superhumans and hired humans alike) drains renown every day, scaling with rating. If your reputation runs dry, people walk out and return to the city — you can always run a smaller outfit against lesser foes and rebuild.'),
      h('li', null, h('b', null, 'Crime scenes: '), "go after a crew and you catch them in the act: robbing the bank they're inside, holding a family hostage in their house, tearing up the docks. They get on with the job until they spot you or hear a fight. Hostages stay put while a villain stands over them; take the guard down or draw the crew off and they run for it. Civilians can be targeted like any other NPC, and blasts, fire and falling buildings hurt them too. Every civilian who gets out safe earns renown; every one your team hurts costs half the job's reward, and every building your team brings down costs more, the bigger it is. Flatten a city block to win and you'd have done better to walk away."),
      h('li', null, h('b', null, 'Aftermath: '), 'nothing resets after a fight. Wounds carry over and heal a quarter a day; anyone who went down is laid up for a few days. Lose and the crew stays on the job, still hurt. Rubble and craters stay on the map, in later fights too, until the city has repaired them: days for a wall, weeks for a flattened district.'),
      h('li', null, h('b', null, 'Saving: '), 'the game saves itself as you go, and Continue picks up where you left off. To keep a game to come back to, Save / load puts a copy in a slot with a name of your choosing, as many slots as you like; load one from the city or the title screen.'),
      h('li', null, h('b', null, 'Controls: '), 'scroll / Q E to zoom · drag or WASD to pan · 1–6 jump to 1 m … 100 km grids · Tab next unit · click a vehicle to get in · V drive arrives slowest/fastest · B toggle wall-smashing · Enter end turn · Space skip animation · F fit · Esc / right-click cancel.'),
    ),
    h('h3', null, 'Ratings'),
    scale,
    h('h3', null, 'Classes'),
    classes,
    h('h3', null, 'Elements — any element can go with any power'),
    elements,
    h('p', { class: 'muted small' }, `Durability is max(2, Brute, top rating − 3), so strong superhumans are tough even without a Brute rating. An unpowered human has ${formatNum(hpFor(2))} HP and runs ${formatMeters(moveRange(0))} a turn; a badass trained to Brute 4 has ${formatNum(hpFor(4))} HP, but runs no faster.`),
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
    /** Move a job to a place for a given crime ('bank', 'docks', …) somewhere within 8 km of the centre. */
    stage: (s: ThreatSighting, act: string) => {
      const seed = campaign!.worldSeed;
      const indoors = (p: ReturnType<typeof planCrime>) => !['open', 'shore'].includes(p.crime.venue);
      let p = planCrime(seed, rng, landPoint(seed, rng, 8_000), act);
      for (let i = 0; i < 30 && indoors(p) && !buildingAt(p.at.x, p.at.y, seed); i++) p = planCrime(seed, rng, landPoint(seed, rng, 8_000), act);
      Object.assign(s, { x: p.at.x, y: p.at.y, act: p.crime.id, crime: p.crime.text, civilians: p.civilians });
      s.threat.desc = `Reported ${p.crime.text} in ${placeName(p.at.x, p.at.y, seed)}${civilianNote(p.crime, p.civilians)}.`;
      return p;
    },
    buildingsInBlock,
  };
}
