// The tutorial's coach: a panel beside whatever is on screen that says what to do next and why, makes the button to
// press glow, and ticks off what's been done. The first fight is found by playing it out on workers.

import { LAYOUT, PINPOINT } from '../battle/rules';
import type { Battle } from '../battle/types';
import { isInvestigating, leadWorkPerDay } from '../campaign/arcs';
import { placeName } from '../campaign/places';
import { defaultSquad, save, type Campaign, type ThreatSighting } from '../campaign/state';
import {
  GOGGLES, HANDS, backTutorial, crewFrom, firstSuperhuman, frontline, gogglesFor, hiredHands, hiredThinker, layOnFirstFight, planFirstFight,
  playouts, railroaded, recommended, squadGoggled, squadKit, stockTutorialBoard, thinks, type FirstFight, type Trial, type TutorialStep,
} from '../campaign/tutorial';
import type { TrialJob } from '../campaign/tutorialWorker';
import TrialWorker from '../campaign/tutorialWorker?worker';
import { ELEMENT_INFO } from '../core/elements';
import { gearCost, gearKind, type Hero } from '../core/generate';
import { RATING_LABELS, type Power } from '../core/powers';
import { blastRange, damageFor, formatMeters, formatNum, hpFor, visionRange } from '../core/scale';
import type { BattleScreen } from './battleScreen';
import { clear, closeModals, h, toast } from './dom';
import type { HubScreen } from './hubScreen';
type Child = Node | string | null | false;

interface Card {
  /** "2 of 5", while there are steps to go. */
  step?: string;
  title: string;
  body: Child[];
  /** What this step asks for, and whether it's done. */
  checks?: [string, boolean][];
  actions?: HTMLElement[];
  /** The last word: nothing left to skip. */
  last?: boolean;
}

const STEPS: TutorialStep[] = ['hero', 'hire', 'investigate', 'gear', 'fight', 'done'];
const stepOf = (s: TutorialStep): string => `${STEPS.indexOf(s) + 1} of ${STEPS.length - 1}`;
const names = (hs: { name: string }[]): string =>
  hs.length <= 1 ? (hs[0]?.name ?? '') : `${hs.slice(0, -1).map((x) => x.name).join(', ')} and ${hs[hs.length - 1].name}`;

/** What a Blaster, Brute or Striker rating does, in numbers. */
function fighting(p: Power): string {
  const r = p.rating;
  if (p.cls === 'Blaster') return `shoots up to ${formatMeters(blastRange(r))} for about ${formatNum(damageFor(r) * 0.8)} a hit (an armed goon's rifle: ${formatMeters(blastRange(3))}, ${formatNum(damageFor(3) * 0.8)})`;
  if (p.cls === 'Brute') return `${formatNum(hpFor(r))} HP where an ordinary person has ${formatNum(hpFor(2))}, and hits for about ${formatNum(damageFor(r))} up close`;
  const e = ELEMENT_INFO[p.element];
  const effect = `${e.effectDesc[0].toLowerCase()}${e.effectDesc.slice(1).replace(/\.$/, '')}`;
  return `a touch that hits for about ${formatNum(damageFor(r) * 1.3)} and always applies ${e.effectName}: ${effect}`;
}

/** Where a superhuman's fighting power comes from, if it isn't their own. */
const viaNote = (via?: Power): string =>
  !via ? '' : via.cls === 'Tinker' ? ' (a gadget they built)' : via.cls === 'Breaker' ? ' (in breaker state, which takes an action to go into)' : ' (once changed, which takes an action)';

/** What a rating means, as the rating scale puts it. */
const scale = (r: number): string => `"${RATING_LABELS[r]}" on the rating scale`;

/** Why the tutorial recommends a superhuman: what their fighting rating does. Null if it doesn't. */
export function firstSuperhumanNote(hero: Hero): string | null {
  const f = frontline(hero);
  if (!f || !recommended(hero)) return null;
  return `${f.power.cls} ${f.power.rating}${viaNote(f.via)}: ${fighting(f.power)}.`;
}

