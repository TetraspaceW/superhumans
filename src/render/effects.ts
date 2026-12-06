// Short-lived visual effects anchored in world space (metres), drawn in CSS-pixel space.

import type { Camera } from './camera';

export interface Effect {
  start: number;
  dur: number;
  draw(ctx: CanvasRenderingContext2D, cam: Camera, t: number): void;
}

interface WP {
  x: number;
  y: number;
}

const now = () => performance.now();

export function ring(p: WP, rWorld: number, color: string, dur = 700, minPx = 14): Effect {
  return {
    start: now(), dur,
    draw(ctx, cam, t) {
      const r = Math.max(minPx * (0.3 + t), (rWorld / cam.mpp) * (0.15 + 0.85 * Math.sqrt(t)));
      ctx.globalAlpha = 1 - t;
      ctx.strokeStyle = color;
      ctx.lineWidth = 3 + 6 * (1 - t);
      ctx.beginPath();
      ctx.arc(cam.sx(p.x), cam.sy(p.y), r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
    },
  };
}

export function flash(p: WP, color: string, px = 70, dur = 320): Effect {
  return {
    start: now(), dur,
    draw(ctx, cam, t) {
      const x = cam.sx(p.x);
      const y = cam.sy(p.y);
      const r = px * (0.5 + t);
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(255,255,255,${0.95 * (1 - t)})`);
      g.addColorStop(0.35, withAlpha(color, 0.7 * (1 - t)));
      g.addColorStop(1, withAlpha(color, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    },
  };
}

export function beam(a: WP, b: WP, color: string, width = 5, dur = 480): Effect {
  return {
    start: now(), dur,
    draw(ctx, cam, t) {
      const grow = Math.min(1, t * 4);
      const x0 = cam.sx(a.x);
      const y0 = cam.sy(a.y);
      const x1 = x0 + (cam.sx(b.x) - x0) * grow;
      const y1 = y0 + (cam.sy(b.y) - y0) * grow;
      ctx.lineCap = 'round';
      ctx.globalAlpha = 1 - t * t;
      ctx.strokeStyle = color;
      ctx.lineWidth = width * 2.4;
      ctx.globalAlpha *= 0.35;
      line(ctx, x0, y0, x1, y1);
      ctx.globalAlpha = 1 - t * t;
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = width * 0.6;
      line(ctx, x0, y0, x1, y1);
      ctx.globalAlpha = 1;
    },
  };
}

export function trail(a: WP, b: WP, color: string, dur = 900): Effect {
  return {
    start: now(), dur,
    draw(ctx, cam, t) {
      ctx.globalAlpha = 0.7 * (1 - t);
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.setLineDash([10, 8]);
      line(ctx, cam.sx(a.x), cam.sy(a.y), cam.sx(b.x), cam.sy(b.y));
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    },
  };
}

export function trailPath(pts: WP[], color: string, dur = 900): Effect {
  return {
    start: now(), dur,
    draw(ctx, cam, t) {
      ctx.globalAlpha = 0.7 * (1 - t);
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      pts.forEach((p, i) => (i ? ctx.lineTo(cam.sx(p.x), cam.sy(p.y)) : ctx.moveTo(cam.sx(p.x), cam.sy(p.y))));
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    },
  };
}

/** A building coming down: a dust cloud billowing out of its footprint. */
export function dust(x0: number, y0: number, x1: number, y1: number, dur = 1600): Effect {
  return {
    start: now(), dur,
    draw(ctx, cam, t) {
      const grow = 2 + 10 * Math.sqrt(t);
      const pad = Math.max(grow / cam.mpp, 6 * t);
      ctx.globalAlpha = 0.55 * (1 - t);
      ctx.fillStyle = '#b9ada0';
      ctx.fillRect(cam.sx(x0) - pad, cam.sy(y0) - pad, (x1 - x0) / cam.mpp + 2 * pad, (y1 - y0) / cam.mpp + 2 * pad);
      ctx.globalAlpha = 1;
    },
  };
}

export function floatText(p: WP, text: string, color: string, size = 18, dur = 1300, dy = 0): Effect {
  return {
    start: now(), dur,
    draw(ctx, cam, t) {
      const x = cam.sx(p.x);
      const y = cam.sy(p.y) - 26 - dy - 34 * t;
      ctx.globalAlpha = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25;
      ctx.font = `800 ${size}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y);
      ctx.globalAlpha = 1;
    },
  };
}

function line(ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

export function withAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a.toFixed(3)})`;
}
