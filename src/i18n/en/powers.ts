import type { Element, Subelement } from '../../core/elements';
import type { PowerClass, TrumpVariant } from '../../core/powers';

/** What each class is called and what it does. `words` go into superhuman names: "Iron Anvil", "Cinderforge". */
export const classes = {
  Mover: {
    name: 'Mover',
    summary: 'Movement: range per turn grows enormously with rating. Also helps dodge.',
    words: ['Dash', 'Stride', 'Skip', 'Drift', 'Rush', 'Blink', 'Runner', 'Jet', 'Flicker'],
  },
  Shaker: {
    name: 'Shaker',
    summary: 'Area attack: hits everything in a square zone, friend or foe.',
    words: ['Storm', 'Field', 'Quake', 'Front', 'Tide', 'Zone', 'Fall', 'Burst'],
  },
  Brute: {
    name: 'Brute',
    summary: 'Durability (HP) and a heavy melee smash. Grants some leaping movement.',
    words: ['Anvil', 'Ram', 'Titan', 'Hulk', 'Juggernaut', 'Brick', 'Bruiser', 'Maul'],
  },
  Breaker: {
    name: 'Breaker',
    summary: 'Enter a breaker state (costs the action) that appends extra powers. Nothing can knock them back while in it.',
    words: ['Shift', 'Phase', 'Flux', 'Ghost', 'State', 'Veil', 'Wraith'],
  },
  Master: {
    name: 'Master',
    summary: 'Summons minions that fight under your command.',
    words: ['Lord', 'Herder', 'Puppeteer', 'Caller', 'Shepherd', 'Monarch', 'Warden'],
  },
  Tinker: {
    name: 'Tinker',
    summary: "Builds gadgets (powers that can be equipped on any teammate) and deploys turrets. Trumps can't affect gadgets or turrets once built.",
    words: ['Smith', 'Wright', 'Gear', 'Forge', 'Works', 'Engine', 'Rig'],
  },
  Blaster: {
    name: 'Blaster',
    summary: 'Ranged attack. Range grows enormously with rating.',
    words: ['Lance', 'Shot', 'Bolt', 'Ray', 'Volley', 'Arrow', 'Flare', 'Gunner'],
  },
  Thinker: {
    name: 'Thinker',
    summary: 'Vision, crits, dodging, and Analyze: expose a target to extra damage.',
    words: ['Sage', 'Oracle', 'Seer', 'Augur', 'Watch', 'Mind', 'Sight'],
  },
  Striker: {
    name: 'Striker',
    summary: 'Touch attack. Hits hard and always applies its element effect.',
    words: ['Touch', 'Hand', 'Palm', 'Grip', 'Fist', 'Edge', 'Kiss'],
  },
  Changer: {
    name: 'Changer',
    summary: 'Transform (costs the action) into a form with appended physical powers.',
    words: ['Beast', 'Form', 'Skin', 'Shape', 'Wolf', 'Hide', 'Mask'],
  },
  Trump: {
    name: 'Trump',
    summary: 'Affects other powers: suppress enemies, empower allies, or mimic.',
    words: ['Null', 'Echo', 'Ace', 'Card', 'Mirror', 'Void', 'Key'],
  },
  Stranger: {
    name: 'Stranger',
    summary: 'Stealth: harder to detect; Vanish to hide; attacks from hiding deal double.',
    words: ['Shade', 'Ghost', 'Whisper', 'Mask', 'Hush', 'Fade', 'Lurk'],
  },
} satisfies Record<PowerClass, { name: string; summary: string; words: string[] }>;

/**
 * The elements: a name, the adjective that goes in power titles ("Lake Mover", "Flame Changer"), the on-hit effect,
 * and the lexicon that flavour text and names are drawn from.
 */
