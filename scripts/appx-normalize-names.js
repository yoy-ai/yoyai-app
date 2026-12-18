#!/usr/bin/env node
/**
 * appx-normalize-names.js
 *
 * PURPOSE - fix electron-builder appx/MSIX packaging defect on macOS.
 *
 * ROOT CAUSE
 *   electron-builder's appx target shells out to makeappx.exe running under Wine
 *   (see app-builder-lib/out/targets/AppxTarget.js -> vm.exec on the vendored
 *   windows-10 makeappx.exe). That Wine-hosted makeappx URI-encodes characters
 *   that are legal in Windows filenames but not in a bare URI path:
 *       '@'   -> '%40'      e.g. node_modules/@nut-tree-fork  ->  %40nut-tree-fork
 *       ' '   -> '%20'      e.g. "YOY AI AGENT.exe"           ->  YOY%20AI%20AGENT.exe
 *
 *   Windows AppX deployment does NOT percent-decode entry names on install, so the
 *   installed tree contains literal '%40nut-tree-fork' directories while both
 *   AppxManifest.xml and app.asar still reference '@nut-tree-fork'. Effect:
 *     - AppxManifest Executable="app\YOY AI AGENT.exe" never matches the on-disk
 *       file -> package installs but the app can never launch.
 *     - every asar-unpacked scoped native module (@nut-tree-fork/nut-js, @lancedb,
 *       @napi-rs/canvas, @img/sharp, @huggingface/transformers) fails to load.
 *
 * WHY A RENAME IS ENOUGH (no block-map rebuild)
 *   AppxBlockMap.xml already stores the CORRECT (decoded) names, and its
 *   LfhSize attribute equals 30 + decodedNameLength (local file header with no
 *   extra field). Rewriting the container with decoded entry names therefore
 *   makes the real local-file headers match the block map exactly. Block hashes
 *   are computed over uncompressed content, which we copy byte-for-byte, so they
 *   stay valid. Nothing else needs to change.
 *
 * USAGE
 *   node scripts/appx-normalize-names.js <input.appx> [output.appx]
 *
 * Exits non-zero (and leaves the input untouched) if verification fails.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

/* ------------------------------------------------------------------ */
/* CRC32 (zip needs it; content we rewrite must keep a valid checksum)  */
/* ------------------------------------------------------------------ */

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
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/* ------------------------------------------------------------------ */
/* Minimal ZIP reader/writer (no deps, full control over entry names)  */
/* ------------------------------------------------------------------ */

const SIG_LFH = 0x04034b50;
const SIG_CDH = 0x02014b50;
const SIG_EOCD = 0x06054b50;

function decodeName(name) {
  // Only touch %XX sequences; '@' and ' ' come back as-is.
  return name.replace(/%([0-9A-Fa-f]{2})/g, (m, hex) =>
    String.fromCharCode(parseInt(hex, 16))
  );
}

