import { describe, expect, it } from 'vitest';
import { Camera, MAX_MPP, finiteView, zoomPath, type View } from '../src/render/camera';

const WIDTH = 1600;

describe('camera flights', () => {
  // Zooming far out while hardly moving used to round ln(√(b² + 1) − b) to ln(0) and turn the whole path NaN: the
  // punch playtest's squad framed close, then focused on a Mover 10's 100 km move; or Region pressed near HQ.
  const flights: [string, View, View][] = [
    ['out to a Mover 10 move', { x: 2000.5, y: 1500.5, mpp: 1 / 30 }, { x: 2001, y: 1500, mpp: MAX_MPP }],
    ['out to the region from HQ', { x: 3, y: 2, mpp: 0.05 }, { x: 0, y: 0, mpp: MAX_MPP }],
    ['back in from the region', { x: 0, y: 0, mpp: MAX_MPP }, { x: 3, y: 2, mpp: 0.05 }],
    ['across the city', { x: 0, y: 0, mpp: 2 }, { x: 5000, y: 3000, mpp: 0.1 }],
  ];
  for (const [name, a, b] of flights) {
    it(`stays somewhere all the way: ${name}`, () => {
      const path = zoomPath(a, b, WIDTH);
      expect(Number.isFinite(path.cost)).toBe(true);
      for (let i = 0; i <= 20; i++) expect(finiteView(path.at(i / 20))).toBe(true);
      const start = path.at(0);
      const end = path.at(1);
      expect(start.x).toBeCloseTo(a.x, 3);
      expect(start.mpp / a.mpp).toBeCloseTo(1, 6);
      expect(end.x).toBeCloseTo(b.x, 3);
      expect(end.y).toBeCloseTo(b.y, 3);
      expect(end.mpp / b.mpp).toBeCloseTo(1, 6);
    });
  }

  it('costs the same out as back in', () => {
    const near = { x: 3, y: 2, mpp: 0.05 };
    const far = { x: 0, y: 0, mpp: MAX_MPP };
    expect(zoomPath(near, far, WIDTH).cost).toBeCloseTo(zoomPath(far, near, WIDTH).cost, 9);
  });
});

describe('camera recovery', () => {
  it('goes back to the last view that was all numbers', () => {
    const cam = new Camera();
    cam.set({ x: 120, y: -40, mpp: 2 });
    expect(cam.recover()).toBe(false);
    cam.x = NaN;
    cam.mpp = Infinity;
    expect(cam.recover()).toBe(true);
    expect(cam.view).toEqual({ x: 120, y: -40, mpp: 2 });
    expect(cam.recover()).toBe(false);
  });
});
