import { ELEMENT_INFO } from '../core/elements';
import { GRID_LEVELS, formatMeters, formatNum, damageFor } from '../core/scale';
import { vehicleSpeed } from '../core/vehicles';
import { STOPPED, stoppingDistance } from '../battle/drive';
import { aiTurn, runUnit } from '../battle/ai';
import { FIELD_INFO, fieldsAt } from '../battle/fields';
import {
  EXIT_STEP, SAFE_EXIT, actionsFor, approachAndAct, approachFor, beginTurn, blurOf, board, boardError, canBreakWalls, classSymbol,
  effectivePowers, endTurn, findStandable, getOut, groundAt, guarded, hpOf, moveBudget, moveUnit,
  driveOptions, handling, jumpOut, jumpRisk, kmh, knowsCell, riders, routeTo, running, setAvoidWalls, speedOf, theVehicle, unitStats, vehicleKind, vehicleOf,
  layoutRange,
} from '../battle/rules';
import type { ActionDef, Battle, BattleEvent, Crater, Status, Target, Team, Unit } from '../battle/types';
import { fieldTip, fieldsMove } from '../render/fields';
import type { MapView, PointerInfo, Scene } from '../render/mapview';
import { TEAM_COLORS } from '../render/tokens';
import { COVER_HP, COVER_NAME, PARTITION_HP, onRing } from '../world/city';
import { Board, center, sideColor, unitColor, type Selection } from './battleBoard';
import { Playback } from './battlePlayback';
import { Previews, sheltering } from './battlePreviews';
import { elementBadge, powerChip } from './cards';
import { clear, h, toast } from './dom';

type Mode = { kind: 'move' } | { kind: 'action'; a: ActionDef };

export interface BattleOutcome {
  winner: Team | null;
  retreated: boolean;
  battle: Battle;
}

const STATUS_NAMES: Record<Status['kind'], string> = {
  burn: 'Burning', mire: 'Mired', stun: 'Stunned', shield: 'Shield', suppress: 'Suppressed', empower: 'Empowered', exposed: 'Exposed',
};

const SIDE_NAMES = ['yours', 'enemy', 'civilian'];
/** Whose side `u` is on: at a turf war, the crew's name. */
const sideName = (b: Battle, u: Unit): string => (u.crew !== undefined && b.scene?.crews?.[u.crew]) || SIDE_NAMES[u.team];
const capital = (s: string): string => s[0].toUpperCase() + s.slice(1);

/**
 * A battle, played on the map: your orders (by pointer, keyboard and HUD), the turns going round, and the HUD that
 * shows how it's going. The map is drawn by the Board, events are played out by the Playback, and what a click would
 * do is worked out ahead by the Previews.
 */
export class BattleScreen implements Scene {
  private b: Battle;
  private view: MapView;
  private onEnd: (o: BattleOutcome) => void;
  private hud: HTMLElement;
  private els!: {
    turn: HTMLElement; zoom: HTMLElement; squad: HTMLElement; panel: HTMLElement; log: HTMLElement;
    tip: HTMLElement; end: HTMLButtonElement; banner: HTMLElement;
  };
  private playback: Playback;
  private previews: Previews;
  private board: Board;
  private selected: Unit | null = null;
  private mode: Mode = { kind: 'move' };
  private previewAction: ActionDef | null = null;
  private hover: PointerInfo | null = null;
  private busy = false;
  /** On a touchscreen, the spot tapped once to see what a tap would do there; tapping it again does it. */
  private armed: { wx: number; wy: number } | null = null;
  /** How many more times to say so. */
  private static tapHints = 3;
  private ended = false;
  /** Called whenever the HUD is redrawn: the battle has moved on, or the selection has changed. */
  onHud?: (b: Battle) => void;

  constructor(view: MapView, battle: Battle, onEnd: (o: BattleOutcome) => void) {
    this.view = view;
    this.b = battle;
    this.onEnd = onEnd;
    this.playback = new Playback(view, battle, (text) => this.appendLog(text));
    this.previews = new Previews(view, battle);
    this.board = new Board(view, battle, this.playback, this.previews);
    this.hud = this.buildHud();
    document.body.append(this.hud);
    view.scene = this;
  }

  destroy(): void {
    this.hud.remove();
    if (this.view.scene === this) this.view.scene = null;
  }

  async start(): Promise<void> {
    // Same map as the city view: fly from wherever the camera already is.
    this.renderHud();
    for (const line of this.b.log) this.appendLog(line);
    this.banner(`Turn ${this.b.turn} · Your move`);
    await new Promise((r) => setTimeout(r, 500));
    const pts = this.b.units.filter((u) => this.playback.shown(u)).map((u) => center(u));
    // Show where the villains are at it, as well as where you're coming in from.
    const sc = this.b.scene;
    if (sc) pts.push(...(sc.building ? [{ x: sc.building.x0, y: sc.building.y0 }, { x: sc.building.x1, y: sc.building.y1 }] : [{ x: sc.x - 15, y: sc.y - 15 }, { x: sc.x + 16, y: sc.y + 16 }]));
    await this.view.flyTo(this.view.fitPoints(pts, 170, 1 / 30), { maxMs: 2600 });
    this.selectNext();
  }

  private canPlay(): boolean {
    return !this.busy && !this.ended && this.b.active === 0 && this.b.winner === null;
  }

  // ---------------------------------------------------------------- scene: drawing

  craters(): Crater[] {
    return this.playback.craters();
  }

  animating(): boolean {
    // New fields spread out, and new craters open up.
    return this.playback.animating();
  }

