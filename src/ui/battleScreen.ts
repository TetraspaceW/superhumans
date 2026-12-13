import { ELEMENT_INFO } from '../core/elements';
import { GRID_LEVELS, blastRange, formatMeters, formatNum, damageFor } from '../core/scale';
import { vehicleSpeed } from '../core/vehicles';
import { STOPPED, stoppingDistance } from '../battle/drive';
import { aiTurn, runUnit } from '../battle/ai';
import { FIELD_INFO, FIELD_OF, fieldsAt, type Field } from '../battle/fields';
import { flood, type PathResult } from '../battle/nav';
import {
  EXIT_STEP, SAFE_EXIT, actionsFor, airborne, approachAndAct, approachFor, beginTurn, blips, blurOf, board, boardError, boardingSpot, canBreakWalls, classSymbol,
  effectivePowers, endTurn, findStandable, getOut, groundAt, guarded, hpOf, moveBudget, moveProfile, moveUnit, primaryPower,
  driveOptions, handling, jumpOut, jumpRisk, kmh, knowsCell, riders, unknownRuns, routeTo, running, setAvoidWalls, speedOf, standError, theVehicle, turretSpotError, turretSpotNear, unitById, unitStats, vehicleKind, vehicleOf, visibleTo,
  layoutRange, wouldTopple,
} from '../battle/rules';
import type { Arrival, Blip, DriveRoute } from '../battle/rules';
import type { ActionDef, Battle, BattleEvent, Crater, P, Status, Target, Team, Unit } from '../battle/types';
import { easeInOut, type View } from '../render/camera';
import { DamageLayer } from '../render/damage';
import { beam, dust, flash, floatText, ring, trailPath } from '../render/effects';
import { FieldLayer, fieldTip, fieldsMove } from '../render/fields';
import { strokeClippedRect, type MapView, type PointerInfo, type Scene } from '../render/mapview';
import { CIVILIAN_FILL, RIVAL_COLOR, TEAM_COLORS, drawStack, drawToken, drawVehicle, onVehicle, type VehicleStyle } from '../render/tokens';
import { COVER_HP, COVER_NAME, PARTITION_HP, buildingsInRect, onRing, type Building } from '../world/city';
import { elementBadge, powerChip } from './cards';
import { clear, h, toast } from './dom';

interface Display {
  x: number;
  y: number;
  health: number;
  down: boolean;
  hidden: boolean;
  /** Whether the player could see this unit when the action began. */
  vis: boolean;
  /** Riding in a vehicle: drawn as part of it. */
  aboard: boolean;
  /** Which way a vehicle is pointing. */
  facing?: number;
}

type Mode = { kind: 'move' } | { kind: 'action'; a: ActionDef };

export interface BattleOutcome {
  winner: Team | null;
  retreated: boolean;
  battle: Battle;
}

interface Placed {
  u: Unit;
  sx: number;
  sy: number;
  r: number;
}

interface Cluster {
  sx: number;
  sy: number;
  members: Placed[];
}

interface PlacedVehicle {
  u: Unit;
  sx: number;
  sy: number;
  style: VehicleStyle;
}

const STATUS_NAMES: Record<Status['kind'], string> = {
  burn: 'Burning', mire: 'Mired', stun: 'Stunned', shield: 'Shield', suppress: 'Suppressed', empower: 'Empowered', exposed: 'Exposed',
};

const center = (p: P): P => ({ x: p.x + 0.5, y: p.y + 0.5 });
/** A unit's colour: its main power's element, or plain grey for a civilian. */
const unitColor = (u: Unit): string => (u.powers.length ? ELEMENT_INFO[primaryPower(u).element].color : CIVILIAN_FILL);
const TEAM_TINTS = ['rgba(77,163,255,0.16)', 'rgba(255,77,94,0.16)', 'rgba(242,211,107,0.12)'];
const SIDE_NAMES = ['yours', 'enemy', 'civilian'];
/** The colour of `u`'s side, or at a turf war of their crew. */
const sideColor = (u: Unit): string => (u.crew === 1 ? RIVAL_COLOR : TEAM_COLORS[u.team]);
/** Whose side `u` is on: at a turf war, the crew's name. */
const sideName = (b: Battle, u: Unit): string => (u.crew !== undefined && b.scene?.crews?.[u.crew]) || SIDE_NAMES[u.team];
const capital = (s: string): string => s[0].toUpperCase() + s.slice(1);
/**
 * Walkers who can move further than this get no reach image (flooding it would
 * be too slow), and their route previews wait for the pointer to settle.
 */
const LONG_MOVE = 160;
/** How long the pointer must rest on a spot before a long move's route preview is worked out. */
const PREVIEW_WAIT_MS = 80;

export class BattleScreen implements Scene {
  private b: Battle;
  private view: MapView;
  private onEnd: (o: BattleOutcome) => void;
  private hud: HTMLElement;
  private els!: {
    turn: HTMLElement; zoom: HTMLElement; squad: HTMLElement; panel: HTMLElement; log: HTMLElement;
    tip: HTMLElement; end: HTMLButtonElement; banner: HTMLElement;
  };
  private selected: Unit | null = null;
  private mode: Mode = { kind: 'move' };
  private previewAction: ActionDef | null = null;
  private hover: PointerInfo | null = null;
  private busy = false;
  private skipping = false;
  /** On a touchscreen, the spot tapped once to see what a tap would do there; tapping it again does it. */
  private armed: { wx: number; wy: number } | null = null;
  /** How many more times to say so. */
  private static tapHints = 3;
  private ended = false;
  private display: Map<string, Display> | null = null;
  private craterCount: number;
  private clusters: Cluster[] = [];
  private vehicles: PlacedVehicle[] = [];
  private craterBorn = new Map<Crater, number>();
  /** During playback, how many structural hits and fields the map shows so far. */
  private structShown = 0;
  private fieldsShown: number;
  /** When fresh fields started spreading. */
  private fieldBorn = new Map<Field, number>();
  private visCache = { v: -1, map: new Map<string, boolean>() };
  private blipCache: { v: number; list: Blip[] } = { v: -1, list: [] };
  private unmappedFill: CanvasPattern | null = null;
  private unseenCache = new Map<string, { n: number; runs: number[] }>();
  private moveCache: { key: string; dest: P; route: PathResult | null; err: string | null; facing?: number; speed?: number } | null = null;
  /** The spot a long move's preview is waiting to settle on, and since when. */
  private previewWait: { key: string; since: number } | null = null;
  private reachCache: { key: string; img: HTMLCanvasElement; x0: number; y0: number; w: number; h: number } | null = null;
  /** Where a drive could end up either way, whether to get there as slowly or as fast as it can. */
  private arrival: Arrival = 'slow';
  private hintCache: { key: string; text: string } | null = null;
  private boardCache: { key: string; ok: boolean } | null = null;
  private turretCache: { key: string; at: P; err: string | null } | null = null;
  private toppleCache: { key: string; n: number } | null = null;
  private damage = new DamageLayer();
  private ground = new FieldLayer();
  cinematic = true;
  /** Called whenever the HUD is redrawn: the battle has moved on, or the selection has changed. */
  onHud?: (b: Battle) => void;

  constructor(view: MapView, battle: Battle, onEnd: (o: BattleOutcome) => void) {
    this.view = view;
    this.b = battle;
    this.onEnd = onEnd;
    this.craterCount = battle.craters.length;
    this.fieldsShown = battle.city.fields.length;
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
    const pts = this.b.units.filter((u) => this.shown(u)).map((u) => center(u));
    // Show where the villains are at it, as well as where you're coming in from.
    const sc = this.b.scene;
    if (sc) pts.push(...(sc.building ? [{ x: sc.building.x0, y: sc.building.y0 }, { x: sc.building.x1, y: sc.building.y1 }] : [{ x: sc.x - 15, y: sc.y - 15 }, { x: sc.x + 16, y: sc.y + 16 }]));
    await this.view.flyTo(this.view.fitPoints(pts, 170, 1 / 30), { maxMs: 2600 });
    this.selectNext();
  }

