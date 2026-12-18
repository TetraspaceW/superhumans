// The battle screen: the HUD, the unit panel, tooltips over the map, and the overlays the board draws.
import type { Status, Unit } from '../../battle/types';

/** The HUD and its tooltips. */
export const hud = {
  turn: (n: number, state: string) => `Turn ${n} · ${state}`,
  yourMove: 'Your move',
  enemyTurn: 'Enemy turn',
  resolving: 'Resolving…',
  victory: 'Victory',
  defeat: 'Defeat',
  fit: 'Fit',
  fitTip: 'Fit everyone in view (F)',
  endTurn: 'End turn ⏎',
  undo: (steps: number) => (steps > 1 ? `↶ Undo (${steps})` : '↶ Undo'),
  undoTip: 'Undo your last order this turn (Z)',
  undoLockedTip: 'Nothing to undo this turn',
  speed: 'Speed ',
  speedTip: 'Animation speed',
  cinematic: 'Cinematic',
  cinematicTip: 'Camera follows the action',
  retreat: 'Retreat',
  retreatTip: 'Abandon this fight',
  log: 'Battle log',
  squad: 'Squad',
  canDrive: 'Can drive',
  canMoveAndAct: 'Move left / can act',
  /** Log lines about someone you can't see name them this. */
  unseen: 'Something unseen',

  // Toasts.
  pickWallOrEnemy: 'Pick an enemy — or zoom in and pick a wall or cover to smash',
  nowhereToStand: 'Nowhere to stand there',
  tapAgain: 'Tap the same spot again to go ahead',
  alreadyActed: (name: string) => `${name} has already acted this turn`,
  targetOutOfReach: (name: string, sheltering: boolean) => `${name} is out of reach this turn${sheltering ? ' (sheltering in a building: no line of fire)' : ''}`,
  noClearLine: 'No clear line of fire within reach this turn',

  // What clicking would do.
  cantGetThere: "Can't get there this round",
  nobodyAboard: 'Nobody aboard to drive it',
  noRouteWalls: 'No route around walls (press B to smash)',
  noRoute: 'No route this turn',
  /** Clicking an enemy: the attacks that reach them. */
  attacks: (attacks: string[], blind: boolean) => `Click: ${attacks.join(' / ')}${blind ? ' (heard only · 60% miss)' : ''}`,
  unreachable: (sheltered: boolean) => `Out of reach this turn${sheltered ? ' (inside a building: no line of fire)' : ''}`,

  // The unit panel.
  selectUnit: 'Select a unit. Click ground to move, click an enemy to attack. Scroll to zoom through scales; 1–6 jump to a grid level.',
  /** Whose side someone's on, by team. */
  sides: ['yours', 'enemy', 'civilian'],
  /** The side of someone fighting with you who isn't yours to command. */
  allySide: 'ally',
  hp: (hp: string, max: string) => `${hp} / ${max} HP`,
  statuses: {
    burn: 'Burning', mire: 'Mired', stun: 'Stunned', shield: 'Shield', suppress: 'Suppressed', empower: 'Empowered', exposed: 'Exposed',
  } satisfies Record<Status['kind'], string>,
  /** "Suppressed −2 (1)": a status, what it does to ratings, and how many turns it has left. */
  status: (name: string, turns: number, change: string | null) => `${name}${change ? ` ${change}` : ''} (${turns})`,
  hidden: 'Hidden',
  threat: (rating: number, analyzed: boolean) =>
    `Threat assessment ≈ ${rating}. ${analyzed ? 'Fully analyzed.' : 'Analyze with a Thinker to reveal all powers.'}`,
  stats: (moveLeft: string, move: string, vision: string, dodge: number, crit: number) =>
    `Move ${moveLeft} / ${move} · Vision ${vision} · Dodge ${dodge}% · Crit ${crit}%`,
  senses: (vision: string, pinpoint: string, layout: string) =>
    `Senses roughly where people are within ${vision}, exactly where within about ${pinpoint} (further for loud powers), and knows the floor plans within ${layout}.`,
  tooFastToStepOut: (vehicle: string, speed: string, thrown: string, damage: string, hp: string) =>
    `Riding in ${vehicle} at ${speed}: too fast to step out. Jumping would throw you about ${thrown} and do about ${damage} damage (you have ${hp}). Slow it to a stop first.`,
  /** `step`: how far they can step out with no movement left, or null if they can still move. */
  riding: (vehicle: string, step: string | null) =>
    `Riding in ${vehicle}. ${step === null ? 'Click ground to get out and go on foot, or select it and drive.' : `No movement left this turn, but you can step out (${step}) and still act.`} Attacking gets you out first.`,
  smashOn: 'Smash walls: On',
  smashOff: 'Smash walls: Off',
  smashOnTip: 'Crashing through breakable walls along move paths (shortcut: B). Click to go around walls instead.',
  smashOffTip: 'Going around walls instead of breaking through them (shortcut: B). Click to smash through walls.',
  jumpOut: 'Jump out',
  jumpOutTip: (vehicle: string, speed: string) => `Jump out of ${vehicle} at ${speed}`,
  getOut: 'Get out',
  getOutTip: (vehicle: string) => `Step out of ${vehicle} onto the nearest free spot`,
  getIn: (name: string) => `Get in ${name}`,
  getInTip: (vehicle: string) => `Get into ${vehicle} (uses the rest of this turn's movement)`,
  auto: 'Auto',
  autoTip: 'Automatically move and act this turn',
  actionUsed: 'Action used. You can still move.',
  done: 'Done for this turn.',
  turretHint: (name: string) => `Click a spot for the turret — ${name} walks over and sets it down there, if it's in reach this turn. Right-click to cancel.`,
  analyzeHint: (radius: string) =>
    `Click a spot to pin down anyone within ${radius} of it and map the buildings around it: a sensed square is the place to look. Click someone you can see to analyze them as well. Right-click to cancel.`,
  targetHint: (action: string) => `Choose a target for ${action} — it will move into range automatically if it can. Right-click to cancel.`,

  // A vehicle's panel.
  vehicle: (flies: boolean) => `vehicle · ${flies ? 'flies' : 'drives'}`,
  vehicleStats: (speed: string, top: string, seats: number, armour: number) => `${speed} · top speed ${top} · ${seats} seats · armour ${armour}`,
  topSpeed: (kmh: number, perRound: string) => `${kmh} km/h (${perRound} a round)`,
  topSpeedWorn: (kmh: number, was: number) => `${kmh} km/h, worn from ${was}`,
  willCrash: 'Going too fast to stop or turn before it hits something: whatever you do, it crashes this round. Jump, or brace for it.',
  /** Who's in it: in your vehicle, or locked in the one the villains are after. */
  aboard: (mine: boolean, names: string) => `${mine ? 'Aboard' : 'Locked inside'}: ${names}`,
  empty: 'Empty',
  jumpsOut: (name: string) => `${name}: jump out`,
  jumpsOutTip: (name: string, speed: string, thrown: string, damage: string, hp: string) =>
    `${name} jumps out at ${speed}: thrown about ${thrown}, about ${damage} damage (has ${hp})`,
  stepsOut: (name: string) => `${name}: get out`,
  stepsOutTip: (name: string) => `${name} steps out onto the nearest free spot`,
  arriveSlow: 'Arrive: slowest',
  arriveFast: 'Arrive: fastest',
  arriveTip: 'Where it could end up either way: arriving as slowly or as fast as it can get there (shortcut: V)',
  driveTip: 'Drive toward the fight',
  worn: (percent: number) => `${percent}% top speed due to damage.`,
  stopped: 'Stopped',
  /** "Doing 54 km/h, 14 m to stop" */
  doing: (speed: string, reverse: boolean, stop: string) => `Doing ${speed}${reverse ? ' in reverse' : ''}, ${stop} to stop`,

  // Tooltips over the map.
  stack: (n: number) => `${n} units here`,
  zoomIn: 'Click to zoom in',
  sensed: (n: number) => `Sensed: ${n} ${n === 1 ? 'person' : 'people'}`,
  sensedWhere: (size: string) => `Somewhere in this ${size} square, but your Thinker can't tell exactly where, or who.`,
  sensedClick: (action: string) => `Click to ${action} here and pin them down`,
  sensedAnalyze: 'Analyze it to pin them down.',
  /** A field's rules, and how many turns it has left if it passes. */
  field: (rules: string, left: number | null) => `${rules}${left !== null ? ` ${left} turn${left === 1 ? '' : 's'} left.` : ''}`,
  partitionWall: 'Partition wall',
  outsideWall: 'Outside wall',
  loadBearingWall: 'Load-bearing wall',
  rubble: 'Collapsed — rubble',
  breach: 'Breached wall',
  doorway: 'Doorway',
  interior: 'Inside',
  doorNote: "Hides what's beyond it; shots go through (soaks 20% of damage)",
  partitionNote: 'Blocks movement and sight; shots go through (soaks 20% of damage)',
  wallNote: 'Blocks movement, sight and shots',
  /** Human-readable name for each building kind. */
  buildingKinds: {
    hq: 'Headquarters',
    tower: 'High-rise',
    office: 'Office building',
    apartment: 'Apartment block',
    rowhouse: 'Rowhouse',
    warehouse: 'Warehouse',
    retail: 'Shop',
    house: 'House',
    barn: 'Barn',
  } as Record<string, string>,
  /** A building: the crime scene ("The bank"), a house, or any other building, and how tall it is unless it's a house. */
  building: (scene: string | null, house: boolean, height: number, kind?: string) => {
    const tall = house ? '' : ` · ${height} m tall`;
    const name = (kind && hud.buildingKinds[kind]) || (house ? 'House' : 'Building');
    return scene ? `${scene}${tall}` : `${name}${tall}`;
  },
  buildingStats: (state: string, wallHp: string, partitionHp: number, doorHp: number, structHp: string, damaged: number | null) =>
    `${state}. Walls ${wallHp} HP, partitions ${partitionHp}, doors ${doorHp} · structure ${structHp} HP${damaged !== null ? ` (${damaged}% damaged)` : ''}`,
  notSeenInside: 'Not seen inside: go in, stand in a doorway, look through a breach, or have a Thinker map it.',
  hitThis: (what: string, attack: string) => `Click to hit this ${what} with ${attack}`,
  cleared: (cover: string) => `${cover} (cleared)`,
  coverHp: (left: string, max: string, slows = false) =>
    `${left} / ${max} HP · blocks line of sight${slows ? ' · slows movement' : ''}`,
  hidesNobody: 'Hides nobody now',
  shotsThrough: 'Shots go straight through, at anyone your side can see',
  hpAnd: (hp: string, max: string, what: string) => `${hp} / ${max} HP · ${what}`,
  seatsTaken: (speed: string, taken: number, seats: number) => `${speed} · ${taken}/${seats} seats taken`,
  getsIn: (name: string) => `Click: ${name} gets in`,
  outOfTheirReach: (name: string) => `Out of ${name}'s reach this turn`,
  threatShort: (rating: number) => `threat ≈ ${rating}`,
  pinned: 'Pinned down by Analyze (linked Thinkers and nearby allies have sight until they move).',
  heardOnly: 'Heard only — blind-fire misses 60% (except Heaven and area attacks).',
  outOfUnitSight: (name: string) => `Out of ${name}'s sight — needs a direct line, a Thinker nearby, or a drone/minion link.`,
  sheltering: 'Sheltering inside a building.',
  inField: (field: string) => `In the ${field.toLowerCase()}.`,
  hostage: 'Hostage',
  fleeing: 'Fleeing',
  /** A security guard who got clear and came back to help. */
  ally: "Got clear and came back to help. Fights alongside you on their own account, once you've had your turn; if they get hurt, nobody holds it against you.",
  /** In the squad list, in place of what an ally can still do. */
  allyFlag: 'ally',
  /** What someone is, by kind, under their name. A vehicle goes by what kind of vehicle it is. */
  kinds: { hero: 'superhuman', mook: 'unpowered human', minion: 'minion', turret: 'turret', civilian: 'civilian' } satisfies Record<Exclude<Unit['kind'], 'vehicle'>, string>,
  breakerState: 'breaker state',
  changedForm: 'changed form',
  mimicking: (cls: string) => `mimicking ${cls}`,
  summary: (kind: string, states: string[]) => `${kind}${states.length ? ` · ${states.join(', ')}` : ''}`,
};

