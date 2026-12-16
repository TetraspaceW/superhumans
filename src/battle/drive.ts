// Vehicles have momentum. A round lasts a few seconds, and in that time a vehicle can only speed up, slow down and
// turn so much: it accelerates a few metres a second every second, brakes a bit harder than that, and can't turn
// any tighter than its grip allows at the speed it's going (nor, on wheels, tighter than its steering lock). So
// where it can be when the round ends depends on how fast it's going, and which way, when the round starts.
//
// That's worked out by simulating it. The round is cut into half-second steps, and at each one the driver can
// brake, hold or accelerate, and steer hard left, straight or hard right. Every combination is followed, those
// that end up in the same place pointing the same way at the same speed are merged, and those that run into a
// building are dropped. What's left is every place the vehicle could be at the end of the round, how fast it's
// going there, and how it got there.

import { ROUND_SECONDS } from '../core/scale';
import { topSpeed, type VehicleKind } from '../core/vehicles';
import { stepCost, type MoveProfile } from './nav';
import type { CityState } from './structures';
import type { P } from './types';

/**
 * Where a vehicle is, in metres (the middle of cell (x, y) is at x + 0.5, y + 0.5), which way it's pointing, and how
 * fast it's going that way in m/s (negative in reverse).
 */
export interface Pose {
  x: number;
  y: number;
  h: number;
  v: number;
}

/** Seconds in a step of the simulation. */
const DT = 0.5;
const STEPS = Math.round(ROUND_SECONDS / DT);
/** Headings closer than this many to the circle count as the same, when merging. */
const HEADINGS = 24;
/** How far apart the points along a path are checked against the buildings, in metres. */
const SAMPLE = 0.7;
/** Slower than this, it's stopped: an aircraft has set down, and anyone can step in or out. */
export const STOPPED = 0.5;
/** A car with nobody in it rolls to a stop at this rate, in m/s². */
export const COAST = 1.5;

/** What the ground is like for a vehicle: 0 it can't go there, 1 a road, 2 rough going (grass, a flood) at half speed. */
export class Terrain {
  private city: CityState;
  private prof: MoveProfile;
  private codes: Int8Array;
  private x0: number;
  private y0: number;
  private size: number;

  constructor(city: CityState, prof: MoveProfile, around: P, radius: number) {
    this.city = city;
    this.prof = prof;
    const r = Math.ceil(radius) + 4;
    this.size = 2 * r + 1;
    this.x0 = around.x - r;
    this.y0 = around.y - r;
    this.codes = new Int8Array(this.size * this.size).fill(-1);
  }

  /** The ground at the point (x, y), in metres. */
  at(x: number, y: number): number {
    const cx = Math.floor(x);
    const cy = Math.floor(y);
    const i = cx - this.x0;
    const j = cy - this.y0;
    if (i < 0 || j < 0 || i >= this.size || j >= this.size) return this.code(cx, cy);
    const k = j * this.size + i;
    if (this.codes[k] < 0) this.codes[k] = this.code(cx, cy);
    return this.codes[k];
  }

  private code(cx: number, cy: number): number {
    const c = stepCost(this.city, this.prof, cx, cy);
    return c === 0 ? 0 : c > 1 ? 2 : 1;
  }
}

/** Speed after a step with the pedal down (1), held (0) or on the brake (−1: once it's stopped, that's reverse). */
function nextSpeed(k: VehicleKind, v: number, pedal: number, rough: boolean, coast: number): number {
  let w = v;
  if (coast) w = Math.sign(v) * Math.max(0, Math.abs(v) - coast * DT);
  else if (pedal > 0) w = v < 0 ? Math.min(0, v + k.brake * DT) : v + k.accel * DT;
  else if (pedal < 0) w = v > 0 ? Math.max(0, v - k.brake * DT) : Math.max(-k.reverse, v - (k.accel / 2) * DT);
  // Faster than its top speed (half that on rough going, and less once it's shot up), it slows down to it.
  const top = rough ? topSpeed(k) / 2 : topSpeed(k);
  if (Math.abs(w) > top) w = Math.sign(w) * Math.max(top, Math.abs(v) - (k.brake / 2) * DT);
  return w;
}

/**
 * One step from `p` with the pedal and the steering where they are. Returns where it ends up, or null if it would
 * run into something on the way; or with `crash`, where it stopped when it did, and how fast it was going (`hit`).
 * Points along the way go into `out`, in cell coordinates like everyone else's paths.
 */
