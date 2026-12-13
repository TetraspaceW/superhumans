// HQ's dialogs: the roster, hiring, the armoury, the garage, and picking a squad to deploy. Each takes `changed`,
// called whenever it changes anything at HQ (the roster, the kit, the renown), so the screen behind can catch up.
import type { Power } from '../core/powers';
import { GEAR, GEAR_TYPES, gearCost, gearKind, gearPower, heroTier, type Hero } from '../core/generate';
import { formatMeters } from '../core/format';
import { ROUND_SECONDS, moveRange } from '../core/scale';
import { FOR_SALE, VEHICLES, vehicleSpeed, type VehicleKind } from '../core/vehicles';
import { runningAt } from '../battle/rules';
import { assignedLead } from '../campaign/arcs';
import { GOGGLES, gogglesFor } from '../campaign/tutorial';
import {
  ARMOURY, MAX_KIT, MAX_ROSTER, MAX_SQUAD, allKit, buyGear, buyVehicle, canCarry, dailyUpkeep, defaultRides, defaultSquad, dismissMember,
  fitToFight, gearCountsByName, gearCountsByType, hireHuman, kitFor, save, seatsIn, totalUpkeep, unequippedKit,
  type Campaign, type GearCount, type Hire, type KitRef, type OwnedVehicle, type ThreatSighting,
} from '../campaign/state';
import { strings } from '../i18n';
import { heroCard, powerChip } from './cards';
import { clear, h, modal, toast } from './dom';

const { hq } = strings;

/** A superhuman's condition, or null if they're fighting fit and unhurt. */
function condition(c: Campaign, hero: Hero): HTMLElement | null {
  if ((hero.outUntil ?? 0) > c.day) return h('span', { class: 'cond out' }, hq.laidUp(hero.outUntil!));
  const lead = assignedLead(c, hero.id);
  if (lead) return h('span', { class: 'cond work', title: hq.analysingTip(lead.title) }, hq.analysing);
  if (hero.health !== undefined) return h('span', { class: 'cond hurt' }, hq.wounded(Math.round(hero.health * 100)));
  return null;
}

/** "100 m a round (90 km/h) · 4 seats · armour 3" */
const vehicleStats = (k: VehicleKind): string => hq.vehicleStats(formatMeters(vehicleSpeed(k)), k.kmh, k.seats, k.armour, k.air);

/** A vehicle's condition, or null if it's good as new. */
const dents = (v: OwnedVehicle): HTMLElement | null => {
  const notes = hq.dents(v.health !== undefined ? Math.round(v.health * 100) : null, v.wear ? Math.round(runningAt(v.wear) * 100) : null);
  return v.health === undefined && !v.wear ? null : h('span', { class: 'cond hurt' }, notes);
};

const formatTypeCount = (n: GearCount): string => hq.typeCount(n.total, n.unequipped);

const formatItemCount = (n: GearCount): string => hq.itemCount(n.total, n.unequipped);

/** Group kit items by equipment type (Firearms, Melee, Grenades, Armour, Thermal goggles, Drones), with Tinker gadgets last. */
function groupKit(items: KitRef[]): [string, KitRef[]][] {
  const groups: [string, KitRef[]][] = [];
  for (const t of GEAR_TYPES) {
    const matched = items.filter((k) => !k.tinker && k.item.gear && gearKind(k.item.gear)?.type === t.id);
    if (matched.length) groups.push([t.label, matched]);
  }
  const gadgets = items.filter((k) => k.tinker);
  if (gadgets.length) groups.push([hq.gadgets, gadgets]);
  return groups;
}

// ---------------------------------------------------------------- moving kit about

/** Kit being dragged from one person to another. */
let dragging: Power | null = null;

/** Unequipped kit sitting in the armoury, grouped by type, draggable onto heroes and accepting drops to unequip. */
function unequippedTray(c: Campaign, kit: KitRef[], moved: () => void): HTMLElement {
  const idle = unequippedKit(c, kit);
  const groups = groupKit(idle);
  const tray = h(
    'div',
    { class: 'unequipped-tray' },
    h(
      'div',
      { class: 'unequipped-head' },
      h('span', { class: 'unequipped-title' }, hq.unequipped(idle.length)),
      h('span', { class: 'muted small' }, kit.length ? hq.dragToEquip : hq.buyInArmoury),
    ),
    groups.length
      ? groups.map(([label, items]) =>
          h(
            'div',
            { class: 'unequipped-group' },
            h('span', { class: 'unequipped-label muted small' }, label),
            h('div', { class: 'chips' }, items.map((k) => carryable(powerChip(k.item), k.item))),
          ),
        )
      : h('div', { class: 'muted small' }, kit.length ? hq.allEquipped : hq.noneYet),
  );
  return dropZone(c, tray, ARMOURY, moved);
}

