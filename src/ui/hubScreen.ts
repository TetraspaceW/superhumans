import { ELEMENT_INFO } from '../core/elements';
import { CLASS_INFO, RATING_LABELS } from '../core/powers';
import { heroTier, type Hero } from '../core/generate';
import { GRID_LEVELS, formatMeters } from '../core/scale';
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
import type { Camera } from '../render/camera';
import { DamageLayer } from '../render/damage';
import { FieldLayer, fieldsMove } from '../render/fields';
import { pulseArea } from '../render/pulse';
import { withAlpha } from '../render/effects';
import type { MapView, PointerInfo, Scene } from '../render/mapview';
import { drawToken } from '../render/tokens';
import { heroCard, powerChip } from './cards';
import { openCaseboard } from './caseboard';
import { clear, h, toast } from './dom';
import { chooseSquad, openArmoury, openGarage, openHire, openRoster } from './hq';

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
  private els!: { top: HTMLElement; list: HTMLElement; news: HTMLElement; card: HTMLElement; zoom: HTMLElement; caseBtn: HTMLButtonElement };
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
  private presenceShows(s: CitySighting): boolean {
    if (s.kind === 'threat' && s.missionKind) return true;
    return (sightingSignature(s, this.c) / this.view.cam.mpp) * spotBoost(this.c) >= PRESENCE_PX;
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
    return fieldsMove(this.scars().city.ground);
  }

  craters(): Crater[] {
    return this.scars().craters;
  }

  onViewChange(): void {
    const lvl = this.view.gridLevel().level;
    for (const btn of this.els.zoom.querySelectorAll<HTMLButtonElement>('button[data-level]')) {
      btn.classList.toggle('active', Number(btn.dataset.level) === lvl);
    }
  }

  drawGround(ctx: CanvasRenderingContext2D, v: MapView, now: number): void {
    const city = this.scars().city;
    this.damage.draw(ctx, v.cam, city, city.hits.length, v.plans());
    this.ground.draw(ctx, v.cam, city, now);
  }

  drawWorld(ctx: CanvasRenderingContext2D, v: MapView, now: number): void {
    const cam = v.cam;
    this.drawTurf(ctx, cam);
    drawToken(ctx, cam.sx(0), cam.sy(0), { r: 15, fill: '#3a4a66', ring: '#9fd0ff', symbol: '⌂', square: true, label: 'HQ' });
    this.placed = [];
    for (const s of this.c.sightings) {
      if (!s.found) continue;
      const loud = this.presenceShows(s);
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
      ctx.lineWidth = 3;
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.strokeText(f.name, x, ly);
      ctx.fillStyle = color;
      ctx.fillText(f.name, x, ly);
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

  onHover(p: PointerInfo | null): void {
    const s = p && this.hit(p);
    this.view.canvas.style.cursor = s && this.pickable(s) ? 'pointer' : '';
  }

  onClick(p: PointerInfo): void {
    const s = this.hit(p);
    if (s && this.pickable(s)) this.select(s, false);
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
    const zoom = h(
      'div',
      { class: 'zoombar' },
      GRID_LEVELS.map((g) => h('button', { 'data-level': g.level, title: `${g.name} (key ${g.level + 1})`, onclick: () => void this.view.zoomToLevel(g.level) }, formatMeters(g.size))),
      h('button', { title: 'Whole region', onclick: () => void this.view.flyTo(this.view.regionView()) }, 'Region'),
    );
    const caseBtn = h('button', { class: 'case-btn', 'data-tut': 'caseboard', onclick: () => this.openCaseboard(), title: 'Caseboard, leads, gangs, and villains' }, 'Caseboard');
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
        h('div', { class: 'logo' }, 'SUPERHUMANS'),
        this.els.top,
        zoom,
        h(
          'div',
          { class: 'topbar-actions' },
          caseBtn,
          h('button', { onclick: () => openRoster(this.c, changed) }, 'Roster'),
          h('button', { 'data-tut': 'hire', onclick: () => openHire(this.c, changed), title: 'People looking for work' }, 'Hire'),
          h('button', { 'data-tut': 'armoury', onclick: () => openArmoury(this.c, changed), title: "Buy and manage equipment" }, 'Armoury'),
          h('button', { onclick: () => openGarage(this.c, changed), title: 'Vehicles to get the squad to the fight' }, 'Garage'),
          h('button', { 'data-tut': 'next-day', onclick: () => this.nextDay(), title: 'Pass the rest of the day' }, 'Next day ▸'),
          h('button', { class: 'ghost', onclick: () => this.hooks.showHelp() }, 'Help'),
          h('button', { class: 'ghost', onclick: () => this.hooks.saves(), title: 'Save the game to a slot, load another, or start a new one' }, 'Save / load'),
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
    const notes = [out ? `${out} laid up` : '', busy ? `${busy} on leads` : ''].filter(Boolean).join(', ');
    const openLeads = c.arc?.leads.filter((l) => !l.resolved).length ?? 0;
    const unworked = c.arc?.leads.filter((l) => !l.resolved && !l.assignedHeroId).length ?? 0;
    this.els.caseBtn.textContent = openLeads ? `Caseboard (${openLeads})` : 'Caseboard';
    this.els.caseBtn.classList.toggle('has-leads', unworked > 0);

    clear(this.els.top).append(
      h('span', null, `Day ${c.day}`),
      h('span', { class: `renown${low ? ' low' : ''}`, title: `Daily retention cost: ◆ ${upkeep}/day` }, `◆ ${c.renown}${upkeep ? ` (−${upkeep}/d)` : ''}`),
      h('span', null, `${c.roster.length}/${MAX_ROSTER} on team${notes ? ` (${notes})` : ''}`),
      h('span', { class: 'muted' }, `${c.victories} victories`),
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
      h('div', { class: 'panel-title' }, 'Sightings'),
      h('div', { class: 'muted small' }, `Supercriminal activity in the city.${rosterThinker(this.c) ? ` Your Thinker (${rosterThinker(this.c)}) is using their powers to search.` : ''}`),
    );
    if (!found.length) el.append(h('div', { class: 'hint' }, 'Nothing spotted yet. Let a day pass and look again.'));
    if (traced.length) el.append(h('div', { class: 'list-head traced-head' }, 'Traced Operations'));
    for (const s of traced) {
      el.append(
        h(
          'div',
          { class: `srow threat traced${s.missionKind === 'hq' ? ' hq' : ''}${s === this.selected ? ' sel' : ''}`, onclick: () => this.select(s, true) },
          h('span', { class: `tierchip ${s.missionKind === 'hq' ? 'hq' : 'traced'}` }, `T${s.threat.tier}`),
          h('span', { class: 'nm' }, s.threat.name),
          h('span', { class: 'muted small' }, `${s.expires - this.c.day + 1}d`),
        ),
      );
    }
    if (threats.length) el.append(h('div', { class: 'list-head' }, 'Threats'));
    for (const s of threats) {
      const f = factionById(this.c, s.factionId);
      el.append(
        h(
          'div',
          { class: `srow threat${s === this.selected ? ' sel' : ''}`, 'data-tut': this.firstFight(s) ? 'job' : undefined, onclick: () => this.select(s, true) },
          h('span', { class: 'tierchip bad', style: f ? { boxShadow: `inset 3px 0 0 ${ELEMENT_INFO[f.element].color}` } : undefined }, `T${s.threat.tier}`),
          h('span', { class: 'nm' }, s.threat.name),
          h('span', { class: 'muted small' }, `${s.expires - this.c.day + 1}d`),
        ),
      );
    }
    if (recruits.length) el.append(h('div', { class: 'list-head' }, 'Superhumans'));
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
    el.append(h('div', { class: 'panel-title' }, 'City news'));
    if (!items.length) el.append(h('div', { class: 'muted small' }, 'Quiet so far.'));
    for (const n of items) {
      const at = n.x !== undefined;
      el.append(
        h(
          'div',
          { class: `news-row tone-${n.tone}${at ? ' go' : ''}`, title: at ? 'Show on the map' : undefined, onclick: () => this.showNews(n) },
          h('span', { class: 'news-day' }, `D${n.day}`),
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
            h('button', { class: 'primary', disabled: full || poor, onclick: () => this.recruit(s) }, `Recruit · ◆ ${s.cost}`),
            h('span', { class: 'muted small' }, `Upkeep ◆ ${keep}/d`),
            h('span', { class: 'muted small' }, full ? 'Roster full' : poor ? 'Not enough renown' : `Leaves in ${s.expires - this.c.day + 1}d.`),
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
        h('div', { class: 'hero-head' }, h('div', { class: `emblem ${isHq ? 'hq' : isTraced ? 'traced' : 'bad'}` }, isHq ? '★' : isTraced ? '◈' : '⚠'), h('div', null, h('div', { class: 'hero-name' }, t.name), h('div', { class: 'muted small' }, t.desc)), h('div', { class: 'tier bad', title: RATING_LABELS[t.tier] }, h('small', null, 'threat'), String(t.tier))),
        s.intelNote ? h('div', { class: 'intel-note small' }, s.intelNote) : null,
        f
          ? h('div', { class: 'gang-line small', style: { '--c': ELEMENT_INFO[f.element].color } }, h('span', { class: 'swatch' }), h('b', null, f.name), ` · run by ${boss ? boss.hero.name : 'nobody'} · notoriety ${f.notoriety} · ~${f.goons} goons on the payroll`)
          : null,
        h('div', { class: 'small' }, `${superhumans.length} superhuman${superhumans.length === 1 ? '' : 's'}${goons ? ` and ${goons} armed goon${goons === 1 ? '' : 's'}` : ''}. Reward ◆ ${t.reward}.`),
        superhumans.length ? h('div', { class: 'intel' }, superhumans.map((m) => this.crewRow(m, intel))) : null,
        h(
          'div',
          { class: 'muted small' },
          !intel
            ? "A Thinker with a higher rating could reveal more powers."
            : rosterThinker(this.c)
              ? 'Your Thinker has briefed you on all their powers.'
              : 'Small-time: their powers are common knowledge.',
        ),
        h('div', { class: 'card-foot' }, h('button', { class: 'primary', 'data-tut': this.firstFight(s) ? 'deploy' : undefined, onclick: () => this.deploy(s) }, 'Deploy squad…'), h('span', { class: 'muted small' }, `Gone in ${s.expires - this.c.day + 1} day(s).`)),
      ),
    );
  }

  /** One superhuman in a crew, with what you know about them. */
  private crewRow(m: Hero, intel: boolean): HTMLElement {
    const v = villainById(this.c, m.id);
    const known = intel ? m.powers : m.powers.filter((p) => v?.known.includes(p.id));
    const notes = [
      v && isLeader(this.c, v) ? 'gang boss' : '',
      v?.beaten ? `put away ${v.beaten}×` : '',
      m.health !== undefined ? `still hurt (${Math.round(m.health * 100)}%)` : '',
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
    toast(`${s.hero.name} joins your team!`, 'good');
    this.render();
  }

  private nextDay(): void {
    const spotted = advanceDay(this.c);
    if (this.selected && !this.c.sightings.includes(this.selected)) this.selected = null;
    save(this.c);
    const today = this.c.news.filter((n) => n.day === this.c.day);
    const threats = spotted.filter((s): s is ThreatSighting => s.kind === 'threat');
    const superhumans = spotted.filter((s): s is RecruitSighting => s.kind === 'recruit');
    toast(`Day ${this.c.day}.${spotted.length ? '' : ' Nothing new spotted.'}`);
    if (threats.length) toast(`Threat${threats.length > 1 ? 's' : ''} spotted: ${threats.map((s) => `${s.threat.name} (threat ${s.threat.tier})`).join(', ')}`, 'warn');
    if (superhumans.length) toast(`Spotted ${superhumans.length > 1 ? 'superhumans' : 'a superhuman'}: ${superhumans.map((s) => `${s.hero.name} (tier ${heroTier(s.hero)})`).join(', ')}`, 'good');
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

