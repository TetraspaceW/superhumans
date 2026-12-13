// Campaign arcs: the organisation behind the gangs, the leads that point to it, and the Caseboard's case notes.
import type { ArcEra, OrgTraitId } from '../../campaign/arcs';

export const arcs = {
  /** What an organisation is known for: a name, the gist, and what it does. */
  traits: {
    arms: {
      name: 'Arms Patron',
      short: 'Shared gear pipeline',
      desc: 'Quietly funnels a signature piece of equipment to its wings.',
    },
    cutouts: {
      name: 'Cutouts',
      short: 'Compartmentalised cells',
      desc: 'Wings operate blind to each other, still fight over turf, and plant false trails when pressed.',
    },
    pipeline: {
      name: 'Prison Pipeline',
      short: 'Coordinated breakouts',
      desc: 'Springs captured wing bosses and key superhumans out of custody.',
    },
    contractors: {
      name: 'Contractors',
      short: 'Hired rogues',
      desc: 'Contracts independent solo villains for deniable jobs and retaliation hits.',
    },
    pockets: {
      name: 'Deep Pockets',
      short: 'Trained pros & fronts',
      desc: 'Replaces lost goons fast and puts trained human operatives on wing jobs.',
    },
    coercive: {
      name: 'Coercive',
      short: 'Hostile absorption',
      desc: 'Leans on independent gangs to fall in line, absorbing new wings if old ones break.',
    },
    'low-profile': {
      name: 'Low Profile',
      short: 'Tight operational security',
      desc: 'Dampens sighting signatures on linked jobs and burns dead drops quickly once alerted.',
    },
    zealous: {
      name: 'Hardliners',
      short: 'Fierce internal discipline',
      desc: 'Wing superhumans rarely flip sides and defend their strongholds fanatically.',
    },
  } satisfies Record<OrgTraitId, { name: string; short: string; desc: string }>,
  eras: { street: 'Street', city: 'City', regional: 'Regional', endgame: 'Endgame', postgame: 'Postgame' } satisfies Record<ArcEra, string>,
  /** Organisation names: "The Velvet Ledger". */
  orgAdjs: [
    'Meridian', 'Pale', 'Glass', 'Ninth', 'Velvet', 'Quiet', 'Second', 'Northern', 'Sovereign', 'Black-Box',
    'Civic', 'Keystone', 'Redline', 'Gilded', 'Hollow', 'Crossroads', 'Harbour', 'Vanguard', 'Apex', 'Axiom',
  ],
  orgNouns: [
    'Compact', 'Directorate', 'Ledger', 'Clearinghouse', 'Consortium', 'Board', 'Exchange', 'Trust',
    'Commission', 'Syndicate', 'Combine', 'Table', 'Registry', 'Bureau', 'Network', 'Council',
  ],
  orgName: (adj: string, noun: string) => `The ${adj} ${noun}`,
  /** When every name it tried was taken. */
  orgFallback: (adj: string) => `The ${adj} Directorate`,
  /** What one of its gangs does for it. */
  wingFlavours: [
    'dockside smuggling ring',
    'protection & extortion racket',
    'high-end heist crew',
    'black-market fence network',
    'underground fight-club front',
    'street-level enforcer crew',
    'armoured-transit hijackers',
    'warehouse & cargo skimmers',
    'nightlife & money-laundering front',
    'stolen-tech brokerage',
  ],
  /** What a lead is, by the trait it gives away. */
  leadTitles: {
    arms: ['Unmarked weapons batch', 'Serial-stripped gear crate', 'Quartermaster requisition slip'],
    cutouts: ['Coded dead-drop note', 'Burner phone call log', 'Cutout courier manifest'],
    pipeline: ['Bribed guard transfer sheet', 'Off-the-books bail ledger', 'Breakout route map'],
    contractors: ['Anonymous escrow payout', 'Hired-gun briefing packet', 'Intermediary contract stub'],
    pockets: ['Shell-company payroll', 'Laundered cash ledger', 'Private security invoice'],
    coercive: ['Tribute demand letter', 'Territory ultimatum note', 'Coerced crew ledger'],
    'low-profile': ['Scrubbed surveillance tape', 'Encrypted radio burst', 'Ghost-frequency log'],
    zealous: ['Coded internal directive', 'Cadre muster sheet', 'Cell oath ledger'],
    generic: ['Coded shipping manifest', 'Encrypted burner phone', 'Suspicious broker ledger', 'Intercepted courier chatter', 'Stash-house keycard'],
  } as Record<OrgTraitId | 'generic', string[]>,

  // Looking into a gang.
  surveillance: (gang: string) => `Surveillance on ${gang}`,
  surveillanceDetail: (gang: string, place: string) => `Direct investigation into ${gang}'s backing and operations in ${place}.`,
  beganInvestigating: (name: string, gang: string) => `${name} began investigating ${gang}.`,
  traitConfirmed: (name: string, short: string) => `Pattern confirmed: the organisation uses ${name} (${short.toLowerCase()}).`,

  // Leads that turn up after a fight. `gang` is missing if the gang has broken up since.
  upstream: 'Encrypted upstream routing',
  upstreamDetail: (gang: string | undefined) => `Pulled from ${gang ?? 'the wing'}'s stronghold — points above the local bosses.`,
  crossReferenced: (gang: string | undefined) => `Cross-referenced contacts recovered from ${gang ?? 'the broken wing'}'s stronghold.`,
  handlerComms: 'Ambush handler comms',
  handlerDetail: (place: string) => `Recovered off the hit squad in ${place}.`,
  safehouse: (gang: string | undefined) => `${gang ?? 'Wing'} safehouse trail`,
  interceptDetail: (place: string) => `Recovered from the intercept in ${place}.`,
  burnerFrom: (boss: string) => `Encrypted burner from ${boss}`,
  tooEasy: (gang: string | undefined, place: string) => `Left behind by ${gang ?? 'the crew'} in ${place} — almost too easy to find.`,
  crossTown: 'Cross-town drop coordinates',
  crossTownDetail: (gang: string | undefined, place: string) => `Found on ${gang ?? 'the crew'} in ${place} — points somewhere unexpected.`,
  recovered: (crew: string, place: string) => `Recovered after stopping ${crew} in ${place}.`,
  paid: (name: string, place: string) => `${name} wasn't working alone — someone paid them for the job in ${place}.`,
  fence: 'Suspicious fence contact',
  fenceDetail: (gang: string, place: string) => `${gang} was spotted moving unusual hardware in ${place}.`,
  topBrass: 'Chatter about the top brass',
  topBrassDetail: (place: string) => `Word on the street after the fight in ${place} — the people behind the wings are relocating.`,
  streetTalk: (crew: string) => `Picked up from street talk after stopping ${crew}.`,
  newLead: (title: string, days: number) => `New lead: "${title}" (goes cold in ${days}d).`,

  // What working a lead turns up.
  missionDesc: (desc: string, place: string, civilians: string) => `${desc} (${place}${civilians}).`,
  deadEnd: (name: string, title: string, gang: string | undefined) => `${name} followed "${title}" to ${gang ?? 'a local crew'} — dead end, just fenced hardware.`,
  deadEndNews: (name: string, title: string) => `${name} traced "${title}" to a dead end.`,
  stash: (gang: string) => `${gang} stash`,
  fenceDrop: 'Suspected fence drop',
  stashDesc: (title: string) => `Tracked from "${title}". Looks like an independent operation, not the larger network`,
  stashLabel: 'Traced Stash',
  stashIntel: (name: string) => `${name} traced the hardware here — likely an unrelated crew, but hitting it will confirm.`,
  stashTracked: (name: string, title: string, gang: string | undefined) => `${name} tracked "${title}" to ${gang ?? 'a local stash'}.`,
  ambush: 'Planted ambush',
  courierDrop: 'Clandestine courier drop',
  ambushDesc: (name: string, title: string) => `${name} spotted the trap behind "${title}" — a hit squad is waiting`,
  courierDesc: (title: string) => `Tracked from "${title}" — a quiet handover with suspiciously heavy security`,
  trapLabel: 'Trap Detected',
  tracedLabel: 'Traced Lead',
  ambushIntel: (name: string) => `${name} flagged this as a staged ambush — taking them down will expose their handler.`,
  courierIntel: (name: string, title: string) => `${name} traced a meet from "${title}".`,
  sawThrough: (name: string, title: string) => `${name} saw through a planted trail ("${title}") — counter-ambush marked on the map.`,
  clandestine: (name: string, title: string) => `${name} traced "${title}" to a clandestine drop.`,
  hq: (org: string, mastermind: string) => `${org} HQ — ${mastermind}`,
  /** `backup`: the wing bosses there to back the Mastermind up. */
  hqDesc: (backup: string | null) => `The hidden leadership behind the wings${backup ? `, reinforced by ${backup}` : ''}`,
  hqLabel: 'Org HQ',
  hqIntel: (name: string, mastermind: string, backed: boolean) =>
    `${name} pinned down ${mastermind}'s command centre.${backed ? ` Unbroken wings are backing them up.` : ' All local wings are broken — they stand alone.'}`,
  unmasked: (name: string, org: string, mastermind: string) => `${name} unmasked ${org} — led from the shadows by ${mastermind}. HQ marked on the map!`,
  breakthrough: (org: string, place: string) => `Investigation breakthrough: ${org} HQ located in ${place}.`,
  cutoutMeet: (gang: string) => `${gang} cutout meet`,
  cutoutDesc: (title: string, gang: string) => `Unexpected link from "${title}" — ${gang} is tied into the same network`,
  twistLabel: 'Twist Link',
  twistIntel: (name: string, gang: string, flavour: string) => `${name} followed the trail across town straight to ${gang} (${flavour}).`,
  twist: (name: string, title: string, gang: string) => `Twist: ${name} traced "${title}" to an unexpected branch — ${gang}!`,
  stronghold: (gang: string) => `${gang} Stronghold`,
  strongholdDesc: (flavour: string) => `Wing base of operations (${flavour}). Taking it down will break this branch`,
  strongholdLabel: 'Wing Stronghold',
  strongholdIntel: (name: string, gang: string) => `${name} pinpointed ${gang}'s headquarters. Raid it to break this wing.`,
  strongholdFound: (name: string, gang: string, place: string) => `${name} located ${gang}'s stronghold in ${place}.`,
  traced: (gang: string) => `${gang} — traced operation`,
  tracedDesc: (title: string, gang: string) => `Tracked from "${title}". Hitting this job will expose ${gang}'s upstream ties`,
  tracedIntel: (name: string, title: string, gang: string, flavour: string) => `${name} linked "${title}" to ${gang} (${flavour}).`,
  tracedOp: (name: string, title: string, gang: string) => `${name} traced "${title}" to a ${gang} operation.`,

  // How a mission turned out.
  theMastermind: 'the Mastermind',
  dissolved: 'Dissolved crew',
  fallen: (org: string, mastermind: string) => `${org} has fallen! ${mastermind} is in custody — the city's underworld is thrown into a power vacuum.`,
  /** `org`: the organisation, if its name is known yet. */
  strongholdBroken: (gang: string | undefined, org: string | null) =>
    `${gang ?? 'The wing'}'s stronghold is broken!${org !== null ? ` Documents link them directly to ${org}.` : ''}`,
  wing: 'Wing',
  confirmed: (gang: string | undefined, org: string | null) => `Confirmed: ${gang ?? 'the crew'} is an active branch of ${org ?? 'the hidden organisation'}.`,
  foughtOut: 'You fought your way out of the staged ambush and pulled handler comms off the crew.',
  noBacking: (gang: string | undefined) => `${gang ?? 'That crew'} was a dead end — no outside backing turned up.`,

  // Between one organisation and the next.
  shifts: {
    succession: 'In the chaos following the collapse, a surviving veteran consolidated the fractured crews under a new banner.',
    sleeper: 'With the old kingpin gone, a rival faction they had quietly kept at bay has moved out of the shadows.',
    takeover: 'Word of the power vacuum spread beyond the city — a heavier outside organisation has moved in to claim the turf.',
  },
  powerShift: (text: string) => `Power shift: ${text}`,
  wentCold: 'Went cold before anyone analysed it.',
  leadCold: (title: string) => `Lead went cold: "${title}".`,
  intercepted: 'Intercepted high-level comms',
  interceptedDetail: 'Quiet chatter across the city — whoever ran the broken wings is covering their tracks.',
  rumour: (place: string, gang: string) => `Street rumour tying unusual movement in ${place} to ${gang}.`,

  // The Mastermind hits back.
  breakout: (name: string, gang: string | undefined) => `Coordinated breakout: ${name} was sprung from custody${gang ? ` and returned to the ${gang}` : ''}.`,
  newManagement: (gang: string) => `Word on the street: ${gang} — previously independent — has suddenly come under new management.`,
  struckDeal: (gang: string, place: string) => `Rumour has it ${gang} just struck a deal with shadowy backers in ${place}.`,
  hired: (name: string) => `${name} (hired retaliation)`,
  hiredDesc: 'Contracted to cause chaos and draw your squad off the trail',
  retaliationLabel: 'Retaliation',
  hiredIntel: 'Someone put a contract out to stretch your team thin.',
  retaliation: (name: string, place: string) => `Retaliation: ${name} was hired to tear up ${place} while you investigate.`,
  scrubbed: (title: string) => `Counter-intel: "${title}" is being scrubbed — assign someone now or it goes cold tomorrow.`,
};

