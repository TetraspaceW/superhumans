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

/** What a power's class does. An unpowered human's skills work like powers, but their Brute rating doesn't make them leap. */
function classSummary(p: Power): string {
  if (!p.mundane) return CLASS_INFO[p.cls].summary;
  if (p.cls === 'Brute') return 'Training that keeps them standing: durability (HP) and a heavy melee hit, but no leaping and no smashing through walls.';
  return `${CLASS_INFO[p.cls].summary} Training and kit, not a power.`;
}

/** A compact one-line chip for a power. */
export function powerChip(p: Power, opts: { unknown?: boolean } = {}): HTMLElement {
  if (opts.unknown) return h('span', { class: 'chip unknown', title: 'Not yet observed. A Thinker can Analyze this target.' }, '? Unknown power');
  const info = ELEMENT_INFO[p.element];
  return h(
    'span',
    {
      class: `chip${p.builtBy ? ' gadget' : ''}`,
      style: { '--c': info.color },
      title: `${powerTitle(p)}${p.builtBy ? ` (gadget built by ${p.builtBy})` : ''} — ${p.desc}\n${classSummary(p)}`,
    },
    h('span', { class: 'sym' }, CLASS_INFO[p.cls].symbol),
    p.mundane ? `${p.cls} ` : `${info.adj} ${p.cls} `,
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
      h('span', { class: 'ptitle', title: classSummary(p) }, p.mundane ? p.cls : `${info.adj} ${p.cls}`),
      ratingBadge(p.rating),
      elementBadge(p.element),
      p.builtBy ? h('span', { class: 'muted small' }, `gadget by ${p.builtBy}`) : null,
      p.mundane ? h('span', { class: 'muted small' }, 'training, not a power') : null,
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

export function heroCard(hero: Hero, opts: { footer?: (HTMLElement | null)[]; gadgetExtra?: (g: Power) => HTMLElement | null; equipped?: Power[] } = {}): HTMLElement {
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
      ? h('div', { class: 'equipped' }, h('div', { class: 'sublabel' }, 'Equipped gadgets:'), opts.equipped.map((g) => powerChip(g)))
      : null,
    opts.footer?.length ? h('div', { class: 'card-foot' }, opts.footer) : null,
  );
}
