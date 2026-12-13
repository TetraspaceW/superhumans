import { ELEMENT_INFO } from '../core/elements';
import { blastRange, formatMeters } from '../core/scale';
import { STOPPED } from '../battle/drive';
import { FIELD_INFO, FIELD_OF } from '../battle/fields';
import {
  EXIT_STEP, airborne, canBreakWalls, classSymbol, kmh, layoutRange, moveBudget, moveProfile, primaryPower, riders, speedOf, unitById, unknownRuns,
  vehicleKind, vehicleOf,
} from '../battle/rules';
import type { Blip } from '../battle/rules';
import type { ActionDef, Battle, P, Status, Unit } from '../battle/types';
import { DamageLayer } from '../render/damage';
import { FieldLayer } from '../render/fields';
import { strokeClippedRect, type MapView, type PointerInfo } from '../render/mapview';
import { CIVILIAN_FILL, RIVAL_COLOR, TEAM_COLORS, drawStack, drawToken, drawVehicle, onVehicle, type VehicleStyle } from '../render/tokens';
import { buildingsInRect, type Building } from '../world/city';
import type { Display, Playback } from './battlePlayback';
import type { Previews } from './battlePreviews';

/** The middle of a cell. */
export const center = (p: P): P => ({ x: p.x + 0.5, y: p.y + 0.5 });
/** A unit's colour: its main power's element, or plain grey for a civilian. */
export const unitColor = (u: Unit): string => (u.powers.length ? ELEMENT_INFO[primaryPower(u).element].color : CIVILIAN_FILL);
/** The colour of `u`'s side, or at a turf war of their crew. */
export const sideColor = (u: Unit): string => (u.crew === 1 ? RIVAL_COLOR : TEAM_COLORS[u.team]);

const TEAM_TINTS = ['rgba(77,163,255,0.16)', 'rgba(255,77,94,0.16)', 'rgba(242,211,107,0.12)'];
const capital = (s: string): string => s[0].toUpperCase() + s.slice(1);

interface Placed {
  u: Unit;
  sx: number;
  sy: number;
  r: number;
}

/** Tokens drawn close enough together on screen to be merged into one stack. */
export interface Cluster {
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

/** What the player has picked out, for drawing it: who's selected, what they're about to do, and where the pointer is. */
export interface Selection {
  selected: Unit | null;
  /** The action being aimed, or previewed from its button. */
  action: ActionDef | null;
  hover: PointerInfo | null;
  /** Draw where the selected unit can go and what it can reach: only for your own, on your move. */
  overlays: boolean;
}

/**
 * The battlefield on the map, as the playback shows it: damage to the city, the rooms your side hasn't seen, where the
 * villains are at it, vehicles, everyone's tokens (merged into stacks where they crowd together), where enemies were
 * last seen and where your Thinkers sense people. Over that, where the selected unit can go and what it can reach,
 * and what a click under the pointer would do. It remembers where it drew things, to tell what's under the pointer.
 */
export class Board {
  private view: MapView;
  private b: Battle;
  private playback: Playback;
  private previews: Previews;
  private clusters: Cluster[] = [];
  private vehicles: PlacedVehicle[] = [];
  private unmappedFill: CanvasPattern | null = null;
  private unseenCache = new Map<string, { n: number; runs: number[] }>();
  private damage = new DamageLayer();
  private ground = new FieldLayer();

  constructor(view: MapView, b: Battle, playback: Playback, previews: Previews) {
    this.view = view;
    this.b = b;
    this.playback = playback;
    this.previews = previews;
  }

  /** What goes under everything: damaged buildings, unmapped floor plans and the fields. */
  drawGround(ctx: CanvasRenderingContext2D, now: number): void {
    this.drawStructures(ctx);
    this.ground.draw(ctx, this.view.cam, this.b.city, now, this.playback.fields(now));
  }

