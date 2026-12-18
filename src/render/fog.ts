// Fog of war: shades everywhere the selected unit (or squad) couldn't spot a tier-3 superhuman (no Stranger rating,
// on the ground). Distinguishes full sight (bright: direct visual, Thinker pinpointing, Master's drones/minions,
// linked Thinker callouts, glare) from heard-only (light tint: earshot through walls, or nearby non-Thinker shouts)
// and unseen (dark fog), with identical visibility semantics across all zoom levels.

import { REGION_HALF, cheb, signatureRange } from '../core/scale';
import { FIELD_INFO, groundBlocksSight, inField, outline, rockAt, type Field } from '../battle/fields';
import { skyClear } from '../battle/nav';
import { PINPOINT, SHOUT_RANGE, airborne, isAlly, unitStats, vehicleOf } from '../battle/rules';
import type { CityState } from '../battle/structures';
import type { Battle, P, Unit } from '../battle/types';
import { COVER_HP, Cover, buildingAt, buildingsInRect, coverAt, onRing } from '../world/city';
import type { Playback } from '../ui/battlePlayback';
import type { Camera } from './camera';

/** Reference target: a tier-3 superhuman (or armed goon), unhidden, on the ground. */
export const T3_SIGNATURE = signatureRange(3);
export const T3_HEARING = 8 + 0.03 * T3_SIGNATURE;

/** Cell visibility levels in the fog grid. */
export const FOG_UNSEEN = 0;
export const FOG_HEARD = 1;
export const FOG_SEEN = 2;

const FOG_R = 6;
const FOG_G = 10;
const FOG_B = 20;
const FOG_A = 112;
const HEARD_R = 8;
const HEARD_G = 14;
const HEARD_B = 28;
const HEARD_A = 54;
const FOG_CSS = `rgba(${FOG_R},${FOG_G},${FOG_B},${(FOG_A / 255).toFixed(3)})`;
const HEARD_CSS = `rgba(${HEARD_R},${HEARD_G},${HEARD_B},${(HEARD_A / 255).toFixed(3)})`;
/** Endian-safe packed RGBA pixels for the fog ImageData buffer. */
const FOG_U32 = new Uint32Array(new Uint8Array([FOG_R, FOG_G, FOG_B, FOG_A]).buffer)[0];
const HEARD_U32 = new Uint32Array(new Uint8Array([HEARD_R, HEARD_G, HEARD_B, HEARD_A]).buffer)[0];
const MASK_U32 = 0xffffffff;

/** Fallback zoom threshold (metres per pixel) if caller doesn't pass `plans` from `MapView.plans()`. */
const GRID_MPP = 0.45;
/** Radius (metres) scanned with exact 1 m shadowcasting when building a visibility polygon; open wedges continue via rays. */
const EXACT_FAN_R = 128;

/**
 * Octants in counter-clockwise angular order `[0..2π)` around `(ox, oy)`.
 * Each entry is `[xx, xy, yx, yy, asc]` mapping `(row, col)` to `(ox + col * xx + row * xy, oy + col * yx + row * yy)`.
 * `asc` is true when slope `0 -> 1` moves CCW (so decreasing-slope shadowcast output is reversed for CCW winding).
 */
const FAN_OCTANTS: readonly [number, number, number, number, boolean][] = [
  [0, 1, 1, 0, true],
  [1, 0, 0, 1, false],
  [-1, 0, 0, 1, true],
  [0, -1, 1, 0, false],
  [0, -1, -1, 0, true],
  [-1, 0, 0, -1, false],
  [1, 0, 0, -1, true],
  [0, 1, -1, 0, false],
];

const OCTANTS: readonly [number, number, number, number][] = [
  [1, 0, 0, 1],
  [0, 1, 1, 0],
  [0, -1, 1, 0],
  [-1, 0, 0, 1],
  [-1, 0, 0, -1],
  [0, -1, -1, 0],
  [0, 1, -1, 0],
  [1, 0, 0, -1],
];

export interface FogObserver {
  x: number;
  y: number;
  /** Detection range (Chebyshev, in metres) for a tier-3 superhuman. */
  detect: number;
  /** Thinker pinpointing range through walls (0 for non-Thinkers); grants full sight (`FOG_SEEN`). */
  pinpoint: number;
  /** Hearing range through walls; grants heard-only (`FOG_HEARD`). */
  hear: number;
  /** Riding in an aircraft: sees over walls and cover, blocked only by roofs, trees and mist. */
  aloft: boolean;
  /** If true, this observer's visual/pinpoint sight only grants `FOG_HEARD` (e.g. a nearby non-Thinker shouting). */
  heardOnly?: boolean;
}

function unitPos(b: Battle, u: Unit, playback?: Playback): { x: number; y: number; aloft: boolean } | null {
  const du = playback?.unit(u);
  if (du ? du.down : u.down) return null;
  const aboard = du ? du.aboard : !!u.aboard;
  const v = aboard ? vehicleOf(b, u) : undefined;
  const dv = v ? playback?.unit(v) : undefined;
  return {
    x: Math.round(aboard && dv ? dv.x : du ? du.x : u.x),
    y: Math.round(aboard && dv ? dv.y : du ? du.y : u.y),
    aloft: !!v && aboard && airborne(v),
  };
}

function observerFor(b: Battle, u: Unit, playback: Playback | undefined, hear: number, heardOnly = false): FogObserver | null {
  const pos = unitPos(b, u, playback);
  if (!pos) return null;
  const st = unitStats(u);
  const detect = st.vision + T3_SIGNATURE;
  const pinpoint = st.best.Thinker > 0 ? detect / PINPOINT : 0;
  return { ...pos, detect, pinpoint, hear, aloft: pos.aloft, ...(heardOnly && { heardOnly }) };
}

/**
 * Active observers contributing to the fog of war. When `viewer` is a selected friendly unit, returns the exact set
 * of sources that give `viewer` sight or hearing (self, own drones/minions, linked Thinkers and their chains, and
 * nearby non-Thinker teammates shouting as `heardOnly`). Otherwise returns team 0's combined observers.
 */
