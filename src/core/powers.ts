import { strings } from '../i18n';
import type { Affinity, Element, Subelement } from './elements';

export const CLASSES = [
  'Mover', 'Shaker', 'Brute', 'Breaker', 'Master', 'Tinker',
  'Blaster', 'Thinker', 'Striker', 'Changer', 'Trump', 'Stranger',
] as const;
export type PowerClass = (typeof CLASSES)[number];

export type TrumpVariant = 'suppress' | 'empower' | 'mimic';

export interface Power {
  id: string;
  cls: PowerClass;
  rating: number; // 1..10
  element: Element;
  /** Which kind of its element it is. Missing means the plain element. */
  subelement?: Subelement;
  desc: string;
  /** Trump only: what the trump does to other powers. */
  variant?: TrumpVariant;
  /**
   * Nested powers. Their meaning depends on the class:
   *  Breaker – appended while in breaker state
   *  Changer – appended while in changed form
   *  Tinker  – gadgets that can be equipped on any team member
   *  Master  – template powers given to each summoned minion
   */
  sub?: Power[];
  /** Set on gadget powers: the name of the tinker who built it. */
  builtBy?: string;
  /**
   * Not a power at all: an unpowered human's training, or a piece of equipment. Rated and used like a power of its
   * class, but it never lets anyone leap, smash through walls, or count as a parahuman.
   */
  mundane?: boolean;
  /** Set on equipment: the item's name. Bought rather than built, so anyone on the team can carry it. */
  gear?: string;
  /** Set on a drone's own powers, which are machinery: mundane, but nobody's training. */
  machine?: boolean;
}

/** What a class is called and what it does are in strings.classes. */
export interface ClassInfo {
  symbol: string;
}

export const CLASS_INFO: Record<PowerClass, ClassInfo> = {
  Mover: { symbol: '➤' },
  Shaker: { symbol: '◎' },
  Brute: { symbol: '■' },
  Breaker: { symbol: '◈' },
  Master: { symbol: '♛' },
  Tinker: { symbol: '⚙' },
  Blaster: { symbol: '✦' },
  Thinker: { symbol: '◉' },
  Striker: { symbol: '✋' },
  Changer: { symbol: '❖' },
  Trump: { symbol: '♠' },
  Stranger: { symbol: '◌' },
};

/** What a piece of equipment is called. `gear` is its English name, which is what saves keep. */
export const gearName = (gear: string): string => (strings.gear as Record<string, { name: string } | undefined>)[gear]?.name ?? gear;

/** What an element, or the subelement if there is one, is called and the words it lends to flavour text. */
export const affinityText = (a: Affinity) => (a.subelement ? strings.subelements[a.subelement] : strings.elements[a.element]);

/** "Flame Changer", or for training just "Changer". */
export function powerName(p: Pick<Power, 'cls' | 'element' | 'subelement' | 'mundane'>): string {
  const cls = strings.classes[p.cls].name;
  return p.mundane ? cls : strings.powers.name(affinityText(p).adj, cls);
}

export function powerTitle(p: Pick<Power, 'cls' | 'element' | 'subelement' | 'rating' | 'mundane' | 'gear'>): string {
  if (p.gear) return strings.powers.gearTitle(gearName(p.gear), strings.classes[p.cls].name, p.rating);
  return strings.powers.title(powerName(p), p.rating);
}

export function describePower(
  cls: PowerClass,
  affinity: Affinity,
  pick: <T>(arr: readonly T[]) => T,
  variant?: TrumpVariant,
): string {
  const lex = affinityText(affinity).lex;
  const templates = cls === 'Trump' ? strings.powers.trumpDesc[variant ?? 'suppress'] : strings.powers.desc[cls];
  return pick(templates).replace('{noun}', pick(lex.noun)).replace('{adj}', pick(lex.adj));
}
