import { ELEMENT_INFO, type Element } from './elements';

export const CLASSES = [
  'Mover', 'Shaker', 'Brute', 'Breaker', 'Master', 'Tinker',
  'Blaster', 'Thinker', 'Striker', 'Changer', 'Trump', 'Stranger',
] as const;
export type PowerClass = (typeof CLASSES)[number];

export type TrumpVariant = 'suppress' | 'empower' | 'mimic';

export interface Power {
  id: string;
  cls: PowerClass;
  rating: number; // 1..10
  element: Element;
  desc: string;
  /** Trump only: what the trump does to other powers. */
  variant?: TrumpVariant;
  /**
   * Nested powers. Their meaning depends on the class:
   *  Breaker – appended while in breaker state
   *  Changer – appended while in changed form
   *  Tinker  – gadgets that can be equipped on any team member
   *  Master  – template powers given to each summoned minion
   */
  sub?: Power[];
  /** Set on gadget powers: the name of the tinker who built it. */
  builtBy?: string;
  /**
   * Not a power at all: an unpowered human's training, or a piece of equipment. Rated and used like a power of its
   * class, but it never lets anyone leap, smash through walls, or count as a parahuman.
   */
  mundane?: boolean;
  /** Set on equipment: the item's name. Bought rather than built, so anyone on the team can carry it. */
  gear?: string;
  /** Set on a drone's own powers, which are machinery: mundane, but nobody's training. */
  machine?: boolean;
}

export interface ClassInfo {
  symbol: string;
  summary: string;
  words: string[]; // used for superhuman names
}

export const CLASS_INFO: Record<PowerClass, ClassInfo> = {
  Mover: { symbol: '➤', summary: 'Movement: range per turn grows enormously with rating. Also helps dodge.', words: ['Dash', 'Stride', 'Skip', 'Drift', 'Rush', 'Blink', 'Runner', 'Jet', 'Flicker'] },
  Shaker: { symbol: '◎', summary: 'Area attack: hits everything in a square zone, friend or foe.', words: ['Storm', 'Field', 'Quake', 'Front', 'Tide', 'Zone', 'Fall', 'Burst'] },
  Brute: { symbol: '■', summary: 'Durability (HP) and a heavy melee smash. Grants some leaping movement.', words: ['Anvil', 'Ram', 'Titan', 'Hulk', 'Juggernaut', 'Brick', 'Bruiser', 'Maul'] },
  Breaker: { symbol: '◈', summary: 'Enter a breaker state (costs the action) that appends extra powers. Nothing can knock them back while in it.', words: ['Shift', 'Phase', 'Flux', 'Ghost', 'State', 'Veil', 'Wraith'] },
  Master: { symbol: '♛', summary: 'Summons minions that fight under your command.', words: ['Lord', 'Herder', 'Puppeteer', 'Caller', 'Shepherd', 'Monarch', 'Warden'] },
  Tinker: { symbol: '⚙', summary: "Builds gadgets (powers that can be equipped on any teammate) and deploys turrets. Trumps can't affect gadgets or turrets once built.", words: ['Smith', 'Wright', 'Gear', 'Forge', 'Works', 'Engine', 'Rig'] },
  Blaster: { symbol: '✦', summary: 'Ranged attack. Range grows enormously with rating.', words: ['Lance', 'Shot', 'Bolt', 'Ray', 'Volley', 'Arrow', 'Flare', 'Gunner'] },
  Thinker: { symbol: '◉', summary: 'Vision, crits, dodging, and Analyze: expose a target to extra damage.', words: ['Sage', 'Oracle', 'Seer', 'Augur', 'Watch', 'Mind', 'Sight'] },
  Striker: { symbol: '✋', summary: 'Touch attack. Hits hard and always applies its element effect.', words: ['Touch', 'Hand', 'Palm', 'Grip', 'Fist', 'Edge', 'Kiss'] },
  Changer: { symbol: '❖', summary: 'Transform (costs the action) into a form with appended physical powers.', words: ['Beast', 'Form', 'Skin', 'Shape', 'Wolf', 'Hide', 'Mask'] },
  Trump: { symbol: '♠', summary: 'Affects other powers: suppress enemies, empower allies, or mimic.', words: ['Null', 'Echo', 'Ace', 'Card', 'Mirror', 'Void', 'Key'] },
  Stranger: { symbol: '◌', summary: 'Stealth: harder to detect; Vanish to hide; attacks from hiding deal double.', words: ['Shade', 'Ghost', 'Whisper', 'Mask', 'Hush', 'Fade', 'Lurk'] },
};

export const RATING_LABELS: Record<number, string> = {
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

export function powerTitle(p: Pick<Power, 'cls' | 'element' | 'rating' | 'mundane' | 'gear'>): string {
  if (p.gear) return `${p.gear} (${p.cls} ${p.rating})`;
  return p.mundane ? `${p.cls} ${p.rating}` : `${ELEMENT_INFO[p.element].adj} ${p.cls} ${p.rating}`;
}

/** Description templates per class; {noun} and {adj} come from the element's lexicon. */
const DESC_TEMPLATES: Record<PowerClass, string[]> = {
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
};

const TRUMP_TEMPLATES: Record<TrumpVariant, string[]> = {
  suppress: ['Smothers nearby powers in {noun}.', 'Nullifies powers with a {adj} aura.'],
  empower: ["Charges allies' powers with {noun}.", 'Amplifies powers with a {adj} resonance.'],
  mimic: ['Copies a power, rendering it in {noun}.', "Steals a {adj} reflection of another's power."],
};

export function describePower(
  cls: PowerClass,
  element: Element,
  pick: <T>(arr: readonly T[]) => T,
  variant?: TrumpVariant,
): string {
  const lex = ELEMENT_INFO[element].lex;
  const templates = cls === 'Trump' ? TRUMP_TEMPLATES[variant ?? 'suppress'] : DESC_TEMPLATES[cls];
  return pick(templates).replace('{noun}', pick(lex.noun)).replace('{adj}', pick(lex.adj));
}

export const TRUMP_VARIANT_DESC: Record<TrumpVariant, string> = {
  suppress: 'Suppress: an enemy loses rating on all powers for 2 turns, and so do their minions (powers at 0 stop working; equipment, gadgets, drones and mundanes are unaffected).',
  empower: "Empower: an ally's powers gain rating for 2 turns (equipment, gadgets and mundanes are unaffected).",
  mimic: "Mimic: copy a target's strongest power for the rest of the fight (capped at this rating; equipment, gadgets and mundanes cannot be copied).",
};
