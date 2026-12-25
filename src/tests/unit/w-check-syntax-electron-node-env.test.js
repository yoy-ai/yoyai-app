/**
 * check_syntax under Electron: process.execPath is the Electron binary.
 *
 * Boss report 2026-12-23: Grace + Hugo (mini1) get a transient "Uncaught
 * Exception" dialog with
 *
 *   /Users/macmini1/YOY/worktrees/secure-input-card/src/tests/unit/secure-input-card.test.js:11
 *   import { describe, it, expect, beforeEach, afterEach } from "vitest";
 *   SyntaxError: Cannot use import statement outside a module
 *   at wrapSafe (node:internal/modules/cjs/loader:1385:20) … cjsLoader …
 *
 * Root cause: project-intelligence.checkSyntax() ran
 *   execFileSync(process.execPath, ["--check", resolved])
 * Inside Electron (the real app, and every fleet agent) process.execPath is the
 * Electron binary — Electron has no `--check`; it loads the file as an APP.
 * An ESM-syntax vitest file dies with that SyntaxError in an Electron dialog
 * (a valid CJS file would be EXECUTED). edit_file's auto syntax check calls this
 * on every whole-file .js write, so the dialog pops repeatedly.
 *
 * Fix: spawn node-like via ELECTRON_RUN_AS_NODE=1 (same seam semantic-client.js
 * uses). The TS (tsc.js) branch had the same defect.
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const SRC_PATH = path.join(ROOT, "src/memory/project-intelligence.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");
const { ProjectIntelligence } = require(SRC_PATH);

test("E1 — every process.execPath spawn in project-intelligence.js forces ELECTRON_RUN_AS_NODE", () => {
  assert.match(SRC, /ELECTRON_RUN_AS_NODE:\s*"1"/, "the node-like child env helper must set ELECTRON_RUN_AS_NODE");
  const calls = SRC.split("execFileSync(process.execPath").slice(1);
  assert.ok(calls.length >= 2, "expected the JS --check and the TS tsc.js spawns");
  for (const call of calls) {
    const head = call.slice(0, call.indexOf("});") + 3);
    assert.match(
      head,
      /env:\s*_nodeChildEnv\(\)/,
      "every execFileSync(process.execPath, …) must pass env: _nodeChildEnv()",
    );
  }
});

test("E2 — checkSyntax validates CJS; ESM-syntax .js in a CJS package falls back to the ESM parse", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-checksyntax-"));
  // Force the CJS parse to reject `import` (node’s syntax detection is off when
  // package.json pins a type — this is the Electron/Node 22 checkSyntax path).
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"commonjs"}\n');
  const pi = new ProjectIntelligence({ dataDir: dir });
  const cjs = path.join(dir, "ok.js");
  fs.writeFileSync(cjs, "const a = 1;\nmodule.exports = { a };\n");
  const okRes = await pi.checkSyntax(cjs);
  assert.strictEqual(okRes.success, true);
  assert.strictEqual(okRes.valid, true);

  const esm = path.join(dir, "esm.test.js");
  fs.writeFileSync(esm, 'import { describe } from "vitest";\ndescribe("x", () => {});\n');
  const esmRes = await pi.checkSyntax(esm);
  assert.strictEqual(esmRes.success, true, "a syntax verdict is a success envelope, not a crash");
  assert.strictEqual(esmRes.valid, true, "valid ESM-syntax test file must be valid, not a CJS false alarm");

  const badEsm = path.join(dir, "broken.test.js");
  fs.writeFileSync(badEsm, 'import { describe } from "vitest";\nconst = ;\n');
  const badRes = await pi.checkSyntax(badEsm);
  assert.strictEqual(badRes.success, true);
  assert.strictEqual(badRes.valid, false, "a real syntax error inside the ESM module must still be reported");
  assert.ok(String(badRes.error || "").length > 0, "error detail must not be empty");
});
