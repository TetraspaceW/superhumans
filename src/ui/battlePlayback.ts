import { affinityColor, ELEMENT_INFO } from '../core/elements';
import { formatMeters, formatNum } from '../core/format';
import { FIELD_INFO, type Field } from '../battle/fields';
import { blips, unitById, visibleTo } from '../battle/rules';
import type { Blip } from '../battle/rules';
import type { Battle, BattleEvent, Crater, P, Unit } from '../battle/types';
import { easeInOut, type View } from '../render/camera';
import { beam, dust, flash, floatText, ring, trailPath } from '../render/effects';
import type { FieldDrawOpts } from '../render/fields';
import type { MapView } from '../render/mapview';
import { center, sideColor, unitColor } from './battleBoard';
import { strings } from '../i18n';

/** How a unit is drawn: as it is, or during playback, as far as the animation has got. */
export interface Display {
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

/**
 * The battle as the map shows it to the player. Between actions that's the battle as it stands. The rules settle an
 * action all at once, so while one plays out the map shows how things were before it, brought up to date event by
 * event as each is animated: people moving, getting hurt and going down, buildings coming apart, terrain spreading
 * and craters opening up, with the camera following along if it's cinematic.
 */
export class Playback {
  /** Whether the camera follows the action. */
  cinematic = true;
  private view: MapView;
  private b: Battle;
  private onLog: (text: string) => void;
  private display: Map<string, Display> | null = null;
  private skipping = false;
  private craterCount: number;
  private craterBorn = new Map<Crater, number>();
  /** During playback, how many structural hits and fields the map shows so far. */
  private structShown = 0;
  private fieldsShown: number;
  /** When fresh fields started spreading. */
  private fieldBorn = new Map<Field, number>();
  private visCache = { v: -1, map: new Map<string, boolean>() };
  private blipCache: { v: number; list: Blip[] } = { v: -1, list: [] };

  /** `onLog` takes each line of the battle log the player gets to see, as it comes up. */
  constructor(view: MapView, b: Battle, onLog: (text: string) => void) {
    this.view = view;
    this.b = b;
    this.onLog = onLog;
    this.craterCount = b.craters.length;
    this.fieldsShown = b.city.fields.length;
  }

  /** Where `u` is drawn and how it looks. */
  unit(u: Unit): Display | undefined {
    if (this.display) return this.display.get(u.id);
    return { x: u.x, y: u.y, health: u.health, down: u.down, hidden: u.hidden, vis: true, aboard: !!u.aboard, facing: u.facing };
  }

  /** Is `u` on the map for the player to see: theirs, or someone they can see, up and not inside a vehicle? */
  shown(u: Unit): boolean {
    const d = this.unit(u);
    if (!d || d.down || d.aboard) return false;
    if (u.team === 0) return true;
    return (this.display ? d.vis : false) || this.visible(u);
  }

  /** Roughly where your Thinkers sense people you can't see. During playback, where they were when it began. */
  sensed(): Blip[] {
    if (this.blipCache.v !== this.b.version && !this.display) this.blipCache = { v: this.b.version, list: blips(this.b, 0) };
    return this.blipCache.list;
  }

  /** The craters on the map, the newest still opening up. */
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

  /** How many of the city's structural hits the map shows. */
  hitsShown(): number {
    return this.display ? this.structShown : this.b.city.hits.length;
  }

  /** How to draw the fields on the map at `now`: only those it shows so far, the newest still spreading. */
  fields(now: number): FieldDrawOpts {
    const spread = 1300 / this.view.speed;
    return {
      upto: this.display ? this.fieldsShown : undefined,
      grow: (f) => {
        const born = this.fieldBorn.get(f);
        if (born === undefined) return 1;
        const t = (now - born) / spread;
        if (t >= 1) this.fieldBorn.delete(f);
        return t >= 1 ? 1 : 1 - Math.pow(1 - Math.max(0, t), 3);
      },
    };
  }

  /** Are fresh fields still spreading, or craters opening up? */
  animating(): boolean {
    return this.fieldBorn.size > 0 || this.craterBorn.size > 0;
  }

  /**
   * Run a rules mutation, then play out its events. `fn` returns null if it had nothing to do, and then there's
   * nothing to play; this returns whether there was.
   */
  async run(fn: () => BattleEvent[] | null): Promise<boolean> {
    const snap = this.capture();
    const events = fn();
    if (!events) return false;
    await this.play(events, snap);
    return true;
  }

