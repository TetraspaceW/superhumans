// Where on the map canvas things are pulsing. A frame drawn only to keep things pulsing redraws just these areas
// (see MapView), so whatever pulses must say where it is, as it's drawn.

let areas: number[] | null = null;

/**
 * Something being drawn on `ctx` pulses, all of it within `r` pixels of (x, y) in its current coordinates. Say so
 * for its largest extent, every frame it's drawn.
 */
export function pulseArea(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  if (!areas) return;
  const m = ctx.getTransform();
  const c = m.transformPoint({ x, y });
  // And a few pixels more for the smoothing of its edge.
  const k = r * Math.hypot(m.a, m.b) + 3;
  areas.push(Math.floor(c.x - k), Math.floor(c.y - k), Math.ceil(c.x + k), Math.ceil(c.y + k));
}

/** Note the pulsing areas of whatever `draw` draws: rectangles in device pixels, four numbers each. */
export function pulsesOf(draw: () => void): number[] {
  const found: number[] = [];
  areas = found;
  try {
    draw();
  } finally {
    areas = null;
  }
  return found;
}
