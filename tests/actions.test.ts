import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import { GEAR, gearPower, type Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { damageFor, hpFor, moveRange } from '../src/core/scale';
import {
  actionsFor, approachAndAct, canBreakWalls, createBattle, detectRange, doAction, effectivePowers, endTurn, findStandable, hpOf,
  minionCap, moveProfile, targetError, trumpAffected, turretSpotError, turretSpotNear, unitStats,
} from '../src/battle/rules';
import { planFor } from '../src/battle/ai';
import type { Battle, Unit } from '../src/battle/types';

let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山', extra: Partial<Power> = {}): Power => ({
  id: `p${n++}`, cls, rating, element, desc: '', ...extra,
});
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/** A two-unit battle with the enemy standing right next to the player. */
function duel(me: Hero, foe: Hero): { b: Battle; u: Unit; v: Unit } {
  const b = createBattle({ worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 }, player: [{ hero: me }], enemy: [{ hero: foe }] });
  const [u, v] = b.units;
  const spot = findStandable(b, v, u.x + 1, u.y, 4)!;
  v.x = spot.x;
  v.y = spot.y;
  return { b, u, v };
}

const act = (b: Battle, u: Unit, kind: string) => {
  const a = actionsFor(b, u).find((x) => x.kind === kind);
  if (!a) throw new Error(`no ${kind} action`);
  return a;
};

