import { describe, expect, it } from 'vitest';
import { ELEMENTS, type Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { FIELD_OF, blockedAt, groundCost, inField, riftCracks, type Field, type FieldKind } from '../src/battle/fields';
import { findPath, flood, lineOfSight } from '../src/battle/nav';
import {
  actionsFor, beginTurn, canSee, createBattle, doAction, moveProfile, standError, targetError, visibleTo,
} from '../src/battle/rules';
import type { Battle, P, Unit } from '../src/battle/types';
import { emptyDamage, liveFields, recordDamage, repairCity } from '../src/campaign/damage';
import { buildingsInBlock, type Building } from '../src/world/city';

const SEED = 1234;
let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山', extra: Partial<Power> = {}): Power => ({ id: `p${n++}`, cls, rating, element, desc: '', ...extra });
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

function battle(me: Hero, foe: Hero): { b: Battle; u: Unit; v: Unit } {
  const b = createBattle({ worldSeed: SEED, seed: 5, center: { x: 3_000, y: 3_000 }, player: [{ hero: me }], enemy: [{ hero: foe }] });
  return { b, u: b.units[0], v: b.units[1] };
}

/** The corner of a square of open, dry ground `size` cells across, with nothing growing on it to hide behind. */
function openGround(b: Battle, size: number): P {
  // Downtown (a plaza, say), or failing that out in the country, inside a field's hedgerows.
  for (let i = 0; i < 800; i++) {
    const town = i < 400;
    const x = (town ? 1_000 : -26_000 + 10) + (i % 20) * 400;
    const y = (town ? -6_000 : -4_000 + 10) + Math.floor((i % 400) / 20) * 400;
    let ok = true;
    for (let dx = 0; dx < size && ok; dx++) {
      for (let dy = 0; dy < size && ok; dy++) {
        if (b.city.cell(x + dx, y + dy).kind !== 'open' || b.city.isWater(x + dx, y + dy) || b.city.cover(x + dx, y + dy)) ok = false;
      }
    }
    if (ok) return { x, y };
  }
  throw new Error('no open ground');
}

const field = (kind: FieldKind, x: number, y: number, r: number, extra: Partial<Field> = {}): Field => ({
  kind, element: (Object.keys(FIELD_OF) as Element[]).find((e) => FIELD_OF[e] === kind)!, x, y, r, rating: 6, seed: 77, ...extra,
});

const place = (u: Unit, p: P) => {
  u.x = p.x;
  u.y = p.y;
};

describe('Shakers change the ground', () => {
  it('every element leaves its own terrain inside the square it hit', () => {
    for (const el of ELEMENTS) {
      const { b, u, v } = battle(H('Quaker', P('Shaker', 6, el)), H('Target', P('Brute', 6)));
      const o = openGround(b, 120);
      place(u, o);
      place(v, { x: o.x + 400, y: o.y });
      const shake = actionsFor(b, u).find((a) => a.kind === 'aoe')!;
      const at = { x: o.x + 60, y: o.y + 60 };
      doAction(b, u, shake, at);
      const f = b.city.fields.at(-1)!;
      expect(f.kind).toBe(FIELD_OF[el]);
      expect(f.r).toBe(shake.radius);
      expect(inField(f, at.x, at.y)).toBe(true);
      for (let i = 0; i < 400; i++) {
        const x = at.x + Math.round((Math.random() - 0.5) * 3 * f.r);
        const y = at.y + Math.round((Math.random() - 0.5) * 3 * f.r);
        if (inField(f, x, y)) expect(Math.max(Math.abs(x - at.x), Math.abs(y - at.y))).toBeLessThanOrEqual(f.r);
      }
      expect(b.craters.some((c) => c.scorch)).toBe(false);
    }
  });

  it('floods slow walkers but not swimmers, and routes through them are still the cheapest', () => {
    const { b, u, v } = battle(H('Walker', P('Blaster', 4)), H('Swimmer', P('Blaster', 4, '水')));
    const o = openGround(b, 90);
    const c = { x: o.x + 45, y: o.y + 45 };
    b.city.addField(field('flood', c.x, c.y, 30));
    const from = { x: o.x + 2, y: c.y };
    const to = { x: c.x + 10, y: c.y };
    const walk = findPath(b.city, moveProfile(u), from, to, 500)!;
    const swim = findPath(b.city, moveProfile(v), from, to, 500)!;
    expect(swim.cost).toBe(to.x - from.x);
    expect(walk.cost).toBeGreaterThan(swim.cost * 1.8);
    expect(standError(b, u, c.x, c.y)).toBeNull();
    // The pathfinder's shortcut through slow ground must never miss a cheaper route.
    const reach = flood(b.city, moveProfile(u), from, 140);
    for (let i = 0; i < 60; i++) {
      const g = { x: o.x + ((i * 37) % 88) + 1, y: o.y + ((i * 53) % 88) + 1 };
      const exact = reach.cost[(g.y - reach.y0) * reach.size + (g.x - reach.x0)];
      const found = findPath(b.city, moveProfile(u), from, g, 140);
      if (exact < 0) expect(found).toBeNull();
      else expect(found?.cost).toBeCloseTo(exact, 9);
    }
  });

  it('crags block walking and sight, Movers fly over them, and whoever they rise under is thrown clear', () => {
    // Shake where the target stands until a crag comes up right under them.
    let thrown = 0;
    for (let seed = 1; seed <= 30 && !thrown; seed++) {
      const b = createBattle({
        worldSeed: SEED, seed, center: { x: 3_000, y: 3_000 },
        player: [{ hero: H('Mountain', P('Shaker', 4, '山')) }], enemy: [{ hero: H('Target', P('Brute', 6)) }],
      });
      const [u, v] = b.units;
      const o = openGround(b, 160);
      place(u, { x: o.x + 2, y: o.y + 2 });
      place(v, { x: o.x + 80, y: o.y + 80 });
      const ev = doAction(b, u, actionsFor(b, u).find((a) => a.kind === 'aoe')!, { x: v.x, y: v.y });
      if (ev.some((e) => e.t === 'status' && e.id === v.id && e.text === 'Thrown clear')) {
        thrown++;
        expect(ev.some((e) => e.t === 'knockback' && e.id === v.id)).toBe(true);
        expect(blockedAt(b.city.ground, v.x, v.y)).toBeNull();
      }
    }
    expect(thrown).toBe(1);

    const { b, u, v } = battle(H('Mountain', P('Shaker', 4, '山')), H('Flyer', P('Mover', 5), P('Blaster', 3)));
    const o = openGround(b, 160);
    place(u, { x: o.x + 2, y: o.y + 2 });
    place(v, { x: o.x + 150, y: o.y + 150 });
    doAction(b, u, actionsFor(b, u).find((a) => a.kind === 'aoe')!, { x: o.x + 80, y: o.y + 80 });
    const f = b.city.fields.at(-1)!;
    expect(f.kind).toBe('crags');
    const rocks: P[] = [];
    for (let x = f.x - f.r; x <= f.x + f.r; x++) for (let y = f.y - f.r; y <= f.y + f.r; y++) if (blockedAt([f], x, y)) rocks.push({ x, y });
    expect(rocks.length).toBeGreaterThan(100);
    const rock = rocks[0];
    expect(standError(b, u, rock.x, rock.y)).toBe('Rock');
    expect(standError(b, v, rock.x, rock.y)).toBe('Rock');
    // Sight across a crag is blocked; a walker goes round; a flyer goes over.
    const west = { x: f.x - f.r - 3, y: rock.y };
    const east = { x: f.x + f.r + 3, y: rock.y };
    expect(lineOfSight(b.city, west, east)).toBe(false);
    const walk = findPath(b.city, moveProfile(u), west, east, 2_000)!;
    expect(walk.path.length).toBeGreaterThan(2);
    const fly = findPath(b.city, moveProfile(v), west, east, 2_000)!;
    expect(fly.path.length).toBe(2);
  });

  it('a rift opens fissures nobody can walk across, but never walls anyone in', () => {
    const { b, u } = battle(H('Walker', P('Blaster', 4)), H('B', P('Blaster', 3)));
    const o = openGround(b, 140);
    const f = field('rift', o.x + 70, o.y + 70, 60, { seed: 4242 });
    b.city.addField(f);
    expect(riftCracks(f).cracks.length).toBeGreaterThanOrEqual(5);
    let fissures = 0;
    let ground = 0;
    const reach = flood(b.city, moveProfile(u), { x: o.x + 2, y: o.y + 2 }, 600);
    for (let x = f.x - f.r; x <= f.x + f.r; x++) {
      for (let y = f.y - f.r; y <= f.y + f.r; y++) {
        if (blockedAt([f], x, y)) {
          fissures++;
          expect(groundCost([f], x, y, false)).toBe(-1);
          expect(standError(b, u, x, y)).toBe('Fissure');
        } else {
          ground++;
          expect(groundCost([f], x, y, false)).toBeGreaterThanOrEqual(0);
          expect(reach.cost[(y - reach.y0) * reach.size + (x - reach.x0)]).toBeGreaterThanOrEqual(0);
        }
      }
    }
    expect(fissures).toBeGreaterThan(100);
    expect(ground).toBeGreaterThan(fissures);
  });

  it('marsh mist hides what is on the far side of it', () => {
    const { b, u, v } = battle(H('Watcher', P('Blaster', 6)), H('Lurker', P('Blaster', 6)));
    const o = openGround(b, 120);
    place(u, { x: o.x + 5, y: o.y + 60 });
    place(v, { x: o.x + 115, y: o.y + 60 });
    expect(canSee(b, u, v)).toBe(true);
    b.city.addField(field('marsh', o.x + 60, o.y + 60, 30));
    expect(canSee(b, u, v)).toBe(false);
    expect(lineOfSight(b.city, u, { x: o.x + 32, y: o.y + 60 })).toBe(true);
  });

  it("a gale blows shots off course, though you can still see through it", () => {
    const { b, u, v } = battle(H('Gunner', P('Blaster', 6)), H('Target', P('Brute', 4)));
    const o = openGround(b, 120);
    place(u, { x: o.x + 5, y: o.y + 60 });
    place(v, { x: o.x + 100, y: o.y + 60 });
    const blast = actionsFor(b, u).find((a) => a.kind === 'ranged')!;
    expect(targetError(b, u, blast, { unit: v })).toBeNull();
    b.city.addField(field('gale', o.x + 55, o.y + 60, 20, { until: 99 }));
    expect(canSee(b, u, v)).toBe(true);
    expect(targetError(b, u, blast, { unit: v })).toMatch(/gale/);
  });

  it('fire burns whoever starts their turn in it, then burns out and leaves scorched ground', () => {
    const { b, u, v } = battle(H('Pyre', P('Shaker', 4, '火')), H('Target', P('Brute', 8)));
    const o = openGround(b, 200);
    place(u, { x: o.x + 2, y: o.y + 2 });
    place(v, { x: o.x + 100, y: o.y + 100 });
    doAction(b, u, actionsFor(b, u).find((a) => a.kind === 'aoe')!, { x: v.x, y: v.y });
    const f = b.city.fields.at(-1)!;
    expect(f.kind).toBe('fire');
    const before = v.health;
    beginTurn(b, 1);
    expect(v.health).toBeLessThan(before);
    expect(b.log.some((l) => l.includes('caught in the fire'))).toBe(true);
    for (let i = 0; i < 10; i++) {
      beginTurn(b, 0);
      beginTurn(b, 1);
    }
    expect(f.ended).toBe(true);
    expect(b.city.ground).not.toContain(f);
    expect(b.log.some((l) => l.includes('burns itself out'))).toBe(true);
  });

  it('storms strike those out in the open; a building gives shelter', () => {
    const { b, u, v } = battle(H('Out', P('Blaster', 6)), H('In', P('Blaster', 6)));
    const { bd, my } = findBuilding(b);
    place(v, { x: bd.x0 + 4, y: my });
    place(u, { x: bd.x0 - 3, y: my });
    u.team = 1;
    b.city.addField(field('storm', bd.x0, my, 40, { until: 99 }));
    const hu = u.health;
    const hv = v.health;
    beginTurn(b, 1);
    expect(u.health).toBeLessThan(hu);
    expect(v.health).toBe(hv);
  });

  it('nobody can hide in a glare', () => {
    const { b, u, v } = battle(H('Seer', P('Blaster', 3)), H('Shade', P('Stranger', 8)));
    const o = openGround(b, 120);
    place(u, { x: o.x + 5, y: o.y + 5 });
    place(v, { x: o.x + 100, y: o.y + 100 });
    v.hidden = true;
    expect(visibleTo(b, 0, v)).toBe(false);
    b.city.addField(field('glare', v.x, v.y, 10, { until: 99 }));
    expect(visibleTo(b, 0, v)).toBe(true);
  });
});

function findBuilding(b: Battle): { bd: Building; my: number } {
  for (let bx = 5; bx < 60; bx++) {
    for (let by = 5; by < 60; by++) {
      for (const bd of buildingsInBlock(bx, by, SEED)) {
        if (bd.house || bd.x1 - bd.x0 < 20 || bd.y1 - bd.y0 < 20) continue;
        const my = Math.floor((bd.y0 + bd.y1) / 2);
        if (b.city.inside(bd.x0 + 4, my) && b.city.cell(bd.x0 - 3, my).kind === 'open' && !b.city.isWater(bd.x0 - 3, my)) {
          return { bd, my };
        }
      }
    }
  }
  throw new Error('no building');
}

describe('changed ground outlasts the fight', () => {
  it('lasting terrain stays in the city until cleared; weather goes, but fire leaves its scorch', () => {
    const d = emptyDamage();
    recordDamage(d, 10, [], [], [
      field('crags', 0, 0, 100), field('flood', 500, 0, 100), field('storm', 0, 500, 100, { until: 3 }), field('fire', 500, 500, 100, { until: 3 }),
    ]);
    expect(d.fields.map((f) => f.kind).sort()).toEqual(['crags', 'fire', 'flood']);
    expect(d.fields.find((f) => f.kind === 'fire')!.ended).toBe(true);
    const later = liveFields(d, 13);
    expect(later.map((f) => f.kind).sort()).toEqual(['crags', 'fire']);
    expect(later.find((f) => f.kind === 'crags')!.fade).toBeGreaterThan(0);
    repairCity(d, 40);
    expect(d.fields.length).toBe(0);
  });

  it('crags from an old fight are still in the way in the next one, thinning as they are cleared', () => {
    const d = emptyDamage();
    recordDamage(d, 0, [], [], [field('crags', 2_000, -4_000, 120, { seed: 9 })]);
    const count = (day: number) => {
      const b = createBattle({
        worldSeed: SEED, seed: 1, center: { x: 3_000, y: 3_000 }, player: [{ hero: H('A', P('Blaster', 3)) }], enemy: [{ hero: H('B', P('Blaster', 3)) }],
        scars: { hits: [], craters: [], fields: liveFields(d, day) },
      });
      const f = b.city.fields[0];
      let rocks = 0;
      for (let x = f.x - f.r; x <= f.x + f.r; x++) for (let y = f.y - f.r; y <= f.y + f.r; y++) if (blockedAt(b.city.ground, x, y)) rocks++;
      return rocks;
    };
    const fresh = count(0);
    expect(fresh).toBeGreaterThan(500);
    expect(count(10)).toBeLessThan(fresh);
  });
});