/** Let a gadget or piece of equipment be picked up and dragged to someone else. */
function carryable<T extends HTMLElement>(el: T, item: Power): T {
  el.draggable = true;
  el.classList.add('draggable');
  el.addEventListener('dragstart', (e) => {
    e.stopPropagation();
    dragging = item;
    e.dataTransfer?.setData('text/plain', item.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
    el.classList.add('dragging');
  });
  el.addEventListener('dragend', () => {
    dragging = null;
    el.classList.remove('dragging');
    for (const z of document.querySelectorAll('.drop-ok, .drop-no')) z.classList.remove('drop-ok', 'drop-no');
  });
  return el;
}

/** Make `el` take dropped kit for `to` (a hero id, or ARMOURY to unequip), if it fits; `moved` once it has. */
function dropZone<T extends HTMLElement>(c: Campaign, el: T, to: string, moved: () => void): T {
  const mark = (ok: boolean | null) => {
    el.classList.toggle('drop-ok', ok === true);
    el.classList.toggle('drop-no', ok === false);
  };
  const currentHolder = (item: Power): string => allKit(c).find((k) => k.item === item)?.holderId ?? ARMOURY;
  el.addEventListener('dragover', (e) => {
    if (!dragging) return;
    if (currentHolder(dragging) === to) return;
    const ok = to === ARMOURY || canCarry(c, to, dragging);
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
    const item = dragging;
    dragging = null;
    if (!item || currentHolder(item) === to) return;
    if (to !== ARMOURY && !canCarry(c, to, item)) return;
    c.equip[item.id] = to;
    save(c);
    moved();
  });
  return el;
}

/** Who carries a gadget or a piece of equipment: anyone whose hands aren't full, or nobody. */
function holderSelect(c: Campaign, k: KitRef, kit: KitRef[], moved: () => void): HTMLElement {
  const choose = (e: Event) => {
    const to = (e.target as HTMLSelectElement).value;
    if (to === ARMOURY || canCarry(c, to, k.item, kit)) {
      c.equip[k.item.id] = to;
      save(c);
    }
    moved();
  };
  // The tutorial says who to give the goggles to, and they can go to nobody else.
  const counselled = c.tutorial?.step === 'gear' && k.item.gear === GOGGLES ? gogglesFor(c)?.id : undefined;
  return h(
    'select',
    { class: 'equip', 'data-tut': k.item.gear === GOGGLES ? 'goggles' : undefined, title: hq.whoCarries, onchange: choose },
    h('option', { value: ARMOURY, selected: k.holderId === null, disabled: !!counselled }, hq.inArmoury),
    c.roster.map((r) => {
      const fits = canCarry(c, r.id, k.item, kit);
      return h('option', { value: r.id, selected: r.id === k.holderId, disabled: !fits || (!!counselled && r.id !== counselled) }, hq.carrier(r.name, !fits));
    }),
  );
}

// ---------------------------------------------------------------- the dialogs

/** Open a wide dialog filled by `draw`, which gets its body, a way to close it, and itself, to draw it afresh. */
function wideDialog(draw: (body: HTMLElement, close: () => void, redraw: () => void) => void): void {
  const body = h('div');
  const dlg = modal(body, { wide: true });
  const redraw = () => draw(body, dlg.close, redraw);
  redraw();
}

/** Pick who goes after `s`, with what kit, in which vehicles; `deploy` sends them. */
export function chooseSquad(c: Campaign, s: ThreatSighting, deploy: (squad: Hero[], rides: OwnedVehicle[]) => void, changed: () => void): void {
  const fit = c.roster.filter((x) => fitToFight(c, x));
  const picked = new Set<string>(defaultSquad(c).map((x) => x.id));
  // Until you choose for yourself, the squad takes the fastest vehicles that seat everyone.
  let rides = new Set(defaultRides(c, picked.size).map((v) => v.id));
  let ridesChosen = false;
  wideDialog((body, close, draw) => {
    const moved = () => {
      draw();
      changed();
    };
    if (!ridesChosen) rides = new Set(defaultRides(c, picked.size).map((v) => v.id));
    // The fastest fill up first.
    const taking = c.vehicles.filter((v) => rides.has(v.id)).sort((a, b) => VEHICLES[b.model].kmh - VEHICLES[a.model].kmh);
    const seats = seatsIn(taking);
    const kit = allKit(c);
    clear(body).append(
      h('h2', null, hq.deployAgainst(s.threat.name)),
      h('div', { class: 'muted' }, fit.length ? hq.deployIntro(s.threat.tier, strings.ratings[s.threat.tier], MAX_SQUAD) : hq.nobodyFit),
      h(
        'div',
        { class: 'squad-pick' },
        c.roster.map((hero) => {
          const out = !fitToFight(c, hero);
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
            h('div', { class: 'pick-head' }, h('span', { class: 'tierchip' }, String(heroTier(hero))), h('b', null, hero.name), condition(c, hero)),
            h('div', { class: 'chips' }, hero.powers.map((p) => powerChip(p)), kitFor(c, hero.id).map((g) => carryable(powerChip(g), g))),
          );
          return dropZone(c, row, hero.id, moved);
        }),
      ),
      unequippedTray(c, kit, moved),
      h('div', { class: 'list-head' }, hq.vehicles),
      h('div', { class: `small${picked.size > seats ? ' bad' : ' muted'}` }, hq.seats(seats, picked.size, formatMeters(moveRange(0)))),
      c.vehicles.length
        ? h(
            'div',
            { class: 'squad-pick' },
            c.vehicles.map((v) => {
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
        : h('div', { class: 'hint' }, hq.noVehicles),
      h(
        'div',
        { class: 'card-foot' },
        h('button', { class: 'primary', 'data-tut': s.id === c.tutorial?.jobId ? 'deploy' : undefined, disabled: picked.size === 0, onclick: () => { close(); deploy(c.roster.filter((x) => picked.has(x.id)), taking); } }, hq.deploy(picked.size)),
        h('button', { class: 'ghost', 'data-tut': 'close', onclick: () => close() }, hq.cancel),
      ),
    );
  });
}

/** Everyone on the team: their powers, their kit (drag it from one to another), their upkeep, and dismissing them. */
export function openRoster(c: Campaign, changed: () => void): void {
  wideDialog((body, close, draw) => {
    const moved = () => {
      draw();
      changed();
    };
    const kit = allKit(c);
    const upkeep = totalUpkeep(c);
    clear(body).append(
      h(
        'div',
        { class: 'armoury-top' },
        h('h2', null, hq.roster(c.roster.length, MAX_ROSTER)),
        h('span', { class: 'renown' }, hq.totalUpkeep(upkeep)),
      ),
      h('div', { class: 'muted small' }),
      unequippedTray(c, kit, moved),
      h(
        'div',
        { class: 'roster-grid' },
        c.roster.map((hero) => {
          const card = heroCard(hero, {
            equipped: kit.filter((k) => k.holderId === hero.id && k.tinker !== hero).map((k) => k.item),
            kitChip: (g) => carryable(powerChip(g), g),
            gadgetExtra: (g) => {
              const ref = kit.find((k) => k.item.id === g.id);
              if (!ref || ref.holderId === hero.id) return null;
              const holder = ref.holderId ? c.roster.find((r) => r.id === ref.holderId)?.name : null;
              return h('span', { class: 'muted small' }, holder ? hq.carriedBy(holder) : hq.inTheArmoury);
            },
            footer: [
              h('span', { class: 'muted small' }, hq.upkeep(dailyUpkeep(hero))),
              condition(c, hero),
              c.roster.length > 1
                ? h('button', { class: 'ghost small', onclick: () => { dismissMember(c, hero); save(c); draw(); changed(); } }, hq.dismiss)
                : null,
            ],
          });
          return dropZone(c, card, hero.id, moved);
        }),
      ),
      h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => close() }, hq.close)),
    );
  });
}