  pulsing(): boolean {
    return this.selected !== null || fieldsMove(this.b.city.ground);
  }

  groundMoves(): boolean {
    return this.playback.animating() || fieldsMove(this.b.city.ground);
  }

  onViewChange(): void {
    this.updateZoomBar();
    this.updateTip();
  }

  drawGround(ctx: CanvasRenderingContext2D, _v: MapView, now: number): void {
    this.board.drawGround(ctx, now);
  }

  drawWorld(ctx: CanvasRenderingContext2D, _v: MapView, now: number): void {
    this.board.drawWorld(ctx, now, this.selection());
  }

  /** Who's selected and what they're about to do, for the board to draw. */
  private selection(): Selection {
    const u = this.selected;
    return {
      selected: u,
      action: this.mode.kind === 'action' ? this.mode.a : this.previewAction,
      hover: this.hover,
      overlays: this.canPlay() && !!u && u.team === 0 && !u.down,
    };
  }

  // ---------------------------------------------------------------- scene: input

  /** Can the selected unit get into `v` this turn? */
  private canBoard(v: Unit): boolean {
    const u = this.selected;
    return !!u && this.canPlay() && this.previews.canBoard(u, v);
  }

  onHover(p: PointerInfo | null): void {
    this.hover = p;
    this.updateTip();
  }

  onContext(): void {
    if (this.mode.kind === 'action') this.mode = { kind: 'move' };
    else this.selected = null;
    this.renderHud();
  }

  onClick(p: PointerInfo): void {
    if (this.busy) {
      this.playback.skip();
      return;
    }
    if (this.ended) return;
    const hit = this.board.hit(p.sx, p.sy);
    if (hit && hit.members.length > 1) {
      void this.view.flyTo(this.view.fitPoints(hit.members.map((m) => center(m.u)), 180, 1 / 40), { maxMs: 1200 });
      return;
    }
    const target = hit?.members[0].u;
    const u = this.selected;
    const mine = u && u.team === 0 && this.canPlay();
    // With no hover to show what a tap would do first, the first tap on a spot shows it and the second does it.
    // Picking someone out to look at needs only the one.
    const selecting = target && (!mine || u.kind === 'vehicle' || (this.mode.kind === 'move' && target.team === u.team && !(target.kind === 'vehicle' && this.canBoard(target))));
    if (mine && !selecting && this.needsSecondTap(p)) return;

    // Click a vehicle to get in, or to drive the one you're in.
    if (target?.kind === 'vehicle' && mine && this.mode.kind === 'move') {
      if (this.canBoard(target)) {
        void this.perform(() => board(this.b, u, target));
        return;
      }
      if (u.aboard === target.id || target.team === 0 || u.kind === 'vehicle') {
        this.select(target);
        return;
      }
    }
    if (target && u?.kind === 'vehicle') {
      this.select(target);
      return;
    }

    if (this.mode.kind === 'action' && mine) {
      const a = this.mode.a;
      const cx = Math.floor(p.wx);
      const cy = Math.floor(p.wy);
      const smashable = ['wall', 'door'].includes(this.b.city.cell(cx, cy).kind) || !!this.b.city.coverStanding(cx, cy);
      if (a.kind === 'turret') {
        const m = this.previews.turret(u, a, p);
        if (m.err) toast(m.err, 'warn');
        else void this.tryAction(a, m.at);
      } else if (a.kind === 'analyze' && (!target || target.team === 0 || target.kind === 'vehicle')) {
        void this.tryAction(a, this.board.analyzeSpot(p));
      } else if (a.target === 'point') {
        const pt = target ? { x: target.x, y: target.y } : this.view.snap(p.wx, p.wy);
        void this.tryAction(a, pt);
      } else if (target) {
        void this.tryAction(a, { unit: target });
      } else if ((a.kind === 'melee' || a.kind === 'ranged') && smashable) {
        void this.tryAction(a, { x: cx, y: cy });
      } else {
        toast(a.kind === 'melee' || a.kind === 'ranged' ? 'Pick an enemy — or zoom in and pick a wall or cover to smash' : 'Pick a target', 'warn');
      }
      return;
    }
    if (target) {
      if (!mine || target.team === u.team) this.select(target);
      else this.autoAttack(target);
      return;
    }
    if (mine) {
      const m = this.previews.move(u, p);
      if (!m) return;
      if (m.route) {
        const route = m.route;
        void this.perform(() => moveUnit(this.b, u, m.dest, route));
        return;
      }
      // Clicked a wall, water or an occupied cell: try the nearest spot we can actually reach.
      const R = Math.floor(moveBudget(this.b, u));
      const spot = m.err?.startsWith('No route') ? null : findStandable(this.b, u, m.dest.x, m.dest.y, 6, (x, y) => Math.abs(x - u.x) <= R && Math.abs(y - u.y) <= R);
      const route = spot && routeTo(this.b, u, spot);
      if (!spot || !route) {
        toast(m.err ?? 'Nowhere to stand there', 'warn');
        return;
      }
      void this.perform(() => moveUnit(this.b, u, spot, route));
    }
  }

  /** A first tap on a touchscreen: show what tapping here again would do, and wait for it. */
  private needsSecondTap(p: PointerInfo): boolean {
    if ((p.ev as PointerEvent).pointerType !== 'touch') return false;
    const a = this.armed;
    const cam = this.view.cam;
    if (a && Math.hypot(cam.sx(a.wx) - p.sx, cam.sy(a.wy) - p.sy) < 28) {
      this.armed = null;
      this.updateTip();
      return false;
    }
    this.armed = { wx: p.wx, wy: p.wy };
    if (BattleScreen.tapHints-- > 0) toast('Tap the same spot again to go ahead', 'info', 1800);
    this.onHover(p);
    this.view.requestRender(false);
    return true;
  }

