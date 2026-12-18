import { describe, expect, it } from 'vitest';
import {
  BLIND_MISS, MAX_DODGE, SHOUT_RANGE, actionsFor, awarenessOf, createBattle, doAction, targetError,
} from '../src/battle/rules';
import type { BattleEvent, Unit } from '../src/battle/types';
import { GEAR, gearKind, gearPower, type Hero } from '../src/core/generate';
import type { Element } from '../src/core/elements';
import type { Power, PowerClass } from '../src/core/powers';
import { COVER_SOAK, Cover, DOOR_HP, DOOR_SOAK, PARTITION_HP, PARTITION_SOAK, buildingsInBlock } from '../src/world/city';

const SEED = 12345;
let pid = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山', extra: Partial<Power> = {}): Power => ({
  id: `aw${++pid}`, cls, rating, element, desc: `${cls} ${rating}`, ...extra,
});
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h-${name}-${++pid}`, name, bio: '', powers });

/** Find a standing building with at least 30 m of clear ground west and east of it and an open inner room at x0+8..x0+10. */
function findBuilding(city: ReturnType<typeof createBattle>['city']) {
  for (let bx = 0; bx < 16; bx++) {
    for (let by = 0; by < 16; by++) {
      for (const bd of buildingsInBlock(bx, by, city.seed)) {
        const y = Math.floor((bd.y0 + bd.y1) / 2);
        let ok = bd.x1 - bd.x0 >= 14;
        for (let d = 1; d <= 30 && ok; d++) {
          if (city.blocksSight(bd.x0 - d, y) || city.blocksSight(bd.x1 - 1 + d, y)) ok = false;
        }
        for (let d = 7; d <= 11 && ok; d++) {
          if (city.blocksSight(bd.x0 + d, y)) ok = false;
        }
        if (ok) return { bd, y };
      }
    }
  }
  throw new Error('no suitable building found');
}

const place = (u: Unit, x: number, y: number) => {
  u.x = x;
  u.y = y;
};

describe('inner wall cover and non-Heaven firearms', () => {
  it('gives partition walls normal cover soak (matching a fence) while keeping more HP than doors', () => {
    expect(PARTITION_SOAK).toBe(COVER_SOAK[Cover.Fence]);
    expect(DOOR_SOAK).toBe(COVER_SOAK[Cover.Fence]);
    expect(PARTITION_HP).toBeGreaterThan(DOOR_HP);
  });

  it('no firearm is Heaven, and firearms of the same rating have distinct elements', () => {
    const firearms = GEAR.filter((g) => g.type === 'firearms');
    expect(firearms.length).toBeGreaterThan(0);
    expect(gearKind('Assault rifle')).toBeUndefined();
    expect(gearKind('Pistol')).toMatchObject({ type: 'firearms', cls: 'Blaster', rating: 3, element: '山' });
    expect(gearKind('Sniper rifle')!.element).not.toBe('天');
    const seen = new Set<string>();
    for (const g of firearms) {
      expect(g.element).not.toBe('天');
      const key = `${g.rating}:${g.element}`;
      expect(seen.has(key), `duplicate firearm rating/element: ${g.name} (${key})`).toBe(false);
      seen.add(key);
    }
  });
});

describe('sight vs heard awareness, links, and blind-fire accuracy', () => {
  it('gives heard (not seen) through walls via hearing or loud shot, and applies BLIND_MISS except to Heaven attacks', () => {
    const b = createBattle({
      worldSeed: SEED, seed: 1, center: { x: 400, y: 300 },
      player: [
        { hero: H('Rifle', P('Blaster', 3, '山')) },
        { hero: H('Laser', P('Blaster', 3, '天')) },
      ],
      enemy: [{ hero: H('Target', P('Brute', 3, '山')) }],
    });
    const { bd, y } = findBuilding(b.city);
    const rifle = b.units.find((u) => u.name === 'Rifle')!;
    const laser = b.units.find((u) => u.name === 'Laser')!;
    const tgt = b.units.find((u) => u.name === 'Target')!;
    // Rifle and Laser stand west of a building; Target stands 25 m away inside a separate clear-LoF setup?
    // Put Target on the far side of the building so no visual, then test hearing and revealed.
    place(rifle, bd.x0 - 3, y);
    place(laser, bd.x0 - 3, y + 1);
    place(tgt, bd.x0 + 3, y); // 6 m away through outer wall -> within hearingRange (~15 m)
    expect(awarenessOf(b, rifle, tgt)).toBe('heard');

    // Move beyond hearing range: unseen until Target fires (revealed = 1) behind the wall -> heard!
    place(rifle, bd.x0 - 25, y);
    place(laser, bd.x0 - 25, y + 1);
    expect(awarenessOf(b, rifle, tgt)).toBe('none');
    tgt.revealed = 1;
    expect(awarenessOf(b, rifle, tgt)).toBe('heard');

    // Test blind-fire accuracy across a clear-line-of-fire partition (no outer wall blocking shots):
    // Move both into open ground separated by a standing wall-free? Even simpler: use a hedge or test via rng.
    // Put a standing cover cell between rifle and tgt so lineOfFire is true while lineOfSight is false.
    place(rifle, bd.x0 - 3, y);
    place(laser, bd.x0 - 3, y + 1);
    // Punch door-like cover? Instead test with a known doorway on bd!
    const door = bd.doors[0];
    const dx = door.x === bd.x0 ? -1 : door.x === bd.x1 - 1 ? 1 : 0;
    const dy = door.y === bd.y0 ? -1 : door.y === bd.y1 - 1 ? 1 : 0;
    place(rifle, door.x + dx * 2, door.y + dy * 2);
    place(laser, door.x + dx * 2, door.y + dy * 2);
    place(tgt, door.x - dx * 2, door.y - dy * 2);
    expect(awarenessOf(b, rifle, tgt)).toBe('heard');
    expect(awarenessOf(b, laser, tgt)).toBe('heard');

    // Force rng.chance to return true for probabilities >= BLIND_MISS (and false for dodge=0):
    // Non-Heaven Rifle misses blindly; Heaven Laser still hits!
    const origChance = b.rng.chance.bind(b.rng);
    b.rng.chance = (p: number) => p >= BLIND_MISS;
    const evMiss = doAction(b, rifle, actionsFor(b, rifle).find((a) => a.kind === 'ranged')!, { unit: tgt });
    const missDmg = evMiss.find((e): e is Extract<BattleEvent, { t: 'damage' }> => e.t === 'damage' && e.id === tgt.id)!;
    expect(missDmg.dodged).toBe(true);
    expect(missDmg.blind).toBe(true);
    expect(b.log.at(-1)).toContain('shoots blind');

    const evHit = doAction(b, laser, actionsFor(b, laser).find((a) => a.kind === 'ranged')!, { unit: tgt });
    const hitDmg = evHit.find((e): e is Extract<BattleEvent, { t: 'damage' }> => e.t === 'damage' && e.id === tgt.id)!;
    expect(hitDmg.dodged).toBeUndefined();
    expect(hitDmg.amount).toBeGreaterThan(0);
    b.rng.chance = origChance;
  });

  it('no radios: non-Thinkers shouting within SHOUT_RANGE give heard only; Thinker callouts and Thinker-to-Thinker prediction give seen', () => {
    const b = createBattle({
      worldSeed: SEED, seed: 2, center: { x: 400, y: 300 },
      player: [
        { hero: H('Shooter', P('Blaster', 3, '山')) },
        { hero: H('Spotter', P('Striker', 2, '山')) },
        { hero: H('ThinkerA', P('Thinker', 2, '天')) },
        { hero: H('ThinkerB', P('Thinker', 2, '天')) },
      ],
      enemy: [{ hero: H('Target', P('Brute', 3, '山')) }],
    });
    const { bd, y } = findBuilding(b.city);
    const shooter = b.units.find((u) => u.name === 'Shooter')!;
    const spotter = b.units.find((u) => u.name === 'Spotter')!;
    const thinkerA = b.units.find((u) => u.name === 'ThinkerA')!;
    const thinkerB = b.units.find((u) => u.name === 'ThinkerB')!;
    const tgt = b.units.find((u) => u.name === 'Target')!;

    // Target is inside the building; Shooter is west of the building (blocked by outer wall, out of hearing).
    place(tgt, bd.x0 + 10, y);
    place(shooter, bd.x0 - 25, y);
    // Keep Thinkers far away at first.
    place(thinkerA, bd.x0 - 5000, y);
    place(thinkerB, bd.x0 - 5000, y);

    // Spotter stands inside the same room as Target (> SHOUT_RANGE from Shooter): no radios -> Shooter has 'none'.
    place(spotter, bd.x0 + 8, y);
    expect(awarenessOf(b, spotter, tgt)).toBe('seen');
    expect(awarenessOf(b, shooter, tgt)).toBe('none');

    // Move Shooter within SHOUT_RANGE of Spotter (still > hearingRange from Target, blocked by wall): non-Thinker shouting -> 'heard'!
    place(shooter, spotter.x - SHOUT_RANGE, y);
    expect(Math.max(Math.abs(shooter.x - tgt.x), Math.abs(shooter.y - tgt.y))).toBeGreaterThan(20);
    expect(awarenessOf(b, shooter, tgt)).toBe('heard');

    // Now test Thinker callout: ThinkerA pinpoints Target (within ~95 m) and stands within SHOUT_RANGE of Shooter.
    place(spotter, bd.x0 - 5000, y);
    place(shooter, bd.x0 - 25, y);
    place(thinkerA, bd.x0 - 10, y); // 15 m from Shooter (<= SHOUT_RANGE), 20 m from Target (<= pinpoint ~95 m)
    expect(awarenessOf(b, thinkerA, tgt)).toBe('seen');
    expect(awarenessOf(b, shooter, tgt)).toBe('seen');

    // Move Shooter outside SHOUT_RANGE of ThinkerA -> loses sight!
    place(shooter, bd.x0 - 10 - SHOUT_RANGE - 5, y);
    expect(awarenessOf(b, shooter, tgt)).toBe('none');

    // ThinkerB is 200 m away from ThinkerA (far past SHOUT_RANGE and past ThinkerB's own pinpoint range of Target),
    // but well inside ThinkerB's Thinker sensing range (~1900 m) of ThinkerA -> predicts ThinkerA -> 'seen'!
    place(thinkerB, bd.x0 - 210, y);
    expect(awarenessOf(b, thinkerB, tgt)).toBe('seen');
  });

  it('Analyze requires a link to the analyzing Thinker', () => {
    const b = createBattle({
      worldSeed: SEED, seed: 3, center: { x: 400, y: 300 },
      player: [
        { hero: H('Seer', P('Thinker', 2, '天')) },
        { hero: H('NearAlly', P('Blaster', 3, '山')) },
        { hero: H('FarAlly', P('Blaster', 3, '山')) },
        { hero: H('FarThinker', P('Thinker', 2, '天')) },
      ],
      enemy: [{ hero: H('Hider', P('Striker', 2, '山')) }],
    });
    const { bd, y } = findBuilding(b.city);
    const seer = b.units.find((u) => u.name === 'Seer')!;
    const nearAlly = b.units.find((u) => u.name === 'NearAlly')!;
    const farAlly = b.units.find((u) => u.name === 'FarAlly')!;
    const farThinker = b.units.find((u) => u.name === 'FarThinker')!;
    const hider = b.units.find((u) => u.name === 'Hider')!;

    place(hider, bd.x0 + 3, y);
    // Seer is 150 m west (outside pinpoint ~95 m, inside vision ~1670 m).
    place(seer, bd.x0 - 150, y);
    place(nearAlly, seer.x - 10, y); // within SHOUT_RANGE of Seer
    place(farAlly, seer.x - 60, y); // outside SHOUT_RANGE of Seer
    place(farThinker, seer.x - 200, y); // Thinker in sensing range of Seer

    expect(awarenessOf(b, seer, hider)).toBe('none');
    const analyze = actionsFor(b, seer).find((a) => a.kind === 'analyze')!;
    doAction(b, seer, analyze, { x: hider.x, y: hider.y });

    expect(awarenessOf(b, seer, hider)).toBe('seen');
    expect(awarenessOf(b, nearAlly, hider)).toBe('seen');
    expect(awarenessOf(b, farThinker, hider)).toBe('seen');
    // Unlinked distant non-Thinker does NOT get Analyze sight (no radios).
    expect(awarenessOf(b, farAlly, hider)).toBe('none');
  });

  it('Masters see through their drones and minions, and Glare makes targets visible team-wide', () => {
    const b = createBattle({
      worldSeed: SEED, seed: 4, center: { x: 400, y: 300 },
      player: [
        { hero: H('Operator', P('Blaster', 3, '山')), kit: [gearPower(gearKind('Recon drone')!, 'd1')] },
        { hero: H('Teammate', P('Blaster', 3, '山')) },
      ],
      enemy: [{ hero: H('Target', P('Brute', 3, '山')) }],
    });
    const { bd, y } = findBuilding(b.city);
    const op = b.units.find((u) => u.name === 'Operator')!;
    const mate = b.units.find((u) => u.name === 'Teammate')!;
    const tgt = b.units.find((u) => u.name === 'Target')!;

    place(op, bd.x0 - 25, y);
    place(mate, bd.x0 - 60, y); // far from Operator (> SHOUT_RANGE)
    place(tgt, bd.x1 + 20, y);
    expect(awarenessOf(b, op, tgt)).toBe('none');

    // Launch the Recon drone and fly it east of the building so it sees Target.
    const launch = actionsFor(b, op).find((a) => a.kind === 'summon')!;
    doAction(b, op, launch, {});
    const drone = b.units.find((u) => u.kind === 'minion' && u.ownerId === op.id)!;
    expect(drone).toBeDefined();
    place(drone, bd.x1 + 10, y);

    // Master/Operator sees through their drone; distant non-linked Teammate does not!
    expect(awarenessOf(b, op, tgt)).toBe('seen');
    expect(awarenessOf(b, mate, tgt)).toBe('none');
    expect(targetError(b, mate, actionsFor(b, mate).find((a) => a.kind === 'ranged')!, { unit: tgt })).toBe('Cannot see target');

    // Glare on Target makes Target visible team-wide!
    b.city.addField({ kind: 'glare', element: '天', x: tgt.x, y: tgt.y, r: 5, rating: 4, seed: 1 });
    expect(awarenessOf(b, mate, tgt)).toBe('seen');
  });

  it('blind-fire miss and Mover dodge do not stack past MAX_DODGE (60%)', () => {
    const b = createBattle({
      worldSeed: SEED, seed: 5, center: { x: 400, y: 300 },
      player: [{ hero: H('Gunner', P('Blaster', 1, '山')) }],
      enemy: [{ hero: H('Flit', P('Mover', 10, '風'), P('Brute', 10, '山')) }],
    });
    const { bd } = findBuilding(b.city);
    const gunner = b.units.find((u) => u.name === 'Gunner')!;
    const flit = b.units.find((u) => u.name === 'Flit')!;
    const shot = actionsFor(b, gunner).find((a) => a.kind === 'ranged')!;
    // Shoot across a doorway (heard only, clear line of fire); 4 m is ~17% of Blaster 1's 23 m range, so Mover 10
    // still has ~44% dodge (which would stack with 60% blind miss to ~77% without the MAX_DODGE cap).
    const door = bd.doors[0];
    const dx = door.x === bd.x0 ? -1 : door.x === bd.x1 - 1 ? 1 : 0;
    const dy = door.y === bd.y0 ? -1 : door.y === bd.y1 - 1 ? 1 : 0;
    place(gunner, door.x + dx * 2, door.y + dy * 2);
    place(flit, door.x - dx * 2, door.y - dy * 2);
    expect(awarenessOf(b, gunner, flit)).toBe('heard');
    expect(targetError(b, gunner, shot, { unit: flit })).toBeNull();

    // Exact check: once blind fire doesn't miss, residual dodge is 0 (total miss/dodge stays at 60%).
    const origChance = b.rng.chance.bind(b.rng);
    const seen: number[] = [];
    b.rng.chance = (p: number) => {
      seen.push(p);
      return false;
    };
    const ev = doAction(b, gunner, shot, { unit: flit });
    expect(seen.slice(0, 2)).toEqual([BLIND_MISS, 0]);
    expect(ev.some((e) => e.t === 'damage' && e.id === flit.id && !e.dodged)).toBe(true);
    b.rng.chance = origChance;

    // Empirical check over 500 shots: hit rate is ~40% (1 - MAX_DODGE), not ~23%.
    let hits = 0;
    for (let i = 0; i < 500; i++) {
      b.city.hits.length = 0;
      gunner.acted = false;
      flit.health = 1;
      flit.statuses = [];
      const res = doAction(b, gunner, shot, { unit: flit });
      if (res.some((e) => e.t === 'damage' && e.id === flit.id && !e.dodged)) hits++;
    }
    const hitRate = hits / 500;
    expect(MAX_DODGE).toBe(0.6);
    expect(hitRate).toBeGreaterThan(0.32);
    expect(hitRate).toBeLessThan(0.48);
  });
});
