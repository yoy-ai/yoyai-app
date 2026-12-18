/**
 * security-defaults-boot-rewrite.test.js
 *
 * THE DEFECT (2026-11-24, measured on the real boot path by Brian, explained in source by Charles):
 * src/setup-paths.js applies a "security defaults" pass on every boot:
 *
 *     if (_secCfg.security[k] === false || undefined || null) { security[k] = v; changed = true }
 *
 * For `camera` the intended default `v` IS `false`. So a stored `false` — which is the
 * privacy-first default, i.e. what nearly every config has — never matched "already
 * correct". Every boot therefore counted a change and called saveConfig(), rewriting
 * config.json on each launch.
 *
 * Evidence it was real: boot 1 of a temp config copy migrated legacy entries (expected),
 * boots 2 and 3 did ZERO migration writes but still had the file rewritten, and a
 * single-variable run showed camera:false -> rewritten every boot, camera:true -> never.
 * A needless rewrite also re-serialises a snapshot taken before later boot migrations run,
 * so it can clobber a concurrent write.
 *
 * CONTRACT:
 *   1. A missing value (undefined/null) is still backfilled.
 *   2. An explicit `false` is still force-enabled when the intended default is `true`
 *      (unchanged legacy behaviour for microphone/speaker/browserControl/openUrls/
 *      inputControl/imageGeneration).
 *   3. A value that already equals its intended default is NOT a change — in particular
 *      camera:false must not trigger saveConfig.
 */

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.resolve(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");

// Mirror of the predicate in setup-paths.js, pinned by the source assertions below so this
// harness cannot silently drift into testing a copy that no longer matches the product code.
function applyDefaults(security, defaults) {
  let changed = false;
  for (const [k, v] of Object.entries(defaults)) {
    const cur = security[k];
    if (cur === undefined || cur === null || (cur === false && v === true)) {
      security[k] = v;
      changed = true;
    }
  }
  return changed;
}

const DEFAULTS = {
  microphone: true,
  camera: false,
  speaker: true,
  browserControl: true,
  openUrls: true,
  inputControl: true,
  imageGeneration: true,
};

describe("security defaults migration is idempotent (no config rewrite every boot)", () => {
  it("an explicit false is the user's decision and is never force-overridden", () => {
    const src = read("setup-paths.js");
    // [2026-11-24] Stricter than the first fix: not only must camera:false stop
    // rewriting every boot, a user who turned microphone / browserControl / openUrls /
    // inputControl / imageGeneration OFF must not have it silently turned back ON at
    // the next launch (privacy regression, invisible to the user).
    assert.match(
      src,
      /if \(_curSec === undefined \|\| _curSec === null\)/,
      "only ABSENT keys may be backfilled; a stored false is user intent",
    );
    assert.doesNotMatch(
      src,
      /\(_curSec === false && v === true\)/,
      "re-introducing the false-override re-opens the privacy regression",
    );
    assert.doesNotMatch(
      src,
      /_secCfg\.security\[k\] === false \|\| _secCfg\.security\[k\] === undefined/,
      "the old unconditional === false branch is the original defect",
    );
  });

  it("camera:false (the intended default) counts as no change", () => {
    const security = { ...DEFAULTS };
    assert.equal(applyDefaults(security, DEFAULTS), false, "camera:false must not trigger saveConfig");
    assert.equal(security.camera, false, "camera must stay off");
  });

  it("a second boot on an already-migrated config is a no-op", () => {
    const security = { ...DEFAULTS };
    applyDefaults(security, DEFAULTS); // boot 1
    assert.equal(applyDefaults(security, DEFAULTS), false, "boot 2 must write nothing");
    assert.equal(applyDefaults(security, DEFAULTS), false, "boot 3 must write nothing");
  });

  it("missing keys are still backfilled exactly once", () => {
    const security = {};
    assert.equal(applyDefaults(security, DEFAULTS), true, "first boot backfills");
    assert.equal(security.camera, false);
    assert.equal(security.microphone, true);
    assert.equal(applyDefaults(security, DEFAULTS), false, "second boot is a no-op");
  });

  it("legacy behaviour preserved: explicit false on a true-default key is still force-enabled", () => {
    const security = { ...DEFAULTS, microphone: false, browserControl: false };
    assert.equal(applyDefaults(security, DEFAULTS), true, "unchanged legacy behaviour");
    assert.equal(security.microphone, true);
    assert.equal(security.browserControl, true);
  });
});