  private autoAttack(target: Unit): void {
    const u = this.selected!;
    if (u.acted) {
      toast(`${u.name} has already acted this turn`, 'warn');
      return;
    }
    const options = actionsFor(this.b, u).filter((a) => (a.kind === 'melee' || a.kind === 'ranged') && approachFor(this.b, u, a, target, true));
    if (!options.length) {
      toast(`${target.name} is out of reach this turn${sheltering(this.b, target) ? ' (sheltering in a building: no line of fire)' : ''}`, 'warn');
      return;
    }
    const best = options.reduce((x, y) => (damageFor(y.rating) * (y.mult ?? 1) > damageFor(x.rating) * (x.mult ?? 1) ? y : x));
    void this.tryAction(best, { unit: target });
  }

  private async tryAction(a: ActionDef, t: Target): Promise<void> {
    const u = this.selected!;
    const tp = t.unit ?? (t.x !== undefined && t.y !== undefined ? { x: t.x, y: t.y } : null);
    if (tp && !approachFor(this.b, u, a, tp, true)) {
      toast(a.kind === 'ranged' ? 'No clear line of fire within reach this turn' : 'Out of reach this turn', 'warn');
      return;
    }
    this.mode = { kind: 'move' };
    await this.perform(() => approachAndAct(this.b, u, a, t, true));
  }

