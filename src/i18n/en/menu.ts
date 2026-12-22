// The title screen, choosing a first superhuman, the result of a fight, and How to play.

export const title = {
  name: 'SUPERHUMANS',
  lead: 'Find superhumans. Recruit them. Fight at every scale — from two fists at arm\'s reach to a hundred kilometres of city.',
  continue: (day: number, roster: number) => `Continue · day ${day}, ${roster} superhumans`,
  newGame: 'New game',
  loadGame: 'Load game',
  tutorial: 'Tutorial',
  howToPlay: 'How to play',
  startOver: 'Start over?',
  startOverText: "Your current city, roster and renown will be lost, unless you've saved them to a slot.",
};

export const starter = {
  heading: 'Choose your first superhuman',
  intro: 'Every power has a class, a rating from 1 to 10, and one of eight elements. Any element can go with any power.',
  choose: 'Choose',
  spotted: "Superhumans and threats you've spotted are on the map. Quiet ones take longer to find: each day you'll spot more.",
};

const civilians = (n: number) => `${n} ${n === 1 ? 'civilian' : 'civilians'}`;

/** What a fight came to, shown when it's over. */
export const result = {
  victory: 'Victory',
  retreat: 'Retreat',
  defeat: 'Defeat',
  reward: (renown: number) => `+◆ ${renown} renown`,
  captured: (names: string) => `Taken into custody: ${names}.`,
  lead: (title: string, days: number) => `◈ New lead added to Caseboard: "${title}" (goes cold in ${days}d).`,
  pulledOut: 'You pulled out.',
  defeated: 'Your squad was defeated.',
  /** Ends in a space, to run on into `stillOut`. */
  carriedOff: (names: string, n: number) => `${names} went down and ${n === 1 ? 'was' : 'were'} carried off to recover. `,
  stillOut: (carried: string) => `${carried}The ${carried ? 'rest of the ' : ''}crew are still out there, wounds and all.`,
  freed: (n: number) => `${civilians(n)} brought out safe`,
  harmed: (n: number) => `${civilians(n)} hurt by your team`,
  /** "2 civilians brought out safe, 1 civilian hurt by your team: +◆ 15 renown." */
  civilianRenown: (counts: string, sign: string, renown: number) => `${counts}: ${sign}◆ ${renown} renown.`,
  harmedByOthers: (n: number) => `${civilians(n)} hurt by the villains.`,
  razed: (n: number, renown: number) => `${n} building${n === 1 ? '' : 's'} brought down by your team: −◆ ${renown} renown.`,
  laidUp: (day: number, names: string) => `Laid up until day ${day}: ${names}.`,
  wounded: (list: string) => `Wounded: ${list}.`,
  /** "Ironclad (40%)" */
  hurt: (name: string, percent: number) => `${name} (${percent}%)`,
  wrecked: (names: string, n: number) => `Wrecked: ${names}. ${n === 1 ? "It's" : "They're"} gone.`,
  /** How a damaged vehicle is: "40%, running at 70%". */
  health: (percent: number) => `${percent}%`,
  runningAt: (percent: number) => `running at ${percent}%`,
  dented: (list: string) => `Damaged, back in the garage: ${list}.`,
  dentedOne: (name: string, condition: string) => `${name} (${condition})`,
  toppled: (n: number, days: number) => `${n} building${n === 1 ? '' : 's'} came down. Repair crews will need up to ${days} days.`,
  repair: (days: number) => `The damage will take the city up to ${days} days to fix.`,
  summary: (turns: number, fallen: number, crater: string | null) => `${turns} turn(s). ${fallen} enemies down. ${crater ? `Largest crater: ${crater} across.` : ''}`,
  defector: (name: string) => `${name} was impressed and offers to join you once they've recovered.`,
  joins: (name: string) => `${name} joins your team!`,
  welcome: 'Welcome aboard',
  decline: 'Decline',
  back: 'Back to the city',
};

