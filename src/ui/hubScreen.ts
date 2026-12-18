import { ELEMENT_INFO } from '../core/elements';
import { CLASS_INFO } from '../core/powers';
import { heroTier, type Hero } from '../core/generate';
import type { CityState } from '../battle/structures';
import type { Crater } from '../battle/types';
import { assignedLead } from '../campaign/arcs';
import { railroaded } from '../campaign/tutorial';
import { cityToday, liveCraters } from '../campaign/damage';
import {
  MAX_ROSTER, advanceDay, dailyUpkeep, rosterThinker, save, sightingSignature, spotBoost, totalUpkeep,
  type Campaign, type CitySighting, type OwnedVehicle, type RecruitSighting, type ThreatSighting,
} from '../campaign/state';
import {
  factionById, isLeader, turfRadius, villainById, type NewsItem,
} from '../campaign/underworld';
import { strings } from '../i18n';
import type { Camera } from '../render/camera';
import { DamageLayer } from '../render/damage';
import { FieldLayer, fieldsMove } from '../render/fields';
import { pulseArea } from '../render/pulse';
import { withAlpha } from '../render/effects';
import type { MapView, PointerInfo, Scene } from '../render/mapview';
import { drawToken, outlinedText } from '../render/tokens';
import { airportSite } from '../world/airport';
import { hospitalSpot, hospitals, hqSpot } from '../world/city';
import { heroCard, powerChip } from './cards';
import { openCaseboard } from './caseboard';
import { clear, h, toast } from './dom';
import { chooseSquad, openArmoury, openGarage, openHire, openRoster } from './hq';
import { ZoomBar } from './zoomBar';

const { hub } = strings;

/** A sighting's presence circle is drawn once it spans this many pixels. */
const PRESENCE_PX = 9;

export interface HubHooks {
  startBattle(s: ThreatSighting, squad: Hero[], rides: OwnedVehicle[]): void;
  showHelp(): void;
  /** Save the game to a slot, load another, or start over. */
  saves(): void;
  /** Something at HQ changed: the roster, the kit, the renown, the day. */
  changed?(): void;
}

export class HubScreen implements Scene {
  private view: MapView;
  private c: Campaign;
  private hooks: HubHooks;
  private hud: HTMLElement;
  private els!: { top: HTMLElement; list: HTMLElement; news: HTMLElement; card: HTMLElement; zoom: ZoomBar; caseBtn: HTMLButtonElement };
  private selected: CitySighting | null = null;
  private placed: { s: CitySighting; sx: number; sy: number }[] = [];
  private damage = new DamageLayer();
  private ground = new FieldLayer();
  private scarCache: { key: string; city: CityState; craters: Crater[] } | null = null;

  constructor(view: MapView, c: Campaign, hooks: HubHooks) {
    this.view = view;
    this.c = c;
    this.hooks = hooks;
    this.hud = this.build();
    document.body.append(this.hud);
    view.scene = this;
    this.render();
  }

  destroy(): void {
    this.hud.remove();
    if (this.view.scene === this) this.view.scene = null;
  }

  /** Is this sighting's presence big enough to show at this zoom? Only for looks: it doesn't find anything. */
  private presenceShows(s: CitySighting, boost = spotBoost(this.c)): boolean {
    if (s.kind === 'threat' && s.missionKind) return true;
    return (sightingSignature(s, this.c) / this.view.cam.mpp) * boost >= PRESENCE_PX;
  }

  /** The city's unrepaired damage as it stands today. */
  private scars(): { city: CityState; craters: Crater[] } {
    const d = this.c.damage;
    const key = `${this.c.day}:${d.hits.length}:${d.craters.length}:${d.fields.length}`;
    if (this.scarCache?.key !== key) {
      this.scarCache = { key, city: cityToday(this.c.worldSeed, d, this.c.day), craters: liveCraters(d, this.c.day) };
    }
    return this.scarCache;
  }

  // ---------------------------------------------------------------- scene

