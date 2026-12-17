import { describe, expect, it } from 'vitest';
import { awarenessOf, createBattle } from '../src/battle/rules';
import { FOG_HEARD, FOG_SEEN, FOG_UNSEEN, T3_HEARING, computeAloftMask, computeFogGrid, computeVisibilityFan, fogObservers, type FogObserver } from '../src/render/fog';
import { gearKind, gearPower, generateHero } from '../src/core/generate';
import { makeRng } from '../src/core/rng';
import { cheb } from '../src/core/scale';
import { Cover, buildingsInBlock } from '../src/world/city';

function t3Hero(seed: number) {
  const h = generateHero(makeRng(seed), 3, { cls: 'Brute' });
  h.powers = [{ id: `p${seed}`, cls: 'Brute', rating: 3, element: '山', desc: '' }];
  return h;
}

describe('fog of war', () => {
  it('matches awarenessOf (seen vs heard vs unseen) for a tier-3 superhuman across urban, suburban and wooded ground', () => {
    for (const [cx, cy] of [[400, 300], [1850, 1450], [18000, 18000]] as const) {
      const h = t3Hero(1);
      const e = t3Hero(2);
      const b = createBattle({ worldSeed: 12345, seed: 7, center: { x: cx, y: cy }, player: [{ hero: h }], enemy: [{ hero: e }] });
      const obs = b.units.find((u) => u.team === 0)!;
      const dummy = b.units.find((u) => u.team === 1)!;
      const observers = fogObservers(b, undefined, obs);
      expect(observers).toHaveLength(1);

      const gw = 120;
      const gh = 80;
      const gx0 = obs.x - 60;
      const gy0 = obs.y - 40;
      const vis = new Uint8Array(gw * gh);
      computeFogGrid(b.city, observers, b.city.hits.length, gx0, gy0, gw, gh, 1, vis);

      let total = 0;
      let match = 0;
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          const wx = gx0 + x;
          const wy = gy0 + y;
          dummy.x = wx;
          dummy.y = wy;
          const real = awarenessOf(b, obs, dummy);
          const expected = real === 'seen' ? FOG_SEEN : real === 'heard' ? FOG_HEARD : FOG_UNSEEN;
          total++;
          if (vis[y * gw + x] === expected) match++;
        }
      }
      expect(match / total).toBeGreaterThan(0.995);
    }
  });

  it('distinguishes seen, heard (hearing through walls), and Thinker pinpointing', () => {
    const h = t3Hero(3);
    const e = t3Hero(4);
    const b = createBattle({ worldSeed: 12345, seed: 9, center: { x: 400, y: 300 }, player: [{ hero: h }], enemy: [{ hero: e }] });
    let found: { bd: ReturnType<typeof buildingsInBlock>[number]; midY: number } | null = null;
    for (let bx = 0; bx < 10 && !found; bx++) {
      for (let by = 0; by < 10 && !found; by++) {
        for (const bd of buildingsInBlock(bx, by, b.city.seed)) {
          const midY = Math.floor((bd.y0 + bd.y1) / 2);
          let clear = true;
          for (let dx = 1; dx <= 20; dx++) if (b.city.blocksSight(bd.x0 - dx, midY)) { clear = false; break; }
          if (clear && bd.x1 - bd.x0 >= 6) { found = { bd, midY }; break; }
        }
      }
    }
    expect(found).not.toBeNull();
    const { bd, midY } = found!;
    const obs = b.units.find((u) => u.team === 0)!;
    obs.x = bd.x0 - 20;
    obs.y = midY;
    const insideX = bd.x0 + 3;
    const beyondX = bd.x1 + 5;
    const gx0 = obs.x - 5;
    const gy0 = midY - 10;
    const gw = beyondX - gx0 + 10;
    const gh = 21;
    const vis = new Uint8Array(gw * gh);

    computeFogGrid(b.city, fogObservers(b, undefined, obs), b.city.hits.length, gx0, gy0, gw, gh, 1, vis);
    const at = (wx: number, wy: number) => vis[(wy - gy0) * gw + (wx - gx0)];
    expect(at(bd.x0, midY)).toBe(FOG_SEEN);
    expect(at(insideX, midY)).toBe(FOG_UNSEEN);
    expect(at(beyondX, midY)).toBe(FOG_UNSEEN);

    // Move close enough to hear through the wall: interior is FOG_HEARD (light tint), not FOG_SEEN!
    obs.x = bd.x0 - 5;
    computeFogGrid(b.city, fogObservers(b, undefined, obs), b.city.hits.length, gx0, gy0, gw, gh, 1, vis);
    expect(cheb(obs.x, obs.y, insideX, midY)).toBeLessThanOrEqual(T3_HEARING);
    expect(at(insideX, midY)).toBe(FOG_HEARD);

    // Step back to 20 m away and put on Thermal goggles (Thinker 2, pinpoint ~95 m): full FOG_SEEN straight through.
    obs.x = bd.x0 - 20;
    obs.powers.push(gearPower(gearKind('Thermal goggles')!, 'g1'));
    const allLit = computeFogGrid(b.city, fogObservers(b, undefined, obs), b.city.hits.length, gx0, gy0, gw, gh, 1, vis);
    expect(allLit).toBe(true);
    expect(at(insideX, midY)).toBe(FOG_SEEN);
    expect(at(beyondX, midY)).toBe(FOG_SEEN);
  });

  it('opens sight through a breached wall and respects the playback hit count', () => {
    const h = t3Hero(5);
    const e = t3Hero(6);
    const b = createBattle({ worldSeed: 12345, seed: 11, center: { x: 400, y: 300 }, player: [{ hero: h }], enemy: [{ hero: e }] });
    let found: { bd: ReturnType<typeof buildingsInBlock>[number]; midY: number } | null = null;
    for (let bx = 0; bx < 10 && !found; bx++) {
      for (let by = 0; by < 10 && !found; by++) {
        for (const bd of buildingsInBlock(bx, by, b.city.seed)) {
          const midY = Math.floor((bd.y0 + bd.y1) / 2);
          let clear = b.city.cell(bd.x0, midY).kind === 'wall' && b.city.cell(bd.x0 + 1, midY).kind === 'floor';
          for (let dx = 1; dx <= 20 && clear; dx++) if (b.city.blocksSight(bd.x0 - dx, midY)) clear = false;
          if (clear) { found = { bd, midY }; break; }
        }
      }
    }
    expect(found).not.toBeNull();
    const { bd, midY } = found!;
    const obs = b.units.find((u) => u.team === 0)!;
    obs.x = bd.x0 - 20;
    obs.y = midY;
    const gx0 = obs.x - 2;
    const gy0 = midY - 6;
    const gw = 40;
    const gh = 13;
    const vis = new Uint8Array(gw * gh);
    const at = (wx: number, wy: number) => vis[(wy - gy0) * gw + (wx - gx0)];

    computeFogGrid(b.city, fogObservers(b, undefined, obs), b.city.hits.length, gx0, gy0, gw, gh, 1, vis);
    expect(at(bd.x0 + 1, midY)).toBe(FOG_UNSEEN);

    b.city.addHit({ x: bd.x0 + 0.5, y: midY + 0.5, r: 0.5, square: false, dmg: bd.wallHp * 2 });
    computeFogGrid(b.city, fogObservers(b, undefined, obs), 0, gx0, gy0, gw, gh, 1, vis);
    expect(at(bd.x0 + 1, midY)).toBe(FOG_UNSEEN);
    computeFogGrid(b.city, fogObservers(b, undefined, obs), b.city.hits.length, gx0, gy0, gw, gh, 1, vis);
    expect(at(bd.x0 + 1, midY)).toBe(FOG_SEEN);
  });

  it('handles glare, marsh mist and airborne sight', () => {
    const h = t3Hero(7);
    const e = t3Hero(8);
    const b = createBattle({ worldSeed: 12345, seed: 13, center: { x: 18000, y: 18000 }, player: [{ hero: h }], enemy: [{ hero: e }] });
    const obs = b.units.find((u) => u.team === 0)!;
    const gx0 = obs.x - 40;
    const gy0 = obs.y - 40;
    const gw = 81;
    const gh = 81;
    const vis = new Uint8Array(gw * gh);
    const at = (wx: number, wy: number) => vis[(wy - gy0) * gw + (wx - gx0)];

    b.city.addField({ kind: 'marsh', element: '澤', x: obs.x + 20, y: obs.y, r: 8, rating: 4, seed: 1 });
    computeFogGrid(b.city, fogObservers(b, undefined, obs), 0, gx0, gy0, gw, gh, 1, vis);
    expect(at(obs.x + 35, obs.y)).toBe(FOG_UNSEEN);

    let glareX = obs.x - 25;
    let glareY = obs.y;
    for (let r = 18; r <= 32 && b.city.inside(glareX, glareY); r += 2) {
      for (const [dx, dy] of [[-r, 0], [0, -r], [0, r], [-r, -r], [-r, r]]) {
        if (!b.city.inside(obs.x + dx, obs.y + dy)) { glareX = obs.x + dx; glareY = obs.y + dy; break; }
      }
    }
    b.city.addField({ kind: 'glare', element: '天', x: glareX, y: glareY, r: 6, rating: 4, seed: 2 });
    computeFogGrid(b.city, [], 0, gx0, gy0, gw, gh, 1, vis);
    expect(at(glareX, glareY)).toBe(FOG_SEEN);
    expect(at(obs.x, obs.y)).toBe(FOG_UNSEEN);

    let tree: { x: number; y: number } | null = null;
    for (let y = gy0; y < gy0 + gh && !tree; y++) {
      for (let x = gx0; x < gx0 + gw && !tree; x++) {
        if (cheb(obs.x, obs.y, x, y) > T3_HEARING + 2 && b.city.coverStanding(x, y) === Cover.Tree) tree = { x, y };
      }
    }
    if (tree) {
      const air: FogObserver[] = [{ x: obs.x, y: obs.y, detect: 800, pinpoint: 0, hear: T3_HEARING, aloft: true }];
      b.city.ground = [];
      computeFogGrid(b.city, air, 0, gx0, gy0, gw, gh, 1, vis);
      expect(at(tree.x, tree.y)).toBe(FOG_UNSEEN);
    }
  });

  it('deduplicates observers riding in the same vehicle', () => {
    const h1 = t3Hero(9);
    const h2 = t3Hero(10);
    const e = t3Hero(11);
    const b = createBattle({
      worldSeed: 12345, seed: 15, center: { x: 400, y: 300 },
      player: [{ hero: h1 }, { hero: h2, kit: [gearPower(gearKind('Thermal goggles')!, 'g2')] }],
      enemy: [{ hero: e }],
      rides: [{ id: 'v1', model: 'car', name: 'Car' }],
    });
    const observers = fogObservers(b);
    expect(observers).toHaveLength(1);
    expect(observers[0].pinpoint).toBeGreaterThan(80);
  });

  it('visibility fan stops at the same walls and cover as 1 m shadowcasting (zoom-invariant semantics)', () => {
    const h = t3Hero(12);
    const e = t3Hero(13);
    const b = createBattle({ worldSeed: 12345, seed: 17, center: { x: 400, y: 300 }, player: [{ hero: h }], enemy: [{ hero: e }] });
    let found: { bd: ReturnType<typeof buildingsInBlock>[number]; midY: number } | null = null;
    for (let bx = 0; bx < 10 && !found; bx++) {
      for (let by = 0; by < 10 && !found; by++) {
        for (const bd of buildingsInBlock(bx, by, b.city.seed)) {
          const midY = Math.floor((bd.y0 + bd.y1) / 2);
          let clear = b.city.cell(bd.x0, midY).kind === 'wall';
          for (let dx = 1; dx <= 20 && clear; dx++) if (b.city.blocksSight(bd.x0 - dx, midY)) clear = false;
          if (clear) { found = { bd, midY }; break; }
        }
      }
    }
    const { bd, midY } = found!;
    const ox = bd.x0 - 20;
    const oy = midY;
    // First vertex points due east (+x), straight through wall cell (bd.x0, midY) to its far edge (bd.x0 + 1),
    // matching computeFogGrid which marks the hit wall cell itself as FOG_SEEN.
    const before = computeVisibilityFan(b.city, b.city.hits.length, ox, oy, 800);
    expect(before[0]).toBeCloseTo(bd.x0 + 1, 5);
    expect(before[1]).toBeCloseTo(midY + 0.5, 5);

    // Breaching that outer wall lets the due-east ray pass into the building, just like 1 m shadowcasting.
    b.city.addHit({ x: bd.x0 + 0.5, y: midY + 0.5, r: 0.5, square: false, dmg: bd.wallHp * 2 });
    const after = computeVisibilityFan(b.city, b.city.hits.length, ox, oy, 800);
    expect(after[0]).toBeGreaterThan(bd.x0 + 1);
  });

  it('visibility fan matches 1 m shadowcasting cell-for-cell across urban, suburban, wooded and marsh ground', () => {
    const pointInOrOnPoly = (px: number, py: number, pts: Float64Array): boolean => {
      let inside = false;
      const n = pts.length / 2;
      for (let i = 0, j = n - 1; i < n; j = i++) {
        const xi = pts[i * 2];
        const yi = pts[i * 2 + 1];
        const xj = pts[j * 2];
        const yj = pts[j * 2 + 1];
        if (
          px >= (xi < xj ? xi : xj) - 1e-6 &&
          px <= (xi > xj ? xi : xj) + 1e-6 &&
          py >= (yi < yj ? yi : yj) - 1e-6 &&
          py <= (yi > yj ? yi : yj) + 1e-6
        ) {
          const dx = xj - xi;
          const dy = yj - yi;
          const len2 = dx * dx + dy * dy;
          if (len2 > 0) {
            const t = Math.max(0, Math.min(1, ((px - xi) * dx + (py - yi) * dy) / len2));
            const ex = px - (xi + t * dx);
            const ey = py - (yi + t * dy);
            if (ex * ex + ey * ey < 1e-12) return true;
          }
        }
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };

    // Exact 100% agreement within exactR (128 m) across urban, suburban, and wooded ground.
    for (const [cx, cy] of [[400, 300], [1850, 1450], [18000, 18000]] as const) {
      const h = t3Hero(14);
      const e = t3Hero(15);
      const b = createBattle({ worldSeed: 12345, seed: 19, center: { x: cx, y: cy }, player: [{ hero: h }], enemy: [{ hero: e }] });
      const obs = b.units.find((u) => u.team === 0)!;
      const observers = fogObservers(b, undefined, obs);
      const o = observers[0];
      const gw = 200;
      const gh = 200;
      const gx0 = o.x - 100;
      const gy0 = o.y - 100;
      const vis = new Uint8Array(gw * gh);
      computeFogGrid(b.city, observers, b.city.hits.length, gx0, gy0, gw, gh, 1, vis);
      const fan = computeVisibilityFan(b.city, b.city.hits.length, o.x, o.y, o.detect);

      let both = 0;
      let union = 0;
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          const g = vis[y * gw + x] === FOG_SEEN;
          const f = pointInOrOnPoly(gx0 + x + 0.5, gy0 + y + 0.5, fan);
          if (g || f) union++;
          if (g && f) both++;
        }
      }
      expect(both).toBe(union);
    }

    // Beyond exactR (far-wedge ray continuation): > 99.5% agreement out to 180 m.
    {
      const h = t3Hero(18);
      const e = t3Hero(19);
      const b = createBattle({ worldSeed: 12345, seed: 7, center: { x: 400, y: 300 }, player: [{ hero: h }], enemy: [{ hero: e }] });
      const obs = b.units.find((u) => u.team === 0)!;
      const observers = fogObservers(b, undefined, obs);
      const o = observers[0];
      const gw = 360;
      const gh = 360;
      const gx0 = o.x - 180;
      const gy0 = o.y - 180;
      const vis = new Uint8Array(gw * gh);
      computeFogGrid(b.city, observers, b.city.hits.length, gx0, gy0, gw, gh, 1, vis);
      const fan = computeVisibilityFan(b.city, b.city.hits.length, o.x, o.y, o.detect);

      let both = 0;
      let union = 0;
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          const g = vis[y * gw + x] === FOG_SEEN;
          const f = pointInOrOnPoly(gx0 + x + 0.5, gy0 + y + 0.5, fan);
          if (g || f) union++;
          if (g && f) both++;
        }
      }
      expect(both / union).toBeGreaterThan(0.995);
    }

    // Marsh mist blocks rays that pass through > sight metres and stays blocked past the far side of the marsh.
    const h = t3Hero(16);
    const e = t3Hero(17);
    const b = createBattle({ worldSeed: 12345, seed: 21, center: { x: 18000, y: 18000 }, player: [{ hero: h }], enemy: [{ hero: e }] });
    const obs = b.units.find((u) => u.team === 0)!;
    b.city.addField({ kind: 'marsh', element: '澤', x: obs.x + 20, y: obs.y, r: 8, rating: 4, seed: 1 });
    const fan = computeVisibilityFan(b.city, 0, obs.x, obs.y, 400);
    expect(pointInOrOnPoly(obs.x + 35 + 0.5, obs.y + 0.5, fan)).toBe(false);
    expect(pointInOrOnPoly(obs.x + 5 + 0.5, obs.y + 0.5, fan)).toBe(true);
  });

  it('computes zoomed-out airborne masks for roofs, trees, collapsed buildings, marsh mist and heardOnly observers', () => {
    const h = t3Hero(20);
    const e = t3Hero(21);
    const b = createBattle({ worldSeed: 12345, seed: 23, center: { x: 400, y: 300 }, player: [{ hero: h }], enemy: [{ hero: e }] });
    let bd: ReturnType<typeof buildingsInBlock>[number] | null = null;
    for (let bx = 0; bx < 8 && !bd; bx++) {
      for (let by = 0; by < 8 && !bd; by++) {
        for (const cand of buildingsInBlock(bx, by, b.city.seed)) {
          if (cand.x1 - cand.x0 >= 8 && cand.y1 - cand.y0 >= 8) { bd = cand; break; }
        }
      }
    }
    expect(bd).not.toBeNull();
    const cx = Math.floor((bd!.x0 + bd!.x1) / 2);
    const cy = Math.floor((bd!.y0 + bd!.y1) / 2);
    const air: FogObserver[] = [{ x: cx - 30, y: cy, detect: 1_900, pinpoint: 0, hear: 0, aloft: true }];
    const out = new Uint8Array(1);

    // Standing building interior is hidden under its roof.
    computeAloftMask(b.city, air, 0, [], cx, cy, 1, 1, 1, out);
    expect(out[0]).toBe(FOG_UNSEEN);

    // Collapsing the building exposes the cell from above.
    b.city.addHit({ x: cx + 0.5, y: cy + 0.5, r: 4, square: false, dmg: bd!.structHp * 2 });
    computeAloftMask(b.city, air, b.city.hits.length, [], cx, cy, 1, 1, 1, out);
    expect(out[0]).toBe(FOG_SEEN);

    // Heard-only airborne observer marks visible ground as FOG_HEARD instead of FOG_SEEN.
    const airHeard: FogObserver[] = [{ x: cx - 30, y: cy, detect: 1_900, pinpoint: 0, hear: 0, aloft: true, heardOnly: true }];
    const res = computeAloftMask(b.city, airHeard, b.city.hits.length, [], cx, cy, 1, 1, 1, out);
    expect(res.hasHeard).toBe(true);
    expect(res.hasSeen).toBe(false);
    expect(out[0]).toBe(FOG_HEARD);
  });
});
