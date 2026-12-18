import { describe, expect, it } from 'vitest';
import type { Element } from '../src/core/elements';
import type { Hero } from '../src/core/generate';
import type { Power, PowerClass } from '../src/core/powers';
import { strings } from '../src/i18n';
import { placeName } from '../src/campaign/places';
import { battleScene, crimeOrder, planCrime } from '../src/campaign/scenes';
import type { ThreatSighting } from '../src/campaign/state';
import { NEUTRAL } from '../src/battle/types';
import { AIRPORT_SHARE, AIRPORT_TIER, AIRSIDE, CRIMES } from '../src/core/generate';
import { makeRng } from '../src/core/rng';
import {
  AIRPORT_L, AIRPORT_W, Ground, HANGAR_A0, HANGAR_A1, HANGAR_C0, PlanePart, RWY_A0, RWY_A1, RWY_C, STANDS, STAND_A0,
  STAND_STEP, STAND_STOP, TERM_A0, TERM_A1, airportBuildings, airportGround, airportSite, planeAt, toLocal, toWorld,
} from '../src/world/airport';
import {
  BLOCK, Cover, Part, RoomUse, Zone, blockAllDry, blockInfo, blockZone, buildingAt, buildingsInBlock,
  buildingsInRect, coverAt, hospitalSpot, hospitals, hqBlock, isPaved, isWater, onRing, onStreet, partAt, planOf, roomAt,
  type Building,
} from '../src/world/city';
import { createBattle, moveProfile } from '../src/battle/rules';
import { renderTile } from '../src/world/terrain';
import { findPath } from '../src/battle/nav';

const SEEDS = [1234, 42, 229, 645, 879, 1511];

let n = 0;
const P = (cls: PowerClass, rating: number, element: Element = '山'): Power => ({ id: `p${n++}`, cls, rating, element, desc: '' });
const H = (name: string, ...powers: Power[]): Hero => ({ id: `h${n++}`, name, bio: '', powers });

/**
 * Every floor cell of `b` is in exactly one room, and can be walked to from an outside door through floors and
 * doorways.
 */
function checkPlan(b: Building): void {
  const plan = planOf(b);
  const w = b.x1 - b.x0;
  const h = b.y1 - b.y0;
  const seen = new Uint8Array(w * h);
  const queue: number[] = [];
  for (const d of b.doors) {
    expect(onRing(b, d.x, d.y)).toBe(true);
    expect(partAt(b, d.x, d.y)).toBe(Part.Door);
    const i = (d.y - b.y0) * w + d.x - b.x0;
    if (!seen[i]) {
      seen[i] = 1;
      queue.push(i);
    }
  }
  while (queue.length) {
    const i = queue.pop()!;
    const x = i % w;
    const y = (i / w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const j = ny * w + nx;
      const p = plan.parts[j];
      if (seen[j] || (p !== Part.Floor && p !== Part.Door)) continue;
      seen[j] = 1;
      queue.push(j);
    }
  }
  let unreached = 0;
  for (let y = b.y0; y < b.y1; y++) {
    for (let x = b.x0; x < b.x1; x++) {
      const p = partAt(b, x, y);
      const inRooms = plan.rooms.filter((r) => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1).length;
      if (p === Part.Floor) {
        expect(inRooms).toBe(1);
        if (!seen[(y - b.y0) * w + x - b.x0]) unreached++;
      } else {
        expect(inRooms).toBe(0);
      }
    }
  }
  expect(unreached).toBe(0);
  if (plan.use) expect(plan.use.length).toBe(plan.rooms.length);
}