  /** Hurry the rest of what's playing: no more waiting, tweening or camera moves. */
  skip(): void {
    this.skipping = true;
    this.view.finishFlight();
  }

  /** Re-sync playback counters and clear transient animations after rolling back the battle state. */
  reset(): void {
    this.display = null;
    this.skipping = false;
    this.craterCount = this.b.craters.length;
    this.craterBorn.clear();
    this.structShown = this.b.city.hits.length;
    this.fieldsShown = this.b.city.fields.length;
    this.fieldBorn.clear();
    this.visCache = { v: -1, map: new Map() };
    this.blipCache = { v: -1, list: [] };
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

  private cine(): boolean {
    return this.cinematic && !this.skipping;
  }

  private wait(ms: number): Promise<void> {
    if (this.skipping) return Promise.resolve();
    return new Promise((r) => setTimeout(r, ms / this.view.speed));
  }

  private tween(ms: number, f: (t: number) => boolean | void): Promise<void> {
    if (this.skipping) {
      f(1);
      return Promise.resolve();
    }
    const dur = ms / this.view.speed;
    return new Promise((res) => {
      const t0 = performance.now();
      const step = (now: number) => {
        const t = Math.max(0, Math.min(1, (now - t0) / dur));
        const ground = f(this.skipping ? 1 : easeInOut(t)) === true;
        this.view.requestRender(ground);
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
    if (!visible[0] && units[0]) return text.replace(units[0].name, strings.hud.unseen);
    return text;
  }

  private seen(u: Unit, d: Display | undefined): boolean {
    return u.team === 0 || !!d?.vis || this.visible(u);
  }

  private async play(events: BattleEvent[], snap: Map<string, Display>): Promise<void> {
    this.display = snap;
    const cam = this.view.cam;
    let rating = 3;
    for (const e of events) {
      switch (e.t) {
        case 'log': {
          const text = this.redact(e.text, e.ids ?? [], snap);
          if (text) this.onLog(text);
          break;
        }
        case 'board': {
          const d = snap.get(e.id);
          const v = unitById(this.b, e.vehicleId);
          if (!d || !v) break;
          d.aboard = true;
          if (this.seen(v, snap.get(v.id))) this.view.addEffect(floatText(center(v), strings.statuses.in, '#cfe6ff', 13, 900, 20));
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
          let lastRx = Math.round(d.x);
          let lastRy = Math.round(d.y);
          const movesFog = u.team === 0;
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
                break;
              }
              along -= lens[i];
            }
            if (!movesFog) return false;
            const rx = Math.round(d.x);
            const ry = Math.round(d.y);
            if (rx === lastRx && ry === lastRy) return false;
            lastRx = rx;
            lastRy = ry;
            return true;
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
          const color = e.element ? affinityColor({ element: e.element, subelement: e.subelement }) : '#ffffff';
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
            this.view.addEffect(floatText(p, e.blind || u.kind === 'vehicle' ? strings.statuses.miss : strings.statuses.dodge, '#cfe3ff', 16));
          } else {
            this.view.addEffect(floatText(p, strings.statuses.hit(formatNum(e.amount), !!e.ambush, !!e.crit), e.crit || e.ambush ? '#ffd54a' : '#ff6b6b', e.crit ? 24 : 19));
            if (e.absorbed) this.view.addEffect(floatText(p, strings.statuses.shieldTook(formatNum(e.absorbed)), '#b0c4ff', 13, 1300, 24));
            if (e.cover) this.view.addEffect(floatText(p, strings.statuses.coverTook(formatNum(e.cover)), '#a6d98c', 13, 1300, e.absorbed ? 40 : 24));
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
          this.view.addEffect(floatText(p, strings.statuses.breach, '#e6d5bd', 13, 1100, 10));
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
            this.view.addEffect(floatText(c, strings.statuses.crater(formatMeters(c.r * 2)), '#ffd9a0', 16, 1600, 40));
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
            this.view.addEffect(floatText(p, strings.statuses.safe, '#8affb0', 15, 1400, 44));
            await this.wait(250);
          } else if (show) {
            const what = u.kind === 'minion' || u.kind === 'turret' ? strings.statuses.destroyed : u.kind === 'vehicle' ? strings.statuses.wrecked : u.kind === 'civilian' ? strings.statuses.hurt : strings.statuses.down;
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
}
