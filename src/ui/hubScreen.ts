import { ELEMENT_INFO } from '../core/elements';
import { CLASS_INFO, RATING_LABELS } from '../core/powers';
import { heroTier, type Hero } from '../core/generate';
import { GRID_LEVELS, formatMeters } from '../core/scale';
import {
  MAX_SQUAD, advanceDay, allGadgets, gadgetsFor, rosterThinker, save, sightingSignature,
  type Campaign, type CitySighting, type ThreatSighting,
} from '../campaign/state';
import type { MapView, PointerInfo, Scene } from '../render/mapview';
import { drawToken } from '../render/tokens';
import { heroCard, powerChip } from './cards';
import { clear, h, modal, toast } from './dom';

export const MAX_ROSTER = 8;
/** A sighting is noticed once its presence circle spans this many pixels. */
const DETECT_PX = 9;

export interface HubHooks {
  startBattle(s: ThreatSighting, squad: Hero[]): void;
  showHelp(): void;
  newGame(): void;
}

export class HubScreen implements Scene {
  private view: MapView;
  private c: Campaign;
  private hooks: HubHooks;
  private hud: HTMLElement;
  private els!: { top: HTMLElement; list: HTMLElement; card: HTMLElement; zoom: HTMLElement };
  private selected: CitySighting | null = null;
  private placed: { s: CitySighting; sx: number; sy: number }[] = [];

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

  private detectBoost(): number {
    return 1 + rosterThinker(this.c) / 3;
  }

  private detectable(s: CitySighting): boolean {
    return (sightingSignature(s) / this.view.cam.mpp) * this.detectBoost() >= DETECT_PX;
  }

  // ---------------------------------------------------------------- scene

  animating(): boolean {
    return true; // presence circles pulse
  }

  onViewChange(): void {
    this.discover();
    const lvl = this.view.snapLevel().level;
    for (const btn of this.els.zoom.querySelectorAll<HTMLButtonElement>('button[data-level]')) {
      btn.classList.toggle('active', Number(btn.dataset.level) === lvl);
    }
  }

  /** Anything on screen whose presence is big enough at this zoom gets found. */
  private discover(): void {
    const cam = this.view.cam;
    let found = 0;
    for (const s of this.c.sightings) {
      if (s.found) continue;
      const x = cam.sx(s.x);
      const y = cam.sy(s.y);
      if (x < 0 || y < 0 || x > cam.w || y > cam.h || !this.detectable(s)) continue;
      s.found = true;
      found++;
      toast(s.kind === 'recruit' ? `Spotted a cape: ${s.hero.name} (tier ${heroTier(s.hero)})` : `Threat spotted: ${s.threat.name} (threat ${s.threat.tier})`, s.kind === 'recruit' ? 'good' : 'warn');
    }
    if (found) {
      save(this.c);
      this.renderList();
    }
  }