describe('actions', () => {
  it('an unpowered badass is as tough as their Brute rating, but runs and uses the doors', () => {
    const agent: Hero = { ...H('Agent', P('Brute', 4, '風', { mundane: true }), P('Blaster', 3, '天', { mundane: true })), mook: true };
    const { u, v } = duel(agent, H('Wall', P('Brute', 4)));
    expect(unitStats(u).maxHp).toBe(hpFor(4));
    expect(unitStats(u).maxHp).toBe(unitStats(v).maxHp);
    expect(unitStats(u).move).toBe(moveRange(0));
    expect(unitStats(v).move).toBeGreaterThan(moveRange(0));
    expect(canBreakWalls(u)).toBe(false);
    expect(canBreakWalls(v)).toBe(true);
    const goon: Hero = { ...H('Goon', P('Blaster', 3, '火', { mundane: true })), mook: true };
    expect(unitStats(duel(goon, H('Wall', P('Brute', 4))).u).maxHp).toBe(hpFor(2));
  });

  it('equipment works for superhumans too: armour makes them tougher, but only real powers let them leap or smash walls', () => {
    const gear = (name: string) => gearPower(GEAR.find((g) => g.name === name)!, `${name}-${n++}`);
    const b = createBattle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: H('Bolt', P('Blaster', 4)) }, { hero: H('Plated', P('Blaster', 4)), kit: [gear('Body armour'), gear('Shock-rifle')] }],
      enemy: [{ hero: H('Wall', P('Brute', 4)) }],
    });
    const [bare, plated] = b.units;
    expect(unitStats(bare).maxHp).toBe(hpFor(2));
    expect(unitStats(plated).maxHp).toBe(hpFor(3));
    expect(unitStats(plated).move).toBe(unitStats(bare).move);
    expect(canBreakWalls(plated)).toBe(false);
    const labels = actionsFor(b, plated).map((a) => a.label);
    expect(labels).toContain('Shock-rifle 3');
    expect(labels).toContain('Smash 3');
  });

  it('suppress drags ratings and durability down', () => {
    const { b, u, v } = duel(H('Null', P('Trump', 9, '天', { variant: 'suppress' })), H('Wall', P('Brute', 8)));
    const before = unitStats(v).maxHp;
    doAction(b, u, act(b, u, 'suppress'), { unit: v });
    expect(effectivePowers(v)[0].rating).toBe(5);
    expect(unitStats(v).maxHp).toBeLessThan(before / 10);
  });

  it('equipment and mundanes are unaffected by suppress, empower, and mimic', () => {
    const gear = (name: string) => gearPower(GEAR.find((g) => g.name === name)!, `${name}-${n++}`);
    const agent: Hero = { ...H('Agent', P('Brute', 4, '風', { mundane: true }), P('Blaster', 3, '天', { mundane: true })), mook: true };
    const sup = H('Null', P('Trump', 9, '天', { variant: 'suppress' }));
    const emp = H('Boost', P('Trump', 8, '天', { variant: 'empower' }));
    const mim = H('Echo', P('Trump', 6, '水', { variant: 'mimic' }));

    // Unpowered humans cannot be targeted by suppress, empower, or mimic.
    const d1 = duel(sup, agent);
    expect(trumpAffected(d1.v)).toBe(false);
    expect(targetError(d1.b, d1.u, act(d1.b, d1.u, 'suppress'), { unit: d1.v })).toBe('Unaffected by Trump powers');

    const d2 = duel(mim, agent);
    expect(targetError(d2.b, d2.u, act(d2.b, d2.u, 'mimic'), { unit: d2.v })).toBe('Unaffected by Trump powers');

    const bAlly = createBattle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: emp }, { hero: agent }],
      enemy: [{ hero: H('Foe', P('Brute', 4)) }],
    });
    const [empU, allyAgent] = bAlly.units;
    allyAgent.x = empU.x + 1;
    allyAgent.y = empU.y;
    expect(targetError(bAlly, empU, act(bAlly, empU, 'empower'), { unit: allyAgent })).toBe('Unaffected by Trump powers');

    // Equipment on a superhuman is unaffected by suppress, empower, and mimic.
    const bEq = createBattle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: sup }, { hero: mim }, { hero: emp }],
      enemy: [{ hero: H('Armed', P('Blaster', 2, '火')), kit: [gear('Body armour'), gear('Shock-rifle')] }],
    });
    const [supU, mimU, , armed] = bEq.units;
    armed.x = supU.x + 1;
    armed.y = supU.y;
    mimU.x = supU.x;
    mimU.y = supU.y + 1;

    // Mimic skips stronger gear (rating 3) and copies the superhuman's actual power (Blaster 2).
    doAction(bEq, mimU, act(bEq, mimU, 'mimic'), { unit: armed });
    expect(mimU.mimic?.cls).toBe('Blaster');
    expect(mimU.mimic?.rating).toBe(2);
    expect(mimU.mimic?.gear).toBeUndefined();

    // Suppress knocks out the superhuman's Blaster 2 (drops to 0), but Body armour (3) and Shock-rifle (3) stay intact!
    doAction(bEq, supU, act(bEq, supU, 'suppress'), { unit: armed });
    const afterSup = effectivePowers(armed);
    expect(afterSup.map((p) => [p.gear, p.rating])).toEqual([['Body armour', 3], ['Shock-rifle', 3]]);
    expect(unitStats(armed).maxHp).toBe(hpFor(3));

    // Empower boosts a superhuman's real power without boosting their carried equipment.
    const bEmp = createBattle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: emp }, { hero: H('Equipped', P('Blaster', 4, '火')), kit: [gear('Body armour'), gear('Shock-rifle')] }],
      enemy: [{ hero: H('Foe', P('Brute', 4)) }],
    });
    const [eU, eqU] = bEmp.units;
    eqU.x = eU.x + 1;
    eqU.y = eU.y;
    doAction(bEmp, eU, act(bEmp, eU, 'empower'), { unit: eqU });
    const afterEmp = effectivePowers(eqU);
    expect(afterEmp.find((p) => !p.gear)?.rating).toBe(6);
    expect(afterEmp.filter((p) => p.gear).map((p) => [p.gear, p.rating])).toEqual([['Body armour', 3], ['Shock-rifle', 3]]);
  });

  it('gadgets are unaffected by suppress, empower, and mimic, but the Tinker power itself is not', () => {
    const rigger = H('Rigger', P('Tinker', 5, '山'));
    const gadget = () => P('Blaster', 7, '火', { builtBy: 'Rigger' });
    const sup = H('Null', P('Trump', 9, '天', { variant: 'suppress' }));
    const emp = H('Boost', P('Trump', 8, '天', { variant: 'empower' }));
    const mim = H('Echo', P('Trump', 9, '水', { variant: 'mimic' }));

    const b = createBattle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: sup }, { hero: mim }],
      enemy: [{ hero: rigger, kit: [gadget()] }],
    });
    const [supU, mimU, rig] = b.units;
    expect(trumpAffected(rig)).toBe(true);
    rig.x = supU.x + 1;
    rig.y = supU.y;
    mimU.x = supU.x;
    mimU.y = supU.y + 1;

    // Mimic skips the stronger Blaster 7 gadget and copies the Tinker 5.
    doAction(b, mimU, act(b, mimU, 'mimic'), { unit: rig });
    expect(mimU.mimic?.cls).toBe('Tinker');
    expect(mimU.mimic?.rating).toBe(5);

    // Suppress drags the Tinker power down, and the turrets it deploys with it, but the gadget keeps its rating.
    doAction(b, supU, act(b, supU, 'suppress'), { unit: rig });
    expect(effectivePowers(rig).map((p) => [p.cls, p.rating])).toEqual([['Tinker', 2], ['Blaster', 7]]);
    expect(act(b, rig, 'turret').rating).toBe(2);

    // Empower boosts an ally's Tinker power, but not the gadget they carry.
    const bEmp = createBattle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: emp }, { hero: rigger, kit: [gadget()] }],
      enemy: [{ hero: H('Foe', P('Brute', 4)) }],
    });
    const [empU, ally] = bEmp.units;
    ally.x = empU.x + 1;
    ally.y = empU.y;
    doAction(bEmp, empU, act(bEmp, empU, 'empower'), { unit: ally });
    expect(effectivePowers(ally).map((p) => [p.cls, p.rating])).toEqual([['Tinker', 7], ['Blaster', 7]]);
  });

  it('Trump powers cannot affect turrets, but can affect minions', () => {
    const sup = H('Null', P('Trump', 9, '天', { variant: 'suppress' }));

    const t = duel(sup, H('Gearwright', P('Tinker', 7, '山')));
    t.v.acted = false;
    const deploy = act(t.b, t.v, 'turret');
    doAction(t.b, t.v, deploy, turretSpotNear(t.b, t.v, deploy.power!, t.v.x, t.v.y, 1)!);
    const turret = t.b.units.find((x) => x.kind === 'turret')!;
    expect(trumpAffected(turret)).toBe(false);
    expect(targetError(t.b, t.u, act(t.b, t.u, 'suppress'), { unit: turret })).toBe('Unaffected by Trump powers');

    const m = duel(sup, H('Herder', P('Master', 7, '山', { sub: [P('Brute', 6)] })));
    m.v.acted = false;
    doAction(m.b, m.v, act(m.b, m.v, 'summon'), {});
    const minion = m.b.units.find((x) => x.kind === 'minion')!;
    expect(trumpAffected(minion)).toBe(true);
    doAction(m.b, m.u, act(m.b, m.u, 'suppress'), { unit: minion });
    expect(effectivePowers(minion)[0].rating).toBe(3);
  });

  it('suppressing a Master suppresses their minions, and any they call up while it lasts', () => {
    const sup = H('Null', P('Trump', 9, '天', { variant: 'suppress' }));
    const herder = () => H('Herder', P('Master', 7, '山', { sub: [P('Brute', 6)] }));

    const m = duel(sup, herder());
    m.v.acted = false;
    doAction(m.b, m.v, act(m.b, m.v, 'summon'), {});
    const minions = m.b.units.filter((x) => x.kind === 'minion');
    expect(minions.length).toBe(minionCap(7));
    doAction(m.b, m.u, act(m.b, m.u, 'suppress'), { unit: m.v });
    for (const x of minions) expect(effectivePowers(x)[0].rating).toBe(3);
    // It wears off them when it wears off their master.
    endTurn(m.b);
    for (const x of [m.v, ...minions]) expect(x.statuses.some((s) => s.kind === 'suppress')).toBe(true);
    endTurn(m.b);
    endTurn(m.b);
    for (const x of [m.v, ...minions]) expect(x.statuses.some((s) => s.kind === 'suppress')).toBe(false);
    for (const x of minions) expect(effectivePowers(x)[0].rating).toBe(6);

    // Suppressed first, the Master calls up fewer minions, and those suppressed too.
    const late = duel(sup, herder());
    doAction(late.b, late.u, act(late.b, late.u, 'suppress'), { unit: late.v });
    late.v.acted = false;
    doAction(late.b, late.v, act(late.b, late.v, 'summon'), {});
    const called = late.b.units.filter((x) => x.kind === 'minion');
    expect(called.length).toBe(minionCap(7 - 3));
    for (const x of called) expect(effectivePowers(x)[0].rating).toBe(3);
  });

  it('drones are equipment: a Master power launching flying machines that Trumps cannot touch', () => {
    const gear = (name: string) => gearPower(GEAR.find((g) => g.name === name)!, `${name}-${n++}`);
    const b = createBattle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: H('Pilot', P('Blaster', 4)), kit: [gear('Recon drone'), gear('Strike drone')] }],
      enemy: [{ hero: H('Null', P('Trump', 9, '天', { variant: 'suppress' })) }],
    });
    const [pilot, nul] = b.units;
    const launch = (label: string) => {
      const a = actionsFor(b, pilot).find((x) => x.label === label);
      if (!a) throw new Error(`no ${label}`);
      pilot.acted = false;
      doAction(b, pilot, a, {});
    };
    // Each kit keeps its own drones going: launching one doesn't use up the other.
    launch('Recon drone 2');
    launch('Strike drone 3');
    const recon = b.units.filter((x) => x.name === 'Recon drone');
    const strike = b.units.filter((x) => x.name === 'Strike drone');
    expect(recon.length).toBe(minionCap(2));
    expect(strike.length).toBe(minionCap(3));
    expect(actionsFor(b, pilot).some((a) => a.kind === 'summon')).toBe(false);
    for (const d of [...recon, ...strike]) {
      expect(d.kind).toBe('minion');
      expect(d.ownerId).toBe(pilot.id);
      expect(moveProfile(d).fly).toBe(true);
      expect(trumpAffected(d)).toBe(false);
    }
    // A recon drone is all rotors and camera, without so much as a fist; a strike drone dives in to hit.
    expect(unitStats(recon[0]).move).toBe(moveRange(2));
    expect(actionsFor(b, recon[0])).toEqual([]);
    expect(unitStats(strike[0]).move).toBe(moveRange(2));
    expect(actionsFor(b, strike[0]).map((a) => a.label)).toEqual(['Strike 2']);

    // Suppressing whoever flies them takes their own powers down, but not the drones or the kit that flies them.
    const spot = findStandable(b, nul, pilot.x + 1, pilot.y, 4)!;
    nul.x = spot.x;
    nul.y = spot.y;
    nul.acted = false;
    doAction(b, nul, act(b, nul, 'suppress'), { unit: pilot });
    expect(effectivePowers(pilot).map((p) => [p.cls, p.rating])).toEqual([['Blaster', 1], ['Master', 2], ['Master', 3]]);
    for (const d of [...recon, ...strike]) expect(d.statuses).toEqual([]);
  });

  it('vanish hides and shrinks detection', () => {
    const { b, u, v } = duel(H('Shade', P('Stranger', 6)), H('Watcher', P('Blaster', 5)));
    const open = detectRange(v, u);
    doAction(b, u, act(b, u, 'vanish'), {});
    expect(u.hidden).toBe(true);
    expect(detectRange(v, u)).toBeLessThan(open);
  });

  it('attacking from hiding reveals the attacker', () => {
    const { b, u, v } = duel(H('Shade', P('Stranger', 6), P('Striker', 4)), H('Watcher', P('Brute', 6)));
    u.hidden = true;
    doAction(b, u, act(b, u, 'melee'), { unit: v });
    expect(u.hidden).toBe(false);
  });

  it('analyze exposes the target and reveals its powers', () => {
    const { b, u, v } = duel(H('Seer', P('Thinker', 6)), H('Mystery', P('Blaster', 5), P('Mover', 3)));
    doAction(b, u, act(b, u, 'analyze'), { unit: v });
    expect(v.analyzed).toBe(true);
    expect(v.known.size).toBe(2);
    expect(v.statuses.some((s) => s.kind === 'exposed')).toBe(true);
  });

  it('summon fills the minion cap with template powers', () => {
    const master = P('Master', 7, '火', { sub: [P('Brute', 5, '火'), P('Striker', 4, '火')] });
    const { b, u } = duel(H('Lord', master), H('Target', P('Blaster', 3)));
    doAction(b, u, act(b, u, 'summon'), {});
    const minions = b.units.filter((m) => m.ownerId === u.id);
    expect(minions.length).toBe(minionCap(7));
    expect(minions[0].powers.map((p) => p.cls)).toEqual(['Brute', 'Striker']);
    expect(new Set(minions.map((m) => `${m.x},${m.y}`)).size).toBe(minions.length);
  });

  it('a Tinker walks over to the chosen spot and sets the turret down right there', () => {
    const { b, u } = duel(H('Smith', P('Tinker', 6, '火')), H('Target', P('Blaster', 3)));
    const a = act(b, u, 'turret');
    expect(a.target).toBe('point');
    const spot = findStandable(b, u, u.x - 6, u.y + 3, 3)!;
    approachAndAct(b, u, a, spot, true);
    const turret = b.units.find((m) => m.kind === 'turret' && m.ownerId === u.id)!;
    expect({ x: turret.x, y: turret.y }).toEqual(spot);
    expect(Math.max(Math.abs(u.x - spot.x), Math.abs(u.y - spot.y))).toBe(1);
    expect(u.acted).toBe(true);
  });

  it("won't walk over to put a turret where it can't go", () => {
    const { b, u, v } = duel(H('Smith', P('Tinker', 6, '火')), H('Target', P('Blaster', 3)));
    const a = act(b, u, 'turret');
    const from = { x: u.x, y: u.y, moveLeft: u.moveLeft };
    expect(() => approachAndAct(b, u, a, { x: v.x, y: v.y }, true)).toThrow('Occupied');
    expect(targetError(b, u, a, { x: u.x, y: u.y })).toBe('Occupied');
    expect({ x: u.x, y: u.y, moveLeft: u.moveLeft }).toEqual(from);
    expect(u.acted).toBe(false);
    expect(b.units.some((m) => m.kind === 'turret')).toBe(false);
  });

  it('only a water turret can stand on water', () => {
    const b = createBattle({
      worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 },
      player: [{ hero: H('Smith', P('Tinker', 6, '火')) }, { hero: H('Tide', P('Tinker', 6, '水')) }], enemy: [{ hero: H('Target', P('Blaster', 3)) }],
    });
    const [dry, wet] = b.units;
    let water: { x: number; y: number } | null = null;
    for (let x = -5_000; x <= 5_000 && !water; x += 40) {
      for (let y = -5_000; y <= 5_000 && !water; y += 40) {
        if (b.city.cell(x, y).kind === 'open' && b.city.isWater(x, y)) water = { x, y };
      }
    }
    expect(water).not.toBeNull();
    expect(turretSpotError(b, dry, act(b, dry, 'turret').power!, water!.x, water!.y)).toBe('Water');
    expect(turretSpotError(b, wet, act(b, wet, 'turret').power!, water!.x, water!.y)).toBeNull();
  });

  it('the AI sets its turret down beside it, toward the enemy', () => {
    const b = createBattle({ worldSeed: 1234, seed: 99, center: { x: 1_000, y: 500 }, player: [{ hero: H('Target', P('Brute', 9)) }], enemy: [{ hero: H('Smith', P('Tinker', 6, '火')) }] });
    const [v, u] = b.units;
    const spot = findStandable(b, v, u.x + 20, u.y, 4)!;
    v.x = spot.x;
    v.y = spot.y;
    b.lastSeen[1].set(v.id, { x: v.x, y: v.y, turn: b.turn });
    u.acted = false;
    const plan = planFor(b, u)!;
    expect(plan.action?.kind).toBe('turret');
    const at = plan.target as { x: number; y: number };
    expect(Math.max(Math.abs(at.x - u.x), Math.abs(at.y - u.y))).toBe(1);
    expect(at.x).toBe(u.x + 1);
  });

  it('breaker state appends its powers', () => {
    const breaker = P('Breaker', 6, '雷', { sub: [P('Brute', 7, '雷'), P('Mover', 6, '雷')] });
    const { b, u } = duel(H('Flux', breaker), H('Target', P('Blaster', 3)));
    const hp = hpOf(u);
    doAction(b, u, act(b, u, 'breaker'), {});
    expect(effectivePowers(u).map((p) => p.cls)).toEqual(['Breaker', 'Brute', 'Mover']);
    expect(hpOf(u)).toBeGreaterThan(hp);
  });

  it('mimic copies the strongest power in the trump’s element', () => {
    const { b, u, v } = duel(H('Echo', P('Trump', 6, '水', { variant: 'mimic' })), H('Big', P('Brute', 9, '山')));
    doAction(b, u, act(b, u, 'mimic'), { unit: v });
    expect(u.mimic?.cls).toBe('Brute');
    expect(u.mimic?.rating).toBe(6);
    expect(u.mimic?.element).toBe('水');
  });

  it('mimicking a stronger Breaker weakens its breaker state too', () => {
    const breaker = P('Breaker', 5, '雷', { sub: [P('Brute', 6, '雷'), P('Mover', 3, '雷')] });
    const { b, u, v } = duel(H('Echo', P('Trump', 4, '水', { variant: 'mimic' })), H('Flux', breaker));
    doAction(b, u, act(b, u, 'mimic'), { unit: v });
    expect(u.mimic?.rating).toBe(4);
    expect(u.mimic?.sub?.map((s) => s.rating)).toEqual([5, 2]);
    expect(breaker.sub?.map((s) => s.rating)).toEqual([6, 3]);
  });

  it('a Mover 10 + Brute 10 crosses tens of kilometres and leaves a big crater', () => {
    const me = H('Thunderclap', P('Mover', 10, '雷'), P('Brute', 10, '山'));
    const foe = H('Monolith', P('Brute', 9, '地'));
    const b = createBattle({ worldSeed: 1234, seed: 5, center: { x: 0, y: 0 }, player: [{ hero: me }], enemy: [{ hero: foe }] });
    const [u, v] = b.units;
    expect(Math.max(Math.abs(u.x - v.x), Math.abs(u.y - v.y))).toBeGreaterThan(10_000);
    approachAndAct(b, u, act(b, u, 'melee'), { unit: v });
    expect(Math.max(Math.abs(u.x - v.x), Math.abs(u.y - v.y))).toBeLessThanOrEqual(1);
    expect(Math.max(...b.craters.map((c) => c.r))).toBeGreaterThan(300);
  });

  it('a water hit drains 30% of the damage, but never more than the target had left to lose', () => {
    const { b, u, v } = duel(H('Tide', P('Striker', 8, '水')), H('Mook', P('Brute', 3)));
    // Make sure it always drains.
    const a = { ...act(b, u, 'melee'), proc: 1 };
    const hit = () => {
      for (let i = 0; i < 50; i++) {
        u.acted = false;
        u.health = 0.1;
        const ev = doAction(b, u, a, { unit: v });
        const dmg = ev.find((e) => e.t === 'damage' && e.id === v.id && !e.dodged);
        const heal = ev.find((e) => e.t === 'heal' && e.id === u.id);
        if (dmg?.t === 'damage' && heal?.t === 'heal') return { dmg: dmg.amount, heal: heal.amount };
      }
      throw new Error('never landed a hit');
    };
    // Plenty of them left: 30% of the hit.
    v.health = 1e6;
    const full = hit();
    expect(full.heal).toBeCloseTo(full.dmg * 0.3);
    // A sliver left: the hit is mostly overkill, and only what it took out of them comes back.
    const left = 2 / unitStats(v).maxHp;
    v.health = left;
    const over = hit();
    expect(over.dmg * 0.3).toBeGreaterThan(2);
    expect(v.down).toBe(true);
    expect(over.heal).toBeCloseTo(2);
  });

  it('wind hits knock the target away', () => {
    const { b, u, v } = duel(H('Gale', P('Striker', 7, '風')), H('Wall', P('Brute', 9)));
    const from = { x: v.x, y: v.y };
    doAction(b, u, act(b, u, 'melee'), { unit: v });
    if (!v.down) expect(Math.max(Math.abs(v.x - from.x), Math.abs(v.y - from.y))).toBeGreaterThan(100);
  });

  it('a Breaker in breaker state stands firm against a wind hit', () => {
    const breaker = P('Breaker', 6, '雷', { sub: [P('Brute', 7, '雷')] });
    const { b, u, v } = duel(H('Gale', P('Striker', 5, '風')), H('Flux', breaker, P('Brute', 6)));
    v.breaker = true;
    const from = { x: v.x, y: v.y };
    const ev = doAction(b, u, act(b, u, 'melee'), { unit: v });
    expect(ev.some((e) => e.t === 'knockback')).toBe(false);
    expect(ev.some((e) => e.t === 'status' && e.id === v.id && e.text === 'Stands firm')).toBe(true);
    expect({ x: v.x, y: v.y }).toEqual(from);
    // Out of it, they go flying like anyone else.
    v.breaker = false;
    u.acted = false;
    doAction(b, u, act(b, u, 'melee'), { unit: v });
    expect(Math.max(Math.abs(v.x - from.x), Math.abs(v.y - from.y))).toBeGreaterThan(20);
  });

  it('a wind hit that throws someone into a wall hurts them, and crashing on through it hurts too', () => {
    /** Knock `foe` into the side of the nearest building whose walls have at most `hp` HP, from the street outside. */
    const intoWall = (gale: Hero, foe: Hero, hp: number) => {
      const { b, u, v } = duel(gale, foe);
      let wall: { x: number; y: number; hp: number } | null = null;
      for (let x = 900; x < 1_300 && !wall; x++) {
        for (let y = 300; y < 700 && !wall; y++) {
          const c = b.city.cell(x, y);
          if (c.kind !== 'wall' || c.building!.wallHp > hp) continue;
          if ([1, 2, 3].every((d) => b.city.cell(x - d, y).kind === 'open' && !b.city.isWater(x - d, y))) wall = { x, y, hp: c.building!.wallHp };
        }
      }
      Object.assign(v, { x: wall!.x - 1, y: wall!.y });
      Object.assign(u, { x: wall!.x - 2, y: wall!.y });
      const ev = doAction(b, u, act(b, u, 'melee'), { unit: v });
      const flung = ev.findIndex((e) => e.t === 'knockback');
      expect(flung).toBeGreaterThan(0);
      const hurt = ev.slice(flung).filter((e) => e.t === 'damage' && e.id === v.id);
      const status = ev.find((e) => e.t === 'status' && e.id === v.id && e.text !== 'Stands firm');
      return { v, wall: wall!, hurt: hurt.reduce((s, e) => s + (e.t === 'damage' ? e.amount : 0), 0), text: status?.t === 'status' ? status.text : '' };
    };
    // A shotgun blast can't break a wall: they slam into it and stop, hurt by half the blow behind them.
    const slam = intoWall(H('Gale', P('Striker', 3, '風')), H('Wall', P('Brute', 6)), Infinity);
    expect(slam.text).toBe('Slammed into a wall');
    expect({ x: slam.v.x, y: slam.v.y }).toEqual({ x: slam.wall.x - 1, y: slam.wall.y });
    expect(slam.hurt).toBeGreaterThan(0.45 * damageFor(3));
    expect(slam.hurt).toBeLessThanOrEqual(0.5 * damageFor(3));
    // A Striker 7 sends even a Brute 9 crashing through it, and every wall it goes through takes it out of them.
    const smash = intoWall(H('Gale', P('Striker', 7, '風')), H('Wall', P('Brute', 9)), 1_000);
    expect(smash.text).toMatch(/through \d+ walls?/);
    expect(smash.v.x).toBeGreaterThan(smash.wall.x);
    expect(smash.hurt).toBeGreaterThanOrEqual(0.5 * smash.wall.hp);
    // Never more than half the blow, however many walls there are.
    expect(smash.hurt).toBeLessThanOrEqual(0.5 * damageFor(7) + 1e-6);
  });
});
