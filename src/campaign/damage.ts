// Damage outlives the fight. Every structural hit and crater is kept with the
// day it happened, and the city works through the backlog: a hit's force fades
// linearly to nothing over its repair time. A kicked-in wall is patched in a
// couple of days while the heart of a flattened district stays rubble for
// weeks, and the edges of a blast zone (where the damage only just brought
// buildings down) are rebuilt first. Ground a Shaker changed stays changed
// until it's been cleared too: floods drain within a day or two, crags take as
// long to break up and cart off as the rubble around them.

import { FIELD_INFO, lasting, type Field } from '../battle/fields';
import { CityState, type StructHit } from '../battle/structures';
import type { Crater } from '../battle/types';
import type { Element } from '../core/elements';
import type { Rng } from '../core/rng';
import { craterRadius, damageFor } from '../core/scale';

export type Scar = Omit<StructHit, 'i'> & { day: number };
export type ScarCrater = Crater & { day: number };
export type ScarField = Omit<Field, 'until' | 'fade'> & { day: number };

export interface CityDamage {
  hits: Scar[];
  craters: ScarCrater[];
  fields: ScarField[];
}

/** Past this many scars the oldest (most repaired) are forgotten. */
const MAX_SCARS = 6_000;

/** Days to clear up after a hit of radius `r`: ~3 for a wall, ~10 for a city block, ~18 for a 10 km zone. */
export const repairDays = (r: number): number => 2 + 4 * Math.log10(1 + r);

/** How much of a scar is still unrepaired on day `now`, 1 → 0. */
const left = (r: number, day: number, now: number): number => 1 - (now - day) / repairDays(r);
const fieldLeft = (f: ScarField, now: number): number => 1 - (now - f.day) / (repairDays(f.r) * FIELD_INFO[f.kind].repair);

export const emptyDamage = (): CityDamage => ({ hits: [], craters: [], fields: [] });

/** Structural hits as they stand today, weakened by the repairs done so far. */
export function liveHits(d: CityDamage, now: number): StructHit[] {
  const out: StructHit[] = [];
  for (const s of d.hits) {
    const k = left(s.r, s.day, now);
    if (k > 0) out.push({ x: s.x, y: s.y, r: s.r, square: s.square, dmg: s.dmg * k });
  }
  return out;
}

export function liveCraters(d: CityDamage, now: number): Crater[] {
  const out: Crater[] = [];
  for (const c of d.craters) {
    const k = left(c.r, c.day, now);
    if (k > 0) out.push({ x: c.x, y: c.y, r: c.r, element: c.element, scorch: c.scorch, fade: 1 - k });
  }
  return out;
}

/** Ground changed by Shakers that hasn't been put right yet. */
export function liveFields(d: CityDamage, now: number): Field[] {
  const out: Field[] = [];
  for (const { day, ...f } of d.fields) {
    const k = fieldLeft({ ...f, day }, now);
    if (k > 0) out.push({ ...f, fade: 1 - k });
  }
  return out;
}

/** The city's buildings and ground as they stand today. */
export function cityToday(seed: number, d: CityDamage, now: number): CityState {
  const city = new CityState(seed);
  for (const h of liveHits(d, now)) city.addHit(h);
  for (const f of liveFields(d, now)) city.addField(f);
  return city;
}

export function recordDamage(d: CityDamage, day: number, hits: readonly StructHit[], craters: readonly Crater[], fields: readonly Field[] = []): void {
  for (const h of hits) d.hits.push({ x: h.x, y: h.y, r: h.r, square: h.square, dmg: h.dmg, day });
  for (const c of craters) d.craters.push({ x: c.x, y: c.y, r: c.r, element: c.element, scorch: c.scorch, day });
  // Weather is gone by the time anyone looks, except that a fire leaves scorched ground behind.
  for (const f of fields) {
    if (!lasting(f) && f.kind !== 'fire') continue;
    d.fields.push({ kind: f.kind, element: f.element, x: f.x, y: f.y, r: f.r, rating: f.rating, seed: f.seed, ended: lasting(f) ? undefined : true, day });
  }
  if (d.hits.length > MAX_SCARS) d.hits.splice(0, d.hits.length - MAX_SCARS);
  if (d.craters.length > MAX_SCARS) d.craters.splice(0, d.craters.length - MAX_SCARS);
  if (d.fields.length > MAX_SCARS) d.fields.splice(0, d.fields.length - MAX_SCARS);
}

/** Forget scars the city has finished repairing. */
export function repairCity(d: CityDamage, now: number): void {
  d.hits = d.hits.filter((s) => left(s.r, s.day, now) > 0);
  d.craters = d.craters.filter((c) => left(c.r, c.day, now) > 0);
  d.fields = d.fields.filter((f) => fieldLeft(f, now) > 0);
}

/** Days until the worst of these hits is cleared. */
export const repairEstimate = (hits: readonly StructHit[]): number =>
  Math.ceil(hits.reduce((m, h) => Math.max(m, repairDays(h.r)), 0));

/** A fight the player wasn't at: a scatter of impacts around (x, y) at roughly this rating. */
export function scuffle(d: CityDamage, day: number, rng: Rng, x: number, y: number, rating: number, element?: Element): void {
  const spread = 20 + 12 * rating * rating;
  const cr = craterRadius(rating);
  const hits: StructHit[] = [];
  const craters: Crater[] = [];
  for (let i = Math.max(2, rating - 2); i > 0; i--) {
    const px = x + (rng.next() - 0.5) * spread;
    const py = y + (rng.next() - 0.5) * spread;
    hits.push({ x: px, y: py, r: Math.max(1, cr), square: false, dmg: damageFor(rating) * 2 });
    if (cr > 0.25) craters.push({ x: px, y: py, r: cr, element });
  }
  recordDamage(d, day, hits, craters);
}
