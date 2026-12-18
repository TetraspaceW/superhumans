// The battle: the log, what an action does, why it can't be done, and what pops up over people's heads.
import type { FieldKind } from '../../battle/fields';
import type { PowerClass } from '../../core/powers';

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);
const s = (n: number) => (n === 1 ? '' : 's');

/** Where nobody can stand, and what gets in the way of a shot. */
export const terrain = {
  /** By Cover code: trees, hedges and fences hide whoever is behind them. */
  covers: ['', 'tree', 'hedge', 'fence', 'aircraft'],
  door: 'door',
  partition: 'partition',
  wall: 'wall',
  /** Can't be stood on: the rock of a crag, or a fissure. */
  rock: 'Rock',
  fissure: 'Fissure',
};

/** What Shakers do to the ground: what it's called, the log when it comes and goes, and what it does. */
export const fields: Record<FieldKind, { name: string; rises: string; passes?: string; rules: string }> = {
  glare: {
    name: 'Glare', rises: 'Blinding light floods the area.', passes: 'The glare fades.',
    rules: 'Blinding light: nobody inside can hide or dodge, and everyone can see them.',
  },
  marsh: {
    name: 'Marsh', rises: 'The ground sinks into fog-bound marsh.',
    rules: 'Fog-bound marsh: walking costs double (except for superhumans with water and lake powers), and the mist blocks lines of sight longer than 3 m.',
  },
  fire: {
    name: 'Wildfire', rises: 'Fire races across the area.', passes: 'The fire burns itself out.',
    rules: 'Wildfire: anyone who starts their turn inside burns, and buildings keep burning until it goes out.',
  },
  storm: {
    name: 'Thunderstorm', rises: 'A thunderstorm breaks over the area.', passes: 'The storm passes.',
    rules: 'Thunderstorm: lightning strikes anyone who starts their turn in it, and may stun them. Buildings give shelter.',
  },
  gale: {
    name: 'Gale', rises: 'A gale tears through the area.', passes: 'The wind drops.',
    rules: "Gale: walking costs double, shots can't be fired through it, and anyone who starts their turn in it is flung outward.",
  },
  flood: {
    name: 'Flood', rises: 'Water floods the area.',
    rules: 'Flood: walking costs three times more; Movers and 水/澤 powers move freely.',
  },
  crags: {
    name: 'Crags', rises: 'Crags of stone burst from the ground.',
    rules: 'Crags: rock blocks walking and sight. Movers fly over it, but nobody can stand on it.',
  },
  rift: {
    name: 'Rift', rises: 'The ground heaves and splits open.',
    rules: 'Broken ground: walking costs double, and only Movers can cross the fissures.',
  },
};

/** What a power lets someone do in a fight, and what it says about it. */
export const actions = {
  /** What an attack is called, by class: "Smash 4". Equipment goes by its name instead: "Pistol 3". */
  verbs: { Brute: 'Smash', Striker: 'Strike', Blaster: 'Blast', Shaker: 'Shake' } as Partial<Record<PowerClass, string>>,
  label: (name: string, rating: number) => `${name} ${rating}`,
  summon: 'Summon',
  turret: 'Turret',
  analyze: 'Analyze',
  suppress: 'Suppress',
  empower: 'Empower',
  mimic: 'Mimic',
  vanish: 'Vanish',
  break: 'Break',
  transform: 'Transform',
  punch: 'Punch',
  getIn: 'Get in',
  /** An element's effect, and how likely it is: "Burn (35%): Target burns…" */
  effect: (name: string, percent: number, desc: string) => `${name} (${percent}%): ${desc}`,
  melee: (damage: string, effect: string) => `Melee hit for ~${damage}. ${effect}`,
  ranged: (damage: string, range: string, effect: string) => `Ranged hit for ~${damage} up to ${range}. ${effect}`,
  /** How long a Shake changes the ground for. */
  forTurns: (n: number) => `for ${n} turns`,
  forGood: 'for good',
  shake: (radius: string, range: string, damage: string, lasts: string, rules: string, effect: string) =>
    `Hits everyone within ${radius} of a point up to ${range} away for ~${damage}, and changes the ground there ${lasts}. ${rules} ${effect}`,
  drones: (n: number, powers: string) => `Launch ${n} drone${s(n)} with ${powers}. They're machines: Trump powers can't touch them.`,
  minions: (n: number, powers: string) => `Summon ${n} minion(s) with ${powers}. Whenever you're suppressed, so are they.`,
  /** `power` is the turret's: "Flame Blaster 3". */
  turretDesc: (power: string) => `Walk over and set down a stationary turret with ${power} on the chosen spot.`,
  analyzeDesc: (area: string, vision: string, layout: string, bonus: number) =>
    `Pin down everyone within ${area} of a spot up to ${vision} away until they next move, and map the buildings within ${layout} of it. Aimed at someone, it also reveals all their powers and exposes them: +${bonus}% damage taken for 2 turns.`,
  trump: (rules: string, range: string, strength: number) => `${rules} Range ${range}. Strength ${strength}.`,
  vanishDesc: 'Hide. Enemies must get much closer to notice you. Your next attack from hiding deals double damage.',
  breaker: (powers: string) => `Enter breaker state, gaining ${powers}.`,
  changer: (powers: string) => `Change form, gaining ${powers}.`,
  punchDesc: (damage: string) => `An ordinary punch for ~${damage}.`,
};