describe('hospitals', () => {
  it('puts several hospitals on dry city blocks, spread out and clear of the HQ', () => {
    for (const seed of SEEDS) {
      const list = hospitals(seed);
      expect(list.length).toBeGreaterThanOrEqual(6);
      const hq = hqBlock(seed);
      for (const hp of list) {
        expect(blockZone(hp.bx, hp.by, seed)).not.toBe(Zone.Rural);
        expect(blockAllDry(hp.bx, hp.by, seed)).toBe(true);
        expect(Math.hypot(hp.bx - hq.bx, hp.by - hq.by) * BLOCK).toBeGreaterThanOrEqual(2_500);
        for (const o of list) if (o !== hp) expect(Math.hypot(hp.bx - o.bx, hp.by - o.by) * BLOCK).toBeGreaterThanOrEqual(2_500);
      }
    }
  });

  it('lays each one out with a ward block, an emergency department and its ambulance bay', () => {
    for (const seed of SEEDS) {
      for (const hp of hospitals(seed)) {
        const info = blockInfo(hp.bx, hp.by, seed);
        expect(info.style).toBe('hospital');
        const wards = info.buildings.filter((b) => b.kind === 'hospital');
        expect(wards.length).toBe(2);
        const [main, ae] = wards;
        expect(main.height).toBeGreaterThan(ae.height);
        for (const b of wards) {
          expect(b.x0).toBeGreaterThanOrEqual(hp.bx * BLOCK);
          expect(b.x1).toBeLessThanOrEqual((hp.bx + 1) * BLOCK);
          expect(b.y0).toBeGreaterThanOrEqual(hp.by * BLOCK);
          expect(b.y1).toBeLessThanOrEqual((hp.by + 1) * BLOCK);
          checkPlan(b);
        }
        const uses = new Set(planOf(main).use);
        expect(uses.has(RoomUse.Ward) && uses.has(RoomUse.Corridor) && uses.has(RoomUse.Lobby)).toBe(true);
        expect(info.bays?.length).toBe(1);
        const bay = info.bays![0];
        const mid = { x: Math.floor((bay.x0 + bay.x1) / 2), y: Math.floor((bay.y0 + bay.y1) / 2) };
        expect(buildingAt(mid.x, mid.y, seed)).toBeNull();
        expect(isPaved(mid.x, mid.y, seed)).toBe(true);
        expect(info.parking.length).toBe(1);
      }
    }
  });

  it('has a green diamond on each roof, and a green helipad on the ward block', () => {
    const seed = SEEDS[0];
    const hp = hospitals(seed)[0];
    const [main, ae] = blockInfo(hp.bx, hp.by, seed).buildings.filter((b) => b.kind === 'hospital');
    // Is the roof green at a point? At a zoom close enough for the markings; the roofs are shaded, so roughly.
    const S = 0.25;
    const green = (x: number, y: number): boolean => {
      const buf = new Uint8ClampedArray(8 * 8 * 4);
      renderTile(buf, x - 4 * S, y - 4 * S, S, 8, seed, false);
      const i = (4 * 8 + 4) * 4;
      return buf[i + 1] > buf[i] + 40 && buf[i + 1] > buf[i + 2] + 30;
    };
    const mid = (b: Building) => ({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 });
    for (const b of [main, ae]) expect(green(mid(b).x, mid(b).y)).toBe(true);
    // Diamond-shaped: corners out along the axes, but not out on the diagonal, which is plain grey roof.
    const m = mid(main);
    expect(green(m.x + 6, m.y)).toBe(true);
    expect(green(m.x, m.y + 6)).toBe(true);
    expect(green(m.x + 6, m.y + 6)).toBe(false);
    // The helipad, at one end of the ward block, beside the lettering.
    const alongX = main.x1 - main.x0 >= main.y1 - main.y0;
    const off = Math.max(main.x1 - main.x0, main.y1 - main.y0) / 2 - Math.min(main.x1 - main.x0, main.y1 - main.y0) / 2 - 1;
    expect(green(alongX ? m.x + off + 1 : m.x + 1.5, alongX ? m.y + 1.5 : m.y + off + 1)).toBe(true);
  });

  it('hosts a fight inside a hospital', () => {
    const seed = SEEDS[0];
    const spot = hospitalSpot(hospitals(seed)[0]);
    const b = createBattle({ worldSeed: seed, seed: 3, center: spot, player: [{ hero: H('A', P('Blaster', 4)) }], enemy: [{ hero: H('B', P('Brute', 4)) }] });
    const main = buildingsInBlock(Math.floor(spot.x / BLOCK), Math.floor(spot.y / BLOCK), seed).find((bd) => bd.kind === 'hospital')!;
    const lobby = planOf(main).rooms[planOf(main).use!.indexOf(RoomUse.Lobby)];
    const ward = planOf(main).rooms[planOf(main).use!.lastIndexOf(RoomUse.Ward)];
    const from = { x: Math.floor((lobby.x0 + lobby.x1) / 2), y: Math.floor((lobby.y0 + lobby.y1) / 2) };
    const to = { x: Math.floor((ward.x0 + ward.x1) / 2), y: Math.floor((ward.y0 + ward.y1) / 2) };
    expect(b.city.cell(from.x, from.y).kind).toBe('floor');
    const path = findPath(b.city, moveProfile(b.units[0]), from, to, 500);
    expect(path).not.toBeNull();
    expect(path!.breaks.length).toBe(0);
    expect(roomAt(main, to.x, to.y)).toBe(planOf(main).rooms.indexOf(ward));
  });
});

