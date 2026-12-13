// The tutorial's coach. Paragraphs with words in bold take `b`, which makes them bold, and come back as the pieces of
// the paragraph in order.

/** Makes a word bold, wherever a translation puts it. */
type Bold<T> = (text: string) => T;

export const tutorial = {
  /** "2 of 5" */
  step: (n: number, of: number) => `${n} of ${of}`,
  heading: (step: string | undefined, complete: boolean) => `Tutorial${step ? ` · ${step}` : ''}${complete ? ' ✓' : ''}`,
  show: 'Show the tutorial',
  fold: 'Fold the tutorial away',
  skip: 'Skip tutorial',
  next: 'Next ▸',
  done: 'Done',
  backers: (renown: number) => `Your backers chip in ◆ ${renown} so you can finish setting up.`,

  // What a fighting power does, in numbers.
  blaster: (range: string, damage: string, rifleRange: string, rifleDamage: string) =>
    `shoots up to ${range} for about ${damage} a hit (an armed goon's rifle: ${rifleRange}, ${rifleDamage})`,
  brute: (hp: string, ordinary: string, damage: string) => `${hp} HP where an ordinary person has ${ordinary}, and hits for about ${damage} up close`,
  striker: (damage: string, effect: string, desc: string) =>
    `a touch that hits for about ${damage} and always applies ${effect}: ${desc[0].toLowerCase()}${desc.slice(1).replace(/\.$/, '')}`,
  /** Where the fighting power comes from, if it isn't their own. */
  viaGadget: ' (a gadget they built)',
  viaBreaker: ' (in breaker state, which takes an action to go into)',
  viaChanger: ' (once changed, which takes an action)',
  /** "Striker 4 (a gadget they built): a touch that…" */
  recommend: (power: string, via: string, does: string) => `${power}${via}: ${does}.`,
  scale: (label: string) => `"${label}" on the rating scale`,

  // 1. A superhuman.
  heroTitle: 'Your first superhuman',
  heroBody: [
    'Every power has a class, a rating from 1 to 10 and an element. Ratings are logarithmic: each step up is about three times the damage and the HP, so a 6 makes short work of a 4.',
    'For your first fights you want someone who hits hard: a Blaster, Brute or Striker rated 4 or better. The superhumans marked ★ Recommended are. Pick one of them.',
  ],
  heroLocked: 'Until your first fight, only what the tutorial points you to can be clicked. Skip it to find your own way.',
  /** Who the tutorial talks about, until they're named. */
  yourSuperhuman: 'your superhuman',
  yourThinker: 'your Thinker',

  // 2. Hiring.
  hireTitle: 'Hire some help',
  hireWhy: 'Superhumans cost a lot of renown to recruit. Ordinary people come to HQ looking for work for far less: they have no powers, but their training is rated like one, and they bring their own kit.',
  hireHow: <T>(b: Bold<T>) => ['Click ', b('Hire'), ' in the top bar to see who is looking for work, and hire the three marked ★ Recommended:'],
  hireThinker: <T>(b: Bold<T>, name: string) => [
    b(name),
    ', a private investigator: Thinker 2. With a Thinker on the team you spot more trouble around the city each day, learn what powers a crew has before you take them on, and get through leads far faster.',
  ],
  hireFighters: <T>(b: Bold<T>, names: string, scale: string, superhuman: string) => [b(names), `: trained to tier 3, ${scale}. They'll fight alongside ${superhuman}.`],
  hireRenown: (renown: number) => `You have ◆ ${renown}. Everyone on the team also costs a little renown a day to keep.`,
  hireCheckThinker: 'Hire a Thinker',
  hireCheckHands: (n: number, superhuman: string, hired: number) => `Hire ${n} more to fight beside ${superhuman} (${hired}/${n})`,

  // 3. A case.
  caseTitle: 'Put your Thinker on a case',
  caseWhy: "Behind the city's gangs there's often someone bigger, paying for the jobs. The Caseboard is where you work out who. Leads turn up as you stop crimes; until then, you can point someone at a gang.",
  caseHow: <T>(b: Bold<T>, thinker: string, days: number) => [
    'Click ', b('Caseboard'), ' in the top bar, then its ', b('Underworld'), ` tab. Beside any gang, pick ${thinker} from the `, b('Investigate…'),
    ` menu. They'll work from HQ, off combat duty, and as a Thinker they'll get through it in about ${days} days.`,
  ],
  caseCheck: (thinker: string) => `${thinker} is investigating a gang`,
  caseCheckFree: (superhuman: string) => `Keep ${superhuman} free to fight`,

  // 4. Kit.
  gearTitle: 'Kit out',
  gearWhy: (far: string, exact: string, layout: string, thinker: string) =>
    `A Thinker rating in your squad senses people in the city, even through walls: roughly where they are up to ${far} off, exactly where within about ${exact}, and what the buildings within ${layout} are like inside. ${thinker} is busy on the case, so the squad needs eyes of its own.`,
  gearWhat: (gear: string, rating: number) =>
    `${gear} are rated Thinker ${rating}, and whoever carries them can use them, superhumans included. They'll also be able to Analyze: pin down whoever is somewhere they sense people, and expose an enemy to extra damage.`,
  gearHow: <T>(b: Bold<T>, cost: number, wearer: string) => [
    'Click ', b('Armoury'), ` in the top bar and buy a pair (◆ ${cost}). Then, under `, b('Your kit'), ` at the bottom, give them to ${wearer}.`,
  ],
  gearCheckBuy: (gear: string) => `Buy ${gear.toLowerCase()}`,
  gearCheckGive: 'Give them to someone in the squad',

  // 5. The first fight.
  fightTitle: 'First fight',
  fightWait: (thinker: string) => `${thinker} is going through the reports for a job your squad can handle…`,
  fightNobody: 'Nobody is free to fight: everyone is laid up or on a case. Let a day pass (Next day ▸) and look again.',
  fightWhere: <T>(b: Bold<T>, crew: string, crime: string | undefined, place: string) => [
    b(crew), ` are ${crime ?? 'up to something'} in ${place}. Threats show on the map as red ⚠ markers with their tier, and in the Threats list on the right.`,
  ],
  /** `thinker`: who stays at HQ on the case, if anyone. */
  fightHow: <T>(b: Bold<T>, squad: string, thinker: string | null) => [
    'Click them in the list (or their marker), then ', b('Deploy squad…'), ' and send ', b(squad), `: they'll go in the car${thinker ? `, while ${thinker} stays at HQ on the case` : ''}.`,
  ],

  // Afterwards.
  wonTitle: "That's the basics",
  lostTitle: 'Not this time',
  won: 'The crew are off the streets, and the city has noticed: that renown is what you spend on everything else.',
  lost: "That didn't go to plan, but nothing's lost for good. Wounds heal a quarter a day, anyone who went down is back in a few days, and the crew are still out there if you want another go.",
  fromHere: "From here it's up to you. Each day (Next day ▸) more threats and superhumans turn up around the city. Stop crimes for renown, and spend it on superhumans (click one on the map to recruit them), hires, kit and vehicles, keeping enough back for everyone's upkeep.",
  findings: (thinker: string) => `${thinker}'s findings will turn up on the Caseboard. Help has all the rules.`,

  // In the first fight.
  theTurfWar: 'the turf war',
  theCrew: 'the crew',
  drivingTitle: 'Getting there',
  driving: (squad: string) =>
    `${squad} pulled up in the car a little way off, and they're listed under it in the Squad panel. Nobody can be hurt inside a vehicle, but nobody can fight from one either.`,
  drive: (crew: string) =>
    `With the car selected, click the road towards ${crew} to drive there. The overlay shows everywhere it can get to this round, bright where it can stop. It keeps its speed from round to round and takes a while to speed up and to brake; a drive ends as slowly as it can (V: as fast as it can). Nobody can get out above 11 km/h without jumping, which hurts.`,
  /** How a Breaker or Changer gets their fighting power, and the button that does it. */
  goBreaker: 'go into breaker state',
  goChange: 'change',
  fragile: (name: string, how: string, button: string) =>
    `${name} is fragile until they ${how}. Before they get near the crew, select them and press ${button} in their panel: it takes their action for the turn, and gets them out of the car.`,
  unseen: (gangs: boolean) => `They haven't seen you yet. Until they do, they'll get on with ${gangs ? 'fighting each other' : 'the job'}.`,
  attackTitle: 'Attacking',
  attack: "Select someone and click an enemy to attack. If they're in the car they get out first; if the enemy is out of reach they move in first. Everyone gets one move and one action a turn: the ➤ and ● by their names in the Squad panel show what they've got left.",
  /** `via`: what they have to do first, or what they fight with. */
  attackWith: (name: string, via: string, power: string, does: string) => `${name}${via} is a ${power}: ${does}.`,
  onceBroken: ", once they've spent an action going into breaker state,",
  onceChanged: ", once they've spent an action changing,",
  withGadget: ', with their gadget,',
  goggles: (name: string) =>
    `With the goggles on, ${name} senses people they can't see as dashed squares marked ?. Analyze one of those squares and you'll know exactly who's in it and where, for everyone to hit, until they move. Analyze an enemy you can see and it shows all their powers and exposes them to extra damage for 2 turns.`,
  endTurn: "When everyone's had their go, End turn (Enter), and the crew take theirs.",
  keepTitle: 'Keep at it',
  keep: (gangs: boolean) =>
    `Enemies you lose sight of are shown where you last saw them. Movers and Thinkers dodge some attacks, though the closer a shot is fired from, the less time they have to. Put ${gangs ? 'both gangs' : 'the whole crew'} down to win; if it goes badly, Retreat (top bar) pulls everyone out.`,
  controls: 'Scroll to zoom and drag to pan; F fits everyone in view, Tab picks out whoever is next.',
};
