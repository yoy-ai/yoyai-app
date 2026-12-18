/**
 * [W304] MEDIA-FIX — 5 bugs pinned
 * 1. relay field name: desktop sends "file", relay only read "image" → 400 → silent drop
 * 2. URL lifetime 10min (6e5) → 30 days (2592e6), reconnect-proof
 * 3. Array.from(Uint8Array) bloat → ArrayBuffer direct storage
 * 4. desktop form-data package (stream) + undici fetch incompatible → native FormData+Blob
 * 5. /img/{token}/{id} GET handler took whole "/token/id" as key → 404 from birth
 *
 * Fixture note — single owner for the former per-test Windows-variant skip copies.
 * The relay Worker source is NOT part of this repo: it was a mission artifact that lived
 * only on David Parker's Mac (missions/m-chatlink-rnd-20261024/relay-source/index.js).
 * So every relay-shape pin below depends on a Mac-absolute path. On CI, on Windows, and on
 * any clean clone without that tree, readFileSync threw ENOENT and pinned main red with 11
 * failures. Point YOY_RELAY_SRC at a copy to run them; the repo-owned case (desktop wiring,
 * Fix4) always runs. Whoever owns that tree should re-anchor these pins to a checked-in
 * fixture and this note can then go.
 */
import { describe, test, expect } from "vitest";
import { countMatches } from "../helpers/source-pin.js";
const fs = require("fs");
const path = require("path");

const RELAY_SRC =
  process.env.YOY_RELAY_SRC ||
  "/Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024/relay-source/index.js";

const RELAY_SRC_PRESENT = (() => {
  try {
    return fs.existsSync(RELAY_SRC);
  } catch (err) {
    console.warn(`[W304] relay fixture presence check failed (${err && err.code}); relay pins skip`);
    return false;
  }
})();
const RELAY_GATE = process.platform === "win32" || !RELAY_SRC_PRESENT;
// Single owner for the skip decision AND the source read. Each relay pin used to re-open the
// fixture itself through one of two duplicated reader spellings, so a pin could silently read
// the wrong file and still pass — the shape is gone, only this reader stays.
const readUtf8 = (file) => fs.readFileSync(file, "utf8");
const relayTest = (name, fn) => {
  const run = () => fn(readUtf8(RELAY_SRC));
  return RELAY_GATE ? test.skip(name, run) : test(name, run);
};
const WIRING = path.join(__dirname, "..", "..", "..", "src", "chatroom", "relay-yar-delivery-wiring.js");

describe("[W304] relay upload handler — 5 fixes", () => {
  relayTest('Fix1: relay accepts BOTH "file" and "image" field names', (src) => {
    expect(src).toMatch(/form\.get\("file"\)\s*\|\|\s*form\.get\("image"\)/);
    // old single-name read must be gone
    expect(src).not.toMatch(/const file = form\.get\("image"\);\s*\n\s*if \(!file\)/);
  });

  relayTest("Fix2: retention is 30 days (2592e6), not 10 minutes (6e5)", (src) => {
    expect(src).toMatch(/2592e6/);
    expect(src).not.toMatch(/Date\.now\(\) \+ 6e5/);
  });

  relayTest("Fix3: no Array.from(Uint8Array) number-array bloat in upload path", (src) => {
    expect(src).not.toMatch(/data:\s*Array\.from\(new Uint8Array\(imageBuffer\)\)/);
    // binary stored directly + meta in separate key
    expect(src).toMatch(/storage\.put\(`img_\$\{imageId\}`, imageBuffer\)/);
    expect(src).toMatch(/storage\.put\(`imgm_\$\{imageId\}`/);
  });

  // Fix4 keeps its own condition: WIRING is repo-owned, so only win32 is skipped here.
  test.skipIf(process.platform === "win32")(
    "Fix4: desktop wiring uses native FormData+Blob, zero form-data require",
    () => {
      const src = readUtf8(WIRING);
      expect(src).not.toMatch(/require\(["']form-data["']\)/);
      expect(countMatches(src, /new FormData\(\)/)).toBeGreaterThanOrEqual(3);
      expect(src).toMatch(/new Blob\(\[buf\], \{ type: mime \}\)/);
    },
  );

  relayTest("Fix5: /img GET handler takes LAST path segment (survives /img/{token}/{id})", (src) => {
    // new parser: split + filter + last segment
    expect(src).toMatch(
      /const parts = url\.pathname\.split\("\/"\)\.filter\(Boolean\);\s*\n\s*const imageId = parts\[parts\.length - 1\]/,
    );
    // old broken parser gone
    expect(src).not.toMatch(/const imageId = url\.pathname\.split\("\/img\/"\)\[1\]/);
  });

  relayTest("Fix5b: download header support (?dl=1 → Content-Disposition attachment)", (src) => {
    expect(src).toMatch(/url\.searchParams\.get\("dl"\)/);
    expect(src).toMatch(/Content-Disposition/);
  });

  relayTest("regression pin: /img still CORS-open + caches >= 1 day", (src) => {
    expect(src).toMatch(/"Access-Control-Allow-Origin": "\*"/);
    expect(src).toMatch(/max-age=86400/);
  });
});