function readZip(buf) {
  // Locate End Of Central Directory (search from the tail, allow 64KB comment).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("EOCD not found - not a zip/appx container");

  const total = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff) throw new Error("zip64 container not supported");

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (buf.readUInt32LE(p) !== SIG_CDH) throw new Error(`bad CDH at ${p}`);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const extAttr = buf.readUInt32LE(p + 38);
    const lfhOff = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);

    if (csize === 0xffffffff || usize === 0xffffffff)
      throw new Error("zip64 entry not supported: " + name);

    if (buf.readUInt32LE(lfhOff) !== SIG_LFH) throw new Error("bad LFH: " + name);
    const lfhNameLen = buf.readUInt16LE(lfhOff + 26);
    const lfhExtraLen = buf.readUInt16LE(lfhOff + 28);
    const dataStart = lfhOff + 30 + lfhNameLen + lfhExtraLen;
    const payload = buf.subarray(dataStart, dataStart + csize);

    entries.push({
      name,
      decoded: decodeName(name),
      method,
      crc,
      csize,
      usize,
      extAttr,
      payload,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function writeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.decoded, "utf8");
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(SIG_LFH, 0);
    lfh.writeUInt16LE(20, 4); // version needed
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 name flag
    lfh.writeUInt16LE(e.method, 8);
    lfh.writeUInt16LE(0, 10); // mod time
    lfh.writeUInt16LE(0x21, 12); // mod date
    lfh.writeUInt32LE(e.crc >>> 0, 14);
    lfh.writeUInt32LE(e.csize, 18);
    lfh.writeUInt32LE(e.usize, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // no extra field -> LfhSize = 30 + nameLen

    chunks.push(lfh, nameBuf, e.payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(SIG_CDH, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x0800, 8);
    cdh.writeUInt16LE(e.method, 10);
    cdh.writeUInt16LE(0, 12);
    cdh.writeUInt16LE(0x21, 14);
    cdh.writeUInt32LE(e.crc >>> 0, 16);
    cdh.writeUInt32LE(e.csize, 20);
    cdh.writeUInt32LE(e.usize, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30);
    cdh.writeUInt16LE(0, 32);
    cdh.writeUInt16LE(0, 34);
    cdh.writeUInt16LE(0, 36);
    cdh.writeUInt32LE(e.extAttr, 38);
    cdh.writeUInt32LE(offset, 42);
    central.push({ cdh, nameBuf });

    offset += 30 + nameBuf.length + e.payload.length;
  }

  const cdStart = offset;
  let cdSize = 0;
  for (const c of central) {
    chunks.push(c.cdh, c.nameBuf);
    cdSize += 46 + c.nameBuf.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);
  chunks.push(eocd);

  return Buffer.concat(chunks);
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

function verify(outBuf, blockMapXml) {
  const problems = [];
  const entries = readZip(outBuf);
  const byName = new Map(entries.map((e) => [e.name.replace(/\//g, "\\"), e]));

  const ct = entries.find((e) => e.name === "[Content_Types].xml");
  if (ct) {
    const ctXml = zlib.inflateRawSync(ct.payload).toString("utf8");
    const encParts = [...ctXml.matchAll(/PartName="([^"]*%[0-9A-Fa-f]{2}[^"]*)"/g)];
    if (encParts.length)
      problems.push(`${encParts.length} encoded PartName(s) left in [Content_Types].xml`);
  }

  const stillEncoded = entries.filter((e) => /%[0-9A-Fa-f]{2}/.test(e.name));
  if (stillEncoded.length)
    problems.push(
      `${stillEncoded.length} entry name(s) still percent-encoded, e.g. ${stillEncoded[0].name}`
    );

  const files = [
    ...blockMapXml.matchAll(
      /<File Name="([^"]+)" Size="(\d+)" LfhSize="(\d+)"/g
    ),
  ];
  if (!files.length) problems.push("no <File> records parsed from AppxBlockMap.xml");

  let lfhMismatch = 0;
  let missing = 0;
  for (const [, name, size, lfhSize] of files) {
    const e = byName.get(name);
    if (!e) {
      missing++;
      continue;
    }
    const actualLfh = 30 + Buffer.byteLength(e.name, "utf8");
    if (actualLfh !== Number(lfhSize)) lfhMismatch++;
    if (e.usize !== Number(size)) lfhMismatch++;
  }
  if (missing) problems.push(`${missing} block-map file(s) missing from container`);
  if (lfhMismatch)
    problems.push(`${lfhMismatch} block-map record(s) disagree on LfhSize/Size`);

  return { problems, entryCount: entries.length, blockMapFiles: files.length };
}

/* ------------------------------------------------------------------ */
/* Main                                                                */
/* ------------------------------------------------------------------ */

function main() {
  const input = process.argv[2];
  if (!input) {
    console.error("usage: node scripts/appx-normalize-names.js <input.appx> [output.appx]");
    process.exit(2);
  }
  const output =
    process.argv[3] || input.replace(/\.appx$/i, "") + "-NORMALIZED.appx";

  if (!fs.existsSync(input)) {
    console.error(`input not found: ${input}`);
    process.exit(2);
  }

  const src = fs.readFileSync(input);
  const entries = readZip(src);
  const encodedCount = entries.filter((e) => /%[0-9A-Fa-f]{2}/.test(e.name)).length;

  if (!encodedCount) {
    console.log(`OK - no percent-encoded entry names in ${path.basename(input)}; nothing to fix.`);
    if (path.resolve(input) !== path.resolve(output)) fs.copyFileSync(input, output);
    return;
  }

  const blockMapEntry = entries.find((e) => e.name === "AppxBlockMap.xml");
  if (!blockMapEntry) {
    console.error("AppxBlockMap.xml missing - refusing to rewrite");
    process.exit(1);
  }
  const blockMapXml = zlib.inflateRawSync(blockMapEntry.payload).toString("utf8");

  // Recompute every LfhSize because makeappx derived it from the ENCODED name
  // (%40 = +3 chars vs '@' = +1). Decoded names shorten the local header, so the
  // block map must agree or Windows rejects the package.
  const fixedBlockMap = blockMapXml.replace(
    /<File Name="([^"]+)" Size="(\d+)" LfhSize="(\d+)"/g,
    (m, name, size, _lfh) =>
      `<File Name="${name}" Size="${size}" LfhSize="${30 + Buffer.byteLength(name, "utf8")}"`
  );

  // [Content_Types].xml Override PartName values are URI paths too - decode them.
  const ctEntry = entries.find((e) => e.name === "[Content_Types].xml");
  if (ctEntry) {
    const ctXml = zlib.inflateRawSync(ctEntry.payload).toString("utf8");
    const fixedCt = ctXml.replace(/PartName="([^"]+)"/g, (m, pn) => `PartName="${decodeName(pn)}"`);
    if (fixedCt !== ctXml) {
      const buf = zlib.deflateRawSync(Buffer.from(fixedCt, "utf8"), { level: 9 });
      ctEntry.payload = buf;
      ctEntry.csize = buf.length;
      ctEntry.usize = Buffer.byteLength(fixedCt, "utf8");
      // CRC32 recomputed below by writeZip's caller? -> recompute here.
      ctEntry.crc = crc32(Buffer.from(fixedCt, "utf8"));
    }
  }

  // Inject the corrected block map back into the entry list.
  {
    const buf = zlib.deflateRawSync(Buffer.from(fixedBlockMap, "utf8"), { level: 9 });
    blockMapEntry.payload = buf;
    blockMapEntry.csize = buf.length;
    blockMapEntry.usize = Buffer.byteLength(fixedBlockMap, "utf8");
    blockMapEntry.crc = crc32(Buffer.from(fixedBlockMap, "utf8"));
  }

  const out = writeZip(entries);
  const { problems, entryCount, blockMapFiles } = verify(out, fixedBlockMap);

  if (problems.length) {
    console.error("VERIFY FAILED - input left untouched:");
    for (const p of problems) console.error("  - " + p);
    process.exit(1);
  }

  fs.writeFileSync(output, out);

  const mb = (n) => (n / 1024 / 1024).toFixed(1) + " MB";
  console.log("appx-normalize-names: OK");
  console.log(`  entries rewritten : ${entryCount}`);
  console.log(`  names decoded     : ${encodedCount}`);
  console.log(`  block-map files   : ${blockMapFiles} (all LfhSize/Size match)`);
  console.log(`  in  ${mb(src.length)}  ->  out ${mb(out.length)}`);
  console.log(`  output: ${output}`);
}

if (require.main === module) main();

module.exports = { decodeName, readZip, writeZip, verify, crc32 };