function step(
  k: VehicleKind, p: Pose, pedal: number, steer: number, coast: number, ground: Terrain | null, out?: P[], crash = false,
): (Pose & { hit?: number }) | null {
  const rough = !!ground && ground.at(p.x, p.y) === 2;
  const v1 = nextSpeed(k, p.v, pedal, rough, coast);
  const vm = (p.v + v1) / 2;
  const ds = vm * DT;
  // On wheels the tightest turn is the steering lock, or at speed whatever the tyres can hold; an aircraft banks
  // as hard as it can take, or slowly enough, turns on the spot.
  const dh = k.air
    ? steer * Math.min(k.yaw, k.grip / Math.max(Math.abs(vm), 0.1)) * DT
    : steer * Math.min(1 / k.turnRadius, k.grip / Math.max(vm * vm, 0.01)) * ds;
  const n = Math.max(1, Math.ceil(Math.abs(ds) / SAMPLE));
  let x = p.x;
  let y = p.y;
  for (let i = 1; i <= n; i++) {
    const h = p.h + dh * ((i - 0.5) / n);
    const nx = x + (Math.cos(h) * ds) / n;
    const ny = y + (Math.sin(h) * ds) / n;
    if (ground && !ground.at(nx, ny)) {
      if (!crash) return null;
      return { x, y, h: p.h + dh * ((i - 1) / n), v: 0, hit: Math.abs(p.v + ((v1 - p.v) * (i - 1)) / n) };
    }
    x = nx;
    y = ny;
    if (out && (i === n || i % 3 === 0)) out.push({ x: x - 0.5, y: y - 0.5 });
  }
  return { x, y, h: p.h + dh, v: v1 };
}

/** Everywhere a vehicle could get to in a round, and how. */
export interface Reach {
  kind: VehicleKind;
  start: Pose;
  ground: Terrain | null;
  /**
   * Every pose the search went through (see `poseAt`): where it was, which way it was pointing, how fast it was
   * going, the pose before it and the controls that led there.
   */
  xs: Float64Array;
  ys: Float64Array;
  hs: Float64Array;
  vs: Float64Array;
  from: Int32Array;
  how: Uint8Array;
  /** The poses the round can end at. */
  ends: number[];
}

/** Pose `i` of a search. */
export const poseAt = (r: Reach, i: number): Pose => ({ x: r.xs[i], y: r.ys[i], h: r.hs[i], v: r.vs[i] });

/** A copy of `a` with room for `n` entries. */
function grown<T extends Float64Array | Int32Array | Uint8Array>(a: T, n: number): T {
  const b = new (a.constructor as new (n: number) => T)(n);
  b.set(a);
  return b;
}

const PEDALS = [-1, 0, 1];
const STEERS = [-1, 0, 1];

/**
 * The poses merged so far in one step of the search, by which few metres (more at speed) they're in, which way
 * they're pointing and how fast they're going. An open-addressed hash set of (place, heading and speed) pairs, kept
 * between searches and stamped per step so it never needs clearing.
 */
class Merged {
  private slots = 1 << 14;
  private keys = new Int32Array(2 * this.slots);
  private stamps = new Int32Array(this.slots);
  private stamp = 0;
  private size = 0;

  clear(): void {
    this.stamp++;
    this.size = 0;
  }

  /** Add the bucket at place `at`, heading and speed `hv`; false if it was already there. */
  add(at: number, hv: number): boolean {
    if (2 * (this.size + 1) > this.slots) this.grow();
    const mask = this.slots - 1;
    let s = (Math.imul(at, 0x9e3779b1) ^ Math.imul(hv, 0x85ebca77)) & mask;
    while (this.stamps[s] === this.stamp) {
      if (this.keys[2 * s] === at && this.keys[2 * s + 1] === hv) return false;
      s = (s + 1) & mask;
    }
    this.stamps[s] = this.stamp;
    this.keys[2 * s] = at;
    this.keys[2 * s + 1] = hv;
    this.size++;
    return true;
  }

  private grow(): void {
    const { keys, stamps, stamp } = this;
    this.slots *= 2;
    this.keys = new Int32Array(2 * this.slots);
    this.stamps = new Int32Array(this.slots);
    this.size = 0;
    for (let s = 0; s < stamps.length; s++) if (stamps[s] === stamp) this.add(keys[2 * s], keys[2 * s + 1]);
  }
}
const merged = new Merged();

/** How far from a pose going at `v` the search might have merged another one: how far off it might end up. */
export const slackAt = (v: number): number => Math.max(0.5, (Math.abs(v) * DT) / 4);

/**
 * Everywhere `k`, starting at `start`, could be when the round is over. `ground` is null for aircraft.
 *
 * This is `step` taken from every pose with every pedal and steering, written out so that what the steps from one
 * pose share is only worked out once, and nothing is allocated for a step that ends up merged with another.
 */
