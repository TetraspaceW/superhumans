import { ELEMENT_INFO, type Element } from '../core/elements';
import { CLASS_INFO, RATING_LABELS, TRUMP_VARIANT_DESC, powerTitle, type Power, type PowerClass } from '../core/powers';
import { heroTier, type Hero } from '../core/generate';
import { blastRange, formatMeters, formatNum, hpFor, moveRange, shakeRadius, shakeRange, visionRange } from '../core/scale';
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
  const does = p.cls === 'Brute' ? 'Durability (HP) and a heavy melee hit, but no leaping and no smashing through walls.' : CLASS_INFO[p.cls].summary;
  return `${does} ${p.gear ? 'Equipment: whoever carries it can use it.' : 'Training, not a power.'}`;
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
export function powerBlock(p: Power, extra?: (sub: Power) => HTMLElement | null): HTMLElement {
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
          h('div', { class: 'sublabel' }, `${SUB_LABEL[p.cls] ?? 'Includes'}:`),
          p.sub.map((s) => h('div', { class: 'subrow' }, powerChip(s), h('span', { class: 'muted small' }, s.desc), extra?.(s) ?? null)),
        )
      : null,
  );
}

// ---------------------------------------------------------------- kit

/** Kinds of kit, in the order the armoury shows them. Gadgets can be any of these; equipment is the first five. */
export const KIT_TYPES: [PowerClass, string][] = [
  ['Blaster', 'Ranged'], ['Striker', 'Melee'], ['Shaker', 'Explosives'], ['Brute', 'Armour'], ['Thinker', 'Sensors'],
  ['Mover', 'Mobility'], ['Stranger', 'Stealth'],
];

const kitOrder = (p: Power): number => {
  const i = KIT_TYPES.findIndex(([cls]) => cls === p.cls);
  return i < 0 ? KIT_TYPES.length : i;
};

/** Kit sorted by kind, best first. */
export const sortKit = (kit: Power[]): Power[] => [...kit].sort((a, b) => kitOrder(a) - kitOrder(b) || b.rating - a.rating);

/** What a piece of kit does, in numbers. */
function kitStat(p: Power): string {
  const r = p.rating;
  switch (p.cls) {
    case 'Blaster':
      return `Shoots ${formatMeters(blastRange(r))}`;
    case 'Shaker':
      return `Thrown ${formatMeters(shakeRange(r))}; hits everyone within ${formatMeters(shakeRadius(r))}`;
    case 'Striker':
      return `Melee; ${ELEMENT_INFO[p.element].effectName} on every hit`;
    case 'Brute':
      return `Tough enough for ${formatNum(hpFor(r))} HP`;
    case 'Thinker':
      return `Sees ${formatMeters(visionRange(r))}, even through walls`;
    case 'Mover':
      return `Flies ${formatMeters(moveRange(r))} a turn`;
    case 'Stranger':
      return 'Vanish; attacks from hiding deal double';
    default:
      return CLASS_INFO[p.cls].summary;
  }
}

/** A gadget or a piece of equipment as a card. Compact cards are for kit in someone's hands. */
export function kitCard(p: Power, opts: { compact?: boolean; foot?: (HTMLElement | null)[] } = {}): HTMLElement {
  const info = ELEMENT_INFO[p.element];
  return h(
    'div',
    {
      class: `kit-card${opts.compact ? ' compact' : ''}${p.builtBy ? ' gadget' : ''}`,
      style: { '--c': info.color },
      title: `${powerTitle(p)} — ${p.desc}\n${classSummary(p)}`,
    },
    h('div', { class: 'kit-head' }, h('span', { class: 'sym' }, CLASS_INFO[p.cls].symbol), h('span', { class: 'kit-name' }, p.gear ?? `${info.adj} ${p.cls}`), ratingBadge(p.rating)),
    h('div', { class: 'kit-sub' }, p.builtBy ? `${p.cls} gadget by ${p.builtBy} · ` : `${p.cls} · `, elementBadge(p.element), ` ${info.effectName}`),
    opts.compact ? null : h('div', { class: 'pdesc' }, p.desc),
    h('div', { class: 'kit-stat' }, kitStat(p)),
    opts.foot?.length ? h('div', { class: 'kit-foot' }, opts.foot) : null,
  );
}

export function heroCard(
  hero: Hero,
  opts: { footer?: (HTMLElement | null)[]; gadgetExtra?: (g: Power) => HTMLElement | null; equipped?: Power[]; extra?: HTMLElement | null } = {},
): HTMLElement {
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
    hero.powers.map((p) => powerBlock(p, p.cls === 'Tinker' ? opts.gadgetExtra : undefined)),
    opts.equipped?.length
      ? h('div', { class: 'equipped' }, h('div', { class: 'sublabel' }, 'Carrying:'), h('div', { class: 'kit-grid' }, sortKit(opts.equipped).map((g) => kitCard(g, { compact: true }))))
      : null,
    opts.extra ?? null,
    opts.footer?.length ? h('div', { class: 'card-foot' }, opts.footer) : null,
  );
}