/**
 * Play the first fight out against each crew it could be, a battle per worker on the cores there are to spare, until
 * it's settled which crew the squad should face. Returns a way to stop early.
 */
function judgeOnWorkers(t: Trial, settle: (crew: number) => void): () => void {
  const n = playouts(t);
  const results = t.crews.map((): (boolean | undefined)[] => []);
  const started = t.crews.map(() => 0);
  /** Each worker, and the crew it's playing out. */
  const busy = new Map<Worker, number>();
  let over = false;
  const stop = () => {
    over = true;
    for (const w of busy.keys()) w.terminate();
    busy.clear();
  };
  const pool = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
  const lost = (crew: number) => results[crew].includes(false);
  const open = (crew: number) => !lost(crew) && started[crew] < n;
  const next = (): number => {
    // The toughest crew still in the running settles it if the squad beats it every time, as it usually does: play it
    // out first. Any workers to spare go to the others, so the ones the squad loses to are found early on.
    const front = results.findIndex((_, crew) => !lost(crew));
    if (front >= 0 && open(front)) return front;
    let best = -1;
    for (let crew = front + 1; crew < t.crews.length; crew++) if (open(crew) && (best < 0 || started[crew] < started[best])) best = crew;
    return best;
  };
  const feed = (w: Worker) => {
    const crew = over ? -1 : next();
    if (crew < 0) {
      w.terminate();
      return;
    }
    const k = started[crew]++;
    busy.set(w, crew);
    const done = (won: boolean) => {
      busy.delete(w);
      results[crew][k] = won;
      const chosen = crewFrom(results, n);
      if (chosen !== null) {
        stop();
        settle(chosen);
        return;
      }
      if (!won) {
        // Anyone still playing this crew out is wasting their time: start them afresh on another.
        for (const [x] of [...busy].filter(([, c]) => c === crew)) {
          x.terminate();
          busy.delete(x);
          feed(new TrialWorker());
        }
      }
      feed(w);
    };
    w.onmessage = (e: MessageEvent<boolean>) => done(e.data);
    w.onerror = () => done(false);
    w.postMessage({ trial: t, crew, k } satisfies TrialJob);
  };
  for (let i = pool; i > 0; i--) feed(new TrialWorker());
  return stop;
}

/**
 * How much the coach minds covering things, per square pixel: what you're told to press (and, less, the row it's in,
 * which says what it's for), then the rest.
 */
const TO_PRESS = 10;
const ITS_ROW = 2;
const IN_THE_WAY: [string, number][] = [
  ['.unit-panel, .end-turn', 3],
  ['.squad, .log', 1],
  ['.modal', 0.05],
];

/** What the tutorial dims when it won't let you click it. */
const LOCKABLE = 'button, select, .srow, .pick, .news-row';
/** What it stops when it's not on something you may click. */
const GUARDED = ['click', 'dblclick', 'pointerdown', 'mousedown', 'keydown', 'change', 'dragstart'];

/** The part of `el` on screen: inside the dialog it scrolls in, if any, and inside the window. */
function onScreen(el: Element): DOMRect | null {
  if (!(el instanceof HTMLElement) || !el.offsetParent) return null;
  let r = el.getBoundingClientRect();
  const clip = (c: DOMRect) => {
    const x0 = Math.max(r.left, c.left);
    const y0 = Math.max(r.top, c.top);
    r = new DOMRect(x0, y0, Math.min(r.right, c.right) - x0, Math.min(r.bottom, c.bottom) - y0);
  };
  const dialog = el.closest('.modal');
  if (dialog && dialog !== el) clip(dialog.getBoundingClientRect());
  clip(new DOMRect(0, 0, innerWidth, innerHeight));
  return r.width > 0 && r.height > 0 ? r : null;
}

