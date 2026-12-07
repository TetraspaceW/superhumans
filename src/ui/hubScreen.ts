import { ELEMENT_INFO } from '../core/elements';
import { CLASS_INFO, RATING_LABELS, type Power } from '../core/powers';
import { GEAR, GEAR_TYPES, gearCost, gearKind, gearPower, heroTier, type Hero } from '../core/generate';
import { GRID_LEVELS, formatMeters } from '../core/scale';
import type { CityState } from '../battle/structures';
import type { Crater } from '../battle/types';
import { cityToday, liveCraters } from '../campaign/damage';
import { placeName } from '../campaign/places';
import {
  ARMOURY, MAX_KIT, MAX_ROSTER, MAX_SQUAD, advanceDay, allKit, buyGear, canCarry, fitToFight, gearCountsByName,
  gearCountsByType, hireHuman, kitFor, rosterThinker, save, settleKit, sightingSignature, spotBoost, unequippedKit,
  type Campaign, type CitySighting, type GearCount, type Hire, type KitRef, type RecruitSighting, type ThreatSighting,
} from '../campaign/state';
import {
  factionById, factionMembers, inCustody, isLeader, laidUp, onJob, turfRadius, villainById, type NewsItem, type Villain,
} from '../campaign/underworld';
import type { Camera } from '../render/camera';
import { DamageLayer } from '../render/damage';
import { FieldLayer } from '../render/fields';
import { withAlpha } from '../render/effects';
import type { MapView, PointerInfo, Scene } from '../render/mapview';
import { drawToken } from '../render/tokens';
import { heroCard, powerChip } from './cards';
import { clear, h, modal, toast } from './dom';

/** A sighting's presence circle is drawn once it spans this many pixels. */
const PRESENCE_PX = 9;

export interface HubHooks {
  startBattle(s: ThreatSighting, squad: Hero[]): void;
  showHelp(): void;
  newGame(): void;
}

/** A cape's condition, or null if they're fighting fit and unhurt. */
function condition(c: Campaign, hero: Hero): HTMLElement | null {
  if (!fitToFight(c, hero)) return h('span', { class: 'cond out' }, `laid up until day ${hero.outUntil}`);
  if (hero.health !== undefined) return h('span', { class: 'cond hurt' }, `wounded · ${Math.round(hero.health * 100)}% HP`);
  return null;
}

const formatTypeCount = (n: GearCount): string =>
  n.total === 0 ? '0 owned' : n.unequipped ? `${n.total} owned · ${n.unequipped} unequipped` : `${n.total} owned · all equipped`;

const formatItemCount = (n: GearCount): string =>
  n.total === 0 ? '0 owned' : n.unequipped ? `${n.total} owned (${n.unequipped} unequipped)` : `${n.total} owned`;