  drawWorld(ctx: CanvasRenderingContext2D, v: MapView, now: number): void {
    const cam = v.cam;
    drawToken(ctx, cam.sx(0), cam.sy(0), { r: 15, fill: '#3a4a66', ring: '#9fd0ff', symbol: '⌂', square: true, label: 'HQ' });
    this.placed = [];
    for (const s of this.c.sightings) {
      const detect = this.detectable(s);
      if (!s.found && !detect) continue;
      const x = cam.sx(s.x);
      const y = cam.sy(s.y);
      if (x < -500 || y < -500 || x > cam.w + 500 || y > cam.h + 500) continue;
      const threat = s.kind === 'threat';
      const color = threat ? '#ff4d5e' : ELEMENT_INFO[s.hero.powers[0].element].color;
      if (detect) {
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
        alpha: detect ? 1 : 0.7,
        now,
      });
      this.placed.push({ s, sx: x, sy: y });
    }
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
        h('button', { onclick: () => this.nextDay(), title: 'Let a day pass: sightings come and go' }, 'Next day ▸'),
        h('button', { class: 'ghost', onclick: () => this.hooks.showHelp() }, 'Help'),
        h('button', { class: 'ghost', onclick: () => this.hooks.newGame() }, 'New game'),
      ),
      this.els.list,
      this.els.card,
    );
  }

  render(): void {
    const c = this.c;
    clear(this.els.top).append(
      h('span', null, `Day ${c.day}`),
      h('span', { class: 'renown' }, `◆ ${c.renown} renown`),
      h('span', null, `${c.roster.length} capes`),
      h('span', { class: 'muted' }, `${c.victories} victories`),
    );
    this.renderList();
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
      h('div', { class: 'muted small' }, `Big powers are visible from across the region; weak or stealthy capes only show up when you zoom in close.${rosterThinker(this.c) ? ` Your Thinker (${rosterThinker(this.c)}) widens the search.` : ''}`),
    );
    if (!found.length) el.append(h('div', { class: 'hint' }, 'Nothing spotted yet. Scroll in on the city to search.'));
    if (threats.length) el.append(h('div', { class: 'list-head' }, 'Threats'));
    for (const s of threats) {
      el.append(
        h(
          'div',
          { class: `srow threat${s === this.selected ? ' sel' : ''}`, onclick: () => this.select(s, true) },
          h('span', { class: 'tierchip bad' }, `T${s.threat.tier}`),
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

  private select(s: CitySighting, fly: boolean): void {
    this.selected = s;
    this.renderList();
    this.renderCard();
    if (fly) {
      const sig = sightingSignature(s);
      const mpp = Math.min(this.view.cam.mpp, Math.max(1, (sig * this.detectBoost()) / (DETECT_PX * 2.5)));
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
    el.append(
      close,
      h(
        'div',
        { class: 'threat-card' },
        h('div', { class: 'hero-head' }, h('div', { class: 'emblem bad' }, '⚠'), h('div', null, h('div', { class: 'hero-name' }, t.name), h('div', { class: 'muted small' }, t.desc)), h('div', { class: 'tier bad', title: RATING_LABELS[t.tier] }, h('small', null, 'threat'), String(t.tier))),
        h('div', { class: 'small' }, `${capes.length} cape${capes.length === 1 ? '' : 's'}${goons ? ` and ${goons} armed goon${goons === 1 ? '' : 's'}` : ''}. Reward ◆ ${t.reward}.`),
        intel
          ? h('div', { class: 'intel' }, h('div', { class: 'sublabel' }, 'Thinker intel:'), capes.map((m) => h('div', { class: 'subrow' }, h('b', null, m.name), m.powers.map((p) => powerChip(p)))))
          : h('div', { class: 'muted small' }, 'Their powers are unknown. A Thinker on your roster rated within 2 of the threat would brief you.'),
        h('div', { class: 'card-foot' }, h('button', { class: 'primary', onclick: () => this.chooseSquad(s) }, 'Deploy squad…'), h('span', { class: 'muted small' }, `Gone in ${s.expires - this.c.day + 1} day(s).`)),
      ),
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

  private nextDay(): void {
    advanceDay(this.c);
    if (this.selected && !this.c.sightings.includes(this.selected)) this.selected = null;
    save(this.c);
    toast(`Day ${this.c.day}. New sightings may have appeared.`);
    this.render();
  }

  private chooseSquad(s: ThreatSighting): void {
    const picked = new Set<string>(this.c.roster.slice().sort((a, b) => heroTier(b) - heroTier(a)).slice(0, MAX_SQUAD).map((x) => x.id));
    const body = h('div');
    const dlg = modal(body, { wide: true });
    const draw = () => {
      clear(body).append(
        h('h2', null, `Deploy against ${s.threat.name}`),
        h('div', { class: 'muted' }, `Threat ${s.threat.tier} — ${RATING_LABELS[s.threat.tier]}. Pick up to ${MAX_SQUAD}.`),
        h(
          'div',
          { class: 'squad-pick' },
          this.c.roster.map((hero) =>
            h(
              'div',
              { class: `pick${picked.has(hero.id) ? ' on' : ''}`, onclick: () => { if (picked.has(hero.id)) picked.delete(hero.id); else if (picked.size < MAX_SQUAD) picked.add(hero.id); draw(); } },
              h('div', { class: 'pick-head' }, h('span', { class: 'tierchip' }, String(heroTier(hero))), h('b', null, hero.name)),
              h('div', { class: 'chips' }, hero.powers.map((p) => powerChip(p)), gadgetsFor(this.c, hero.id).map((g) => powerChip(g))),
            ),
          ),
        ),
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
      const gadgets = allGadgets(this.c);
      clear(body).append(
        h('h2', null, `Roster (${this.c.roster.length}/${MAX_ROSTER})`),
        h('div', { class: 'muted' }, gadgets.length ? 'Tinker gadgets can be handed to any teammate.' : 'Recruit capes from sightings around the city.'),
        h(
          'div',
          { class: 'roster-grid' },
          this.c.roster.map((hero) =>
            heroCard(hero, {
              equipped: gadgets.filter((g) => g.holderId === hero.id && g.tinker.id !== hero.id).map((g) => g.gadget),
              gadgetExtra: (g) => {
                const ref = gadgets.find((x) => x.gadget.id === g.id);
                if (!ref) return null;
                return h(
                  'select',
                  { class: 'equip', title: 'Who carries this gadget', onchange: (e: Event) => { this.c.equip[g.id] = (e.target as HTMLSelectElement).value; save(this.c); draw(); } },
                  this.c.roster.map((r) => h('option', { value: r.id, selected: r.id === ref.holderId }, `→ ${r.name}`)),
                );
              },
              footer: [
                this.c.roster.length > 1
                  ? h('button', { class: 'ghost small', onclick: () => { this.c.roster = this.c.roster.filter((x) => x !== hero); save(this.c); draw(); this.render(); } }, 'Dismiss')
                  : null,
              ],
            }),
          ),
        ),
        h('div', { class: 'card-foot' }, h('button', { onclick: () => dlg.close() }, 'Close')),
      );
    };
    draw();
  }
}