  // ---------------------------------------------------------------- state helpers

  private canPlay(): boolean {
    return !this.busy && !this.ended && this.b.active === 0 && this.b.winner === null;
  }

  private disp(u: Unit): Display | undefined {
    if (this.display) return this.display.get(u.id);
    return { x: u.x, y: u.y, health: u.health, down: u.down, hidden: u.hidden, vis: true, aboard: !!u.aboard, facing: u.facing };
  }

  /** Can the player see this unit right now? Cached until the battle state changes. */
  private visible(u: Unit): boolean {
    if (this.visCache.v !== this.b.version) this.visCache = { v: this.b.version, map: new Map() };
    let v = this.visCache.map.get(u.id);
    if (v === undefined) {
      v = visibleTo(this.b, 0, u);
      this.visCache.map.set(u.id, v);
    }
    return v;
  }

  /** Roughly where your Thinkers sense people you can't see. During playback, where they were when it began. */
  private sensed(): Blip[] {
    if (this.blipCache.v !== this.b.version && !this.display) this.blipCache = { v: this.b.version, list: blips(this.b, 0) };
    return this.blipCache.list;
  }

  /** The sensed square under the pointer, if any. */
  private blipAt(p: PointerInfo): Blip | null {
    const cam = this.view.cam;
    for (const s of this.sensed()) {
      const r = Math.max(s.size / 2, 10 * cam.mpp);
      if (Math.abs(p.wx - (s.x + s.size / 2)) <= r && Math.abs(p.wy - (s.y + s.size / 2)) <= r) return s;
    }
    return null;
  }

  private shown(u: Unit): boolean {
    const d = this.disp(u);
    if (!d || d.down || d.aboard) return false;
    if (u.team === 0) return true;
    return (this.display ? d.vis : false) || this.visible(u);
  }

  private capture(): Map<string, Display> {
    const m = new Map<string, Display>();
    for (const u of this.b.units) {
      m.set(u.id, {
        x: u.x, y: u.y, health: u.health, down: u.down, hidden: u.hidden, vis: u.team === 0 || this.visible(u), aboard: !!u.aboard, facing: u.facing,
      });
    }
    this.structShown = this.b.city.hits.length;
    this.fieldsShown = this.b.city.fields.length;
    return m;
  }

  private tokenRadius(u: Unit): number {
    const body = u.changed ? 1.1 : u.kind === 'minion' ? 0.35 : 0.45;
    const r = Math.min(70, Math.max(u.kind === 'minion' || u.kind === 'turret' ? 10 : 14, body / this.view.cam.mpp));
    return r;
  }

  // ---------------------------------------------------------------- scene: drawing

  craters(): Crater[] {
    const list = this.display ? this.b.craters.slice(0, this.craterCount) : this.b.craters;
    if (!this.craterBorn.size) return list;
    const now = performance.now();
    const grow = 1100 / this.view.speed;
    return list.map((c) => {
      const born = this.craterBorn.get(c);
      if (born === undefined) return c;
      const t = (now - born) / grow;
      if (t >= 1) {
        this.craterBorn.delete(c);
        return c;
      }
      return { ...c, r: c.r * (1 - Math.pow(1 - t, 3)) };
    });
  }

  animating(): boolean {
    // New fields spread out, and new craters open up.
    return this.fieldBorn.size > 0 || this.craterBorn.size > 0;
  }

  pulsing(): boolean {
    return this.selected !== null || fieldsMove(this.b.city.ground);
  }

  groundMoves(): boolean {
    return this.fieldBorn.size > 0 || this.craterBorn.size > 0 || fieldsMove(this.b.city.ground);
  }

  onViewChange(): void {
    this.updateZoomBar();
    this.updateTip();
  }

  drawGround(ctx: CanvasRenderingContext2D, _v: MapView, now: number): void {
    this.drawStructures(ctx);
    const spread = 1300 / this.view.speed;
    this.ground.draw(ctx, this.view.cam, this.b.city, now, {
      upto: this.display ? this.fieldsShown : undefined,
      grow: (f) => {
        const born = this.fieldBorn.get(f);
        if (born === undefined) return 1;
        const t = (now - born) / spread;
        if (t >= 1) this.fieldBorn.delete(f);
        return t >= 1 ? 1 : 1 - Math.pow(1 - Math.max(0, t), 3);
      },
    });
  }

  drawWorld(ctx: CanvasRenderingContext2D, v: MapView, now: number): void {
    const cam = v.cam;
    this.drawScene(ctx);
    if (this.canPlay() && this.selected && this.selected.team === 0 && !this.selected.down) this.drawOverlays(ctx);

    // Where enemies were last seen, if they've slipped out of sight.
    for (const [id, s] of this.b.lastSeen[0]) {
      const u = unitById(this.b, id);
      if (!u || this.shown(u)) continue;
      drawToken(ctx, cam.sx(s.x + 0.5), cam.sy(s.y + 0.5), {
        r: 12, fill: '#555b66', ring: TEAM_COLORS[1], symbol: '?', alpha: 0.5, dashed: true, label: `${u.name} (last seen)`,
      });
    }
    for (const s of this.sensed()) this.drawBlip(ctx, s);

    this.drawVehicles(ctx, now);
    const placed: Placed[] = [];
    for (const u of this.b.units) {
      if (u.kind === 'vehicle' || !this.shown(u)) continue;
      const d = this.disp(u)!;
      placed.push({ u, sx: cam.sx(d.x + 0.5), sy: cam.sy(d.y + 0.5), r: this.tokenRadius(u) });
    }
    // Zoomed out, tint the macro cells that hold units so the grid reads as a board.
    const size = v.snapLevel().size;
    if (size > 1) {
      const tinted = new Set<string>();
      for (const { u } of placed) {
        const d = this.disp(u)!;
        const cx = Math.floor(d.x / size);
        const cy = Math.floor(d.y / size);
        const key = `${u.team}:${cx}:${cy}`;
        if (tinted.has(key)) continue;
        tinted.add(key);
        ctx.fillStyle = TEAM_TINTS[u.team];
        ctx.fillRect(cam.sx(cx * size), cam.sy(cy * size), size / cam.mpp, size / cam.mpp);
      }
    }
    // Merge tokens that overlap on screen into stacks: zoomed out, a squad is one marker.
    const clusters: Cluster[] = [];
    const order = (p: Placed) => (p.u === this.selected ? -1 : p.u.kind === 'hero' ? 0 : 1);
    placed.sort((a, b) => order(a) - order(b));
    for (const p of placed) {
      const c = clusters.find((c) => Math.hypot(c.sx - p.sx, c.sy - p.sy) < p.r + 12);
      if (c) c.members.push(p);
      else clusters.push({ sx: p.sx, sy: p.sy, members: [p] });
    }
    this.clusters = clusters;
    const zoomedIn = cam.mpp < 1 / 25;
    for (const c of [...clusters].reverse()) {
      if (c.members.length > 1) {
        const counts: [number, number, number] = [0, 0, 0];
        for (const m of c.members) counts[m.u.team]++;
        const sel = c.members.find((m) => m.u === this.selected);
        drawStack(ctx, c.sx, c.sy, counts, sel ? sel.u.name : undefined, now);
        continue;
      }
      const { u, sx, sy, r } = c.members[0];
      const d = this.disp(u)!;
      const flags = [hasS(u, 'stun') ? '⚡' : '', hasS(u, 'burn') ? '🔥' : '', hasS(u, 'suppress') ? '−' : '', hasS(u, 'empower') ? '+' : '', hasS(u, 'exposed') ? '◎' : ''].join('');
      drawToken(ctx, sx, sy, {
        r,
        fill: unitColor(u),
        ring: sideColor(u),
        symbol: classSymbol(u),
        square: u.kind === 'turret',
        dashed: d.hidden,
        alpha: d.hidden ? 0.6 : 1,
        selected: u === this.selected,
        hp: d.health,
        label: zoomedIn || u === this.selected || this.hoverUnit() === u ? u.name : undefined,
        badge: u.team === 0 && this.b.active === 0 && !u.acted ? '●' : undefined,
        dim: u.team === 0 && u.acted && u.moveLeft < 1,
        inside: !!this.b.city.inside(Math.round(d.x), Math.round(d.y)),
        now,
      });
      if (flags) {
        ctx.font = '12px system-ui';
        ctx.textAlign = 'center';
        ctx.fillText(flags, sx, sy - r - 9);
      }
    }
  }