export function fogObservers(b: Battle, playback?: Playback, viewer?: Unit | null): FogObserver[] {
  const list: FogObserver[] = [];
  const addWithOwned = (u: Unit, hear: number, heardOnly = false) => {
    const o = observerFor(b, u, playback, hear, heardOnly);
    if (o) list.push(o);
    for (const m of b.units) {
      if (m.kind === 'minion' && m.ownerId === u.id) {
        const mo = observerFor(b, m, playback, hear, heardOnly);
        if (mo) list.push(mo);
      }
    }
  };

  if (viewer && viewer.team === 0 && viewer.kind !== 'vehicle' && unitPos(b, viewer, playback)) {
    const vPos = unitPos(b, viewer, playback)!;
    const vStats = unitStats(viewer);
    const vThinks = vStats.best.Thinker > 0;
    addWithOwned(viewer, T3_HEARING, false);

    // Find all allied Thinkers linked to `viewer` (within shout range, or Thinker-to-Thinker prediction chain).
    const thinkers = b.units.filter((u) => u !== viewer && u.kind !== 'vehicle' && isAlly(viewer, u) && unitStats(u).best.Thinker > 0 && unitPos(b, u, playback));
    const linked = new Set<Unit>();
    for (const k of thinkers) {
      const kPos = unitPos(b, k, playback)!;
      const d = cheb(vPos.x, vPos.y, kPos.x, kPos.y);
      if (d <= SHOUT_RANGE || (vThinks && d <= vStats.vision + unitStats(k).signature)) linked.add(k);
    }
    let grew = true;
    while (grew) {
      grew = false;
      for (const k of thinkers) {
        if (linked.has(k)) continue;
        const kPos = unitPos(b, k, playback)!;
        for (const s of linked) {
          const sPos = unitPos(b, s, playback)!;
          if (cheb(sPos.x, sPos.y, kPos.x, kPos.y) <= unitStats(s).vision + unitStats(k).signature) {
            linked.add(k);
            grew = true;
            break;
          }
        }
      }
    }
    for (const k of linked) addWithOwned(k, 0, false);

    // Non-Thinker teammates within shouting range give heard-only awareness of what they see.
    for (const a of b.units) {
      if (a === viewer || a.kind === 'vehicle' || !isAlly(viewer, a) || linked.has(a)) continue;
      const aPos = unitPos(b, a, playback);
      if (!aPos || cheb(vPos.x, vPos.y, aPos.x, aPos.y) > SHOUT_RANGE) continue;
      addWithOwned(a, 0, true);
    }
  } else {
    for (const u of b.units) {
      if (u.team !== 0 || u.kind === 'vehicle') continue;
      const o = observerFor(b, u, playback, T3_HEARING, false);
      if (o) list.push(o);
    }
  }

  // Deduplicate observers at the same cell, altitude, and sight mode.
  const best = new Map<string, FogObserver>();
  for (const o of list) {
    const key = `${o.x},${o.y},${o.aloft ? 1 : 0},${o.heardOnly ? 1 : 0}`;
    const prev = best.get(key);
    if (!prev) {
      best.set(key, { ...o });
    } else {
      if (o.detect > prev.detect) prev.detect = o.detect;
      if (o.pinpoint > prev.pinpoint) prev.pinpoint = o.pinpoint;
      if (o.hear > prev.hear) prev.hear = o.hear;
    }
  }
  return [...best.values()];
}

const cragsAt = (crags: readonly Field[], x: number, y: number): boolean => {
  for (let i = 0; i < crags.length; i++) {
    const f = crags[i];
    if (Math.abs(x - f.x) <= f.r && Math.abs(y - f.y) <= f.r && rockAt(f, x, y)) return true;
  }
  return false;
};

const marshNear = (marshes: readonly Field[], o: P, x: number, y: number): boolean => {
  const minX = o.x < x ? o.x : x;
  const maxX = o.x > x ? o.x : x;
  const minY = o.y < y ? o.y : y;
  const maxY = o.y > y ? o.y : y;
  for (let i = 0; i < marshes.length; i++) {
    const f = marshes[i];
    if (maxX >= f.x - f.r && minX <= f.x + f.r && maxY >= f.y - f.r && minY <= f.y + f.r) return true;
  }
  return false;
};

/**
 * Fill `out` (length `gw * gh`) with `FOG_SEEN` (2), `FOG_HEARD` (1), or `FOG_UNSEEN` (0) for a tier-3 superhuman at
 * cells `[gx0 + gx * step, gy0 + gy * step]`. Returns true if every cell in the grid is `FOG_SEEN`.
 */
