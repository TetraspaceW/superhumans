import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { planFor } from '../src/battle/ai';
import {
  actionsFor, beginTurn, blips, blurOf, canSee, createBattle, doAction, findStandable, knowsCell, knowsRoom, layoutRange, moveUnit, pinpointRange,
  senses, standError, targetError, unknownRuns, updateSightings, visibleTo,
} from '../src/battle/rules';
import type { Battle, Unit } from '../src/battle/types';
import { Part, buildingsInBlock, onRing, partAt, planOf, roomAt, type Building } from '../src/world/city';

const SEED = 1234;
let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山'): Power => ({ id: `p${n++}`, cls, rating, element, desc: '' });
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/** A decent-sized office building with wide open ground on its west and east sides (street frontage) and multiple rooms. */
function findBuilding(b: Battle): Building {
  for (let bx = 5; bx < 60; bx++) {
    for (let by = 5; by < 60; by++) {
      for (const bd of buildingsInBlock(bx, by, SEED)) {
        if (bd.house || bd.x1 - bd.x0 < 20 || bd.y1 - bd.y0 < 20) continue;
        if (planOf(bd).rooms.length <= 2) continue;
        const my = Math.floor((bd.y0 + bd.y1) / 2);
        let clear = true;
        for (let y = bd.y0 + 1; y < bd.y1 - 1 && clear; y++) {
          for (let dx = 1; dx <= 7 && clear; dx++) {
            if (b.city.cell(bd.x0 - dx, y).kind !== 'open' || b.city.isWater(bd.x0 - dx, y)) clear = false;
          }
        }
        if (!clear) continue;
        if (b.city.cell(bd.x1 + 3, my).kind !== 'open' || b.city.isWater(bd.x1 + 3, my)) continue;
        // Has at least one row crossing 2+ rooms.
        let hasMulti = false;
        for (let y = bd.y0 + 1; y < bd.y1 - 1; y++) {
          const rs = new Set<number>();
          for (let x = bd.x0 + 1; x < bd.x1 - 3; x++) {
            const k = roomAt(bd, x, y);
            if (k >= 0) rs.add(k);
          }
          if (rs.size >= 2) { hasMulti = true; break; }
        }
        if (hasMulti) return bd;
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

describe('Seeing into rooms', () => {
  /** How many of `bd`'s rooms the player's side has seen into. */
  const seen = (b: Battle, bd: Building) => planOf(bd).rooms.filter((_, k) => knowsRoom(b, 0, bd, k)).length;

  it('walking in, you see the rooms you go through, and not the rest', () => {
    const { b, mine: [u], bd } = setup([H('Walker', P('Striker', 2))], [H('Hider', P('Striker', 2))]);
    expect(planOf(bd).rooms.length).toBeGreaterThan(2);
    // In through a front door from the street outside it.
    const door = bd.doors.find((d) => {
      const out = { x: d.x + (d.x === bd.x0 ? -1 : d.x === bd.x1 - 1 ? 1 : 0), y: d.y + (d.y === bd.y0 ? -1 : d.y === bd.y1 - 1 ? 1 : 0) };
      return b.city.cell(out.x, out.y).kind === 'open';
    })!;
    const step = { x: door.x === bd.x0 ? -1 : door.x === bd.x1 - 1 ? 1 : 0, y: door.y === bd.y0 ? -1 : door.y === bd.y1 - 1 ? 1 : 0 };
    place(u, door.x + step.x * 2, door.y + step.y * 2);
    updateSightings(b);
    expect(seen(b, bd)).toBe(0);
    const inside = { x: door.x - step.x * 2, y: door.y - step.y * 2 };
    moveUnit(b, u, inside);
    expect(knowsRoom(b, 0, bd, roomAt(bd, inside.x, inside.y))).toBe(true);
    expect(seen(b, bd)).toBeLessThan(planOf(bd).rooms.length);
    // The walls round the room are known, and so is the outside wall, but not what's in the rooms beyond.
    expect(knowsCell(b, 0, bd, door.x, door.y)).toBe(true);
    const unseen = planOf(bd).rooms.findIndex((_, k) => !knowsRoom(b, 0, bd, k));
    const r = planOf(bd).rooms[unseen];
    expect(knowsCell(b, 0, bd, r.x0, r.y0)).toBe(false);
  });

  it("a Mover sees the rooms it crosses inside the building it lands in, but not the ones it flies past", () => {
    const { b, mine: [u], bd, my } = setup([H('Flyer', P('Mover', 3))], [H('Hider', P('Striker', 2))]);
    // Across the building and out the other side: flying over it or through it, there's no telling which.
    const start = findStandable(b, u, bd.x0 - 4, my, 3)!;
    const beyond = findStandable(b, u, bd.x1 + 3, my, 6, (x) => x >= bd.x1)!;
    place(u, start.x, start.y);
    moveUnit(b, u, beyond);
    expect(seen(b, bd)).toBe(0);
    // Into it, from outside, along a row with rooms to cross: whatever way it came in, it's under the roof once inside.
    const rooms = (y: number) => new Set(Array.from({ length: bd.x1 - bd.x0 - 4 }, (_, i) => roomAt(bd, bd.x0 + 1 + i, y)).filter((k) => k >= 0));
    let row = bd.y0 + 1;
    while (rooms(row).size < 2 || b.city.cell(bd.x0 - 4, row).kind !== 'open') row++;
    place(u, bd.x0 - 4, row);
    u.moveLeft = 1_000;
    let land = { x: bd.x1 - 3, y: row };
    while (standError(b, u, land.x, row) || roomAt(bd, land.x, row) < 0) land = { x: land.x - 1, y: row };
    moveUnit(b, u, land);
    const crossed = new Set<number>();
    for (let x = bd.x0 + 1; x <= land.x; x++) if (roomAt(bd, x, row) >= 0) crossed.add(roomAt(bd, x, row));
    expect(crossed.size).toBeGreaterThan(1);
    for (const k of crossed) expect(knowsRoom(b, 0, bd, k)).toBe(true);
    expect(seen(b, bd)).toBe(crossed.size);
  });

  it('from a doorway you see into the rooms either side of it', () => {
    const { b, mine: [u], bd } = setup([H('Walker', P('Striker', 2))], [H('Hider', P('Striker', 2))]);
    let doorway: { x: number; y: number } | undefined;
    for (let y = bd.y0 + 1; y < bd.y1 - 1 && !doorway; y++) {
      for (let x = bd.x0 + 1; x < bd.x1 - 1 && !doorway; x++) if (partAt(bd, x, y) === Part.Door && !onRing(bd, x, y)) doorway = { x, y };
    }
    place(u, doorway!.x, doorway!.y);
    updateSightings(b);
    expect(seen(b, bd)).toBe(2);
  });

  it("the map hides just what you haven't seen, wherever in the city the building is", () => {
    const { b } = setup([H('Walker', P('Striker', 2))], [H('Hider', P('Striker', 2))]);
    // Either side of the origin: coordinates there are negative.
    for (const [sx, sy] of [[12, 12], [-12, -12]]) {
      let bd: Building | undefined;
      for (let r = 0; r < 10 && !bd; r++) {
        for (let dx = -r; dx <= r && !bd; dx++) {
          for (let dy = -r; dy <= r && !bd; dy++) {
            bd = buildingsInBlock(sx + dx, sy + dy, SEED).find((o) => planOf(o).rooms.length > 2);
          }
        }
      }
      if (!bd) throw new Error('no multi-room building found');
      b.rooms[0].set(bd.id, new Set([0]));
      let hidden = 0;
      for (let y = bd.y0; y < bd.y1; y++) for (let x = bd.x0; x < bd.x1; x++) if (!knowsCell(b, 0, bd, x, y)) hidden++;
      const runs = unknownRuns(b, 0, bd);
      let covered = 0;
      for (let i = 0; i < runs.length; i += 3) {
        covered += runs[i + 2] - runs[i];
        for (let x = runs[i]; x < runs[i + 2]; x++) expect(knowsCell(b, 0, bd, x, runs[i + 1])).toBe(false);
      }
      expect(hidden).toBeGreaterThan(0);
      expect(covered).toBe(hidden);
    }
  });

  it('you see into a room through a breach in its wall', () => {
    const { b, mine: [u], bd } = setup([H('Watcher', P('Striker', 2))], [H('Hider', P('Striker', 2))]);
    // A stretch of the west wall with a room's floor behind it and open ground in front.
    let y = bd.y0 + 1;
    while (partAt(bd, bd.x0, y) !== Part.Wall || roomAt(bd, bd.x0 + 1, y) < 0 || b.city.cell(bd.x0 - 6, y).kind !== 'open') y++;
    place(u, bd.x0 - 6, y);
    updateSightings(b);
    expect(seen(b, bd)).toBe(0);
    b.city.addHit({ x: bd.x0 + 0.5, y: y + 0.5, r: 0.4, square: true, dmg: bd.wallHp });
    expect(b.city.cell(bd.x0, y).kind).toBe('hole');
    updateSightings(b);
    expect(knowsRoom(b, 0, bd, roomAt(bd, bd.x0 + 1, y))).toBe(true);
    expect(seen(b, bd)).toBe(1);
  });
});
