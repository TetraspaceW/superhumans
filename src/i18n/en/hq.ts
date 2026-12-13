// The city view and HQ: the top bar, sightings, the news, and what's selected.

const s = (n: number) => (n === 1 ? '' : 's');

export const hub = {
  hq: 'HQ',
  logo: 'SUPERHUMANS',
  region: 'Region',
  regionTip: 'Whole region',
  caseboard: 'Caseboard',
  /** The Caseboard button, with how many leads are open. */
  caseboardLeads: (n: number) => (n ? `Caseboard (${n})` : 'Caseboard'),
  caseboardTip: 'Caseboard, leads, gangs, and villains',
  roster: 'Roster',
  hire: 'Hire',
  hireTip: 'People looking for work',
  armoury: 'Armoury',
  armouryTip: 'Buy and manage equipment',
  garage: 'Garage',
  garageTip: 'Vehicles to get the squad to the fight',
  nextDay: 'Next day ▸',
  nextDayTip: 'Pass the rest of the day',
  help: 'Help',
  saves: 'Save / load',
  savesTip: 'Save the game to a slot, load another, or start a new one',

  // The top bar.
  day: (n: number) => `Day ${n}`,
  /** Short for a day, a tier and a number of days, in lists. */
  dayShort: (n: number) => `D${n}`,
  tierShort: (n: number) => `T${n}`,
  daysShort: (n: number) => `${n}d`,
  renown: (renown: number, upkeep: number) => `◆ ${renown}${upkeep ? ` (−${upkeep}/d)` : ''}`,
  upkeepTip: (upkeep: number) => `Daily retention cost: ◆ ${upkeep}/day`,
  /** "5/16 on team (1 laid up, 2 on leads)" */
  team: (n: number, max: number, out: number, busy: number) => {
    const notes = [out ? `${out} laid up` : '', busy ? `${busy} on leads` : ''].filter(Boolean).join(', ');
    return `${n}/${max} on team${notes ? ` (${notes})` : ''}`;
  },
  victories: (n: number) => `${n} victories`,

  // Sightings and the news.
  sightings: 'Sightings',
  sightingsIntro: (thinker: number) => `Supercriminal activity in the city.${thinker ? ` Your Thinker (${thinker}) is using their powers to search.` : ''}`,
  nothingSpotted: 'Nothing spotted yet. Let a day pass and look again.',
  traced: 'Traced Operations',
  threats: 'Threats',
  superhumans: 'Superhumans',
  news: 'City news',
  quiet: 'Quiet so far.',
  showOnMap: 'Show on the map',

  // A recruit.
  recruit: (cost: number) => `Recruit · ◆ ${cost}`,
  upkeep: (cost: number) => `Upkeep ◆ ${cost}/d`,
  rosterFull: 'Roster full',
  notEnoughRenown: 'Not enough renown',
  leavesIn: (days: number) => `Leaves in ${days}d.`,
  joins: (name: string) => `${name} joins your team!`,

  // A threat.
  threat: 'threat',
  gang: (boss: string | null, notoriety: number, goons: number) => ` · run by ${boss ?? 'nobody'} · notoriety ${notoriety} · ~${goons} goons on the payroll`,
  crew: (superhumans: number, goons: number, reward: number) =>
    `${superhumans} superhuman${s(superhumans)}${goons ? ` and ${goons} armed goon${s(goons)}` : ''}. Reward ◆ ${reward}.`,
  needThinker: 'A Thinker with a higher rating could reveal more powers.',
  briefed: 'Your Thinker has briefed you on all their powers.',
  smallTime: 'Small-time: their powers are common knowledge.',
  deploy: 'Deploy squad…',
  goneIn: (days: number) => `Gone in ${days} day(s).`,
  boss: 'gang boss',
  putAway: (n: number) => `put away ${n}×`,
  stillHurt: (percent: number) => `still hurt (${percent}%)`,

  // A day passing.
  newDay: (day: number, spotted: boolean) => `Day ${day}.${spotted ? '' : ' Nothing new spotted.'}`,
  threatsSpotted: (threats: string[]) => `Threat${threats.length > 1 ? 's' : ''} spotted: ${threats.join(', ')}`,
  threatSpotted: (name: string, tier: number) => `${name} (threat ${tier})`,
  superhumansSpotted: (names: string[]) => `Spotted ${names.length > 1 ? 'superhumans' : 'a superhuman'}: ${names.join(', ')}`,
  superhumanSpotted: (name: string, tier: number) => `${name} (tier ${tier})`,
};

