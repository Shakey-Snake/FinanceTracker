// Generates the PWA icons as PNGs with no dependencies (zlib + a tiny PNG encoder).
// Usage: node scripts/generate-icons.mjs
// Design: teal background with a white rising chart line (matches public/favicon.svg).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const outDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../apps/web/public/icons',
);
const BG = [0x0f, 0x76, 0x6e];
const FG = [0xff, 0xff, 0xff];
// Chart line in a 32x32 design grid (same as favicon.svg): M8 22 l5-6 4 3 7-9
const LINE = [
  [8, 22],
  [13, 16],
  [17, 19],
  [24, 10],
];

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function distToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax;
  const dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * @param size  output pixels
 * @param glyphScale  fraction of the canvas the 32-unit design occupies (smaller for maskable)
 * @param radius  corner radius as a fraction of size (0 = full bleed square)
 */
function render(size, { glyphScale = 1, radius = 0.22 } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  const unit = (size * glyphScale) / 32;
  const offset = (size - size * glyphScale) / 2;
  const half = (2.6 * unit) / 2; // stroke width 2.6 in design units
  const r = radius * size;
  const SS = 4; // supersampling per axis

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let inside = 0;
      let ink = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          // Rounded-rect mask.
          const cx = Math.min(Math.max(px, r), size - r);
          const cy = Math.min(Math.max(py, r), size - r);
          if (r > 0 && Math.hypot(px - cx, py - cy) > r) continue;
          inside++;
          const gx = (px - offset) / unit;
          const gy = (py - offset) / unit;
          let d = Infinity;
          for (let i = 0; i < LINE.length - 1; i++)
            d = Math.min(d, distToSegment(gx, gy, LINE[i], LINE[i + 1]));
          if (d * unit <= half) ink++;
        }
      }
      const i = (y * size + x) * 4;
      const n = SS * SS;
      const t = inside ? ink / inside : 0;
      for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(BG[c] * (1 - t) + FG[c] * t);
      rgba[i + 3] = Math.round((inside / n) * 255);
    }
  }
  return encodePng(size, rgba);
}

fs.mkdirSync(outDir, { recursive: true });
const icons = {
  'icon-192.png': render(192),
  'icon-512.png': render(512),
  // Maskable: full-bleed background, glyph inside the 80% safe zone.
  'icon-maskable-512.png': render(512, { glyphScale: 0.8, radius: 0 }),
  // iOS applies its own rounding.
  'apple-touch-icon.png': render(180, { radius: 0 }),
};
for (const [name, png] of Object.entries(icons)) {
  fs.writeFileSync(path.join(outDir, name), png);
  console.log(`${name}  ${png.length} bytes`);
}