/** The panel itself, on top of whatever else is on screen, in whichever corner is most out of the way. */
class Coach {
  readonly el = h('div', { class: 'panel coach' });
  private skip: () => void;
  /** Called once a frame, at most, when anything on screen has changed. */
  private changed: () => void;
  private folded = false;
  private last: Card | null = null;
  /** Which corner it's in: bottom-left, bottom-right, top-right, top-left. */
  private corner = 0;
  private frame = 0;
  private watch = () => {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.place();
      this.changed();
    });
  };
  // Dialogs opening, the screen redrawing, scrolling and resizing can all put something under it.
  private observer = new MutationObserver(this.watch);

  constructor(skip: () => void, changed: () => void) {
    this.skip = skip;
    this.changed = changed;
    document.body.append(this.el);
    this.observer.observe(document.body, { childList: true, subtree: true });
    addEventListener('resize', this.watch);
    document.addEventListener('scroll', this.watch, true);
  }

  show(card: Card): void {
    this.last = card;
    // Everything the step asks for is done: it's time to move on, whether it's folded or not.
    const complete = !!card.checks?.length && card.checks.every(([, done]) => done);
    this.el.classList.toggle('complete', complete);
    const fold = h('button', { class: 'ghost small', title: this.folded ? 'Show the tutorial' : 'Fold the tutorial away', onclick: () => this.fold() }, this.folded ? '▴' : '▾');
    clear(this.el).append(
      h('div', { class: 'coach-head' }, h('span', { class: 'coach-step' }, `Tutorial${card.step ? ` · ${card.step}` : ''}${complete ? ' ✓' : ''}`), fold),
      h('h3', null, card.title),
    );
    if (this.folded) {
      if (complete) this.el.append(h('div', { class: 'coach-foot' }, card.actions ?? []));
    } else {
      this.el.append(h('div', { class: 'coach-body' }, card.body));
      if (card.checks?.length) this.el.append(h('ul', { class: 'coach-checks' }, card.checks.map(([text, done]) => h('li', { class: done ? 'done' : '' }, text))));
      this.el.append(h('div', { class: 'coach-foot' }, card.last ? null : h('button', { class: 'ghost small coach-skip', onclick: this.skip }, 'Skip tutorial'), card.actions ?? []));
    }
    this.place();
  }

  /**
   * Move to whichever corner covers least of what you'll want to press: what the tutorial has glowing, the
   * recommended picks, and in a fight the unit panel and End turn. It stays put unless another corner is clearer.
   */
  private place(): void {
    if (this.el.hidden) return;
    const m = 12;
    const width = this.el.offsetWidth;
    const height = this.el.offsetHeight;
    const top = Math.max(m, ...[...document.querySelectorAll('.hud .topbar')].map((t) => t.getBoundingClientRect().bottom + 8));
    const corners = [
      { x: m, y: innerHeight - height - m },
      { x: innerWidth - width - m, y: innerHeight - height - m },
      { x: innerWidth - width - m, y: top },
      { x: m, y: top },
    ];
    const avoid: [DOMRect, number][] = [];
    const add = (el: Element | null, weight: number) => {
      const r = el && !this.el.contains(el) && onScreen(el);
      if (r) avoid.push([r, weight]);
    };
    const glowing = (document.body.dataset.tut ?? '').split(' ').filter(Boolean).map((t) => `[data-tut="${t}"]`);
    for (const el of document.querySelectorAll([...glowing, '.recommended button'].join(', '))) {
      add(el, TO_PRESS);
      add(el.parentElement, ITS_ROW);
    }
    for (const [sel, weight] of IN_THE_WAY) for (const el of document.querySelectorAll(sel)) add(el, weight);
    const cost = ({ x, y }: { x: number; y: number }) =>
      avoid.reduce((sum, [r, weight]) => sum + weight * Math.max(0, Math.min(r.right, x + width) - Math.max(r.left, x)) * Math.max(0, Math.min(r.bottom, y + height) - Math.max(r.top, y)), 0);
    const costs = corners.map(cost);
    const best = costs.indexOf(Math.min(...costs));
    if (costs[best] < costs[this.corner] - 1) this.corner = best;
    const at = corners[this.corner];
    this.el.style.left = `${Math.max(m, at.x)}px`;
    this.el.style.top = `${Math.max(m, at.y)}px`;
    // Slide from corner to corner, once it's been put in the first one.
    requestAnimationFrame(() => this.el.classList.add('placed'));
  }

  hide(): void {
    this.el.hidden = true;
  }

  /** Something it won't let you click was clicked: shake, to show where to look instead. */
  nudge(): void {
    this.el.classList.remove('nudge');
    void this.el.offsetWidth;
    this.el.classList.add('nudge');
  }

  unhide(): void {
    this.el.hidden = false;
    this.place();
  }

  private fold(): void {
    this.folded = !this.folded;
    this.el.classList.toggle('folded', this.folded);
    if (this.last) this.show(this.last);
  }

  destroy(): void {
    this.observer.disconnect();
    removeEventListener('resize', this.watch);
    document.removeEventListener('scroll', this.watch, true);
    cancelAnimationFrame(this.frame);
    this.el.remove();
  }
}