describe('the airport', () => {
  it('sits on open, dry countryside out of town, with a road in', () => {
    for (const seed of SEEDS) {
      const ap = airportSite(seed)!;
      expect(ap).not.toBeNull();
      expect(Math.abs(ap.x0 % BLOCK)).toBe(0);
      expect(Math.abs(ap.y0 % BLOCK)).toBe(0);
      expect((ap.x1 - ap.x0) * (ap.y1 - ap.y0)).toBe(AIRPORT_L * AIRPORT_W);
      expect(Math.hypot((ap.x0 + ap.x1) / 2, (ap.y0 + ap.y1) / 2)).toBeGreaterThan(12_000);
      for (let x = ap.x0 + 50; x < ap.x1; x += BLOCK) {
        for (let y = ap.y0 + 50; y < ap.y1; y += BLOCK) {
          const bx = Math.floor(x / BLOCK);
          const by = Math.floor(y / BLOCK);
          expect(blockZone(bx, by, seed)).toBe(Zone.Rural);
          expect(blockAllDry(bx, by, seed)).toBe(true);
          expect(blockInfo(bx, by, seed).style).toBe('airport');
        }
      }
      // The road runs out from the gate to a trunk road or a street, over dry land and past no buildings.
      const r = ap.road!;
      expect(r).not.toBeNull();
      expect(buildingsInRect(r.x0, r.y0, r.x1 - 1, r.y1 - 1, seed).length).toBe(0);
      const long = r.x1 - r.x0 > r.y1 - r.y0;
      for (let t = 0; t < 1; t += 0.02) {
        const x = Math.floor(long ? r.x0 + t * (r.x1 - r.x0) : (r.x0 + r.x1) / 2);
        const y = Math.floor(long ? (r.y0 + r.y1) / 2 : r.y0 + t * (r.y1 - r.y0));
        expect(isWater(x, y, seed)).toBe(false);
        expect(isPaved(x, y, seed)).toBe(true);
        expect(onStreet(x, y, seed)).toBe(true);
      }
      // Wherever it ends, it ends on a road.
      const far = ap.x0 === r.x1 ? { x: r.x0, y: (r.y0 + r.y1) / 2 } : ap.x1 === r.x0 ? { x: r.x1 - 1, y: (r.y0 + r.y1) / 2 } : ap.y0 === r.y1 ? { x: (r.x0 + r.x1) / 2, y: r.y0 } : { x: (r.x0 + r.x1) / 2, y: r.y1 - 1 };
      expect(onStreet(Math.floor(far.x), Math.floor(far.y), seed)).toBe(true);
    }
  });

  it('has a paved runway and taxiways in mown grass, inside a fence with a gate', () => {
    for (const seed of SEEDS) {
      const ap = airportSite(seed)!;
      const at = (a: number, c: number) => {
        const [x0, y0] = toWorld(ap, a, c, a + 1, c + 1);
        return { x: x0, y: y0 };
      };
      const rwy = at((RWY_A0 + RWY_A1) / 2, RWY_C);
      expect(airportGround(rwy.x + 0.5, rwy.y + 0.5, seed)).toBe(Ground.Runway);
      expect(isPaved(rwy.x, rwy.y, seed)).toBe(true);
      expect(onStreet(rwy.x, rwy.y, seed)).toBe(true);
      expect(coverAt(rwy.x, rwy.y, seed)).toBe(Cover.None);
      const grass = at(RWY_A0 / 2, RWY_C + 100);
      expect(airportGround(grass.x + 0.5, grass.y + 0.5, seed)).toBe(Ground.Grass);
      expect(isPaved(grass.x, grass.y, seed)).toBe(false);
      expect(coverAt(grass.x, grass.y, seed)).toBe(Cover.None);
      // The fence runs along the straight middles of the site's edges, but for the gate, and rounds off its corners.
      const R = 100;
      let fence = 0;
      for (let x = ap.x0 + R; x < ap.x1 - R; x++) if (coverAt(x, ap.y0, seed) === Cover.Fence) fence++;
      for (let y = ap.y0 + R; y < ap.y1 - R; y++) if (coverAt(ap.x0, y, seed) === Cover.Fence) fence++;
      for (let x = ap.x0 + R; x < ap.x1 - R; x++) if (coverAt(x, ap.y1 - 1, seed) === Cover.Fence) fence++;
      for (let y = ap.y0 + R; y < ap.y1 - R; y++) if (coverAt(ap.x1 - 1, y, seed) === Cover.Fence) fence++;
      const straight = 2 * (ap.x1 - ap.x0) + 2 * (ap.y1 - ap.y0) - 8 * R;
      expect(fence).toBeGreaterThan(straight - 16);
      expect(fence).toBeLessThan(straight - 4);
      for (const [x, y] of [[ap.x0, ap.y0], [ap.x1 - 1, ap.y0], [ap.x0, ap.y1 - 1], [ap.x1 - 1, ap.y1 - 1]]) {
        expect(airportGround(x + 0.5, y + 0.5, seed)).toBe(Ground.None);
        // In along the diagonal, the fence comes round.
        let met = false;
        for (let d = 0; d < 40 && !met; d++) {
          const cx = x + (x === ap.x0 ? d : -d);
          const cy = y + (y === ap.y0 ? d : -d);
          met = coverAt(cx, cy, seed) === Cover.Fence;
        }
        expect(met).toBe(true);
      }
      // No trees or hedgerows on the airfield itself, only in the car park and out past the fence's corners.
      for (let i = 0; i < 400; i++) {
        const x = ap.x0 + 2 + ((i * 7919) % (ap.x1 - ap.x0 - 4));
        const y = ap.y0 + 2 + ((i * 104_729) % (ap.y1 - ap.y0 - 4));
        const g = airportGround(x + 0.5, y + 0.5, seed);
        if (g === Ground.None || g === Ground.Tree || g === Ground.Fence || g === Ground.Apron) continue;
        expect(coverAt(x, y, seed)).toBe(Cover.None);
      }
    }
  });

  it('builds a terminal of halls opening into each other, hangars, a fire station and a control tower', () => {
    for (const seed of SEEDS) {
      const ap = airportSite(seed)!;
      const list = airportBuildings(ap);
      const terminals = list.filter((b) => b.kind === 'terminal');
      expect(terminals.length).toBe((TERM_A1 - TERM_A0) / BLOCK);
      expect(list.filter((b) => b.kind === 'hangar').length).toBe(5);
      expect(list.filter((b) => b.kind === 'control').length).toBe(1);
      const built: Building[] = [];
      for (const ab of list) {
        const bd = buildingAt(Math.floor((ab.x0 + ab.x1) / 2), Math.floor((ab.y0 + ab.y1) / 2), seed);
        expect(bd).not.toBeNull();
        expect(bd!.kind).toBe(ab.kind);
        expect([bd!.x0, bd!.y0, bd!.x1, bd!.y1]).toEqual([ab.x0, ab.y0, ab.x1, ab.y1]);
        // Inside one block, as every building must be.
        expect(Math.floor(bd!.x0 / BLOCK)).toBe(Math.floor((bd!.x1 - 1) / BLOCK));
        expect(Math.floor(bd!.y0 / BLOCK)).toBe(Math.floor((bd!.y1 - 1) / BLOCK));
        checkPlan(bd!);
        built.push(bd!);
      }
      // Each hall's end doors meet the next one's, door to door through the two walls.
      const halls = built.filter((b) => b.kind === 'terminal');
      for (const a of halls) {
        for (const b of halls) {
          const ax = a.x1 === b.x0;
          const ay = a.y1 === b.y0;
          if (!ax && !ay) continue;
          const through = a.doors.filter((d) => (ax ? d.x === a.x1 - 1 : d.y === a.y1 - 1));
          expect(through.length).toBe(6);
          for (const d of through) expect(b.doors.some((e) => (ax ? e.x === b.x0 && e.y === d.y : e.y === b.y0 && e.x === d.x))).toBe(true);
        }
      }
    }
  });

  it('parks aircraft at the stands: solid fuselages to take cover behind, wings to walk under', () => {
    for (const seed of SEEDS) {
      const ap = airportSite(seed)!;
      /** What part of a parked aircraft world cell (x, y) is on. */
      const part = (x: number, y: number) => {
        const [a, c] = toLocal(ap, x + 0.5, y + 0.5);
        return planeAt(a, c, seed);
      };
      let parked = 0;
      for (let k = 0; k < STANDS; k++) {
        const a = STAND_A0 + k * STAND_STEP;
        // On the centreline 10 m back from the stop bar: on the fuselage, if anything's parked here.
        const [x, y] = toWorld(ap, a, STAND_STOP - 10, a + 1, STAND_STOP - 9);
        if (coverAt(x, y, seed) !== Cover.Aircraft) {
          expect(part(x, y)).toBe(PlanePart.None);
          continue;
        }
        parked++;
        expect(isPaved(x, y, seed)).toBe(true);
        // Out to one side, somewhere under the wing, there's nothing in the way.
        let wing = 0;
        for (let c = STAND_STOP; c > STAND_STOP - 64; c--) {
          const [wx, wy] = toWorld(ap, a + 9, c, a + 10, c + 1);
          if (part(wx, wy) !== PlanePart.Wing) continue;
          wing++;
          expect(coverAt(wx, wy, seed)).toBe(Cover.None);
          expect(isPaved(wx, wy, seed)).toBe(true);
        }
        expect(wing).toBeGreaterThan(2);
      }
      expect(parked).toBeGreaterThan(2);
    }
  });

  it('is what the news calls the place', () => {
    const seed = SEEDS[0];
    const ap = airportSite(seed)!;
    expect(placeName((ap.x0 + ap.x1) / 2, (ap.y0 + ap.y1) / 2, seed)).toBe(strings.places.airport);
    expect(placeName(ap.x0 - 3_000, ap.y0 - 3_000, seed)).not.toBe(strings.places.airport);
  });

  it('has crews smuggling supertech, robbing airfreight, stealing parts and worse out on the apron, among the parked aircraft', () => {
    const airside = CRIMES.filter((k) => AIRSIDE.has(k.venue));
    expect(airside.map((k) => k.id).sort()).toEqual(['freight', 'meat', 'parts', 'smuggling', 'travel']);
    expect(CRIMES.find((k) => k.id === 'parts')!.venue).toBe('hangars');
    expect(CRIMES.find((k) => k.id === 'travel')!.venue).toBe('gates');
    for (const seed of SEEDS) {
      const ap = airportSite(seed)!;
      const rng = makeRng(seed);
      for (const k of airside) {
        for (let i = 0; i < 3; i++) {
          // Wherever the crew works from: there's only the one airport.
          const p = planCrime(seed, rng, { x: 0, y: 0 }, k.id);
          expect(p.crime.id).toBe(k.id);
          expect(airportGround(p.at.x + 0.5, p.at.y + 0.5, seed)).toBe(Ground.Apron);
          expect(buildingAt(p.at.x, p.at.y, seed)).toBeNull();
          expect(coverAt(p.at.x, p.at.y, seed)).toBe(Cover.None);
          expect(placeName(p.at.x, p.at.y, seed)).toBe(strings.places.airport);
          expect(p.civilians).toBeGreaterThanOrEqual(k.count[0]);
          expect(p.civilians).toBeLessThanOrEqual(k.count[1]);
          // At the gates, between the airliners in front of the terminal; round the hangars, beside their doors.
          const [a, c] = toLocal(ap, p.at.x + 0.5, p.at.y + 0.5);
          const gates = a >= TERM_A0 && a < TERM_A1 && Math.abs(c - (STAND_STOP - 20)) < 2;
          const hangars = a >= HANGAR_A0 && a < HANGAR_A1 && Math.abs(c - (HANGAR_C0 - 22)) < 2;
          expect(gates || hangars).toBe(true);
          if (k.venue === 'gates') expect(gates).toBe(true);
          if (k.venue === 'hangars') expect(hangars).toBe(true);
        }
      }
    }
    // The airport gets a fixed share of the jobs, split evenly between parts thefts, airfreight robberies and
    // smuggling, with the meat and the travel restrictions 1% as likely as any of those, as truffle thefts are in town.
    const order = makeRng(4);
    const first = new Map<string, number>();
    const M = 400_000;
    for (let i = 0; i < M; i++) {
      const id = crimeOrder(order)[0].id;
      first.set(id, (first.get(id) ?? 0) + 1);
    }
    const airport = airside.reduce((n, k) => n + (first.get(k.id) ?? 0), 0);
    expect(airport / M).toBeGreaterThan(AIRPORT_SHARE * 0.95);
    expect(airport / M).toBeLessThan(AIRPORT_SHARE * 1.05);
    for (const id of ['parts', 'freight', 'smuggling']) {
      expect((first.get(id) ?? 0) / airport).toBeGreaterThan(0.29);
      expect((first.get(id) ?? 0) / airport).toBeLessThan(0.37);
    }
    for (const id of ['meat', 'travel']) {
      expect(first.get(id) ?? 0).toBeGreaterThan(10);
      expect((first.get(id) ?? 0) / airport).toBeLessThan(0.01);
    }
    // And they do happen there, from a crew working in town, if it's big enough to take the airport on.
    const seed = SEEDS[0];
    const rng = makeRng(3);
    const N = 10_000;
    const share = (crew: Hero[]) => {
      let there = 0;
      for (let i = 0; i < N; i++) if (AIRSIDE.has(planCrime(seed, rng, { x: 2_000, y: -1_500 }, undefined, crew).crime.venue)) there++;
      return there / N;
    };
    const big = share([H('Titan', P('Brute', AIRPORT_TIER))]);
    expect(big).toBeGreaterThan(AIRPORT_SHARE * 0.75);
    expect(big).toBeLessThan(AIRPORT_SHARE * 1.25);
    expect(share([H('Bruiser', P('Brute', AIRPORT_TIER - 1))])).toBe(0);
    // The fight is out on the apron, with a customs officer caught up in it who runs for it rather than being held.
    const p = planCrime(seed, makeRng(9), { x: 0, y: 0 }, 'smuggling');
    const s = { id: 'smug', kind: 'threat', x: p.at.x, y: p.at.y, act: 'smuggling', crime: p.crime.text, civilians: 2 } as unknown as ThreatSighting;
    const scene = battleScene(s)!;
    expect(scene.indoors).toBe(false);
    expect(scene.held).toBe(false);
    expect(scene.label).toBe('the apron');
    expect(scene.civilians[0]).toBe('Customs officer');
    expect(scene.brief).toContain('smuggling supertech');
    const b = createBattle({ worldSeed: seed, seed: 5, center: p.at, player: [{ hero: H('A', P('Blaster', 4)) }], enemy: [{ hero: H('B', P('Blaster', 4)) }, { hero: H('C', P('Brute', 3)) }], scene });
    const civilians = b.units.filter((u) => u.team === NEUTRAL);
    expect(civilians.length).toBe(2);
    expect(civilians.map((u) => u.name)).toContain('Customs officer');
    for (const u of b.units) {
      expect(isWater(u.x, u.y, seed)).toBe(false);
      expect(buildingAt(u.x, u.y, seed)).toBeNull();
    }
    // Enforcing travel restrictions: passengers held at the gates.
    const t = planCrime(seed, makeRng(10), { x: 0, y: 0 }, 'travel');
    const ts = { id: 'trav', kind: 'threat', x: t.at.x, y: t.at.y, act: 'travel', crime: t.crime.text, civilians: 3 } as unknown as ThreatSighting;
    const travel = battleScene(ts)!;
    expect(travel.held).toBe(true);
    expect(travel.label).toBe('the gates');
    expect(travel.civilians[0]).toBe('Passenger');
    expect(travel.brief).toContain('enforcing travel restrictions (3 hostages)');
  });

  it('hosts a fight on the apron', () => {
    const seed = SEEDS[0];
    const ap = airportSite(seed)!;
    const [x0, y0] = toWorld(ap, 1_800, 450, 1_801, 451);
    const b = createBattle({ worldSeed: seed, seed: 5, center: { x: x0, y: y0 }, player: [{ hero: H('A', P('Blaster', 4)) }], enemy: [{ hero: H('B', P('Blaster', 4)) }] });
    expect(b.units.length).toBe(2);
    for (const u of b.units) expect(isWater(u.x, u.y, seed)).toBe(false);
  });
});