export function computeFogGrid(
  city: CityState,
  observers: readonly FogObserver[],
  upto: number,
  gx0: number,
  gy0: number,
  gw: number,
  gh: number,
  step: number,
  out: Uint8Array,
): boolean {
  out.fill(FOG_UNSEEN);
  const xEnd = gx0 + (gw - 1) * step;
  const yEnd = gy0 + (gh - 1) * step;

  const crags: Field[] = [];
  const marshes: Field[] = [];
  const glares: Field[] = [];
  for (const f of city.ground) {
    if (f.kind === 'crags') crags.push(f);
    else if (FIELD_INFO[f.kind].sight !== undefined) marshes.push(f);
    else if (FIELD_INFO[f.kind].exposes) glares.push(f);
  }

  const fillRect = (cx: number, cy: number, r: number, level: number): boolean => {
    if (r <= 0) return false;
    const t = Math.floor(r);
    if (level === FOG_SEEN && cx - t <= gx0 && cx + t >= xEnd && cy - t <= gy0 && cy + t >= yEnd) {
      out.fill(FOG_SEEN);
      return true;
    }
    const ix0 = Math.max(0, Math.ceil((cx - t - gx0) / step));
    const ix1 = Math.min(gw - 1, Math.floor((cx + t - gx0) / step));
    const iy0 = Math.max(0, Math.ceil((cy - t - gy0) / step));
    const iy1 = Math.min(gh - 1, Math.floor((cy + t - gy0) / step));
    if (ix0 > ix1 || iy0 > iy1) return false;
    if (level === FOG_SEEN) {
      for (let gy = iy0; gy <= iy1; gy++) out.fill(FOG_SEEN, gy * gw + ix0, gy * gw + ix1 + 1);
    } else {
      for (let gy = iy0; gy <= iy1; gy++) {
        const row = gy * gw;
        for (let gx = ix0; gx <= ix1; gx++) if (out[row + gx] < level) out[row + gx] = level;
      }
    }
    return false;
  };

  // Through-walls squares: Thinker pinpointing grants full sight (`FOG_SEEN`, or `FOG_HEARD` if via non-Thinker shout),
  // and hearing grants `FOG_HEARD`.
  for (const o of observers) {
    if (o.pinpoint > 0 && fillRect(o.x, o.y, o.pinpoint, o.heardOnly ? FOG_HEARD : FOG_SEEN)) return true;
  }
  for (const o of observers) {
    if (o.hear > 0) fillRect(o.x, o.y, o.hear, FOG_HEARD);
  }

  // Glare exposes everyone outdoors inside it, team-wide.
  for (const f of glares) {
    const outdoors = !!FIELD_INFO[f.kind].outdoors;
    const ix0 = Math.max(0, Math.ceil((f.x - f.r - gx0) / step));
    const ix1 = Math.min(gw - 1, Math.floor((f.x + f.r - gx0) / step));
    const iy0 = Math.max(0, Math.ceil((f.y - f.r - gy0) / step));
    const iy1 = Math.min(gh - 1, Math.floor((f.y + f.r - gy0) / step));
    for (let gy = iy0; gy <= iy1; gy++) {
      const wy = gy0 + gy * step;
      for (let gx = ix0; gx <= ix1; gx++) {
        const idx = gy * gw + gx;
        if (out[idx] === FOG_SEEN) continue;
        const wx = gx0 + gx * step;
        if (inField(f, wx, wy) && (!outdoors || !city.inside(wx, wy, upto))) out[idx] = FOG_SEEN;
      }
    }
  }

  const hasCrags = crags.length > 0;
  const hasMarsh = marshes.length > 0;
  const opaque = (wx: number, wy: number): boolean =>
    city.blocksSight(wx, wy, upto) || (hasCrags && cragsAt(crags, wx, wy));

  for (const o of observers) {
    const level = o.heardOnly ? FOG_HEARD : FOG_SEEN;
    const det = Math.floor(o.detect);
    if (xEnd < o.x - det || gx0 > o.x + det || yEnd < o.y - det || gy0 > o.y + det) continue;

    if (o.aloft) {
      const ix0 = Math.max(0, Math.ceil((o.x - det - gx0) / step));
      const ix1 = Math.min(gw - 1, Math.floor((o.x + det - gx0) / step));
      const iy0 = Math.max(0, Math.ceil((o.y - det - gy0) / step));
      const iy1 = Math.min(gh - 1, Math.floor((o.y + det - gy0) / step));
      const pt = { x: 0, y: 0 };
      for (let gy = iy0; gy <= iy1; gy++) {
        pt.y = gy0 + gy * step;
        const row = gy * gw;
        for (let gx = ix0; gx <= ix1; gx++) {
          const idx = row + gx;
          if (out[idx] >= level) continue;
          pt.x = gx0 + gx * step;
          if (skyClear(city, pt, o, false, upto)) out[idx] = level;
        }
      }
      continue;
    }

    const ox = step === 1 ? o.x : gx0 + Math.round((o.x - gx0) / step) * step;
    const oy = step === 1 ? o.y : gy0 + Math.round((o.y - gy0) / step) * step;
    const ogx = (ox - gx0) / step;
    const ogy = (oy - gy0) / step;
    if (ogx >= 0 && ogx < gw && ogy >= 0 && ogy < gh && out[ogy * gw + ogx] < level) out[ogy * gw + ogx] = level;

    const maxDetRows = Math.floor(o.detect / step);
    for (let oct = 0; oct < 8; oct++) {
      const [xx, xy, yx, yy] = OCTANTS[oct];
      const rMin = xy === 1 ? (gx0 - ox) / step : xy === -1 ? (ox - xEnd) / step : yy === 1 ? (gy0 - oy) / step : (oy - yEnd) / step;
      const rMax = xy === 1 ? (xEnd - ox) / step : xy === -1 ? (ox - gx0) / step : yy === 1 ? (yEnd - oy) / step : (oy - gy0) / step;
      const cMin = xx === 1 ? (gx0 - ox) / step : xx === -1 ? (ox - xEnd) / step : yx === 1 ? (gy0 - oy) / step : (oy - yEnd) / step;
      const cMax = xx === 1 ? (xEnd - ox) / step : xx === -1 ? (ox - gx0) / step : yx === 1 ? (yEnd - oy) / step : (oy - gy0) / step;
      const maxRow = Math.min(maxDetRows, Math.floor(rMax));
      if (maxRow < 1 || cMax < 0 || cMin > maxRow) continue;
      const sLo = cMin <= 0 ? 0 : Math.max(0, (cMin - 0.5) / maxRow);
      const sHi = rMin <= 0 ? 1 : Math.min(1, (cMax + 0.5) / Math.max(1, rMin));
      if (sHi < sLo) continue;

      const cast = (startRow: number, startSlope: number, endSlope: number): void => {
        if (startSlope < endSlope) return;
        let nextStart = startSlope;
        for (let row = startRow; row <= maxRow; row++) {
          let blocked = false;
          const minCol = Math.floor(row * endSlope + 0.5);
          const maxCol = Math.floor(row * startSlope + 0.5);
          for (let col = maxCol; col >= minCol; col--) {
            const lSlope = (col + 0.5) / row;
            const rSlope = (col - 0.5) / row;
            if (rSlope > nextStart) continue;
            if (lSlope < endSlope) break;

            const wx = ox + (col * xx + row * xy) * step;
            const wy = oy + (col * yx + row * yy) * step;
            const slope = col / row;
            if (slope <= nextStart && slope >= endSlope) {
              const gx = (wx - gx0) / step;
              const gy = (wy - gy0) / step;
              if (gx >= 0 && gx < gw && gy >= 0 && gy < gh) {
                const idx = gy * gw + gx;
                if (out[idx] < level && (!hasMarsh || !marshNear(marshes, o, wx, wy) || !groundBlocksSight(marshes, o, { x: wx, y: wy }, false))) {
                  out[idx] = level;
                }
              }
            }

            const hit = opaque(wx, wy);
            if (blocked) {
              if (hit) {
                nextStart = rSlope;
              } else {
                blocked = false;
                startSlope = nextStart;
              }
            } else if (hit && row < maxRow) {
              blocked = true;
              cast(row + 1, startSlope, lSlope);
              nextStart = rSlope;
            }
          }
          if (blocked) break;
        }
      };

      cast(1, sHi, sLo);
    }
  }

  for (let i = 0; i < out.length; i++) if (out[i] < FOG_SEEN) return false;
  return true;
}