  pulsing(): boolean {
    return true; // presence circles pulse
  }

  groundMoves(): boolean {
    return !this.view.calm && fieldsMove(this.scars().city.ground, this.view.cam);
  }

  craters(): Crater[] {
    return this.scars().craters;
  }

  onViewChange(): void {
    this.els.zoom.update();
  }

  drawGround(ctx: CanvasRenderingContext2D, v: MapView, now: number): void {
    const city = this.scars().city;
    this.damage.draw(ctx, v.cam, city, city.hits.length, v.plans());
    this.ground.draw(ctx, v.cam, city, now);
  }

  drawWorld(ctx: CanvasRenderingContext2D, v: MapView, now: number): void {
    const cam = v.cam;
    this.drawTurf(ctx, cam);
    this.drawLandmarks(ctx, cam);
    const hq = hqSpot(this.c.worldSeed);
    // Fade the floating HQ emblem away once zoomed right in so the bespoke HQ building & floor plan shine through.
    if (cam.mpp >= 0.85) {
      drawToken(ctx, cam.sx(hq.x), cam.sy(hq.y), {
        r: 15, fill: '#3a4a66', ring: '#9fd0ff', symbol: '⌂', square: true, label: hub.hq,
        alpha: cam.mpp < 1.8 ? (cam.mpp - 0.85) / 0.95 : 1,
      });
    }
    this.placed = [];
    const boost = spotBoost(this.c);
    for (const s of this.c.sightings) {
      if (!s.found) continue;
      const loud = this.presenceShows(s, boost);
      const x = cam.sx(s.x);
      const y = cam.sy(s.y);
      if (x < -500 || y < -500 || x > cam.w + 500 || y > cam.h + 500) continue;
      const threat = s.kind === 'threat';
      const traced = threat && !!s.missionKind;
      const isHq = threat && s.missionKind === 'hq';
      const color = isHq ? '#ffd76a' : traced ? '#4de3ff' : threat ? '#ff4d5e' : ELEMENT_INFO[s.hero.powers[0].element].color;
      if (loud) {
        const sig = Math.min(600, Math.max(traced ? 26 : 0, sightingSignature(s, this.c) / cam.mpp));
        const pulse = 0.5 + 0.5 * Math.sin(now / 500 + s.x);
        ctx.beginPath();
        ctx.arc(x, y, sig * (0.85 + 0.15 * pulse), 0, Math.PI * 2);
        ctx.fillStyle = isHq ? 'rgba(255,215,106,0.09)' : traced ? 'rgba(77,227,255,0.08)' : threat ? 'rgba(255,77,94,0.06)' : 'rgba(120,200,255,0.05)';
        ctx.fill();
        ctx.strokeStyle = isHq ? 'rgba(255,215,106,0.55)' : traced ? 'rgba(77,227,255,0.55)' : threat ? 'rgba(255,77,94,0.35)' : 'rgba(150,210,255,0.3)';
        ctx.lineWidth = traced ? 1.5 : 1;
        ctx.stroke();
        pulseArea(ctx, x, y, sig + 2);
      }
      const zoomedIn = cam.mpp < 15;
      drawToken(ctx, x, y, {
        r: isHq ? 18 : traced ? 16 : threat ? 15 : 13,
        fill: color,
        ring: isHq ? '#ffd76a' : traced ? '#4de3ff' : threat ? '#ff4d5e' : '#7fd1ff',
        symbol: isHq ? '★' : traced ? '◈' : threat ? '⚠' : CLASS_INFO[s.hero.powers[0].cls].symbol,
        badge: threat ? `T${s.threat.tier}` : `${heroTier(s.hero)}`,
        selected: s === this.selected,
        label: zoomedIn || s === this.selected || traced ? (threat ? s.threat.name : s.hero.name) : undefined,
        alpha: loud ? 1 : 0.7,
        now,
      });
      this.placed.push({ s, sx: x, sy: y });
    }
  }