/** Floating text over someone when something happens to them. */
export const statuses = {
  exalted: 'Exalted!',
  mired: 'Mired',
  burning: 'Burning',
  shocked: 'Shocked',
  shield: (amount: string) => `Shield ${amount}`,
  quake: 'Quake!',
  standsFirm: 'Stands firm',
  barelyBudges: 'Barely budges',
  /** "Hurled 12 m through 2 walls and into rock" */
  hurled: (distance: string, path: string) => `Hurled ${distance}${path ? ` ${path}` : ''}`,
  slammed: (path: string) => `Slammed ${path}`,
  climbsOut: 'Climbs out',
  thrownClear: 'Thrown clear',
  revealed: 'Revealed',
  analyzed: 'Analyzed',
  located: 'Located',
  suppressed: (amount: number) => `Suppressed −${amount}`,
  empowered: (amount: number) => `Empowered +${amount}`,
  mimics: (cls: string) => `Mimics ${cls}`,
  vanished: 'Vanished',
  breakerState: 'Breaker state',
  transformed: 'Transformed',
  runningAt: (percent: number) => `Running at ${percent}%`,
  // As the fight plays out.
  in: 'In',
  miss: 'MISS',
  dodge: 'DODGE',
  /** Damage done: "CRIT 1.2k". */
  hit: (damage: string, ambush: boolean, crit: boolean) => `${ambush ? 'AMBUSH ' : ''}${crit ? 'CRIT ' : ''}${damage}`,
  shieldTook: (amount: string) => `shield −${amount}`,
  coverTook: (amount: string) => `cover −${amount}`,
  breach: 'Breach!',
  crater: (size: string) => `${size} crater`,
  safe: 'SAFE',
  joins: 'JOINS IN',
  destroyed: 'DESTROYED',
  wrecked: 'WRECKED',
  hurt: 'HURT',
  down: 'DOWN',
};