const marshOverlapsOctant = (
  marshes: readonly Field[],
  ox: number,
  oy: number,
  xx: number,
  xy: number,
  yx: number,
  yy: number,
  maxDet: number,
): boolean => {
  const c1x = ox + maxDet * xy;
  const c1y = oy + maxDet * yy;
  const c2x = ox + maxDet * (xx + xy);
  const c2y = oy + maxDet * (yx + yy);
  const minX = Math.min(ox, c1x, c2x);
  const maxX = Math.max(ox, c1x, c2x);
  const minY = Math.min(oy, c1y, c2y);
  const maxY = Math.max(oy, c1y, c2y);
  for (let i = 0; i < marshes.length; i++) {
    const f = marshes[i];
    if (f.x + f.r >= minX && f.x - f.r <= maxX && f.y + f.r >= minY && f.y - f.r <= maxY) return true;
  }
  return false;
};

/**
 * Exact 1 m shadowcasting visibility polygon around ground observer `(ox, oy)` out to Chebyshev radius `maxR`,
 * matching `computeFogGrid` and `lineOfSight` (`lineCell`) semantics: exact recursive shadowcasting out to `exactR` m
 * (emitting wall far-faces at `row + 0.5` along exact corner slopes), with adaptive `lineCell` ray refinement for any
 * open wedges continuing past `exactR`. Returns interleaved `[x0, y0, x1, y1, ...]` world coordinates in CCW order
 * starting due east (`+x`).
 */
export function computeVisibilityFan(
  city: CityState,
  upto: number,
  ox: number,
  oy: number,
  maxR: number,
  exactR = EXACT_FAN_R,
): Float64Array {
  const crags: Field[] = [];
  const marshes: Field[] = [];
  for (const f of city.ground) {
    if (f.kind === 'crags') crags.push(f);
    else if (FIELD_INFO[f.kind].sight !== undefined) marshes.push(f);
  }
  const hasCrags = crags.length > 0;
  const hasMarsh = marshes.length > 0;
  const maxDet = Math.max(0, Math.floor(maxR));
  const scanMax = Math.min(maxDet, Math.max(0, Math.floor(exactR)));
  const marshDists = hasMarsh ? new Float64Array(marshes.length) : null;

  const opaque = (wx: number, wy: number): boolean =>
    city.blocksSight(wx, wy, upto) || (hasCrags && cragsAt(crags, wx, wy));

  const allPts: number[] = [];

  for (let oct = 0; oct < 8; oct++) {
    const [xx, xy, yx, yy, asc] = FAN_OCTANTS[oct];
    const octPts: number[] = [];

    const pushPt = (t: number, s: number): void => {
      const c = t * s;
      const px = ox + 0.5 + c * xx + t * xy;
      const py = oy + 0.5 + c * yx + t * yy;
      const n = octPts.length;
      if (n >= 2 && Math.abs(octPts[n - 2] - px) < 1e-6 && Math.abs(octPts[n - 1] - py) < 1e-6) return;
      if (n >= 4) {
        const dx0 = octPts[n - 2] - octPts[n - 4];
        const dy0 = octPts[n - 1] - octPts[n - 3];
        const dx1 = px - octPts[n - 2];
        const dy1 = py - octPts[n - 1];
        if (Math.abs(dx0 * dy1 - dy0 * dx1) < 1e-5 * (Math.hypot(dx0, dy0) + Math.hypot(dx1, dy1)) && dx0 * dx1 + dy0 * dy1 >= 0) {
          octPts[n - 2] = px;
          octPts[n - 1] = py;
          return;
        }
      }
      octPts.push(px, py);
    };

    const emitSeg = (t: number, sHi: number, sLo: number): void => {
      pushPt(t, sHi);
      if (sHi - sLo > 1e-9) pushPt(t, sLo);
    };

    const octMarsh = hasMarsh && marshOverlapsOctant(marshes, ox, oy, xx, xy, yx, yy, maxDet);

    const castFarRay = (s: number, startRow: number): { r: number; t: number } => {
      const stepLen = Math.hypot(1, s);
      let marshBlocked = false;
      if (octMarsh) marshDists!.fill(0);
      const fromRow = octMarsh ? 1 : startRow;
      for (let row = fromRow; row <= maxDet; ) {
        if (marshBlocked) return { r: row, t: Math.max(0.5, row - 0.5) };
        const col = (row * s + 0.5) | 0;
        const wx = ox + col * xx + row * xy;
        const wy = oy + col * yx + row * yy;
        if (Math.abs(wx) >= REGION_HALF || Math.abs(wy) >= REGION_HALF) break;
        if (row >= startRow && opaque(wx, wy)) return { r: row, t: row + 0.5 };
        let stride = 1;
        if (octMarsh) {
          for (let j = 0; j < marshes.length; j++) {
            const f = marshes[j];
            if (Math.abs(wx - f.x) <= f.r && Math.abs(wy - f.y) <= f.r && inField(f, wx, wy)) {
              marshDists![j] += stepLen;
              if (marshDists![j] > FIELD_INFO[f.kind].sight!) marshBlocked = true;
            }
          }
        } else if (row > 1500) {
          stride = row > 20_000 ? 128 : row > 8_000 ? 32 : row > 3_500 ? 8 : 2;
        }
        row += stride;
      }
      return { r: maxDet + 1, t: maxDet + 0.5 };
    };

    const emitFarWedge = (sHi: number, sLo: number, fromRow = scanMax + 1): void => {
      if (sHi < sLo) return;
      if (fromRow > maxDet) {
        emitSeg(maxDet + 0.5, sHi, sLo);
        return;
      }
      const steps = Math.max(1, Math.ceil((sHi - sLo) * 128));
      const refine = (a: number, ha: { r: number; t: number }, b: number, hb: { r: number; t: number }, depth: number): void => {
        const dr = Math.abs(ha.r - hb.r);
        const maxHit = Math.max(ha.r, hb.r);
        if (depth > 0 && dr > 1 && (a - b) * maxHit > 0.35) {
          const m = 0.5 * (a + b);
          const hm = castFarRay(m, fromRow);
          refine(a, ha, m, hm, depth - 1);
          refine(m, hm, b, hb, depth - 1);
        } else {
          pushPt(ha.t, a);
        }
      };
      const eps = Math.min(1e-7, (sHi - sLo) * 0.25);
      let prevS = sHi;
      let prevH = castFarRay(sHi - eps, fromRow);
      for (let i = 1; i <= steps; i++) {
        const s = i === steps ? sLo : sHi - ((sHi - sLo) * i) / steps;
        const h = castFarRay(i === steps ? sLo + eps : s, fromRow);
        refine(prevS, prevH, s, h, 8);
        prevS = s;
        prevH = h;
      }
      pushPt(prevH.t, prevS);
    };

    if (octMarsh) {
      emitFarWedge(1, 0, 1);
    } else {
      const cast = (startRow: number, startSlope: number, endSlope: number): void => {
        if (startSlope <= endSlope + 1e-12) return;
        let curStart = startSlope;
        for (let row = startRow; row <= scanMax; row++) {
          let blocked = false;
          let blockHi = 0;
          let blockLo = 0;
          const minCol = Math.floor(row * endSlope + 0.5);
          const maxCol = Math.floor(row * curStart + 0.5);
          for (let col = maxCol; col >= minCol; col--) {
            const lSlope = (col + 0.5) / row;
            const rSlope = (col - 0.5) / row;
            if (rSlope >= curStart - 1e-12) continue;
            if (lSlope <= endSlope + 1e-12) break;

            const wx = ox + col * xx + row * xy;
            const wy = oy + col * yx + row * yy;
            const hit = opaque(wx, wy);
            if (blocked) {
              if (hit) {
                blockLo = Math.max(endSlope, rSlope);
                curStart = rSlope;
              } else {
                emitSeg(row + 0.5, blockHi, blockLo);
                blocked = false;
              }
            } else if (hit) {
              const hi = Math.min(curStart, lSlope);
              if (curStart > lSlope + 1e-12) {
                if (row < scanMax) cast(row + 1, curStart, lSlope);
                else emitFarWedge(curStart, lSlope);
              }
              blocked = true;
              blockHi = hi;
              blockLo = Math.max(endSlope, rSlope);
              curStart = rSlope;
            }
          }
          if (blocked) {
            emitSeg(row + 0.5, blockHi, blockLo);
            return;
          }
        }
        if (curStart > endSlope + 1e-12) emitFarWedge(curStart, endSlope);
      };

      cast(1, 1, 0);
    }

    if (asc) {
      for (let i = octPts.length - 2; i >= 0; i -= 2) allPts.push(octPts[i], octPts[i + 1]);
    } else {
      for (let i = 0; i < octPts.length; i++) allPts.push(octPts[i]);
    }
  }
  return Float64Array.from(allPts);
}

