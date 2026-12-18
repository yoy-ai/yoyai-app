#!/usr/bin/env node
/**
 * Generates a minimal, valid 1x1 PNG carrying a known tEXt chunk.
 * Used as the checked-in fixture for read-verify-png (ledger 217).
 *
 * Deterministic output — re-running always produces identical bytes.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// CRC32 (PNG spec: polynomial 0xEDB88320)
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

// IHDR: 1x1, 8-bit grayscale
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(1, 0); // width
ihdr.writeUInt32BE(1, 4); // height
ihdr[8] = 8; // bit depth
ihdr[9] = 0; // color type: grayscale
ihdr[10] = 0; // compression
ihdr[11] = 0; // filter
ihdr[12] = 0; // interlace

// tEXt chunk: keyword NUL text
const KEYWORD = "Record";
const EMBEDDED_TEXT = process.argv[2] || "GRACE-PNG-PROOF-217";
const textData = Buffer.concat([Buffer.from(KEYWORD, "latin1"), Buffer.from([0]), Buffer.from(EMBEDDED_TEXT, "latin1")]);

// IDAT: one scanline, filter byte 0 + one gray pixel (0x00)
const idat = zlib.deflateSync(Buffer.from([0x00, 0x00]));

const png = Buffer.concat([
  SIGNATURE,
  chunk("IHDR", ihdr),
  chunk("tEXt", textData),
  chunk("IDAT", idat),
  chunk("IEND", Buffer.alloc(0)),
]);

const out = path.join(__dirname, "..", "src", "tests", "fixtures", "grace-png-text-217.png");
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, png);
console.log(JSON.stringify({ path: out, bytes: png.length, embedded: EMBEDDED_TEXT }));
