/**
 * P3-195 — a RELATIVE require has exactly one correct home: the folder of the
 * script that names it. The P3-42 hint knew the rule but offered two paths that
 * cannot work, and went silent on the two shapes that follow from it.
 *
 * Fleet evidence (HugoDay on mini1, one loop, 5 h, 3 rows):
 *   ① 2026-11-01T09:06:48.564Z
 *      cmd: cd /Users/macmini1/YOY/source && git show HEAD:src/tool-handlers/creative-python-tools.js
 *           > /tmp/old-facade.js && node -e '… require(file) …'
 *      err: Error: Cannot find module './creative-python-chart-family'
 *           Require stack: - /private/tmp/old-facade.js
 *      old hint: "…or save it inside the project (save_file <root>/.tmp-<name>.js) …
 *                 or require the absolute path <root>/creative-python-chart-family"
 *      both offered paths are misses (the file is under src/tool-handlers/), and
 *      the model followed option 2 —
 *   ② 2026-11-01T09:06:56.854Z  the SAME call with `> .tmp-old-facade.js` (project
 *      root) → same MODULE_NOT_FOUND. Script now inside the project, so P3-42
 *      returned null and the generic "the `&&` chain stopped at the step whose
 *      stderr is quoted above" fired — pointing at a `git show` that succeeded.
 *   ③ 2026-11-01T14:10:51.923Z
 *      cmd: cd …/source && node -e 'const TE = require("./src/tool-handlers/tool-executor.js")'
 *      err: Cannot find module './src/tool-handlers/tool-executor.js'
 *      `node -e` leaves no script path in the require stack (`- <cwd>/[eval]`),
 *      so P3-42 bailed before looking; nothing said the path itself is absent.
 *
 * What the hint must do now: name the ONE path node actually tried (measured,
 * never invented), name the one command that prints the real location, and
 * explicitly kill the two dead ends this loop burned 2 turns on. Silent again
 * the moment the file IS beside the script.
 */

const assert = require("node:assert");
const path = require("path");
const fs = require("node:fs");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, moduleResolutionHint } = require(SRC);

const MAC = { platform: "darwin" };
const PROJECT = path.join(__dirname, "..", "..", "..");

function preflight(error, command, opts = MAC) {
  const out = attachShellHints({ success: false, error }, command, opts);
  const text = out.error || out.output || "";
  const marker = "💡 shell preflight: ";
  const i = text.indexOf(marker);
  return i === -1 ? "" : text.slice(i + marker.length);
}

// ── ① script outside the project (/tmp copy of an in-project module) ───────
const ROW1_CMD =
  "cd /Users/macmini1/YOY/source && git show HEAD:src/tool-handlers/creative-python-tools.js > /tmp/old-facade.js && node -e '\n" +
  'const { applyCreativePythonTools } = require("/tmp/old-facade.js");\n' +
  "'";
const ROW1_ERR =
  "node:internal/modules/cjs/loader:1458\n" +
  "  throw err;\n  ^\n\n" +
  "Error: Cannot find module './creative-python-chart-family'\n" +
  "Require stack:\n" +
  "- /private/tmp/old-facade.js\n" +
  "    at Module._resolveFilename (node:internal/modules/cjs/loader:1455:15)\n";

// ── ② the retry that moved the copy INSIDE the project root ───────────────
const ROW2_CMD =
  "cd /Users/macmini1/YOY/source && git show HEAD:src/tool-handlers/creative-python-tools.js > .tmp-old-facade.js && node -e '\n" +
  'const { applyCreativePythonTools } = require("/Users/macmini1/YOY/source/.tmp-old-facade.js");\n' +
  "'";
const ROW2_ERR = ROW1_ERR.replace(/\/private\/tmp\/old-facade\.js/, "/Users/macmini1/YOY/source/.tmp-old-facade.js");

// ── ③ `node -e` with a relative require: base is the shell cwd ────────────
const ROW3_CMD =
  "cd /Users/macmini1/YOY/source && node -e '\n" +
  'const TE = require("./src/tool-handlers/tool-executor.js");\n' +
  "const proto = (TE.ToolExecutor || TE.default || TE).prototype;\n" +
  "'";
const ROW3_ERR =
  "node:internal/modules/cjs/loader:1458\n" +
  "  throw err;\n  ^\n\n" +
  "Error: Cannot find module './src/tool-handlers/tool-executor.js'\n" +
  "Require stack:\n" +
  "- /Users/macmini1/YOY/source/[eval]\n";

