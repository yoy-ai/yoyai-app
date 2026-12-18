/**
 * image-preprocess-gate.test.js — pins launch-backlog row 65, whose root cause turned out to be the RENDERER.
 *
 * THE DEFECT (four captures tonight, 11:24 / 12:07 / 15:44 / 16:04, all blamed on the backend): a user-attached image was
 * re-encoded to JPEG at quality 0.75 and capped at 512×512 — UNCONDITIONALLY, for every image. Consequences measured:
 *   • a PNG became a JPEG, destroying its tEXt/metadata
 *   • a real 8,119-byte JPEG was stored as 5,432 bytes
 *   • screenshot text was resampled away before the model ever saw it
 * Two backend hypotheses were disproved by test earlier tonight (asset-normalizer preserves bytes; _buildVisionContent
 * sends image_url for normal-size images). The destroyer was `preprocessImageClient` in the renderer.
 *
 * CONTRACT PINNED HERE:
 *   1. an image under the size ceiling is returned UNCHANGED (same bytes, same format, same metadata)
 *   2. the ceiling is 1568px / ~2MB decoded, not 512px
 *   3. PNG sources stay PNG when a downscale IS required (lossless), JPEG stays JPEG
 *   4. the "max 512" and "always toDataURL('image/jpeg', 0.75)" forms cannot come back
 *
 * Run: node src/tests/unit/image-preprocess-gate.test.js
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const FILE = path.resolve(__dirname, "../../../src/renderer/js/rich-card-media.js");
const src = fs.readFileSync(FILE, "utf8");

test("G1: a gate exists before any canvas work", () => {
  assert.match(src, /_imageNeedsOptimising\s*\(/, "the renderer must ask whether the image needs optimising at all");
  const gateIdx = src.indexOf("if (!_imageNeedsOptimising(");
  const canvasIdx = src.indexOf('document.createElement("canvas")');
  assert.ok(gateIdx > -1, "the gate call must exist");
  assert.ok(gateIdx < canvasIdx, "the gate must run BEFORE the canvas is created — otherwise the damage is already done");
});

test("G2: the ceiling is sane, not 512", () => {
  assert.match(src, /IMG_MAX_DIM\s*=\s*1568/, "1568px is the provider-friendly ceiling; 512 threw away legibility");
  assert.equal(/w > 512 \|\| h > 512/.test(src), false, "the old hard 512 cap must be gone");
});

test("G3: PNG sources are not force-fed through JPEG", () => {
  assert.match(src, /_srcIsPng/, "the encoder must branch on the source format");
  assert.match(src, /toDataURL\("image\/png"\)/, "PNG sources must re-encode losslessly");
  assert.equal(
    /canvas\.toDataURL\("image\/jpeg", 0\.75\)/.test(src),
    false,
    "the unconditional JPEG-75 encode must not come back",
  );
});

test("G4: the decision function itself behaves (under ceiling → untouched)", () => {
  // Evaluate the helper straight out of the file: renderer code is not module-scoped, but the predicate is pure.
  const m = src.match(/function _imageNeedsOptimising\([^)]*\)\s*\{[\s\S]*?\n\s{6}\}/);
  assert.ok(m, "_imageNeedsOptimising must be extractable");
  const fn = new Function("IMG_MAX_DIM", "IMG_MAX_BYTES", m[0] + "\nreturn _imageNeedsOptimising;")(1568, 2_000_000);
  assert.equal(fn(800, 600, 200_000), false, "a normal screenshot must NOT be optimised");
  assert.equal(fn(4000, 3000, 200_000), true, "a genuinely oversized image must be");
  assert.equal(fn(800, 600, 4_000_000), true, "a too-heavy file must be");
});
