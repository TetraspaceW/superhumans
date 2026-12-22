// Bits of interface used all over: dialogs, lists, and the cards that show people and their powers.
import type { PowerClass } from '../../core/powers';

/** "Ironclad, Wisp, Halo": a list of names or things. */
export const list = (items: string[]) => items.join(', ');
/** "Ironclad, Wisp and Halo" */
export const and = (items: string[]) => (items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

export const dialogs = {
  close: 'Close',
  cancel: 'Cancel',
};

export const cards = {
  /** An element's badge, hovered: "Fire (huǒ) — Burn: Target burns…" */
  elementTip: (name: string, pinyin: string, effect: string, desc: string) => `${name} (${pinyin}) — ${effect}: ${desc}`,
  /** A subelement's: "King (wáng), a kind of Heaven — Exalt: Cannot be…" */
  subelementTip: (name: string, pinyin: string, element: string, effect: string, desc: string) => `${name} (${pinyin}), a kind of ${element} — ${effect}: ${desc}`,
  /** A rating, hovered: "3: armed trained human". */
  ratingTip: (rating: number, label: string) => `${rating}: ${label}`,
  /** What a power's nested powers are, by its class. */
  sub: {
    Breaker: 'In breaker state, gains:',
    Changer: 'Changed form gains:',
    Tinker: 'Gadgets:',
    Master: 'Minions have:',
  } as Partial<Record<PowerClass, string>>,
  drones: 'Each drone has:',
  includes: 'Includes:',
  /** What training in a class does, where it differs from the power. */
  trainedBrute: 'Durability (HP) and a heavy melee hit.',
  launchesDrones: (powers: string) => `Launches drones that fight under your command, each with ${powers}. Trump powers can't touch them.`,
  /** What a class does, and that it's not a power: "Durability… Training, not a power." */
  notAPower: (does: string, what: string) => `${does} ${what}`,
  equipment: 'Equipment: whoever carries it can use it.',
  machinery: 'Machinery, not a power.',
  training: 'Training, not a power.',
  unknown: '? Unknown power',
  unknownTip: 'Not yet observed. A Thinker can Analyze this target.',
  /** A power's chip, hovered: its title, who built it, its flavour text, and what its class does. */
  chipTip: (title: string, builtBy: string | undefined, desc: string, summary: string) =>
    `${title}${builtBy ? ` (gadget built by ${builtBy})` : ''} — ${desc}\n${summary}`,
  /** "Pistol · Blaster" */
  gearHead: (gear: string, cls: string) => `${gear} · ${cls}`,
  gadgetBy: (name: string) => `gadget by ${name}`,
  equipmentTag: 'equipment',
  trainingTag: 'training',
  unpowered: 'Unpowered human',
  headline: (label: string) => `Headline rating: ${label}`,
  tier: 'tier',
  carrying: 'Carrying:',
  /** The badge on what the tutorial recommends. */
  recommended: '★ Recommended',
};

/** Save slots. `why` is what went wrong. */
export const saves = {
  /** "Day 12 · ◆ 340 · Ironclad, Wisp and 3 more" */
  details: (day: number, renown: number, roster: string[]) => {
    const who = roster.length > 3 ? `${roster.slice(0, 2).join(', ')} and ${roster.length - 2} more` : roster.join(', ');
    return [`Day ${day}`, `◆ ${renown}`, who].filter(Boolean).join(' · ');
  },
  savedAt: (when: string) => `Saved ${when}`,
  heading: 'Save or load',
  loadHeading: 'Load a game',
  loading: 'Loading…',
  none: 'No saved games yet.',
  /** What a new save is called unless you name it. */
  defaultName: (day: number) => `Day ${day}`,
  placeholder: 'Name this save',
  nameLabel: 'Name for the save',
  save: 'Save',
  saveHere: 'Save here',
  load: 'Load',
  delete: 'Delete',
  close: 'Close',
  newGame: 'New game…',
  saved: (name: string) => `Saved "${name}".`,
  loaded: (name: string) => `Loaded "${name}".`,
  unreadable: (name: string) => `"${name}" can't be read.`,
  loadAsk: (name: string) => `Load "${name}"?`,
  loadWarning: "It replaces the game you're playing: anything you haven't saved to a slot will be lost.",
  overwriteAsk: (name: string) => `Save over "${name}"?`,
  overwriteWarning: (day: number) => `The day ${day} game saved there will be lost.`,
  deleteAsk: (name: string) => `Delete "${name}"?`,
  deleteWarning: "There's no getting it back.",
  cantSave: (why: string) => `Couldn't save the game: ${why}`,
  cantLoad: (why: string) => `Couldn't load the game: ${why}`,
  cantDelete: (why: string) => `Couldn't delete it: ${why}`,
  cantList: (why: string) => `Couldn't read the saved games: ${why}`,
};
