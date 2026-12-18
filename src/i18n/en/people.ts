import type { CrimeId, GearId, GearType, HireKind, MookKind } from '../../core/generate';

/** Who gets clear and comes back to help, rather than running for home (see strings.people.guard). */
const GUARD = 'Security guard';

// Lists the game picks from at random: a translation can have more or fewer words in any of them.

/** Superhuman names: an element's name ("Cinder") alone, run into a class word ("Cinderforge"), or with a title. */
export const names = {
  titles: ['Lady', 'Captain', 'Doctor', 'Mister', 'Miss', 'Sister', 'Brother', 'Major', 'Saint', 'Baron', 'Madame', 'The'],
  adjs: ['Iron', 'Black', 'Silver', 'Red', 'Quiet', 'Last', 'Hollow', 'Bright', 'Crimson', 'Grey', 'Golden', 'Broken', 'Little', 'Grand', 'Glass', 'Paper'],
  /** "Cinderforge": an element's name and a class word. */
  compound: (name: string, word: string) => name + word.toLowerCase(),
  /** "Captain Cinder" */
  titled: (title: string, name: string) => `${title} ${name}`,
  /** "Iron Anvil": an adjective and a class word. */
  described: (adj: string, word: string) => `${adj} ${word}`,
  /** Unpowered humans have ordinary names. */
  first: [
    'Mara', 'Dale', 'Ines', 'Tomasz', 'Yusuf', 'Keiko', 'Ray', 'Niamh', 'Abel', 'Sasha', 'Devi', 'Joaquín', 'Lena', 'Marcus',
    'Wren', 'Ola', 'Hal', 'Rosa', 'Kwame', 'Petra', 'Jun', 'Teo', 'Bea', 'Ibrahim', 'Freya', 'Sol', 'Anouk', 'Cass', 'Viktor', 'Imani',
  ],
  last: [
    'Voss', 'Okafor', 'Reyes', 'Kowalski', 'Haddad', 'Tanaka', 'Brannigan', 'Doyle', 'Mensah', 'Lindqvist', 'Moreau', 'Castellano',
    'Park', 'Quint', 'Holloway', 'Abara', 'Kerr', 'Delacroix', 'Novak', 'Ferreira', 'Strand', 'Calloway', 'Rourke', 'Varga', 'Ochoa',
  ],
  full: (first: string, last: string) => `${first} ${last}`,
  /** A villain who took a name somebody already had: "Halo II". */
  inherited: (name: string, n: number) => `${name} ${['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X'][n] ?? n}`,
};