export class Tutorial {
  private c: Campaign;
  private onDone: () => void;
  private coach: Coach;
  private hub: HubScreen | null = null;
  /** The first fight, being played out to find the crew, for the squad and kit in `key`. */
  private search: { key: string; ff: FirstFight; crew?: number; stop: () => void } | null = null;
  private gone = false;
  /** How far through the first fight the coaching has got. */
  private phase: 'drive' | 'attack' | 'fight' = 'drive';
  /** The turn somebody in the squad first got stuck in. */
  private attackedOn = 0;
  /** What it has glowing: the `data-tut` names of what to click next. */
  private pointing: string[] = [];
  /** In a fight, where it lets you do as you like. */
  private fighting = false;
  /** Whether anything is dimmed, to be undimmed once it's over. */
  private dimmed = false;

  constructor(c: Campaign, onDone: () => void) {
    this.c = c;
    this.onDone = onDone;
    this.coach = new Coach(() => this.finish(), () => this.dim());
    for (const type of GUARDED) addEventListener(type, this.guard, true);
  }

  private get step(): TutorialStep {
    return this.c.tutorial?.step ?? 'done';
  }

  /** Someone the tutorial named, whether they're on the team yet or still looking for work. */
  private who(id: string): Hero | undefined {
    return this.c.roster.find((x) => x.id === id) ?? this.c.forHire.find((x) => x.hero.id === id)?.hero;
  }

  /** Make the buttons and menus with these `data-tut` names glow, to show where to click next. */
  private point(...at: string[]): void {
    this.pointing = at;
    document.body.dataset.tut = at.join(' ');
    this.dim();
  }

  /** Until the first fight, at HQ, you can only click what it says to. */
  private get locked(): boolean {
    return !this.gone && !this.fighting && railroaded(this.c);
  }

  /**
   * What it lets you click while it's locked: the coach, what it has glowing, the superhumans and hires it recommends,
   * and whatever closes a dialog.
   */
  private allows(el: Element): boolean {
    if (this.coach.el.contains(el) || el.closest('.hero-card.recommended button')) return true;
    const name = el.closest<HTMLElement>('[data-tut]:not(body)')?.dataset.tut;
    return name === 'close' || (!!name && this.pointing.includes(name));
  }