/**
 * Fast roof-zoom check for whether ground cell `(wx, wy)` is hidden from an airborne observer (under a standing
 * building roof or tree canopy). Queries `buildingAt` and `coverAt` directly so zooming out over a Thinker's
 * multi-kilometre view never allocates or thrashes `CityState`'s 64×64 layout chunks.
 */
function skyHiddenAt(city: CityState, wx: number, wy: number, upto: number): boolean {
  const bd = buildingAt(wx, wy, city.seed);
  if (bd) {
    if (city.collapsed(bd, upto)) return false;
    return !onRing(bd, wx, wy);
  }
  if (coverAt(wx, wy, city.seed) !== Cover.Tree) return false;
  return !city.hits.length || city.damageAt(wx, wy, upto) < COVER_HP[Cover.Tree];
}

/**
 * Fill `out` (`gw * gh`) with `FOG_SEEN`, `FOG_HEARD`, or `FOG_UNSEEN` for zoomed-out airborne observers over
 * world cells `[x0 + gx * step, y0 + gy * step]`. Returns flags indicating whether any seen/heard cells were written.
 */
export function computeAloftMask(
  city: CityState,
  aloftObs: readonly FogObserver[],
  upto: number,
  marshes: readonly Field[],
  x0: number,
  y0: number,
  gw: number,
  gh: number,
  step: number,
  out: Uint8Array,
): { hasSeen: boolean; hasHeard: boolean } {
  const n = gw * gh;
  out.fill(FOG_UNSEEN, 0, n);
  const half = step >> 1;
  const hasMarsh = marshes.length > 0;
  let hasSeen = false;
  let hasHeard = false;
  const pt = { x: 0, y: 0 };

  for (let gy = 0; gy < gh; gy++) {
    const sampleY = y0 + gy * step + half;
    const row = gy * gw;
    for (let gx = 0; gx < gw; gx++) {
      const sampleX = x0 + gx * step + half;
      // Find the highest visibility level offered by any airborne observer covering this cell.
      let want = FOG_UNSEEN;
      for (let i = 0; i < aloftObs.length; i++) {
        const o = aloftObs[i];
        const level = o.heardOnly ? FOG_HEARD : FOG_SEEN;
        if (want >= level || cheb(o.x, o.y, sampleX, sampleY) > o.detect) continue;
        want = level;
        if (want === FOG_SEEN) break;
      }
      if (want === FOG_UNSEEN) continue;
      if (skyHiddenAt(city, sampleX, sampleY, upto)) continue;

      let best = want;
      if (hasMarsh) {
        best = FOG_UNSEEN;
        pt.x = sampleX;
        pt.y = sampleY;
        for (let i = 0; i < aloftObs.length; i++) {
          const o = aloftObs[i];
          const level = o.heardOnly ? FOG_HEARD : FOG_SEEN;
          if (best >= level || cheb(o.x, o.y, sampleX, sampleY) > o.detect) continue;
          if (!marshNear(marshes, o, sampleX, sampleY) || !groundBlocksSight(marshes, pt, o, false)) {
            best = level;
            if (best === FOG_SEEN) break;
          }
        }
      }
      if (best === FOG_SEEN) {
        out[row + gx] = FOG_SEEN;
        hasSeen = true;
      } else if (best === FOG_HEARD) {
        out[row + gx] = FOG_HEARD;
        hasHeard = true;
      }
    }
  }
  return { hasSeen, hasHeard };
}