export const help = {
  heading: 'How to play',
  /** Each bullet: a heading, and what it says. */
  items: (n: { seconds: number; run: string; car: string; helicopter: string; jet: string; garage: string[]; pinpoint: number }): [string, string][] => [
    ['City: ', 'superhumans and threats turn up around the city as the days pass. Loud, strong ones are spotted the day they arrive; weak or stealthy ones can take days to find, or slip by unnoticed, and a Thinker on your roster finds more. Recruit superhumans with renown; take on threats to earn it.'],
    ['Hire: ', "ordinary humans also look for work, from street toughs and hired guns to secret agents and martial-arts masters. They have no powers: their training is rated like one, and the best are tough enough to count as Brute 3–4, but they run instead of leaping and use the doors."],
    ['Armoury: ', "equipment (guns, grenades, body armour, goggles) is bought, not built, so anyone can carry it, superhumans included. People you hire bring their own. Everyone carries up to two pieces of kit, counting other Tinkers' gadgets, or all of their own gadgets if they have more."],
    ['Vehicles: ', `a round lasts about ${n.seconds} seconds, long enough to run ${n.run} flat out, so vehicles go at their real speeds: a car does ${n.car} a round, a helicopter ${n.helicopter}, a VTOL jet ${n.jet}. You start with a car; buy more in the Garage (${n.garage.map((name) => name.toLowerCase()).join(', ')}) and choose which to take when you deploy. The squad arrives in them. Vehicles are their real size: a car covers 5 × 3 metres, a helicopter's rotor 13 across, and it only parks where all of it fits. Select a vehicle and click the ground to drive (cars keep out of buildings and narrow alleys and are slow off the road; aircraft fly over everything); select someone and click a vehicle to get in. Nobody can be hit inside a vehicle, but nobody can fight from one either: attacking gets you out first, and once it has moved this turn you can only step out. A wrecked vehicle throws everyone out, hurt (a helicopter crash badly), and is gone for good; damage is repaired a quarter a day.`],
    ['Momentum: ', "vehicles keep going from one round to the next, and can only speed up, brake and turn so much in a round: from a standstill a car gets about 32 m, and at full speed it can't stop in under 40 m or turn sharply. The overlay shows everywhere it could be at the end of the round, bright where it can stop; V switches between arriving as slowly or as fast as it can. Leave a moving vehicle alone and it carries straight on, crashing into whatever's in the way. Nobody can get in or out above 11 km/h without jumping, and jumping out at speed throws you along the road and hurts: at 90 km/h, enough to put down anyone ordinary. A moving vehicle is hard to hit: at 90 km/h nearly half of all shots from half a gun's range miss it, fewer from closer in, and most blows do; fewer for a Thinker, and Heaven attacks never miss. Gunfire shoots a vehicle up rather than wrecking it: it slows down and handles worse until the garage fixes it, and it takes something bigger than the vehicle to wreck it outright."],
    ['Battle: ', 'each unit gets one move (any distance up to its range) and one action per turn. Click ground to move — the destination snaps to whatever grid level you are viewing, so zoom out to cross a city, zoom in to step beside someone. Click an enemy to attack; if it is out of range your superhuman moves in first. Movers and Thinkers dodge some attacks, but the closer in a shot is fired next to the range of the weapon, the less time there is to dodge it: a big blaster at close quarters never misses.'],
    ['Scale: ', 'ratings are logarithmic. Every two ratings is ~10× the damage and HP, and ranges grow from metres to a hundred kilometres. A 10 can only really be hurt by another 10 — or by a Trump who drags its ratings down.'],
    ['Fog: ', `you see enemies within your vision plus their signature (strong powers are loud), if nothing is in the way. Thinkers see further, and sense people through walls: roughly where they are (a dashed square marked ?) as far off as they could see them, exactly where from ${n.pinpoint} times closer, and the floor plans of buildings closer still. Analyze does at a distance what a Thinker does close by: aim it at a spot to pin down everyone near it until they next move and map the buildings around it, or at someone to reveal all their powers and expose them as well. Strangers are hard to spot. Enemy powers stay unknown until used or Analyzed.`],
    ['Buildings: ', 'walls block walking and sight. Movers fly over them; everyone else goes around or in through the doors. Brutes can crash straight through any wall they can break in one blow (toggle Smash walls or press B to go around walls instead). Duck inside to hide: only a Thinker close by, or enemies close enough to hear you, will know where you are. Zoomed right in you see inside the rooms someone on your side has been in, looked into from a doorway or through a breach, or a Thinker has mapped; the rest is bare floor. Blasters need a clear line of fire, but an aircraft in the air is over the rooftops: from anywhere out of doors you can see it and shoot at it, and its crew can see you, unless you are under a tree; indoors, only out through a doorway or a hole in the wall. Hit a wall with any melee or ranged attack to breach it (walls have HP). Shakers do ×6 damage to structures and can bring whole blocks down on whoever is inside, but every building your team brings down costs renown, the bigger the more.'],
    ['Underworld & Caseboard: ', "villains don't go away. Alongside independent gangs and rogues, larger organisations can operate behind the scenes through autonomous crews whose street muscle often doesn't know who's really paying them. Fighting crimes can turn up expiring leads on your Caseboard. Assign a team member to analyse a lead (pulling them off combat duty; Thinkers, detectives and vigilantes work much faster) to uncover traced operations — including false positives, ambushes, strongholds, and leadership HQs. Toppling a major organisation shifts the balance of power in the city."],
    ['Roster & Retention: ', 'your team can grow up to 16 members, but retaining everyone (superhumans and hired humans alike) drains renown every day, scaling with rating. If your reputation runs dry, people walk out and return to the city — you can always run a smaller outfit against lesser foes and rebuild.'],
    ['Crime scenes: ', "go after a crew and you catch them in the act: robbing the bank they're inside, holding a family hostage in their house, tearing up the docks. They get on with the job until they spot you or hear a fight. Hostages stay put while a villain stands over them; take the guard down or draw the crew off and they run for it. Civilians can be targeted like any other NPC, and blasts, fire and falling buildings hurt them too. Every civilian who gets out safe earns renown; every one your team hurts costs half the job's reward, and every building your team brings down costs more, the bigger it is. Flatten a city block to win and you'd have done better to walk away."],
    ['Aftermath: ', 'nothing resets after a fight. Wounds carry over and heal a quarter a day; anyone who went down is laid up for a few days. Lose and the crew stays on the job, still hurt. Rubble and craters stay on the map, in later fights too, until the city has repaired them: days for a wall, weeks for a flattened district.'],
    ['Saving: ', 'the game saves itself as you go, and Continue picks up where you left off. To keep a game to come back to, Save / load puts a copy in a slot with a name of your choosing, as many slots as you like; load one from the city or the title screen.'],
    ['Controls: ', 'scroll / Q E to zoom · drag or WASD to pan · 1–6 jump to 1 m … 100 km grids · Tab next unit · click a vehicle to get in · V drive arrives slowest/fastest · B toggle wall-smashing · Z undo · Enter end turn · Space skip animation · F fit · Esc / right-click cancel.'],
  ],
  scale: ['Rating', 'Means', 'Damage', 'HP (Brute)', 'Mover range', 'Blaster range'],
  ratings: 'Ratings',
  classes: 'Classes',
  elements: 'Elements — any element can go with any power',
  subelements: 'Some elements have subelements, on the right of the table: a power of one looks different but works just like its element.',
  /** Follows an element's effect. */
  aquatic: ' Lets the hero stand on water.',
  durability: (humanHp: string, run: string, badassHp: string) =>
    `Durability is max(2, Brute, top rating − 3), so strong superhumans are tough even without a Brute rating. An unpowered human has ${humanHp} HP and runs ${run} a turn; a badass trained to Brute 4 has ${badassHp} HP, but runs no faster.`,
};