export const elements = {
  天: {
    name: 'Heaven', adj: 'Heaven', effectName: 'Exalt', effectDesc: 'Cannot be dodged. On proc, the hit deals ×1.5 damage.',
    lex: {
      noun: ['light', 'starlight', 'radiance', 'aurora', 'sunfire', 'the open sky'],
      adj: ['radiant', 'celestial', 'gleaming', 'luminous', 'heavenly'],
      name: ['Halo', 'Zenith', 'Aurora', 'Seraph', 'Nimbus', 'Solstice', 'Lumen', 'Empyrean', 'Corona', 'Apex', 'Daybreak', 'Firmament'],
      minion: ['Seraph', 'Light-wisp', 'Halo drone', 'Choir-thing'],
    },
  },
  澤: {
    name: 'Lake', adj: 'Lake', effectName: 'Mire', effectDesc: "Target's movement is quartered on its next turn.",
    lex: {
      noun: ['mist', 'marsh-water', 'brine', 'fog', 'still water', 'bog'],
      adj: ['misty', 'brackish', 'murky', 'glassy', 'sodden'],
      name: ['Mire', 'Fen', 'Brackish', 'Lagoon', 'Bayou', 'Tarn', 'Estuary', 'Haze', 'Reflection', 'Shallows', 'Marshlight', 'Stillwater'],
      minion: ['Bog-thing', 'Mist wraith', 'Reedling', 'Fen hound'],
    },
  },
  火: {
    name: 'Fire', adj: 'Flame', effectName: 'Burn', effectDesc: 'Target burns for 25% of the hit at the start of its next 2 turns.',
    lex: {
      noun: ['flame', 'embers', 'plasma', 'heat', 'cinders', 'wildfire'],
      adj: ['burning', 'incandescent', 'smouldering', 'white-hot', 'blazing'],
      name: ['Pyre', 'Cinder', 'Ember', 'Kiln', 'Scorch', 'Flashpoint', 'Brand', 'Ashfall', 'Bonfire', 'Torchsong', 'Sear', 'Crucible'],
      minion: ['Ember hound', 'Cinder imp', 'Flame sprite', 'Ash wight'],
    },
  },
  雷: {
    name: 'Thunder', adj: 'Thunder', effectName: 'Shock', effectDesc: 'Target loses its next action.',
    lex: {
      noun: ['lightning', 'static', 'thunder', 'arc-light', 'storm-charge'],
      adj: ['crackling', 'thunderous', 'electric', 'galvanic', 'booming'],
      name: ['Volt', 'Arc', 'Thunderclap', 'Livewire', 'Static', 'Tempest', 'Fulgur', 'Surge', 'Boom', 'Stormcall', 'Overcharge', 'Ampere'],
      minion: ['Spark drone', 'Storm hound', 'Ball lightning', 'Arc wisp'],
    },
  },
  風: {
    name: 'Wind', adj: 'Wind', effectName: 'Gust', effectDesc: 'Target is hurled away from the attacker, less far the heavier it is, and hurt by every wall it hits.',
    lex: {
      noun: ['wind', 'gales', 'air pressure', 'cyclones', 'updrafts'],
      adj: ['howling', 'gusting', 'whistling', 'weightless', 'roaring'],
      name: ['Gale', 'Zephyr', 'Squall', 'Updraft', 'Mistral', 'Sirocco', 'Whirl', 'Cyclone', 'Kite', 'Draft', 'Jetstream', 'Monsoon'],
      minion: ['Dust devil', 'Wind sylph', 'Gust-wisp', 'Sky eel'],
    },
  },
  水: {
    name: 'Water', adj: 'Water', effectName: 'Drain', effectDesc: 'Attacker heals 30% of the damage dealt.',
    lex: {
      noun: ['water', 'tides', 'rain', 'torrents', 'deep currents'],
      adj: ['flowing', 'tidal', 'drowning', 'liquid', 'abyssal'],
      name: ['Riptide', 'Undertow', 'Deluge', 'Torrent', 'Fathom', 'Surf', 'Cascade', 'Abyss', 'Wellspring', 'Tidewater', 'Downpour', 'Maelstrom'],
      minion: ['Water elemental', 'Tide crab', 'Rain serpent', 'Drowned one'],
    },
  },
  山: {
    name: 'Mountain', adj: 'Mountain', effectName: 'Bulwark', effectDesc: 'Attacker gains a shield worth 40% of the damage dealt.',
    lex: {
      noun: ['stone', 'granite', 'bedrock', 'crystal', 'basalt'],
      adj: ['immovable', 'granite', 'crystalline', 'towering', 'adamant'],
      name: ['Bastion', 'Monolith', 'Granite', 'Summit', 'Cairn', 'Obelisk', 'Bulwark', 'Massif', 'Keystone', 'Crag', 'Escarpment', 'Menhir'],
      minion: ['Stone golem', 'Crystal sentinel', 'Gargoyle', 'Cairn-guard'],
    },
  },
  地: {
    name: 'Earth', adj: 'Earth', effectName: 'Quake', effectDesc: 'Others near the target take 30% splash damage.',
    lex: {
      noun: ['soil', 'sand', 'clay', 'roots', 'tectonic force'],
      adj: ['seismic', 'earthen', 'tectonic', 'loamy', 'subterranean'],
      name: ['Quake', 'Tremor', 'Loam', 'Fault', 'Rift', 'Sinkhole', 'Sediment', 'Bedrock', 'Mudslide', 'Aftershock', 'Landslide', 'Tellurian'],
      minion: ['Mud golem', 'Root beast', 'Sand wurm', 'Clay soldier'],
    },
  },
} satisfies Record<Element, { name: string; adj: string; effectName: string; effectDesc: string; lex: Record<'noun' | 'adj' | 'name' | 'minion', string[]> }>;

