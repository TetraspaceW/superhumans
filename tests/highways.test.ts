import { describe, expect, it } from 'vitest';
import {
  BLOCK, Cover, Hw, Zone, bigPark, blockInfo, blockZone, buildingAt, corridorAt, coverAt, curvedRoadMargin, hw,
  isPaved, isWater, motorwayCloverleaves, motorwayJunctions, onStreet, yardEdge,
} from '../src/world/city';
import {
  BEACH_MARGIN, SEA_LEVEL, arterialDistX, arterialDistY, crossDistance, elevation, getSeedParams, radialDistance,
  ringDistance, ringSigned,
} from '../src/world/geography';
import { arterialLane, arterialLaneAt, majorRoadGap } from '../src/world/highways';
import { COVER_COLOR, baseColor } from '../src/world/terrain';

const SEED = 1234;

const junctions = motorwayJunctions(SEED);
const blockOf = (x: number, y: number): [number, number] => [Math.floor(x / BLOCK), Math.floor(y / BLOCK)];
const town = (bx: number, by: number) =>
  blockZone(bx, by, SEED) !== Zone.Rural && !bigPark(bx * BLOCK + 50, by * BLOCK + 50, SEED);

/** Blocks within two of a motorway junction or bridge that `pred` likes, nearest the middle of the city first. */
function blocksBy(pred: (bx: number, by: number) => boolean, limit: number): [number, number][] {
  const seen = new Set<string>();
  const out: [number, number][] = [];
  const sorted = [...junctions].sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));
  for (const j of sorted) {
    const [jx, jy] = blockOf(j.x, j.y);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const key = `${jx + dx},${jy + dy}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (pred(jx + dx, jy + dy)) out.push([jx + dx, jy + dy]);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

/** Does a motorway (or its service road) reach into block (bx, by)? */
function touched(bx: number, by: number): boolean {
  for (let y = by * BLOCK + 2; y < by * BLOCK + BLOCK; y += 6) {
    for (let x = bx * BLOCK + 2; x < bx * BLOCK + BLOCK; x += 6) {
      if (corridorAt(x, y, SEED) !== Hw.None) return true;
    }
  }
  return false;
}

describe('motorways in the city', () => {
  it('cross over or under the streets at bridges, meet the A-roads and high streets at junctions, and each other at cloverleaves', () => {
    expect(junctions.filter((j) => j.slips).length).toBeGreaterThan(10);
    expect(junctions.filter((j) => !j.slips).length).toBeGreaterThan(50);
    expect(motorwayCloverleaves(SEED).length).toBeGreaterThan(0);
  });

  it('draw their cover, and the cover of the blocks they cut across, exactly where it hides people', () => {
    const blocks = [
      ...blocksBy((bx, by) => town(bx, by) && blockInfo(bx, by, SEED).lay !== undefined && blockInfo(bx, by, SEED).style === 'suburbRes', 2),
      ...blocksBy((bx, by) => blockZone(bx, by, SEED) === Zone.Core && blockInfo(bx, by, SEED).lay !== undefined, 1),
      ...blocksBy((bx, by) => blockZone(bx, by, SEED) === Zone.Rural && touched(bx, by), 1),
    ];
    expect(blocks.length).toBe(4);
    const kinds = new Set<Cover>();
    const drawn = new Set(COVER_COLOR);
    for (const [bx, by] of blocks) {
      for (let y = by * BLOCK; y < by * BLOCK + BLOCK; y++) {
        for (let x = bx * BLOCK; x < bx * BLOCK + BLOCK; x++) {
          const c = coverAt(x, y, SEED);
          kinds.add(c);
          const color = baseColor(x + 0.5, y + 0.5, SEED, 1);
          if (c ? color !== COVER_COLOR[c] : drawn.has(color)) throw new Error(`cover ${c} at ${x}, ${y} drawn as ${color.toString(16)}`);
        }
      }
    }
    expect(kinds.has(Cover.Tree)).toBe(true);
    expect(kinds.has(Cover.Fence)).toBe(true);
  });

  it('keep the blocks either side out of the corridor and off its service road: no house, lot or hedge reaches into them', () => {
    const blocks = blocksBy((bx, by) => town(bx, by) && touched(bx, by), 14);
    expect(blocks.length).toBe(14);
    let service = 0;
    for (const [bx, by] of blocks) {
      const info = blockInfo(bx, by, SEED);
      // Whatever it was laid out on is clear of them.
      if (info.lay) {
        for (let y = info.lay.y0; y <= info.lay.y1; y += 2) {
          for (let x = info.lay.x0; x <= info.lay.x1; x += 2) expect(curvedRoadMargin(x, y, info.zone, SEED)).toBeGreaterThan(0);
        }
      }
      for (let y = by * BLOCK; y < by * BLOCK + BLOCK; y++) {
        for (let x = bx * BLOCK; x < bx * BLOCK + BLOCK; x++) {
          const part = corridorAt(x + 0.5, y + 0.5, SEED);
          if (part === Hw.None) continue;
          if (buildingAt(x, y, SEED)) throw new Error(`building on the motorway at ${x}, ${y}`);
          // The back-yard fences and hedges, gardens and green strips of the block stop short of it.
          if (yardEdge(bx, by, x - bx * BLOCK, y - by * BLOCK, SEED) !== Cover.None) throw new Error(`yard on the motorway at ${x}, ${y}`);
          if (info.green.some((r) => x + 0.5 >= r.x0 && x + 0.5 < r.x1 && y + 0.5 >= r.y0 && y + 0.5 < r.y1)) {
            throw new Error(`garden on the motorway at ${x}, ${y}`);
          }
          const c = coverAt(x, y, SEED);
          if (c === Cover.Hedge) throw new Error(`hedge on the motorway at ${x}, ${y}`);
          if (part === Hw.Service) {
            service++;
            if (!onStreet(x, y, SEED) || !isPaved(x, y, SEED) || c !== Cover.None) throw new Error(`service road at ${x}, ${y} isn't a street`);
          }
        }
      }
    }
    expect(service).toBeGreaterThan(1_000);
  });

  it('cut the side streets off, which run on into the service road', () => {
    let checked = 0;
    let met = 0;
    for (const [bx, by] of blocksBy((bx, by) => town(bx, by) && touched(bx, by), 30)) {
      // The street down the west side of the block, cell by cell along its middle.
      if (!town(bx - 1, by)) continue;
      const x = bx * BLOCK;
      let prev = false;
      for (let y = by * BLOCK; y < by * BLOCK + BLOCK; y++) {
        if (isWater(x, y, SEED)) {
          prev = false;
          continue;
        }
        const part = corridorAt(x + 0.5, y + 0.5, SEED);
        const inside = hw.fence > 0;
        checked++;
        if (part === Hw.Service && prev) met++;
        // Inside the fence the street is on a bridge, or stops; outside it, it's a street right up to the service road.
        if (!inside && part !== Hw.Verge && !onStreet(x, y, SEED)) throw new Error(`street broken off at ${x}, ${y}`);
        prev = part === Hw.None && onStreet(x, y, SEED);
      }
    }
    expect(checked).toBeGreaterThan(500);
    expect(met).toBeGreaterThan(0);
  });

  it('take slip roads from the road crossing over to the carriageway, not under the bridge', () => {
    const j = [...junctions]
      .filter((k) => k.slips && town(...blockOf(k.x, k.y)))
      .sort((a, b) => Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y))[0];
    expect(j).toBeDefined();
    // Out from the bridge along the streets, slip roads, service roads and pavements, never onto the carriageway.
    const R = 270;
    const key = (x: number, y: number) => (x - Math.floor(j.x) + R) * 2 * R + (y - Math.floor(j.y) + R);
    const seen = new Set<number>();
    const queue: [number, number][] = [];
    for (let dy = -30; dy <= 30 && !queue.length; dy++) {
      for (let dx = -30; dx <= 30; dx++) {
        const x = Math.floor(j.x) + dx;
        const y = Math.floor(j.y) + dy;
        if (corridorAt(x + 0.5, y + 0.5, SEED) === Hw.Deck) {
          queue.push([x, y]);
          seen.add(key(x, y));
          break;
        }
      }
    }
    expect(queue.length).toBe(1);
    const merges: [number, number][] = [];
    while (queue.length) {
      const [x, y] = queue.pop()!;
      const part = corridorAt(x + 0.5, y + 0.5, SEED);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (Math.abs(nx - j.x) > R - 1 || Math.abs(ny - j.y) > R - 1 || seen.has(key(nx, ny))) continue;
        const np = corridorAt(nx + 0.5, ny + 0.5, SEED);
        if (np === Hw.Main) {
          if (part === Hw.Ramp) merges.push([x, y]);
          continue;
        }
        if (!onStreet(nx, ny, SEED)) continue;
        seen.add(key(nx, ny));
        queue.push([nx, ny]);
      }
    }
    // The slip roads join the carriageway well along from the bridge, on both sides of it.
    const far = merges.filter(([x, y]) => Math.hypot(x - j.x, y - j.y) > 150);
    expect(far.length).toBeGreaterThan(0);
    const sides = new Set(far.map(([x, y]) => `${Math.sign(Math.round((x - j.x) / 100))},${Math.sign(Math.round((y - j.y) / 100))}`));
    expect(sides.size).toBeGreaterThanOrEqual(2);
  });
});

