// Renders terrain previews to PNG for eyeballing.
// run with: bun scripts/preview-terrain.ts <outdir> [seed]
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { renderTile } from '../src/world/terrain';

function crc32(buf: Uint8Array): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(rgba: Uint8ClampedArray, w: number, h: number): Buffer {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    Buffer.from(rgba.buffer, y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]);
}

const out = process.argv[2] ?? '/tmp/terrain-preview';
mkdirSync(out, { recursive: true });
const seed = Number(process.argv[3] ?? 1234);
const N = 512;
const views: [string, number, number, number][] = [
  // name, centre x, centre y, view width (m)
  ['region', 0, 0, 110_000],
  ['city', 0, 0, 20_000],
  ['district', 2_300, 1_700, 2_000],
  ['block', 2_350, 1_750, 200],
  ['street', 2_400, 1_800, 24],
  ['suburb', -20_000, 0, 300],
  ['rural', 37_000, -22_800, 1_500],
  ['rural-close', 37_000, -22_800, 60],
  ['beach', -29_940, 21_450, 300],
];
for (const [name, cx, cy, w] of views) {
  const s = w / N;
  const buf = new Uint8ClampedArray(N * N * 4);
  const t0 = performance.now();
  renderTile(buf, cx - w / 2, cy - w / 2, s, N, seed);
  const ms = performance.now() - t0;
  writeFileSync(`${out}/${name}.png`, png(buf, N, N));
  console.log(`${name}: ${ms.toFixed(0)} ms (${((ms / (N * N)) * 1e6).toFixed(0)} ns/sample)`);
}
