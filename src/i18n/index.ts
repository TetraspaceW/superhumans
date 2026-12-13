// Every word the game shows a player is in the string catalogue, apart from the code, so that the game can be
// translated without touching it. Code reads it through `strings`: strings.hud.endTurn, strings.battle.crashes(vehicle,
// speed). Plain text is a string; anything with a name or a number in it is a function that puts the sentence
// together, plurals and all, so a translation can order its words its own way.
//
// English (en/) is the only language so far. Another would be a directory like en/ whose index is typed `Strings`,
// and would be picked here, once, at startup.
//
// What the game generates (names, power descriptions, the news) is written into the campaign as it happens, so a
// save keeps the language it was played in.
import { en } from './en';

export type Strings = typeof en;

export const strings: Strings = en;