  /** How a vehicle looks on screen at this zoom: its real size, the way it's facing. */
  private vehicleStyle(u: Unit, d: Display): VehicleStyle {
    const k = vehicleKind(u);
    const mpp = this.view.cam.mpp;
    return { shape: k.shape, len: k.length / mpp, wid: k.width / mpp, angle: d.facing ?? 0, ring: sideColor(u) };
  }

  /** Vehicles go under everyone's tokens: wrecks where they were wrecked, the rest with a badge for who's inside. */
  private drawVehicles(ctx: CanvasRenderingContext2D, now: number): void {
    const cam = this.view.cam;
    this.vehicles = [];
    const zoomedIn = cam.mpp < 1 / 25;
    for (const u of this.b.units) {
      if (u.kind !== 'vehicle') continue;
      const d = this.disp(u)!;
      const sx = cam.sx(d.x + 0.5);
      const sy = cam.sy(d.y + 0.5);
      const style = this.vehicleStyle(u, d);
      const m = 100 + Math.max(style.len, style.wid) / 2;
      if (sx < -m || sy < -m || sx > cam.w + m || sy > cam.h + m) continue;
      if (d.down) {
        if (!u.safe) drawVehicle(ctx, sx, sy, { ...style, wreck: true });
        continue;
      }
      if (!this.shown(u)) continue;
      const inside = this.b.units.filter((o) => o.aboard === u.id && !o.down && (u.team !== 1 || u.analyzed)).length;
      const full = {
        ...style, now, hp: d.health, selected: u === this.selected, riders: inside || undefined, lifted: airborne(u),
        label: zoomedIn || u === this.selected || this.hoverUnit() === u ? u.name : undefined,
        dim: u.team === 0 && (u.moveLeft < 1 || !inside),
      };
      drawVehicle(ctx, sx, sy, full);
      this.vehicles.push({ u, sx, sy, style: full });
    }
  }

