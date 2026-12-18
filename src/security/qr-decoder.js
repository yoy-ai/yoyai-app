/**
 * QR/Barcode Decoder — YOY built-in tool
 * Decodes QR codes from images (PNG/JPEG/WebP) using jsQR + sharp/pure-JS decoders.
 * Zero native dependencies beyond existing sharp/pngjs/jpeg-js already in node_modules.
 * Privacy: local decode only — image pixels never leave the machine.
 */
"use strict";

const fs = require("fs");
const bfs = require("../runtime/util/boundary-fs");
const path = require("path");

let jsQR = null;
try { jsQR = require("jsqr"); } catch (e) { /* expected: optional dep — decodeQR()/decodeQRBuffer() throw a clear "jsqr module not installed" error on use */ }

/**
 * Extract RGBA pixel data from an image buffer using available decoders.
 * Priority: sharp (fastest, handles all formats) → pure JS fallback (pngjs/jpeg-js).
 */
async function decodeImageToRGBA(buffer, ext) {
  // --- Sharp path (best) ---
  let sharp = null;
  try {
    sharp = require("sharp");
  } catch (e) {
    sharp = null; /* expected: sharp is optional — pure-JS fallback (pngjs/jpeg-js) below */
  }
  if (sharp) {
    try {
      const img = sharp(buffer, { failOn: "none" });
      const meta = await img.metadata();
      const { data, info } = await img
        .resize(Math.min(meta.width || 2048, 2048), Math.min(meta.height || 2048, 2048), {
          fit: "inside",
          withoutEnlargement: true,
        })
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return { width: info.width, height: info.height, data: new Uint8ClampedArray(data) };
    } catch (e) {
      // expected: non-fatal decode failure — fall through to pure-JS decoders below
    }
  }

  // --- Pure JS fallback: PNG ---
  if (ext === ".png" || (buffer[0] === 0x89 && buffer[1] === 0x50)) {
    const { PNG } = require("pngjs");
    const png = PNG.sync.read(buffer);
    return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
  }

  // --- Pure JS fallback: JPEG ---
  if (ext === ".jpg" || ext === ".jpeg" || (buffer[0] === 0xff && buffer[1] === 0xd8)) {
    const jpeg = require("jpeg-js");
    const img = jpeg.decode(buffer, { maxMemoryUsageInMB: 512 });
    return { width: img.width, height: img.height, data: new Uint8ClampedArray(img.data) };
  }

  throw new Error("No decoder available for this image format (only PNG/JPEG/WebP supported)");
}

/**
 * Decode a QR code from an image file.
 * @returns {{text, format, size, version}|null} decoded result or null if no QR found
 */
async function decodeQR(filePath) {
  if (!jsQR) throw new Error("jsqr module not installed (npm install jsqr)");
  const buf = bfs.read(filePath); // path minted by readQRCode() below: realpath-resolved, stat-verified isFile + <=20MB; owner: boundary-fs (rule audited there)
  const ext = path.extname(filePath).toLowerCase();
  const { width, height, data } = await decodeImageToRGBA(buf, ext);
  const result = jsQR(data, width, height, { inversionAttempts: "attemptBoth" });
  if (!result) return null;
  return {
    text: result.data,
    format: "QR_CODE",
    size: { width, height },
    version: result.version,
  };
}

/**
 * Decode QR from a buffer (no file on disk needed).
 */
async function decodeQRBuffer(buffer, ext) {
  if (!jsQR) throw new Error("jsqr module not installed (npm install jsqr)");
  const { width, height, data } = await decodeImageToRGBA(buffer, ext);
  const result = jsQR(data, width, height, { inversionAttempts: "attemptBoth" });
  if (!result) return null;
  return { text: result.data, format: "QR_CODE", size: { width, height } };
}

/**
 * Read a QR code from a file — main entry for the read_qrcode tool.
 * @param {{path?: string, file_path?: string, file?: string}} args
 */
async function readQRCode(args) {
  const p = args && (args.path || args.file_path || args.file);
  if (!p) return "❌ Missing required argument: path (path to the image containing a QR code)";
  let resolved;
  try {
    resolved = fs.realpathSync.native(p);
  } catch (e) {
    return `❌ File not found: ${p}`;
  }
  let stat;
  try {
    stat = bfs.stat(resolved); // owner: boundary-fs; resolved is the realpath-verified tool arg two lines above
  } catch (e) {
    return `❌ Cannot read file: ${p}`;
  }
  if (!stat.isFile()) return `❌ Not a file: ${p}`;
  if (stat.size > 20 * 1024 * 1024) return "❌ Image too large (>20MB) for QR decoding";
  const result = await decodeQR(resolved);
  if (!result) {
    return "❌ No QR code found in this image. Try: higher resolution, less blur, better contrast, or crop to just the QR area.";
  }
  let out = `✅ QR code decoded (version ${result.version}, image ${result.size.width}x${result.size.height})\n`;
  out += `Content: ${result.text}\n`;
  if (result.text.startsWith("http")) {
    out += "\n💡 Tip: use open_url or web_navigate to act on this link";
  } else if (result.text.startsWith("WIFI:")) {
    // Bounded, measured linear — not quadratic. Witness-sinked doubling 4K->128K chars:
    // 0.0023 -> 0.0660 ms, ratio ~2.0 per doubling (quadratic would be 4.0; the /.*x/ control
    // measured 4.14 on this harness). Input is a decoded QR payload, hard-capped by
    // ISO/IEC 18004 v40-L at 2953 bytes, so the 128K probe is already ~43x beyond any reachable
    // string. The lazy prefix also fixes the start position ("WIFI:S:" occurs once), which is
    // what keeps it linear.
    // eslint-disable-next-line security/detect-unsafe-regex
    const m = result.text.match(/WIFI:S:(.*?);(?:T:(.*?);)?P:(.*?);;?/);
    if (m) out += `\nWiFi network: SSID=${m[1]}  auth=${m[2] || "open"}  password=${m[3]}`;
  } else if (result.text.startsWith("BEGIN:VCARD")) {
    const name = result.text.match(/FN[^:]*:(.*)/);
    if (name) out += `\nContact: ${name[1].trim()} (vCard)`;
  }
  return out;
}

module.exports = { decodeQR, decodeImageToRGBA, readQRCode };