describe('the other major roads', () => {
  const P = getSeedParams(SEED);
  const ir = P.innerRing;
  const yellow = (c: number) => (c >> 16) > 180 && ((c >> 8) & 255) > 150 && (c & 255) < 120;
  const white = (c: number) => (c >> 16) > 200 && ((c >> 8) & 255) > 200 && (c & 255) > 200;
  /** The middle of the ring road at angle `a`. */
  const ringAt = (a: number): [number, number] => {
    let r = ir.r0;
    for (let k = 0; k < 30; k++) r -= ringSigned(ir.cx + r * Math.cos(a), ir.cy + r * Math.sin(a), ir);
    return [ir.cx + r * Math.cos(a), ir.cy + r * Math.sin(a)];
  };
  /** The middle of a road `dist` measures the distance from, on the line `along` metres along axis (c, s). */
  const across = (dist: (x: number, y: number) => number, c: number, s: number, along: number, from: number, to: number) => {
    for (let ac = from; ac <= to; ac += 2) {
      const x = along * c - ac * s;
      const y = along * s + ac * c;
      if (dist(x, y) < 1) return [x, y] as [number, number];
    }
    return null;
  };
  /** Somewhere well away from the high streets and the motorways, and up off the water and the beach. */
  const clear = ([x, y]: [number, number]) =>
    arterialDistX(x, SEED) > 60 && arterialDistY(y, SEED) > 60 && corridorAt(x, y, SEED) === Hw.None &&
    elevation(x, y, SEED, 1) > SEA_LEVEL + BEACH_MARGIN + 0.01 && !isWater(x, y, SEED) &&
    arterialLaneAt(x, y, blockZone(...blockOf(x, y), SEED), SEED);
  /** Somewhere in town, off the motorways, the water and the beach, and well clear of the curved roads. */
  const clear2 = ([x, y]: [number, number]) =>
    corridorAt(x, y, SEED) === Hw.None && elevation(x, y, SEED, 1) > SEA_LEVEL + BEACH_MARGIN + 0.01 &&
    !isWater(x, y, SEED) && blockZone(...blockOf(x, y), SEED) !== Zone.Rural && curvedRoadMargin(x, y, Zone.Core, SEED) > 60;
  /** The colours of the road `dist` measures the distance from, `half` wide each side, near (x, y), close up. */
  const paint = ([x, y]: [number, number], dist: (x: number, y: number) => number, half: number) => {
    const seen = { yellow: 0, white: 0 };
    for (let dy = -12; dy < 12; dy += 0.1) {
      for (let dx = -12; dx < 12; dx += 0.1) {
        if (dist(x + dx, y + dy) >= half - 1.5) continue;
        const c = baseColor(x + dx, y + dy, SEED, 0.1);
        if (yellow(c)) seen.yellow++;
        else if (white(c)) seen.white++;
      }
    }
    return seen;
  };

  it('have lane lines painted down the inner ring road, the A-roads and the avenues, not only the high streets', () => {
    let ring: [number, number] | null = null;
    for (let a = 0.3; !ring && a < 6.3; a += 0.137) if (clear(ringAt(a))) ring = ringAt(a);
    expect(ring).not.toBeNull();
    const ringPaint = paint(ring!, (x, y) => ringDistance(x, y, ir), 13);
    expect(ringPaint.yellow).toBeGreaterThan(50);
    expect(ringPaint.white).toBeGreaterThan(50);

    let town: [number, number] | null = null;
    let country: [number, number] | null = null;
    let radialDist: ((x: number, y: number) => number) | null = null;
    let countryDist: ((x: number, y: number) => number) | null = null;
    for (const rad of P.radials) {
      if (rad.highway) continue;
      const dist = (x: number, y: number) => radialDistance(x, y, rad, ir);
      for (let along = rad.startAlong + 600; along < 40_000 && !(town && country); along += 97) {
        const p = across(dist, rad.c, rad.s, along, -rad.maxAcross, rad.maxAcross);
        if (!p || !clear(p)) continue;
        if (blockZone(...blockOf(...p), SEED) === Zone.Rural) {
          if (!country) [country, countryDist] = [p, dist];
        } else if (!town) {
          [town, radialDist] = [p, dist];
        }
      }
    }
    expect(town).not.toBeNull();
    const townPaint = paint(town!, radialDist!, 13);
    expect(townPaint.yellow).toBeGreaterThan(50);
    expect(townPaint.white).toBeGreaterThan(50);
    // Out in the country they're one lane each way, with just the line down the middle.
    expect(country).not.toBeNull();
    const countryPaint = paint(country!, countryDist!, 6.5);
    expect(countryPaint.yellow).toBeGreaterThan(50);
    expect(countryPaint.white).toBe(0);

    let avenue: [number, number] | null = null;
    let avenueDist: ((x: number, y: number) => number) | null = null;
    for (const cr of P.crosses) {
      const dist = (x: number, y: number) => crossDistance(x, y, cr, ir);
      for (let along = -cr.maxAlong + 200; !avenue && along < cr.maxAlong; along += 113) {
        const p = across(dist, cr.c, cr.s, along, cr.off - 520, cr.off + 520);
        if (p && clear(p)) [avenue, avenueDist] = [p, dist];
      }
    }
    expect(avenue).not.toBeNull();
    const avenuePaint = paint(avenue!, avenueDist!, 12);
    expect(avenuePaint.yellow).toBeGreaterThan(50);
    expect(avenuePaint.white).toBeGreaterThan(50);
  });

  /** Where the ring road crosses a high street, at an angle whose sine is between `lo` and `hi`. */
  const ringCrossing = (lo: number, hi: number): [number, number] | null => {
    for (let a = 0.3; a < 6.3; a += 0.0005) {
      const [x, y] = ringAt(a);
      if (corridorAt(x, y, SEED) !== Hw.None || isWater(x, y, SEED)) continue;
      // The ring runs at right angles to its radius, near enough.
      const sin = arterialDistX(x, SEED) < 0.5 ? Math.abs(Math.sin(a)) : arterialDistY(y, SEED) < 0.5 ? Math.abs(Math.cos(a)) : -1;
      if (sin >= lo && sin <= hi) return [x, y];
    }
    return null;
  };
  /** White paint on the major roads near (x, y), where it's `from` to `to` metres past the edge of the road crossed. */
  const paintNearJunction = ([x, y]: [number, number], r: number, from: number, to: number) => {
    let n = 0;
    for (let dy = -r; dy < r; dy += 0.1) {
      for (let dx = -r; dx < r; dx += 0.1) {
        const zone = blockZone(...blockOf(x + dx, y + dy), SEED);
        if (!arterialLaneAt(x + dx, y + dy, zone, SEED) || arterialLane.gap < from || arterialLane.gap >= to) continue;
        if (white(baseColor(x + dx, y + dy, SEED, 0.1))) n++;
      }
    }
    return n;
  };

  it('meet at junctions with a clear box and a zebra crossing on each arm, as the streets do', () => {
    let at: [number, number] | null = null;
    for (let bx = -30; !at && bx < 30; bx++) {
      for (let by = -30; !at && by < 30; by++) {
        const [x, y] = [bx * BLOCK, by * BLOCK];
        if (arterialDistX(x, SEED) < 1 && arterialDistY(y, SEED) < 1 && clear2([x, y])) at = [x, y];
      }
    }
    expect(at).not.toBeNull();
    const [x, y] = at!;
    // The box in the middle, and the strip round it, are clear: no lines run through.
    for (let dy = -11.6; dy < 11.6; dy += 0.1) {
      for (let dx = -11.6; dx < 11.6; dx += 0.1) {
        const c = baseColor(x + dx, y + dy, SEED, 0.1);
        expect(yellow(c) || white(c)).toBe(false);
      }
    }
    // Then a zebra crossing on each arm, and the lines resume beyond it.
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let stripes = 0;
      let centre = 0;
      for (let along = 11.9; along < 25; along += 0.05) {
        for (let a = -10; a < 10; a += 0.05) {
          const c = baseColor(x + ux * along + uy * a, y + uy * along + ux * a, SEED, 0.1);
          if (along < 13.95 && white(c)) stripes++;
          if (along >= 14.6 && yellow(c)) centre++;
          if (along >= 14.05 && along < 14.45) expect(yellow(c) || white(c)).toBe(false);
        }
      }
      expect(stripes).toBeGreaterThan(200);
      expect(centre).toBeGreaterThan(20);
    }
  });

  it('paint a zebra crossing across a side street just short of a curved road it runs into', () => {
    let crossing: [number, number] | null = null;
    for (let a = 0.3; !crossing && a < 6.3; a += 0.0005) {
      const [x, y] = ringAt(a);
      const gx = Math.abs(x - Math.round(x / BLOCK) * BLOCK);
      const gy = Math.abs(y - Math.round(y / BLOCK) * BLOCK);
      // A street, not a high street, met at a good wide angle.
      const ok = (gx < 0.5 && arterialDistX(x, SEED) > 60 && Math.abs(Math.sin(a)) > 0.8) ||
        (gy < 0.5 && arterialDistY(y, SEED) > 60 && Math.abs(Math.cos(a)) > 0.8);
      if (ok && corridorAt(x, y, SEED) === Hw.None && !isWater(x, y, SEED) && blockZone(...blockOf(x, y), SEED) !== Zone.Rural) {
        crossing = [x, y];
      }
    }
    expect(crossing).not.toBeNull();
    const [x, y] = crossing!;
    let stripes = 0;
    let nearer = 0;
    for (let dy = -25; dy < 25; dy += 0.1) {
      for (let dx = -25; dx < 25; dx += 0.1) {
        if (!onStreet(x + dx, y + dy, SEED)) continue;
        const zone = blockZone(...blockOf(x + dx, y + dy), SEED);
        const gap = majorRoadGap(x + dx, y + dy, zone, SEED);
        if (gap < 0) continue;
        const c = baseColor(x + dx, y + dy, SEED, 0.1);
        if (!white(c)) continue;
        if (gap >= 0.8 && gap < 3) stripes++;
        else if (gap < 0.8) nearer++;
      }
    }
    expect(stripes).toBeGreaterThan(100);
    expect(nearer).toBe(0);
  });

  it('leave a junction plain where two roads meet at too narrow an angle for a crossing', () => {
    const narrow = ringCrossing(0.15, 0.4);
    expect(narrow).not.toBeNull();
    expect(paintNearJunction(narrow!, 40, 0.8, 3)).toBe(0);
    // Nothing is painted in the middle either.
    const [x, y] = narrow!;
    for (let dy = -4; dy < 4; dy += 0.1) {
      for (let dx = -4; dx < 4; dx += 0.1) {
        const c = baseColor(x + dx, y + dy, SEED, 0.1);
        expect(yellow(c) || white(c)).toBe(false);
      }
    }
    // Where they meet at a wider angle, there are crossings.
    const wide = ringCrossing(0.6, 1);
    expect(wide).not.toBeNull();
    expect(paintNearJunction(wide!, 40, 0.8, 3)).toBeGreaterThan(200);
  });
});