  /** A square a Thinker senses people in: somewhere in there, but not where. Never smaller than a token. */
  private drawBlip(ctx: CanvasRenderingContext2D, s: Blip): void {
    const cam = this.view.cam;
    const cx = cam.sx(s.x + s.size / 2);
    const cy = cam.sy(s.y + s.size / 2);
    const half = Math.max(10, s.size / cam.mpp / 2);
    if (cx < -half || cy < -half || cx > cam.w + half || cy > cam.h + half) return;
    ctx.save();
    // Fainter the bigger it is on screen, so zoomed in it's a tint rather than a wash.
    ctx.fillStyle = `rgba(255,77,94,${half > 300 ? 0.04 : 0.1})`;
    ctx.fillRect(cx - half, cy - half, 2 * half, 2 * half);
    ctx.strokeStyle = 'rgba(255,140,150,0.75)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.strokeRect(cx - half, cy - half, 2 * half, 2 * half);
    ctx.setLineDash([]);
    ctx.font = `600 ${half >= 14 ? 14 : 12}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    const mark = s.people > 1 ? `?×${s.people}` : '?';
    // Its mark stays in view, in whatever part of the square is.
    const keep = (c: number, lo: number, hi: number, pad: number) => (half > pad ? Math.max(c - half + pad, Math.min(c + half - pad, Math.max(lo, Math.min(hi, c)))) : c);
    const mx = keep(cx, 30, cam.w - 30, 20);
    const my = keep(cy, 70, cam.h - 30, 12);
    ctx.strokeText(mark, mx, my);
    ctx.fillStyle = '#ffb0b8';
    ctx.fillText(mark, mx, my);
    ctx.restore();
  }

  /**
   * Close in, the map shows what's inside buildings, but only the rooms your side has seen into and the buildings
   * your Thinkers have mapped: the rest is bare floor inside the outer walls, with no telling where the rooms are.
   */
  private drawUnmapped(ctx: CanvasRenderingContext2D): void {
    const cam = this.view.cam;
    const upto = this.display ? this.structShown : this.b.city.hits.length;
    const unseen = new Path2D();
    for (const bd of buildingsInRect(cam.wx(0), cam.wy(0), cam.wx(cam.w), cam.wy(cam.h), this.b.city.seed)) {
      if (this.b.mapped[0].has(bd.id) || this.b.city.collapsed(bd, upto)) continue;
      const known = this.b.rooms[0].get(bd.id);
      if (!known) {
        unseen.rect(cam.sx(bd.x0 + 1), cam.sy(bd.y0 + 1), (bd.x1 - bd.x0 - 2) / cam.mpp, (bd.y1 - bd.y0 - 2) / cam.mpp);
        continue;
      }
      const runs = this.unseenRuns(bd, known);
      for (let i = 0; i < runs.length; i += 3) unseen.rect(cam.sx(runs[i]), cam.sy(runs[i + 1]), (runs[i + 2] - runs[i]) / cam.mpp, 1 / cam.mpp);
    }
    ctx.fillStyle = (this.unmappedFill ??= unmappedPattern(ctx));
    ctx.fill(unseen);
  }

  /** The stretches of `bd`'s inside your side hasn't seen (see unknownRuns), worked out again as it sees more. */
  private unseenRuns(bd: Building, known: Set<number>): number[] {
    const c = this.unseenCache.get(bd.id);
    if (c && c.n === known.size) return c.runs;
    const runs = unknownRuns(this.b, 0, bd);
    this.unseenCache.set(bd.id, { n: known.size, runs });
    return runs;
  }

  private square(ctx: CanvasRenderingContext2D, p: P, R: number, fill: string, stroke: string, dashed = false, label?: string): void {
    const cam = this.view.cam;
    const x0 = cam.sx(p.x - R);
    const y0 = cam.sy(p.y - R);
    const x1 = cam.sx(p.x + R + 1);
    const y1 = cam.sy(p.y + R + 1);
    const fx0 = Math.max(0, x0);
    const fy0 = Math.max(0, y0);
    const fx1 = Math.min(cam.w, x1);
    const fy1 = Math.min(cam.h, y1);
    if (fx1 > fx0 && fy1 > fy0) {
      ctx.fillStyle = fill;
      ctx.fillRect(fx0, fy0, fx1 - fx0, fy1 - fy0);
    }
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 2;
    strokeClippedRect(ctx, x0, y0, x1, y1, cam.w, cam.h, dashed ? [8, 6] : undefined);
    if (label && x0 > -50 && y0 > -50 && x0 < cam.w + 50 && y0 < cam.h + 50) {
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillStyle = stroke;
      ctx.fillText(label, Math.max(6, x0 + 4), Math.max(16, y0 - 4));
    }
  }

  /** Where the villains were caught in the act: the building they're in, or the spot in the open. */
  private drawScene(ctx: CanvasRenderingContext2D): void {
    const sc = this.b.scene;
    if (!sc) return;
    const cam = this.view.cam;
    const bd = sc.building && !this.b.city.collapsed(sc.building) ? sc.building : null;
    const [x0, y0, x1, y1] = bd
      ? [cam.sx(bd.x0) - 3, cam.sy(bd.y0) - 3, cam.sx(bd.x1) + 3, cam.sy(bd.y1) + 3]
      : [cam.sx(sc.x - 15), cam.sy(sc.y - 15), cam.sx(sc.x + 16), cam.sy(sc.y + 16)];
    ctx.save();
    ctx.strokeStyle = 'rgba(255,110,120,0.85)';
    ctx.lineWidth = 2;
    if (bd) {
      strokeClippedRect(ctx, x0, y0, x1, y1, cam.w, cam.h, [7, 5]);
    } else {
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.arc((x0 + x1) / 2, (y0 + y1) / 2, Math.max(10, (x1 - x0) / 2), 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    if (x1 > 0 && y1 > 0 && x0 < cam.w && y0 < cam.h) {
      const label = capital(sc.label);
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      const lx = Math.max(6, Math.min(x0, (x0 + x1) / 2 - 30));
      const ly = Math.max(16, y0 - 4);
      ctx.strokeText(label, lx, ly);
      ctx.fillStyle = '#ffb0b8';
      ctx.fillText(label, lx, ly);
    }
    ctx.restore();
  }

  /** Damaged buildings, as of how far playback has got, and the floor plans nobody has mapped. */
  private drawStructures(ctx: CanvasRenderingContext2D): void {
    this.damage.draw(ctx, this.view.cam, this.b.city, this.display ? this.structShown : this.b.city.hits.length, this.view.plans());
    if (this.view.plans()) this.drawUnmapped(ctx);
  }

  /** Where a walker can get to this turn, as an image (null for flyers and long moves: the square says it all). */
  private reachImage(u: Unit): { img: HTMLCanvasElement; x0: number; y0: number; w: number; h: number } | null {
    const budget = moveBudget(this.b, u);
    if (budget < 1) return null;
    if (u.kind === 'vehicle') return this.driveImage(u);
    const prof = moveProfile(u);
    if (prof.fly || budget > LONG_MOVE) return null;
    const key = `${u.id}:${this.b.version}:${budget}`;
    if (this.reachCache?.key !== key) {
      const f = flood(this.b.city, prof, u, budget);
      const c = document.createElement('canvas');
      c.width = c.height = f.size;
      const g = c.getContext('2d')!;
      const img = g.createImageData(f.size, f.size);
      // Reachable cells get a light tint; cells in range but cut off by walls or water are shaded. Inside buildings,
      // neither where nobody has seen: that would draw the walls.
      const city = this.b.city;
      for (let i = 0; i < f.cost.length; i++) {
        const x = f.x0 + (i % f.size);
        const y = f.y0 + Math.floor(i / f.size);
        const code = city.layout(x, y);
        if (code && !knowsCell(this.b, 0, city.layoutBuilding(code), x, y)) continue;
        const ok = f.cost[i] >= 0;
        img.data[i * 4] = ok ? 77 : 8;
        img.data[i * 4 + 1] = ok ? 163 : 10;
        img.data[i * 4 + 2] = ok ? 255 : 16;
        img.data[i * 4 + 3] = ok ? 34 : 96;
      }
      g.putImageData(img, 0, 0);
      this.reachCache = { key, img: c, x0: f.x0, y0: f.y0, w: f.size, h: f.size };
    }
    return this.reachCache;
  }

  /**
   * Everywhere a vehicle could be when the round is over, worked out from how it's going now: bright where it can
   * come to a stop, fainter where it can only be passing through.
   */
  private driveImage(u: Unit): { img: HTMLCanvasElement; x0: number; y0: number; w: number; h: number } | null {
    const key = `drive:${u.id}:${this.b.version}`;
    if (this.reachCache?.key !== key) {
      const { ends } = driveOptions(this.b, u);
      if (!ends.length) return null;
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const e of ends) {
        const r = Math.ceil(e.slack) - 1;
        x0 = Math.min(x0, e.x - r);
        y0 = Math.min(y0, e.y - r);
        x1 = Math.max(x1, e.x + r);
        y1 = Math.max(y1, e.y + r);
      }
      // A metre a pixel, or coarser for a jet's kilometre.
      const res = Math.max(1, Math.ceil(Math.max(x1 - x0 + 1, y1 - y0 + 1) / 700));
      const w = Math.ceil((x1 - x0 + 1) / res);
      const h = Math.ceil((y1 - y0 + 1) / res);
      const mark = new Uint8Array(w * h);
      for (const e of ends) {
        const r = Math.ceil(e.slack) - 1;
        const level = Math.abs(e.v) <= STOPPED ? 2 : 1;
        const i0 = Math.floor((e.x - r - x0) / res);
        const i1 = Math.floor((e.x + r - x0) / res);
        const j0 = Math.floor((e.y - r - y0) / res);
        const j1 = Math.floor((e.y + r - y0) / res);
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) if (mark[j * w + i] < level) mark[j * w + i] = level;
      }
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d')!;
      const img = g.createImageData(w, h);
      for (let i = 0; i < mark.length; i++) {
        if (!mark[i]) continue;
        const stop = mark[i] === 2;
        img.data[i * 4] = stop ? 120 : 77;
        img.data[i * 4 + 1] = stop ? 230 : 163;
        img.data[i * 4 + 2] = stop ? 160 : 255;
        img.data[i * 4 + 3] = stop ? 110 : 75;
      }
      g.putImageData(img, 0, 0);
      this.reachCache = { key, img: c, x0, y0, w: w * res, h: h * res };
    }
    return this.reachCache;
  }

  private drawOverlays(ctx: CanvasRenderingContext2D): void {
    const u = this.selected!;
    const cam = this.view.cam;
    const a = this.mode.kind === 'action' ? this.mode.a : this.previewAction;
    const budget = moveBudget(this.b, u);
    const empty = u.kind === 'vehicle' && !riders(this.b, u).length;
    if (!a) {
      if (budget >= 1 && !empty) {
        const reach = this.reachImage(u);
        const wallNote = canBreakWalls(u) ? (u.avoidWalls ? ' · going around walls (B)' : ' · smashing walls (B)') : '';
        const verb = u.kind === 'vehicle' ? (vehicleKind(u).air ? 'fly' : 'drive') : u.aboard && u.moveLeft < 1 ? 'get out' : 'move';
        // A rider's square reaches from the middle of the vehicle, but getting to its edge is free.
        const far = u.aboard ? Math.max(u.moveLeft, EXIT_STEP) : budget;
        const going = Math.abs(speedOf(u)) > STOPPED ? `doing ${kmh(speedOf(u))}` : 'stopped';
        const note = u.kind === 'vehicle' ? ` · ${going} · bright: it can stop there` : moveProfile(u).fly ? ' · flies over buildings' : wallNote;
        if (reach) {
          ctx.imageSmoothingEnabled = false;
          ctx.drawImage(reach.img, cam.sx(reach.x0), cam.sy(reach.y0), reach.w / cam.mpp, reach.h / cam.mpp);
          ctx.imageSmoothingEnabled = true;
          const why = u.kind === 'vehicle' ? note : verb === 'get out' ? '' : wallNote || ' · walls in the way';
          this.square(ctx, u, Math.floor(budget), 'rgba(0,0,0,0)', 'rgba(130,195,255,0.4)', true, u.kind === 'vehicle' ? `${verb}${why}` : `${verb} ${formatMeters(far)}${why}`);
        } else {
          this.square(ctx, u, Math.floor(budget), 'rgba(77,163,255,0.07)', 'rgba(130,195,255,0.85)', false, `${verb} ${formatMeters(far)}${note}`);
        }
      }
    } else if (a.target !== 'self') {
      if (budget >= 1) this.square(ctx, u, Math.floor(budget) + a.range, 'rgba(255,90,90,0.025)', 'rgba(255,150,150,0.4)', true, `reach (move + ${a.label})`);
      this.square(ctx, u, a.range, 'rgba(255,90,90,0.08)', 'rgba(255,130,130,0.9)', false, `${a.label} · ${formatMeters(a.range)}${a.kind === 'ranged' ? ' · needs a line of fire' : ''}`);
    }
    if (!this.hover || this.hoverUnit()) return;
    if (!a) {
      const m = this.moveInfo(this.hover, true);
      if (!m) return;
      const ok = !m.err;
      const size = this.view.snapLevel().size;
      const cx = Math.floor(this.hover.wx / size) * size;
      const cy = Math.floor(this.hover.wy / size) * size;
      ctx.fillStyle = ok ? 'rgba(130,195,255,0.18)' : 'rgba(255,90,90,0.15)';
      ctx.fillRect(cam.sx(cx), cam.sy(cy), size / cam.mpp, size / cam.mpp);
      const to = center(m.dest);
      // Where the vehicle would end up, all of it.
      if (u.kind === 'vehicle' && m.facing !== undefined) {
        drawVehicle(ctx, cam.sx(to.x), cam.sy(to.y), { ...this.vehicleStyle(u, { ...this.disp(u)!, facing: m.facing }), alpha: 0.5 });
      }
      const pts = m.route ? m.route.path.map(center) : [center(u), to];
      ctx.strokeStyle = ok ? 'rgba(200,230,255,0.9)' : 'rgba(255,120,120,0.9)';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      pts.forEach((q, i) => (i ? ctx.lineTo(cam.sx(q.x), cam.sy(q.y)) : ctx.moveTo(cam.sx(q.x), cam.sy(q.y))));
      ctx.stroke();
      ctx.setLineDash([]);
      if (m.route?.breaks.length) {
        const px = 1 / cam.mpp;
        ctx.fillStyle = 'rgba(255,165,60,0.45)';
        ctx.strokeStyle = 'rgba(255,190,90,0.95)';
        ctx.lineWidth = 1.5;
        for (const br of m.route.breaks) {
          if (px >= 4) {
            const bx = cam.sx(br.x);
            const by = cam.sy(br.y);
            ctx.fillRect(bx, by, px, px);
            ctx.strokeRect(bx, by, px, px);
          } else {
            ctx.beginPath();
            ctx.arc(cam.sx(br.x + 0.5), cam.sy(br.y + 0.5), 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.beginPath();
      ctx.arc(cam.sx(to.x), cam.sy(to.y), 5, 0, Math.PI * 2);
      ctx.fillStyle = ok ? '#cfe6ff' : '#ff8080';
      ctx.fill();
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const breaks = m.route?.breaks.length ?? 0;
      const arrive = m.speed === undefined ? '' : Math.abs(m.speed) <= STOPPED ? ' · stops there' : ` · still doing ${kmh(m.speed)}`;
      const text = m.route ? `${formatMeters(m.route.cost)}${breaks ? ` · smash ${breaks} wall${breaks === 1 ? '' : 's'}` : ''}${arrive}` : m.err ?? '…';
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.8)';
      ctx.strokeText(text, cam.sx(to.x) + 10, cam.sy(to.y));
      ctx.fillText(text, cam.sx(to.x) + 10, cam.sy(to.y));
    } else if (a.kind === 'aoe') {
      const p = this.view.snap(this.hover.wx, this.hover.wy);
      const R = a.radius ?? 1;
      const leaves = a.element ? ` · leaves ${FIELD_INFO[FIELD_OF[a.element]].name.toLowerCase()}` : '';
      const caught = this.b.units.filter((o) => {
        if (o.kind !== 'civilian' || Math.max(Math.abs(o.x - p.x), Math.abs(o.y - p.y)) > R) return false;
        const v = vehicleOf(this.b, o);
        return v ? !o.down && this.shown(v) : this.shown(o);
      }).length;
      const key = `${u.id}:${a.label}:${p.x},${p.y}:${this.b.version}`;
      if (this.toppleCache?.key !== key) this.toppleCache = { key, n: wouldTopple(this.b, u, a, p) };
      const fall = this.toppleCache.n;
      const warn = `${caught ? ` · ${caught} civilian${caught === 1 ? '' : 's'} in the blast!` : ''}${fall ? ` · brings down ${fall} building${fall === 1 ? '' : 's'}!` : ''}`;
      this.square(ctx, p, R, 'rgba(255,170,60,0.12)', 'rgba(255,190,90,0.9)', false, `blast zone ${formatMeters(2 * R + 1)}${leaves}${warn}`);
    } else if (a.kind === 'analyze') {
      const p = this.analyzeSpot(this.hover);
      const R = a.radius ?? 1;
      const L = Math.floor(layoutRange(u));
      const near = Math.max(Math.abs(p.x - u.x), Math.abs(p.y - u.y)) <= a.range + moveBudget(this.b, u);
      if (L > R) this.square(ctx, p, L, 'rgba(255,215,106,0.04)', 'rgba(255,215,106,0.45)', true);
      this.square(
        ctx, p, R, near ? 'rgba(255,215,106,0.1)' : 'rgba(255,90,90,0.12)', near ? 'rgba(255,215,106,0.9)' : 'rgba(255,120,120,0.9)', false,
        near ? `pins down anyone within ${formatMeters(R)} · maps buildings within ${formatMeters(L)}` : 'out of reach this turn',
      );
      if (L <= R) this.square(ctx, p, L, 'rgba(0,0,0,0)', 'rgba(255,215,106,0.45)', true);
    } else if (a.kind === 'turret') {
      const m = this.turretInfo(a, this.hover);
      const ok = !m.err;
      const color = ok ? 'rgba(140,240,170,0.95)' : 'rgba(255,120,120,0.9)';
      this.square(ctx, m.at, 0, ok ? 'rgba(120,230,160,0.25)' : 'rgba(255,90,90,0.2)', color, false, ok ? `turret here · fires ${formatMeters(blastRange(Math.max(1, a.rating - 1)))}` : m.err!);
      const c = center(m.at);
      ctx.beginPath();
      ctx.arc(cam.sx(c.x), cam.sy(c.y), 5, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
    }
  }

  /** Where clicking here would Analyze: the middle of a sensed square, or else the spot under the pointer. */
  private analyzeSpot(p: PointerInfo): P {
    const s = this.blipAt(p);
    return s ? { x: s.x + Math.floor(s.size / 2), y: s.y + Math.floor(s.size / 2) } : { x: Math.floor(p.wx), y: Math.floor(p.wy) };
  }

  /**
   * Where clicking here would have the selected unit set its turret down, or
   * why it can't. Zoomed out, any free spot in the picked grid cell will do.
   */
  private turretInfo(a: ActionDef, p: PointerInfo): { at: P; err: string | null } {
    const u = this.selected!;
    const s = this.view.snap(p.wx, p.wy);
    const key = `${u.id}:${a.id}:${s.x},${s.y}:${this.b.version}`;
    if (this.turretCache?.key === key) return this.turretCache;
    const half = Math.min(8, Math.floor(this.view.snapLevel().size / 2));
    const at = (half && turretSpotNear(this.b, u, a.power!, s.x, s.y, half)) || s;
    this.turretCache = { key, at, err: turretSpotError(this.b, u, a.power!, at.x, at.y) };
    return this.turretCache;
  }

  /**
   * Where clicking here would send the selected unit, and by what route. A
   * `preview` for a walker with a long move waits until the pointer has rested
   * on the spot before searching (no route and no error till then), as long
   * searches would make sweeping the pointer across the map stutter.
   */
  private moveInfo(p: PointerInfo, preview = false): { dest: P; route: PathResult | null; err: string | null; facing?: number; speed?: number } | null {
    const u = this.selected;
    if (!u || moveBudget(this.b, u) < 1) return null;
    const R = Math.floor(moveBudget(this.b, u));
    const s = this.view.snap(p.wx, p.wy);
    const dest = { x: Math.max(u.x - R, Math.min(u.x + R, s.x)), y: Math.max(u.y - R, Math.min(u.y + R, s.y)) };
    if (dest.x === u.x && dest.y === u.y) return null;
    const key = `${u.id}:${dest.x},${dest.y}:${this.b.version}:${u.moveLeft}:${this.arrival}`;
    if (this.moveCache?.key === key) return this.moveCache;
    if (u.kind === 'vehicle') {
      // Only as far, and as sharply, as how it's going now allows; and it ends up going however fast it does.
      const drive = riders(this.b, u).length ? (routeTo(this.b, u, dest, this.arrival) as DriveRoute | null) : null;
      const err = drive ? null : riders(this.b, u).length ? "Can't get there this round" : 'Nobody aboard to drive it';
      this.moveCache = { key, dest: drive?.at ?? dest, route: drive, err, facing: drive?.end.h, speed: drive?.end.v };
      return this.moveCache;
    }
    let err = standError(this.b, u, dest.x, dest.y);
    if (!err && preview && u.moveLeft > LONG_MOVE && !moveProfile(u).fly) {
      const now = performance.now();
      if (this.previewWait?.key !== key) {
        this.previewWait = { key, since: now };
        setTimeout(() => this.view.requestRender(false), PREVIEW_WAIT_MS);
      }
      if (now - this.previewWait.since < PREVIEW_WAIT_MS) return { dest, route: null, err: null };
    }
    let route: PathResult | null = null;
    if (!err) {
      route = routeTo(this.b, u, dest);
      if (!route) err = u.avoidWalls && canBreakWalls(u) ? 'No route around walls (press B to smash)' : 'No route this turn';
    }
    this.moveCache = { key, dest, route, err };
    return this.moveCache;
  }

  // ---------------------------------------------------------------- scene: input

  private hitTest(sx: number, sy: number): Cluster | null {
    for (const c of this.clusters) {
      const r = c.members.length > 1 ? 18 : c.members[0].r + 3;
      if (Math.hypot(c.sx - sx, c.sy - sy) <= r) return c;
    }
    // Vehicles are under everyone else.
    for (const v of [...this.vehicles].reverse()) {
      if (onVehicle(sx, sy, v.sx, v.sy, v.style)) return { sx: v.sx, sy: v.sy, members: [{ u: v.u, sx: v.sx, sy: v.sy, r: Math.max(12, v.style.len / 2) }] };
    }
    return null;
  }

  /** Can the selected unit get into `v` this turn? Cached until the battle changes. */
  private canBoard(v: Unit): boolean {
    const u = this.selected;
    if (!u || u.team !== 0 || u.kind === 'vehicle' || !this.canPlay() || boardError(this.b, u, v)) return false;
    const key = `${u.id}:${v.id}:${this.b.version}:${u.moveLeft}`;
    if (this.boardCache?.key !== key) this.boardCache = { key, ok: !!boardingSpot(this.b, u, v) };
    return this.boardCache.ok;
  }

  private hoverUnit(): Unit | null {
    if (!this.hover) return null;
    const c = this.hitTest(this.hover.sx, this.hover.sy);
    return c && c.members.length === 1 ? c.members[0].u : null;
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
      this.skip();
      return;
    }
    if (this.ended) return;
    const hit = this.hitTest(p.sx, p.sy);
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
        const m = this.turretInfo(a, p);
        if (m.err) toast(m.err, 'warn');
        else void this.tryAction(a, m.at);
      } else if (a.kind === 'analyze' && (!target || target.team === 0 || target.kind === 'vehicle')) {
        void this.tryAction(a, this.analyzeSpot(p));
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
      const m = this.moveInfo(p);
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
      toast(`${target.name} is out of reach this turn${this.sheltering(target) ? ' (sheltering in a building: no line of fire)' : ''}`, 'warn');
      return;
    }
    const best = options.reduce((x, y) => (damageFor(y.rating) * (y.mult ?? 1) > damageFor(x.rating) * (x.mult ?? 1) ? y : x));
    void this.tryAction(best, { unit: target });
  }

  /** Is `u` inside a building? Not an aircraft in the air over one. */
  private sheltering(u: Unit): boolean {
    return !airborne(u) && !!this.b.city.inside(u.x, u.y);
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
      if (this.busy) this.skip();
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
    const pts = this.b.units.filter((u) => this.shown(u)).map((u) => center(u));
    if (pts.length) await this.view.flyTo(this.view.fitPoints(pts, 140, 1 / 30), { maxMs: 1400 });
  }

  private skip(): void {
    this.skipping = true;
    this.view.finishFlight();
  }

  /** Run a rules mutation, then animate its events. */
  private async run(fn: () => BattleEvent[] | undefined): Promise<void> {
    const snap = this.capture();
    const events = fn() ?? [];
    await this.play(events, snap);
  }

  private async perform(fn: () => BattleEvent[]): Promise<void> {
    if (!this.canPlay()) return;
    this.busy = true;
    this.updateTip();
    this.renderHud();
    try {
      await this.run(fn);
    } catch (err) {
      toast((err as Error).message, 'warn');
    }
    this.busy = false;
    this.renderHud();
    this.checkEnd();
  }

  async endTurn(): Promise<void> {
    if (!this.canPlay()) return;
    this.mode = { kind: 'move' };
    this.previewAction = null;
    this.busy = true;
    this.updateTip();
    this.renderHud();
    this.banner('Enemy turn');
    await this.run(() => endTurn(this.b));
    const gen = aiTurn(this.b, 1);
    while (this.b.winner === null) {
      const snap = this.capture();
      const step = gen.next();
      if (step.done) break;
      await this.play(step.value, snap);
    }
    if (this.b.winner === null) {
      await this.run(() => beginTurn(this.b, 0));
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

  // ---------------------------------------------------------------- playback

  private cine(): boolean {
    return this.cinematic && !this.skipping;
  }

  private wait(ms: number): Promise<void> {
    if (this.skipping) return Promise.resolve();
    return new Promise((r) => setTimeout(r, ms / this.view.speed));
  }

  private tween(ms: number, f: (t: number) => void): Promise<void> {
    if (this.skipping) {
      f(1);
      return Promise.resolve();
    }
    const dur = ms / this.view.speed;
    return new Promise((res) => {
      const t0 = performance.now();
      const step = (now: number) => {
        const t = Math.max(0, Math.min(1, (now - t0) / dur));
        f(this.skipping ? 1 : easeInOut(t));
        this.view.requestRender();
        if (t < 1 && !this.skipping) requestAnimationFrame(step);
        else res();
      };
      requestAnimationFrame(step);
    });
  }

  /** Move the camera so all points are in a comfortable frame, if they aren't already. */
  private async frame(points: P[], minMpp: number): Promise<void> {
    if (!this.cine()) return;
    const cam = this.view.cam;
    const want: View = this.view.fitPoints(points, 150, minMpp);
    const allIn = points.every((p) => {
      const x = cam.sx(p.x);
      const y = cam.sy(p.y);
      return x > 70 && y > 70 && x < cam.w - 70 && y < cam.h - 70;
    });
    if (allIn && cam.mpp <= want.mpp * 4) return;
    await this.view.flyTo(want, { maxMs: 1700 });
  }

  /** Hide log lines about enemies the player can't see; anonymise unseen attackers. */
  private redact(text: string, ids: string[], snap: Map<string, Display>): string | null {
    if (!ids.length) return text;
    const units = ids.map((id) => unitById(this.b, id)).filter((u): u is Unit => !!u);
    const visible = units.map((u) => this.seen(u, snap.get(u.id)));
    if (!visible.some(Boolean)) return null;
    if (!visible[0] && units[0]) return text.replace(units[0].name, 'Something unseen');
    return text;
  }

  private seen(u: Unit, d: Display | undefined): boolean {
    return u.team === 0 || !!d?.vis || visibleTo(this.b, 0, u);
  }

  private async play(events: BattleEvent[], snap: Map<string, Display>): Promise<void> {
    this.display = snap;
    const cam = this.view.cam;
    let rating = 3;
    for (const e of events) {
      switch (e.t) {
        case 'log': {
          const text = this.redact(e.text, e.ids ?? [], snap);
          if (text) this.appendLog(text);
          break;
        }
        case 'board': {
          const d = snap.get(e.id);
          const v = unitById(this.b, e.vehicleId);
          if (!d || !v) break;
          d.aboard = true;
          if (this.seen(v, snap.get(v.id))) this.view.addEffect(floatText(center(v), 'In', '#cfe6ff', 13, 900, 20));
          break;
        }
        case 'move':
        case 'knockback':
        case 'alight': {
          const u = unitById(this.b, e.id);
          const d = snap.get(e.id);
          if (!u || !d) break;
          if (e.t === 'alight') {
            d.aboard = false;
            d.x = e.from.x;
            d.y = e.from.y;
          }
          const facing = e.t === 'knockback' ? e.facing : undefined;
          if (!this.seen(u, d)) {
            d.x = e.to.x;
            d.y = e.to.y;
            if (facing !== undefined) d.facing = facing;
            break;
          }
          // A vehicle knocked off its line swings round the short way while it's flung.
          const turnFrom = d.facing ?? 0;
          const turnBy = facing === undefined ? 0 : Math.atan2(Math.sin(facing - turnFrom), Math.cos(facing - turnFrom));
          const pts = e.t !== 'knockback' && e.path ? e.path : [e.from, e.to];
          const wpts = pts.map(center);
          await this.frame(wpts, e.t === 'knockback' ? 1 / 8 : 1 / 25);
          const lens = pts.slice(1).map((q, i) => Math.hypot(q.x - pts[i].x, q.y - pts[i].y));
          const total = lens.reduce((x, y) => x + y, 0) || 1;
          this.view.addEffect(trailPath(wpts, e.t === 'knockback' ? '#a6e88a' : sideColor(u)));
          await this.tween(Math.min(1100, 260 + (total / cam.mpp) * 0.9) * (e.t === 'knockback' ? 0.6 : 1), (t) => {
            if (turnBy) d.facing = turnFrom + turnBy * t;
            let along = t * total;
            for (let i = 0; i < lens.length; i++) {
              if (along <= lens[i] || i === lens.length - 1) {
                const k = lens[i] ? Math.min(1, along / lens[i]) : 1;
                d.x = pts[i].x + (pts[i + 1].x - pts[i].x) * k;
                d.y = pts[i].y + (pts[i + 1].y - pts[i].y) * k;
                // Vehicles turn to follow the road.
                if (u.kind === 'vehicle' && e.t === 'move' && lens[i]) d.facing = Math.atan2(pts[i + 1].y - pts[i].y, pts[i + 1].x - pts[i].x);
                return;
              }
              along -= lens[i];
            }
          });
          if (e.t === 'knockback') this.view.shake(8);
          break;
        }
        case 'attack': {
          rating = e.rating;
          const u = unitById(this.b, e.id);
          const tgt = e.targetId ? unitById(this.b, e.targetId) : undefined;
          if (!u) break;
          if (!this.seen(u, snap.get(u.id)) && !(tgt && tgt.team === 0)) break;
          const from = center(e.from);
          const at = center(e.at);
          const color = e.element ? ELEMENT_INFO[e.element].color : '#ffffff';
          const self = e.kind === 'summon' || e.kind === 'turret' || e.kind === 'vanish' || e.kind === 'breaker' || e.kind === 'changer';
          if (this.cine()) {
            if (e.kind === 'melee') {
              // The money shot: whatever the scale of the approach, the hit lands at arm's reach.
              await this.view.flyTo({ x: (from.x + at.x) / 2, y: (from.y + at.y) / 2, mpp: 1 / 56 }, { maxMs: 2200 });
            } else if (e.kind === 'aoe' || e.kind === 'analyze') {
              const R = (e.radius ?? 1) * 1.3;
              await this.frame([{ x: at.x - R, y: at.y - R }, { x: at.x + R, y: at.y + R }, from], 1 / 20);
            } else if (self) {
              await this.frame([{ x: from.x - 6, y: from.y - 6 }, { x: from.x + 6, y: from.y + 6 }], 1 / 25);
            } else {
              await this.frame([from, at], 1 / 25);
            }
          }
          this.view.addEffect(floatText(from, e.label, color, 13, 1000, 14));
          const d = snap.get(u.id);
          switch (e.kind) {
            case 'melee':
              if (d) {
                const ox = d.x;
                const oy = d.y;
                await this.tween(140, (t) => {
                  const k = Math.sin(t * Math.PI) * 0.45;
                  d.x = ox + (e.at.x - ox) * k;
                  d.y = oy + (e.at.y - oy) * k;
                });
              }
              this.view.addEffect(flash(at, color, 40 + e.rating * 8));
              break;
            case 'ranged':
              this.view.addEffect(beam(from, at, color, 2 + e.rating * 0.6));
              await this.wait(160);
              this.view.addEffect(flash(at, color, 30 + e.rating * 6));
              break;
            case 'aoe':
              this.view.addEffect(ring(at, (e.radius ?? 1) * 1.41, color, 1000));
              this.view.addEffect(flash(at, color, 90));
              break;
            case 'analyze':
              this.view.addEffect(beam(from, at, color, 1.5, 700));
              this.view.addEffect(ring(at, (e.radius ?? 1) * 1.41, color, 1000));
              break;
            case 'suppress':
            case 'empower':
            case 'mimic':
              this.view.addEffect(beam(from, at, color, 1.5, 700));
              this.view.addEffect(ring(at, 2, color, 800));
              break;
            default:
              this.view.addEffect(ring(from, 3, color, 800));
              this.view.addEffect(flash(from, color, 50));
          }
          await this.wait(220);
          break;
        }
        case 'damage': {
          const u = unitById(this.b, e.id);
          const d = snap.get(e.id);
          if (!u || !d) break;
          d.health = e.health;
          if (!this.seen(u, d)) break;
          const p = center(d);
          if (e.dodged) {
            this.view.addEffect(floatText(p, u.kind === 'vehicle' ? 'MISS' : 'DODGE', '#cfe3ff', 16));
          } else {
            const tag = `${e.ambush ? 'AMBUSH ' : ''}${e.crit ? 'CRIT ' : ''}`;
            this.view.addEffect(floatText(p, `${tag}${formatNum(e.amount)}`, e.crit || e.ambush ? '#ffd54a' : '#ff6b6b', e.crit ? 24 : 19));
            if (e.absorbed) this.view.addEffect(floatText(p, `shield −${formatNum(e.absorbed)}`, '#b0c4ff', 13, 1300, 24));
            if (e.cover) this.view.addEffect(floatText(p, `cover −${formatNum(e.cover)}`, '#a6d98c', 13, 1300, e.absorbed ? 40 : 24));
            this.view.shake(Math.max(0, Math.min(16, (rating - 3) * 2.2)));
          }
          await this.wait(150);
          break;
        }
        case 'heal': {
          const d = snap.get(e.id);
          if (!d) break;
          d.health = e.health;
          this.view.addEffect(floatText(center(d), `+${formatNum(e.amount)}`, '#6dffa0', 15, 1200, 22));
          break;
        }
        case 'struct':
          this.structShown = e.count;
          break;
        case 'collapse': {
          if (!this.skipping) this.view.addEffect(dust(e.x0, e.y0, e.x1, e.y1));
          this.view.shake(Math.min(10, 3 + e.height / 10));
          break;
        }
        case 'breach': {
          const p = { x: e.x + 0.5, y: e.y + 0.5 };
          this.view.addEffect(flash(p, '#d8c8b0', 30, 400));
          this.view.addEffect(floatText(p, 'Breach!', '#e6d5bd', 13, 1100, 10));
          break;
        }
        case 'field': {
          this.fieldsShown = this.b.city.fields.indexOf(e.field) + 1;
          const f = e.field;
          if (!this.skipping) this.fieldBorn.set(f, performance.now());
          const p = { x: f.x + 0.5, y: f.y + 0.5 };
          // Rock and rifts rumble on; the rest hit and go.
          const rumble = f.kind === 'crags' || f.kind === 'rift' ? 1300 : 600;
          this.view.shake(Math.min(16, 4 + f.rating * 1.2), rumble);
          this.view.addEffect(floatText(p, FIELD_INFO[f.kind].name, ELEMENT_INFO[f.element].color, 18, 1700, 60));
          await this.wait(rumble);
          break;
        }
        case 'crater': {
          this.craterCount++;
          const c = e.crater;
          if (!this.skipping) this.craterBorn.set(c, performance.now());
          if (c.scorch || !this.cine()) break;
          const fill = (c.r * 2) / Math.min(cam.w, cam.h) / cam.mpp;
          if (fill > 0.6) {
            // The crater is bigger than the shot: pull back to show what that punch did.
            this.view.addEffect(ring(c, c.r * 1.15, '#ffd9a0', 1800));
            await this.wait(350);
            await this.view.flyTo({ x: c.x, y: c.y, mpp: (c.r * 3.4) / Math.min(cam.w, cam.h) }, { maxMs: 1700 });
            this.view.addEffect(floatText(c, `${formatMeters(c.r * 2)} crater`, '#ffd9a0', 16, 1600, 40));
            await this.wait(600);
          }
          break;
        }
        case 'status': {
          const d = snap.get(e.id);
          if (d) this.view.addEffect(floatText(center(d), e.text, e.color ?? '#fff', 14, 1400, 24));
          break;
        }
        case 'down': {
          const u = unitById(this.b, e.id);
          const d = snap.get(e.id);
          if (!u || !d) break;
          const p = center(d);
          const show = this.seen(u, d);
          d.down = true;
          if (show && e.safe) {
            this.view.addEffect(ring(p, 1.5, sideColor(u), 900));
            this.view.addEffect(floatText(p, 'SAFE', '#8affb0', 15, 1400, 44));
            await this.wait(250);
          } else if (show) {
            const what = u.kind === 'minion' || u.kind === 'turret' ? 'DESTROYED' : u.kind === 'vehicle' ? 'WRECKED' : u.kind === 'civilian' ? 'HURT' : 'DOWN';
            this.view.addEffect(ring(p, 1.5, sideColor(u), 900));
            this.view.addEffect(floatText(p, what, '#ff9a9a', 15, 1400, 44));
            await this.wait(250);
          }
          break;
        }
        case 'spawn': {
          const u = unitById(this.b, e.id);
          if (!u) break;
          snap.set(u.id, { x: u.x, y: u.y, health: u.health, down: false, hidden: false, vis: this.seen(u, undefined), aboard: false });
          this.view.addEffect(ring(center(u), 2, unitColor(u), 700));
          await this.wait(90);
          break;
        }
        case 'state': {
          const d = snap.get(e.id);
          if (!d) break;
          if (e.hidden !== undefined) d.hidden = e.hidden;
          const u = unitById(this.b, e.id);
          if (u && this.seen(u, d)) this.view.addEffect(floatText(center(d), e.text, '#e6d6ff', 14, 1300, 24));
          break;
        }
      }
      this.view.requestRender();
    }
    await this.wait(120);
    this.display = null;
    this.craterCount = this.b.craters.length;
    this.structShown = this.b.city.hits.length;
    this.fieldsShown = this.b.city.fields.length;
    this.skipping = false;
    this.view.requestRender();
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
    const cine = h('input', { type: 'checkbox', checked: this.cinematic, onchange: (e: Event) => (this.cinematic = (e.target as HTMLInputElement).checked) });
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

  renderHud(): void {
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
        h('button', { class: 'act ghost', disabled: !this.canPlay(), title: 'Where it could end up either way: arriving as slowly or as fast as it can get there (shortcut: V)', onclick: () => this.toggleArrival() }, h('span', null, this.arrival === 'slow' ? 'Arrive: slowest' : 'Arrive: fastest'), h('small', null, 'V')),
        h('button', { class: 'act ghost', disabled: !this.canPlay() || u.moveLeft < 1, title: 'Drive toward the fight', onclick: () => void this.perform(() => runUnit(this.b, u)) }, 'Auto'),
      );
    }
    p.append(actions);
  }

  private toggleArrival(): void {
    this.arrival = this.arrival === 'slow' ? 'fast' : 'slow';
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
    const stack = !this.busy && this.hover ? this.hitTest(this.hover.sx, this.hover.sy) : null;
    if (stack && stack.members.length > 1) {
      clear(tip).append(
        h('div', { class: 'tip-name' }, `${stack.members.length} units here`),
        ...stack.members.map((m) => h('div', { class: 'small' }, h('span', { style: { color: sideColor(m.u) } }, '● '), m.u.name)),
        h('div', { class: 'hint' }, 'Click to zoom in'),
      );
      place();
      return;
    }
    const u = this.busy ? null : this.hoverUnit();
    const blip = !u && this.hover && !this.busy ? this.blipAt(this.hover) : null;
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
      const key = `${sel.id}:${u.id}:${this.b.version}:${sel.moveLeft}`;
      if (this.hintCache?.key !== key) {
        const options = actionsFor(this.b, sel).filter((a) => (a.kind === 'melee' || a.kind === 'ranged') && approachFor(this.b, sel, a, u, true));
        const sheltered = this.sheltering(u);
        this.hintCache = { key, text: options.length ? `Click: ${options.map((a) => a.label).join(' / ')}` : `Out of reach this turn${sheltered ? ' (inside a building: no line of fire)' : ''}` };
      }
      lines.push(h('div', { class: 'hint' }, this.hintCache.text));
    }
    if (this.b.located[0].has(u.id)) lines.push(h('div', { class: 'muted small' }, 'Pinned down by Analyze: you know where they are until they move.'));
    if (this.sheltering(u)) lines.push(h('div', { class: 'muted small' }, 'Sheltering inside a building.'));
    for (const f of groundAt(this.b, u.x, u.y)) lines.push(h('div', { class: 'muted small' }, `In the ${FIELD_INFO[f.kind].name.toLowerCase()}.`));
    clear(tip).append(...lines);
    place();
  }

  private civilianNote(u: Unit): string {
    if (guarded(this.b, u)) return "Hostage";
    return 'Fleeing';
  }
}



/** Bare floor, faintly hatched: somewhere inside there are rooms, but nobody knows where. */
function unmappedPattern(ctx: CanvasRenderingContext2D): CanvasPattern {
  const c = document.createElement('canvas');
  c.width = c.height = 8;
  const g = c.getContext('2d')!;
  g.fillStyle = '#5a534b';
  g.fillRect(0, 0, 8, 8);
  g.strokeStyle = 'rgba(255,255,255,0.07)';
  g.beginPath();
  g.moveTo(0, 8);
  g.lineTo(8, 0);
  g.stroke();
  return ctx.createPattern(c, 'repeat')!;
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

function hasS(u: Unit, k: Status['kind']): boolean {
  return u.statuses.some((s) => s.kind === k);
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