export const battle = {
  // Why nobody can stand somewhere.
  outOfBounds: 'Out of bounds',
  noRoom: (vehicle: string) => `No room for ${vehicle}`,
  water: 'Water',
  waterNeedsPower: 'Water — needs a Mover or a 水/澤 power',
  occupied: 'Occupied',
  wall: 'Wall',

  /** "the car": what the log calls a vehicle. */
  theVehicle: (noun: string) => `the ${noun}`,
  comesDown: (vehicle: string) => `With nobody flying it, ${vehicle} comes down.`,
  rollsOn: (vehicle: string) => `${cap(vehicle)} rolls on with nobody at the wheel.`,
  crashes: (vehicle: string, speed: string) => `${cap(vehicle)} crashes at ${speed}!`,
  alarm: "The villains know you're here.",
  turret: (owner: string) => `${owner}'s turret`,
  turretPower: 'Automated gun platform.',

  // Why someone can't do what they were told to.
  acted: 'Already acted this turn',
  getOutFirst: (vehicle: string) => `Get out of ${vehicle} first`,
  pickPoint: 'Pick a point',
  outOfRange: 'Out of range',
  pickWall: 'Pick an enemy, a wall or cover',
  pickTarget: 'Pick a target',
  inside: (name: string, vehicle: string) => `${name} is inside ${vehicle}`,
  pickPerson: 'Pick a person, not a vehicle',
  pickEnemy: 'Pick an enemy',
  pickAlly: 'Pick an ally',
  pickOther: 'Pick someone else',
  unaffected: 'Unaffected by Trump powers',
  cantSee: 'Cannot see target',
  noLineOfFire: 'No line of fire',
  gale: 'The gale would blow the shot off course',
  nobodyToDrive: (vehicle: string) => `Nobody is in ${vehicle} to drive it`,
  alreadyMoved: (vehicle: string) => `${cap(vehicle)} has already moved this round`,
  cantGetThere: (vehicle: string) => `${cap(vehicle)} can't get there this round`,
  tooFastToStepOut: (vehicle: string) => `${cap(vehicle)} is going too fast to step out of: jump instead`,
  tooFar: 'Too far this turn',
  noWay: 'No way through',
  noLineInReach: 'No line of fire within reach this turn',
  outOfReach: 'Out of reach this turn',
  notAVehicle: 'Not a vehicle',
  cantRide: (name: string, vehicle: string) => `${name} can't ride in ${vehicle}`,
  alreadyIn: (vehicle: string) => `Already in ${vehicle}`,
  tooFastToGetInto: (vehicle: string) => `${cap(vehicle)} is going too fast to get into`,
  somebodyElse: (vehicle: string) => `Somebody else is in ${vehicle}`,
  full: (vehicle: string) => `${cap(vehicle)} is full`,
  actedCantGetIn: (vehicle: string) => `Can't get into ${vehicle} after acting this turn`,
  cantGetTo: (vehicle: string) => `Can't get to ${vehicle} this turn`,
  notInVehicle: (name: string) => `${name} isn't in a vehicle`,
  nowhereToGetOut: (vehicle: string) => `Nowhere to get out of ${vehicle} here`,

  // The log.
  getsOut: (name: string, vehicle: string) => `${name} gets out of ${vehicle}.`,
  getsInto: (name: string, vehicle: string) => `${name} gets into ${vehicle}.`,
  jumps: (name: string, vehicle: string, speed: string) => `${name} jumps from ${vehicle} at ${speed}.`,
  smashesThrough: (name: string, walls: number) => `${name} smashes through ${walls === 1 ? 'a wall' : `${walls} walls`}.`,
  collapses: 'A building collapses.',
  /** Many buildings, or at least one in a hit `across` wide. */
  manyCollapse: (n: number, across: string | null) => `${n}${across ? '+' : ''} buildings collapse${across ? ` across ${across}` : ''}.`,
  caughtInCollapse: (name: string) => `${name} is caught in the collapse!`,
  brokenInto: (vehicle: string) => `The villains have broken into ${vehicle}!`,
  wrecked: (vehicle: string) => `${cap(vehicle)} is wrecked!`,
  destroyed: (name: string) => `${name} is destroyed!`,
  badlyHurt: (name: string) => `${name} is badly hurt!`,
  down: (name: string) => `${name} is down!`,
  thrownFromWreck: (name: string) => `${name} is thrown from the wreck.`,
  slowed: (vehicle: string, percent: number) => `${cap(vehicle)} is down to ${percent}% of its top speed.`,
  /** A shot at a moving vehicle that misses it. `note` comes from inTheWay. */
  misses: (name: string, attack: string, vehicle: string, speed: string, note: string) => `${name}'s ${attack} misses ${vehicle}, doing ${speed}${note}.`,
  /** A blind shot at someone you only hear that misses. `note` comes from inTheWay. */
  missesBlind: (name: string, attack: string, target: string, note: string) => `${name}'s ${attack} shoots blind at ${target} and misses${note}.`,
  dodges: (name: string, attacker: string, attack: string, note: string) => `${name} dodges ${attacker}'s ${attack}${note}.`,
  hits: (name: string, ambush: boolean, crit: boolean, target: string, attack: string, damage: string, note: string) =>
    `${name}${ambush ? ' (from hiding)' : ''} ${crit ? 'critically hits' : 'hits'} ${target} with ${attack} for ${damage}${note}.`,
  /** " (the tree and the fence in the way took 12)": cover a hit went through, nearest first. */
  inTheWay: (names: string[], took: string) => {
    const all = names.map((n) => `the ${n}`);
    const what = all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}` : all[0];
    return ` (${what} in the way took ${took})`;
  },
  tearsThrough: (name: string, cover: string, attack: string) => `${name} tears through the ${cover} with ${attack}.`,
  hitsCover: (name: string, cover: string, attack: string, damage: string, hp: number) => `${name} hits the ${cover} with ${attack} for ${damage} (${cover} ${hp}).`,
  /** `what` is a door, a partition or a wall; `hp` is what it has, if it's part of a building. */
  hitsWall: (name: string, what: string, attack: string, damage: string, hp: string | null) =>
    `${name} hits a ${what} with ${attack} for ${damage}${hp ? ` (${what} ${hp})` : ''}.`,
  /** "through 2 walls and into rock": what a flung body went through, and what stopped it. */
  flungPath: (walls: number, stop: string | null) =>
    [walls ? `through ${walls} wall${s(walls)}` : '', stop ? `into ${stop}` : ''].filter(Boolean).join(' and '),
  rock: 'rock',
  aWall: 'a wall',
  anotherWall: 'another wall',
  flung: (who: string, path: string, damage: string) => `${who} is flung ${path} for ${damage}.`,
  firePutOut: 'The water puts the fire out.',
  fallsIntoRift: (name: string) => `${name} falls into the rift.`,
  caughtInFire: (name: string, damage: string) => `${name} is caught in the fire for ${damage}.`,
  struckByLightning: (name: string, damage: string) => `${name} is struck by lightning for ${damage}.`,
  standsFirmInGale: (name: string) => `${name} stands firm in the gale.`,
  galeThrows: (name: string) => `The gale throws ${name} about.`,
  unleashes: (name: string, attack: string) => `${name} unleashes ${attack}.`,
  summons: (name: string, n: number) => `${name} summons ${n} minion${s(n)}.`,
  launches: (name: string, n: number, gear: string) => `${name} launches ${n} ${gear.toLowerCase()}${s(n)}.`,
  deploysTurret: (name: string) => `${name} deploys a turret.`,
  analyzes: (name: string, target: string, powers: string) => `${name} analyzes ${target}: ${powers}.`,
  noPowers: 'no powers',
  /** Who an Analyze turned up: "3 people", or "nobody". */
  people: (n: number) => (n ? `${n} ${n === 1 ? 'person' : 'people'}` : 'nobody'),
  maps: (n: number) => `maps ${n} building${s(n)}`,
  analyzesArea: (name: string, found: string, maps: string) => `${name} analyzes the area: finds ${found}${maps && ` and ${maps}`}.`,
  alsoFinds: (name: string, found: string, maps: string) => `${name} also finds ${found} nearby${maps && ` and ${maps}`}.`,
  alsoMaps: (name: string, maps: string) => `${name} also ${maps}.`,
  suppresses: (name: string, target: string, minions: number) =>
    `${name} suppresses ${target}'s powers${minions === 0 ? '' : minions === 1 ? ', and their minion with them' : `, and their ${minions} minions with them`}.`,
  empowers: (name: string, target: string) => `${name} empowers ${target}.`,
  copies: (name: string, target: string, cls: string, power: string) => `${name} copies ${target}'s ${cls} power as ${power}.`,
  nothingToCopy: (name: string, target: string) => `${name} finds no powers to copy from ${target}.`,
  vanishes: (name: string) => `${name} vanishes.`,
  /** `hp` is what their HP was and is now, if it changed. */
  entersBreaker: (name: string, hp: [string, string] | null) => `${name} enters breaker state${hp ? ` (HP ${hp[0]} → ${hp[1]})` : ''}.`,
  transforms: (name: string, hp: [string, string] | null) => `${name} transforms${hp ? ` (HP ${hp[0]} → ${hp[1]})` : ''}.`,
  burns: (name: string, damage: string) => `${name} burns for ${damage}.`,
  stunned: (name: string) => `${name} is stunned.`,
  getsClear: (name: string) => `${name} gets clear.`,
  /** A security guard who got clear, now fighting on your side. */
  joinsFight: (name: string) => `${name} gets clear, draws their gun and turns back to help.`,
  getsClearWith: (vehicle: string, names: string[]) => `${cap(vehicle)} gets clear with ${names.map((n) => n.toLowerCase()).join(' and ')} inside.`,
  teamFallen: 'Your team has fallen.',
  victory: 'Victory! The enemy is defeated.',
};
