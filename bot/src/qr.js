/* QR code of the connection code as a PNG (qrcode-generator for the matrix, node:zlib for the PNG). The dependency is
   optional: without it the panel sends the code as text only. */
"use strict";
const zlib = require("node:zlib");

let qrgen = null;
try { qrgen = require("qrcode-generator"); } catch { qrgen = null; }

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, "ascii"), data]), crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/* a square boolean matrix → 8-bit grayscale PNG, `scale` pixels per module, 4-module quiet zone */
function matrixPng(isDark, n, scale = 8, quiet = 4) {
  const size = (n + 2 * quiet) * scale, raw = Buffer.alloc((size + 1) * size, 255);
  for (let y = 0; y < size; y++) {
    raw[y * (size + 1)] = 0;
    const my = Math.floor(y / scale) - quiet;
    for (let x = 0; x < size; x++) {
      const mx = Math.floor(x / scale) - quiet;
      if (my >= 0 && my < n && mx >= 0 && mx < n && isDark(my, mx)) raw[y * (size + 1) + 1 + x] = 0;
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
/* text → PNG buffer, or null when qrcode-generator is not installed */
function qrPng(text) {
  if (!qrgen) return null;
  const q = qrgen(0, "M");
  q.addData(String(text), "Byte");
  q.make();
  return matrixPng((r, c) => q.isDark(r, c), q.getModuleCount());
}
module.exports = { qrPng, matrixPng, available: () => !!qrgen };