export const people = {
  occupations: [
    'paramedic', 'bike courier', 'retired boxer', 'grad student', 'dockworker', 'line cook',
    'high-school teacher', 'ex-soldier', 'street artist', 'night-shift nurse', 'stockbroker',
    'runaway', 'firefighter', 'librarian', 'session drummer', 'lifeguard', 'crane operator', 'tattoo artist',
  ],
  triggers: [
    'during a building collapse', 'after being trapped in a flood', 'in the middle of a bank robbery',
    'during a lightning storm', 'when their car went off a bridge', 'after three days lost in the hills',
    'during a gang shootout', 'when a chemical plant caught fire', 'on the worst day of their life',
    'while trying to save a stranger', 'during the blackout last winter',
  ],
  /** A superhuman's bio. */
  bio: (occupation: string, trigger: string) => `Former ${occupation} who triggered ${trigger}.`,
  /** Unpowered goons: what they're called and what they carry. */
  mooks: {
    enforcer: { name: 'Gang enforcer', desc: 'Carries a rifle loaded with incendiary rounds.' },
    mercenary: { name: 'Mercenary', desc: 'Carries a shock-rifle and body armour.' },
    cultist: { name: 'Cult gunman', desc: 'Carries a shotgun and a lot of conviction.' },
    thug: { name: 'Street thug', desc: 'Swings a length of pipe.' },
    brawler: { name: 'Brawler', desc: 'Fights dirty with a knife.' },
  } satisfies Record<MookKind, { name: string; desc: string }>,
  /** A security guard who gets clear draws their gun and comes back to help: what they're called, carry and know. */
  guard: {
    name: GUARD,
    gun: { name: 'Service revolver', desc: 'Carried on every shift for years, and fired only at the range.' },
    training: 'Knows how to put someone on the floor and keep them there.',
  },
  armedBio: 'An armed, trained, entirely unpowered human.',
  thugBio: 'An unpowered tough with a weapon and a grudge.',
  /** People you can hire: who they are, and a line for each thing they've trained in, in order. */
  hires: {
    tough: {
      role: 'Street tough', bio: 'Will hit whoever you point at, for cash.',
      training: ['Fights dirty: headbutts, elbows, whatever is to hand.'],
    },
    bouncer: {
      role: 'Bouncer', bio: 'Has thrown out drunks, gangsters and, once, briefly, a superhuman.',
      training: ['Big, and very good at throwing people out of places.'],
    },
    investigator: {
      role: 'Private investigator', bio: 'Knows the city, its gangs, and who owes whom.',
      training: ['Notices everything and forgets none of it.'],
    },
    gun: {
      role: 'Hired gun', bio: 'Used to enforce for a gang; now works for whoever pays.',
      training: ['Fights dirty when the ammo runs out.'],
    },
    contractor: {
      role: 'Security contractor', bio: 'Spent ten years guarding oil fields and embassies.',
      training: ['Drilled to hold a position.'],
    },
    bodyguard: {
      role: 'Bodyguard', bio: 'Has kept three diplomats and a pop star alive.',
      training: ['The habit of stepping in front of bullets.'],
    },
    soldier: {
      role: 'Ex-soldier', bio: 'Two tours abroad; came home to a city full of superhumans.',
      training: ['Basic training, and two tours of using it.'],
    },
    swat: {
      role: 'SWAT veteran', bio: 'Twenty years of kicking in doors.',
      training: ['Goes through a door first and stays standing.'],
    },
    marksman: {
      role: 'Marksman', bio: 'Former police sniper.',
      training: ['Lies still under a tarp for hours.'],
    },
    burglar: {
      role: 'Cat burglar', bio: 'Never been caught, and would like to keep it that way.',
      training: ['Gets in through skylights, vents and windows nobody locks.'],
    },
    prizefighter: {
      role: 'Prizefighter', bio: 'Undefeated on the underground circuit.',
      training: ['Takes a punch and gives back worse.'],
    },
    agent: {
      role: 'Secret agent', bio: 'Officially retired. Unofficially, nobody retires.',
      training: [
        'Fights through rooms full of armed guards and walks out without a crease.',
        'Passes for a waiter, a guest or a guard.',
        'Clocks every exit and every gun on the way in.',
      ],
    },
    master: {
      role: 'Martial arts master', bio: 'Runs a dojo downtown. The gangs give it a wide berth.',
      training: [
        'Decades of training: turns aside blows that should break bones.',
        'Throws attackers twice their size across the room.',
        'Sees the punch before it is thrown.',
      ],
    },
    assassin: {
      role: 'Assassin', bio: 'Retired from the trade, with a long list of old contracts and a new conscience.',
      training: [
        'Knows exactly where to strike.',
        'Nobody remembers seeing them arrive.',
        'Hard to kill, and harder to catch.',
      ],
    },
    commando: {
      role: 'Commando', bio: 'Special forces veteran, worth a squad on their own.',
      training: ['Has walked away from fights that killed whole squads.'],
    },
    vigilante: {
      role: 'Masked vigilante', bio: 'Has been cleaning up the docks for years without a single power.',
      training: [
        'Years of training: takes on whole gangs alone.',
        'A detective first: studies every enemy before the fight.',
        'Strikes from the shadows.',
      ],
    },
  } satisfies Record<HireKind, { role: string; bio: string; training: string[] }>,
  /** "Bodyguard. Has kept three diplomats and a pop star alive. No powers." */
  hireBio: (role: string, bio: string) => `${role}. ${bio} No powers.`,
};