  /**
   * The hospitals and the airport, named on the map: hospitals quietly, in small grey type, across a few districts'
   * worth of zoom; the airport with a badge, from the district grid out to the whole region. Close in, the buildings
   * speak for themselves.
   */
  private drawLandmarks(ctx: CanvasRenderingContext2D, cam: Camera): void {
    const seed = this.c.worldSeed;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const onScreen = (x: number, y: number): boolean => x >= -100 && y >= -40 && x <= cam.w + 100 && y <= cam.h + 40;
    if (cam.mpp >= 1.5 && cam.mpp <= 12) {
      const names = strings.landmarks.hospitals;
      ctx.font = '500 10px system-ui, sans-serif';
      for (const hp of hospitals(seed)) {
        const p = hospitalSpot(hp);
        const x = cam.sx(p.x);
        const y = cam.sy(p.y);
        if (onScreen(x, y)) outlinedText(ctx, names[hp.name % names.length], x, y, 'rgba(226,230,234,0.78)', 'rgba(0,0,0,0.55)', 2.5);
      }
    }
    const ap = airportSite(seed);
    if (ap && cam.mpp >= 4) {
      const x = cam.sx((ap.x0 + ap.x1) / 2);
      const y = cam.sy((ap.y0 + ap.y1) / 2);
      if (onScreen(x, y)) {
        const r = 8;
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.fillRect(x - r - 1, y - r - 1, 2 * r + 2, 2 * r + 2);
        ctx.fillStyle = '#4f86c6';
        ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        ctx.font = '700 12px "DejaVu Sans", system-ui, sans-serif';
        outlinedText(ctx, '✈', x, y + 1, '#fff', 'rgba(0,0,0,0.4)');
        ctx.font = '600 11px system-ui, sans-serif';
        outlinedText(ctx, strings.landmarks.airport, x, y + r + 9, '#f2f4f8', 'rgba(0,0,0,0.8)');
      }
    }
    ctx.restore();
  }