/**
 * Draws the battlefield's fog of war with identical visibility semantics at every zoom level:
 * - Building-interior zoom (`plans === true`): exact 1 m shadowcasting cached over a padded viewport.
 * - Roof/city zoom (`plans === false`): exact 1 m shadowcasting visibility polygons (cached per observer position,
 *   independent of zoom and pan) plus pinpoint/hearing squares, glare fields, and cached world-aligned airborne masks.
 */
export class FogLayer {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private farCanvas = document.createElement('canvas');
  private farCtx = this.farCanvas.getContext('2d')!;
  private aloftCanvas = document.createElement('canvas');
  private aloftCtx = this.aloftCanvas.getContext('2d')!;
  private aloftImg: ImageData | null = null;
  private aloftHeardMask: HTMLCanvasElement | null = null;
  private aloftHeardMaskCtx: CanvasRenderingContext2D | null = null;
  private aloftHeardMaskImg: ImageData | null = null;
  private aloftHeardTint: HTMLCanvasElement | null = null;
  private aloftHeardTintCtx: CanvasRenderingContext2D | null = null;
  private aloftHeardTintImg: ImageData | null = null;
  private aloftVis = new Uint8Array(0);
  private aloftCache: { key: string; x0: number; y0: number; gw: number; gh: number; step: number; hasSeen: boolean; hasHeard: boolean } | null = null;
  private vis = new Uint8Array(0);
  private img: ImageData | null = null;
  private cache: { key: string; x0: number; y0: number; w: number; h: number; allLit: boolean } | null = null;
  /** Cached 1 m visibility polygons keyed by observer position, range, structural hits, and sight-blocking fields. */
  private fans = new Map<string, Float64Array>();

  /** Drop cached visibility rasters and fans (e.g. after rolling back battle state). */
  reset(): void {
    this.cache = null;
    this.aloftCache = null;
    this.fans.clear();
  }

