import { describe, expect, it } from 'vitest';
import {
  BLOCK, Cover, Hw, Zone, bigPark, blockInfo, blockZone, buildingAt, corridorAt, coverAt, curvedRoadMargin, hw,
  isPaved, isWater, motorwayCloverleaves, motorwayJunctions, onStreet, yardEdge,
} from '../src/world/city';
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
