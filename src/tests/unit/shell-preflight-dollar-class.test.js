/**
 * [2026-10-27] Windows PowerShell $-interpolation failure class + error-carrier wiring
 * Evidence: browser-v2 eval forensics (web2-04/web2-06) — agent PS commands with
 * $vars inside double quotes failed with `Missing ')' in method call`, got NO
 * teaching hint (attachShellHints only read result.output, but real _runCommand
 * failures carry result.error), and burned blind retries.
 * Guards:
 *  1. dollar-class hint fires on win32 for PS parse errors + $-in-double-quotes
 *  2. hints now attach to error-shaped failures (wiring fix), output-shape unchanged
 *  3. success results untouched; no false fires (single quotes / bare vars / darwin)
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const PREFLIGHT = path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js");

describe("shell-preflight dollar-interpolation class (win32)", () => {
  const { attachShellHints } = require(PREFLIGHT);
  const realPlatform = process.platform;

  function asWin32() {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  }
  function restorePlatform() {
    Object.defineProperty(process, "platform", { value: realPlatform, configurable: true });
  }

  const PS_PARSE_FAIL = {
    success: false,
    error: 'Missing \')\' in method call.\nAt line:1 char:60\n[cmd] [IO.File]::WriteAllText("p", "$content", $false)',
    stderr: "",
  };
  const CMD_WITH_DOLLAR_IN_DQUOTES = '[IO.File]::WriteAllText("C:\\t\\summary.txt", "TOTAL=$t REGION=$r", $false)';

  it("fires the dollar hint on PS parse error + $ inside double quotes", () => {
    asWin32();
    try {
      const out = attachShellHints(PS_PARSE_FAIL, CMD_WITH_DOLLAR_IN_DQUOTES);
      assert.ok(out.error.includes("shell preflight"), "hint must append to error carrier");
      assert.ok(out.error.includes("DOUBLE quotes"), "dollar-class hint text expected");
      assert.ok(out.error.startsWith("Missing ')'"), "original error text preserved first");
      assert.strictEqual(out.success, false, "still a failure");
    } finally {
      restorePlatform();
    }
  });

  it("does NOT fire when there is no $ inside double quotes (nested-quote causes are #912's lane)", () => {
    asWin32();
    try {
      const out = attachShellHints(PS_PARSE_FAIL, '[IO.File]::WriteAllText("C:\\t\\x.txt", "plain", $false)');
      assert.ok(!out.error.includes("DOUBLE quotes"), "no dollar hint without $-in-dquotes");
    } finally {
      restorePlatform();
    }
  });

  it("does NOT fire for single-quoted $ content or bare $vars", () => {
    asWin32();
    try {
      const single = attachShellHints(PS_PARSE_FAIL, "Write-Output 'literal $content'");
      assert.ok(!single.error.includes("DOUBLE quotes"), "single-quoted $ must not fire");
      const bare = attachShellHints(PS_PARSE_FAIL, "$v = 'hi'; Write-Output $v");
      assert.ok(!bare.error.includes("DOUBLE quotes"), "bare $var must not fire");
    } finally {
      restorePlatform();
    }
  });

  it("does NOT fire on darwin (bash agents expect $-expansion in double quotes)", () => {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    try {
      const out = attachShellHints(PS_PARSE_FAIL, CMD_WITH_DOLLAR_IN_DQUOTES);
      assert.ok(!out.error.includes("DOUBLE quotes"), "darwin must stay quiet for PS class");
    } finally {
      restorePlatform();
    }
  });
});

describe("shell-preflight error-carrier wiring fix", () => {
  const { attachShellHints } = require(PREFLIGHT);

  it("ENOENT outcome hint now fires on error-shaped failures (was silently skipped)", () => {
    const out = attachShellHints(
      { success: false, error: "cat: /tmp/nope.md: No such file or directory", stderr: "" },
      "cat /tmp/nope.md",
    );
    assert.ok(out.error.includes("path does not exist"), "ENOENT teaching must attach to error carrier");
    assert.ok(out.error.includes("No such file"), "original error preserved");
  });

  it("output-shaped failures keep the exact old behavior", () => {
    const out = attachShellHints(
      { success: false, output: "cat: /x/nope.md: No such file or directory" },
      "cat /x/nope.md",
    );
    assert.ok(out.output.startsWith("cat: /x/nope.md"), "original error preserved");
    assert.ok(out.output.includes("shell preflight"), "hint appended");
  });

  it("success results pass through untouched (both carriers)", () => {
    const a = attachShellHints({ success: true, output: "fine" }, "ls");
    assert.deepStrictEqual(a, { success: true, output: "fine" });
    const b = attachShellHints({ success: true, error: "unused" }, "ls");
    assert.deepStrictEqual(b, { success: true, error: "unused" });
  });

  it("failure with neither output nor error returns unchanged (no crash)", () => {
    const r = { success: false, blocked: true };
    assert.strictEqual(attachShellHints(r, "anything"), r);
  });
});
