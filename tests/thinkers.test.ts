import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { planFor } from '../src/battle/ai';
import {
  actionsFor, beginTurn, blips, blurOf, canSee, createBattle, doAction, layoutRange, pinpointRange, senses, targetError, updateSightings,
  visibleTo,
} from '../src/battle/rules';
import type { Battle, Unit } from '../src/battle/types';
import { buildingsInBlock, type Building } from '../src/world/city';

const SEED = 1234;
let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山'): Power => ({ id: `p${n++}`, cls, rating, element, desc: '' });
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/** A decent-sized office building with open ground on its west side. */
function findBuilding(b: Battle): Building {
  for (let bx = 5; bx < 60; bx++) {
    for (let by = 5; by < 60; by++) {
      for (const bd of buildingsInBlock(bx, by, SEED)) {
        if (bd.house || bd.x1 - bd.x0 < 20 || bd.y1 - bd.y0 < 20) continue;
        if (b.city.cell(bd.x0 - 2, Math.floor((bd.y0 + bd.y1) / 2)).kind === 'open') return bd;
      }
    }
  }
  throw new Error('no building found');
}

/** `player` against `enemy`, with the first of the enemy hiding a few metres inside a building. */
function setup(player: Hero[], enemy: Hero[]): { b: Battle; mine: Unit[]; theirs: Unit[]; bd: Building; my: number } {
  const b = createBattle({ worldSeed: SEED, seed: 7, center: { x: 3_000, y: 3_000 }, player: player.map((hero) => ({ hero })), enemy: enemy.map((hero) => ({ hero })) });
  const bd = findBuilding(b);
  const my = Math.floor((bd.y0 + bd.y1) / 2);
  const mine = b.units.filter((u) => u.team === 0);
  const theirs = b.units.filter((u) => u.team === 1);
  place(theirs[0], bd.x0 + 4, my);
  return { b, mine, theirs, bd, my };
}

const place = (u: Unit, x: number, y: number) => {
  u.x = x;
  u.y = y;
};

const analyze = (b: Battle, u: Unit) => actionsFor(b, u).find((a) => a.kind === 'analyze')!;

describe('Thinkers', () => {
  it('pinpoint people through walls close by, and only sense roughly where they are further off', () => {
    const { b, mine: [u], theirs: [v], bd, my } = setup([H('Seer', P('Thinker', 2))], [H('Hider', P('Striker', 2))]);
    const pin = pinpointRange(b, u, v);
    expect(pin).toBeGreaterThan(40);
    place(u, bd.x0 - Math.floor(pin) + 6, my);
    expect(canSee(b, u, v)).toBe(true);
    expect(blips(b, 0)).toEqual([]);

    place(u, bd.x0 - 150, my);
    expect(150).toBeGreaterThan(pin);
    expect(canSee(b, u, v)).toBe(false);
    expect(senses(b, u, v)).toBe(true);
    const [s, ...rest] = blips(b, 0);
    expect(rest).toEqual([]);
    expect(s.ids).toEqual([v.id]);
    expect(s.people).toBe(1);
    expect(s.size).toBe(blurOf(u));
    expect(v.x >= s.x && v.x < s.x + s.size && v.y >= s.y && v.y < s.y + s.size).toBe(true);

    // Without a Thinker, nobody senses anything.
    u.powers = [P('Striker', 2)];
    expect(blips(b, 0)).toEqual([]);
  });

  it('Analyze a sensed square and everyone in it is pinned down, until they next move', () => {
    const { b, mine: [u], theirs: [v], bd, my } = setup([H('Seer', P('Thinker', 2))], [H('Hider', P('Striker', 2))]);
    place(u, bd.x0 - 150, my);
    const s = blips(b, 0)[0];
    const a = analyze(b, u);
    expect(targetError(b, u, a, { x: s.x + s.size / 2, y: s.y + s.size / 2 })).toBeNull();
    doAction(b, u, a, { x: s.x + Math.floor(s.size / 2), y: s.y + Math.floor(s.size / 2) });
    expect(visibleTo(b, 0, v)).toBe(true);
    expect(b.lastSeen[0].get(v.id)).toMatchObject({ x: v.x, y: v.y });
    expect(b.log.at(-1)).toMatch(/Seer analyzes the area: finds 1 person/);
    expect(blips(b, 0)).toEqual([]);
    // Pinned down isn't analyzed: their powers are still a mystery.
    expect(v.analyzed).toBe(false);
    beginTurn(b, 1);
    expect(visibleTo(b, 0, v)).toBe(false);
  });

  it("can't Analyze further off than they could see", () => {
    const { b, mine: [u] } = setup([H('Seer', P('Thinker', 2))], [H('Hider', P('Striker', 2))]);
    const a = analyze(b, u);
    expect(targetError(b, u, a, { x: u.x + a.range, y: u.y })).toBeNull();
    expect(targetError(b, u, a, { x: u.x + a.range + 1, y: u.y })).toBe('Out of range');
  });

  it('know the floor plans close round them, and Analyze maps them from further off', () => {
    const { b, mine: [u], theirs: [v], bd, my } = setup([H('Seer', P('Thinker', 2))], [H('Hider', P('Striker', 2))]);
    expect(layoutRange(u)).toBeLessThan(pinpointRange(b, u, v));
    place(u, bd.x0 - 150, my);
    b.mapped[0].clear();
    updateSightings(b);
    expect(b.mapped[0].has(bd.id)).toBe(false);
    place(u, bd.x0 - Math.floor(layoutRange(u)) + 2, my);
    updateSightings(b);
    expect(b.mapped[0].has(bd.id)).toBe(true);
    // Nobody else on the side maps anything by being there.
    expect(b.mapped[1].has(bd.id)).toBe(false);

    place(u, bd.x0 - 150, my);
    b.mapped[0].clear();
    updateSightings(b);
    doAction(b, u, analyze(b, u), { x: v.x, y: v.y });
    expect(b.mapped[0].has(bd.id)).toBe(true);

    // Further off than that, it still maps the building it finds someone in.
    b.mapped[0].clear();
    u.acted = false;
    beginTurn(b, 1);
    const at = { x: v.x - Math.floor(pinpointRange(b, u, v)) + 2, y: v.y };
    expect(bd.x0 - at.x).toBeGreaterThan(layoutRange(u));
    doAction(b, u, analyze(b, u), at);
    expect(visibleTo(b, 0, v)).toBe(true);
    expect(b.mapped[0].has(bd.id)).toBe(true);
  });

  it('the AI analyzes a square it senses foes in when someone else could then hit them', () => {
    const { b, theirs: [hider], mine: [seer, gunner], bd, my } = setup(
      [H('Seer', P('Thinker', 2)), H('Gunner', P('Blaster', 4))],
      [H('Hider', P('Striker', 2))],
    );
    place(seer, bd.x0 - 150, my - 2);
    place(gunner, bd.x0 - 150, my + 2);
    expect(visibleTo(b, 0, hider)).toBe(false);
    const plan = planFor(b, seer)!;
    expect(plan.action?.kind).toBe('analyze');
    expect(plan.target?.unit).toBeUndefined();
    doAction(b, seer, plan.action!, plan.target!);
    expect(visibleTo(b, 0, hider)).toBe(true);
  });
});