/** Equipment for sale grouped by type with owned counts, plus who is carrying your kit. */
export function openArmoury(c: Campaign, changed: () => void): void {
  wideDialog((body, close, draw) => {
    const moved = () => {
      draw();
      changed();
    };
    const kit = allKit(c);
    const byType = gearCountsByType(c, kit);
    const byName = gearCountsByName(c, kit);
    const ownedGroups = groupKit(kit);
    clear(body).append(
      h(
        'div',
        { class: 'armoury-top' },
        h('h2', null, hq.armoury),
        h('span', { class: 'renown' }, hq.renown(c.renown)),
      ),
      h(
        'div',
        { class: 'muted' },
        hq.armouryIntro(MAX_KIT),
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
                if (!buyGear(c, g.name)) return;
                save(c);
                toast(hq.bought(strings.gear[g.name].name), 'good');
                changed();
                draw();
              };
              return h(
                'div',
                { class: `subrow armoury-row${c.tutorial?.step === 'gear' && g.name === GOGGLES ? ' recommended' : ''}` },
                powerChip(gearPower(g, g.name)),
                h('span', { class: 'muted small' }, strings.gear[g.name].desc),
                h('span', { class: `gear-count small${ic.total ? '' : ' muted'}` }, formatItemCount(ic)),
                h('button', { class: 'small', 'data-tut': g.name === GOGGLES ? 'buy-goggles' : undefined, disabled: c.renown < cost, onclick: buy }, hq.buy(cost)),
              );
            }),
          );
        }),
      ),
      h(
        'div',
        { class: 'armoury-kit' },
        h('div', { class: 'list-head' }, hq.yourKit(kit.length)),
        ownedGroups.length
          ? ownedGroups.map(([label, items]) =>
              h(
                'div',
                { class: 'armoury-kit-group' },
                h('div', { class: 'sublabel' }, hq.group(label, items.length)),
                items.map((k) =>
                  h('div', { class: 'subrow' }, powerChip(k.item), h('span', { class: 'muted small' }, k.tinker ? hq.gadgetBy(k.tinker.name) : k.item.desc), holderSelect(c, k, kit, moved)),
                ),
              ),
            )
          : h('div', { class: 'hint' }, hq.noKit),
      ),
      h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => close() }, hq.close)),
    );
  });
}

