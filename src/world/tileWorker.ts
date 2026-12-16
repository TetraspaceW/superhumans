import { renderTile } from './terrain';

export interface TileJob {
  key: string;
  x0: number;
  y0: number;
  s: number;
  size: number;
  seed: number;
  plans: boolean;
}

const ctx = self as unknown as {
  onmessage: (e: MessageEvent<TileJob>) => void;
  postMessage: (msg: unknown, transfer: Transferable[]) => void;
};

let buf = new Uint8ClampedArray(0);
let img: ImageData | null = null;

ctx.onmessage = (e) => {
  const { key, x0, y0, s, size, seed, plans } = e.data;
  if (buf.length !== size * size * 4) {
    buf = new Uint8ClampedArray(size * size * 4);
    img = new ImageData(buf, size, size);
  }
  renderTile(buf, x0, y0, s, size, seed, plans);
  void createImageBitmap(img!).then((bmp) => {
    ctx.postMessage({ key, bmp }, [bmp]);
  });
};
