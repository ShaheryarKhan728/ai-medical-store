// Draws the PWA icons (teal square + white medical cross) as PNGs with no dependencies.
// Usage: node scripts/make-icons.mjs  -> writes public/icons/*.png
import { writeFileSync, mkdirSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");
const TEAL = [0x0f, 0x76, 0x6e];
const WHITE = [0xff, 0xff, 0xff];

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

/**
 * size: pixels. crossScale: cross arm length as a fraction of the size.
 * rounded: transparent rounded corners (normal icon); maskable icons are full-bleed.
 */
function icon(size, { crossScale, rounded }) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const arm = (size * crossScale) / 2; // half of cross length
  const bar = arm / 3; // half of bar thickness
  const c = size / 2;
  const r = rounded ? size * 0.18 : 0;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const px = x + 0.5, py = y + 0.5;
      let inside = true;
      if (r) {
        const dx = Math.max(r - px, 0, px - (size - r));
        const dy = Math.max(r - py, 0, py - (size - r));
        inside = dx * dx + dy * dy <= r * r;
      }
      const dx = Math.abs(px - c), dy = Math.abs(py - c);
      const cross = (dx <= bar && dy <= arm) || (dy <= bar && dx <= arm);
      const col = cross ? WHITE : TEAL;
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = col[0]; raw[o + 1] = col[1]; raw[o + 2] = col[2]; raw[o + 3] = inside ? 255 : 0;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

mkdirSync(OUT, { recursive: true });
const files = {
  "icon-192.png": icon(192, { crossScale: 0.6, rounded: true }),
  "icon-512.png": icon(512, { crossScale: 0.6, rounded: true }),
  // Maskable: full-bleed background, cross kept inside the 80% safe zone.
  "icon-maskable-512.png": icon(512, { crossScale: 0.44, rounded: false }),
  // iOS ignores transparency and rounds corners itself.
  "apple-touch-icon.png": icon(180, { crossScale: 0.56, rounded: false }),
};
for (const [name, buf] of Object.entries(files)) {
  writeFileSync(join(OUT, name), buf);
  console.log("wrote", join("public/icons", name), buf.length, "bytes");
}
