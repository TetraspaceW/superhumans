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
