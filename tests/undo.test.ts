import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import {
  actionsFor, approachAndAct, board, createBattle, doAction, findStandable, getOut, moveUnit, restoreBattle, routeTo, snapshotBattle, unitById,
} from '../src/battle/rules';
import type { Battle, Unit } from '../src/battle/types';
import { buildingsInRect } from '../src/world/city';

let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '火', extra: Partial<Power> = {}): Power => ({
  id: `up${n++}`, cls, rating, element, desc: '', ...extra,
});
const H = (name: string, ...powers: Power[]): Hero => ({ id: `uh${n++}`, name, bio: '', powers });

const act = (b: Battle, u: Unit, kind: string) => {
  const a = actionsFor(b, u).find((x) => x.kind === kind);
  if (!a) throw new Error(`no ${kind} action`);
  return a;
};

describe('battle undo snapshots', () => {
  it('reverts multi-step movement and attacks within a turn and preserves deterministic RNG', () => {
    const b = createBattle({
      worldSeed: 1234, seed: 42, center: { x: 1_000, y: 500 },
      player: [{ hero: H('Striker', P('Striker', 4, '火'), P('Brute', 4, '山')) }],
      enemy: [{ hero: H('Target', P('Brute', 5, '山')) }],
    });
    const u0 = b.units[0];
    const v0 = b.units[1];
    const adj = findStandable(b, v0, u0.x + 2, u0.y, 4)!;
    v0.x = adj.x;
    v0.y = adj.y;

    const startSnap = snapshotBattle(b);
    const startPos = { x: u0.x, y: u0.y };
    const startMove = u0.moveLeft;
    const startLogLen = b.log.length;
    const startRng = b.rng.state();

    // Step 1: move adjacent to the enemy.
    const stepSpot = findStandable(b, u0, v0.x - 1, v0.y, 3, (x, y) => x !== u0.x || y !== u0.y)!;
    const route = routeTo(b, u0, stepSpot)!;
    moveUnit(b, u0, stepSpot, route);
    const afterMoveSnap = snapshotBattle(b);
    const movePos = { x: u0.x, y: u0.y };
    const moveLeftAfterStep = u0.moveLeft;

    // Step 2: attack.
    const melee = act(b, u0, 'melee');
    doAction(b, u0, melee, { unit: v0 });
    const firstAttackHp = v0.health;
    const firstAttackStatuses = v0.statuses.map((s) => ({ ...s }));
    const versionAfterAttack = b.version;

    // Undo Step 2 -> back to after-move state.
    restoreBattle(b, afterMoveSnap);
    expect(b.version).toBeGreaterThan(versionAfterAttack);
    const u1 = unitById(b, u0.id)!;
    const v1 = unitById(b, v0.id)!;
    expect(u1.x).toBe(movePos.x);
    expect(u1.y).toBe(movePos.y);
    expect(u1.moveLeft).toBe(moveLeftAfterStep);
    expect(u1.acted).toBe(false);
    expect(v1.health).toBe(1);
    expect(v1.statuses).toEqual([]);

    // Replaying the exact same attack produces the exact same RNG outcome.
    doAction(b, u1, act(b, u1, 'melee'), { unit: v1 });
    expect(v1.health).toBe(firstAttackHp);
    expect(v1.statuses).toEqual(firstAttackStatuses);

    // Undo back to start of turn.
    restoreBattle(b, startSnap);
    const u2 = unitById(b, u0.id)!;
    expect(u2.x).toBe(startPos.x);
    expect(u2.y).toBe(startPos.y);
    expect(u2.moveLeft).toBe(startMove);
    expect(u2.acted).toBe(false);
    expect(b.log.length).toBe(startLogLen);
    expect(b.rng.state()).toBe(startRng);
  });

  it('rolls back structural hits, craters, toppled buildings, and Shaker fields cleanly', () => {
    const b = createBattle({
      worldSeed: 1234, seed: 77, center: { x: 200, y: 200 },
      player: [{ hero: H('Quake', P('Shaker', 7, '火')) }],
      enemy: [{ hero: H('Foe', P('Brute', 4, '山')) }],
    });
    const u = b.units[0];
    const blds = buildingsInRect(0, 0, 2_000, 2_000, b.worldSeed);
    expect(blds.length).toBeGreaterThan(1);
    const targetBd = blds[0];
    const targetPt = { x: Math.floor((targetBd.x0 + targetBd.x1) / 2), y: Math.floor((targetBd.y0 + targetBd.y1) / 2) };
    const stand = findStandable(b, u, targetBd.x0 - 5, targetPt.y, 12)!;
    u.x = stand.x;
    u.y = stand.y;

    const snap = snapshotBattle(b);
    const revBefore = b.city.rev;
    expect(b.city.hits.length).toBe(0);
    expect(b.city.fields.length).toBe(0);
    expect(b.craters.length).toBe(0);

    const aoe = act(b, u, 'aoe');
    approachAndAct(b, u, aoe, targetPt);

    expect(b.city.hits.length).toBeGreaterThan(0);
    expect(b.city.fields.length).toBeGreaterThan(0);
    expect(b.city.ground.length).toBeGreaterThan(0);
    expect(b.city.damageOn(targetBd)).toBeGreaterThan(0);

    restoreBattle(b, snap);

    expect(b.city.rev).toBe(revBefore + 1);
    expect(b.city.hits.length).toBe(0);
    expect(b.city.fields.length).toBe(0);
    expect(b.city.ground.length).toBe(0);
    expect(b.craters.length).toBe(0);
    expect(b.toppled).toBe(0);
    expect(b.razed[0].length).toBe(0);
    expect(b.city.damageOn(targetBd)).toBe(0);
    expect(b.city.collapsed(targetBd)).toBe(false);

    // Follow-up hit at a different spot works without stale bucket or collapseCache entries.
    const otherBd = blds[blds.length - 1];
    b.city.addHit({ x: otherBd.x0, y: otherBd.y0, r: 2, square: false, dmg: 123 });
    expect(b.city.hits.length).toBe(1);
    expect(b.city.damageOn(otherBd)).toBe(123);
    if (otherBd.id !== targetBd.id) expect(b.city.damageOn(targetBd)).toBe(0);
  });

  it('rolls back summoned minions, nextId, vehicles, sightings, and scene alert state', () => {
    const b = createBattle({
      worldSeed: 1234, seed: 88, center: { x: 1_000, y: 500 },
      player: [{ hero: H('Caller', P('Master', 4, '雷'), P('Thinker', 4, '天')) }],
      enemy: [{ hero: H('Thug', P('Brute', 3, '山')) }],
      rides: [{ id: 'car1', model: 'car', name: 'Squad Car' }],
      scene: { indoors: false, label: 'the square', civilians: ['Bystander'], held: false, brief: 'Trouble.' },
    });
    const hero = b.units.find((u) => u.kind === 'hero' && u.team === 0)!;
    const car = b.units.find((u) => u.kind === 'vehicle')!;
    const foe = b.units.find((u) => u.team === 1)!;

    // Hero starts aboard the car.
    expect(hero.aboard).toBe(car.id);
    const snap0 = snapshotBattle(b);
    const count0 = b.units.length;
    const nextId0 = b.nextId;
    const alerted0 = b.scene!.alerted;

    // Step 1: get out of vehicle.
    getOut(b, hero);
    expect(hero.aboard).toBeUndefined();
    const snap1 = snapshotBattle(b);

    // Step 2: summon minions and alert the scene / analyze foe.
    doAction(b, hero, act(b, hero, 'summon'), {});
    b.scene!.alerted = true;
    b.located[0].set(foe.id, new Set([hero.id]));
    foe.analyzed = true;
    expect(b.units.length).toBeGreaterThan(count0);
    expect(b.nextId).toBeGreaterThan(nextId0);

    // Undo Step 2: minions removed, nextId and scene/located/analyzed restored, still out of car.
    restoreBattle(b, snap1);
    expect(b.units.length).toBe(count0);
    expect(b.nextId).toBe(nextId0);
    expect(b.scene!.alerted).toBe(alerted0);
    expect(b.located[0].size).toBe(0);
    expect(unitById(b, foe.id)!.analyzed).toBe(false);
    expect(unitById(b, hero.id)!.aboard).toBeUndefined();

    // Re-board and undo back to snap1, then snap0.
    const snapBeforeBoard = snapshotBattle(b);
    const hero1 = unitById(b, hero.id)!;
    const car1 = unitById(b, car.id)!;
    board(b, hero1, car1);
    expect(hero1.aboard).toBe(car1.id);

    restoreBattle(b, snapBeforeBoard);
    expect(unitById(b, hero.id)!.aboard).toBeUndefined();

    restoreBattle(b, snap0);
    expect(unitById(b, hero.id)!.aboard).toBe(car.id);
  });
});