/** The Caseboard: the board of leads and gangs, the underworld directory, and the archive of fallen organisations. */
export const caseboard = {
  title: 'Caseboard',
  /** How aware the organisation is of you. */
  highAlert: 'High alert',
  alerted: 'Alerted',
  unsuspecting: 'Unsuspecting',
  posture: (heat: string) => `Posture: ${heat}`,
  postureTip: 'How aware the hidden leadership is of your investigation',
  /** How long until a lead goes cold, or how long it'll take whoever's on it. */
  cold: (days: number) => (days <= 0 ? 'cold tonight' : `${days}d until cold`),
  daysLeft: (name: string, days: number) => `${name} · ${days}d left`,
  board: (leads: number) => (leads ? `Board (${leads})` : 'Board'),
  underworld: (gangs: number) => `Underworld (${gangs})`,
  archive: (n: number) => `Archive (${n})`,
  close: 'Close',
  notStarted: 'Investigation not started.',
  howToStart: 'Stop an crime in progress, or investigate a specific group on the Underworld tab.',
  openUnderworld: 'Open Underworld ▸',
  vacuum: 'POWER VACUUM',
  collapsed: (org: string) =>
    `${org} has collapsed. Surviving crews are scrambling for turf across the city while the underworld settles into a new balance of power.`,
  observed: 'Observed M.O.:',
  traitShort: (short: string) => ` · ${short}`,
  locateHq: (org: string) => `Locate ${org} HQ ▸`,
  boardHelp: 'Drag to pan · scroll to zoom · click any group to inspect & investigate',
  assignedToGang: (name: string, gang: string) => `${name} assigned to investigate ${gang} (off combat duty).`,
  assignedToLead: (name: string, lead: string) => `${name} assigned to "${lead}" (off combat duty).`,

  // The board.
  mastermind: 'MASTERMIND',
  organisation: 'ORGANISATION',
  unknownPatronCaps: 'UNKNOWN PATRON',
  unknownName: '???',
  located: 'Located',
  leadershipUnknown: 'Leadership unknown',
  hiredRogueCaps: 'HIRED ROGUE',
  baseLocated: 'BASE LOCATED',
  superhumans: (n: number) => `${n} ${n === 1 ? 'SUPERHUMAN' : 'SUPERHUMANS'}`,
  dissolved: 'Dissolved crew',
  boss: (name: string) => `Boss: ${name}`,
  activeCrew: 'Active crew',
  zoomIn: 'Zoom in',
  zoomOut: 'Zoom out',
  fit: 'Fit',
  fitTip: 'Fit all nodes',
  confirmedTie: '━ Confirmed tie',
  suspectedTie: '╌ Suspected tie',
  hiredRogueTie: '╌· Hired rogue',
  leadKey: '◆ Lead / evidence',

  // Villains.
  inCustody: (day: number) => `in custody until day ${day}`,
  laidUp: (day: number) => `laid up until day ${day}`,
  onAJob: 'on a job',
  hurt: (percent: number) => `hurt · ${percent}%`,
  /** Powers you've yet to see them use, after the ones you have. */
  unseenPowers: (someSeen: boolean) => (someSeen ? '+ powers not yet seen' : 'powers not yet seen'),
  putAway: (n: number) => `put away ${n}×`,
  notoriety: (n: number) => `notoriety ${n}`,

  // Putting someone on a case.
  thinker: (rating: number) => (rating > 0 ? `Thinker ${rating}` : 'no Thinker rating'),
  laidUpShort: 'laid up',
  otherLead: 'on another lead',
  days: (n: number) => `${n}d`,
  /** "Mara Voss (Thinker 2 · 4d)": who could work a lead, and how long it'd take them. */
  investigator: (name: string, thinker: string, note: string) => `${name} (${thinker} · ${note})`,
  unassigned: 'Unassigned',
  surveillance: 'Put someone on surveillance…',
  reassign: 'Reassign lead…',
  investigate: 'Investigate…',

  // Dossiers.
  gangFacts: (place: string, founded: number, notoriety: number, goons: number) => `${place} · since day ${founded} · notoriety ${notoriety} · ~${goons} goons`,
  turf: 'Turf ▸',
  stronghold: 'Stronghold ▸',
  allLeads: 'All leads',
  activeLead: 'Active lead: ',
  investigateGang: (gang: string) => `Investigate ${gang}`,
  investigateHow: ' — assign someone (off combat duty; Thinkers work faster)',
  members: (n: number) => `Members (${n})`,
  noMembers: 'No known superhumans.',
  unknownPatron: 'Unknown Patron',
  locate: 'Locate HQ ▸',
  methods: 'Observed methods',
  trait: (name: string) => `${name}: `,
  leadership: 'Leadership',
  insulated: 'Leadership remains insulated behind local branches. Break exposed branches and trace their upstream comms to unmask them.',
  tiedCrews: 'Tied crews',
  /** A crew tied to the organisation: "Iron Teeth (confirmed)". */
  tiedCrew: (gang: string | undefined, confirmed: boolean) => `${gang ?? 'Dissolved'} (${confirmed ? 'confirmed' : 'suspected'})`,
  hiredRogue: 'hired rogue',
  contractor: 'An independent villain contracted for deniable work.',
  noGangs: 'No gangs at the moment.',
  workingAlone: 'Working alone',

  // Leads, the log and the archive.
  activeLeads: (n: number) => `Active leads (${n})`,
  leadsHelp: 'Assign someone to analyse a lead before it goes cold. Assigned members stay off combat duty; Thinkers work much faster.',
  noLeads: 'No active leads on the desk. Fight crimes or investigate a gang from Underworld.',
  log: 'Investigation log',
  noEntries: 'No entries yet.',
  day: (n: number) => `D${n}`,
  mastermindDays: (name: string, from: number, to: number) => `Mastermind: ${name} · Days ${from}–${to}`,
  crews: 'Crews: ',
  /** The crews an organisation had: "Iron Teeth (dockside smuggling ring) · …" */
  crewList: (wings: { name: string; flavour: string }[]) => wings.map((w) => `${w.name} (${w.flavour})`).join(' · '),
  victoryTitle: 'The City Stands',
  victory: (days: number, victories: number, org: string | undefined) =>
    `After ${days} days and ${victories} victories, your team dismantled ${org ?? 'the conspiracy'} and broke the top-tier threat gripping the region.`,
  victoryMore: 'The underworld never stays quiet for long — you can keep patrolling the city as new powers rise to fill the vacuum.',
  keepPatrolling: 'Keep patrolling',
};
