// Canvas drawing for unit tokens and map markers, in CSS-pixel space.

import type { VehicleShape } from '../core/vehicles';
import { pulseArea } from './pulse';

/** Your side, the villains, and civilians caught in the middle. */
export const TEAM_COLORS = ['#4da3ff', '#ff4d5e', '#f2d36b'] as const;
/** At a turf war, the second of the rival crews; the first keeps the villains' colour. */
export const RIVAL_COLOR = '#c46bff';
/** What a civilian's token is filled with, since they have no powers to colour it. */
export const CIVILIAN_FILL = '#8d96a6';

/** The colour of a health bar this full (0..1): green, then amber below half, then red below a quarter. */
export const hpColor = (frac: number): string => (frac > 0.5 ? '#5de08a' : frac > 0.25 ? '#f0c04a' : '#ff5a5a');

/** A health bar `w` wide, centred on `x`, with its top at `y`. */
function drawHpBar(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, hp: number): void {
  ctx.fillStyle = 'rgba(0,0,0,0.7)';
  ctx.fillRect(x - w / 2 - 1, y - 1, w + 2, 6);
  ctx.fillStyle = hpColor(hp);
  ctx.fillRect(x - w / 2, y, w * Math.max(0, Math.min(1, hp)), 4);
}

/** How far through its pulse whatever is selected is, 0..1, and the white it's picked out in then. */
const selectPulse = (now = 0): number => 0.5 + 0.5 * Math.sin(now / 220);
const selectStroke = (pulse: number): string => `rgba(255,255,255,${0.45 + 0.4 * pulse})`;

/** The pulsing ring round a selected token or marker, `R` out from (x, y) at its smallest. */
function selectionRing(ctx: CanvasRenderingContext2D, x: number, y: number, R: number, now?: number): void {
  const pulse = selectPulse(now);
  ctx.strokeStyle = selectStroke(pulse);
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(x, y, R + pulse * 2, 0, Math.PI * 2);
  ctx.stroke();
  pulseArea(ctx, x, y, R + 3);
}

/** Text with a dark outline, to read over anything on the map. The font and alignment are up to the caller. */
export function outlinedText(
  ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, outline = 'rgba(0,0,0,0.8)', width = 3,
): void {
  ctx.lineWidth = width;
  ctx.strokeStyle = outline;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}

/** A name under a token, a stack or a vehicle, its top at `y`. */
function nameLabel(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill = '#e8eef7'): void {
  ctx.font = '600 11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  outlinedText(ctx, text, x, y, fill);
}

export interface TokenStyle {
  r: number;
  fill: string;
  ring: string;
  symbol: string;
  alpha?: number;
  dashed?: boolean;
  selected?: boolean;
  square?: boolean;
  /** 0..1, draws a bar under the token. */
  hp?: number;
  label?: string;
  badge?: string;
  dim?: boolean;
  /** Sheltering inside a building: drawn with a little roof. */
  inside?: boolean;
  now?: number;
}

const shadeCache = new Map<string, string>();
const badgeWidthCache = new Map<string, number>();
let shadowSprite: HTMLCanvasElement | null = null;
const discSprites = new Map<string, HTMLCanvasElement>();

/** Pre-rendered soft circular drop shadow, avoiding per-token Canvas shadowBlur Gaussian passes. */
function shadowDisc(): HTMLCanvasElement {
  if (shadowSprite) return shadowSprite;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(32, 32, 16, 32, 32, 32);
  grad.addColorStop(0, 'rgba(0,0,0,0.62)');
  grad.addColorStop(0.55, 'rgba(0,0,0,0.34)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return (shadowSprite = c);
}

/** Pre-rendered radially shaded token body for `(fill, square)`, avoiding per-frame createRadialGradient. */
function tokenDisc(fill: string, square: boolean): HTMLCanvasElement {
  const key = square ? `s:${fill}` : fill;
  let c = discSprites.get(key);
  if (c) return c;
  c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64 - 64 * 0.3, 64 - 64 * 0.3, 64 * 0.1, 64, 64, 64);
  grad.addColorStop(0, fill);
  grad.addColorStop(1, shadeHex(fill, 0.45));
  g.fillStyle = grad;
  if (square) {
    g.fillRect(0, 0, 128, 128);
  } else {
    g.beginPath();
    g.arc(64, 64, 64, 0, Math.PI * 2);
    g.fill();
  }
  discSprites.set(key, c);
  return c;
}