/** Group kit items by equipment type (Firearms, Melee, Grenades, Armour, Thermal goggles), with Tinker gadgets last. */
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
  private els!: { top: HTMLElement; list: HTMLElement; news: HTMLElement; card: HTMLElement; zoom: HTMLElement };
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
    return (sightingSignature(s) / this.view.cam.mpp) * spotBoost(this.c) >= PRESENCE_PX;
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

  animating(): boolean {
    return true; // presence circles pulse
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
    this.damage.draw(ctx, v.cam, city);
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
      const color = threat ? '#ff4d5e' : ELEMENT_INFO[s.hero.powers[0].element].color;
      if (loud) {
        const sig = Math.min(600, sightingSignature(s) / cam.mpp);
        const pulse = 0.5 + 0.5 * Math.sin(now / 500 + s.x);
        ctx.beginPath();
        ctx.arc(x, y, sig * (0.85 + 0.15 * pulse), 0, Math.PI * 2);
        ctx.fillStyle = threat ? 'rgba(255,77,94,0.06)' : 'rgba(120,200,255,0.05)';
        ctx.fill();
        ctx.strokeStyle = threat ? 'rgba(255,77,94,0.35)' : 'rgba(150,210,255,0.3)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
      const zoomedIn = cam.mpp < 15;
      drawToken(ctx, x, y, {
        r: threat ? 15 : 13,
        fill: color,
        ring: threat ? '#ff4d5e' : '#7fd1ff',
        symbol: threat ? '⚠' : CLASS_INFO[s.hero.powers[0].cls].symbol,
        badge: threat ? `T${s.threat.tier}` : `${heroTier(s.hero)}`,
        selected: s === this.selected,
        label: zoomedIn || s === this.selected ? (threat ? s.threat.name : s.hero.name) : undefined,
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
    this.view.canvas.style.cursor = p && this.hit(p) ? 'pointer' : '';
  }

  onClick(p: PointerInfo): void {
    const s = this.hit(p);
    if (s) this.select(s, false);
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
    this.els = {
      top: h('div', { class: 'stats-line' }),
      list: h('div', { class: 'panel sightings' }),
      news: h('div', { class: 'panel news' }),
      card: h('div', { class: 'panel card-panel' }),
      zoom,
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
        h('button', { onclick: () => this.openRoster() }, 'Roster'),
        h('button', { onclick: () => this.openHire(), title: 'Unpowered humans looking for work' }, 'Hire'),
        h('button', { onclick: () => this.openArmoury(), title: "Your gadgets and equipment, who's carrying what, and equipment for sale" }, 'Armoury'),
        h('button', { onclick: () => this.openUnderworld(), title: 'Gangs and villains in the city' }, 'Underworld'),
        h('button', { onclick: () => this.nextDay(), title: 'Let a day pass: wounds heal, the city repairs, villains make their moves' }, 'Next day ▸'),
        h('button', { class: 'ghost', onclick: () => this.hooks.showHelp() }, 'Help'),
        h('button', { class: 'ghost', onclick: () => this.hooks.newGame() }, 'New game'),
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
    const out = c.roster.filter((x) => !fitToFight(c, x)).length;
    clear(this.els.top).append(
      h('span', null, `Day ${c.day}`),
      h('span', { class: 'renown' }, `◆ ${c.renown} renown`),
      h('span', null, `${c.roster.length} on the team${out ? ` (${out} laid up)` : ''}`),
      h('span', { class: 'muted' }, `${c.victories} victories`),
    );
    this.renderList();
    this.renderNews();
    this.renderCard();
    this.onViewChange();
  }

  private renderList(): void {
    const el = clear(this.els.list);
    const found = this.c.sightings.filter((s) => s.found);
    const threats = found.filter((s): s is ThreatSighting => s.kind === 'threat').sort((a, b) => b.threat.tier - a.threat.tier);
    const recruits = found.filter((s) => s.kind === 'recruit').sort((a, b) => (a.kind === 'recruit' && b.kind === 'recruit' ? heroTier(b.hero) - heroTier(a.hero) : 0));
    el.append(
      h('div', { class: 'panel-title' }, 'Sightings'),
      h('div', { class: 'muted small' }, `Loud powers are spotted the day they turn up; weak or stealthy capes can take days to find, or slip by unnoticed.${rosterThinker(this.c) ? ` Your Thinker (${rosterThinker(this.c)}) widens the search.` : ''}`),
    );
    if (!found.length) el.append(h('div', { class: 'hint' }, 'Nothing spotted yet. Let a day pass and look again.'));
    if (threats.length) el.append(h('div', { class: 'list-head' }, 'Threats'));
    for (const s of threats) {
      const f = factionById(this.c, s.factionId);
      el.append(
        h(
          'div',
          { class: `srow threat${s === this.selected ? ' sel' : ''}`, onclick: () => this.select(s, true) },
          h('span', { class: 'tierchip bad', style: f ? { boxShadow: `inset 3px 0 0 ${ELEMENT_INFO[f.element].color}` } : undefined }, `T${s.threat.tier}`),
          h('span', { class: 'nm' }, s.threat.name),
          h('span', { class: 'muted small' }, `${s.expires - this.c.day + 1}d`),
        ),
      );
    }
    if (recruits.length) el.append(h('div', { class: 'list-head' }, 'Capes'));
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
    if (fly) {
      const sig = sightingSignature(s);
      const mpp = Math.min(this.view.cam.mpp, Math.max(1, (sig * spotBoost(this.c)) / (PRESENCE_PX * 2.5)));
      void this.view.flyTo({ x: s.x, y: s.y, mpp });
    }
  }

  private renderCard(): void {
    const el = clear(this.els.card);
    const s = this.selected;
    el.classList.toggle('empty', !s);
    if (!s) return;
    const close = h('button', { class: 'close ghost', onclick: () => { this.selected = null; this.renderCard(); this.renderList(); } }, '×');
    if (s.kind === 'recruit') {
      const full = this.c.roster.length >= MAX_ROSTER;
      const poor = this.c.renown < s.cost;
      el.append(
        close,
        heroCard(s.hero, {
          footer: [
            h('button', { class: 'primary', disabled: full || poor, onclick: () => this.recruit(s) }, `Recruit · ◆ ${s.cost}`),
            h('span', { class: 'muted small' }, full ? 'Roster full' : poor ? 'Not enough renown' : `Leaves the city in ${s.expires - this.c.day + 1} day(s).`),
          ],
        }),
      );
      return;
    }
    const t = s.threat;
    const capes = t.members.filter((m) => !m.mook);
    const goons = t.members.length - capes.length;
    const intel = rosterThinker(this.c) >= t.tier - 2;
    const f = factionById(this.c, s.factionId);
    const boss = f && villainById(this.c, f.leaderId);
    el.append(
      close,
      h(
        'div',
        { class: 'threat-card' },
        h('div', { class: 'hero-head' }, h('div', { class: 'emblem bad' }, '⚠'), h('div', null, h('div', { class: 'hero-name' }, t.name), h('div', { class: 'muted small' }, t.desc)), h('div', { class: 'tier bad', title: RATING_LABELS[t.tier] }, h('small', null, 'threat'), String(t.tier))),
        f
          ? h('div', { class: 'gang-line small', style: { '--c': ELEMENT_INFO[f.element].color } }, h('span', { class: 'swatch' }), h('b', null, f.name), ` · run by ${boss ? boss.hero.name : 'nobody'} · notoriety ${f.notoriety} · ~${f.goons} goons on the payroll`)
          : null,
        h('div', { class: 'small' }, `${capes.length} cape${capes.length === 1 ? '' : 's'}${goons ? ` and ${goons} armed goon${goons === 1 ? '' : 's'}` : ''}. Reward ◆ ${t.reward}.`),
        capes.length ? h('div', { class: 'intel' }, capes.map((m) => this.crewRow(m, intel))) : null,
        h(
          'div',
          { class: 'muted small' },
          !intel
            ? "You know the powers you've seen them use. A Thinker on your roster rated within 2 of the threat would brief you on the rest."
            : rosterThinker(this.c)
              ? 'Your Thinker has briefed you on all their powers.'
              : 'Small-time: their powers are common knowledge.',
        ),
        h('div', { class: 'card-foot' }, h('button', { class: 'primary', onclick: () => this.chooseSquad(s) }, 'Deploy squad…'), h('span', { class: 'muted small' }, `Gone in ${s.expires - this.c.day + 1} day(s).`)),
      ),
    );
  }

  /** One cape in a crew, with what you know about them. */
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
    const capes = spotted.filter((s): s is RecruitSighting => s.kind === 'recruit');
    toast(`Day ${this.c.day}.${spotted.length ? '' : ' Nothing new spotted.'}`);
    if (threats.length) toast(`Threat${threats.length > 1 ? 's' : ''} spotted: ${threats.map((s) => `${s.threat.name} (threat ${s.threat.tier})`).join(', ')}`, 'warn');
    if (capes.length) toast(`Spotted ${capes.length > 1 ? 'capes' : 'a cape'}: ${capes.map((s) => `${s.hero.name} (tier ${heroTier(s.hero)})`).join(', ')}`, 'good');
    for (const n of today.slice(-3)) toast(n.text, n.tone === 'good' ? 'good' : n.tone === 'bad' ? 'warn' : 'info', 5000);
    this.render();
  }

  private chooseSquad(s: ThreatSighting): void {
    const fit = this.c.roster.filter((x) => fitToFight(this.c, x));
    const picked = new Set<string>(fit.slice().sort((a, b) => heroTier(b) - heroTier(a)).slice(0, MAX_SQUAD).map((x) => x.id));
    const body = h('div');
    const dlg = modal(body, { wide: true });
    const draw = () => {
      const kit = allKit(this.c);
      clear(body).append(
        h('h2', null, `Deploy against ${s.threat.name}`),
        h(
          'div',
          { class: 'muted' },
          fit.length
            ? `Threat ${s.threat.tier} — ${RATING_LABELS[s.threat.tier]}. Pick up to ${MAX_SQUAD}. Wounded capes start the fight hurt. Drag gadgets and equipment between people and the armoury to rearm them.`
            : 'Everyone is laid up. Let a day or two pass.',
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
        h(
          'div',
          { class: 'card-foot' },
          h('button', { class: 'primary', disabled: picked.size === 0, onclick: () => { dlg.close(); this.hooks.startBattle(s, this.c.roster.filter((x) => picked.has(x.id))); } }, `Deploy ${picked.size}`),
          h('button', { class: 'ghost', onclick: () => dlg.close() }, 'Cancel'),
        ),
      );
    };
    draw();
  }

  openRoster(): void {
    const body = h('div');
    const dlg = modal(body, { wide: true });
    const draw = () => {
      const kit = allKit(this.c);
      clear(body).append(
        h('h2', null, `Roster (${this.c.roster.length}/${MAX_ROSTER})`),
        h(
          'div',
          { class: 'muted' },
          kit.length
            ? 'Gadgets and equipment can be handed to any teammate: drag them onto someone, or drop them into unequipped equipment below. Buy more in the Armoury.'
            : 'Recruit capes from sightings around the city, or hire unpowered help.',
        ),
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
                return ref ? this.holderSelect(ref, kit, draw) : null;
              },
              footer: [
                condition(this.c, hero),
                this.c.roster.length > 1
                  ? h('button', { class: 'ghost small', onclick: () => { this.c.roster = this.c.roster.filter((x) => x !== hero); settleKit(this.c); save(this.c); draw(); this.render(); } }, 'Dismiss')
                  : null,
              ],
            });
            return this.dropZone(card, hero.id, draw);
          }),
        ),
        h('div', { class: 'card-foot' }, h('button', { onclick: () => dlg.close() }, 'Close')),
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
        h('span', { class: 'muted small' }, kit.length ? 'Drag onto a hero to equip, or drag here to unequip.' : 'Buy equipment in the Armoury.'),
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
    };
    return h(
      'select',
      { class: 'equip', title: 'Who carries this', onchange: choose },
      h('option', { value: ARMOURY, selected: k.holderId === null }, 'In the armoury'),
      this.c.roster.map((r) => {
        const fits = canCarry(this.c, r.id, k.item, kit);
        return h('option', { value: r.id, selected: r.id === k.holderId, disabled: !fits }, `→ ${r.name}${fits ? '' : ' (hands full)'}`);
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
          `Equipment is bought, not built, so anyone can carry it, capes included. Everyone can carry ${MAX_KIT} pieces of kit (equipment, or someone else's gadgets), or all of their own gadgets if they're a Tinker with more than that.`,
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
                  toast(`Bought: ${g.name}. It's in the armoury.`, 'good');
                  this.render();
                  draw();
                };
                return h(
                  'div',
                  { class: 'subrow armoury-row' },
                  powerChip(gearPower(g, g.name)),
                  h('span', { class: 'muted small' }, g.desc),
                  h('span', { class: `gear-count small${ic.total ? '' : ' muted'}` }, formatItemCount(ic)),
                  h('button', { class: 'small', disabled: this.c.renown < cost, onclick: buy }, `Buy · ◆ ${cost}`),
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
        h('div', { class: 'card-foot' }, h('button', { onclick: () => dlg.close() }, 'Close')),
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
          "Ordinary humans looking for work. They come to you, so there's no searching the city for them. Their training is their own; the equipment they bring joins your armoury, so you can hand it to anyone. The best of them are trained well enough to count as a low-rated Brute, but nobody here can leap or smash through walls.",
        ),
        this.c.forHire.length
          ? h(
              'div',
              { class: 'roster-grid' },
              this.c.forHire.map((x) => {
                const poor = this.c.renown < x.cost;
                return heroCard(x.hero, {
                  equipped: x.kit,
                  footer: [
                    h('button', { class: 'primary', disabled: full || poor, onclick: () => { this.hire(x); draw(); } }, `Hire · ◆ ${x.cost}`),
                    h('span', { class: 'muted small' }, full ? 'Roster full' : poor ? 'Not enough renown' : `Moves on in ${x.expires - this.c.day + 1} day(s).`),
                  ],
                });
              }),
            )
          : h('div', { class: 'hint' }, 'Nobody is looking for work right now. New faces turn up every few days.'),
        h('div', { class: 'card-foot' }, h('button', { onclick: () => dlg.close() }, 'Close')),
      );
    };
    draw();
  }

  /** Every gang and villain in the city, and what you know about them. */
  openUnderworld(): void {
    const c = this.c;
    const busy = onJob(c);
    const body = h('div', { class: 'underworld' });
    const dlg = modal(body, { wide: true });
    const rank = (v: Villain) => (inCustody(v) ? 0 : 100) + (isLeader(c, v) ? 50 : 0) + heroTier(v.hero);
    const status = (v: Villain): HTMLElement | null => {
      if (inCustody(v)) return h('span', { class: 'cond jail' }, `in custody until day ${v.jailedUntil}`);
      if (laidUp(v.hero, c.day)) return h('span', { class: 'cond out' }, `laid up until day ${v.hero.outUntil}`);
      if (busy.has(v.hero.id)) return h('span', { class: 'cond job' }, 'on a job');
      if (v.hero.health !== undefined) return h('span', { class: 'cond hurt' }, `hurt · ${Math.round(v.hero.health * 100)}%`);
      return null;
    };
    const row = (v: Villain) => {
      const known = v.hero.powers.filter((p) => v.known.includes(p.id));
      return h(
        'div',
        { class: `vrow${inCustody(v) ? ' jailed' : ''}` },
        h('span', { class: 'tierchip bad' }, String(heroTier(v.hero))),
        h('b', null, isLeader(c, v) ? `♛ ${v.hero.name}` : v.hero.name),
        h(
          'span',
          { class: 'chips' },
          known.map((p) => powerChip(p)),
          known.length < v.hero.powers.length ? h('span', { class: 'muted small' }, known.length ? '+ powers not yet seen' : 'powers not yet seen') : null,
        ),
        h('span', { class: 'vnotes' }, status(v), v.beaten ? h('span', { class: 'muted small' }, `put away ${v.beaten}×`) : null, v.notoriety ? h('span', { class: 'muted small' }, `notoriety ${v.notoriety}`) : null),
      );
    };
    const gangs = [...c.factions].sort((a, b) => b.notoriety - a.notoriety);
    const loners = c.villains.filter((v) => !v.factionId).sort((a, b) => rank(b) - rank(a));
    body.append(
      h('h2', null, 'The underworld'),
      h('div', { class: 'muted' }, "Villains don't go away. Loners team up, or found gangs once they've made a name; gangs recruit, split and fight over turf. Capes you put away come back when they're released, or sooner if they break out. You remember every power you've seen them use."),
      ...(gangs.length ? [] : [h('div', { class: 'hint' }, 'No gangs at the moment.')]),
      ...gangs.map((f) =>
        h(
          'div',
          { class: 'gang', style: { '--c': ELEMENT_INFO[f.element].color } },
          h(
            'div',
            { class: 'gang-head' },
            h('span', { class: 'swatch' }),
            h('b', { class: 'gang-name' }, f.name),
            h('span', { class: 'muted small' }, `${placeName(f.x, f.y, c.worldSeed)} · since day ${f.founded} · notoriety ${f.notoriety} · ~${f.goons} goons`),
            h(
              'button',
              { class: 'ghost small', onclick: () => { dlg.close(); void this.view.flyTo(this.view.cam.fit(f.x - turfRadius(c, f), f.y - turfRadius(c, f), f.x + turfRadius(c, f), f.y + turfRadius(c, f), 60)); } },
              'Turf ▸',
            ),
          ),
          factionMembers(c, f).sort((a, b) => rank(b) - rank(a)).map(row),
        ),
      ),
      ...(loners.length ? [h('div', { class: 'gang loners' }, h('div', { class: 'gang-head' }, h('b', { class: 'gang-name' }, 'Working alone')), loners.map(row))] : []),
      h('div', { class: 'card-foot' }, h('button', { onclick: () => dlg.close() }, 'Close')),
    );
  }
}
