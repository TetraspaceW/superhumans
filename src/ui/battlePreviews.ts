import { octile } from '../core/scale';
import { STOPPED } from '../battle/drive';
import { flood, type PathResult } from '../battle/nav';
import {
  airborne, attacksOn, awarenessOf, boardError, boardingSpot, canBreakWalls, driveOptions, knowsCell, moveBudget, moveProfile, riders, routeTo,
  standError, turretSpotError, turretSpotNear, wouldTopple, yours,
} from '../battle/rules';
import type { Arrival, DriveRoute } from '../battle/rules';
import type { ActionDef, Battle, P, Unit } from '../battle/types';
import type { MapView, PointerInfo } from '../render/mapview';
import { strings } from '../i18n';

/**
 * Walkers who can move further than this get no reach image (flooding it would
 * be too slow), and their route previews wait for the pointer to settle.
 */
const LONG_MOVE = 160;
/** How long the pointer must rest on a spot before a long move's route preview is worked out. */
const PREVIEW_WAIT_MS = 80;

/** Where a click would send a unit, by what route, or why it can't go; a vehicle's way of arriving, too. */
export interface MovePreview {
  dest: P;
  route: PathResult | null;
  err: string | null;
  /** Which way a vehicle would be facing when it got there, and how fast it would be going. */
  facing?: number;
  speed?: number;
}

/** A picture of where a unit can get to this turn, and the part of the map it covers. */
export interface ReachImage {
  img: HTMLCanvasElement;
  x0: number;
  y0: number;
  w: number;
  h: number;
}

/** Is `u` inside a building? Not an aircraft in the air over one. */
export const sheltering = (b: Battle, u: Unit): boolean => !airborne(u) && !!b.city.inside(u.x, u.y);

/**
 * What the player's clicks would do, worked out ahead so the map and tooltips can show it: where a move or a drive
 * would go, where a turret would be set down, whether someone can get into a vehicle, what a blast would bring down,
 * which attacks reach an enemy, and everywhere a unit can get to. The searches behind them are far too slow to run
 * every frame, so each is kept until the battle, or what's asked, changes.
 */
export class Previews {
  /** Whether a drive gets where it's going as slowly or as fast as it can. */
  arrival: Arrival = 'slow';
  private b: Battle;
  private view: MapView;
  private moveCache: (MovePreview & { key: string }) | null = null;
  /** The spot a move's preview is waiting to settle on, since when, and its timer. */
  private previewWait: { key: string; since: number; timer: number } | null = null;
  private reachCache: (ReachImage & { key: string }) | null = null;
  private reachCanvas: HTMLCanvasElement | null = null;
  private hintCache: { key: string; text: string } | null = null;
  private boardCache = new Map<string, boolean>();
  private turretCache: { key: string; at: P; err: string | null } | null = null;
  private toppleCache: { key: string; n: number } | null = null;

  constructor(view: MapView, b: Battle) {
    this.view = view;
    this.b = b;
  }

  /**
   * Where clicking at `p` would send `u`, and by what route. A `preview` for a
   * walker with a long move waits until the pointer has rested on the spot
   * before searching (no route and no error till then), as long searches would
   * make sweeping the pointer across the map stutter.
   */
  move(u: Unit, p: PointerInfo, preview = false): MovePreview | null {
    const budget = moveBudget(this.b, u);
    if (budget < 1) return null;
    const s = this.view.snap(p.wx, p.wy);
    const dx = s.x - u.x;
    const dy = s.y - u.y;
    const prof = u.kind === 'vehicle' ? null : moveProfile(u);
    const metric = prof && !prof.fly ? octile(0, 0, dx, dy) : Math.hypot(dx, dy);
    let dest = s;
    if (metric > budget) {
      const k = budget / metric;
      dest = { x: u.x + Math.round(dx * k), y: u.y + Math.round(dy * k) };
      const check = prof && !prof.fly ? octile(u.x, u.y, dest.x, dest.y) : Math.hypot(dest.x - u.x, dest.y - u.y);
      if (check > budget) dest = { x: u.x + Math.trunc(dx * k), y: u.y + Math.trunc(dy * k) };
    }
    if (dest.x === u.x && dest.y === u.y) return null;
    const key = `${u.id}:${dest.x},${dest.y}:${this.b.version}:${u.moveLeft}:${this.arrival}`;
    if (this.moveCache?.key === key) return this.moveCache;
    if (u.kind === 'vehicle') {
      // Only as far, and as sharply, as how it's going now allows; and it ends up going however fast it does.
      const drive = riders(this.b, u).length ? (routeTo(this.b, u, dest, this.arrival) as DriveRoute | null) : null;
      const err = drive ? null : riders(this.b, u).length ? strings.hud.cantGetThere : strings.hud.nobodyAboard;
      this.moveCache = { key, dest: drive?.at ?? dest, route: drive, err, facing: drive?.end.h, speed: drive?.end.v };
      return this.moveCache;
    }
    let err = standError(this.b, u, dest.x, dest.y);
    const debounceAbove = this.view.calm ? 24 : 80;
    if (!err && preview && u.moveLeft > debounceAbove && !moveProfile(u).fly) {
      const now = performance.now();
      if (this.previewWait?.key !== key) {
        if (this.previewWait) clearTimeout(this.previewWait.timer);
        const timer = window.setTimeout(() => this.view.requestRender(false), PREVIEW_WAIT_MS);
        this.previewWait = { key, since: now, timer };
      }
      if (now - this.previewWait.since < PREVIEW_WAIT_MS) return { dest, route: null, err: null };
    }
    let route: PathResult | null = null;
    if (!err) {
      route = routeTo(this.b, u, dest);
      if (!route) err = u.avoidWalls && canBreakWalls(u) ? strings.hud.noRouteWalls : strings.hud.noRoute;
    }
    this.moveCache = { key, dest, route, err };
    return this.moveCache;
  }