  /** Stop clicks, menus, keys and drags on anything it doesn't let you click, and nudge the coach instead. */
  private guard = (e: Event): void => {
    if (!this.locked || !(e.target instanceof Element) || this.allows(e.target)) return;
    const control = e.target.closest('button, select, input, textarea');
    // Pressing down only does anything to controls (it opens menus); elsewhere it pans the map and closes dialogs.
    if ((e.type === 'pointerdown' || e.type === 'mousedown') && !control) return;
    if (e instanceof KeyboardEvent && (!control || e.key === 'Tab' || e.key === 'Escape')) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'click') this.coach.nudge();
  };

  /** Dim whatever it won't let you click, or undim everything once it lets you. */
  private dim(): void {
    const locked = this.locked;
    if (!locked && !this.dimmed) return;
    this.dimmed = locked;
    for (const el of document.querySelectorAll(LOCKABLE)) el.classList.toggle('tut-locked', locked && !this.allows(el));
  }

  /** Choosing the first superhuman, from the starter dialog. */
  chooseSuperhuman(): void {
    this.coach.show({
      step: stepOf('hero'),
      title: 'Your first superhuman',
      body: [
        h('p', null, 'Every power has a class, a rating from 1 to 10 and an element. Ratings are logarithmic: each step up is about three times the damage and the HP, so a 6 makes short work of a 4.'),
        h('p', null, 'For your first fights you want someone who hits hard: a Blaster, Brute or Striker rated 4 or better. The superhumans marked ★ Recommended are. Pick one of them.'),
        h('p', { class: 'muted' }, 'Until your first fight, only what the tutorial points you to can be clicked. Skip it to find your own way.'),
      ],
    });
  }

  /** At HQ: carry on from wherever the tutorial got to. */
  atHq(hub: HubScreen): void {
    this.hub = hub;
    this.fighting = false;
    this.coach.unhide();
    this.refresh();
    const s = this.firstFight();
    if (s && this.step === 'fight') hub.lookAt(s);
  }

  /** In a fight that isn't the tutorial's: keep out of the way. */
  away(): void {
    this.hub = null;
    this.fighting = true;
    this.point();
    this.coach.hide();
  }

  private next(): void {
    const t = this.c.tutorial;
    if (!t) return;
    t.step = STEPS[STEPS.indexOf(t.step) + 1];
    save(this.c);
    // Back to the map, to find the next button to press.
    closeModals();
    this.refresh();
  }

  private firstFight(): ThreatSighting | undefined {
    const id = this.c.tutorial?.jobId;
    return this.c.sightings.find((s): s is ThreatSighting => s.kind === 'threat' && s.id === id);
  }

  /**
   * Who would deploy today and what they'd carry, goggles and all: the first fight is played out with exactly that.
   * Equipment goes by what it is, so the pair you buy is the pair it was played out with.
   */
  private squadKey(): string {
    const c = this.c;
    return `${c.day}|${squadKit(c, gogglesFor(c)).map(({ hero, kit }) => `${hero.id}:${kit.map((g) => g.gear ?? g.id).join(',')}`).join(';')}`;
  }

  /** Start looking for a crew the squad beats every time, unless that's already under way. */
  private prepare(): void {
    const key = this.squadKey();
    if (this.search?.key === key) return;
    this.search?.stop();
    this.search = null;
    if (!defaultSquad(this.c).length) return;
    const ff = planFirstFight(this.c, gogglesFor(this.c));
    const search: NonNullable<Tutorial['search']> = { key, ff, stop: () => {} };
    this.search = search;
    search.stop = judgeOnWorkers(ff.trial, (crew) => {
      search.crew = crew;
      if (this.search === search) this.layOn();
    });
  }

  /** Once it's time for the first fight and the simulator has found a crew for this squad, put them on the map. */
  private layOn(): void {
    if (this.gone || this.step !== 'fight' || this.firstFight()) return;
    const search = this.search;
    if (search?.key !== this.squadKey()) return this.prepare();
    if (search.crew === undefined) return;
    const s = layOnFirstFight(this.c, search.ff, search.crew);
    this.search = null;
    save(this.c);
    this.hub?.render();
    this.hub?.lookAt(s);
  }

  /** Something changed at HQ: keep the tutorial finishable, and show where the step has got to. */
  refresh(): void {
    const c = this.c;
    const t = c.tutorial;
    if (this.gone || !this.hub || !t) return;
    // Without a Thinker on the team there's nobody to put on the case.
    if (t.step === 'investigate' && !hiredThinker(c)) t.step = 'hire';
    stockTutorialBoard(c);
    const backed = backTutorial(c);
    if (backed) {
      save(c);
      toast(`Your backers chip in ◆ ${backed} so you can finish setting up.`, 'good', 5000);
      this.hub.render();
      return;
    }
    // Finding the first fight takes a few seconds: start on it as soon as it's clear who'll be in the squad, counting
    // on the goggles going where the coach says.
    if (t.step === 'gear') this.prepare();
    if (t.step === 'fight') this.layOn();
    this.coach.show(this.card());
  }

  private card(): Card {
    const c = this.c;
    const t = c.tutorial;
    const superhuman = firstSuperhuman(c);
    const superhumanName = superhuman?.name ?? 'your superhuman';
    const ready = (done: boolean) => h('button', { class: 'primary', disabled: !done, onclick: () => this.next() }, 'Next ▸');
    const recs = (t?.hires ?? []).map((id) => this.who(id)).filter((x): x is Hero => !!x);
    const thinker = hiredThinker(c) ?? recs.find(thinks);
    const thinkerName = thinker?.name ?? 'your Thinker';
    const b = (text: string) => h('b', null, text);

    switch (this.step) {
      case 'hire': {
        const hired = hiredThinker(c);
        const hands = hiredHands(c);
        const fighters = recs.filter((x) => !thinks(x));
        const done = !!hired && hands.length >= HANDS;
        this.point(...(done ? [] : ['hire']));
        return {
          step: stepOf('hire'),
          title: 'Hire some help',
          body: [
            h('p', null, 'Superhumans cost a lot of renown to recruit. Ordinary people come to HQ looking for work for far less: they have no powers, but their training is rated like one, and they bring their own kit.'),
            h('p', null, 'Click ', b('Hire'), ' in the top bar to see who is looking for work, and hire the three marked ★ Recommended:'),
            h(
              'ul',
              null,
              thinker ? h('li', null, b(thinker.name), ', a private investigator: Thinker 2. With a Thinker on the team you spot more trouble around the city each day, learn what powers a crew has before you take them on, and get through leads far faster.') : null,
              fighters.length ? h('li', null, b(names(fighters)), `: trained to tier 3, ${scale(3)}. They'll fight alongside ${superhumanName}.`) : null,
            ),
            h('p', { class: 'muted' }, `You have ◆ ${c.renown}. Everyone on the team also costs a little renown a day to keep.`),
          ],
          checks: [
            ['Hire a Thinker', !!hired],
            [`Hire ${HANDS} more to fight beside ${superhumanName} (${Math.min(HANDS, hands.length)}/${HANDS})`, hands.length >= HANDS],
          ],
          actions: [ready(done)],
        };
      }
      case 'investigate': {
        const busy = !!thinker && isInvestigating(c, thinker.id);
        const superhumanBusy = !!superhuman && isInvestigating(c, superhuman.id);
        const days = thinker ? Math.ceil(7 / leadWorkPerDay(thinker)) : 0;
        const done = busy && !superhumanBusy;
        this.point(...(done ? [] : ['caseboard', 'underworld', 'investigate']));
        return {
          step: stepOf('investigate'),
          title: 'Put your Thinker on a case',
          body: [
            h('p', null, "Behind the city's gangs there's often someone bigger, paying for the jobs. The Caseboard is where you work out who. Leads turn up as you stop crimes; until then, you can point someone at a gang."),
            h('p', null, 'Click ', b('Caseboard'), ' in the top bar, then its ', b('Underworld'), ` tab. Beside any gang, pick ${thinkerName} from the `, b('Investigate…'), ` menu. They'll work from HQ, off combat duty, and as a Thinker they'll get through it in about ${days} days.`),
          ],
          checks: [
            [`${thinkerName} is investigating a gang`, busy],
            ...(superhumanBusy ? [[`Keep ${superhumanName} free to fight`, false] as [string, boolean]] : []),
          ],
          actions: [ready(done)],
        };
      }
      case 'gear': {
        const owned = c.gear.some((g) => g.gear === GOGGLES);
        const on = squadGoggled(c);
        const kind = gearKind(GOGGLES)!;
        const wearer = gogglesFor(c) ?? superhuman;
        this.point(...(!owned ? ['armoury', 'buy-goggles'] : on ? [] : ['armoury', 'goggles']));
        return {
          step: stepOf('gear'),
          title: 'Kit out',
          body: [
            h('p', null, `A Thinker rating in your squad senses people in the city, even through walls: roughly where they are up to ${formatMeters(visionRange(2))} off, exactly where within about ${formatMeters(visionRange(2) / PINPOINT)}, and what the buildings within ${formatMeters(visionRange(2) / LAYOUT)} are like inside. ${thinkerName} is busy on the case, so the squad needs eyes of its own.`),
            h('p', null, `${kind.name} are rated Thinker ${kind.rating}, and whoever carries them can use them, superhumans included. They'll also be able to Analyze: pin down whoever is somewhere they sense people, and expose an enemy to extra damage.`),
            h('p', null, 'Click ', b('Armoury'), ` in the top bar and buy a pair (◆ ${gearCost(kind)}). Then, under `, b('Your kit'), ` at the bottom, give them to ${wearer?.name ?? superhumanName}.`),
          ],
          checks: [
            [`Buy ${GOGGLES.toLowerCase()}`, owned],
            ['Give them to someone in the squad', on],
          ],
          actions: [ready(owned && on)],
        };
      }
      case 'fight': {
        const s = this.firstFight();
        const squad = defaultSquad(c);
        this.point(...(s ? ['job', 'deploy'] : squad.length ? [] : ['next-day']));
        if (!s) {
          return {
            step: stepOf('fight'),
            title: 'First fight',
            body: [
              squad.length
                ? h('p', { class: 'coach-wait' }, `${thinkerName} is going through the reports for a job your squad can handle…`)
                : h('p', null, 'Nobody is free to fight: everyone is laid up or on a case. Let a day pass (Next day ▸) and look again.'),
            ],
          };
        }
        return {
          step: stepOf('fight'),
          title: 'First fight',
          body: [
            h('p', null, b(s.threat.name), ` are ${s.crime ?? 'up to something'} in ${placeName(s.x, s.y, c.worldSeed)}. Threats show on the map as red ⚠ markers with their tier, and in the Threats list on the right.`),
            h('p', null, 'Click them in the list (or their marker), then ', b('Deploy squad…'), ' and send ', b(names(squad)), `: they'll go in the car${thinker && isInvestigating(c, thinker.id) ? `, while ${thinkerName} stays at HQ on the case` : ''}.`),
          ],
        };
      }
      default: {
        const won = !!t?.won;
        this.point();
        return {
          title: won ? "That's the basics" : 'Not this time',
          body: [
            won
              ? h('p', null, 'The crew are off the streets, and the city has noticed: that renown is what you spend on everything else.')
              : h('p', null, "That didn't go to plan, but nothing's lost for good. Wounds heal a quarter a day, anyone who went down is back in a few days, and the crew are still out there if you want another go."),
            h('p', null, "From here it's up to you. Each day (Next day ▸) more threats and superhumans turn up around the city. Stop crimes for renown, and spend it on superhumans (click one on the map to recruit them), hires, kit and vehicles, keeping enough back for everyone's upkeep."),
            h('p', null, `${thinkerName}'s findings will turn up on the Caseboard. Help has all the rules.`),
          ],
          actions: [h('button', { class: 'primary', onclick: () => this.finish() }, 'Done')],
          last: true,
        };
      }
    }
  }

  // ---------------------------------------------------------------- the first fight

  /** The first fight is on: coach the squad through it. */
  inBattle(bs: BattleScreen): void {
    this.hub = null;
    this.fighting = true;
    this.point();
    this.phase = 'drive';
    this.attackedOn = 0;
    this.coach.unhide();
    let shown = '';
    bs.onHud = (b) => {
      if (this.gone) return;
      this.advance(b);
      if (shown === this.phase) return;
      shown = this.phase;
      this.coach.show(this.battleCard(b));
    };
  }

  /** Move the coaching on as the squad gets there and gets stuck in. */
  private advance(b: Battle): void {
    const squad = b.units.filter((u) => u.team === 0 && (u.kind === 'hero' || u.kind === 'mook'));
    const car = b.units.find((u) => u.team === 0 && u.kind === 'vehicle' && !u.down);
    if (this.phase === 'drive' && (!car || car.moveLeft < 1 || squad.some((u) => !u.aboard))) this.phase = 'attack';
    if (this.phase !== 'attack') return;
    if (!this.attackedOn && squad.some((u) => u.acted && !u.aboard && !u.down)) this.attackedOn = b.turn;
    if (this.attackedOn && b.turn > this.attackedOn) this.phase = 'fight';
  }

  private battleCard(b: Battle): Card {
    const c = this.c;
    const job = this.firstFight();
    const crew = job?.rival ? 'the turf war' : job?.threat.name ?? 'the crew';
    const gangs = !!b.scene?.crews;
    const squad = b.units.filter((u) => u.team === 0 && (u.kind === 'hero' || u.kind === 'mook'));
    if (this.phase === 'drive') {
      const superhuman = firstSuperhuman(c);
      const via = superhuman && frontline(superhuman)?.via;
      const change = via?.cls === 'Breaker' ? ['go into breaker state', 'Break'] : via?.cls === 'Changer' ? ['change', 'Transform'] : null;
      return {
        title: 'Getting there',
        body: [
          h('p', null, `${names(squad)} pulled up in the car a little way off, and they're listed under it in the Squad panel. Nobody can be hurt inside a vehicle, but nobody can fight from one either.`),
          h('p', null, `With the car selected, click the road towards ${crew} to drive there. The overlay shows everywhere it can get to this round, bright where it can stop. It keeps its speed from round to round and takes a while to speed up and to brake; a drive ends as slowly as it can (V: as fast as it can). Nobody can get out above 11 km/h without jumping, which hurts.`),
          change && via
            ? h('p', null, `${superhuman.name} is fragile until they ${change[0]}. Before they get near the crew, select them and press ${change[1]} ${via.rating} in their panel: it takes their action for the turn, and gets them out of the car.`)
            : null,
          b.scene && !b.scene.alerted
            ? h('p', { class: 'muted' }, `They haven't seen you yet. Until they do, they'll get on with ${gangs ? 'fighting each other' : 'the job'}.`)
            : null,
        ],
      };
    }
    if (this.phase === 'attack') {
      const superhuman = firstSuperhuman(c);
      const f = superhuman && frontline(superhuman);
      const goggled = squad.find((u) => u.powers.some((p) => p.gear === GOGGLES));
      return {
        title: 'Attacking',
        body: [
          h('p', null, "Select someone and click an enemy to attack. If they're in the car they get out first; if the enemy is out of reach they move in first. Everyone gets one move and one action a turn: the ➤ and ● by their names in the Squad panel show what they've got left."),
          f ? h('p', null, `${superhuman.name}${f.via?.cls === 'Breaker' ? ", once they've spent an action going into breaker state," : f.via?.cls === 'Changer' ? ", once they've spent an action changing," : f.via ? ', with their gadget,' : ''} is a ${f.power.cls} ${f.power.rating}: ${fighting(f.power)}.`) : null,
          goggled ? h('p', null, `With the goggles on, ${goggled.name} senses people they can't see as dashed squares marked ?. Analyze one of those squares and you'll know exactly who's in it and where, for everyone to hit, until they move. Analyze an enemy you can see and it shows all their powers and exposes them to extra damage for 2 turns.`) : null,
          h('p', null, "When everyone's had their go, End turn (Enter), and the crew take theirs."),
        ],
      };
    }
    return {
      title: 'Keep at it',
      body: [
        h('p', null, `Enemies you lose sight of are shown where you last saw them. Movers and Thinkers dodge some attacks, though the closer a shot is fired from, the less time they have to. Put ${gangs ? 'both gangs' : 'the whole crew'} down to win; if it goes badly, Retreat (top bar) pulls everyone out.`),
        h('p', { class: 'muted' }, 'Scroll to zoom and drag to pan; F fits everyone in view, Tab picks out whoever is next.'),
      ],
    };
  }

  /** The first fight is over. The coach has its last word back at HQ. */
  fought(won: boolean): void {
    if (this.c.tutorial) Object.assign(this.c.tutorial, { step: 'done', won });
    this.point();
    this.coach.hide();
  }

  /** All done, or skipped. */
  private finish(): void {
    delete this.c.tutorial;
    save(this.c);
    this.destroy();
    this.onDone();
  }

  destroy(): void {
    this.gone = true;
    this.search?.stop();
    this.point();
    for (const type of GUARDED) removeEventListener(type, this.guard, true);
    this.coach.destroy();
  }
}