  /** Each gang's turf: a dashed circle in its colour, labelled when there's room. */
  private drawTurf(ctx: CanvasRenderingContext2D, cam: Camera): void {
    ctx.save();
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    for (const f of this.c.factions) {
      const R = turfRadius(this.c, f) / cam.mpp;
      const x = cam.sx(f.x);
      const y = cam.sy(f.y);
      if (R < 8 || R > 6000 || x + R < 0 || y + R < 0 || x - R > cam.w || y - R > cam.h) continue;
      // Skip circles whose bounding box overlaps the viewport but whose disc does not.
      const nx = Math.max(0, Math.min(cam.w, x)) - x;
      const ny = Math.max(0, Math.min(cam.h, y)) - y;
      if (nx * nx + ny * ny > (R + 2) * (R + 2)) continue;
      const color = ELEMENT_INFO[f.element].color;
      // When the whole viewport sits inside the circle, its dashed rim is completely off-screen.
      const fx = Math.max(Math.abs(x), Math.abs(cam.w - x));
      const fy = Math.max(Math.abs(y), Math.abs(cam.h - y));
      if (fx * fx + fy * fy < (R - 2) * (R - 2)) {
        ctx.fillStyle = withAlpha(color, 0.045);
        ctx.fillRect(0, 0, cam.w, cam.h);
        continue;
      }
      ctx.beginPath();
      ctx.arc(x, y, R, 0, Math.PI * 2);
      ctx.fillStyle = withAlpha(color, 0.045);
      ctx.fill();
      ctx.setLineDash([7, 6]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = withAlpha(color, 0.45);
      ctx.stroke();
      ctx.setLineDash([]);
      const ly = y - R - 4;
      if (R < 24 || ly < -20 || ly > cam.h + 20 || x < -200 || x > cam.w + 200) continue;
      outlinedText(ctx, f.name, x, ly, color, 'rgba(0,0,0,0.75)');
    }
    ctx.restore();
  }

  private hit(p: PointerInfo): CitySighting | null {
    let best: CitySighting | null = null;
    let bd = 20;
    for (const q of this.placed) {
      const d = Math.hypot(q.sx - p.sx, q.sy - p.sy);
      if (d < bd) {
        bd = d;
        best = q.s;
      }
    }
    return best;
  }

  private hitHq(p: PointerInfo): boolean {
    if (this.view.cam.mpp < 0.85) return false;
    const hq = hqSpot(this.c.worldSeed);
    return Math.hypot(this.view.cam.sx(hq.x) - p.sx, this.view.cam.sy(hq.y) - p.sy) < 20;
  }

  onHover(p: PointerInfo | null): boolean {
    const s = p && this.hit(p);
    const overHq = !s && !!p && !railroaded(this.c) && this.hitHq(p);
    const cursor = (s && this.pickable(s)) || overHq ? 'pointer' : '';
    if (this.view.canvas.style.cursor !== cursor) this.view.canvas.style.cursor = cursor;
    return false;
  }

  onClick(p: PointerInfo): void {
    const s = this.hit(p);
    if (s && this.pickable(s)) {
      this.select(s, false);
      return;
    }
    if (!railroaded(this.c) && this.hitHq(p)) {
      const hq = hqSpot(this.c.worldSeed);
      void this.view.flyTo({ x: hq.x, y: hq.y, mpp: 0.35 }, { maxMs: 1400 });
    }
  }

  /** Can this be picked out on the map? While the tutorial is showing you round, only its first fight can. */
  private pickable(s: CitySighting): boolean {
    return !railroaded(this.c) || this.firstFight(s);
  }

  onKey(): boolean {
    return false;
  }

  // ---------------------------------------------------------------- UI

  private build(): HTMLElement {
    const zoom = new ZoomBar(this.view, h('button', { title: hub.regionTip, onclick: () => void this.view.flyTo(this.view.regionView()) }, hub.region));
    const caseBtn = h('button', { class: 'case-btn', 'data-tut': 'caseboard', onclick: () => this.openCaseboard(), title: hub.caseboardTip }, hub.caseboard);
    // The roster, hire, armoury and garage dialogs change things at HQ.
    const changed = () => this.render();
    this.els = {
      top: h('div', { class: 'stats-line' }),
      list: h('div', { class: 'panel sightings' }),
      news: h('div', { class: 'panel news' }),
      card: h('div', { class: 'panel card-panel' }),
      zoom,
      caseBtn,
    };
    return h(
      'div',
      { class: 'hud hub-hud' },
      h(
        'div',
        { class: 'topbar' },
        h('div', { class: 'logo' }, hub.logo),
        this.els.top,
        zoom.el,
        h(
          'div',
          { class: 'topbar-actions' },
          caseBtn,
          h('button', { onclick: () => openRoster(this.c, changed) }, hub.roster),
          h('button', { 'data-tut': 'hire', onclick: () => openHire(this.c, changed), title: hub.hireTip }, hub.hire),
          h('button', { 'data-tut': 'armoury', onclick: () => openArmoury(this.c, changed), title: hub.armouryTip }, hub.armoury),
          h('button', { onclick: () => openGarage(this.c, changed), title: hub.garageTip }, hub.garage),
          h('button', { 'data-tut': 'next-day', onclick: () => this.nextDay(), title: hub.nextDayTip }, hub.nextDay),
          h('button', { class: 'ghost', onclick: () => this.hooks.showHelp() }, hub.help),
          h('button', { class: 'ghost', onclick: () => this.hooks.saves(), title: hub.savesTip }, hub.saves),
        ),
      ),
      h(
        'div',
        { class: 'hud-body' },
        h('div', { class: 'hub-side' }, this.els.list, this.els.news),
        this.els.card,
      ),
    );
  }

  render(): void {
    const c = this.c;
    const out = c.roster.filter((x) => (x.outUntil ?? 0) > c.day).length;
    const busy = c.roster.filter((x) => !!assignedLead(c, x.id)).length;
    const upkeep = totalUpkeep(c);
    const low = c.renown < upkeep || (c.upkeepMissed ?? 0) > 0;
    const openLeads = c.arc?.leads.filter((l) => !l.resolved).length ?? 0;
    const unworked = c.arc?.leads.filter((l) => !l.resolved && !l.assignedHeroId).length ?? 0;
    this.els.caseBtn.textContent = hub.caseboardLeads(openLeads);
    this.els.caseBtn.classList.toggle('has-leads', unworked > 0);

    clear(this.els.top).append(
      h('span', null, hub.day(c.day)),
      h('span', { class: `renown${low ? ' low' : ''}`, title: hub.upkeepTip(upkeep) }, hub.renown(c.renown, upkeep)),
      h('span', null, hub.team(c.roster.length, MAX_ROSTER, out, busy)),
      h('span', { class: 'muted' }, hub.victories(c.victories)),
    );
    this.renderList();
    this.renderNews();
    this.renderCard();
    this.onViewChange();
    this.hooks.changed?.();
    // The map only draws when asked: whatever changed may show on it, damage and all.
    this.view.requestRender();
  }

  private renderList(): void {
    const el = clear(this.els.list);
    const found = this.c.sightings.filter((s) => s.found);
    const traced = found.filter((s): s is ThreatSighting => s.kind === 'threat' && !!s.missionKind).sort((a, b) => b.threat.tier - a.threat.tier);
    const threats = found.filter((s): s is ThreatSighting => s.kind === 'threat' && !s.missionKind).sort((a, b) => b.threat.tier - a.threat.tier);
    const recruits = found.filter((s) => s.kind === 'recruit').sort((a, b) => (a.kind === 'recruit' && b.kind === 'recruit' ? heroTier(b.hero) - heroTier(a.hero) : 0));
    el.append(
      h('div', { class: 'panel-title' }, hub.sightings),
      h('div', { class: 'muted small' }, hub.sightingsIntro(rosterThinker(this.c))),
    );
    if (!found.length) el.append(h('div', { class: 'hint' }, hub.nothingSpotted));
    if (traced.length) el.append(h('div', { class: 'list-head traced-head' }, hub.traced));
    for (const s of traced) {
      el.append(
        h(
          'div',
          { class: `srow threat traced${s.missionKind === 'hq' ? ' hq' : ''}${s === this.selected ? ' sel' : ''}`, onclick: () => this.select(s, true) },
          h('span', { class: `tierchip ${s.missionKind === 'hq' ? 'hq' : 'traced'}` }, hub.tierShort(s.threat.tier)),
          h('span', { class: 'nm' }, s.threat.name),
          h('span', { class: 'muted small' }, hub.daysShort(s.expires - this.c.day + 1)),
        ),
      );
    }
    if (threats.length) el.append(h('div', { class: 'list-head' }, hub.threats));
    for (const s of threats) {
      const f = factionById(this.c, s.factionId);
      el.append(
        h(
          'div',
          { class: `srow threat${s === this.selected ? ' sel' : ''}`, 'data-tut': this.firstFight(s) ? 'job' : undefined, onclick: () => this.select(s, true) },
          h('span', { class: 'tierchip bad', style: f ? { boxShadow: `inset 3px 0 0 ${ELEMENT_INFO[f.element].color}` } : undefined }, hub.tierShort(s.threat.tier)),
          h('span', { class: 'nm' }, s.threat.name),
          h('span', { class: 'muted small' }, hub.daysShort(s.expires - this.c.day + 1)),
        ),
      );
    }
    if (recruits.length) el.append(h('div', { class: 'list-head' }, hub.superhumans));
    for (const s of recruits) {
      if (s.kind !== 'recruit') continue;
      el.append(
        h(
          'div',
          { class: `srow${s === this.selected ? ' sel' : ''}`, onclick: () => this.select(s, true) },
          h('span', { class: 'tierchip' }, String(heroTier(s.hero))),
          h('span', { class: 'nm' }, s.hero.name),
          h('span', { class: 'muted small' }, `◆${s.cost}`),
        ),
      );
    }
  }

  private renderNews(): void {
    const el = clear(this.els.news);
    const items = this.c.news.slice(-12).reverse();
    el.append(h('div', { class: 'panel-title' }, hub.news));
    if (!items.length) el.append(h('div', { class: 'muted small' }, hub.quiet));
    for (const n of items) {
      const at = n.x !== undefined;
      el.append(
        h(
          'div',
          { class: `news-row tone-${n.tone}${at ? ' go' : ''}`, title: at ? hub.showOnMap : undefined, onclick: () => this.showNews(n) },
          h('span', { class: 'news-day' }, hub.dayShort(n.day)),
          h('span', null, n.text),
        ),
      );
    }
  }

  private showNews(n: NewsItem): void {
    if (n.x === undefined || n.y === undefined) return;
    void this.view.flyTo({ x: n.x, y: n.y, mpp: Math.min(this.view.cam.mpp, 12) });
  }

  private select(s: CitySighting, fly: boolean): void {
    this.selected = s;
    this.renderList();
    this.renderCard();
    if (fly) this.lookAt(s);
  }

  /** Fly the map to a sighting, close enough to see its presence. */
  lookAt(s: CitySighting): void {
    const sig = sightingSignature(s, this.c);
    const mpp = Math.min(this.view.cam.mpp, Math.max(1, (sig * spotBoost(this.c)) / (PRESENCE_PX * 2.5)));
    void this.view.flyTo({ x: s.x, y: s.y, mpp });
  }

  private renderCard(): void {
    const el = clear(this.els.card);
    const s = this.selected;
    el.classList.toggle('empty', !s);
    if (!s) return;
    const close = h('button', { class: 'close ghost', 'data-tut': 'close', onclick: () => { this.selected = null; this.renderCard(); this.renderList(); } }, '×');
    if (s.kind === 'recruit') {
      const full = this.c.roster.length >= MAX_ROSTER;
      const poor = this.c.renown < s.cost;
      const keep = dailyUpkeep(s.hero);
      el.append(
        close,
        heroCard(s.hero, {
          footer: [
            h('button', { class: 'primary', disabled: full || poor, onclick: () => this.recruit(s) }, hub.recruit(s.cost)),
            h('span', { class: 'muted small' }, hub.upkeep(keep)),
            h('span', { class: 'muted small' }, full ? hub.rosterFull : poor ? hub.notEnoughRenown : hub.leavesIn(s.expires - this.c.day + 1)),
          ],
        }),
      );
      return;
    }
    const t = s.threat;
    const superhumans = t.members.filter((m) => !m.mook);
    const goons = t.members.length - superhumans.length;
    const intel = rosterThinker(this.c) >= t.tier - 2;
    const f = factionById(this.c, s.factionId);
    const boss = f && villainById(this.c, f.leaderId);
    const isTraced = !!s.missionKind;
    const isHq = s.missionKind === 'hq';
    el.append(
      close,
      h(
        'div',
        { class: `threat-card${isTraced ? ' traced-card' : ''}${isHq ? ' hq-card' : ''}` },
        s.missionLabel ? h('div', { class: `mission-badge${isHq ? ' hq' : ''}` }, `◈ ${s.missionLabel}`) : null,
        h('div', { class: 'hero-head' }, h('div', { class: `emblem ${isHq ? 'hq' : isTraced ? 'traced' : 'bad'}` }, isHq ? '★' : isTraced ? '◈' : '⚠'), h('div', null, h('div', { class: 'hero-name' }, t.name), h('div', { class: 'muted small' }, t.desc)), h('div', { class: 'tier bad', title: strings.ratings[t.tier] }, h('small', null, hub.threat), String(t.tier))),
        s.intelNote ? h('div', { class: 'intel-note small' }, s.intelNote) : null,
        f
          ? h('div', { class: 'gang-line small', style: { '--c': ELEMENT_INFO[f.element].color } }, h('span', { class: 'swatch' }), h('b', null, f.name), hub.gang(boss ? boss.hero.name : null, f.notoriety, f.goons))
          : null,
        h('div', { class: 'small' }, hub.crew(superhumans.length, goons, t.reward)),
        superhumans.length ? h('div', { class: 'intel' }, superhumans.map((m) => this.crewRow(m, intel))) : null,
        h(
          'div',
          { class: 'muted small' },
          !intel ? hub.needThinker : rosterThinker(this.c) ? hub.briefed : hub.smallTime,
        ),
        h('div', { class: 'card-foot' }, h('button', { class: 'primary', 'data-tut': this.firstFight(s) ? 'deploy' : undefined, onclick: () => this.deploy(s) }, hub.deploy), h('span', { class: 'muted small' }, hub.goneIn(s.expires - this.c.day + 1))),
      ),
    );
  }

  /** One superhuman in a crew, with what you know about them. */
  private crewRow(m: Hero, intel: boolean): HTMLElement {
    const v = villainById(this.c, m.id);
    const known = intel ? m.powers : m.powers.filter((p) => v?.known.includes(p.id));
    const notes = [
      v && isLeader(this.c, v) ? hub.boss : '',
      v?.beaten ? hub.putAway(v.beaten) : '',
      m.health !== undefined ? hub.stillHurt(Math.round(m.health * 100)) : '',
    ].filter(Boolean);
    return h(
      'div',
      { class: 'subrow' },
      h('span', { class: 'tierchip bad' }, String(heroTier(m))),
      h('b', null, m.name),
      known.map((p) => powerChip(p)),
      known.length < m.powers.length ? powerChip(m.powers[0], { unknown: true }) : null,
      notes.length ? h('span', { class: 'muted small' }, notes.join(' · ')) : null,
    );
  }

  /** Is this the tutorial's first fight? */
  private firstFight(s: CitySighting): boolean {
    return s.id === this.c.tutorial?.jobId;
  }

  private recruit(s: CitySighting): void {
    if (s.kind !== 'recruit' || this.c.renown < s.cost || this.c.roster.length >= MAX_ROSTER) return;
    this.c.renown -= s.cost;
    this.c.roster.push(s.hero);
    this.c.sightings = this.c.sightings.filter((x) => x !== s);
    this.selected = null;
    save(this.c);
    toast(hub.joins(s.hero.name), 'good');
    this.render();
  }

  private nextDay(): void {
    const spotted = advanceDay(this.c);
    if (this.selected && !this.c.sightings.includes(this.selected)) this.selected = null;
    save(this.c);
    const today = this.c.news.filter((n) => n.day === this.c.day);
    const threats = spotted.filter((s): s is ThreatSighting => s.kind === 'threat');
    const superhumans = spotted.filter((s): s is RecruitSighting => s.kind === 'recruit');
    toast(hub.newDay(this.c.day, spotted.length > 0));
    if (threats.length) toast(hub.threatsSpotted(threats.map((s) => hub.threatSpotted(s.threat.name, s.threat.tier))), 'warn');
    if (superhumans.length) toast(hub.superhumansSpotted(superhumans.map((s) => hub.superhumanSpotted(s.hero.name, heroTier(s.hero)))), 'good');
    for (const n of today.slice(-3)) toast(n.text, n.tone === 'good' ? 'good' : n.tone === 'bad' ? 'warn' : 'info', 5000);
    this.render();
  }

  /** Pick a squad to send after `s`, and send them. */
  private deploy(s: ThreatSighting): void {
    chooseSquad(this.c, s, (squad, rides) => this.hooks.startBattle(s, squad, rides), () => this.render());
  }

  private openCaseboard(): void {
    openCaseboard(this.c, {
      flyTo: (x, y, mpp = 16) => void this.view.flyTo({ x, y, mpp }),
      fitBounds: (x0, y0, x1, y1) => void this.view.flyTo(this.view.cam.fit(x0, y0, x1, y1, 60)),
      selectSighting: (s) => this.select(s, true),
      onChanged: () => this.render(),
    });
  }
}

