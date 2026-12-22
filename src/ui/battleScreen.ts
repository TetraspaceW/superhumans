import { ELEMENT_INFO } from '../core/elements';
import { formatMeters, formatNum } from '../core/format';
import { vehicleSpeed } from '../core/vehicles';
import { STOPPED, stoppingDistance } from '../battle/drive';
import { aiTurn, alliesTurn, runUnit } from '../battle/ai';
import { FIELD_INFO, fieldsAt } from '../battle/fields';
import {
  EXIT_STEP, SAFE_EXIT, actionsFor, approachAndAct, approachFor, attacksOn, awarenessOf, beginTurn, blurOf, board, boardError, canBreakWalls, capital, classSymbol,
  effectivePowers, endTurn, findStandable, getOut, groundAt, guarded, hardest, hpOf, moveBudget, moveUnit,
  driveOptions, handling, jumpOut, jumpRisk, kmh, knowsCell, restoreBattle, riders, routeTo, running, setAvoidWalls, snapshotBattle, speedOf, teamAwareness, theVehicle,
  unitById, unitStats, vehicleKind, vehicleOf, layoutRange, yours, type BattleSnapshot,
} from '../battle/rules';
import type { ActionDef, Battle, BattleEvent, Crater, Target, Team, Unit } from '../battle/types';
import { fieldTip, fieldsMove } from '../render/fields';
import type { MapView, PointerInfo, Scene } from '../render/mapview';
import { TEAM_COLORS, hpColor } from '../render/tokens';
import { strings } from '../i18n';
import { COVER_HP, COVER_SLOW, DOOR_HP, PARTITION_HP, onRing } from '../world/city';
import { Board, center, sideColor, unitColor, type Selection } from './battleBoard';
import { Playback } from './battlePlayback';
import { Previews, sheltering } from './battlePreviews';
import { elementBadge, powerChip } from './cards';
import { clear, h, toast } from './dom';
import { ZoomBar } from './zoomBar';

type Mode = { kind: 'move' } | { kind: 'action'; a: ActionDef };

interface UndoEntry {
  battle: BattleSnapshot;
  selectedId: string | null;
  shownLogLen: number;
}

export interface BattleOutcome {
  winner: Team | null;
  retreated: boolean;
  battle: Battle;
}

const { hud } = strings;

