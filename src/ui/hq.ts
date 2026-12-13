// HQ's dialogs: the roster, hiring, the armoury, the garage, and picking a squad to deploy. Each takes `changed`,
// called whenever it changes anything at HQ (the roster, the kit, the renown), so the screen behind can catch up.
import { RATING_LABELS, type Power } from '../core/powers';
import { GEAR, GEAR_TYPES, gearCost, gearKind, gearPower, heroTier, type Hero } from '../core/generate';
import { ROUND_SECONDS, formatMeters, moveRange } from '../core/scale';
import { FOR_SALE, VEHICLES, vehicleSpeed, type VehicleKind } from '../core/vehicles';
import { runningAt } from '../battle/rules';
import { assignedLead } from '../campaign/arcs';
import { GOGGLES, gogglesFor } from '../campaign/tutorial';
import {
  ARMOURY, MAX_KIT, MAX_ROSTER, MAX_SQUAD, allKit, buyGear, buyVehicle, canCarry, dailyUpkeep, defaultRides, defaultSquad, dismissMember,
  fitToFight, gearCountsByName, gearCountsByType, hireHuman, kitFor, save, seatsIn, totalUpkeep, unequippedKit,
  type Campaign, type GearCount, type Hire, type KitRef, type OwnedVehicle, type ThreatSighting,
} from '../campaign/state';
import { heroCard, powerChip } from './cards';
import { clear, h, modal, toast } from './dom';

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
      h('span', { class: 'unequipped-title' }, idle.length ? `Unequipped equipment (${idle.length})` : 'Unequipped equipment'),
      h('span', { class: 'muted small' }, kit.length ? 'Drag and drop to equip.' : 'Buy equipment in the Armoury.'),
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
      : h('div', { class: 'muted small' }, kit.length ? 'All equipment is currently equipped to heroes.' : 'None yet.'),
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
    { class: 'equip', 'data-tut': k.item.gear === GOGGLES ? 'goggles' : undefined, title: 'Who carries this', onchange: choose },
    h('option', { value: ARMOURY, selected: k.holderId === null, disabled: !!counselled }, 'In the armoury'),
    c.roster.map((r) => {
      const fits = canCarry(c, r.id, k.item, kit);
      return h('option', { value: r.id, selected: r.id === k.holderId, disabled: !fits || (!!counselled && r.id !== counselled) }, `→ ${r.name}${fits ? '' : ' (hands full)'}`);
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
      h('div', { class: 'list-head' }, 'Vehicles'),
      h('div', { class: `small${picked.size > seats ? ' bad' : ' muted'}` }, `${seats} seat${seats === 1 ? '' : 's'} for ${picked.size}.${picked.size > seats ? ` ${picked.size - seats} will go on foot: ${formatMeters(moveRange(0))} a round, unless they have powers.` : ''}`),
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
        : h('div', { class: 'hint' }, 'No vehicles: everyone goes on foot. Buy one in the Garage.'),
      h(
        'div',
        { class: 'card-foot' },
        h('button', { class: 'primary', 'data-tut': s.id === c.tutorial?.jobId ? 'deploy' : undefined, disabled: picked.size === 0, onclick: () => { close(); deploy(c.roster.filter((x) => picked.has(x.id)), taking); } }, `Deploy ${picked.size}`),
        h('button', { class: 'ghost', 'data-tut': 'close', onclick: () => close() }, 'Cancel'),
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
        h('h2', null, `Roster (${c.roster.length}/${MAX_ROSTER})`),
        h('span', { class: 'renown' }, `Total Upkeep: ◆ ${upkeep}/day`),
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
              return h('span', { class: 'muted small' }, holder ? `carried by ${holder}` : 'in the armoury');
            },
            footer: [
              h('span', { class: 'muted small' }, `Upkeep: ◆ ${dailyUpkeep(hero)}/day`),
              condition(c, hero),
              c.roster.length > 1
                ? h('button', { class: 'ghost small', onclick: () => { dismissMember(c, hero); save(c); draw(); changed(); } }, 'Dismiss')
                : null,
            ],
          });
          return dropZone(c, card, hero.id, moved);
        }),
      ),
      h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => close() }, 'Close')),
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
        h('h2', null, 'Armoury'),
        h('span', { class: 'renown' }, `◆ ${c.renown} renown`),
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
                if (!buyGear(c, g.name)) return;
                save(c);
                toast(`Bought: ${g.name}`, 'good');
                changed();
                draw();
              };
              return h(
                'div',
                { class: `subrow armoury-row${c.tutorial?.step === 'gear' && g.name === GOGGLES ? ' recommended' : ''}` },
                powerChip(gearPower(g, g.name)),
                h('span', { class: 'muted small' }, g.desc),
                h('span', { class: `gear-count small${ic.total ? '' : ' muted'}` }, formatItemCount(ic)),
                h('button', { class: 'small', 'data-tut': g.name === GOGGLES ? 'buy-goggles' : undefined, disabled: c.renown < cost, onclick: buy }, `Buy · ◆ ${cost}`),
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
                  h('div', { class: 'subrow' }, powerChip(k.item), h('span', { class: 'muted small' }, k.tinker ? `gadget by ${k.tinker.name}` : k.item.desc), holderSelect(c, k, kit, moved)),
                ),
              ),
            )
          : h('div', { class: 'hint' }, 'Nothing yet. Buy equipment above, hire people who bring their own, or recruit a Tinker.'),
      ),
      h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => close() }, 'Close')),
    );
  });
}

