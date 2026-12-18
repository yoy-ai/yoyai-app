/**
 * P3-42 — "Cannot find module 'X'" from a script OUTSIDE the project is a
 * resolution-rule failure, not a missing dependency.
 *
 * Fleet evidence (byte-accurate rows from agent failure-logs):
 *   Brian  2026-10-28T07:48:16.463Z shell_exec
 *     cmd : cd …/deploy-main && cat > /tmp/apkfix/measure.js <<'EOF' … EOF; node /tmp/apkfix/measure.js
 *     err : Error: Cannot find module 'playwright' — Require stack: /private/tmp/apkfix/measure.js
 *     fact: …/deploy-main/node_modules/playwright EXISTS (verified on disk).
 *   DavidParker 2026-10-28T01:58:14.906Z shell_exec
 *     cmd : cat > /tmp/w276-check-device.js << 'EOF' … EOF; node /tmp/w276-check-device.js
 *     err : Cannot find module 'ws' — Require stack: /private/tmp/w276-check-device.js
 *   DavidParker 2026-10-26T18:43:40.236Z / 18:49:08.020Z
 *     err : Cannot find module './build-id' from /private/tmp/w142root/scripts/…
 *           (relative require resolved beside the script, not beside the project file)
 *
 * Node resolves bare requires from the SCRIPT's folder upward — the shell cwd
 * (`cd <project> &&`) does not move that path, so /tmp can never see
 * <project>/node_modules. Live proof on node 25.6.1:
 *   node /tmp/x.js                      → MODULE_NOT_FOUND 'playwright'
 *   NODE_PATH=<project>/node_modules node /tmp/x.js → loads (chromium: object)
 *
 * The hint must (a) say the package is installed when it can prove it,
 * (b) hand over the one-line fix, (c) stay silent when the script IS inside the
 * project (a genuinely missing dependency must keep reading as missing).
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, moduleResolutionHint } = require(SRC);

const { MAC, hintsFor } = require("../helpers/shell-hint-harness.js");

// [C420 hermetic] Simulates the fleet machine (MacBook Air) where
// deploy-main/node_modules/{playwright,ws} exist on disk. The fixture paths
// (/Users/andyliteco.com.au/...) only exist on that machine; without the
// probe injection the Brian/David rows take the "unprovable" branch on any
// other host and fail — a machine-dependent test, not a regression.
const FLEET = {
  ...MAC,
  _probe: (root, spec) => (spec === "playwright" || spec === "ws" ? true : false),
};

// ── Real fleet rows ────────────────────────────────────────────────────────
const BRIAN_CMD =
  "cd /Users/andyliteco.com.au/YOY/deploy-main && cat > /tmp/apkfix/measure.js <<'EOF'\n" +
  "const { chromium } = require('playwright');\n" +
  "EOF\n" +
  "node /tmp/apkfix/measure.js";

const BRIAN_ERR =
  "node:internal/modules/cjs/loader:1458\n" +
  "  throw err;\n" +
  "  ^\n\n" +
  "Error: Cannot find module 'playwright'\n" +
  "Require stack:\n" +
  "- /private/tmp/apkfix/measure.js\n" +
  "    at Module._resolveFilename (node:internal/modules/cjs/loader:1455:15)\n" +
  "    at defaultResolveImpl (node:internal/modules/cjs/loader:1065:19)\n" +
  "    at Module._load (node:internal/modules/cjs/loader:1241:25)\n" +
  "    at wrapModuleLoad (node:internal/modules/cjs/loader:255:19)\n" +
  "    at Module.require (node:internal/modules/cjs/loader:1555:12)\n";

const DAVID_CMD = "cd /Users/andyliteco.com.au/YOY/deploy-main && node /tmp/w276-check-device.js";
const DAVID_ERR =
  "node:internal/modules/cjs/loader:1458\n" +
  "  throw err;\n" +
  "  ^\n\n" +
  "Error: Cannot find module 'ws'\n" +
  "Require stack:\n" +
  "- /private/tmp/w276-check-device.js\n";

// A project that really has both packages on disk (this repo).
const PROJECT = path.join(__dirname, "..", "..", "..");

describe("P3-42 module-resolution hint", () => {
  it("names the package as INSTALLED when it is on disk (Brian 'playwright')", () => {
    const hint = hintsFor(BRIAN_ERR, BRIAN_CMD, FLEET);
    assert.ok(hint.length > 0, "must attach a hint");
    assert.match(hint, /IS installed at/);
    assert.match(hint, /node_modules\/playwright/);
    assert.match(hint, /NODE_PATH=/);
    assert.match(hint, /do NOT reinstall/);
    // The old text left the model believing the dependency was absent.
    assert.doesNotMatch(hint, /npm i playwright/);
  });

  it("does not blame the `cd` prefix silently — says the search path starts at the script", () => {
    const hint = hintsFor(BRIAN_ERR, BRIAN_CMD, FLEET);
    assert.match(hint, /SCRIPT's folder/);
    assert.match(hint, /does not change that/);
  });

  it("offers the in-project save_file route (survives /tmp cleanup, no flags)", () => {
    const hint = hintsFor(BRIAN_ERR, BRIAN_CMD, FLEET);
    assert.match(hint, /save_file \/Users\/andyliteco\.com\.au\/YOY\/deploy-main\/\.tmp-/);
  });

  it("works for the David 'ws' row (no <<EOF, plain `node /tmp/…`)", () => {
    const hint = hintsFor(DAVID_ERR, DAVID_CMD, FLEET);
    assert.ok(hint.length > 0, "must attach a hint");
    assert.match(hint, /node_modules\/ws/);
    assert.match(hint, /NODE_PATH=/);
  });

  it("uses the `cd` target as the project root even when opts.cwd disagrees", () => {
    const hint = hintsFor(BRIAN_ERR, BRIAN_CMD, { ...FLEET, cwd: "/tmp/elsewhere" });
    assert.match(hint, /deploy-main\/node_modules\/playwright/);
    assert.doesNotMatch(hint, /elsewhere\/node_modules/);
  });

  it("stays SILENT when the script already lives inside the project (real missing dep)", () => {
    const err = BRIAN_ERR.split("/private/tmp/apkfix/measure.js").join(
      "/Users/andyliteco.com.au/YOY/deploy-main/scripts/measure.js",
    );
    const out = attachShellHints(
      { success: false, error: err },
      "cd /Users/andyliteco.com.au/YOY/deploy-main && node scripts/measure.js",
      MAC,
    );
    const text = out.error || "";
    assert.doesNotMatch(text, /IS installed at/);
    assert.doesNotMatch(text, /NODE_PATH=/);
  });

  it("explains RELATIVE requires resolve beside the script (2026-10-26 './build-id' rows)", () => {
    const err =
      "Error: Cannot find module './build-id'\n" +
      "Require stack:\n" +
      "- /private/tmp/w143-stampedr/scripts/w143-stamp.js\n";
    const hint = hintsFor(
      err,
      "cd /Users/andyliteco.com.au/YOY/deploy-main && node /tmp/w143-stampedr/scripts/w143-stamp.js",
    );
    assert.match(hint, /RELATIVE require/);
    assert.match(hint, /scripts/, "must name the script's own folder");
    assert.doesNotMatch(hint, /IS installed at/, "a relative miss is not a package question");
  });

  it("treats /private/tmp and /tmp as the same folder (no false 'outside project')", () => {
    // Script under /tmp/opt-x, project root given as /private/tmp/opt-x → inside.
    assert.strictEqual(
      moduleResolutionHint(
        "cd /private/tmp/opt-x && node /tmp/opt-x/probe.js",
        "Error: Cannot find module 'left-pad'\nRequire stack:\n- /tmp/opt-x/probe.js\n",
        MAC,
      ),
      null,
    );
  });

  it("returns null when the script path is unparseable (no guessing)", () => {
    assert.strictEqual(moduleResolutionHint("cd /x && node foo.js", "Error: Cannot find module 'ws'", MAC), null);
  });

  it("returns null when the command carries no project root (cwd unknown)", () => {
    assert.strictEqual(moduleResolutionHint("node /tmp/foo.js", DAVID_ERR, {}), null);
  });

  it("does not touch SUCCESS results", () => {
    const ok = { success: true, output: "fine" };
    assert.strictEqual(attachShellHints(ok, BRIAN_CMD, MAC), ok);
  });

  it.skipIf(process.platform === "win32")(
    // TODO(windows-variant): unix shell semantics — needs Windows harness variant (Ivan/Jason lane, flagged to Charles)
    "never claims installation for a package that is absent from the project",
    () => {
      const err =
        "Error: Cannot find module 'left-pad-xyz-not-real'\n" + "Require stack:\n" + "- /private/tmp/probe.js\n";
      const hint = hintsFor(err, `cd ${PROJECT} && node /tmp/probe.js`);
      assert.match(hint, /Check once/);
      assert.match(hint, /Only install if that/);
      assert.doesNotMatch(hint, /IS installed at/);
    },
  );

  it("real-machine proof shape: probe drives the claim, not hard-coded paths", () => {
    // Guards the claim the hint makes: it only says "IS installed" after a
    // real probe. With the probe returning false the hint must NOT claim
    // installation — the honest 'Check once' branch fires instead.
    const hint = hintsFor(
      "Error: Cannot find module 'playwright'\nRequire stack:\n- /private/tmp/probe2.js\n",
      "cd /Users/andyliteco.com.au/YOY/deploy-main && node /tmp/probe2.js",
      { ...MAC, _probe: (root, spec) => false },
    );
    assert.match(hint, /Check once/);
    assert.doesNotMatch(hint, /IS installed at/);
  });
});