  draw(
    ctx: CanvasRenderingContext2D,
    cam: Camera,
    b: Battle,
    playback: Playback,
    viewer?: Unit | null,
    plans = cam.mpp <= GRID_MPP,
  ): void {
    const observers = fogObservers(b, playback, viewer);
    const upto = playback.hitsShown();
    if (!observers.length && !b.city.ground.some((f) => FIELD_INFO[f.kind].exposes)) {
      ctx.fillStyle = FOG_CSS;
      ctx.fillRect(0, 0, cam.w, cam.h);
      return;
    }

    if (!plans) {
      this.drawZoomedOut(ctx, cam, b.city, observers, upto);
      return;
    }

    const vx0 = Math.floor(cam.wx(0));
    const vy0 = Math.floor(cam.wy(0));
    const vx1 = Math.ceil(cam.wx(cam.w));
    const vy1 = Math.ceil(cam.wy(cam.h));

    const key = this.stateKey(b.city.rev, observers, upto, b.city.ground);
    const c = this.cache;
    if (!c || c.key !== key || vx0 < c.x0 || vy0 < c.y0 || vx1 > c.x0 + c.w || vy1 > c.y0 + c.h) {
      const vw = Math.max(1, vx1 - vx0);
      const vh = Math.max(1, vy1 - vy0);
      const pad = vw * vh <= 60_000 ? 32 : vw * vh <= 150_000 ? 16 : 0;
      const x0 = vx0 - pad;
      const y0 = vy0 - pad;
      const w = vw + 2 * pad;
      const h = vh + 2 * pad;
      const n = w * h;
      if (this.vis.length < n) this.vis = new Uint8Array(n);
      const slice = this.vis.subarray(0, n);
      const allLit = computeFogGrid(b.city, observers, upto, x0, y0, w, h, 1, slice);
      if (!allLit) {
        if (this.canvas.width !== w || this.canvas.height !== h) {
          this.canvas.width = w;
          this.canvas.height = h;
          this.img = this.ctx.createImageData(w, h);
        }
        const px = new Uint32Array(this.img!.data.buffer);
        for (let i = 0; i < n; i++) {
          const v = slice[i];
          px[i] = v === FOG_SEEN ? 0 : v === FOG_HEARD ? HEARD_U32 : FOG_U32;
        }
        this.ctx.putImageData(this.img!, 0, 0);
      }
      this.cache = { key, x0, y0, w, h, allLit };
    }

    const cur = this.cache!;
    if (cur.allLit) return;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.canvas, cam.sx(cur.x0), cam.sy(cur.y0), cur.w / cam.mpp, cur.h / cam.mpp);
    ctx.imageSmoothingEnabled = true;
  }

  /**
   * Zoomed out past 1 m pixel scale: draws the exact same visibility semantics (walls, doors, partitions, cover, crags,
   * marsh mist, hearing, Thinker pinpointing, airborne sight, and glare) using cached 1 m DDA visibility fans.
   */
  private drawZoomedOut(ctx: CanvasRenderingContext2D, cam: Camera, city: CityState, observers: readonly FogObserver[], upto: number): void {
    const scale = ctx.getTransform().a || 1;
    const w = Math.max(1, Math.ceil(cam.w));
    const h = Math.max(1, Math.ceil(cam.h));
    const pw = Math.max(1, Math.round(w * scale));
    const ph = Math.max(1, Math.round(h * scale));
    if (this.farCanvas.width !== pw || this.farCanvas.height !== ph) {
      this.farCanvas.width = pw;
      this.farCanvas.height = ph;
    }
    const g = this.farCtx;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    g.globalCompositeOperation = 'copy';
    g.fillStyle = FOG_CSS;
    g.fillRect(0, 0, w, h);
    g.globalCompositeOperation = 'source-over';

    const fieldKey = this.blockerKey(city.rev, upto, city.ground);
    const heardPath = new Path2D();
    const seenPath = new Path2D();
    let hasHeard = false;
    let hasSeen = false;

    const addRect = (path: Path2D, x: number, y: number, r: number): boolean => {
      const sx0 = Math.max(0, cam.sx(x - r));
      const sy0 = Math.max(0, cam.sy(y - r));
      const sx1 = Math.min(w, cam.sx(x + r + 1));
      const sy1 = Math.min(h, cam.sy(y + r + 1));
      if (sx1 <= sx0 || sy1 <= sy0) return false;
      path.rect(sx0, sy0, sx1 - sx0, sy1 - sy0);
      return true;
    };

    const addFan = (path: Path2D, o: FogObserver): boolean => {
      // Skip observers whose entire detection square lies offscreen.
      if (cam.sx(o.x + o.detect + 1) < 0 || cam.sx(o.x - o.detect) > w || cam.sy(o.y + o.detect + 1) < 0 || cam.sy(o.y - o.detect) > h) return false;
      const pts = this.fanFor(city, upto, o, fieldKey);
      path.moveTo(cam.sx(pts[0]), cam.sy(pts[1]));
      for (let i = 2; i < pts.length; i += 2) path.lineTo(cam.sx(pts[i]), cam.sy(pts[i + 1]));
      path.closePath();
      return true;
    };

    const aloftObs: FogObserver[] = [];
    for (const o of observers) {
      if (o.hear > 0 && addRect(heardPath, o.x, o.y, Math.floor(o.hear))) hasHeard = true;
      if (o.pinpoint > 0) {
        if (o.heardOnly) {
          if (addRect(heardPath, o.x, o.y, Math.floor(o.pinpoint))) hasHeard = true;
        } else if (addRect(seenPath, o.x, o.y, Math.floor(o.pinpoint))) {
          hasSeen = true;
        }
      }
      if (o.aloft) {
        aloftObs.push(o);
      } else if (o.heardOnly) {
        if (addFan(heardPath, o)) hasHeard = true;
      } else if (addFan(seenPath, o)) {
        hasSeen = true;
      }
    }

    // Glare exposes outdoors inside its organic field outline, team-wide (excluding standing building interiors).
    const glarePath = new Path2D();
    const glareBlds = new Path2D();
    let hasGlare = false;
    let hasGlareBlds = false;
    const vx0 = cam.wx(0);
    const vy0 = cam.wy(0);
    const vx1 = cam.wx(w);
    const vy1 = cam.wy(h);
    const traceField = (path: Path2D, f: Field) => {
      const pts = outline(f);
      if (!pts.length) return;
      path.moveTo(cam.sx(pts[0].x), cam.sy(pts[0].y));
      for (let i = 1; i < pts.length; i++) path.lineTo(cam.sx(pts[i].x), cam.sy(pts[i].y));
      path.closePath();
    };
    for (const f of city.ground) {
      if (!FIELD_INFO[f.kind].exposes) continue;
      if (f.x + f.r + 1 < vx0 || f.x - f.r > vx1 || f.y + f.r + 1 < vy0 || f.y - f.r > vy1) continue;
      if (!FIELD_INFO[f.kind].outdoors) {
        traceField(seenPath, f);
        hasSeen = true;
        continue;
      }
      traceField(glarePath, f);
      hasGlare = true;
      const qx0 = Math.max(vx0, f.x - f.r);
      const qy0 = Math.max(vy0, f.y - f.r);
      const qx1 = Math.min(vx1, f.x + f.r + 1);
      const qy1 = Math.min(vy1, f.y + f.r + 1);
      if (qx1 > qx0 && qy1 > qy0 && (qx1 - qx0) * (qy1 - qy0) <= 2_000_000) {
        for (const bd of buildingsInRect(qx0, qy0, qx1, qy1, city.seed)) {
          if (city.collapsed(bd, upto)) continue;
          const bw = bd.x1 - bd.x0 - 2;
          const bh = bd.y1 - bd.y0 - 2;
          if (bw > 0 && bh > 0) {
            glareBlds.rect(cam.sx(bd.x0 + 1), cam.sy(bd.y0 + 1), bw / cam.mpp, bh / cam.mpp);
            hasGlareBlds = true;
          }
        }
      }
    }

    // Airborne observers: render into a cached world-aligned raster canvas (~4 CSS px) so zooming/panning never
    // builds hundreds of thousands of Path2D rects or thrashes CityState layout chunks.
    let aloft: { x0: number; y0: number; gw: number; gh: number; step: number; hasSeen: boolean; hasHeard: boolean } | null = null;
    if (aloftObs.length) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < aloftObs.length; i++) {
        const o = aloftObs[i];
        const det = Math.floor(o.detect);
        if (o.x - det < minX) minX = o.x - det;
        if (o.y - det < minY) minY = o.y - det;
        if (o.x + det + 1 > maxX) maxX = o.x + det + 1;
        if (o.y + det + 1 > maxY) maxY = o.y + det + 1;
      }
      const needX0 = Math.max(vx0, minX);
      const needY0 = Math.max(vy0, minY);
      const needX1 = Math.min(vx1, maxX);
      const needY1 = Math.min(vy1, maxY);
      if (needX1 > needX0 && needY1 > needY0) {
        const wStep = 2 ** Math.max(0, Math.round(Math.log2(Math.max(1, cam.mpp * 4))));
        let aKey = `${city.rev}:${upto}|`;
        for (let i = 0; i < aloftObs.length; i++) {
          const o = aloftObs[i];
          aKey += `${o.x},${o.y},${o.detect | 0},${o.heardOnly ? 1 : 0};`;
        }
        const marshes: Field[] = [];
        for (const f of city.ground) {
          if (FIELD_INFO[f.kind].sight !== undefined) {
            marshes.push(f);
            aKey += `${f.kind}:${f.x},${f.y},${f.r};`;
          }
        }
        const ac = this.aloftCache;
        if (
          !ac ||
          ac.key !== aKey ||
          ac.step !== wStep ||
          needX0 < ac.x0 ||
          needY0 < ac.y0 ||
          needX1 > ac.x0 + ac.gw * ac.step ||
          needY1 > ac.y0 + ac.gh * ac.step
        ) {
          const span = Math.max(needX1 - needX0, needY1 - needY0);
          const pad = Math.max(24 * wStep, Math.min(120 * wStep, Math.ceil(span * 0.45)));
          const x0 = Math.floor(Math.max(minX, needX0 - pad) / wStep) * wStep;
          const y0 = Math.floor(Math.max(minY, needY0 - pad) / wStep) * wStep;
          const x1 = Math.ceil(Math.min(maxX, needX1 + pad) / wStep) * wStep;
          const y1 = Math.ceil(Math.min(maxY, needY1 + pad) / wStep) * wStep;
          const gw = Math.max(1, Math.round((x1 - x0) / wStep));
          const gh = Math.max(1, Math.round((y1 - y0) / wStep));
          const n = gw * gh;
          if (this.aloftVis.length < n) this.aloftVis = new Uint8Array(n);
          const slice = this.aloftVis.subarray(0, n);
          const res = computeAloftMask(city, aloftObs, upto, marshes, x0, y0, gw, gh, wStep, slice);
          if (res.hasSeen) {
            if (this.aloftCanvas.width !== gw || this.aloftCanvas.height !== gh) {
              this.aloftCanvas.width = gw;
              this.aloftCanvas.height = gh;
              this.aloftImg = this.aloftCtx.createImageData(gw, gh);
            }
            const px = new Uint32Array(this.aloftImg!.data.buffer);
            for (let i = 0; i < n; i++) px[i] = slice[i] === FOG_SEEN ? MASK_U32 : 0;
            this.aloftCtx.putImageData(this.aloftImg!, 0, 0);
          }
          if (res.hasHeard) {
            if (!this.aloftHeardMask) {
              this.aloftHeardMask = document.createElement('canvas');
              this.aloftHeardMaskCtx = this.aloftHeardMask.getContext('2d')!;
              this.aloftHeardTint = document.createElement('canvas');
              this.aloftHeardTintCtx = this.aloftHeardTint.getContext('2d')!;
            }
            if (this.aloftHeardMask.width !== gw || this.aloftHeardMask.height !== gh) {
              this.aloftHeardMask.width = gw;
              this.aloftHeardMask.height = gh;
              this.aloftHeardMaskImg = this.aloftHeardMaskCtx!.createImageData(gw, gh);
              this.aloftHeardTint!.width = gw;
              this.aloftHeardTint!.height = gh;
              this.aloftHeardTintImg = this.aloftHeardTintCtx!.createImageData(gw, gh);
            }
            const mpx = new Uint32Array(this.aloftHeardMaskImg!.data.buffer);
            const tpx = new Uint32Array(this.aloftHeardTintImg!.data.buffer);
            for (let i = 0; i < n; i++) {
              const hCell = slice[i] === FOG_HEARD;
              mpx[i] = hCell ? MASK_U32 : 0;
              tpx[i] = hCell ? HEARD_U32 : 0;
            }
            this.aloftHeardMaskCtx!.putImageData(this.aloftHeardMaskImg!, 0, 0);
            this.aloftHeardTintCtx!.putImageData(this.aloftHeardTintImg!, 0, 0);
          }
          this.aloftCache = { key: aKey, x0, y0, gw, gh, step: wStep, hasSeen: res.hasSeen, hasHeard: res.hasHeard };
        }
        aloft = this.aloftCache;
      }
    }

    // Apply heard tint cleanly in one clipped pass (no double-darkening where heard regions overlap).
    if (hasHeard) {
      g.save();
      g.clip(heardPath);
      g.clearRect(0, 0, w, h);
      g.fillStyle = HEARD_CSS;
      g.fillRect(0, 0, w, h);
      g.restore();
    }
    if (aloft?.hasHeard && this.aloftHeardMask && this.aloftHeardTint) {
      const ax = cam.sx(aloft.x0);
      const ay = cam.sy(aloft.y0);
      const aw = (aloft.gw * aloft.step) / cam.mpp;
      const ah = (aloft.gh * aloft.step) / cam.mpp;
      g.imageSmoothingEnabled = false;
      g.globalCompositeOperation = 'destination-out';
      g.drawImage(this.aloftHeardMask, ax, ay, aw, ah);
      g.globalCompositeOperation = 'source-over';
      g.drawImage(this.aloftHeardTint, ax, ay, aw, ah);
      g.imageSmoothingEnabled = true;
    }
    // Apply outdoors glare (exposing everything outside standing buildings, preserving heard/unseen indoors).
    if (hasGlare) {
      g.save();
      g.clip(glarePath);
      g.clearRect(0, 0, w, h);
      if (hasGlareBlds) {
        g.clip(glareBlds);
        g.fillStyle = FOG_CSS;
        g.fillRect(0, 0, w, h);
        if (hasHeard) {
          g.clip(heardPath);
          g.clearRect(0, 0, w, h);
          g.fillStyle = HEARD_CSS;
          g.fillRect(0, 0, w, h);
        }
      }
      g.restore();
    }
    // Cut out all seen areas cleanly in one pass.
    if (hasSeen || aloft?.hasSeen) {
      g.globalCompositeOperation = 'destination-out';
      if (hasSeen) {
        g.fillStyle = '#000';
        g.fill(seenPath);
      }
      if (aloft?.hasSeen) {
        g.imageSmoothingEnabled = false;
        g.drawImage(this.aloftCanvas, cam.sx(aloft.x0), cam.sy(aloft.y0), (aloft.gw * aloft.step) / cam.mpp, (aloft.gh * aloft.step) / cam.mpp);
        g.imageSmoothingEnabled = true;
      }
      g.globalCompositeOperation = 'source-over';
    }
    ctx.drawImage(this.farCanvas, 0, 0, w, h);
  }

  private fanFor(city: CityState, upto: number, o: FogObserver, fieldKey: string): Float64Array {
    const key = `${o.x},${o.y},${Math.floor(o.detect)}|${fieldKey}`;
    let pts = this.fans.get(key);
    if (!pts) {
      if (this.fans.size >= 64) this.fans.clear();
      pts = computeVisibilityFan(city, upto, o.x, o.y, o.detect);
      this.fans.set(key, pts);
    }
    return pts;
  }

  private blockerKey(rev: number, upto: number, fields: readonly Field[]): string {
    let k = `${rev}:${upto}|`;
    for (const f of fields) {
      if (f.kind === 'crags' || FIELD_INFO[f.kind].sight !== undefined) k += `${f.kind}:${f.x},${f.y},${f.r};`;
    }
    return k;
  }

  private stateKey(rev: number, observers: readonly FogObserver[], upto: number, fields: readonly Field[]): string {
    let k = `${rev}:${upto}|`;
    for (const o of observers) k += `${o.x},${o.y},${o.detect | 0},${o.pinpoint | 0},${o.hear | 0},${o.aloft ? 1 : 0},${o.heardOnly ? 1 : 0};`;
    for (const f of fields) {
      if (f.kind === 'crags' || FIELD_INFO[f.kind].sight !== undefined || FIELD_INFO[f.kind].exposes) {
        k += `${f.kind}:${f.x},${f.y},${f.r};`;
      }
    }
    return k;
  }
}