/** HQ's dialogs: the roster, hiring, the armoury, the garage, and picking a squad. */
export const hq = {
  // How someone is.
  laidUp: (day: number) => `laid up until day ${day}`,
  analysing: 'analysing lead',
  analysingTip: (lead: string) => `Analysing "${lead}" — off combat duty`,
  wounded: (percent: number) => `wounded · ${percent}% HP`,
  /** "100 m a round (90 km/h) · 4 seats · armour 3" */
  vehicleStats: (perRound: string, kmh: number, seats: number, armour: number, flies: boolean) =>
    `${perRound} a round (${kmh} km/h) · ${seats} seats · armour ${armour}${flies ? ' · flies' : ''}`,
  /** How a vehicle is: "damaged · 40% · running at 70%". */
  dents: (health: number | null, running: number | null) =>
    [health !== null ? `damaged · ${health}%` : '', running !== null ? `running at ${running}%` : ''].filter(Boolean).join(' · '),

  // Kit.
  typeCount: (total: number, unequipped: number) => (total === 0 ? '0 owned' : unequipped ? `${total} owned · ${unequipped} unequipped` : `${total} owned · all equipped`),
  itemCount: (total: number, unequipped: number) => (total === 0 ? '0 owned' : unequipped ? `${total} owned (${unequipped} unequipped)` : `${total} owned`),
  gadgets: 'Gadgets',
  unequipped: (n: number) => (n ? `Unequipped equipment (${n})` : 'Unequipped equipment'),
  dragToEquip: 'Drag and drop to equip.',
  buyInArmoury: 'Buy equipment in the Armoury.',
  allEquipped: 'All equipment is currently equipped to heroes.',
  noneYet: 'None yet.',
  whoCarries: 'Who carries this',
  inArmoury: 'In the armoury',
  /** "→ Ironclad (hands full)" */
  carrier: (name: string, full: boolean) => `→ ${name}${full ? ' (hands full)' : ''}`,

  // Picking a squad.
  deployAgainst: (crew: string) => `Deploy against ${crew}`,
  deployIntro: (tier: number, means: string, max: number) =>
    `Threat ${tier} — ${means}. Pick up to ${max} heroes. Equip gadgets and equipment by dragging and dropping.`,
  nobodyFit: 'Nobody is available to deploy (everyone is laid up or analysing leads).',
  vehicles: 'Vehicles',
  /** `walking`: how far those who don't fit go a round on foot. */
  seats: (seats: number, people: number, walking: string) =>
    `${seats} seat${seats === 1 ? '' : 's'} for ${people}.${people > seats ? ` ${people - seats} will go on foot: ${walking} a round, unless they have powers.` : ''}`,
  noVehicles: 'No vehicles: everyone goes on foot. Buy one in the Garage.',
  deploy: (n: number) => `Deploy ${n}`,
  cancel: 'Cancel',
  close: 'Close',

  // The roster.
  roster: (n: number, max: number) => `Roster (${n}/${max})`,
  totalUpkeep: (renown: number) => `Total Upkeep: ◆ ${renown}/day`,
  carriedBy: (name: string) => `carried by ${name}`,
  inTheArmoury: 'in the armoury',
  upkeep: (renown: number) => `Upkeep: ◆ ${renown}/day`,
  dismiss: 'Dismiss',

  // The armoury.
  armoury: 'Armoury',
  renown: (renown: number) => `◆ ${renown} renown`,
  armouryIntro: (max: number) =>
    `Equipment is bought, not built, so anyone can carry it, superhumans included. Everyone can carry ${max} pieces of kit (equipment, or someone else's gadgets), or all of their own gadgets if they're a Tinker with more than that.`,
  bought: (what: string) => `Bought: ${what}`,
  buy: (cost: number) => `Buy · ◆ ${cost}`,
  yourKit: (n: number) => `Your kit (${n})`,
  /** A group of kit, and how much of it there is. */
  group: (label: string, n: number) => `${label} (${n})`,
  gadgetBy: (name: string) => `gadget by ${name}`,
  noKit: 'Nothing yet. Buy equipment above, hire people who bring their own, or recruit a Tinker.',

  // The garage.
  garage: 'Garage',
  garageIntro: (seconds: number, run: string) =>
    `A round is about ${seconds} seconds: long enough to run ${run} flat out. Vehicles get the squad to the fight far faster than that `
    + "once they're up to speed, though that takes a few rounds, and so does stopping again. You pick which to take when you deploy. Superhumans with real movement powers soon outpace all of them. Shot up, a vehicle runs slower; the garage patches up the damage a quarter a day. A wrecked one is gone.",
  yourVehicles: (n: number) => `Your vehicles (${n})`,
  emptyGarage: 'Nothing in the garage: your squad goes on foot.',
  forSale: 'For sale',
  owned: (n: number) => `${n} owned`,

  // Hiring.
  forHire: 'For hire',
  hireIntro: 'Unpowered humans looking for work.',
  hire: (cost: number) => `Hire · ◆ ${cost}`,
  upkeepShort: (renown: number) => `Upkeep ◆ ${renown}/d`,
  rosterFull: 'Roster full',
  notEnoughRenown: 'Not enough renown',
  movesOn: (days: number) => `Moves on in ${days}d.`,
  joins: (name: string) => `${name} joins your team!`,
  nobodyForHire: 'Nobody is looking for work right now. New faces turn up every few days.',
};
