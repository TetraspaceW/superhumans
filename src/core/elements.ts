// The eight elements are the eight trigrams of the bagua. Any element can be
// attached to any power: the element decides flavour text for every power and
// the on-hit effect for every power that deals damage.

export const ELEMENTS = ['天', '澤', '火', '雷', '風', '水', '山', '地'] as const;
export type Element = (typeof ELEMENTS)[number];

export type ElementEffect = 'exalt' | 'mire' | 'burn' | 'shock' | 'gust' | 'drain' | 'bulwark' | 'quake';

/** What an element is called, its effect's name and the words it lends to flavour text are in strings.elements. */
export interface ElementInfo {
  key: Element;
  trigram: string;
  pinyin: string;
  color: string;
  effect: ElementEffect;
  /** Whether powers of this element let a hero stand on water. */
  aquatic: boolean;
}

export const ELEMENT_INFO: Record<Element, ElementInfo> = {
  天: { key: '天', trigram: '☰', pinyin: 'tiān', color: '#ffe9a3', effect: 'exalt', aquatic: false },
  澤: { key: '澤', trigram: '☱', pinyin: 'zé', color: '#5fd0bd', effect: 'mire', aquatic: true },
  火: { key: '火', trigram: '☲', pinyin: 'huǒ', color: '#ff7043', effect: 'burn', aquatic: false },
  雷: { key: '雷', trigram: '☳', pinyin: 'léi', color: '#b794ff', effect: 'shock', aquatic: false },
  風: { key: '風', trigram: '☴', pinyin: 'fēng', color: '#a6e88a', effect: 'gust', aquatic: false },
  水: { key: '水', trigram: '☵', pinyin: 'shuǐ', color: '#4c9bff', effect: 'drain', aquatic: true },
  山: { key: '山', trigram: '☶', pinyin: 'shān', color: '#a3b1bf', effect: 'bulwark', aquatic: false },
  地: { key: '地', trigram: '☷', pinyin: 'dì', color: '#c98f4a', effect: 'quake', aquatic: false },
};

// Subelements are narrower kinds of an element. A power of one keeps its element's on-hit effect, field and everything
// else in the rules; the subelement gives it a name, a colour and flavour text of its own. To add one, add it here and
// give it its words in strings.subelements.

export const SUBELEMENTS = ['王', '金', '玉', '虫', '工', '狗', '猫', '魔', '冰', '龍', '土', '狐'] as const;
export type Subelement = (typeof SUBELEMENTS)[number];

export interface SubelementInfo {
  /** The element it's a kind of. */
  element: Element;
  pinyin: string;
  color: string;
}

// Mostly after what the trigrams traditionally stand for: ☰ is the ruler, metal and jade, ☴ the artisan, ☳ the dragon, ☵ the fox, ☶ the dog. 虫 is the insect inside
// the character 風, and ☱ is the west, home of the White Tiger. 魔 and 冰 go by feel:
// hellfire, and frozen water.
export const SUBELEMENT_INFO: Record<Subelement, SubelementInfo> = {
  王: { element: '天', pinyin: 'wáng', color: '#ffc93d' },
  金: { element: '天', pinyin: 'jīn', color: '#dfe3ea' },
  玉: { element: '天', pinyin: 'yù', color: '#4fc98a' },
  虫: { element: '風', pinyin: 'chóng', color: '#c3d94e' },
  工: { element: '風', pinyin: 'gōng', color: '#9cc4e4' },
  狗: { element: '山', pinyin: 'gǒu', color: '#c9ab8a' },
  猫: { element: '澤', pinyin: 'māo', color: '#f0a3c4' },
  魔: { element: '火', pinyin: 'mó', color: '#d13a6a' },
  冰: { element: '水', pinyin: 'bīng', color: '#bdf4ff' },
  龍: { element: '雷', pinyin: 'lóng', color: '#d07bff' },
  土: { element: '地', pinyin: 'tǔ', color: '#b0704f' },
  狐: { element: '水', pinyin: 'hú', color: '#f2a65a' },
};

export const subelementsOf = (e: Element): Subelement[] => SUBELEMENTS.filter((s) => SUBELEMENT_INFO[s].element === e);

/** An element, and which kind of it if it isn't the plain one. */
export interface Affinity {
  element: Element;
  subelement?: Subelement;
}

export const affinityColor = (a: Affinity): string => (a.subelement ? SUBELEMENT_INFO[a.subelement] : ELEMENT_INFO[a.element]).color;
