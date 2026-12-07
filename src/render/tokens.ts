// Canvas drawing for unit tokens and map markers, in CSS-pixel space.

/** Your side, the villains, and civilians caught in the middle. */
export const TEAM_COLORS = ['#4da3ff', '#ff4d5e', '#f2d36b'] as const;
/** What a civilian's token is filled with, since they have no powers to colour it. */
export const CIVILIAN_FILL = '#8d96a6';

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

export function drawToken(ctx: CanvasRenderingContext2D, x: number, y: number, s: TokenStyle): void {
  ctx.save();
  ctx.globalAlpha = s.alpha ?? 1;
  const r = s.r;
  if (s.selected) {
    const pulse = 0.5 + 0.5 * Math.sin((s.now ?? 0) / 220);
    ctx.strokeStyle = `rgba(255,255,255,${0.45 + 0.4 * pulse})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, r + 6 + pulse * 2, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#141820';
  shape(ctx, x, y, r, s.square);
  ctx.fill();
  ctx.shadowBlur = 0;
  const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.3, r * 0.1, x, y, r);
  g.addColorStop(0, s.fill);
  g.addColorStop(1, shadeHex(s.fill, 0.45));
  ctx.fillStyle = g;
  shape(ctx, x, y, r * 0.8, s.square);
  ctx.fill();
  ctx.strokeStyle = s.ring;
  ctx.lineWidth = Math.max(2.5, r * 0.18);
  if (s.dashed) ctx.setLineDash([4, 3]);
  shape(ctx, x, y, r * 0.9, s.square);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#fff';
  ctx.font = `700 ${Math.round(r * 0.95)}px "DejaVu Sans", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.65)';
  ctx.strokeText(s.symbol, x, y + 1);
  ctx.fillText(s.symbol, x, y + 1);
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
    const w = Math.max(24, r * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fillRect(x - w / 2 - 1, by - 1, w + 2, 6);
    ctx.fillStyle = s.hp > 0.5 ? '#5de08a' : s.hp > 0.25 ? '#f0c04a' : '#ff5a5a';
    ctx.fillRect(x - w / 2, by, w * Math.max(0, Math.min(1, s.hp)), 4);
    by += 8;
  }
  if (s.label) {
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.strokeText(s.label, x, by);
    ctx.fillStyle = '#e8eef7';
    ctx.fillText(s.label, x, by);
  }
  if (s.badge) {
    ctx.font = '700 10px system-ui, sans-serif';
    const w = ctx.measureText(s.badge).width + 8;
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
    const pulse = 0.5 + 0.5 * Math.sin(now / 220);
    ctx.strokeStyle = `rgba(255,255,255,${0.45 + 0.4 * pulse})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, r + 6 + pulse * 2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.strokeText(`${selectedName} +${n - 1}`, x, y + r + 8);
    ctx.fillStyle = '#e8eef7';
    ctx.fillText(`${selectedName} +${n - 1}`, x, y + r + 8);
  }
  ctx.shadowColor = 'rgba(0,0,0,0.6)';
  ctx.shadowBlur = 8;
  ctx.fillStyle = '#141820';
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  let a = -Math.PI / 2;
  for (const team of [0, 1, 2] as const) {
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
  const n = parseInt(hex.slice(1), 16);
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v * f)));
  return `rgb(${c((n >> 16) & 255)},${c((n >> 8) & 255)},${c(n & 255)})`;
}
