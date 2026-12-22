import { affinityColor, ELEMENT_INFO, SUBELEMENT_INFO, type Affinity } from '../core/elements';
import { affinityText, CLASS_INFO, gearName, powerName as named, powerTitle, type Power } from '../core/powers';
import { heroTier, type Hero } from '../core/generate';
import { strings } from '../i18n';
import { h } from './dom';

const { cards } = strings;

export function elementBadge(a: Affinity): HTMLElement {
  const { trigram, pinyin } = ELEMENT_INFO[a.element];
  const { name, effectName, effectDesc } = strings.elements[a.element];
  const sub = a.subelement;
  return h(
    'span',
    {
      class: 'el',
      style: { '--c': affinityColor(a) },
      title: sub
        ? cards.subelementTip(strings.subelements[sub].name, SUBELEMENT_INFO[sub].pinyin, name, effectName, effectDesc)
        : cards.elementTip(name, pinyin, effectName, effectDesc),
    },
    `${trigram} ${sub ?? a.element}`,
  );
}

export function ratingBadge(r: number): HTMLElement {
  return h('span', { class: `rating r${r}`, title: cards.ratingTip(r, strings.ratings[r]) }, String(r));
}

/** What a power's class does. Training and equipment work like powers, but a mundane Brute rating doesn't make anyone leap. */
function classSummary(p: Power): string {
  if (!p.mundane) return strings.classes[p.cls].summary;
  const does =
    p.cls === 'Brute' ? cards.trainedBrute
    : p.cls === 'Master' && p.sub ? cards.launchesDrones(strings.list(p.sub.map(powerTitle)))
    : strings.classes[p.cls].summary;
  return cards.notAPower(does, p.gear ? cards.equipment : p.machine ? cards.machinery : cards.training);
}

/** A power's name: "Flame Blaster", plain "Brute" for training, the item's name for equipment. */
const powerName = (p: Power): string => (p.gear ? gearName(p.gear) : named(p));

/** A compact one-line chip for a power. */
export function powerChip(p: Power, opts: { unknown?: boolean } = {}): HTMLElement {
  if (opts.unknown) return h('span', { class: 'chip unknown', title: cards.unknownTip }, cards.unknown);
  return h(
    'span',
    {
      class: `chip${p.builtBy ? ' gadget' : p.gear ? ' gear' : ''}`,
      style: { '--c': affinityColor(p) },
      title: cards.chipTip(powerTitle(p), p.builtBy, p.desc, classSummary(p)),
    },
    h('span', { class: 'sym' }, CLASS_INFO[p.cls].symbol),
    `${powerName(p)} `,
    h('b', null, String(p.rating)),
    p.builtBy ? h('span', { class: 'gadget-mark' }, '⚙') : null,
  );
}

/** Full description of a power, including nested powers. */
export function powerBlock(p: Power, extra?: (sub: Power) => HTMLElement | null, chip: (sub: Power) => HTMLElement = (s) => powerChip(s)): HTMLElement {
  return h(
    'div',
    { class: 'power', style: { '--c': affinityColor(p) } },
    h(
      'div',
      { class: 'power-head' },
      h('span', { class: 'sym', title: classSummary(p) }, CLASS_INFO[p.cls].symbol),
      h('span', { class: 'ptitle', title: classSummary(p) }, p.gear ? cards.gearHead(gearName(p.gear), strings.classes[p.cls].name) : powerName(p)),
      ratingBadge(p.rating),
      elementBadge(p),
      p.builtBy ? h('span', { class: 'muted small' }, cards.gadgetBy(p.builtBy)) : null,
      p.mundane ? h('span', { class: 'muted small' }, p.gear ? cards.equipmentTag : cards.trainingTag) : null,
    ),
    h('div', { class: 'pdesc' }, p.desc, p.variant ? h('span', { class: 'muted' }, ` ${strings.powers.trumpRules[p.variant]}`) : null),
    p.sub?.length
      ? h(
          'div',
          { class: 'subs' },
          h('div', { class: 'sublabel' }, p.gear && p.cls === 'Master' ? cards.drones : cards.sub[p.cls] ?? cards.includes),
          p.sub.map((s) => h('div', { class: 'subrow' }, chip(s), h('span', { class: 'muted small' }, s.desc), extra?.(s) ?? null)),
        )
      : null,
  );
}

export function heroCard(
  hero: Hero,
  opts: {
    footer?: (HTMLElement | null)[];
    gadgetExtra?: (g: Power) => HTMLElement | null;
    equipped?: Power[];
    /** How to show a gadget or piece of equipment, e.g. as something you can drag. */
    kitChip?: (g: Power) => HTMLElement;
  } = {},
): HTMLElement {
  const kitChip = opts.kitChip ?? ((g: Power) => powerChip(g));
  const tier = heroTier(hero);
  const prim = hero.powers.reduce((a, b) => (b.rating > a.rating ? b : a));
  return h(
    'div',
    { class: 'hero-card', style: { '--c': affinityColor(prim) } },
    h(
      'div',
      { class: 'hero-head' },
      hero.mook
        ? h('div', { class: 'emblem', title: cards.unpowered }, '人')
        : h('div', { class: 'emblem', title: affinityText(prim).name }, prim.subelement ?? ELEMENT_INFO[prim.element].trigram),
      h('div', null, h('div', { class: 'hero-name' }, hero.name), h('div', { class: 'muted small' }, hero.bio)),
      h('div', { class: 'tier', title: cards.headline(strings.ratings[tier]) }, h('small', null, cards.tier), String(tier)),
    ),
    hero.powers.map((p) => (p.cls === 'Tinker' ? powerBlock(p, opts.gadgetExtra, kitChip) : powerBlock(p))),
    opts.equipped?.length
      ? h('div', { class: 'equipped' }, h('div', { class: 'sublabel' }, cards.carrying), opts.equipped.map(kitChip))
      : null,
    opts.footer?.length ? h('div', { class: 'card-foot' }, opts.footer) : null,
  );
}
