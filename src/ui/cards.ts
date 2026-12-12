import { ELEMENT_INFO, type Element } from '../core/elements';
import { CLASS_INFO, RATING_LABELS, TRUMP_VARIANT_DESC, powerTitle, type Power } from '../core/powers';
import { heroTier, type Hero } from '../core/generate';
import { h } from './dom';

export function elementBadge(e: Element): HTMLElement {
  const info = ELEMENT_INFO[e];
  return h(
    'span',
    { class: 'el', style: { '--c': info.color }, title: `${info.en} (${info.pinyin}) — ${info.effectName}: ${info.effectDesc}` },
    `${info.trigram} ${e}`,
  );
}

export function ratingBadge(r: number): HTMLElement {
  return h('span', { class: `rating r${r}`, title: `${r}: ${RATING_LABELS[r]}` }, String(r));
}

const SUB_LABEL: Partial<Record<Power['cls'], string>> = {
  Breaker: 'In breaker state, gains',
  Changer: 'Changed form gains',
  Tinker: 'Gadgets',
  Master: 'Minions have',
};

/** What a power's class does. Training and equipment work like powers, but a mundane Brute rating doesn't make anyone leap. */
function classSummary(p: Power): string {
  if (!p.mundane) return CLASS_INFO[p.cls].summary;
  const does =
    p.cls === 'Brute' ? 'Durability (HP) and a heavy melee hit.'
    : p.cls === 'Master' && p.sub ? `Launches drones that fight under your command, each with ${p.sub.map(powerTitle).join(', ')}. Trump powers can't touch them.`
    : CLASS_INFO[p.cls].summary;
  return `${does} ${p.gear ? 'Equipment: whoever carries it can use it.' : p.machine ? 'Machinery, not a power.' : 'Training, not a power.'}`;
}

/** A power's name: "Flame Blaster", plain "Brute" for training, the item's name for equipment. */
const powerName = (p: Power): string => p.gear ?? (p.mundane ? p.cls : `${ELEMENT_INFO[p.element].adj} ${p.cls}`);

/** A compact one-line chip for a power. */
export function powerChip(p: Power, opts: { unknown?: boolean } = {}): HTMLElement {
  if (opts.unknown) return h('span', { class: 'chip unknown', title: 'Not yet observed. A Thinker can Analyze this target.' }, '? Unknown power');
  const info = ELEMENT_INFO[p.element];
  return h(
    'span',
    {
      class: `chip${p.builtBy ? ' gadget' : p.gear ? ' gear' : ''}`,
      style: { '--c': info.color },
      title: `${powerTitle(p)}${p.builtBy ? ` (gadget built by ${p.builtBy})` : ''} — ${p.desc}\n${classSummary(p)}`,
    },
    h('span', { class: 'sym' }, CLASS_INFO[p.cls].symbol),
    `${powerName(p)} `,
    h('b', null, String(p.rating)),
    p.builtBy ? h('span', { class: 'gadget-mark' }, '⚙') : null,
  );
}

/** Full description of a power, including nested powers. */
export function powerBlock(p: Power, extra?: (sub: Power) => HTMLElement | null, chip: (sub: Power) => HTMLElement = (s) => powerChip(s)): HTMLElement {
  const info = ELEMENT_INFO[p.element];
  return h(
    'div',
    { class: 'power', style: { '--c': info.color } },
    h(
      'div',
      { class: 'power-head' },
      h('span', { class: 'sym', title: classSummary(p) }, CLASS_INFO[p.cls].symbol),
      h('span', { class: 'ptitle', title: classSummary(p) }, p.gear ? `${p.gear} · ${p.cls}` : powerName(p)),
      ratingBadge(p.rating),
      elementBadge(p.element),
      p.builtBy ? h('span', { class: 'muted small' }, `gadget by ${p.builtBy}`) : null,
      p.mundane ? h('span', { class: 'muted small' }, p.gear ? 'equipment' : 'training') : null,
    ),
    h('div', { class: 'pdesc' }, p.desc, p.variant ? h('span', { class: 'muted' }, ` ${TRUMP_VARIANT_DESC[p.variant]}`) : null),
    p.sub?.length
      ? h(
          'div',
          { class: 'subs' },
          h('div', { class: 'sublabel' }, `${p.gear && p.cls === 'Master' ? 'Each drone has' : SUB_LABEL[p.cls] ?? 'Includes'}:`),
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
    { class: 'hero-card', style: { '--c': ELEMENT_INFO[prim.element].color } },
    h(
      'div',
      { class: 'hero-head' },
      hero.mook
        ? h('div', { class: 'emblem', title: 'Unpowered human' }, '人')
        : h('div', { class: 'emblem', title: ELEMENT_INFO[prim.element].en }, ELEMENT_INFO[prim.element].trigram),
      h('div', null, h('div', { class: 'hero-name' }, hero.name), h('div', { class: 'muted small' }, hero.bio)),
      h('div', { class: 'tier', title: `Headline rating: ${RATING_LABELS[tier]}` }, h('small', null, 'tier'), String(tier)),
    ),
    hero.powers.map((p) => (p.cls === 'Tinker' ? powerBlock(p, opts.gadgetExtra, kitChip) : powerBlock(p))),
    opts.equipped?.length
      ? h('div', { class: 'equipped' }, h('div', { class: 'sublabel' }, 'Carrying:'), opts.equipped.map(kitChip))
      : null,
    opts.footer?.length ? h('div', { class: 'card-foot' }, opts.footer) : null,
  );
}