export function reachOf(k: VehicleKind, start: Pose, ground: Terrain | null): Reach {
  let xs = new Float64Array(4096);
  let ys = new Float64Array(4096);
  let hs = new Float64Array(4096);
  let vs = new Float64Array(4096);
  let from = new Int32Array(4096);
  let how = new Uint8Array(4096);
  xs[0] = start.x;
  ys[0] = start.y;
  hs[0] = start.h;
  vs[0] = start.v;
  from[0] = -1;
  let count = 1;
  const vq = Math.max(1, topSpeed(k) / 16);
  const arc = (2 * Math.PI) / HEADINGS;
  // Heading straight on, every point along a step is at the same heading: remember its sine and cosine.
  let lh = NaN;
  let cos = 1;
  let sin = 0;
  let layer = [0];
  for (let s = 0; s < STEPS; s++) {
    merged.clear();
    const next: number[] = [];
    for (const i of layer) {
      const px = xs[i];
      const py = ys[i];
      const ph = hs[i];
      const pv = vs[i];
      const rough = !!ground && ground.at(px, py) === 2;
      for (const pedal of PEDALS) {
        const v1 = nextSpeed(k, pv, pedal, rough, 0);
        const vm = (pv + v1) / 2;
        const ds = vm * DT;
        const lock = k.air ? Math.min(k.yaw, k.grip / Math.max(Math.abs(vm), 0.1)) : Math.min(1 / k.turnRadius, k.grip / Math.max(vm * vm, 0.01));
        const n = Math.max(1, Math.ceil(Math.abs(ds) / SAMPLE));
        // Which poses count as the same: the same few metres (more at speed), heading and speed.
        const bs = slackAt(v1) * 2;
        const vb = Math.round(v1 / vq) + 512;
        for (const steer of STEERS) {
          const dh = k.air ? steer * lock * DT : steer * lock * ds;
          let x = px;
          let y = py;
          if (!ground) {
            if (Math.abs(dh) < 1e-9) {
              if (ph !== lh) {
                lh = ph;
                cos = Math.cos(ph);
                sin = Math.sin(ph);
              }
              x = px + cos * ds;
              y = py + sin * ds;
            } else {
              const r = ds / dh;
              x = px + r * (Math.sin(ph + dh) - Math.sin(ph));
              y = py + r * (Math.cos(ph) - Math.cos(ph + dh));
            }
          } else {
            let j = 1;
            for (; j <= n; j++) {
              const h = ph + dh * ((j - 0.5) / n);
              if (h !== lh) {
                lh = h;
                cos = Math.cos(h);
                sin = Math.sin(h);
              }
              const nx = x + (cos * ds) / n;
              const ny = y + (sin * ds) / n;
              if (!ground.at(nx, ny)) break;
              x = nx;
              y = ny;
            }
            if (j <= n) continue;
          }
          const h = ph + dh;
          const bx = Math.floor((x - start.x) / bs) + 4096;
          const by = Math.floor((y - start.y) / bs) + 4096;
          const hb = ((Math.round(h / arc) % HEADINGS) + HEADINGS) % HEADINGS;
          if (!merged.add(bx * 8192 + by, hb * 1024 + vb)) continue;
          if (count === xs.length) {
            xs = grown(xs, 2 * count);
            ys = grown(ys, 2 * count);
            hs = grown(hs, 2 * count);
            vs = grown(vs, 2 * count);
            from = grown(from, 2 * count);
            how = grown(how, 2 * count);
          }
          xs[count] = x;
          ys[count] = y;
          hs[count] = h;
          vs[count] = v1;
          from[count] = i;
          how[count] = (pedal + 1) * 3 + steer + 1;
          next.push(count++);
        }
      }
    }
    layer = next;
  }
  return { kind: k, start, ground, xs, ys, hs, vs, from, how, ends: layer };
}

/** The way it went to end up at pose `i`, as points from where it started. */
export function pathTo(r: Reach, i: number): P[] {
  const chain: number[] = [];
  for (let j = i; j > 0; j = r.from[j]) chain.push(j);
  chain.reverse();
  const out: P[] = [{ x: r.start.x - 0.5, y: r.start.y - 0.5 }];
  let p = r.start;
  for (const j of chain) {
    step(r.kind, p, Math.floor(r.how[j] / 3) - 1, (r.how[j] % 3) - 1, 0, r.ground, out);
    p = poseAt(r, j);
  }
  return out;
}

/**
 * Where it goes with nobody steering: straight on at the same speed, or, with nobody aboard, slowing down by
 * itself at `coast` m/s², until the round is over or it runs into something. `hit` is how fast it was going if so.
 */
export function rideOn(k: VehicleKind, start: Pose, ground: Terrain | null, coast: number): { pose: Pose; path: P[]; hit: number } {
  const path: P[] = [{ x: start.x - 0.5, y: start.y - 0.5 }];
  let p: Pose = start;
  for (let s = 0; s < STEPS && p.v !== 0; s++) {
    const q = step(k, p, 0, 0, coast, ground, path, true)!;
    if (q.hit !== undefined) return { pose: { x: q.x, y: q.y, h: q.h, v: 0 }, path, hit: q.hit };
    p = q;
  }
  return { pose: p, path, hit: 0 };
}

/** How far it takes to stop from `v`. */
export const stoppingDistance = (k: VehicleKind, v: number): number => (v * v) / (2 * k.brake);