describe("P3-195 relative-require home", () => {
  it("① names the path node really tried, not an invented one", () => {
    const hint = preflight(ROW1_ERR, ROW1_CMD);
    assert.match(hint, /RELATIVE require/);
    assert.match(hint, /\/tmp\/creative-python-chart-family\b/, "must name the resolved beside-script path");
    assert.match(
      hint,
      /find \/Users\/macmini1\/YOY\/source -name 'creative-python-chart-family\.\*'/,
      "one command that prints the real home",
    );
  });

  it("① kills both dead ends the old text offered (no save_file at root, no root+spec require)", () => {
    const hint = preflight(ROW1_ERR, ROW1_CMD);
    assert.doesNotMatch(hint, /save_file [^ ]*\.tmp-/, "saving at the project ROOT cannot satisfy a relative require");
    assert.match(hint, /Moving the probe into the project root does NOT help/);
    assert.match(hint, /re-sending this call with a different copy target cannot succeed/);
  });

  it("② a copy made INSIDE the project still gets the module answer (was: silence)", () => {
    const hint = preflight(ROW2_ERR, ROW2_CMD);
    assert.match(hint, /RELATIVE require/, "the generic &&-chain text must be joined by the real cause");
    assert.match(hint, /\/Users\/macmini1\/YOY\/source\/creative-python-chart-family\b/);
    assert.match(hint, /beside the SCRIPT \(\/Users\/macmini1\/YOY\/source\/\.tmp-old-facade\.js\)/);
  });

  it("③ `node -e` relative require resolves against the cwd and is a PATH answer", () => {
    const hint = preflight(ROW3_ERR, ROW3_CMD);
    assert.match(hint, /inside `node -e`/);
    assert.match(hint, /CWD \(\/Users\/macmini1\/YOY\/source\)/);
    assert.match(hint, /nothing at \/Users\/macmini1\/YOY\/source\/src\/tool-handlers\/tool-executor/);
    assert.match(hint, /nothing to install/);
    assert.doesNotMatch(hint, /npm i /);
  });

  it("stays silent when the required file IS beside the script (measured, not assumed)", () => {
    const err =
      "Error: Cannot find module './p3-42-module-resolution-hint.test'\n" +
      "Require stack:\n" +
      `- ${PROJECT}/src/tests/unit/probe.js\n`;
    const hint = preflight(err, `cd ${PROJECT} && node src/tests/unit/probe.js`);
    assert.doesNotMatch(hint, /RELATIVE require/, "a file that exists beside the script is not a resolution problem");
  });

  it("stays silent for `node -e` when the target really exists", () => {
    const err = "Error: Cannot find module './package.json'\nRequire stack:\n- " + PROJECT + "/[eval]\n";
    const hint = preflight(err, `cd ${PROJECT} && node -e 'require("./package.json")'`);
    assert.doesNotMatch(hint, /inside `node -e`/);
  });

  it("does not fire the node -e branch for bare packages", () => {
    const err = "Error: Cannot find module 'chalk'\nRequire stack:\n- " + PROJECT + "/[eval]\n";
    assert.strictEqual(moduleResolutionHint(`cd ${PROJECT} && node -e 'require("chalk")'`, err, MAC), null);
  });

  it("does not fire the node -e branch without a `node -e` invocation", () => {
    const err = "Error: Cannot find module './nope'\nRequire stack:\n- " + PROJECT + "/[eval]\n";
    assert.strictEqual(moduleResolutionHint(`cd ${PROJECT} && node script.js`, err, MAC), null);
  });

  it("keeps the P3-42 bare-package answer untouched (no relative text)", () => {
    const err = "Error: Cannot find module 'playwright'\n" + "Require stack:\n" + "- /private/tmp/apkfix/measure.js\n";
    const hint = preflight(err, "cd /Users/macmini1/YOY/source && node /tmp/apkfix/measure.js");
    assert.doesNotMatch(hint, /RELATIVE require/);
    assert.match(hint, /node_modules/);
  });

  it("never touches a successful result", () => {
    const ok = { success: true, output: "fine" };
    assert.strictEqual(attachShellHints(ok, ROW1_CMD, MAC), ok);
  });

  it("resolves ../ specifiers against the script folder (not the cwd)", () => {
    const err = "Error: Cannot find module '../lib/thing'\nRequire stack:\n- /private/tmp/w143/scripts/probe.js\n";
    const hint = preflight(err, "cd /Users/macmini1/YOY/source && node /tmp/w143/scripts/probe.js");
    assert.match(hint, /node looked for \/tmp\/w143\/lib\/thing\b/);
  });

  it("exists-candidate check understands extension-less requires (fs-less assertion)", () => {
    // `require('./package')` finds package.json — the hint must not call that a miss.
    const err = "Error: Cannot find module './package'\nRequire stack:\n- " + PROJECT + "/[eval]\n";
    const hint = preflight(err, `cd ${PROJECT} && node -e 'require("./package")'`);
    assert.doesNotMatch(hint, /inside `node -e`/);
    assert.ok(fs.existsSync(path.join(PROJECT, "package.json")));
  });
});