/** The vehicles you have, and the ones you could buy. */
export function openGarage(c: Campaign, changed: () => void): void {
  wideDialog((body, close, draw) => {
    clear(body).append(
      h('div', { class: 'armoury-top' }, h('h2', null, hq.garage), h('span', { class: 'renown' }, hq.renown(c.renown))),
      h('div', { class: 'muted' }, hq.garageIntro(ROUND_SECONDS, formatMeters(moveRange(0)))),
      h('div', { class: 'list-head' }, hq.yourVehicles(c.vehicles.length)),
      c.vehicles.length
        ? h(
            'div',
            { class: 'armoury-group' },
            c.vehicles.map((v) => {
              const k = VEHICLES[v.model];
              return h('div', { class: 'subrow garage-row' }, h('span', { class: 'vicon' }, k.icon), h('b', null, v.name), h('span', { class: 'muted small' }, vehicleStats(k)), dents(v));
            }),
          )
        : h('div', { class: 'hint' }, hq.emptyGarage),
      h('div', { class: 'list-head' }, hq.forSale),
      h(
        'div',
        { class: 'armoury-group' },
        FOR_SALE.map((k) => {
          const buy = () => {
            const v = buyVehicle(c, k.model);
            if (!v) return;
            save(c);
            toast(hq.bought(v.name), 'good');
            changed();
            draw();
          };
          return h(
            'div',
            { class: 'subrow armoury-row garage-shop' },
            h('span', null, h('span', { class: 'vicon' }, k.icon), ' ', h('b', null, k.name)),
            h('span', { class: 'small' }, h('div', null, vehicleStats(k)), h('div', { class: 'muted' }, k.desc)),
            h('span', { class: 'gear-count small muted' }, hq.owned(c.vehicles.filter((v) => v.model === k.model).length)),
            h('button', { class: 'small', disabled: c.renown < k.cost, onclick: buy }, hq.buy(k.cost)),
          );
        }),
      ),
      h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => close() }, hq.close)),
    );
  });
}

/** Unpowered humans looking for work, from hired muscle to operatives who fight their way out of rooms full of guards. */
export function openHire(c: Campaign, changed: () => void): void {
  const hire = (x: Hire) => {
    if (!hireHuman(c, x)) return;
    save(c);
    toast(hq.joins(x.hero.name), 'good');
    changed();
  };
  wideDialog((body, close, draw) => {
    const full = c.roster.length >= MAX_ROSTER;
    clear(body).append(
      h('h2', null, hq.forHire),
      h('div', { class: 'muted' }, hq.hireIntro),
      c.forHire.length
        ? h(
            'div',
            { class: 'roster-grid' },
            c.forHire.map((x) => {
              const poor = c.renown < x.cost;
              const card = heroCard(x.hero, {
                equipped: x.kit,
                footer: [
                  h('button', { class: 'primary', disabled: full || poor, onclick: () => { hire(x); draw(); } }, hq.hire(x.cost)),
                  h('span', { class: 'muted small' }, hq.upkeepShort(dailyUpkeep(x.hero))),
                  h('span', { class: 'muted small' }, full ? hq.rosterFull : poor ? hq.notEnoughRenown : hq.movesOn(x.expires - c.day + 1)),
                ],
              });
              card.classList.toggle('recommended', c.tutorial?.step === 'hire' && c.tutorial.hires.includes(x.hero.id));
              return card;
            }),
          )
        : h('div', { class: 'hint' }, hq.nobodyForHire),
      h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => close() }, hq.close)),
    );
  });
}
