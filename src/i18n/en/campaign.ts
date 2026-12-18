// The campaign: the crime scene a squad turns up to, and the news as the days go by.

const s = (n: number) => (n === 1 ? '' : 's');
const civilians = (n: number) => `${n} ${n === 1 ? 'civilian' : 'civilians'}`;

/** What's going on when the squad turns up. */
export const scenes = {
  /** " (4 hostages)", " (2 bystanders caught up in it)": who's caught up in a job, to follow what they're doing. */
  civilians: (held: boolean, n: number) => ` (${n} ${held ? 'hostage' : 'bystander'}${s(n)}${held ? '' : ' caught up in it'})`,
  /** Civilians locked in a vehicle the villains are breaking into. */
  locked: (civilians: string[], n: number, place: string) =>
    ` The ${[...new Set(civilians.map((x) => x.toLowerCase()))].join(' and ')} ${n === 1 ? 'has' : 'have'} locked themselves inside ${place} while the villains try to break in.`,
  /** `crews`: at a turf war, the two gangs. */
  /** `ready`: they were expecting you, and they're already alert. */
  brief: (crews: string[] | null, crime: string, civilians: string, locked: string, ready = false) =>
    `Caught in the act: ${crews ? `the ${crews[0]} and the ${crews[1]} ` : ''}${crime}${civilians}.${locked} ${ready ? "They're ready for you." : "They haven't seen you yet."}`,
};

export const news = {
  /** Sentences that follow on from a headline. */
  more: (sentences: string[]) => sentences.map((t) => ` ${t}`).join(''),
  backers: (renown: number) => `Local backers scraped together ◆ ${renown} renown to help you put a small outfit back on the streets.`,
  backersTutorial: (renown: number) => `Your backers chipped in ◆ ${renown} so you could finish setting up.`,
  runningDry: 'Reputation is running dry — without new wins soon, team members will start walking out.',
  walkedOut: (name: string) => `${name} walked out over slipping reputation and returned to the city.`,
  trailCold: (crew: string) => `Your trail on ${crew} went cold — they relocated before you hit them.`,

  // After a fight.
  freed: (n: number) => `${civilians(n)} brought out safe.`,
  harmed: (n: number) => `${civilians(n)} hurt by your team.`,
  harmedBy: (n: number, crew: string) => `${civilians(n)} hurt by ${crew}.`,
  razed: (n: number) => `${n} ${n === 1 ? 'building' : 'buildings'} brought down by your team.`,
  stopped: (crew: string, place: string, captured: string | null, more: string) =>
    `Your team stopped ${crew} in ${place}.${captured ? ` ${captured} taken into custody.` : ''}${more}`,
  beat: (crew: string, retreated: boolean, place: string, more: string) => `${crew} ${retreated ? 'saw off' : 'beat'} your team in ${place}.${more}`,

  // The underworld.
  surfaced: (name: string, place: string) => `A new villain calling themselves ${name} has surfaced in ${place}.`,
  released: (name: string, breakout: boolean, gang: string | null) =>
    `${name} ${breakout ? 'has broken out of custody' : 'is out of custody'}${gang ? ` and back with the ${gang}` : ''}.`,
  brokenUp: (gang: string) => `The ${gang} has broken up.`,
  /** `boss`: the boss they're standing in for, while they're in custody. */
  nowRuns: (name: string, gang: string, boss: string | null) => `${name} now runs the ${gang}${boss ? ` while ${boss} is in custody` : ''}.`,
  takenOverAlone: (name: string, gang: string, boss: string) => `${name} has taken over the ${gang}. ${boss} walked out and is working alone.`,
  takenOver: (name: string, gang: string, boss: string) => `${name} has taken over the ${gang} from ${boss}.`,
  joined: (name: string, gang: string) => `${name} has joined the ${gang}.`,
  newRecruit: (name: string, gang: string) => `A new superhuman, ${name}, has been seen running with the ${gang}.`,
  split: (name: string, gang: string, follower: string | null, founded: string) =>
    `${name} has split from the ${gang}${follower ? `, taking ${follower} along,` : ''} and founded the ${founded}.`,
  /** Ways a gang war can be reported: one is picked at random. `hurt`: a superhuman of the losers who got hurt. */
  clash: (f: string, g: string, win: string, lose: string, place: string, hurt: string | null) => {
    const also = hurt ? ` ${hurt} was hurt.` : '';
    return [
      `The ${f} and the ${g} fought over turf in ${place}. The ${win} came out on top.${also}`,
      `A gang war between the ${f} and the ${g} tore up ${place}. The ${lose} got the worst of it.${also}`,
      `The ${lose} tried to muscle in on the ${win} in ${place} and were sent packing.${also}`,
    ];
  },
  drawnCrew: (name: string, gang: string) => `${name}'s reputation has drawn a crew: meet the ${gang}.`,
  teamedUp: (a: string, b: string, gang: string) => `${a} and ${b} have teamed up as the ${gang}.`,
  gotAway: (crew: string, crime: string | undefined) => `${crew} got away with ${crime ?? 'it'}.`,
};
