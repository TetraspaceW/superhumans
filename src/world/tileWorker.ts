import { renderTile } from './terrain';

export interface TileJob {
  key: string;
  x0: number;
  y0: number;
  s: number;
  size: number;
  seed: number;
}

const ctx = self as unknown as {
  onmessage: (e: MessageEvent<TileJob>) => void;
  postMessage: (msg: unknown, transfer: Transferable[]) => void;
};

ctx.onmessage = (e) => {
  const { key, x0, y0, s, size, seed } = e.data;
  const buf = new Uint8ClampedArray(size * size * 4);
  renderTile(buf, x0, y0, s, size, seed);
  ctx.postMessage({ key, buf }, [buf.buffer]);
};
