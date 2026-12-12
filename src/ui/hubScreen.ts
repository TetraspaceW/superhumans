import { ELEMENT_INFO } from '../core/elements';
import { CLASS_INFO, RATING_LABELS, type Power } from '../core/powers';
import { GEAR, GEAR_TYPES, gearCost, gearKind, gearPower, heroTier, type Hero } from '../core/generate';
import { GRID_LEVELS, ROUND_SECONDS, formatMeters, moveRange } from '../core/scale';
import { FOR_SALE, VEHICLES, vehicleSpeed, type VehicleKind } from '../core/vehicles';
import { runningAt } from '../battle/rules';
import type { CityState } from '../battle/structures';
import type { Crater } from '../battle/types';
import { assignedLead } from '../campaign/arcs';
import { GOGGLES, gogglesFor, railroaded } from '../campaign/tutorial';
import { cityToday, liveCraters } from '../campaign/damage';
import {
  ARMOURY, MAX_KIT, MAX_ROSTER, MAX_SQUAD, advanceDay, allKit, buyGear, buyVehicle, canCarry, dailyUpkeep, defaultRides, defaultSquad, dismissMember,
  fitToFight, gearCountsByName, gearCountsByType, hireHuman, kitFor, rosterThinker, save, seatsIn,
  sightingSignature, spotBoost, totalUpkeep, unequippedKit,
  type Campaign, type CitySighting, type GearCount, type Hire, type KitRef, type OwnedVehicle, type RecruitSighting, type ThreatSighting,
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
import { clear, h, modal, toast } from './dom';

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

/** A superhuman's condition, or null if they're fighting fit and unhurt. */
function condition(c: Campaign, hero: Hero): HTMLElement | null {
  if ((hero.outUntil ?? 0) > c.day) return h('span', { class: 'cond out' }, `laid up until day ${hero.outUntil}`);
  const lead = assignedLead(c, hero.id);
  if (lead) return h('span', { class: 'cond work', title: `Analysing "${lead.title}" — off combat duty` }, 'analysing lead');
  if (hero.health !== undefined) return h('span', { class: 'cond hurt' }, `wounded · ${Math.round(hero.health * 100)}% HP`);
  return null;
}

/** "100 m a round (90 km/h) · 4 seats · armour 3" */
const vehicleStats = (k: VehicleKind): string =>
  `${formatMeters(vehicleSpeed(k))} a round (${k.kmh} km/h) · ${k.seats} seats · armour ${k.armour}${k.air ? ' · flies' : ''}`;

/** A vehicle's condition, or null if it's good as new. */
const dents = (v: OwnedVehicle): HTMLElement | null => {
  const notes = [v.health !== undefined ? `damaged · ${Math.round(v.health * 100)}%` : '', v.wear ? `running at ${Math.round(runningAt(v.wear) * 100)}%` : ''];
  return v.health === undefined && !v.wear ? null : h('span', { class: 'cond hurt' }, notes.filter(Boolean).join(' · '));
};

const formatTypeCount = (n: GearCount): string =>
  n.total === 0 ? '0 owned' : n.unequipped ? `${n.total} owned · ${n.unequipped} unequipped` : `${n.total} owned · all equipped`;

const formatItemCount = (n: GearCount): string =>
  n.total === 0 ? '0 owned' : n.unequipped ? `${n.total} owned (${n.unequipped} unequipped)` : `${n.total} owned`;

/** Group kit items by equipment type (Firearms, Melee, Grenades, Armour, Thermal goggles, Drones), with Tinker gadgets last. */
function groupKit(items: KitRef[]): [string, KitRef[]][] {
  const groups: [string, KitRef[]][] = [];
  for (const t of GEAR_TYPES) {
    const matched = items.filter((k) => !k.tinker && k.item.gear && gearKind(k.item.gear)?.type === t.id);
    if (matched.length) groups.push([t.label, matched]);
  }
  const gadgets = items.filter((k) => k.tinker);
  if (gadgets.length) groups.push(['Gadgets', gadgets]);
  return groups;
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
  /** Kit being dragged from one person to another. */
  private dragging: Power | null = null;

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
          h('button', { onclick: () => this.openRoster() }, 'Roster'),
          h('button', { 'data-tut': 'hire', onclick: () => this.openHire(), title: 'People looking for work' }, 'Hire'),
          h('button', { 'data-tut': 'armoury', onclick: () => this.openArmoury(), title: "Buy and manage equipment" }, 'Armoury'),
          h('button', { onclick: () => this.openGarage(), title: 'Vehicles to get the squad to the fight' }, 'Garage'),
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
        h('div', { class: 'card-foot' }, h('button', { class: 'primary', 'data-tut': this.firstFight(s) ? 'deploy' : undefined, onclick: () => this.chooseSquad(s) }, 'Deploy squad…'), h('span', { class: 'muted small' }, `Gone in ${s.expires - this.c.day + 1} day(s).`)),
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

  private hire(x: Hire): void {
    if (!hireHuman(this.c, x)) return;
    save(this.c);
    toast(`${x.hero.name} joins your team!`, 'good');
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

  private chooseSquad(s: ThreatSighting): void {
    const fit = this.c.roster.filter((x) => fitToFight(this.c, x));
    const picked = new Set<string>(defaultSquad(this.c).map((x) => x.id));
    // Until you choose for yourself, the squad takes the fastest vehicles that seat everyone.
    let rides = new Set(defaultRides(this.c, picked.size).map((v) => v.id));
    let ridesChosen = false;
    const body = h('div');
    const dlg = modal(body, { wide: true });
    const draw = () => {
      if (!ridesChosen) rides = new Set(defaultRides(this.c, picked.size).map((v) => v.id));
      // The fastest fill up first.
      const taking = this.c.vehicles.filter((v) => rides.has(v.id)).sort((a, b) => VEHICLES[b.model].kmh - VEHICLES[a.model].kmh);
      const seats = seatsIn(taking);
      const kit = allKit(this.c);
      clear(body).append(
        h('h2', null, `Deploy against ${s.threat.name}`),
        h(
          'div',
          { class: 'muted' },
          fit.length
            ? `Threat ${s.threat.tier} — ${RATING_LABELS[s.threat.tier]}. Pick up to ${MAX_SQUAD} heroes. Equip gadgets and equipment by dragging and dropping.`
            : 'Nobody is available to deploy (everyone is laid up or analysing leads).',
        ),
        h(
          'div',
          { class: 'squad-pick' },
          this.c.roster.map((hero) => {
            const out = !fitToFight(this.c, hero);
            const row = h(
              'div',
              {
                class: `pick${picked.has(hero.id) ? ' on' : ''}${out ? ' out' : ''}`,
                onclick: () => {
                  if (out) return;
                  if (picked.has(hero.id)) picked.delete(hero.id);
                  else if (picked.size < MAX_SQUAD) picked.add(hero.id);
                  draw();
                },
              },
              h('div', { class: 'pick-head' }, h('span', { class: 'tierchip' }, String(heroTier(hero))), h('b', null, hero.name), condition(this.c, hero)),
              h('div', { class: 'chips' }, hero.powers.map((p) => powerChip(p)), kitFor(this.c, hero.id).map((g) => this.carryable(powerChip(g), g))),
            );
            return this.dropZone(row, hero.id, draw);
          }),
        ),
        this.unequippedTray(kit, draw),
        h('div', { class: 'list-head' }, 'Vehicles'),
        h('div', { class: `small${picked.size > seats ? ' bad' : ' muted'}` }, `${seats} seat${seats === 1 ? '' : 's'} for ${picked.size}.${picked.size > seats ? ` ${picked.size - seats} will go on foot: ${formatMeters(moveRange(0))} a round, unless they have powers.` : ''}`),
        this.c.vehicles.length
          ? h(
              'div',
              { class: 'squad-pick' },
              this.c.vehicles.map((v) => {
                const k = VEHICLES[v.model];
                return h(
                  'div',
                  {
                    class: `pick${rides.has(v.id) ? ' on' : ''}`,
                    onclick: () => {
                      ridesChosen = true;
                      if (rides.has(v.id)) rides.delete(v.id);
                      else rides.add(v.id);
                      draw();
                    },
                  },
                  h('div', { class: 'pick-head' }, h('span', { class: 'vicon' }, k.icon), h('b', null, v.name), dents(v)),
                  h('div', { class: 'muted small' }, vehicleStats(k)),
                );
              }),
            )
          : h('div', { class: 'hint' }, 'No vehicles: everyone goes on foot. Buy one in the Garage.'),
        h(
          'div',
          { class: 'card-foot' },
          h('button', { class: 'primary', 'data-tut': this.firstFight(s) ? 'deploy' : undefined, disabled: picked.size === 0, onclick: () => { dlg.close(); this.hooks.startBattle(s, this.c.roster.filter((x) => picked.has(x.id)), taking); } }, `Deploy ${picked.size}`),
          h('button', { class: 'ghost', 'data-tut': 'close', onclick: () => dlg.close() }, 'Cancel'),
        ),
      );
    };
    draw();
  }

  openCaseboard(initialTab: 'board' | 'underworld' | 'archive' = 'board'): void {
    openCaseboard(
      this.c,
      {
        flyTo: (x, y, mpp = 16) => void this.view.flyTo({ x, y, mpp }),
        fitBounds: (x0, y0, x1, y1) => void this.view.flyTo(this.view.cam.fit(x0, y0, x1, y1, 60)),
        selectSighting: (s) => this.select(s, true),
        onChanged: () => this.render(),
      },
      initialTab,
    );
  }

  openRoster(): void {
    const body = h('div');
    const dlg = modal(body, { wide: true });
    const draw = () => {
      const kit = allKit(this.c);
      const upkeep = totalUpkeep(this.c);
      clear(body).append(
        h(
          'div',
          { class: 'armoury-top' },
          h('h2', null, `Roster (${this.c.roster.length}/${MAX_ROSTER})`),
          h('span', { class: 'renown' }, `Total Upkeep: ◆ ${upkeep}/day`),
        ),
        h('div', { class: 'muted small' }),
        this.unequippedTray(kit, draw),
        h(
          'div',
          { class: 'roster-grid' },
          this.c.roster.map((hero) => {
            const card = heroCard(hero, {
              equipped: kit.filter((k) => k.holderId === hero.id && k.tinker !== hero).map((k) => k.item),
              kitChip: (g) => this.carryable(powerChip(g), g),
              gadgetExtra: (g) => {
                const ref = kit.find((k) => k.item.id === g.id);
                if (!ref || ref.holderId === hero.id) return null;
                const holder = ref.holderId ? this.c.roster.find((r) => r.id === ref.holderId)?.name : null;
                return h('span', { class: 'muted small' }, holder ? `carried by ${holder}` : 'in the armoury');
              },
              footer: [
                h('span', { class: 'muted small' }, `Upkeep: ◆ ${dailyUpkeep(hero)}/day`),
                condition(this.c, hero),
                this.c.roster.length > 1
                  ? h('button', { class: 'ghost small', onclick: () => { dismissMember(this.c, hero); save(this.c); draw(); this.render(); } }, 'Dismiss')
                  : null,
              ],
            });
            return this.dropZone(card, hero.id, draw);
          }),
        ),
        h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => dlg.close() }, 'Close')),
      );
    };
    draw();
  }

  /** Unequipped kit sitting in the armoury, grouped by type, draggable onto heroes and accepting drops to unequip. */
  private unequippedTray(kit: KitRef[], redraw: () => void): HTMLElement {
    const idle = unequippedKit(this.c, kit);
    const groups = groupKit(idle);
    const tray = h(
      'div',
      { class: 'unequipped-tray' },
      h(
        'div',
        { class: 'unequipped-head' },
        h('span', { class: 'unequipped-title' }, idle.length ? `Unequipped equipment (${idle.length})` : 'Unequipped equipment'),
        h('span', { class: 'muted small' }, kit.length ? 'Drag and drop to equip.' : 'Buy equipment in the Armoury.'),
      ),
      groups.length
        ? groups.map(([label, items]) =>
            h(
              'div',
              { class: 'unequipped-group' },
              h('span', { class: 'unequipped-label muted small' }, label),
              h('div', { class: 'chips' }, items.map((k) => this.carryable(powerChip(k.item), k.item))),
            ),
          )
        : h('div', { class: 'muted small' }, kit.length ? 'All equipment is currently equipped to heroes.' : 'None yet.'),
    );
    return this.dropZone(tray, ARMOURY, redraw);
  }

  /** Let a gadget or piece of equipment be picked up and dragged to someone else. */
  private carryable<T extends HTMLElement>(el: T, item: Power): T {
    el.draggable = true;
    el.classList.add('draggable');
    el.addEventListener('dragstart', (e) => {
      e.stopPropagation();
      this.dragging = item;
      e.dataTransfer?.setData('text/plain', item.id);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      el.classList.add('dragging');
    });
    el.addEventListener('dragend', () => {
      this.dragging = null;
      el.classList.remove('dragging');
      for (const z of document.querySelectorAll('.drop-ok, .drop-no')) z.classList.remove('drop-ok', 'drop-no');
    });
    return el;
  }

  /** Make `el` take dropped kit for `to` (a hero id, or ARMOURY to unequip), if it fits. */
  private dropZone<T extends HTMLElement>(el: T, to: string, redraw: () => void): T {
    const mark = (ok: boolean | null) => {
      el.classList.toggle('drop-ok', ok === true);
      el.classList.toggle('drop-no', ok === false);
    };
    const currentHolder = (item: Power): string => allKit(this.c).find((k) => k.item === item)?.holderId ?? ARMOURY;
    el.addEventListener('dragover', (e) => {
      if (!this.dragging) return;
      if (currentHolder(this.dragging) === to) return;
      const ok = to === ARMOURY || canCarry(this.c, to, this.dragging);
      mark(ok);
      if (!ok) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    });
    el.addEventListener('dragleave', (e) => {
      if (!el.contains(e.relatedTarget as Node | null)) mark(null);
    });
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      mark(null);
      const item = this.dragging;
      this.dragging = null;
      if (!item || currentHolder(item) === to) return;
      if (to !== ARMOURY && !canCarry(this.c, to, item)) return;
      this.c.equip[item.id] = to;
      save(this.c);
      redraw();
      this.render();
    });
    return el;
  }

  /** Who carries a gadget or a piece of equipment: anyone whose hands aren't full, or nobody. */
  private holderSelect(k: KitRef, kit: KitRef[], redraw: () => void): HTMLElement {
    const choose = (e: Event) => {
      const to = (e.target as HTMLSelectElement).value;
      if (to === ARMOURY || canCarry(this.c, to, k.item, kit)) {
        this.c.equip[k.item.id] = to;
        save(this.c);
      }
      redraw();
      this.render();
    };
    // The tutorial says who to give the goggles to, and they can go to nobody else.
    const counselled = this.c.tutorial?.step === 'gear' && k.item.gear === GOGGLES ? gogglesFor(this.c)?.id : undefined;
    return h(
      'select',
      { class: 'equip', 'data-tut': k.item.gear === GOGGLES ? 'goggles' : undefined, title: 'Who carries this', onchange: choose },
      h('option', { value: ARMOURY, selected: k.holderId === null, disabled: !!counselled }, 'In the armoury'),
      this.c.roster.map((r) => {
        const fits = canCarry(this.c, r.id, k.item, kit);
        return h('option', { value: r.id, selected: r.id === k.holderId, disabled: !fits || (!!counselled && r.id !== counselled) }, `→ ${r.name}${fits ? '' : ' (hands full)'}`);
      }),
    );
  }

  /** Equipment for sale grouped by type with owned counts, plus who is carrying your kit. */
  openArmoury(): void {
    const body = h('div');
    const dlg = modal(body, { wide: true });
    const draw = () => {
      const kit = allKit(this.c);
      const byType = gearCountsByType(this.c, kit);
      const byName = gearCountsByName(this.c, kit);
      const ownedGroups = groupKit(kit);
      clear(body).append(
        h(
          'div',
          { class: 'armoury-top' },
          h('h2', null, 'Armoury'),
          h('span', { class: 'renown' }, `◆ ${this.c.renown} renown`),
        ),
        h(
          'div',
          { class: 'muted' },
          `Equipment is bought, not built, so anyone can carry it, superhumans included. Everyone can carry ${MAX_KIT} pieces of kit (equipment, or someone else's gadgets), or all of their own gadgets if they're a Tinker with more than that.`,
        ),
        h(
          'div',
          { class: 'armoury-groups' },
          GEAR_TYPES.map((type) => {
            const tc = byType[type.id];
            const items = GEAR.filter((g) => g.type === type.id);
            return h(
              'div',
              { class: 'armoury-group' },
              h(
                'div',
                { class: 'armoury-group-head' },
                h('span', { class: 'armoury-type' }, type.label),
                h('span', { class: `gear-count small${tc.total ? '' : ' muted'}` }, formatTypeCount(tc)),
              ),
              items.map((g) => {
                const cost = gearCost(g);
                const ic = byName[g.name] ?? { total: 0, unequipped: 0 };
                const buy = () => {
                  if (!buyGear(this.c, g.name)) return;
                  save(this.c);
                  toast(`Bought: ${g.name}`, 'good');
                  this.render();
                  draw();
                };
                return h(
                  'div',
                  { class: `subrow armoury-row${this.c.tutorial?.step === 'gear' && g.name === GOGGLES ? ' recommended' : ''}` },
                  powerChip(gearPower(g, g.name)),
                  h('span', { class: 'muted small' }, g.desc),
                  h('span', { class: `gear-count small${ic.total ? '' : ' muted'}` }, formatItemCount(ic)),
                  h('button', { class: 'small', 'data-tut': g.name === GOGGLES ? 'buy-goggles' : undefined, disabled: this.c.renown < cost, onclick: buy }, `Buy · ◆ ${cost}`),
                );
              }),
            );
          }),
        ),
        h(
          'div',
          { class: 'armoury-kit' },
          h('div', { class: 'list-head' }, `Your kit (${kit.length})`),
          ownedGroups.length
            ? ownedGroups.map(([label, items]) =>
                h(
                  'div',
                  { class: 'armoury-kit-group' },
                  h('div', { class: 'sublabel' }, `${label} (${items.length})`),
                  items.map((k) =>
                    h('div', { class: 'subrow' }, powerChip(k.item), h('span', { class: 'muted small' }, k.tinker ? `gadget by ${k.tinker.name}` : k.item.desc), this.holderSelect(k, kit, draw)),
                  ),
                ),
              )
            : h('div', { class: 'hint' }, 'Nothing yet. Buy equipment above, hire people who bring their own, or recruit a Tinker.'),
        ),
        h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => dlg.close() }, 'Close')),
      );
    };
    draw();
  }

  /** The vehicles you have, and the ones you could buy. */
  openGarage(): void {
    const body = h('div');
    const dlg = modal(body, { wide: true });
    const draw = () => {
      clear(body).append(
        h('div', { class: 'armoury-top' }, h('h2', null, 'Garage'), h('span', { class: 'renown' }, `◆ ${this.c.renown} renown`)),
        h(
          'div',
          { class: 'muted' },
          `A round is about ${ROUND_SECONDS} seconds: long enough to run ${formatMeters(moveRange(0))} flat out. Vehicles get the squad to the fight far faster than that `
            + "once they're up to speed, though that takes a few rounds, and so does stopping again. You pick which to take when you deploy. Superhumans with real movement powers soon outpace all of them. Shot up, a vehicle runs slower; the garage patches up the damage a quarter a day. A wrecked one is gone.",
        ),
        h('div', { class: 'list-head' }, `Your vehicles (${this.c.vehicles.length})`),
        this.c.vehicles.length
          ? h(
              'div',
              { class: 'armoury-group' },
              this.c.vehicles.map((v) => {
                const k = VEHICLES[v.model];
                return h('div', { class: 'subrow garage-row' }, h('span', { class: 'vicon' }, k.icon), h('b', null, v.name), h('span', { class: 'muted small' }, vehicleStats(k)), dents(v));
              }),
            )
          : h('div', { class: 'hint' }, 'Nothing in the garage: your squad goes on foot.'),
        h('div', { class: 'list-head' }, 'For sale'),
        h(
          'div',
          { class: 'armoury-group' },
          FOR_SALE.map((k) => {
            const buy = () => {
              const v = buyVehicle(this.c, k.model);
              if (!v) return;
              save(this.c);
              toast(`Bought: ${v.name}`, 'good');
              this.render();
              draw();
            };
            return h(
              'div',
              { class: 'subrow armoury-row garage-shop' },
              h('span', null, h('span', { class: 'vicon' }, k.icon), ' ', h('b', null, k.name)),
              h('span', { class: 'small' }, h('div', null, vehicleStats(k)), h('div', { class: 'muted' }, k.desc)),
              h('span', { class: 'gear-count small muted' }, `${this.c.vehicles.filter((v) => v.model === k.model).length} owned`),
              h('button', { class: 'small', disabled: this.c.renown < k.cost, onclick: buy }, `Buy · ◆ ${k.cost}`),
            );
          }),
        ),
        h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => dlg.close() }, 'Close')),
      );
    };
    draw();
  }

  /** Unpowered humans looking for work, from hired muscle to operatives who fight their way out of rooms full of guards. */
  openHire(): void {
    const body = h('div');
    const dlg = modal(body, { wide: true });
    const draw = () => {
      const full = this.c.roster.length >= MAX_ROSTER;
      clear(body).append(
        h('h2', null, 'For hire'),
        h(
          'div',
          { class: 'muted' },
          "Unpowered humans looking for work.",
        ),
        this.c.forHire.length
          ? h(
              'div',
              { class: 'roster-grid' },
              this.c.forHire.map((x) => {
                const poor = this.c.renown < x.cost;
                const card = heroCard(x.hero, {
                  equipped: x.kit,
                  footer: [
                    h('button', { class: 'primary', disabled: full || poor, onclick: () => { this.hire(x); draw(); } }, `Hire · ◆ ${x.cost}`),
                    h('span', { class: 'muted small' }, `Upkeep ◆ ${dailyUpkeep(x.hero)}/d`),
                    h('span', { class: 'muted small' }, full ? 'Roster full' : poor ? 'Not enough renown' : `Moves on in ${x.expires - this.c.day + 1}d.`),
                  ],
                });
                card.classList.toggle('recommended', this.c.tutorial?.step === 'hire' && this.c.tutorial.hires.includes(x.hero.id));
                return card;
              }),
            )
          : h('div', { class: 'hint' }, 'Nobody is looking for work right now. New faces turn up every few days.'),
        h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => dlg.close() }, 'Close')),
      );
    };
    draw();
  }

  /** Open the merged Caseboard directly to the Underworld directory. */
  openUnderworld(): void {
    this.openCaseboard('underworld');
  }
}