/** The vehicles you have, and the ones you could buy. */
export function openGarage(c: Campaign, changed: () => void): void {
  wideDialog((body, close, draw) => {
    clear(body).append(
      h('div', { class: 'armoury-top' }, h('h2', null, 'Garage'), h('span', { class: 'renown' }, `◆ ${c.renown} renown`)),
      h(
        'div',
        { class: 'muted' },
        `A round is about ${ROUND_SECONDS} seconds: long enough to run ${formatMeters(moveRange(0))} flat out. Vehicles get the squad to the fight far faster than that `
          + "once they're up to speed, though that takes a few rounds, and so does stopping again. You pick which to take when you deploy. Superhumans with real movement powers soon outpace all of them. Shot up, a vehicle runs slower; the garage patches up the damage a quarter a day. A wrecked one is gone.",
      ),
      h('div', { class: 'list-head' }, `Your vehicles (${c.vehicles.length})`),
      c.vehicles.length
        ? h(
            'div',
            { class: 'armoury-group' },
            c.vehicles.map((v) => {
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
            const v = buyVehicle(c, k.model);
            if (!v) return;
            save(c);
            toast(`Bought: ${v.name}`, 'good');
            changed();
            draw();
          };
          return h(
            'div',
            { class: 'subrow armoury-row garage-shop' },
            h('span', null, h('span', { class: 'vicon' }, k.icon), ' ', h('b', null, k.name)),
            h('span', { class: 'small' }, h('div', null, vehicleStats(k)), h('div', { class: 'muted' }, k.desc)),
            h('span', { class: 'gear-count small muted' }, `${c.vehicles.filter((v) => v.model === k.model).length} owned`),
            h('button', { class: 'small', disabled: c.renown < k.cost, onclick: buy }, `Buy · ◆ ${k.cost}`),
          );
        }),
      ),
      h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => close() }, 'Close')),
    );
  });
}

/** Unpowered humans looking for work, from hired muscle to operatives who fight their way out of rooms full of guards. */
export function openHire(c: Campaign, changed: () => void): void {
  const hire = (x: Hire) => {
    if (!hireHuman(c, x)) return;
    save(c);
    toast(`${x.hero.name} joins your team!`, 'good');
    changed();
  };
  wideDialog((body, close, draw) => {
    const full = c.roster.length >= MAX_ROSTER;
    clear(body).append(
      h('h2', null, 'For hire'),
      h(
        'div',
        { class: 'muted' },
        "Unpowered humans looking for work.",
      ),
      c.forHire.length
        ? h(
            'div',
            { class: 'roster-grid' },
            c.forHire.map((x) => {
              const poor = c.renown < x.cost;
              const card = heroCard(x.hero, {
                equipped: x.kit,
                footer: [
                  h('button', { class: 'primary', disabled: full || poor, onclick: () => { hire(x); draw(); } }, `Hire · ◆ ${x.cost}`),
                  h('span', { class: 'muted small' }, `Upkeep ◆ ${dailyUpkeep(x.hero)}/d`),
                  h('span', { class: 'muted small' }, full ? 'Roster full' : poor ? 'Not enough renown' : `Moves on in ${x.expires - c.day + 1}d.`),
                ],
              });
              card.classList.toggle('recommended', c.tutorial?.step === 'hire' && c.tutorial.hires.includes(x.hero.id));
              return card;
            }),
          )
        : h('div', { class: 'hint' }, 'Nobody is looking for work right now. New faces turn up every few days.'),
      h('div', { class: 'card-foot' }, h('button', { 'data-tut': 'close', onclick: () => close() }, 'Close')),
    );
  });
}