/** The subelements: what each is called and its words. What it does on a hit is up to its element. */
export const subelements = {
  王: {
    name: 'King', adj: 'King',
    lex: {
      noun: ['royal decrees', 'crownfire', 'majesty', 'golden banners', 'sovereign will'],
      adj: ['regal', 'sovereign', 'imperial', 'crowned', 'kingly'],
      name: ['Regent', 'Diadem', 'Sceptre', 'Crown', 'Majesty', 'Throne', 'Dynast', 'Coronet', 'Sovereign', 'Emperor', 'Edict', 'Rex'],
      minion: ['Royal guard', 'Crowned knight', 'Herald', 'Throne-warden'],
    },
  },
  金: {
    name: 'Metal', adj: 'Metal',
    lex: {
      noun: ['steel', 'molten gold', 'quicksilver', 'iron filings', 'razor wire'],
      adj: ['gilded', 'metallic', 'burnished', 'chrome', 'razor-edged'],
      name: ['Mercury', 'Chrome', 'Ingot', 'Gilt', 'Alloy', 'Rivet', 'Bullion', 'Tungsten', 'Sterling', 'Cobalt', 'Platinum', 'Filigree'],
      minion: ['Steel automaton', 'Gilded sentinel', 'Blade swarm', 'Chrome hound'],
    },
  },
  玉: {
    name: 'Jade', adj: 'Jade',
    lex: {
      noun: ['jade', 'nephrite', 'green glass', 'carved seals', 'polished jade'],
      adj: ['jade', 'translucent', 'flawless', 'polished', 'serene'],
      name: ['Jade', 'Nephrite', 'Celadon', 'Viridian', 'Signet', 'Talisman', 'Amulet', 'Cabochon', 'Verdigris', 'Pendant', 'Lapidary', 'Jadeite'],
      minion: ['Jade warrior', 'Jade rabbit', 'Carved lion', 'Nephrite serpent'],
    },
  },
  虫: {
    name: 'Insect', adj: 'Insect',
    lex: {
      noun: ['locusts', 'hornets', 'silk', 'chitin', 'beetles'],
      adj: ['swarming', 'buzzing', 'chitinous', 'skittering', 'many-legged'],
      name: ['Mantis', 'Hornet', 'Locust', 'Scarab', 'Cicada', 'Chrysalis', 'Moth', 'Weevil', 'Antenna', 'Beetle', 'Gossamer', 'Mandible'],
      minion: ['Giant hornet', 'Locust swarm', 'Scarab', 'Silk moth'],
    },
  },
  工: {
    name: 'Artisan', adj: 'Artisan',
    lex: {
      noun: ['sawdust', 'scaffolding', 'plumb lines', 'timber', 'flying tools'],
      adj: ['handcrafted', 'riveted', 'jointed', 'well-made', 'industrious'],
      name: ['Mason', 'Chisel', 'Lathe', 'Plumbline', 'Dovetail', 'Mallet', 'Scaffold', 'Journeyman', 'Joiner', 'Trowel', 'Girder', 'Foreman'],
      minion: ['Clockwork labourer', 'Timber golem', 'Scaffold spider', 'Tool swarm'],
    },
  },
  狗: {
    name: 'Dog', adj: 'Dog',
    lex: {
      noun: ['spectral hounds', 'howls', 'fangs', 'bristling fur', 'baying packs'],
      adj: ['snarling', 'loyal', 'baying', 'shaggy', 'dogged'],
      name: ['Mastiff', 'Fang', 'Howl', 'Cerberus', 'Rottweiler', 'Barghest', 'Mongrel', 'Growl', 'Bloodhound', 'Kennel', 'Watchdog', 'Hackles'],
      minion: ['Stone mastiff', 'Guard dog', 'Wolfhound', 'Foo dog'],
    },
  },
  猫: {
    name: 'Cat', adj: 'Cat',
    lex: {
      noun: ['claws', 'velvet shadows', 'moonlit whiskers', 'phantom cats', 'purring'],
      adj: ['feline', 'slinking', 'velvet', 'sharp-clawed', 'purring'],
      name: ['Whisker', 'Claw', 'Tabby', 'Calico', 'Lynx', 'Pounce', 'Bastet', 'Prowl', 'Ocelot', 'Velvet', 'Caterwaul', 'Sphinx'],
      minion: ['Alley cat', 'Mist panther', 'Phantom lynx', 'Marsh tiger'],
    },
  },
  魔: {
    name: 'Demon', adj: 'Demon',
    lex: {
      noun: ['hellfire', 'brimstone', 'curses', 'infernal smoke', 'black flame'],
      adj: ['infernal', 'demonic', 'accursed', 'unholy', 'horned'],
      name: ['Hellion', 'Brimstone', 'Imp', 'Malefic', 'Pandemonium', 'Fiend', 'Diabolus', 'Hex', 'Perdition', 'Asmodeus', 'Tempter', 'Gehenna'],
      minion: ['Lesser demon', 'Horned imp', 'Hellhound', 'Brimstone fiend'],
    },
  },
  冰: {
    name: 'Ice', adj: 'Ice',
    lex: {
      noun: ['ice', 'frost', 'hail', 'snow', 'glacial cold'],
      adj: ['frozen', 'glacial', 'frigid', 'icy', 'frostbitten'],
      name: ['Frostbite', 'Icicle', 'Glacier', 'Permafrost', 'Hoarfrost', 'Blizzard', 'Rime', 'Avalanche', 'Floe', 'Winter', 'Sleet', 'Tundra'],
      minion: ['Ice golem', 'Frost wolf', 'Snow wraith', 'Icicle swarm'],
    },
  },
  龍: {
    name: 'Dragon', adj: 'Dragon',
    lex: {
      noun: ['dragon breath', 'dragon scales', 'coiling thunderheads', 'dragon pearls', 'ancient wrath'],
      adj: ['draconic', 'serpentine', 'scaled', 'coiling', 'ancient'],
      name: ['Wyrm', 'Drake', 'Wyvern', 'Hydra', 'Longwang', 'Scale', 'Talon', 'Basilisk', 'Leviathan', 'Ryujin', 'Fafnir', 'Tiamat'],
      minion: ['Drakeling', 'Storm wyrm', 'Pearl dragon', 'Wyvern'],
    },
  },
  土: {
    name: 'Soil', adj: 'Soil',
    lex: {
      noun: ['mud', 'dust', 'peat', 'silt', 'topsoil'],
      adj: ['muddy', 'dusty', 'fertile', 'crumbling', 'freshly dug'],
      name: ['Clod', 'Humus', 'Furrow', 'Peat', 'Topsoil', 'Terracotta', 'Adobe', 'Silt', 'Dustbowl', 'Barrow', 'Compost', 'Fallow'],
      minion: ['Terracotta warrior', 'Mudling', 'Giant mole', 'Dirt mound'],
    },
  },
  狐: {
    name: 'Fox', adj: 'Fox',
    lex: {
      noun: ['foxfire', 'illusions', 'fox spirits', 'russet fur', 'moonlit rain'],
      adj: ['vulpine', 'cunning', 'bewitching', 'nine-tailed', 'sly'],
      name: ['Vixen', 'Kitsune', 'Reynard', 'Huli', 'Foxglove', 'Ninetails', 'Trickster', 'Russet', 'Brushtail', 'Inari', 'Daji', 'Sunshower'],
      minion: ['Fox spirit', 'Foxfire wisp', 'Nine-tailed kit', 'River fox'],
    },
  },
} satisfies Record<Subelement, { name: string; adj: string; lex: Record<'noun' | 'adj' | 'name' | 'minion', string[]> }>;