/** What the board draws over the map: the squares someone can reach, and what a click would do. */
export const board = {
  lastSeen: (name: string) => `${name} (last seen)`,
  /** How someone gets about. */
  verbs: { fly: 'fly', drive: 'drive', getOut: 'get out', move: 'move' },
  /** "move 25 m" */
  reach: (verb: string, distance: string) => `${verb} ${distance}`,
  aroundWalls: ' · going around walls (B)',
  smashingWalls: ' · smashing walls (B)',
  wallsInWay: ' · walls in the way',
  fliesOver: ' · flies over buildings',
  doing: (speed: string) => `doing ${speed}`,
  stopped: 'stopped',
  /** A vehicle's reach: `going` is how fast it is. */
  canStop: (going: string) => ` · ${going} · bright: it can stop there`,
  moveAndAct: (attack: string) => `reach (move + ${attack})`,
  attackRange: (attack: string, range: string, ranged: boolean) => `${attack} · ${range}${ranged ? ' · needs a line of fire' : ''}`,
  /** Where a move ends: how far, through how many walls, and how fast a vehicle would be going. */
  route: (distance: string, walls: number, speed: string | null, stops: boolean) =>
    `${distance}${walls ? ` · smash ${walls} wall${walls === 1 ? '' : 's'}` : ''}${stops ? ' · stops there' : speed ? ` · still doing ${speed}` : ''}`,
  /** `leaves`: what the Shake leaves on the ground. */
  blast: (size: string, leaves: string | null, civilians: number, buildings: number) =>
    `blast zone ${size}${leaves ? ` · leaves ${leaves.toLowerCase()}` : ''}${civilians ? ` · ${civilians} civilian${civilians === 1 ? '' : 's'} in the blast!` : ''}${buildings ? ` · brings down ${buildings} building${buildings === 1 ? '' : 's'}!` : ''}`,
  analyze: (radius: string, layout: string) => `pins down anyone within ${radius} · maps buildings within ${layout}`,
  outOfReach: 'out of reach this turn',
  turret: (range: string) => `turret here · fires ${range}`,
};
