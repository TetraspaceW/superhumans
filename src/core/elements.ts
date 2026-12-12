// The eight elements are the eight trigrams of the bagua. Any element can be
// attached to any power: the element decides flavour text for every power and
// the on-hit effect for every power that deals damage.

export const ELEMENTS = ['天', '澤', '火', '雷', '風', '水', '山', '地'] as const;
export type Element = (typeof ELEMENTS)[number];

export type ElementEffect = 'exalt' | 'mire' | 'burn' | 'shock' | 'gust' | 'drain' | 'bulwark' | 'quake';

export interface ElementInfo {
  key: Element;
  trigram: string;
  pinyin: string;
  en: string;
  /** Adjective form used in power titles: "Lake Mover", "Flame Changer". */
  adj: string;
  color: string;
  effect: ElementEffect;
  effectName: string;
  effectDesc: string;
  /** Whether powers of this element let a hero stand on water. */
  aquatic: boolean;
  lex: {
    noun: string[];
    adj: string[];
    name: string[];
    minion: string[];
  };
}

export const ELEMENT_INFO: Record<Element, ElementInfo> = {
  天: {
    key: '天', trigram: '☰', pinyin: 'tiān', en: 'Heaven', adj: 'Heaven', color: '#ffe9a3',
    effect: 'exalt', effectName: 'Exalt', effectDesc: 'Cannot be dodged. On proc, the hit deals ×1.5 damage.',
    aquatic: false,
    lex: {
      noun: ['light', 'starlight', 'radiance', 'aurora', 'sunfire', 'the open sky'],
      adj: ['radiant', 'celestial', 'gleaming', 'luminous', 'heavenly'],
      name: ['Halo', 'Zenith', 'Aurora', 'Seraph', 'Nimbus', 'Solstice', 'Lumen', 'Empyrean', 'Corona', 'Apex', 'Daybreak', 'Firmament'],
      minion: ['Seraph', 'Light-wisp', 'Halo drone', 'Choir-thing'],
    },
  },
  澤: {
    key: '澤', trigram: '☱', pinyin: 'zé', en: 'Lake', adj: 'Lake', color: '#5fd0bd',
    effect: 'mire', effectName: 'Mire', effectDesc: "Target's movement is quartered on its next turn.",
    aquatic: true,
    lex: {
      noun: ['mist', 'marsh-water', 'brine', 'fog', 'still water', 'bog'],
      adj: ['misty', 'brackish', 'murky', 'glassy', 'sodden'],
      name: ['Mire', 'Fen', 'Brackish', 'Lagoon', 'Bayou', 'Tarn', 'Estuary', 'Haze', 'Reflection', 'Shallows', 'Marshlight', 'Stillwater'],
      minion: ['Bog-thing', 'Mist wraith', 'Reedling', 'Fen hound'],
    },
  },
  火: {
    key: '火', trigram: '☲', pinyin: 'huǒ', en: 'Fire', adj: 'Flame', color: '#ff7043',
    effect: 'burn', effectName: 'Burn', effectDesc: 'Target burns for 25% of the hit at the start of its next 2 turns.',
    aquatic: false,
    lex: {
      noun: ['flame', 'embers', 'plasma', 'heat', 'cinders', 'wildfire'],
      adj: ['burning', 'incandescent', 'smouldering', 'white-hot', 'blazing'],
      name: ['Pyre', 'Cinder', 'Ember', 'Kiln', 'Scorch', 'Flashpoint', 'Brand', 'Ashfall', 'Bonfire', 'Torchsong', 'Sear', 'Crucible'],
      minion: ['Ember hound', 'Cinder imp', 'Flame sprite', 'Ash wight'],
    },
  },
  雷: {
    key: '雷', trigram: '☳', pinyin: 'léi', en: 'Thunder', adj: 'Thunder', color: '#b794ff',
    effect: 'shock', effectName: 'Shock', effectDesc: 'Target loses its next action.',
    aquatic: false,
    lex: {
      noun: ['lightning', 'static', 'thunder', 'arc-light', 'storm-charge'],
      adj: ['crackling', 'thunderous', 'electric', 'galvanic', 'booming'],
      name: ['Volt', 'Arc', 'Thunderclap', 'Livewire', 'Static', 'Tempest', 'Fulgur', 'Surge', 'Boom', 'Stormcall', 'Overcharge', 'Ampere'],
      minion: ['Spark drone', 'Storm hound', 'Ball lightning', 'Arc wisp'],
    },
  },
  風: {
    key: '風', trigram: '☴', pinyin: 'fēng', en: 'Wind', adj: 'Wind', color: '#a6e88a',
    effect: 'gust', effectName: 'Gust', effectDesc: 'Target is hurled away from the attacker, less far the heavier it is, and hurt by every wall it hits.',
    aquatic: false,
    lex: {
      noun: ['wind', 'gales', 'air pressure', 'cyclones', 'updrafts'],
      adj: ['howling', 'gusting', 'whistling', 'weightless', 'roaring'],
      name: ['Gale', 'Zephyr', 'Squall', 'Updraft', 'Mistral', 'Sirocco', 'Whirl', 'Cyclone', 'Kite', 'Draft', 'Jetstream', 'Monsoon'],
      minion: ['Dust devil', 'Wind sylph', 'Gust-wisp', 'Sky eel'],
    },
  },
  水: {
    key: '水', trigram: '☵', pinyin: 'shuǐ', en: 'Water', adj: 'Water', color: '#4c9bff',
    effect: 'drain', effectName: 'Drain', effectDesc: 'Attacker heals 30% of the damage dealt.',
    aquatic: true,
    lex: {
      noun: ['water', 'tides', 'rain', 'torrents', 'deep currents'],
      adj: ['flowing', 'tidal', 'drowning', 'liquid', 'abyssal'],
      name: ['Riptide', 'Undertow', 'Deluge', 'Torrent', 'Fathom', 'Surf', 'Cascade', 'Abyss', 'Wellspring', 'Tidewater', 'Downpour', 'Maelstrom'],
      minion: ['Water elemental', 'Tide crab', 'Rain serpent', 'Drowned one'],
    },
  },
  山: {
    key: '山', trigram: '☶', pinyin: 'shān', en: 'Mountain', adj: 'Mountain', color: '#a3b1bf',
    effect: 'bulwark', effectName: 'Bulwark', effectDesc: 'Attacker gains a shield worth 40% of the damage dealt.',
    aquatic: false,
    lex: {
      noun: ['stone', 'granite', 'bedrock', 'crystal', 'basalt'],
      adj: ['immovable', 'granite', 'crystalline', 'towering', 'adamant'],
      name: ['Bastion', 'Monolith', 'Granite', 'Summit', 'Cairn', 'Obelisk', 'Bulwark', 'Massif', 'Keystone', 'Crag', 'Escarpment', 'Menhir'],
      minion: ['Stone golem', 'Crystal sentinel', 'Gargoyle', 'Cairn-guard'],
    },
  },
  地: {
    key: '地', trigram: '☷', pinyin: 'dì', en: 'Earth', adj: 'Earth', color: '#c98f4a',
    effect: 'quake', effectName: 'Quake', effectDesc: 'Others near the target take 30% splash damage.',
    aquatic: false,
    lex: {
      noun: ['soil', 'sand', 'clay', 'roots', 'tectonic force'],
      adj: ['seismic', 'earthen', 'tectonic', 'loamy', 'subterranean'],
      name: ['Quake', 'Tremor', 'Loam', 'Fault', 'Rift', 'Sinkhole', 'Sediment', 'Bedrock', 'Mudslide', 'Aftershock', 'Landslide', 'Tellurian'],
      minion: ['Mud golem', 'Root beast', 'Sand wurm', 'Clay soldier'],
    },
  },
};

export const elementLabel = (e: Element): string => `${ELEMENT_INFO[e].trigram} ${e} ${ELEMENT_INFO[e].en}`;
