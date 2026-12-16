export interface View {
  x: number;
  y: number;
  /** Metres per CSS pixel. */
  mpp: number;
}

export const MIN_MPP = 1 / 140;
export const MAX_MPP = 260;

export const clampMpp = (m: number): number => Math.min(MAX_MPP, Math.max(MIN_MPP, m));

/** Is `v` somewhere: all numbers, none of them NaN or infinite, and zoomed by some positive amount? */
export const finiteView = (v: View): boolean => Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.mpp) && v.mpp > 0;

export class Camera implements View {
  x = 0;
  y = 0;
  mpp = 50;
  w = 1;
  h = 1;
  /** The last view that was somewhere, to go back to (see `recover`). */
  private good: View = { x: 0, y: 0, mpp: 50 };

  set(v: View): void {
    this.x = v.x;
    this.y = v.y;
    this.mpp = clampMpp(v.mpp);
  }

  get view(): View {
    return { x: this.x, y: this.y, mpp: this.mpp };
  }

  /**
   * If a NaN or an infinity has got into the view, go back to the last view that was all numbers, and say so (true).
   * Otherwise remember this view as that one.
   */
  recover(): boolean {
    if (finiteView(this)) {
      this.good.x = this.x;
      this.good.y = this.y;
      this.good.mpp = this.mpp;
      return false;
    }
    this.set(this.good);
    return true;
  }

  sx(wx: number): number {
    return (wx - this.x) / this.mpp + this.w / 2;
  }

  sy(wy: number): number {
    return (wy - this.y) / this.mpp + this.h / 2;
  }

  wx(sx: number): number {
    return (sx - this.w / 2) * this.mpp + this.x;
  }

  wy(sy: number): number {
    return (sy - this.h / 2) * this.mpp + this.y;
  }

  /** Which tiles `span` metres across the view covers: x0..x1 by y0..y1, all of them included. */
  tiles(span: number): { x0: number; x1: number; y0: number; y1: number } {
    return {
      x0: Math.floor(this.wx(0) / span),
      x1: Math.floor(this.wx(this.w) / span),
      y0: Math.floor(this.wy(0) / span),
      y1: Math.floor(this.wy(this.h) / span),
    };
  }

  /** Zoom by `factor` keeping the world point under (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const wx = this.wx(sx);
    const wy = this.wy(sy);
    this.mpp = clampMpp(this.mpp * factor);
    this.x = wx - (sx - this.w / 2) * this.mpp;
    this.y = wy - (sy - this.h / 2) * this.mpp;
  }

  /** View that fits a world-space box with `pad` CSS pixels of margin. */
  fit(minX: number, minY: number, maxX: number, maxY: number, pad = 80, minMpp = MIN_MPP): View {
    const w = Math.max(1, this.w - pad * 2);
    const h = Math.max(1, this.h - pad * 2);
    const mpp = Math.max(minMpp, (maxX - minX) / w, (maxY - minY) / h);
    return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, mpp: clampMpp(mpp) };
  }
}

/**
 * Smooth, efficient zoom-and-pan between two views (van Wijk & Nuij 2003):
 * zooms out just enough to make a long pan short, then back in. This is what
 * lets the camera follow a Mover across 60 km and land on a punch at 1 m.
 */
export function zoomPath(a: View, b: View, widthPx: number): { at: (t: number) => View; cost: number } {
  const rho = Math.SQRT2;
  const rho2 = 2;
  const rho4 = 4;
  const w0 = a.mpp * widthPx;
  const w1 = b.mpp * widthPx;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d2 = dx * dx + dy * dy;
  if (d2 < 1e-9 * w0 * w0) {
    const S = Math.log(w1 / w0) / rho;
    return {
      cost: Math.abs(S),
      at: (t) => ({ x: a.x + t * dx, y: a.y + t * dy, mpp: a.mpp * Math.exp(rho * t * S) }),
    };
  }
  const d1 = Math.sqrt(d2);
  const b0 = (w1 * w1 - w0 * w0 + rho4 * d2) / (2 * w0 * rho2 * d1);
  const b1 = (w1 * w1 - w0 * w0 - rho4 * d2) / (2 * w1 * rho2 * d1);
  // ln(√(b² + 1) − b), which is −asinh(b). Worked out as written, a big b (zooming far out while hardly moving)
  // rounds it to ln(0), and the whole path comes out NaN.
  const r0 = -Math.asinh(b0);
  const r1 = -Math.asinh(b1);
  const S = (r1 - r0) / rho;
  const coshr0 = Math.cosh(r0);
  return {
    cost: Math.abs(S),
    at: (t) => {
      const s = t * S;
      const u = (w0 / (rho2 * d1)) * (coshr0 * Math.tanh(rho * s + r0) - Math.sinh(r0));
      return { x: a.x + u * dx, y: a.y + u * dy, mpp: (w0 * coshr0) / Math.cosh(rho * s + r0) / widthPx };
    },
  };
}

export const easeInOut = (t: number): number => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