/** What each rating is worth, in people. */
export const ratings: Record<number, string> = {
  1: 'minor',
  2: 'peak civilian',
  3: 'armed trained human',
  4: 'squad of armed trained humans',
  5: 'superhuman',
  6: 'superhuman + squad',
  7: '2–3 superhumans + 2 squads',
  8: 'team of superhumans',
  9: 'above team of superhumans',
  10: 'class of its own',
};

export const powers = {
  /** "Flame Changer": a power's element and class. */
  name: (adj: string, cls: string) => `${adj} ${cls}`,
  /** "Flame Changer 4" */
  title: (name: string, rating: number) => `${name} ${rating}`,
  /** "Pistol (Blaster 3)" */
  gearTitle: (gear: string, cls: string, rating: number) => `${gear} (${cls} ${rating})`,
  /** Flavour text per class; {noun} and {adj} come from the element's lexicon. */
  desc: {
    Mover: [
      'Travels as a streak of {noun}.',
      'Rides {adj} currents across the city.',
      'Steps into {noun} and steps out somewhere else.',
      'Leaves a trail of {noun} as they sprint.',
      'Flies on wings of {noun}.',
    ],
    Shaker: [
      'Fills an area with {adj} {noun}.',
      'Makes the surroundings erupt in {noun}.',
      'Calls down a storm of {noun} over a wide area.',
      'Turns the ground into a field of {noun}.',
    ],
    Brute: [
      'Body hardened with {noun}; hits like a freight train.',
      'Skin of {adj} armor and crushing strength.',
      'Grows denser and stronger, wreathed in {noun}.',
      'Shrugs off harm; fists crackle with {noun}.',
    ],
    Breaker: [
      'Becomes a being of living {noun}.',
      'Shifts into a {adj} state where the usual rules stop applying.',
      'Dissolves into {noun}, gaining new abilities.',
    ],
    Master: [
      'Summons creatures of {noun}.',
      'Commands {adj} servitors.',
      'Shapes {noun} into obedient minions.',
    ],
    Tinker: [
      'Builds {adj} devices powered by {noun}.',
      'Specialist in {noun}-based technology.',
      'Workshop full of {adj} prototypes.',
    ],
    Blaster: [
      'Fires bolts of {noun}.',
      'Projects a {adj} beam.',
      'Hurls {noun} at long range.',
      'Snipes with condensed {noun}.',
    ],
    Thinker: [
      'Reads the flow of {noun} to predict what comes next.',
      'Senses everything touched by {noun}.',
      'Perceives the world as {adj} patterns.',
      'Hears what the {noun} whispers.',
    ],
    Striker: [
      'Touch infuses the target with {noun}.',
      'Hands sheathed in {adj} force.',
      'A single touch unleashes {noun} inside the target.',
    ],
    Changer: [
      'Transforms into a {adj} beast.',
      'Takes on a monstrous form of {noun}.',
      'Body reshapes itself out of {noun}.',
    ],
    Trump: [], // variant-specific, below
    Stranger: [
      'Hides within {noun}.',
      'Becomes unnoticeable, wrapped in a {adj} haze.',
      'Bends perception with {noun}.',
    ],
  } satisfies Record<PowerClass, string[]>,
  /** Flavour text for Trumps, by what they do. */
  trumpDesc: {
    suppress: ['Smothers nearby powers in {noun}.', 'Nullifies powers with a {adj} aura.'],
    empower: ["Charges allies' powers with {noun}.", 'Amplifies powers with a {adj} resonance.'],
    mimic: ['Copies a power, rendering it in {noun}.', "Steals a {adj} reflection of another's power."],
  } satisfies Record<TrumpVariant, string[]>,
  /** What each kind of Trump does, in the rules. */
  trumpRules: {
    suppress: 'Suppress: an enemy loses rating on all powers for 2 turns, and so do their minions (powers at 0 stop working; equipment, gadgets, drones and mundanes are unaffected).',
    empower: "Empower: an ally's powers gain rating for 2 turns (equipment, gadgets and mundanes are unaffected).",
    mimic: "Mimic: copy a target's strongest power for the rest of the fight (capped at this rating; equipment, gadgets and mundanes cannot be copied).",
  } satisfies Record<TrumpVariant, string>,
};
