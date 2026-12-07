import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import { GEAR, gearPower, type Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { hpFor, moveRange } from '../src/core/scale';
import { Battle, minionCap } from '../src/battle/battle';
import type { Unit } from '../src/battle/unit';

let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山', extra: Partial<Power> = {}): Power => ({
  id: `p${n++}`, cls, rating, element, desc: '', ...extra,
});
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/** A two-unit battle with the enemy standing right next to the player. */
function duel(me: Hero, foe: Hero): { b: Battle; u: Unit; v: Unit } {
  const b = new Battle({ worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 }, player: [{ hero: me }], enemy: [{ hero: foe }] });
  const [u, v] = b.units;
  const spot = b.findStandable(v, u.x + 1, u.y, 4)!;
  v.x = spot.x;
  v.y = spot.y;
  return { b, u, v };
}

const act = (b: Battle, u: Unit, kind: string) => {
  const a = b.actionsFor(u).find((x) => x.kind === kind);
  if (!a) throw new Error(`no ${kind} action`);
  return a;
};

describe('actions', () => {
  it('an unpowered badass is as tough as their Brute rating, but runs and uses the doors', () => {
    const agent: Hero = { ...H('Agent', P('Brute', 4, '風', { mundane: true }), P('Blaster', 3, '天', { mundane: true })), mook: true };
    const { u, v } = duel(agent, H('Wall', P('Brute', 4)));
    expect(u.stats.maxHp).toBe(hpFor(4));
    expect(u.stats.maxHp).toBe(v.stats.maxHp);
    expect(u.stats.move).toBe(moveRange(0));
    expect(v.stats.move).toBeGreaterThan(moveRange(0));
    expect(u.canBreakWalls).toBe(false);
    expect(v.canBreakWalls).toBe(true);
    const goon: Hero = { ...H('Goon', P('Blaster', 3, '火', { mundane: true })), mook: true };
    expect(duel(goon, H('Wall', P('Brute', 4))).u.stats.maxHp).toBe(hpFor(2));
  });

  it('equipment works for capes too: armour makes them tougher, but only real powers let them leap or smash walls', () => {
    const gear = (name: string) => gearPower(GEAR.find((g) => g.name === name)!, `${name}-${n++}`);
    const b = new Battle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: H('Bolt', P('Blaster', 4)) }, { hero: H('Plated', P('Blaster', 4)), kit: [gear('Body armour'), gear('Shock-rifle')] }],
      enemy: [{ hero: H('Wall', P('Brute', 4)) }],
    });
    const [bare, plated] = b.units;
    expect(bare.stats.maxHp).toBe(hpFor(2));
    expect(plated.stats.maxHp).toBe(hpFor(3));
    expect(plated.stats.move).toBe(bare.stats.move);
    expect(plated.canBreakWalls).toBe(false);
    const labels = b.actionsFor(plated).map((a) => a.label);
    expect(labels).toContain('Shock-rifle 3');
    expect(labels).toContain('Smash 3');
  });

  it('suppress drags ratings and durability down', () => {
    const { b, u, v } = duel(H('Null', P('Trump', 9, '天', { variant: 'suppress' })), H('Wall', P('Brute', 8)));
    const before = v.stats.maxHp;
    b.doAction(u, act(b, u, 'suppress'), { unit: v });
    expect(v.effectivePowers[0].rating).toBe(5);
    expect(v.stats.maxHp).toBeLessThan(before / 10);
  });

  it('vanish hides and shrinks detection', () => {
    const { b, u, v } = duel(H('Shade', P('Stranger', 6)), H('Watcher', P('Blaster', 5)));
    const open = v.detectRange(u);
    b.doAction(u, act(b, u, 'vanish'), {});
    expect(u.hidden).toBe(true);
    expect(v.detectRange(u)).toBeLessThan(open);
  });

  it('attacking from hiding reveals the attacker', () => {
    const { b, u, v } = duel(H('Shade', P('Stranger', 6), P('Striker', 4)), H('Watcher', P('Brute', 6)));
    u.hidden = true;
    b.doAction(u, act(b, u, 'melee'), { unit: v });
    expect(u.hidden).toBe(false);
  });

  it('analyze exposes the target and reveals its powers', () => {
    const { b, u, v } = duel(H('Seer', P('Thinker', 6)), H('Mystery', P('Blaster', 5), P('Mover', 3)));
    b.doAction(u, act(b, u, 'analyze'), { unit: v });
    expect(v.analyzed).toBe(true);
    expect(v.known.size).toBe(2);
    expect(v.statuses.some((s) => s.kind === 'exposed')).toBe(true);
  });

  it('summon fills the minion cap with template powers', () => {
    const master = P('Master', 7, '火', { sub: [P('Brute', 5, '火'), P('Striker', 4, '火')] });
    const { b, u } = duel(H('Lord', master), H('Target', P('Blaster', 3)));
    b.doAction(u, act(b, u, 'summon'), {});
    const minions = b.units.filter((m) => m.ownerId === u.id);
    expect(minions.length).toBe(minionCap(7));
    expect(minions[0].powers.map((p) => p.cls)).toEqual(['Brute', 'Striker']);
    expect(new Set(minions.map((m) => `${m.x},${m.y}`)).size).toBe(minions.length);
  });

  it('breaker state appends its powers', () => {
    const breaker = P('Breaker', 6, '雷', { sub: [P('Brute', 7, '雷'), P('Mover', 6, '雷')] });
    const { b, u } = duel(H('Flux', breaker), H('Target', P('Blaster', 3)));
    const hp = u.hp;
    b.doAction(u, act(b, u, 'breaker'), {});
    expect(u.effectivePowers.map((p) => p.cls)).toEqual(['Breaker', 'Brute', 'Mover']);
    expect(u.hp).toBeGreaterThan(hp);
  });

  it('mimic copies the strongest power in the trump’s element', () => {
    const { b, u, v } = duel(H('Echo', P('Trump', 6, '水', { variant: 'mimic' })), H('Big', P('Brute', 9, '山')));
    b.doAction(u, act(b, u, 'mimic'), { unit: v });
    expect(u.mimic?.cls).toBe('Brute');
    expect(u.mimic?.rating).toBe(6);
    expect(u.mimic?.element).toBe('水');
  });

  it('mimicking a stronger Breaker weakens its breaker state too', () => {
    const breaker = P('Breaker', 5, '雷', { sub: [P('Brute', 6, '雷'), P('Mover', 3, '雷')] });
    const { b, u, v } = duel(H('Echo', P('Trump', 4, '水', { variant: 'mimic' })), H('Flux', breaker));
    b.doAction(u, act(b, u, 'mimic'), { unit: v });
    expect(u.mimic?.rating).toBe(4);
    expect(u.mimic?.sub?.map((s) => s.rating)).toEqual([5, 2]);
    expect(breaker.sub?.map((s) => s.rating)).toEqual([6, 3]);
  });

  it('a Mover 10 + Brute 10 crosses tens of kilometres and leaves a big crater', () => {
    const me = H('Thunderclap', P('Mover', 10, '雷'), P('Brute', 10, '山'));
    const foe = H('Monolith', P('Brute', 9, '地'));
    const b = new Battle({ worldSeed: 1234, seed: 5, center: { x: 0, y: 0 }, player: [{ hero: me }], enemy: [{ hero: foe }] });
    const [u, v] = b.units;
    expect(Math.max(Math.abs(u.x - v.x), Math.abs(u.y - v.y))).toBeGreaterThan(10_000);
    b.approachAndAct(u, act(b, u, 'melee'), { unit: v });
    expect(Math.max(Math.abs(u.x - v.x), Math.abs(u.y - v.y))).toBeLessThanOrEqual(1);
    expect(Math.max(...b.craters.map((c) => c.r))).toBeGreaterThan(300);
  });

  it('wind hits knock the target away', () => {
    const { b, u, v } = duel(H('Gale', P('Striker', 7, '風')), H('Wall', P('Brute', 9)));
    const from = { x: v.x, y: v.y };
    b.doAction(u, act(b, u, 'melee'), { unit: v });
    if (!v.down) expect(Math.max(Math.abs(v.x - from.x), Math.abs(v.y - from.y))).toBeGreaterThan(100);
  });
});