/** Equipment, by the English name saves know it by. A drone has a line for each power its drones have, in order. */
export const gear: Record<GearId, { name: string; desc: string; drone?: string[] }> = {
  'Combat knife': { name: 'Combat knife', desc: 'Short, sharp and easy to hide.' },
  'Riot baton': { name: 'Riot baton', desc: 'Blocks as well as it hits.' },
  Pistol: { name: 'Pistol', desc: 'A compact sidearm, easy to hide and steady in a firefight.' },
  'Incendiary rifle': { name: 'Incendiary rifle', desc: 'A rifle loaded with incendiary rounds.' },
  'Shock-rifle': { name: 'Shock-rifle', desc: 'Fires tethered shock darts.' },
  'Combat shotgun': { name: 'Combat shotgun', desc: 'Knocks people off their feet.' },
  'Sniper rifle': { name: 'Sniper rifle', desc: 'Scoped, long-barrelled, and hits hard from afar.' },
  'Incendiary grenades': { name: 'Incendiary grenades', desc: 'Sets a room alight.' },
  'Flash-bangs': { name: 'Flash-bangs', desc: 'Nobody can hide or dodge in the glare.' },
  'Body armour': { name: 'Body armour', desc: 'Ceramic plates over Kevlar, and an armoured elbow to hit back with.' },
  'Thermal goggles': { name: 'Thermal goggles', desc: 'Shows body heat, even through walls.' },
  'Recon drone': {
    name: 'Recon drone', desc: 'A quadcopter with a camera, to fly ahead and see who is there.',
    drone: ['Four rotors and a battery.'],
  },
  'Strike drone': {
    name: 'Strike drone', desc: 'Two armed quadcopters that dive on whoever you point them at.',
    drone: ['Four rotors and a racing motor.', 'Drops an incendiary charge from point-blank range.'],
  },
};

export const gearTypes: Record<GearType, string> = {
  firearms: 'Firearms',
  melee: 'Melee',
  grenades: 'Grenades',
  armour: 'Armour',
  goggles: 'Thermal goggles',
  drones: 'Drones',
};

/** Gang names: "Iron Teeth", or after the founder's element, "Cinder Syndicate". */
export const gangs = {
  first: ['Iron', 'Black', 'Red', 'Merchant', 'Hollow', 'Ninth', 'Night', 'Gold', 'Dragon', 'Ghost', 'Salt', 'Ash'],
  second: ['Saints', 'Dogs', 'Syndicate', 'Court', 'Teeth', 'Brigade', 'Cartel', 'Choir', 'Hand', 'Union', 'Lanterns'],
  name: (first: string, second: string) => `${first} ${second}`,
};

/** What the map calls a crew. */
export const crews = {
  /** Goons with no superhuman to lead them: "The Iron Teeth". */
  gang: (gang: string) => `The ${gang}`,
  /** A superhuman on their own. */
  catastrophe: (name: string) => `${name}, a walking catastrophe`,
  rogue: (name: string) => `${name}, gone rogue`,
  back: (name: string) => `${name}, back for more`,
  spree: (name: string) => `${name}, on a spree`,
  atLarge: (name: string) => `${name}, still at large`,
  crew: (name: string) => `${name}'s crew`,
  withGang: (name: string, gang: string) => `${name} and the ${gang}`,
  ofGang: (name: string, gang: string) => `${name} of the ${gang}`,
  /** Goons with nobody to lead them: a gang's, or what's left of a superhuman's crew. */
  goons: (gang: string) => `${gang} goons`,
  formerGoons: (lead: string) => `${lead}'s goons`,
  armedGoons: 'Armed goons',
  /** Who's behind a job, for the news. */
  gangGoons: (gang: string) => `The ${gang}'s goons`,
  /** A turf war: "Halo and the Iron Teeth vs Ash Court goons". */
  versus: (ours: string, theirs: string) => `${ours} vs ${theirs}`,
  /** What the news says they're up to. */
  reported: (crime: string) => `Reported ${crime}.`,
  /**
   * "Reported robbing a bank in the northern suburbs (4 hostages)." `note` comes from civilianNote; `rival` is the
   * other gang, at a turf war.
   */
  reportedIn: (crime: string, place: string, note: string, rival?: string) => `Reported ${crime}${rival ? ` with the ${rival}` : ''} in ${place}${note}.`,
};

/**
 * What the news says a crew is doing ("robbing a bank"), what the battle map calls the scene ("the bank"), and who
 * gets caught up in it: the first is always there, and someone listed twice turns up twice as often.
 */