  drawWorld(ctx: CanvasRenderingContext2D, now: number, sel: Selection): void {
    const cam = this.view.cam;
    this.drawScene(ctx);
    if (sel.overlays && sel.selected) this.drawOverlays(ctx, sel.selected, sel);

    // Where enemies were last seen, if they've slipped out of sight.
    for (const [id, s] of this.b.lastSeen[0]) {
      const u = unitById(this.b, id);
      if (!u || this.playback.shown(u)) continue;
      drawToken(ctx, cam.sx(s.x + 0.5), cam.sy(s.y + 0.5), {
        r: 12, fill: '#555b66', ring: TEAM_COLORS[1], symbol: '?', alpha: 0.5, dashed: true, label: `${u.name} (last seen)`,
      });
    }
    for (const s of this.playback.sensed()) this.drawBlip(ctx, s);

    this.drawVehicles(ctx, now, sel);
    const placed: Placed[] = [];
    for (const u of this.b.units) {
      if (u.kind === 'vehicle' || !this.playback.shown(u)) continue;
      const d = this.playback.unit(u)!;
      placed.push({ u, sx: cam.sx(d.x + 0.5), sy: cam.sy(d.y + 0.5), r: this.tokenRadius(u) });
    }
    // Zoomed out, tint the macro cells that hold units so the grid reads as a board.
    const size = this.view.snapLevel().size;
    if (size > 1) {
      const tinted = new Set<string>();
      for (const { u } of placed) {
        const d = this.playback.unit(u)!;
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
    const order = (p: Placed) => (p.u === sel.selected ? -1 : p.u.kind === 'hero' ? 0 : 1);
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
        const picked = c.members.find((m) => m.u === sel.selected);
        drawStack(ctx, c.sx, c.sy, counts, picked ? picked.u.name : undefined, now);
        continue;
      }
      const { u, sx, sy, r } = c.members[0];
      const d = this.playback.unit(u)!;
      const flags = [hasS(u, 'stun') ? '⚡' : '', hasS(u, 'burn') ? '🔥' : '', hasS(u, 'suppress') ? '−' : '', hasS(u, 'empower') ? '+' : '', hasS(u, 'exposed') ? '◎' : ''].join('');
      drawToken(ctx, sx, sy, {
        r,
        fill: unitColor(u),
        ring: sideColor(u),
        symbol: classSymbol(u),
        square: u.kind === 'turret',
        dashed: d.hidden,
        alpha: d.hidden ? 0.6 : 1,
        selected: u === sel.selected,
        hp: d.health,
        label: zoomedIn || u === sel.selected || this.unitAt(sel.hover) === u ? u.name : undefined,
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

  /** What was drawn at screen point (sx, sy): a stack, a token, or a vehicle under them. */
  hit(sx: number, sy: number): Cluster | null {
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

  /** The one unit drawn under the pointer, if there's just the one. */
  unitAt(p: PointerInfo | null): Unit | null {
    if (!p) return null;
    const c = this.hit(p.sx, p.sy);
    return c && c.members.length === 1 ? c.members[0].u : null;
  }

  /** The sensed square under the pointer, if any. */
  blipAt(p: PointerInfo): Blip | null {
    const cam = this.view.cam;
    for (const s of this.playback.sensed()) {
      const r = Math.max(s.size / 2, 10 * cam.mpp);
      if (Math.abs(p.wx - (s.x + s.size / 2)) <= r && Math.abs(p.wy - (s.y + s.size / 2)) <= r) return s;
    }
    return null;
  }

  /** Where clicking here would Analyze: the middle of a sensed square, or else the spot under the pointer. */
  analyzeSpot(p: PointerInfo): P {
    const s = this.blipAt(p);
    return s ? { x: s.x + Math.floor(s.size / 2), y: s.y + Math.floor(s.size / 2) } : { x: Math.floor(p.wx), y: Math.floor(p.wy) };
  }

  private tokenRadius(u: Unit): number {
    const body = u.changed ? 1.1 : u.kind === 'minion' ? 0.35 : 0.45;
    const r = Math.min(70, Math.max(u.kind === 'minion' || u.kind === 'turret' ? 10 : 14, body / this.view.cam.mpp));
    return r;
  }

  /** How a vehicle looks on screen at this zoom: its real size, the way it's facing. */
  private vehicleStyle(u: Unit, d: Display): VehicleStyle {
    const k = vehicleKind(u);
    const mpp = this.view.cam.mpp;
    return { shape: k.shape, len: k.length / mpp, wid: k.width / mpp, angle: d.facing ?? 0, ring: sideColor(u) };
  }

  /** Vehicles go under everyone's tokens: wrecks where they were wrecked, the rest with a badge for who's inside. */
  private drawVehicles(ctx: CanvasRenderingContext2D, now: number, sel: Selection): void {
    const cam = this.view.cam;
    this.vehicles = [];
    const zoomedIn = cam.mpp < 1 / 25;
    for (const u of this.b.units) {
      if (u.kind !== 'vehicle') continue;
      const d = this.playback.unit(u)!;
      const sx = cam.sx(d.x + 0.5);
      const sy = cam.sy(d.y + 0.5);
      const style = this.vehicleStyle(u, d);
      const m = 100 + Math.max(style.len, style.wid) / 2;
      if (sx < -m || sy < -m || sx > cam.w + m || sy > cam.h + m) continue;
      if (d.down) {
        if (!u.safe) drawVehicle(ctx, sx, sy, { ...style, wreck: true });
        continue;
      }
      if (!this.playback.shown(u)) continue;
      const inside = this.b.units.filter((o) => o.aboard === u.id && !o.down && (u.team !== 1 || u.analyzed)).length;
      const full = {
        ...style, now, hp: d.health, selected: u === sel.selected, riders: inside || undefined, lifted: airborne(u),
        label: zoomedIn || u === sel.selected || this.unitAt(sel.hover) === u ? u.name : undefined,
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
    const upto = this.playback.hitsShown();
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
    this.damage.draw(ctx, this.view.cam, this.b.city, this.playback.hitsShown(), this.view.plans());
    if (this.view.plans()) this.drawUnmapped(ctx);
  }

  /** Where `u` can go or what it can reach, and what a click under the pointer would have it do. */
  private drawOverlays(ctx: CanvasRenderingContext2D, u: Unit, sel: Selection): void {
    const cam = this.view.cam;
    const a = sel.action;
    const hover = sel.hover;
    const budget = moveBudget(this.b, u);
    const empty = u.kind === 'vehicle' && !riders(this.b, u).length;
    if (!a) {
      if (budget >= 1 && !empty) {
        const reach = this.previews.reach(u);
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
    if (!hover || this.unitAt(hover)) return;
    if (!a) {
      const m = this.previews.move(u, hover, true);
      if (!m) return;
      const ok = !m.err;
      const size = this.view.snapLevel().size;
      const cx = Math.floor(hover.wx / size) * size;
      const cy = Math.floor(hover.wy / size) * size;
      ctx.fillStyle = ok ? 'rgba(130,195,255,0.18)' : 'rgba(255,90,90,0.15)';
      ctx.fillRect(cam.sx(cx), cam.sy(cy), size / cam.mpp, size / cam.mpp);
      const to = center(m.dest);
      // Where the vehicle would end up, all of it.
      if (u.kind === 'vehicle' && m.facing !== undefined) {
        drawVehicle(ctx, cam.sx(to.x), cam.sy(to.y), { ...this.vehicleStyle(u, { ...this.playback.unit(u)!, facing: m.facing }), alpha: 0.5 });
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
      const p = this.view.snap(hover.wx, hover.wy);
      const R = a.radius ?? 1;
      const leaves = a.element ? ` · leaves ${FIELD_INFO[FIELD_OF[a.element]].name.toLowerCase()}` : '';
      const caught = this.b.units.filter((o) => {
        if (o.kind !== 'civilian' || Math.max(Math.abs(o.x - p.x), Math.abs(o.y - p.y)) > R) return false;
        const v = vehicleOf(this.b, o);
        return v ? !o.down && this.playback.shown(v) : this.playback.shown(o);
      }).length;
      const fall = this.previews.topple(u, a, p);
      const warn = `${caught ? ` · ${caught} civilian${caught === 1 ? '' : 's'} in the blast!` : ''}${fall ? ` · brings down ${fall} building${fall === 1 ? '' : 's'}!` : ''}`;
      this.square(ctx, p, R, 'rgba(255,170,60,0.12)', 'rgba(255,190,90,0.9)', false, `blast zone ${formatMeters(2 * R + 1)}${leaves}${warn}`);
    } else if (a.kind === 'analyze') {
      const p = this.analyzeSpot(hover);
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
      const m = this.previews.turret(u, a, hover);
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
}

function hasS(u: Unit, k: Status['kind']): boolean {
  return u.statuses.some((s) => s.kind === k);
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
