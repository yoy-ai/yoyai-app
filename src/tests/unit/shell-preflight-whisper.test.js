/**
 * [2026-10-01] Self-audit regression tests — C2 shell-preflight + repeat-guard whisper
 * Guards:
 *  1. shell-preflight module: hint detection is quote-aware, success results
 *     pass through UNTOUCHED, failed results get append-only hints.
 *  2. tool-executor wiring: shell_exec dispatch wraps _runCommand with
 *     attachShellHints; early whisper wired one failure before threshold.
 * Behavior-lock style (same as mermaid-tempout-preserve.test.js).
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");

describe("shell-preflight module", () => {
  const { shellPreflightHints, attachShellHints, _stripQuoted } = require(
    path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"),
  );

  it("flags heredoc usage", () => {
    assert.ok(
      shellPreflightHints("cat > /tmp/x.py << 'PYEOF'\nprint(1)\nPYEOF").some((h) => h.includes("heredoc")),
      "heredoc should be flagged",
    );
  });

  it.skipIf(process.platform === "win32")("flags semicolon multi-statement lines", () => {
    assert.ok(
      shellPreflightHints("ls ~/Desktop ; echo hi").some((h) => h.includes("multi-statement")),
      "`;` chains should be flagged",
    );
  });

  it("flags long && chains (>= 2)", () => {
    assert.ok(
      shellPreflightHints("cd /x && git pull && npm test").some((h) => h.includes("&&")),
      "2+ `&&` chains should be flagged",
    );
  });

  it.skipIf(process.platform === "win32")("flags ~ in assignments", () => {
    assert.ok(
      shellPreflightHints("DIR=~/YOY/source").some((h) => h.includes("$HOME")),
      "unexpanded ~ in assignment should be flagged",
    );
  });

  it.skipIf(process.platform === "win32")("is quote-aware — quoted content is NOT flagged", () => {
    // semicolons inside quotes are legit
    assert.strictEqual(shellPreflightHints("grep 'a;b' file.txt").length, 0, "quoted `;` must not be flagged");
  });

  it("returns empty for clean commands", () => {
    assert.deepStrictEqual(shellPreflightHints("git status --short"), []);
  });

  it("attachShellHints leaves SUCCESS results untouched (no mutation)", () => {
    const ok = { success: true, output: "fine" };
    const out = attachShellHints(ok, "ls ~/x ; echo y");
    assert.strictEqual(out, ok, "success result must be the same object");
    assert.strictEqual(out.output, "fine", "success output must be unchanged");
  });

  it.skipIf(process.platform === "win32")("attachShellHints APPENDS to failed results (never replaces)", () => {
    const fail = { success: false, output: "ls: no such file" };
    const out = attachShellHints(fail, "ls ~/x ; echo y");
    assert.strictEqual(out.success, false, "still failed");
    assert.ok(out.output.startsWith("ls: no such file"), "original error preserved");
    assert.ok(out.output.includes("💡 shell preflight:"), "hint appended");
    assert.notStrictEqual(out, fail, "returns new object (no mutation)");
  });
});

describe("tool-executor wiring (behavior lock)", () => {
  // AME C110: shell_exec verbatim arm moved to executor-desktop-core-family.js —
  // read TE + mixin concatenated so the wiring lock follows the live code.
  const src =
    fs.readFileSync(path.join(ROOT, "src/tool-executor.js"), "utf8") +
    fs.readFileSync(path.join(ROOT, "src/tool-handlers/executor-desktop-core-family.js"), "utf8") +
    fs.readFileSync(path.join(ROOT, "src/tool-handlers/executor-execute-family.js"), "utf8"); // [AME C499] executeTool family -> new mixin

  it("requires shell-preflight at module scope", () => {
    assert.ok(
      // [AME C547] TE dead-require sweep removed tool-executor.js's unused
      // module-scope require — sole consumer lives in executor-desktop-core-family
      // since C110, which self-requires "../runtime/...". Accept either path
      // form; wiring lock follows the live code (C10/C113/C510 dual-form pattern).
      src.includes('require("./runtime/loop-engine/shell-preflight")') ||
        src.includes('require("../runtime/loop-engine/shell-preflight")'),
      "shell-preflight must be required",
    );
  });

  it("shell_exec dispatch wraps _runCommand with attachShellHints", () => {
    // [W6-fix 2026-10-23] _runCommand takes { timeout } opts (per-command
    // timeout, 5-600s clamp) — still wrapped by attachShellHints.
    // [P3-16 2026-10-27] the wrap is no longer the `return` expression: the
    // result is captured so a recovered command (wrong arg name) can carry a
    // `note`. The invariant is unchanged — every shell_exec result passes
    // through attachShellHints before it is returned.
    assert.ok(
      src.includes("attachShellHints(await this._runCommand(_cmd, { timeout: args.timeout }), _cmd)"),
      "shell_exec result must be wrapped by attachShellHints",
    );
    assert.ok(/return _shRes;/.test(src), "the wrapped result must be the one returned");
  });

  it("early whisper wired one failure before block threshold", () => {
    assert.ok(
      src.includes("_streak === _repeatGuard.threshold - 1"),
      "whisper must fire exactly one failure before the block threshold",
    );
  });

  it("whisper never mutates the original result object", () => {
    assert.ok(src.includes("result = Object.assign({}, result,"), "whisper must build a new object (no mutation)");
  });
});