export const crimes: Record<CrimeId, { text: string; place: string; civilians: string[] }> = {
  bank: { text: 'robbing a bank', place: 'the bank', civilians: ['Bank manager', 'Bank teller', 'Customer', 'Customer', GUARD] },
  jeweller: { text: 'robbing a jewellery store', place: 'the jewellery store', civilians: ['Jeweller', 'Customer', GUARD] },
  councillor: { text: 'kidnapping a city councillor', place: 'the council offices', civilians: ['City councillor', 'Aide', 'Office worker'] },
  evidence: { text: 'raiding a police evidence locker', place: 'the police station', civilians: ['Evidence clerk', 'Police officer'] },
  nightclub: { text: 'holding a nightclub hostage', place: 'the nightclub', civilians: ['Bartender', 'Clubgoer', 'Clubgoer', 'Bouncer'] },
  workshop: { text: "trying to steal a Tinker's workshop", place: 'the workshop', civilians: ['Lab technician', 'Apprentice'] },
  shakedown: { text: 'shaking down a corner shop', place: 'the corner shop', civilians: ['Shopkeeper', 'Customer'] },
  family: { text: 'holding a family hostage', place: 'the house', civilians: ['Homeowner', 'Family member'] },
  ferry: { text: 'holding up the ferry terminal', place: 'the ferry terminal', civilians: ['Ferry passenger', 'Ferry passenger', 'Deckhand'] },
  docks: { text: 'tearing up the docks', place: 'the docks', civilians: ['Dockworker'] },
  'armoured-car': { text: 'hijacking an armoured car', place: 'the armoured car', civilians: [GUARD, 'Driver'] },
  rampage: { text: 'rampaging through the streets', place: 'the rampage', civilians: ['Bystander', 'Commuter'] },
  'turf-war': { text: 'fighting a turf war', place: 'the turf war', civilians: ['Bystander'] },
  tissue: { text: 'stealing tissue samples', place: 'the hospital', civilians: ['Pathologist', 'Nurse', 'Nurse', 'Patient', 'Porter', GUARD] },
  research: { text: 'stealing scientific research', place: 'the laboratory', civilians: ['Research scientist', 'Lab technician', 'Lab technician', 'Postdoc', GUARD] },
  hacking: { text: 'hacking security systems', place: 'the security office', civilians: ['Systems administrator', GUARD, GUARD, 'Office worker'] },
  petty: { text: 'engaging in petty robbery', place: 'the robbery', civilians: ['Passer-by', 'Passer-by', 'Shopper', 'Tourist'] },
  checkpoint: { text: 'setting up a checkpoint', place: 'the checkpoint', civilians: ['Motorist', 'Motorist', 'Cyclist', 'Delivery driver'] },
  arms: { text: 'performing an arms deal', place: 'the warehouse', civilians: ['Night watchman', 'Warehouse worker'] },
  truffle: { text: 'stealing the truffle from a restaurant', place: 'the restaurant', civilians: ['Head chef', 'Waiter', 'Diner', 'Diner', 'Sommelier'] },
  smuggling: { text: 'smuggling supertech', place: 'the apron', civilians: ['Customs officer', 'Baggage handler', 'Baggage handler', 'Ground crew', 'Pilot'] },
  parts: { text: 'stealing parts', place: 'the hangars', civilians: ['Aircraft engineer', 'Ground crew', 'Ground crew', GUARD] },
  freight: { text: 'robbing an airfreight shipment', place: 'the apron', civilians: ['Cargo handler', 'Cargo handler', 'Forklift driver', 'Customs officer'] },
  meat: { text: 'importing meat products', place: 'the apron', civilians: ['Customs officer', 'Customs officer', 'Sniffer dog handler', 'Baggage handler'] },
  travel: { text: 'enforcing travel restrictions', place: 'the gates', civilians: ['Passenger', 'Passenger', 'Passenger', 'Pilot', 'Flight attendant'] },
  // Missions: what you find when you follow a lead there.
  stash: { text: 'guarding a stash of stolen goods', place: 'the stash', civilians: ['Night watchman', 'Warehouse worker'] },
  handover: { text: 'handing over a package', place: 'the handover', civilians: ['Passer-by', 'Dockworker', 'Jogger'] },
  ambush: { text: 'lying in wait for you', place: 'the ambush', civilians: ['Passer-by', 'Passer-by', 'Dog walker'] },
  meet: { text: 'meeting a go-between', place: 'the meet', civilians: ['Passer-by', 'Passer-by', 'Parking attendant'] },
  shipment: { text: 'moving a shipment for their backers', place: 'the shipment', civilians: ['Delivery driver', 'Warehouse worker'] },
  stronghold: { text: 'running things from their stronghold', place: 'the stronghold', civilians: ['Captive'] },
  headquarters: { text: 'holding court at their headquarters', place: 'the headquarters', civilians: ['Captive'] },
  diversion: { text: 'causing chaos to draw you off', place: 'the diversion', civilians: ['Bystander', 'Commuter', 'Shopper'] },
};