  onKey(e: KeyboardEvent): boolean {
    if (e.key === 'Escape') {
      this.onContext();
      return true;
    }
    if (e.key === 'Enter') {
      void this.endTurn();
      return true;
    }
    if (e.key === 'Tab') {
      this.selectNext();
      return true;
    }
    if (e.key === ' ') {
      if (this.busy) this.playback.skip();
      else if (this.selected) void this.focus(this.selected);
      return true;
    }
    if (e.key === 'f' || e.key === 'F') {
      void this.fitAll();
      return true;
    }
    if ((e.key === 'v' || e.key === 'V') && this.selected?.kind === 'vehicle') {
      this.toggleArrival();
      return true;
    }
    if (e.key === 'b' || e.key === 'B') {
      if (this.selected && canBreakWalls(this.selected)) {
        this.toggleSmashWalls(this.selected);
        return true;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- flow

  private select(u: Unit | null): void {
    this.selected = u;
    this.mode = { kind: 'move' };
    this.armed = null;
    this.previewAction = null;
    this.renderHud();
  }

  private selectNext(): void {
    const mine = this.b.units.filter((u) => u.team === 0 && !u.down && (u.kind !== 'vehicle' || riders(this.b, u).length));
    if (!mine.length) return;
    const ready = mine.filter((u) => !u.acted || u.moveLeft >= 1);
    const list = ready.length ? ready : mine;
    const i = this.selected ? list.indexOf(this.selected) : -1;
    const next = list[(i + 1) % list.length];
    this.select(next);
    void this.focus(next);
  }

  private async focus(u: Unit): Promise<void> {
    const cam = this.view.cam;
    const sx = cam.sx(u.x);
    const sy = cam.sy(u.y);
    const onScreen = sx > 60 && sy > 60 && sx < cam.w - 60 && sy < cam.h - 60;
    // Frame the unit with its movement square visible.
    const R = Math.max(4, moveBudget(this.b, u));
    const want = this.view.fitPoints([{ x: u.x - R, y: u.y - R }, { x: u.x + R, y: u.y + R }], 120, 1 / 40);
    if (onScreen && cam.mpp < want.mpp * 3 && cam.mpp > want.mpp / 6) return;
    await this.view.flyTo(want, { maxMs: 1300 });
  }

  private async fitAll(): Promise<void> {
    const pts = this.b.units.filter((u) => this.playback.shown(u)).map((u) => center(u));
    if (pts.length) await this.view.flyTo(this.view.fitPoints(pts, 140, 1 / 30), { maxMs: 1400 });
  }

  /** Carry out one of your orders, and play it out. */
  private async perform(fn: () => BattleEvent[]): Promise<void> {
    if (!this.canPlay()) return;
    this.busy = true;
    this.updateTip();
    this.renderHud();
    try {
      await this.playback.run(fn);
    } catch (err) {
      toast((err as Error).message, 'warn');
    }
    this.busy = false;
    this.renderHud();
    this.checkEnd();
  }

  private async endTurn(): Promise<void> {
    if (!this.canPlay()) return;
    this.mode = { kind: 'move' };
    this.previewAction = null;
    this.busy = true;
    this.updateTip();
    this.renderHud();
    this.banner('Enemy turn');
    await this.playback.run(() => endTurn(this.b));
    // The enemy's moves play out one at a time.
    const gen = aiTurn(this.b, 1);
    const next = () => {
      const step = gen.next();
      return step.done ? null : step.value;
    };
    while (this.b.winner === null) {
      if (!(await this.playback.run(next))) break;
    }
    if (this.b.winner === null) {
      await this.playback.run(() => beginTurn(this.b, 0));
      this.banner(`Turn ${this.b.turn} · Your move`);
    }
    this.busy = false;
    this.renderHud();
    this.checkEnd();
    if (!this.ended) this.selectNext();
  }

  private retreat(): void {
    if (this.ended || this.busy) return;
    this.ended = true;
    this.onEnd({ winner: 1, retreated: true, battle: this.b });
  }

  private checkEnd(): void {
    if (this.ended || this.b.winner === null) return;
    this.ended = true;
    this.renderHud();
    this.banner(this.b.winner === 0 ? 'Victory' : 'Defeat');
    setTimeout(() => this.onEnd({ winner: this.b.winner, retreated: false, battle: this.b }), 1400);
  }

  // ---------------------------------------------------------------- HUD

  private buildHud(): HTMLElement {
    const zoom = h(
      'div',
      { class: 'zoombar' },
      GRID_LEVELS.map((g) => h('button', { 'data-level': g.level, title: `${g.name} grid (key ${g.level + 1})`, onclick: () => void this.view.zoomToLevel(g.level) }, formatMeters(g.size))),
      h('button', { title: 'Fit everyone in view (F)', onclick: () => void this.fitAll() }, 'Fit'),
    );
    const end = h('button', { class: 'end-turn', onclick: () => void this.endTurn() }, 'End turn ⏎');
    const speed = h(
      'select',
      { title: 'Animation speed', onchange: (e: Event) => (this.view.speed = Number((e.target as HTMLSelectElement).value)) },
      [1, 2, 4].map((s) => h('option', { value: s, selected: this.view.speed === s }, `${s}×`)),
    );
    const cine = h('input', { type: 'checkbox', checked: this.playback.cinematic, onchange: (e: Event) => (this.playback.cinematic = (e.target as HTMLInputElement).checked) });
    this.els = {
      turn: h('div', { class: 'turn' }),
      zoom,
      squad: h('div', { class: 'panel squad' }),
      panel: h('div', { class: 'panel unit-panel' }),
      log: h('div', { class: 'panel log' }, h('div', { class: 'panel-title' }, 'Battle log')),
      tip: h('div', { class: 'tip' }),
      end: end as HTMLButtonElement,
      banner: h('div', { class: 'banner' }),
    };
    return h(
      'div',
      { class: 'hud battle-hud' },
      h(
        'div',
        { class: 'topbar' },
        this.els.turn,
        zoom,
        h('label', { class: 'toggle', title: 'Camera follows the action' }, cine, 'Cinematic'),
        h('label', { class: 'toggle' }, 'Speed ', speed),
        h('button', { class: 'ghost', onclick: () => this.retreat(), title: 'Abandon this fight' }, 'Retreat'),
      ),
      h(
        'div',
        { class: 'hud-body' },
        this.els.squad,
        this.els.log,
      ),
      this.els.panel,
      end,
      this.els.tip,
      this.els.banner,
    );
  }

  private banner(text: string): void {
    const b = this.els.banner;
    b.textContent = text;
    b.classList.remove('show');
    void b.offsetWidth;
    b.classList.add('show');
  }

  private updateZoomBar(): void {
    const lvl = this.view.gridLevel().level;
    for (const btn of this.els.zoom.querySelectorAll<HTMLButtonElement>('button[data-level]')) {
      btn.classList.toggle('active', Number(btn.dataset.level) === lvl);
    }
  }

  private appendLog(text: string): void {
    const line = h('div', null, text);
    this.els.log.append(line);
    while (this.els.log.childElementCount > 80) this.els.log.children[1]?.remove();
    this.els.log.scrollTop = this.els.log.scrollHeight;
  }

  private renderHud(): void {
    const b = this.b;
    this.els.turn.textContent = `Turn ${b.turn} · ${b.winner !== null ? (b.winner === 0 ? 'Victory' : 'Defeat') : b.active === 0 ? (this.busy ? 'Resolving…' : 'Your move') : 'Enemy turn'}`;
    this.els.end.disabled = !this.canPlay();
    this.updateZoomBar();

    clear(this.els.squad).append(h('div', { class: 'panel-title' }, 'Squad'));
    const row = (u: Unit, rider: boolean) => {
      const vehicle = u.kind === 'vehicle';
      const spent = vehicle ? u.moveLeft < 1 || !riders(b, u).length : u.acted && moveBudget(b, u) < 1;
      return h(
        'div',
        { class: `squad-row${u === this.selected ? ' sel' : ''}${spent ? ' spent' : ''}${u.kind === 'minion' || u.kind === 'turret' ? ' minor' : ''}${rider ? ' rider' : ''}`, onclick: () => { this.select(u); void this.focus(u); } },
        h('span', { class: 'sym', style: { color: vehicle ? TEAM_COLORS[0] : unitColor(u) } }, rider ? '↳' : classSymbol(u)),
        h('span', { class: 'nm' }, u.name),
        hpBar(u.health),
        h('span', { class: 'flags', title: vehicle ? 'Can drive' : 'Move left / can act' }, vehicle ? (spent ? '·' : '➤') : [u.moveLeft >= 1 ? '➤' : '·', u.acted ? '·' : '●']),
      );
    };
    // Whoever is riding in a vehicle is listed under it.
    for (const u of b.units.filter((x) => x.team === 0 && !x.down && !x.aboard)) {
      this.els.squad.append(row(u, false));
      if (u.kind === 'vehicle') for (const r of riders(b, u)) this.els.squad.append(row(r, true));
    }
    this.renderPanel();
    this.onHud?.(b);
  }

  private renderPanel(): void {
    const p = clear(this.els.panel);
    const u = this.selected;
    if (!u || u.down) {
      p.append(h('div', { class: 'muted' }, 'Select a unit. Click ground to move, click an enemy to attack. Scroll to zoom through scales; 1–6 jump to a grid level.'));
      return;
    }
    if (u.kind === 'vehicle') {
      this.vehiclePanel(p, u);
      return;
    }
    const st = unitStats(u);
    const mine = u.team === 0;
    const known = (pid: string) => mine || u.analyzed || u.known.has(pid);
    const powers = effectivePowers(u);
    const unknown = powers.some((x) => !known(x.id));
    p.append(
      h(
        'div',
        { class: 'unit-head' },
        h('span', { class: 'sym big', style: { color: unitColor(u) } }, classSymbol(u)),
        h('div', null, h('div', { class: 'unit-name' }, u.name, h('span', { class: `team t${u.team}${u.crew === 1 ? ' rival' : ''}` }, sideName(this.b, u))), h('div', { class: 'muted small' }, unitSummary(u))),
        h('div', { class: 'hpbox' }, hpBar(u.health, true), h('div', { class: 'small' }, `${formatNum(hpOf(u))} / ${formatNum(st.maxHp)} HP`)),
      ),
      h(
        'div',
        { class: 'chips' },
        powers.filter((x) => known(x.id)).map((x) => powerChip(x)),
        unknown ? powerChip(powers[0], { unknown: true }) : null,
        u.statuses.map((s) => h('span', { class: `status s-${s.kind}` }, `${STATUS_NAMES[s.kind]}${s.kind === 'suppress' ? ` −${s.value}` : s.kind === 'empower' ? ` +${s.value}` : ''} (${s.turns})`)),
        u.hidden ? h('span', { class: 'status s-hidden' }, 'Hidden') : null,
      ),
    );
    if (u.kind === 'civilian') {
      p.append(h('div', { class: 'muted small' }, this.civilianNote(u)));
      return;
    }
    if (!mine) {
      p.append(h('div', { class: 'muted small' }, `Threat assessment ≈ ${st.maxRating}. ${u.analyzed ? 'Fully analyzed.' : 'Analyze with a Thinker to reveal all powers.'}`));
      return;
    }
    p.append(
      h('div', { class: 'small stats' }, `Move ${formatMeters(u.moveLeft)} / ${formatMeters(st.move)} · Vision ${formatMeters(st.vision)} · Dodge ${Math.round(st.dodge * 100)}% · Crit ${Math.round(st.crit * 100)}%`),
    );
    if (st.best.Thinker > 0) {
      p.append(h('div', { class: 'muted small' }, `Senses roughly where people are within ${formatMeters(st.vision)}, exactly where within about ${formatMeters(blurOf(u))} (further for loud powers), and knows the floor plans within ${formatMeters(layoutRange(u))}.`));
    }
    const v = vehicleOf(this.b, u);
    const fast = !!v && Math.abs(speedOf(v)) > SAFE_EXIT;
    if (v && fast) {
      const risk = jumpRisk(v);
      p.append(
        h('div', { class: 'hint bad' }, `Riding in ${v.name} at ${kmh(speedOf(v))}: too fast to step out. Jumping would throw you about ${formatMeters(risk.dist)} and do about ${formatNum(risk.hurt)} damage (you have ${formatNum(hpOf(u))}). Slow it to a stop first.`),
      );
    } else if (v) {
      p.append(
        h('div', { class: 'hint' }, `Riding in ${v.name}. ${u.moveLeft >= 1 ? 'Click ground to get out and go on foot, or select it and drive.' : `No movement left this turn, but you can step out (${formatMeters(EXIT_STEP)}) and still act.`} Attacking gets you out first.`),
      );
    }
    const actions = h('div', { class: 'actions' });
    for (const a of actionsFor(this.b, u)) {
      const active = this.mode.kind === 'action' && this.mode.a.id === a.id;
      actions.append(
        h(
          'button',
          {
            class: `act${active ? ' active' : ''}`,
            disabled: u.acted || !this.canPlay(),
            title: a.desc,
            onmouseenter: () => { this.previewAction = a; this.view.requestRender(false); },
            onmouseleave: () => { this.previewAction = null; this.view.requestRender(false); },
            onclick: () => this.chooseAction(u, a),
          },
          a.element ? elementBadge(a.element) : null,
          h('span', null, a.label),
          a.range > 1 ? h('small', null, formatMeters(a.range)) : null,
        ),
      );
    }
    if (canBreakWalls(u)) {
      const smashing = !u.avoidWalls;
      actions.append(
        h(
          'button',
          {
            class: `act ${smashing ? 'stance-on' : 'ghost'}`,
            disabled: !this.canPlay(),
            title: smashing
              ? 'Crashing through breakable walls along move paths (shortcut: B). Click to go around walls instead.'
              : 'Going around walls instead of breaking through them (shortcut: B). Click to smash through walls.',
            onclick: () => this.toggleSmashWalls(u),
          },
          h('span', null, smashing ? 'Smash walls: On' : 'Smash walls: Off'),
          h('small', null, 'B'),
        ),
      );
    }
    if (v && fast) {
      actions.append(h('button', { class: 'act danger', disabled: !this.canPlay(), title: `Jump out of ${theVehicle(v)} at ${kmh(speedOf(v))}`, onclick: () => void this.perform(() => jumpOut(this.b, u)) }, h('span', null, 'Jump out')));
    } else if (v) {
      actions.append(h('button', { class: 'act', disabled: !this.canPlay(), title: `Step out of ${theVehicle(v)} onto the nearest free spot`, onclick: () => void this.perform(() => getOut(this.b, u)) }, h('span', null, 'Get out')));
    } else {
      // Vehicles within reach, to get into.
      for (const o of this.b.units) {
        if (o.kind !== 'vehicle' || o.down || (o.team !== 0 && riders(this.b, o).length) || !this.canBoard(o)) continue;
        actions.append(h('button', { class: 'act', disabled: !this.canPlay(), title: `Get into ${theVehicle(o)} (uses the rest of this turn's movement)`, onclick: () => void this.perform(() => board(this.b, u, o)) }, h('span', null, `Get in ${o.name}`)));
      }
    }
    actions.append(h('button', { class: 'act ghost', disabled: !this.canPlay() || (u.acted && moveBudget(this.b, u) < 1), title: 'Automatically move and act this turn', onclick: () => void this.perform(() => runUnit(this.b, u)) }, 'Auto'));
    p.append(actions);
    if (u.acted) p.append(h('div', { class: 'muted small' }, u.moveLeft >= 1 ? 'Action used. You can still move.' : 'Done for this turn.'));
    else if (this.mode.kind === 'action' && this.mode.a.kind === 'turret') p.append(h('div', { class: 'hint' }, `Click a spot for the turret — ${u.name} walks over and sets it down there, if it's in reach this turn. Right-click to cancel.`));
    else if (this.mode.kind === 'action' && this.mode.a.kind === 'analyze') p.append(h('div', { class: 'hint' }, `Click a spot to pin down anyone within ${formatMeters(this.mode.a.radius ?? 1)} of it and map the buildings around it: a sensed square is the place to look. Click someone you can see to analyze them as well. Right-click to cancel.`));
    else if (this.mode.kind === 'action') p.append(h('div', { class: 'hint' }, `Choose a target for ${this.mode.a.label} — it will move into range automatically if it can. Right-click to cancel.`));
  }

  /** A vehicle: what it is, how fast, and who's in it. */
  private vehiclePanel(p: HTMLElement, u: Unit): void {
    const k = vehicleKind(u);
    const st = unitStats(u);
    const mine = u.team === 0;
    const inside = riders(this.b, u);
    // You can see who's in your own vehicles, and who was locked in the one the villains are after.
    const known = mine || u.team === 2;
    p.append(
      h(
        'div',
        { class: 'unit-head' },
        h('span', { class: 'sym big', style: { color: sideColor(u) } }, k.icon),
        h('div', null, h('div', { class: 'unit-name' }, u.name, h('span', { class: `team t${u.team}${u.crew === 1 ? ' rival' : ''}` }, sideName(this.b, u))), h('div', { class: 'muted small' }, `vehicle · ${k.air ? 'flies' : 'drives'}`)),
        h('div', { class: 'hpbox' }, hpBar(u.health, true), h('div', { class: 'small' }, `${formatNum(hpOf(u))} / ${formatNum(st.maxHp)} HP`)),
      ),
      h('div', { class: 'small stats' }, `${speedNote(u)} · top speed ${u.wear ? `${Math.round(handling(u).kmh)} km/h, worn from ${k.kmh}` : `${k.kmh} km/h (${formatMeters(vehicleSpeed(k))} a round)`} · ${k.seats} seats · armour ${k.armour}`),
      h('div', { class: 'muted small' }, k.desc),
    );
    if (wearNote(u)) p.append(h('div', { class: 'small bad' }, wearNote(u)));
    // Too fast to stop or turn before it hits something: every way it could go ends in a crash.
    if (mine && inside.length && u.moveLeft >= 1 && !driveOptions(this.b, u).ends.length) {
      p.append(h('div', { class: 'small bad' }, `Going too fast to stop or turn before it hits something: whatever you do, it crashes this round. Jump, or brace for it.`));
    }
    if (known && inside.length) {
      p.append(h('div', { class: 'small' }, `${mine ? 'Aboard' : 'Locked inside'}: ${inside.map((r) => r.name).join(', ')}.`));
    }
    if (!mine) return;
    const actions = h('div', { class: 'actions' });
    const fast = Math.abs(speedOf(u)) > SAFE_EXIT;
    const risk = jumpRisk(u);
    for (const r of inside) {
      actions.append(
        fast
          ? h('button', { class: 'act danger', disabled: !this.canPlay(), title: `${r.name} jumps out at ${kmh(speedOf(u))}: thrown about ${formatMeters(risk.dist)}, about ${formatNum(risk.hurt)} damage (has ${formatNum(hpOf(r))})`, onclick: () => void this.perform(() => jumpOut(this.b, r)) }, h('span', null, `${r.name}: jump out`))
          : h('button', { class: 'act', disabled: !this.canPlay(), title: `${r.name} steps out onto the nearest free spot`, onclick: () => void this.perform(() => getOut(this.b, r)) }, h('span', null, `${r.name}: get out`)),
      );
    }
    if (inside.length) {
      actions.append(
        h('button', { class: 'act ghost', disabled: !this.canPlay(), title: 'Where it could end up either way: arriving as slowly or as fast as it can get there (shortcut: V)', onclick: () => this.toggleArrival() }, h('span', null, this.previews.arrival === 'slow' ? 'Arrive: slowest' : 'Arrive: fastest'), h('small', null, 'V')),
        h('button', { class: 'act ghost', disabled: !this.canPlay() || u.moveLeft < 1, title: 'Drive toward the fight', onclick: () => void this.perform(() => runUnit(this.b, u)) }, 'Auto'),
      );
    }
    p.append(actions);
  }

  private toggleArrival(): void {
    this.previews.arrival = this.previews.arrival === 'slow' ? 'fast' : 'slow';
    this.renderHud();
    this.updateTip();
    this.view.requestRender();
  }

  private toggleSmashWalls(u: Unit): void {
    if (!this.canPlay() || u.team !== 0 || u.down || !canBreakWalls(u)) return;
    setAvoidWalls(this.b, u, !u.avoidWalls);
    this.renderHud();
    this.updateTip();
    this.view.requestRender();
  }

  private chooseAction(u: Unit, a: ActionDef): void {
    if (a.target === 'self') {
      void this.perform(() => approachAndAct(this.b, u, a, {}));
      return;
    }
    this.mode = this.mode.kind === 'action' && this.mode.a.id === a.id ? { kind: 'move' } : { kind: 'action', a };
    this.armed = null;
    this.renderHud();
    this.view.requestRender();
  }

  private updateTip(): void {
    const tip = this.els.tip;
    const place = () => {
      tip.style.display = 'block';
      tip.style.left = `${Math.max(4, Math.min(this.hover!.sx + 18, window.innerWidth - tip.offsetWidth - 4))}px`;
      tip.style.top = `${Math.max(4, Math.min(this.hover!.sy + 18, window.innerHeight - tip.offsetHeight - 4))}px`;
    };
    const stack = !this.busy && this.hover ? this.board.hit(this.hover.sx, this.hover.sy) : null;
    if (stack && stack.members.length > 1) {
      clear(tip).append(
        h('div', { class: 'tip-name' }, `${stack.members.length} units here`),
        ...stack.members.map((m) => h('div', { class: 'small' }, h('span', { style: { color: sideColor(m.u) } }, '● '), m.u.name)),
        h('div', { class: 'hint' }, 'Click to zoom in'),
      );
      place();
      return;
    }
    const u = this.busy ? null : this.board.unitAt(this.hover);
    const blip = !u && this.hover && !this.busy ? this.board.blipAt(this.hover) : null;
    if (blip) {
      const a = this.mode.kind === 'action' ? this.mode.a : null;
      const n = blip.people;
      clear(tip).append(
        h('div', { class: 'tip-name' }, `Sensed: ${n} ${n === 1 ? 'person' : 'people'}`),
        h('div', { class: 'small' }, `Somewhere in this ${formatMeters(blip.size)} square, but your Thinker can't tell exactly where, or who.`),
        h('div', { class: a?.kind === 'analyze' ? 'hint' : 'muted small' }, a?.kind === 'analyze' ? `Click to ${a.label} here and pin them down` : 'Analyze it to pin them down.'),
      );
      place();
      return;
    }
    const ground = !u && this.hover && !this.busy ? fieldsAt(this.b.city.ground, Math.floor(this.hover.wx), Math.floor(this.hover.wy)) : [];
    if (ground.length) {
      clear(tip).append(
        ...ground.map((f) => h('div', null, h('div', { class: 'tip-name', style: { color: ELEMENT_INFO[f.element].color } }, FIELD_INFO[f.kind].name), h('div', { class: 'small' }, fieldTip(f, this.b.turn)))),
      );
      place();
      return;
    }
    if (!u && this.hover && !this.busy && (this.view.cam.mpp < 1 / 2 || this.view.plans())) {
      const cx = Math.floor(this.hover.wx);
      const cy = Math.floor(this.hover.wy);
      const cell = this.b.city.cell(cx, cy);
      const bd = cell.building;
      if (bd) {
        const dmg = this.b.city.damageOn(bd);
        const a = this.mode.kind === 'action' ? this.mode.a : null;
        const outside = onRing(bd, cx, cy);
        const known = knowsCell(this.b, 0, bd, cx, cy);
        const shown = outside || (known && this.view.plans()) || cell.kind === 'rubble' ? cell.kind : 'floor';
        const wall = cell.partition ? 'Partition wall' : outside ? 'Outside wall' : 'Load-bearing wall';
        const state = shown === 'rubble' ? 'Collapsed — rubble' : shown === 'hole' ? 'Breached wall' : shown === 'door' ? 'Doorway' : shown === 'wall' ? wall : 'Inside';
        const what = shown === 'door' ? 'door' : cell.partition ? 'partition' : 'wall';
        const note =
          shown === 'door' ? "Hides what's beyond it, but shots go straight through"
          : shown !== 'wall' ? null
          : cell.partition ? 'Blocks movement and sight, but shots go straight through'
          : 'Blocks movement, sight and shots';
        const scene = this.b.scene?.building === bd ? capital(this.b.scene.label) : null;
        const tall = bd.house ? '' : ` · ${bd.height} m tall`;
        clear(tip).append(
          ...[
          h('div', { class: 'tip-name' }, scene ? `${scene}${tall}` : bd.house ? 'House' : `Building${tall}`),
          h('div', { class: 'small' }, `${state}. Walls ${formatNum(bd.wallHp)} HP each, partitions and doors ${PARTITION_HP} · structure ${formatNum(bd.structHp)} HP${dmg ? ` (${Math.min(100, Math.round((100 * dmg) / bd.structHp))}% damaged)` : ''}`),
          note ? h('div', { class: 'muted small' }, note) : null,
          !known && cell.kind !== 'rubble' && this.view.plans() ? h('div', { class: 'muted small' }, 'Not seen inside: go in, stand in a doorway, look through a breach, or have a Thinker map it.') : null,
          a && (a.kind === 'melee' || a.kind === 'ranged') && (shown === 'wall' || shown === 'door') ? h('div', { class: 'hint' }, `Click to hit this ${what} with ${a.label}`) : null,
          ].filter((e): e is HTMLDivElement => e !== null),
        );
        place();
        return;
      }
      const cover = this.b.city.cover(cx, cy);
      if (cover) {
        const name = COVER_NAME[cover];
        const standing = this.b.city.coverStanding(cx, cy);
        const left = COVER_HP[cover] - (this.b.city.hits.length ? this.b.city.damageAt(cx, cy) : 0);
        const a = this.mode.kind === 'action' ? this.mode.a : null;
        clear(tip).append(
          ...[
          h('div', { class: 'tip-name' }, standing ? capital(name) : `${capital(name)} (cleared)`),
          h('div', { class: 'small' }, standing ? `${formatNum(left)} / ${formatNum(COVER_HP[cover])} HP · blocks line of sight` : 'Hides nobody now'),
          standing ? h('div', { class: 'muted small' }, 'Shots go straight through, at anyone your side can see') : null,
          standing && a && (a.kind === 'melee' || a.kind === 'ranged') ? h('div', { class: 'hint' }, `Click to hit this ${name} with ${a.label}`) : null,
          ].filter((e): e is HTMLDivElement => e !== null),
        );
        place();
        return;
      }
    }
    if (!u || !this.hover) {
      tip.style.display = 'none';
      return;
    }
    const st = unitStats(u);
    const mine = u.team === 0;
    const lines: (HTMLElement | string)[] = [
      h('div', { class: 'tip-name' }, u.name, h('span', { class: `team t${u.team}${u.crew === 1 ? ' rival' : ''}` }, sideName(this.b, u))),
      h('div', { class: 'small' }, `${formatNum(hpOf(u))} / ${formatNum(st.maxHp)} HP · ${unitSummary(u)}`),
    ];
    if (u.kind === 'vehicle') {
      const k = vehicleKind(u);
      const inside = riders(this.b, u);
      lines.push(h('div', { class: 'muted small' }, `${speedNote(u)} · ${inside.length}/${k.seats} seats taken`));
      if (wearNote(u)) lines.push(h('div', { class: 'small bad' }, wearNote(u)));
      if (mine || u.team === 2) lines.push(h('div', { class: 'small' }, inside.length ? `${mine ? 'Aboard' : 'Locked inside'}: ${inside.map((r) => r.name).join(', ')}` : 'Empty'));
      const sel = this.selected;
      if (sel && sel.team === 0 && sel !== u && this.mode.kind === 'move' && this.canPlay()) {
        if (this.canBoard(u)) lines.push(h('div', { class: 'hint' }, `Click: ${sel.name} gets in`));
        else if (sel.kind !== 'vehicle' && sel.aboard !== u.id) lines.push(h('div', { class: 'hint' }, boardError(this.b, sel, u) ?? `Out of ${sel.name}'s reach this turn`));
      }
      clear(tip).append(...lines);
      place();
      return;
    }
    const known = effectivePowers(u).filter((p) => mine || u.analyzed || u.known.has(p.id));
    if (u.kind === 'civilian') lines.push(h('div', { class: 'muted small' }, this.civilianNote(u)));
    else lines.push(h('div', { class: 'chips' }, known.map((p) => powerChip(p)), !mine && !u.analyzed ? h('span', { class: 'muted small' }, `threat ≈ ${st.maxRating}`) : null));
    const sel = this.selected;
    if (sel && u.team !== sel.team && sel.team === 0 && this.canPlay() && !sel.acted && this.mode.kind === 'move') {
      lines.push(h('div', { class: 'hint' }, this.previews.attackHint(sel, u)));
    }
    if (this.b.located[0].has(u.id)) lines.push(h('div', { class: 'muted small' }, 'Pinned down by Analyze: you know where they are until they move.'));
    if (sheltering(this.b, u)) lines.push(h('div', { class: 'muted small' }, 'Sheltering inside a building.'));
    for (const f of groundAt(this.b, u.x, u.y)) lines.push(h('div', { class: 'muted small' }, `In the ${FIELD_INFO[f.kind].name.toLowerCase()}.`));
    clear(tip).append(...lines);
    place();
  }

  private civilianNote(u: Unit): string {
    if (guarded(this.b, u)) return "Hostage";
    return 'Fleeing';
  }
}

/** How shot up it is, if it is. */
function wearNote(u: Unit): string {
  return u.wear ? `${Math.round(running(u) * 100)}% top speed due to damage.` : '';
}

/** "Stopped", or "Doing 54 km/h, 14 m to stop". */
function speedNote(u: Unit): string {
  const s = speedOf(u);
  if (Math.abs(s) <= STOPPED) return 'Stopped';
  return `Doing ${kmh(s)}${s < 0 ? ' in reverse' : ''}, ${formatMeters(stoppingDistance(handling(u), s))} to stop`;
}

function hpBar(frac: number, big = false): HTMLElement {
  const pct = Math.max(0, Math.min(1, frac)) * 100;
  const color = frac > 0.5 ? '#5de08a' : frac > 0.25 ? '#f0c04a' : '#ff5a5a';
  return h('span', { class: `hpbar${big ? ' big' : ''}` }, h('span', { style: { width: `${pct}%`, background: color } }));
}

function unitSummary(u: Unit): string {
  const kind = u.kind === 'hero' ? 'superhuman' : u.kind === 'mook' ? 'unpowered human' : u.kind === 'vehicle' ? vehicleKind(u).noun : u.kind;
  const state = [u.breaker ? 'breaker state' : '', u.changed ? 'changed form' : '', u.mimic ? `mimicking ${u.mimic.cls}` : ''].filter(Boolean).join(', ');
  return `${kind}${state ? ` · ${state}` : ''}`;
}