/** Whose side `u` is on: at a turf war, the crew's name. */
const sideName = (b: Battle, u: Unit): string => (u.crew !== undefined && b.scene?.crews?.[u.crew]) || (u.ally ? hud.allySide : hud.sides[u.team]);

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
    turn: HTMLElement; zoom: ZoomBar; squad: HTMLElement; panel: HTMLElement; log: HTMLElement;
    tip: HTMLElement; undo: HTMLButtonElement; end: HTMLButtonElement; banner: HTMLElement;
  };
  private playback: Playback;
  private previews: Previews;
  private board: Board;
  private selected: Unit | null = null;
  private mode: Mode = { kind: 'move' };
  private previewAction: ActionDef | null = null;
  private hover: PointerInfo | null = null;
  private busy = false;
  /** Snapshots before each player order this turn; cleared when the turn is locked in. */
  private undoStack: UndoEntry[] = [];
  /** Lines shown in the battle log panel, so undoing rolls the visible log back too. */
  private shownLog: string[] = [];
  /** On a touchscreen, the spot tapped once to see what a tap would do there; tapping it again does it. */
  private armed: { wx: number; wy: number } | null = null;
  /** How many more times to say so. */
  private static tapHints = 3;
  private ended = false;
  /** Memoized tooltip state so pointermove doesn't rebuild DOM & force layout on every pixel. */
  private tipKey = '';
  private tipW = 0;
  private tipH = 0;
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
    this.banner(hud.turn(this.b.turn, hud.yourMove));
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

  private canUndo(): boolean {
    return this.canPlay() && this.undoStack.length > 0;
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
    return this.selected !== null || fieldsMove(this.b.city.ground, this.view.cam);
  }

  groundMoves(): boolean {
    return this.playback.animating() || (!this.view.calm && fieldsMove(this.b.city.ground, this.view.cam));
  }

  showPlans(): boolean {
    return true;
  }

  onViewChange(): void {
    this.els.zoom.update();
    this.updateTip();
  }

  drawGround(ctx: CanvasRenderingContext2D, _v: MapView, now: number): void {
    const viewer = this.canPlay() && this.selected?.team === 0 && this.selected.kind !== 'vehicle' && !this.selected.down ? this.selected : null;
    this.board.drawGround(ctx, now, viewer);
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
      overlays: this.canPlay() && !!u && yours(u) && !u.down,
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
    const mine = u && yours(u) && this.canPlay();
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
        toast(a.kind === 'melee' || a.kind === 'ranged' ? hud.pickWallOrEnemy : strings.battle.pickTarget, 'warn');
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
      const budget = moveBudget(this.b, u);
      const spot = m.err === hud.noRoute || m.err === hud.noRouteWalls ? null : findStandable(this.b, u, m.dest.x, m.dest.y, 6, (x, y) => Math.hypot(x - u.x, y - u.y) <= budget);
      const route = spot && routeTo(this.b, u, spot);
      if (!spot || !route) {
        toast(m.err ?? hud.nowhereToStand, 'warn');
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
    if (BattleScreen.tapHints-- > 0) toast(hud.tapAgain, 'info', 1800);
    this.onHover(p);
    this.view.requestRender(false);
    return true;
  }

  private autoAttack(target: Unit): void {
    const u = this.selected!;
    if (u.acted) {
      toast(hud.alreadyActed(u.name), 'warn');
      return;
    }
    const options = attacksOn(this.b, u, target, true);
    if (!options.length) {
      toast(hud.targetOutOfReach(target.name, sheltering(this.b, target)), 'warn');
      return;
    }
    const best = hardest(options);
    void this.tryAction(best, { unit: target });
  }

  private async tryAction(a: ActionDef, t: Target): Promise<void> {
    const u = this.selected!;
    const tp = t.unit ?? (t.x !== undefined && t.y !== undefined ? { x: t.x, y: t.y } : null);
    if (tp && !approachFor(this.b, u, a, tp, true)) {
      toast(a.kind === 'ranged' ? hud.noClearLine : strings.battle.outOfReach, 'warn');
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
    if ((e.key === 'z' || e.key === 'Z') && !e.shiftKey && !e.altKey) {
      this.undo();
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- flow

  private select(u: Unit | null): void {
    const changed = this.selected !== u;
    this.selected = u;
    this.mode = { kind: 'move' };
    this.armed = null;
    this.previewAction = null;
    this.renderHud();
    if (changed) this.view.requestRender(true);
  }

  private selectNext(): void {
    const mine = this.b.units.filter((u) => yours(u) && !u.down && (u.kind !== 'vehicle' || riders(this.b, u).length));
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
    const entry: UndoEntry = {
      battle: snapshotBattle(this.b),
      selectedId: this.selected?.id ?? null,
      shownLogLen: this.shownLog.length,
    };
    const beforeVersion = this.b.version;
    this.busy = true;
    this.updateTip();
    this.renderHud();
    let ok = false;
    try {
      await this.playback.run(fn);
      ok = true;
    } catch (err) {
      if (this.b.version !== beforeVersion) {
        restoreBattle(this.b, entry.battle);
        this.restoreLog(entry.shownLogLen);
        this.playback.reset();
        this.board.reset();
        this.selected = entry.selectedId ? unitById(this.b, entry.selectedId) ?? null : null;
      }
      toast((err as Error).message, 'warn');
    }
    if (ok && this.b.version !== beforeVersion) this.undoStack.push(entry);
    this.busy = false;
    this.renderHud();
    this.checkEnd();
  }

  /** Step back one player order within the current turn (before ending turn). */
  private undo(): void {
    if (!this.canUndo()) return;
    const entry = this.undoStack.pop()!;
    restoreBattle(this.b, entry.battle);
    this.restoreLog(entry.shownLogLen);
    this.playback.reset();
    this.board.reset();
    this.view.clearEffects();
    this.selected = entry.selectedId ? unitById(this.b, entry.selectedId) ?? null : null;
    this.mode = { kind: 'move' };
    this.previewAction = null;
    this.armed = null;
    this.tipKey = '';
    this.renderHud();
    this.updateTip();
    this.view.requestRender(true);
    if (this.selected) {
      const cam = this.view.cam;
      const sx = cam.sx(this.selected.x);
      const sy = cam.sy(this.selected.y);
      if (!(sx > 60 && sy > 60 && sx < cam.w - 60 && sy < cam.h - 60)) void this.focus(this.selected);
    }
  }

  private async endTurn(): Promise<void> {
    if (!this.canPlay()) return;
    this.undoStack.length = 0;
    this.mode = { kind: 'move' };
    this.previewAction = null;
    this.busy = true;
    this.updateTip();
    this.renderHud();
    // Your allies go once you're done, then the enemy, their moves played out one at a time.
    await this.playSteps(alliesTurn(this.b));
    if (this.b.winner === null) {
      this.banner(hud.enemyTurn);
      await this.playback.run(() => endTurn(this.b));
      await this.playSteps(aiTurn(this.b, 1));
    }
    if (this.b.winner === null) {
      await this.playback.run(() => beginTurn(this.b, 0));
      this.banner(hud.turn(this.b.turn, hud.yourMove));
    }
    this.busy = false;
    this.renderHud();
    this.checkEnd();
    if (!this.ended) this.selectNext();
  }

  /** Play out an AI's turn a unit at a time, until it's done or the fight is. */
  private async playSteps(gen: Generator<BattleEvent[]>): Promise<void> {
    const next = () => {
      const step = gen.next();
      return step.done ? null : step.value;
    };
    while (this.b.winner === null) {
      if (!(await this.playback.run(next))) break;
    }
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
    this.banner(this.b.winner === 0 ? hud.victory : hud.defeat);
    setTimeout(() => this.onEnd({ winner: this.b.winner, retreated: false, battle: this.b }), 1400);
  }

  // ---------------------------------------------------------------- HUD

  private buildHud(): HTMLElement {
    const zoom = new ZoomBar(this.view, h('button', { title: hud.fitTip, onclick: () => void this.fitAll() }, hud.fit));
    const undo = h('button', { class: 'undo-turn', onclick: () => this.undo() }, hud.undo(0));
    const end = h('button', { class: 'end-turn', onclick: () => void this.endTurn() }, hud.endTurn);
    const speed = h(
      'select',
      { title: hud.speedTip, onchange: (e: Event) => (this.view.speed = Number((e.target as HTMLSelectElement).value)) },
      [1, 2, 4].map((s) => h('option', { value: s, selected: this.view.speed === s }, `${s}×`)),
    );
    const cine = h('input', { type: 'checkbox', checked: this.playback.cinematic, onchange: (e: Event) => (this.playback.cinematic = (e.target as HTMLInputElement).checked) });
    this.els = {
      turn: h('div', { class: 'turn' }),
      zoom,
      squad: h('div', { class: 'panel squad' }),
      panel: h('div', { class: 'panel unit-panel' }),
      log: h('div', { class: 'panel log' }, h('div', { class: 'panel-title' }, hud.log)),
      tip: h('div', { class: 'tip' }),
      undo: undo as HTMLButtonElement,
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
        zoom.el,
        h('label', { class: 'toggle', title: hud.cinematicTip }, cine, hud.cinematic),
        h('label', { class: 'toggle' }, hud.speed, speed),
        h('button', { class: 'ghost', onclick: () => this.retreat(), title: hud.retreatTip }, hud.retreat),
      ),
      h(
        'div',
        { class: 'hud-body' },
        this.els.squad,
        this.els.log,
      ),
      this.els.panel,
      h('div', { class: 'turn-actions' }, undo, end),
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

  private appendLog(text: string): void {
    this.shownLog.push(text);
    const line = h('div', null, text);
    this.els.log.append(line);
    while (this.els.log.childElementCount > 80) this.els.log.children[1]?.remove();
    this.els.log.scrollTop = this.els.log.scrollHeight;
  }

  private restoreLog(len: number): void {
    this.shownLog.length = Math.min(len, this.shownLog.length);
    const el = clear(this.els.log);
    el.append(h('div', { class: 'panel-title' }, hud.log));
    for (const text of this.shownLog.slice(-79)) el.append(h('div', null, text));
    el.scrollTop = el.scrollHeight;
  }

  private renderHud(): void {
    const b = this.b;
    this.els.turn.textContent = hud.turn(b.turn, b.winner !== null ? (b.winner === 0 ? hud.victory : hud.defeat) : b.active === 0 ? (this.busy ? hud.resolving : hud.yourMove) : hud.enemyTurn);
    this.els.undo.disabled = !this.canUndo();
    this.els.undo.textContent = hud.undo(this.undoStack.length);
    this.els.undo.title = this.undoStack.length ? hud.undoTip : hud.undoLockedTip;
    this.els.end.disabled = !this.canPlay();
    this.els.zoom.update();

    clear(this.els.squad).append(h('div', { class: 'panel-title' }, hud.squad));
    const row = (u: Unit, rider: boolean) => {
      const vehicle = u.kind === 'vehicle';
      const spent = vehicle ? u.moveLeft < 1 || !riders(b, u).length : u.acted && moveBudget(b, u) < 1;
      return h(
        'div',
        { class: `squad-row${u === this.selected ? ' sel' : ''}${spent ? ' spent' : ''}${u.kind === 'minion' || u.kind === 'turret' ? ' minor' : ''}${rider ? ' rider' : ''}`, onclick: () => { this.select(u); void this.focus(u); } },
        h('span', { class: 'sym', style: { color: vehicle ? TEAM_COLORS[0] : unitColor(u) } }, rider ? '↳' : classSymbol(u)),
        h('span', { class: 'nm' }, u.name),
        hpBar(u.health),
        h('span', { class: 'flags', title: vehicle ? hud.canDrive : hud.canMoveAndAct }, vehicle ? (spent ? '·' : '➤') : [u.moveLeft >= 1 ? '➤' : '·', u.acted ? '·' : '●']),
      );
    };
    // Whoever is riding in a vehicle is listed under it.
    for (const u of b.units.filter((x) => yours(x) && !x.down && !x.aboard)) {
      this.els.squad.append(row(u, false));
      if (u.kind === 'vehicle') for (const r of riders(b, u)) this.els.squad.append(row(r, true));
    }
    // Allies, to find them by: they aren't yours to order about.
    for (const u of b.units.filter((x) => x.ally && !x.down && !x.aboard)) {
      this.els.squad.append(
        h(
          'div',
          { class: `squad-row minor${u === this.selected ? ' sel' : ''}`, onclick: () => { this.select(u); void this.focus(u); } },
          h('span', { class: 'sym', style: { color: unitColor(u) } }, classSymbol(u)),
          h('span', { class: 'nm' }, u.name),
          hpBar(u.health),
          h('span', { class: 'flags', title: hud.ally }, hud.allyFlag),
        ),
      );
    }
    this.renderPanel();
    this.onHud?.(b);
  }

  private renderPanel(): void {
    const p = clear(this.els.panel);
    const u = this.selected;
    if (!u || u.down) {
      p.append(h('div', { class: 'muted' }, hud.selectUnit));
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
        h('div', { class: 'hpbox' }, hpBar(u.health, true), h('div', { class: 'small' }, hud.hp(formatNum(hpOf(u)), formatNum(st.maxHp)))),
      ),
      h(
        'div',
        { class: 'chips' },
        powers.filter((x) => known(x.id)).map((x) => powerChip(x)),
        unknown ? powerChip(powers[0], { unknown: true }) : null,
        u.statuses.map((s) => h('span', { class: `status s-${s.kind}` }, hud.status(hud.statuses[s.kind], s.turns, s.kind === 'suppress' ? `−${s.value}` : s.kind === 'empower' ? `+${s.value}` : null))),
        u.hidden ? h('span', { class: 'status s-hidden' }, hud.hidden) : null,
      ),
    );
    if (u.kind === 'civilian') {
      p.append(h('div', { class: 'muted small' }, this.civilianNote(u)));
      return;
    }
    if (u.ally) {
      p.append(h('div', { class: 'muted small' }, hud.ally));
      return;
    }
    if (!mine) {
      p.append(h('div', { class: 'muted small' }, hud.threat(st.maxRating, u.analyzed)));
      return;
    }
    p.append(
      h('div', { class: 'small stats' }, hud.stats(formatMeters(u.moveLeft), formatMeters(st.move), formatMeters(st.vision), Math.round(st.dodge * 100), Math.round(st.crit * 100))),
    );
    if (st.best.Thinker > 0) {
      p.append(h('div', { class: 'muted small' }, hud.senses(formatMeters(st.vision), formatMeters(blurOf(u)), formatMeters(layoutRange(u)))));
    }
    const v = vehicleOf(this.b, u);
    const fast = !!v && Math.abs(speedOf(v)) > SAFE_EXIT;
    if (v && fast) {
      const risk = jumpRisk(v);
      p.append(
        h('div', { class: 'hint bad' }, hud.tooFastToStepOut(v.name, kmh(speedOf(v)), formatMeters(risk.dist), formatNum(risk.hurt), formatNum(hpOf(u)))),
      );
    } else if (v) {
      p.append(
        h('div', { class: 'hint' }, hud.riding(v.name, u.moveLeft >= 1 ? null : formatMeters(EXIT_STEP))),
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
          a.element ? elementBadge({ element: a.element, subelement: a.power?.subelement }) : null,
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
            title: smashing ? hud.smashOnTip : hud.smashOffTip,
            onclick: () => this.toggleSmashWalls(u),
          },
          h('span', null, smashing ? hud.smashOn : hud.smashOff),
          h('small', null, 'B'),
        ),
      );
    }
    if (v && fast) {
      actions.append(h('button', { class: 'act danger', disabled: !this.canPlay(), title: hud.jumpOutTip(theVehicle(v), kmh(speedOf(v))), onclick: () => void this.perform(() => jumpOut(this.b, u)) }, h('span', null, hud.jumpOut)));
    } else if (v) {
      actions.append(h('button', { class: 'act', disabled: !this.canPlay(), title: hud.getOutTip(theVehicle(v)), onclick: () => void this.perform(() => getOut(this.b, u)) }, h('span', null, hud.getOut)));
    } else {
      // Vehicles within reach, to get into.
      for (const o of this.b.units) {
        if (o.kind !== 'vehicle' || o.down || (o.team !== 0 && riders(this.b, o).length) || !this.canBoard(o)) continue;
        actions.append(h('button', { class: 'act', disabled: !this.canPlay(), title: hud.getInTip(theVehicle(o)), onclick: () => void this.perform(() => board(this.b, u, o)) }, h('span', null, hud.getIn(o.name))));
      }
    }
    actions.append(h('button', { class: 'act ghost', disabled: !this.canPlay() || (u.acted && moveBudget(this.b, u) < 1), title: hud.autoTip, onclick: () => void this.perform(() => runUnit(this.b, u)) }, hud.auto));
    p.append(actions);
    if (u.acted) p.append(h('div', { class: 'muted small' }, u.moveLeft >= 1 ? hud.actionUsed : hud.done));
    else if (this.mode.kind === 'action' && this.mode.a.kind === 'turret') p.append(h('div', { class: 'hint' }, hud.turretHint(u.name)));
    else if (this.mode.kind === 'action' && this.mode.a.kind === 'analyze') p.append(h('div', { class: 'hint' }, hud.analyzeHint(formatMeters(this.mode.a.radius ?? 1))));
    else if (this.mode.kind === 'action') p.append(h('div', { class: 'hint' }, hud.targetHint(this.mode.a.label)));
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
        h('div', null, h('div', { class: 'unit-name' }, u.name, h('span', { class: `team t${u.team}${u.crew === 1 ? ' rival' : ''}` }, sideName(this.b, u))), h('div', { class: 'muted small' }, hud.vehicle(k.air))),
        h('div', { class: 'hpbox' }, hpBar(u.health, true), h('div', { class: 'small' }, hud.hp(formatNum(hpOf(u)), formatNum(st.maxHp)))),
      ),
      h('div', { class: 'small stats' }, hud.vehicleStats(speedNote(u), u.wear ? hud.topSpeedWorn(Math.round(handling(u).kmh), k.kmh) : hud.topSpeed(k.kmh, formatMeters(vehicleSpeed(k))), k.seats, k.armour)),
      h('div', { class: 'muted small' }, k.desc),
    );
    if (wearNote(u)) p.append(h('div', { class: 'small bad' }, wearNote(u)));
    // Too fast to stop or turn before it hits something: every way it could go ends in a crash.
    if (mine && inside.length && u.moveLeft >= 1 && !driveOptions(this.b, u).ends.length) {
      p.append(h('div', { class: 'small bad' }, hud.willCrash));
    }
    if (known && inside.length) {
      p.append(h('div', { class: 'small' }, `${hud.aboard(mine, strings.list(inside.map((r) => r.name)))}.`));
    }
    if (!mine) return;
    const actions = h('div', { class: 'actions' });
    const fast = Math.abs(speedOf(u)) > SAFE_EXIT;
    const risk = jumpRisk(u);
    for (const r of inside) {
      actions.append(
        fast
          ? h('button', { class: 'act danger', disabled: !this.canPlay(), title: hud.jumpsOutTip(r.name, kmh(speedOf(u)), formatMeters(risk.dist), formatNum(risk.hurt), formatNum(hpOf(r))), onclick: () => void this.perform(() => jumpOut(this.b, r)) }, h('span', null, hud.jumpsOut(r.name)))
          : h('button', { class: 'act', disabled: !this.canPlay(), title: hud.stepsOutTip(r.name), onclick: () => void this.perform(() => getOut(this.b, r)) }, h('span', null, hud.stepsOut(r.name))),
      );
    }
    if (inside.length) {
      actions.append(
        h('button', { class: 'act ghost', disabled: !this.canPlay(), title: hud.arriveTip, onclick: () => this.toggleArrival() }, h('span', null, this.previews.arrival === 'slow' ? hud.arriveSlow : hud.arriveFast), h('small', null, 'V')),
        h('button', { class: 'act ghost', disabled: !this.canPlay() || u.moveLeft < 1, title: hud.driveTip, onclick: () => void this.perform(() => runUnit(this.b, u)) }, hud.auto),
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
    if (!this.canPlay() || !yours(u) || u.down || !canBreakWalls(u)) return;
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
    if (this.busy || !this.hover) {
      if (this.tipKey) {
        this.tipKey = '';
        tip.style.display = 'none';
      }
      return;
    }
    const moveTip = () => {
      tip.style.left = `${Math.max(4, Math.min(this.hover!.sx + 18, window.innerWidth - this.tipW - 4))}px`;
      tip.style.top = `${Math.max(4, Math.min(this.hover!.sy + 18, window.innerHeight - this.tipH - 4))}px`;
    };
    const show = (key: string, build: () => void) => {
      if (this.tipKey !== key) {
        this.tipKey = key;
        build();
        tip.style.display = 'block';
        this.tipW = tip.offsetWidth;
        this.tipH = tip.offsetHeight;
      }
      moveTip();
    };
    const modeId = this.mode.kind === 'action' ? this.mode.a.id : '';
    const stateTag = `${this.b.version}:${this.selected?.id ?? ''}:${this.selected?.moveLeft ?? ''}:${modeId}:${this.canPlay() ? 1 : 0}`;
    const hit = this.board.hit(this.hover.sx, this.hover.sy);
    if (hit && hit.members.length > 1) {
      const key = `stack:${hit.members.map((m) => m.u.id).join(',')}`;
      show(key, () => {
        clear(tip).append(
          h('div', { class: 'tip-name' }, hud.stack(hit.members.length)),
          ...hit.members.map((m) => h('div', { class: 'small' }, h('span', { style: { color: sideColor(m.u) } }, '● '), m.u.name)),
          h('div', { class: 'hint' }, hud.zoomIn),
        );
      });
      return;
    }
    const u = hit && hit.members.length === 1 ? hit.members[0].u : null;
    const blip = !u ? this.board.blipAt(this.hover) : null;
    if (blip) {
      const a = this.mode.kind === 'action' ? this.mode.a : null;
      const key = `blip:${blip.x},${blip.y},${blip.size},${blip.people}:${a?.id ?? ''}`;
      show(key, () => {
        clear(tip).append(
          h('div', { class: 'tip-name' }, hud.sensed(blip.people)),
          h('div', { class: 'small' }, hud.sensedWhere(formatMeters(blip.size))),
          h('div', { class: a?.kind === 'analyze' ? 'hint' : 'muted small' }, a?.kind === 'analyze' ? hud.sensedClick(a.label) : hud.sensedAnalyze),
        );
      });
      return;
    }
    const cx = Math.floor(this.hover.wx);
    const cy = Math.floor(this.hover.wy);
    const ground = !u && this.b.city.ground.length ? fieldsAt(this.b.city.ground, cx, cy) : [];
    if (ground.length) {
      const key = `fld:${cx},${cy}:${this.b.version}`;
      show(key, () => {
        clear(tip).append(
          ...ground.map((f) => h('div', null, h('div', { class: 'tip-name', style: { color: ELEMENT_INFO[f.element].color } }, FIELD_INFO[f.kind].name), h('div', { class: 'small' }, fieldTip(f, this.b.turn)))),
        );
      });
      return;
    }
    if (!u && (this.view.cam.mpp < 1 / 2 || this.view.plans())) {
      const plans = this.view.plans();
      const cellKey = `cell:${cx},${cy}:${plans ? 1 : 0}:${stateTag}`;
      if (this.tipKey === cellKey) {
        moveTip();
        return;
      }
      const cell = this.b.city.cell(cx, cy);
      const bd = cell.building;
      if (bd) {
        show(cellKey, () => {
          const dmg = this.b.city.damageOn(bd);
          const a = this.mode.kind === 'action' ? this.mode.a : null;
          const outside = onRing(bd, cx, cy);
          const known = knowsCell(this.b, 0, bd, cx, cy);
          const shown = outside || (known && plans) || cell.kind === 'rubble' ? cell.kind : 'floor';
          const { terrain } = strings;
          const wall = cell.partition ? hud.partitionWall : outside ? hud.outsideWall : hud.loadBearingWall;
          const state = shown === 'rubble' ? hud.rubble : shown === 'hole' ? hud.breach : shown === 'door' ? hud.doorway : shown === 'wall' ? wall : hud.interior;
          const what = shown === 'door' ? terrain.door : cell.partition ? terrain.partition : terrain.wall;
          const note =
            shown === 'door' ? hud.doorNote
            : shown !== 'wall' ? null
            : cell.partition ? hud.partitionNote
            : hud.wallNote;
          const scene = this.b.scene?.building === bd ? capital(this.b.scene.label) : null;
          clear(tip).append(
            ...[
              h('div', { class: 'tip-name' }, hud.building(scene, bd.house, bd.height, bd.kind)),
              h('div', { class: 'small' }, hud.buildingStats(state, formatNum(bd.wallHp), PARTITION_HP, DOOR_HP, formatNum(bd.structHp), dmg ? Math.min(100, Math.round((100 * dmg) / bd.structHp)) : null)),
              note ? h('div', { class: 'muted small' }, note) : null,
              !known && cell.kind !== 'rubble' && plans ? h('div', { class: 'muted small' }, hud.notSeenInside) : null,
              a && (a.kind === 'melee' || a.kind === 'ranged') && (shown === 'wall' || shown === 'door') ? h('div', { class: 'hint' }, hud.hitThis(what, a.label)) : null,
            ].filter((e): e is HTMLDivElement => e !== null),
          );
        });
        return;
      }
      const cover = this.b.city.cover(cx, cy);
      if (cover) {
        show(cellKey, () => {
          const name = strings.terrain.covers[cover];
          const standing = this.b.city.coverStanding(cx, cy);
          const left = COVER_HP[cover] - (this.b.city.hits.length ? this.b.city.damageAt(cx, cy) : 0);
          const a = this.mode.kind === 'action' ? this.mode.a : null;
          clear(tip).append(
            ...[
              h('div', { class: 'tip-name' }, standing ? capital(name) : hud.cleared(capital(name))),
              h('div', { class: 'small' }, standing ? hud.coverHp(formatNum(left), formatNum(COVER_HP[cover]), COVER_SLOW[cover] > 0) : hud.hidesNobody),
              standing ? h('div', { class: 'muted small' }, hud.shotsThrough) : null,
              standing && a && (a.kind === 'melee' || a.kind === 'ranged') ? h('div', { class: 'hint' }, hud.hitThis(name, a.label)) : null,
            ].filter((e): e is HTMLDivElement => e !== null),
          );
        });
        return;
      }
    }
    if (!u) {
      if (this.tipKey) {
        this.tipKey = '';
        tip.style.display = 'none';
      }
      return;
    }
    const unitKey = `u:${u.id}:${stateTag}`;
    show(unitKey, () => {
      const st = unitStats(u);
      const mine = u.team === 0;
      const lines: (HTMLElement | string)[] = [
        h('div', { class: 'tip-name' }, u.name, h('span', { class: `team t${u.team}${u.crew === 1 ? ' rival' : ''}` }, sideName(this.b, u))),
        h('div', { class: 'small' }, hud.hpAnd(formatNum(hpOf(u)), formatNum(st.maxHp), unitSummary(u))),
      ];
      if (u.kind === 'vehicle') {
        const k = vehicleKind(u);
        const inside = riders(this.b, u);
        lines.push(h('div', { class: 'muted small' }, hud.seatsTaken(speedNote(u), inside.length, k.seats)));
        if (wearNote(u)) lines.push(h('div', { class: 'small bad' }, wearNote(u)));
        if (mine || u.team === 2) lines.push(h('div', { class: 'small' }, inside.length ? hud.aboard(mine, strings.list(inside.map((r) => r.name))) : hud.empty));
        const sel = this.selected;
        if (sel && yours(sel) && sel !== u && this.mode.kind === 'move' && this.canPlay()) {
          if (this.canBoard(u)) lines.push(h('div', { class: 'hint' }, hud.getsIn(sel.name)));
          else if (sel.kind !== 'vehicle' && sel.aboard !== u.id) lines.push(h('div', { class: 'hint' }, boardError(this.b, sel, u) ?? hud.outOfTheirReach(sel.name)));
        }
        clear(tip).append(...lines);
        return;
      }
      const known = effectivePowers(u).filter((p) => mine || u.analyzed || u.known.has(p.id));
      if (u.kind === 'civilian') lines.push(h('div', { class: 'muted small' }, this.civilianNote(u)));
      else lines.push(h('div', { class: 'chips' }, known.map((p) => powerChip(p)), !mine && !u.analyzed ? h('span', { class: 'muted small' }, hud.threatShort(st.maxRating)) : null));
      const sel = this.selected;
      if (sel && u.team !== sel.team && yours(sel) && this.canPlay() && !sel.acted && this.mode.kind === 'move') {
        lines.push(h('div', { class: 'hint' }, this.previews.attackHint(sel, u)));
      }
      if (!mine) {
        const aw = sel && sel.team === 0 && sel.kind !== 'vehicle' && !sel.down ? awarenessOf(this.b, sel, u) : teamAwareness(this.b, 0, u);
        if (aw === 'heard') lines.push(h('div', { class: 'muted small' }, hud.heardOnly));
        else if (aw === 'none' && sel && sel.team === 0 && sel.kind !== 'vehicle') lines.push(h('div', { class: 'muted small' }, hud.outOfUnitSight(sel.name)));
      }
      if (this.b.located[0].has(u.id)) lines.push(h('div', { class: 'muted small' }, hud.pinned));
      if (sheltering(this.b, u)) lines.push(h('div', { class: 'muted small' }, hud.sheltering));
      for (const f of groundAt(this.b, u.x, u.y)) lines.push(h('div', { class: 'muted small' }, hud.inField(FIELD_INFO[f.kind].name)));
      clear(tip).append(...lines);
    });
  }

  private civilianNote(u: Unit): string {
    if (guarded(this.b, u)) return hud.hostage;
    return hud.fleeing;
  }
}

/** How shot up it is, if it is. */
function wearNote(u: Unit): string {
  return u.wear ? hud.worn(Math.round(running(u) * 100)) : '';
}

/** "Stopped", or "Doing 54 km/h, 14 m to stop". */
function speedNote(u: Unit): string {
  const s = speedOf(u);
  if (Math.abs(s) <= STOPPED) return hud.stopped;
  return hud.doing(kmh(s), s < 0, formatMeters(stoppingDistance(handling(u), s)));
}

function hpBar(frac: number, big = false): HTMLElement {
  const pct = Math.max(0, Math.min(1, frac)) * 100;
  const color = hpColor(frac);
  return h('span', { class: `hpbar${big ? ' big' : ''}` }, h('span', { style: { width: `${pct}%`, background: color } }));
}

function unitSummary(u: Unit): string {
  const kind = u.kind === 'vehicle' ? vehicleKind(u).noun : hud.kinds[u.kind];
  const states = [u.breaker ? hud.breakerState : '', u.changed ? hud.changedForm : '', u.mimic ? hud.mimicking(strings.classes[u.mimic.cls].name) : ''].filter(Boolean);
  return hud.summary(kind, states);
}