export function drawToken(ctx: CanvasRenderingContext2D, x: number, y: number, s: TokenStyle): void {
  ctx.save();
  ctx.globalAlpha = s.alpha ?? 1;
  const r = s.r;
  if (s.selected) selectionRing(ctx, x, y, r + 6, s.now);
  if (s.square) {
    ctx.fillStyle = 'rgba(0,0,0,0.34)';
    ctx.fillRect(x - r - 3, y - r - 2, 2 * r + 6, 2 * r + 6);
  } else {
    const sr = r * 1.35 + 3;
    ctx.drawImage(shadowDisc(), x - sr, y - sr, 2 * sr, 2 * sr);
  }
  ctx.fillStyle = '#141820';
  shape(ctx, x, y, r, s.square);
  ctx.fill();
  const d = r * 0.8;
  ctx.drawImage(tokenDisc(s.fill, !!s.square), x - d, y - d, 2 * d, 2 * d);
  ctx.strokeStyle = s.ring;
  ctx.lineWidth = Math.max(2.5, r * 0.18);
  if (s.dashed) ctx.setLineDash([4, 3]);
  shape(ctx, x, y, r * 0.9, s.square);
  ctx.stroke();
  if (s.dashed) ctx.setLineDash([]);
  ctx.font = `700 ${Math.round(r * 0.95)}px "DejaVu Sans", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  outlinedText(ctx, s.symbol, x, y + 1, '#fff', 'rgba(0,0,0,0.65)');
  if (s.dim) {
    ctx.fillStyle = 'rgba(10,12,16,0.45)';
    shape(ctx, x, y, r, s.square);
    ctx.fill();
  }
  if (s.inside) {
    const k = Math.max(7, r * 0.55);
    const rx = x - r * 0.75;
    const ry = y - r * 0.75;
    ctx.fillStyle = '#e8d9b8';
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(rx - k, ry + k * 0.2);
    ctx.lineTo(rx, ry - k * 0.75);
    ctx.lineTo(rx + k, ry + k * 0.2);
    ctx.lineTo(rx + k * 0.7, ry + k * 0.2);
    ctx.lineTo(rx + k * 0.7, ry + k * 0.8);
    ctx.lineTo(rx - k * 0.7, ry + k * 0.8);
    ctx.lineTo(rx - k * 0.7, ry + k * 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  let by = y + r + 4;
  if (s.hp !== undefined) {
    drawHpBar(ctx, x, by, Math.max(24, r * 2), s.hp);
    by += 8;
  }
  if (s.label) nameLabel(ctx, s.label, x, by);
  if (s.badge) {
    ctx.font = '700 10px system-ui, sans-serif';
    let w = badgeWidthCache.get(s.badge);
    if (w === undefined) {
      w = ctx.measureText(s.badge).width + 8;
      badgeWidthCache.set(s.badge, w);
    }
    ctx.fillStyle = 'rgba(0,0,0,0.8)';
    ctx.fillRect(x + r * 0.55, y - r - 6, w, 14);
    ctx.fillStyle = '#ffd76a';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(s.badge, x + r * 0.55 + 4, y - r + 1);
  }
  ctx.restore();
}

export function drawStack(ctx: CanvasRenderingContext2D, x: number, y: number, counts: [number, number, number], selectedName?: string, now = 0): void {
  const n = counts[0] + counts[1] + counts[2];
  const r = 17;
  ctx.save();
  if (selectedName) {
    selectionRing(ctx, x, y, r + 6, now);
    nameLabel(ctx, `${selectedName} +${n - 1}`, x, y + r + 8);
  }
  const sr = r * 1.35 + 3;
  ctx.drawImage(shadowDisc(), x - sr, y - sr, 2 * sr, 2 * sr);
  ctx.fillStyle = '#141820';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  let a = -Math.PI / 2;
  for (let team = 0; team < 3; team++) {
    if (!counts[team]) continue;
    const span = (counts[team] / n) * Math.PI * 2;
    ctx.strokeStyle = TEAM_COLORS[team];
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(x, y, r - 2, a, a + span);
    ctx.stroke();
    a += span;
  }
  ctx.fillStyle = '#fff';
  ctx.font = '800 14px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`×${n}`, x, y + 1);
  ctx.restore();
}

function shape(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, square?: boolean): void {
  ctx.beginPath();
  if (square) ctx.rect(x - r, y - r, 2 * r, 2 * r);
  else ctx.arc(x, y, r, 0, Math.PI * 2);
}

export function shadeHex(hex: string, f: number): string {
  const key = `${hex}:${f}`;
  const cached = shadeCache.get(key);
  if (cached) return cached;
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * f)));
  const out = `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`;
  shadeCache.set(key, out);
  return out;
}

export interface VehicleStyle {
  shape: VehicleShape;
  /** Its real length and width on screen, in pixels: the body, or for aircraft the rotor or wingspan. */
  len: number;
  wid: number;
  /** Which way it's pointing, in radians. */
  angle: number;
  /** Whose it is. */
  ring: string;
  alpha?: number;
  selected?: boolean;
  hp?: number;
  label?: string;
  /** How many people are inside. */
  riders?: number;
  dim?: boolean;
  /** Burnt out: drawn dark, where it was wrecked. */
  wreck?: boolean;
  /** Up in the air: its shadow falls on the ground below. */
  lifted?: boolean;
  now?: number;
}

/** Paintwork, by what it is. */
const PAINT: Record<VehicleShape, string> = {
  car: '#4a5568', bike: '#30353f', interceptor: '#22252c', armoured: '#8a919c', heli: '#55633f', jet: '#46505f',
};
const GLASS = 'rgba(150,200,240,0.75)';

/** A vehicle seen from above, nose along +x, before it's turned to face its way. */
function vehiclePath(ctx: CanvasRenderingContext2D, kind: VehicleShape, L: number, W: number): void {
  ctx.beginPath();
  switch (kind) {
    case 'bike':
      ctx.ellipse(0, 0, L / 2, W / 2, 0, 0, Math.PI * 2);
      break;
    case 'interceptor':
      ctx.moveTo(L / 2, 0);
      ctx.lineTo(L * 0.3, -W * 0.38);
      ctx.lineTo(-L * 0.42, -W / 2);
      ctx.lineTo(-L / 2, -W * 0.3);
      ctx.lineTo(-L / 2, W * 0.3);
      ctx.lineTo(-L * 0.42, W / 2);
      ctx.lineTo(L * 0.3, W * 0.38);
      ctx.closePath();
      break;
    case 'heli':
      // Fuselage and tail boom; the rotor goes over the top.
      ctx.ellipse(L * 0.08, 0, L * 0.26, L * 0.11, 0, 0, Math.PI * 2);
      ctx.rect(-L * 0.48, -L * 0.025, L * 0.32, L * 0.05);
      break;
    case 'jet':
      ctx.moveTo(L / 2, 0);
      ctx.lineTo(L * 0.18, -W * 0.08);
      ctx.lineTo(-L * 0.2, -W / 2);
      ctx.lineTo(-L * 0.34, -W / 2);
      ctx.lineTo(-L * 0.3, -W * 0.12);
      ctx.lineTo(-L / 2, -W * 0.2);
      ctx.lineTo(-L / 2, W * 0.2);
      ctx.lineTo(-L * 0.3, W * 0.12);
      ctx.lineTo(-L * 0.34, W / 2);
      ctx.lineTo(-L * 0.2, W / 2);
      ctx.lineTo(L * 0.18, W * 0.08);
      ctx.closePath();
      break;
    default:
      ctx.roundRect(-L / 2, -W / 2, L, W, W * (kind === 'armoured' ? 0.12 : 0.3));
  }
}

/** The details on top of the paintwork: windows, the cab, the rotor, the lift fans. */
function vehicleDetail(ctx: CanvasRenderingContext2D, s: VehicleStyle): void {
  const L = s.len;
  const W = s.wid;
  ctx.fillStyle = GLASS;
  switch (s.shape) {
    case 'car':
      ctx.fillRect(L * 0.08, -W * 0.38, L * 0.16, W * 0.76);
      ctx.fillRect(-L * 0.36, -W * 0.34, L * 0.1, W * 0.68);
      break;
    case 'interceptor':
      ctx.beginPath();
      ctx.ellipse(-L * 0.02, 0, L * 0.16, W * 0.2, 0, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'armoured':
      ctx.fillStyle = shadeHex(PAINT.armoured, 0.75);
      ctx.fillRect(L * 0.2, -W * 0.46, L * 0.28, W * 0.92);
      ctx.fillStyle = GLASS;
      ctx.fillRect(L * 0.38, -W * 0.36, L * 0.07, W * 0.72);
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.lineWidth = 1;
      for (const f of [-0.3, -0.05]) {
        ctx.beginPath();
        ctx.moveTo(L * f, -W * 0.42);
        ctx.lineTo(L * f, W * 0.42);
        ctx.stroke();
      }
      break;
    case 'bike':
      ctx.fillStyle = s.ring;
      ctx.beginPath();
      ctx.arc(-L * 0.05, 0, W * 0.45, 0, Math.PI * 2);
      ctx.fill();
      break;
    case 'heli': {
      ctx.beginPath();
      ctx.ellipse(L * 0.22, 0, L * 0.1, L * 0.08, 0, 0, Math.PI * 2);
      ctx.fill();
      // The rotor: a blur of a disc, and two blades going round.
      ctx.fillStyle = 'rgba(220,230,240,0.10)';
      ctx.beginPath();
      ctx.arc(L * 0.06, 0, L * 0.47, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(30,34,40,0.85)';
      ctx.lineWidth = Math.max(1.5, L * 0.025);
      const spin = (s.now ?? 0) / 90;
      pulseArea(ctx, L * 0.06, 0, L * 0.47 + 2);
      for (const k of [0, Math.PI / 2]) {
        const dx = Math.cos(spin + k) * L * 0.46;
        const dy = Math.sin(spin + k) * L * 0.46;
        ctx.beginPath();
        ctx.moveTo(L * 0.06 + dx, dy);
        ctx.lineTo(L * 0.06 - dx, -dy);
        ctx.stroke();
      }
      break;
    }
    case 'jet':
      ctx.beginPath();
      ctx.ellipse(L * 0.22, 0, L * 0.12, W * 0.05, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(20,24,30,0.8)';
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(-L * 0.18, side * W * 0.26, Math.min(L, W) * 0.08, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
  }
}

/** Below this length on screen a vehicle gets a marker to find it by, the way people get tokens. */
const MARKER_BELOW = 26;
const MARKER_R = 12;

/** Is it drawn too small to make out (or click) at this zoom? */
const needsMarker = (s: Pick<VehicleStyle, 'len'>): boolean => s.len < MARKER_BELOW;

export function drawVehicle(ctx: CanvasRenderingContext2D, x: number, y: number, s: VehicleStyle): void {
  const marker = needsMarker(s) && !s.wreck;
  // Always its real size; zoomed out that's tiny, so a marker goes over it (skip tiny bodies hidden under the marker).
  if (!marker || Math.max(s.len, s.wid) >= 4) drawBody(ctx, x, y, { ...s, selected: s.selected && !marker });
  if (marker) drawMarker(ctx, x, y, s);

  // What doesn't turn with it: its health, its name, and how many are inside.
  ctx.save();
  ctx.globalAlpha = s.alpha ?? 1;
  const half = marker ? MARKER_R : vehicleHalfHeight(s);
  let by = y + half + 5;
  if (s.hp !== undefined && !s.wreck) {
    drawHpBar(ctx, x, by, Math.max(28, Math.min(80, s.len)), s.hp);
    by += 8;
  }
  if (s.label) nameLabel(ctx, s.label, x, by, s.wreck ? '#a9a39b' : '#e8eef7');
  if (s.riders) {
    const k = Math.min(half, 40) * 0.75 + 4;
    ctx.fillStyle = 'rgba(0,0,0,0.85)';
    ctx.beginPath();
    ctx.arc(x + k, y - k, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = s.ring;
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(s.riders), x + k, y - k + 0.5);
  }
  ctx.restore();
}

/** A token over a vehicle too small to see: a little picture of it, the right way round, in its side's colour. */
function drawMarker(ctx: CanvasRenderingContext2D, x: number, y: number, s: VehicleStyle): void {
  ctx.save();
  ctx.globalAlpha = s.alpha ?? 1;
  if (s.selected) selectionRing(ctx, x, y, MARKER_R + 5, s.now);
  const sr = MARKER_R * 1.35 + 3;
  ctx.drawImage(shadowDisc(), x - sr, y - sr, 2 * sr, 2 * sr);
  ctx.fillStyle = '#141820';
  ctx.beginPath();
  ctx.arc(x, y, MARKER_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = s.ring;
  ctx.lineWidth = 2.5;
  ctx.stroke();
  const k = (MARKER_R * 1.5) / Math.max(s.len, s.wid);
  ctx.translate(x, y);
  ctx.rotate(s.angle);
  vehiclePath(ctx, s.shape, s.len * k, s.wid * k);
  ctx.fillStyle = shadeHex(PAINT[s.shape], 1.6);
  ctx.fill();
  if (s.dim) {
    ctx.fillStyle = 'rgba(10,12,16,0.45)';
    ctx.beginPath();
    ctx.arc(0, 0, MARKER_R, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/** The vehicle itself, its real size and the right way round. */
function drawBody(ctx: CanvasRenderingContext2D, x: number, y: number, s: VehicleStyle): void {
  const L = s.len;
  const W = s.wid;
  if (Math.max(L, W) < 1) return;
  if (s.lifted) {
    ctx.save();
    ctx.globalAlpha = (s.alpha ?? 1) * 0.35;
    ctx.translate(x + Math.max(4, L * 0.25), y + Math.max(6, L * 0.35));
    ctx.rotate(s.angle);
    vehiclePath(ctx, s.shape, L, W);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.restore();
  }
  ctx.save();
  ctx.globalAlpha = (s.alpha ?? 1) * (s.wreck ? 0.75 : 1);
  ctx.translate(x, y);
  ctx.rotate(s.angle);
  if (s.selected) {
    const pulse = selectPulse(s.now);
    vehiclePath(ctx, s.shape, L, W);
    ctx.strokeStyle = selectStroke(pulse);
    ctx.lineWidth = 7 + pulse * 2;
    ctx.stroke();
    pulseArea(ctx, 0, 0, Math.hypot(L, W) / 2 + 6);
  }
  ctx.save();
  ctx.translate(1.5, 2.5);
  vehiclePath(ctx, s.shape, L, W);
  ctx.fillStyle = 'rgba(0,0,0,0.36)';
  ctx.fill();
  ctx.restore();
  vehiclePath(ctx, s.shape, L, W);
  ctx.fillStyle = s.wreck ? '#2a2724' : PAINT[s.shape];
  ctx.fill();
  ctx.strokeStyle = s.wreck ? '#14110f' : s.ring;
  ctx.lineWidth = Math.max(1.5, Math.min(3, Math.min(L, W) * 0.08));
  ctx.stroke();
  if (!s.wreck) vehicleDetail(ctx, s);
  if (s.dim) {
    vehiclePath(ctx, s.shape, L, W);
    ctx.fillStyle = 'rgba(10,12,16,0.45)';
    ctx.fill();
  }
  ctx.restore();
}

/** How far a turned vehicle reaches up and down the screen from its middle. */
function vehicleHalfHeight(s: Pick<VehicleStyle, 'len' | 'wid' | 'angle'>): number {
  return (Math.abs(Math.sin(s.angle)) * s.len + Math.abs(Math.cos(s.angle)) * s.wid) / 2;
}

/** Is the screen point (px, py) on a vehicle drawn at (x, y), or the marker over it? A little slack either way. */
export function onVehicle(px: number, py: number, x: number, y: number, s: Pick<VehicleStyle, 'len' | 'wid' | 'angle'>): boolean {
  const dx = px - x;
  const dy = py - y;
  if (needsMarker(s)) return dx * dx + dy * dy <= (MARKER_R + 3) * (MARKER_R + 3);
  const ca = Math.cos(s.angle);
  const sa = Math.sin(s.angle);
  const along = dx * ca + dy * sa;
  const across = -dx * sa + dy * ca;
  return Math.abs(along) <= s.len / 2 + 4 && Math.abs(across) <= Math.max(s.wid / 2, 8) + 4;
}