  /**
   * Where clicking at `p` would have `u` set its turret from `a` down, or why
   * it can't. Zoomed out, any free spot in the picked grid cell will do.
   */
  turret(u: Unit, a: ActionDef, p: PointerInfo): { at: P; err: string | null } {
    const s = this.view.snap(p.wx, p.wy);
    const key = `${u.id}:${a.id}:${s.x},${s.y}:${this.b.version}`;
    if (this.turretCache?.key === key) return this.turretCache;
    const half = Math.min(8, Math.floor(this.view.snapLevel().size / 2));
    const at = (half && turretSpotNear(this.b, u, a.power!, s.x, s.y, half)) || s;
    this.turretCache = { key, at, err: turretSpotError(this.b, u, a.power!, at.x, at.y) };
    return this.turretCache;
  }

  /** Can your unit `u` get into `v` this turn? */
  canBoard(u: Unit, v: Unit): boolean {
    if (!yours(u) || u.kind === 'vehicle' || boardError(this.b, u, v)) return false;
    const key = `${u.id}:${v.id}:${this.b.version}:${u.moveLeft}`;
    let ok = this.boardCache.get(key);
    if (ok === undefined) {
      if (this.boardCache.size >= 32) this.boardCache.clear();
      ok = !!boardingSpot(this.b, u, v);
      this.boardCache.set(key, ok);
    }
    return ok;
  }

  /** How many buildings `u`'s area attack `a` would bring down, aimed at `at`. */
  topple(u: Unit, a: ActionDef, at: P): number {
    const key = `${u.id}:${a.label}:${at.x},${at.y}:${this.b.version}`;
    if (this.toppleCache?.key !== key) this.toppleCache = { key, n: wouldTopple(this.b, u, a, at) };
    return this.toppleCache.n;
  }

  /** What clicking enemy `t` would have `u` do: which attacks reach them this turn, or that none do. */
  attackHint(u: Unit, t: Unit): string {
    const key = `${u.id}:${t.id}:${this.b.version}:${u.moveLeft}`;
    if (this.hintCache?.key !== key) {
      const options = attacksOn(this.b, u, t, true);
      const sheltered = sheltering(this.b, t);
      const blind = awarenessOf(this.b, u, t) === 'heard' && options.some((a) => a.kind !== 'aoe' && a.element !== '天');
      this.hintCache = { key, text: options.length ? strings.hud.attacks(options.map((a) => a.label), blind) : strings.hud.unreachable(sheltered) };
    }
    return this.hintCache.text;
  }

  /** Where `u` can get to this turn, as an image (null for flyers and long moves: the circle says it all). */
  reach(u: Unit): ReachImage | null {
    const budget = moveBudget(this.b, u);
    if (budget < 1) return null;
    if (u.kind === 'vehicle') return this.driveImage(u);
    const prof = moveProfile(u);
    if (prof.fly || budget > LONG_MOVE) return null;
    const key = `${u.id}:${this.b.version}:${budget}`;
    if (this.reachCache?.key !== key) {
      const f = flood(this.b.city, prof, u, budget);
      const c = (this.reachCanvas ??= document.createElement('canvas'));
      c.width = c.height = f.size;
      const g = c.getContext('2d')!;
      const img = g.createImageData(f.size, f.size);
      // Reachable cells get a light tint; cells within open-ground reach but cut off by walls, grass or water are
      // shaded. Inside buildings, neither where nobody has seen: that would draw the walls.
      const city = this.b.city;
      for (let i = 0; i < f.cost.length; i++) {
        const x = f.x0 + (i % f.size);
        const y = f.y0 + Math.floor(i / f.size);
        const code = city.layout(x, y);
        if (code && !knowsCell(this.b, 0, city.layoutBuilding(code), x, y)) continue;
        const ok = f.cost[i] >= 0;
        if (!ok && octile(u.x, u.y, x, y) > budget + 1e-9) continue;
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
  private driveImage(u: Unit): ReachImage | null {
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
      const c = (this.reachCanvas ??= document.createElement('canvas'));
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
}
