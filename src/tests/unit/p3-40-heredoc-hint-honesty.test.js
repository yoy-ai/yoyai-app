/**
 * P3-40 — the heredoc hint must stop claiming a transport that demonstrably works.
 *
 * Fleet evidence (2026-10-28, Mini2 failure logs, 465 rows):
 *   20 rows carried "this shell wrapper does not support heredocs", and
 *   14 of those contained a `File "<stdin>", line N` python traceback —
 *   the heredoc BODY had reached the interpreter intact, line numbers and all.
 *   The failure was inside the script; the hint sent the agent away from the
 *   one mechanism that was working (and it re-sent the whole body instead of
 *   editing one line). Prove the transport live:
 *     `/bin/bash -c 'python3 - <<EOF … EOF' < /dev/null` → body delivered,
 *     because a heredoc supplies its own stdin.
 *
 * So the heredoc advice is now read off the FAILURE TEXT:
 *   "ran"   → say so, name the line, tell it to fix that line / save_file
 *   "broke" → only when the shell itself named a here-document terminator
 *   else    → softened shape advice, never the false blanket claim
 *
 * Every failure string below is byte-accurate from the fleet logs.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, shellPreflightHints } = require(SRC);
const { hintsFor } = require("../helpers/shell-hint-harness.js");

const MAC = { platform: "darwin" };

const FALSE_CLAIM = "does not support heredocs";

/** Attach hints to a synthetic failure and return only the hint block. */

// ── Real fleet rows ────────────────────────────────────────────────────────
const FAY_KEYERROR = 'Traceback (most recent call last):\n  File "<stdin>", line 10, in <module>\nKeyError: 0';
const FAY_CMD =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 - <<'EOF'\nimport json\nd=json.load(open('x.json'))\nprint(d['companies'][0])\nEOF";

const FAY_PDF =
  'invalid pdf header: b\'<!DOC\'\nEOF marker not found\nTraceback (most recent call last):\n  File "<stdin>", line 17, in <module>\n  File "<stdin>", line 5, in pdf_text';
const FAY_PDF_CMD =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/osworld_sync && python3 - <<'PYEOF'\nimport fitz\nd=fitz.open(p)\nprint(d[0].get_text())\nPYEOF";

const FAY_SYNTAX_BODY =
  'File "<stdin>", line 11\n    print("\\n\n          ^\nSyntaxError: unterminated string literal (detected at line 11)';

const ERIC_UNCLOSED_QUOTE = "/bin/bash: -c: line 1: unexpected EOF while looking for matching `\"'";
const ERIC_UNCLOSED_CMD =
  "ssh -o ConnectTimeout=12 yoy_win_r1 'wsl -d Ubuntu-24.04 bash -lc \"python3 - <<PYEOF\nprint(1)\nPYEOF\"' [[1;31m";

// Shell actually named the here-document (zsh/ksh wording).
const HEREDOC_BROKE = "zsh:1: warning: here-document at line 1 delimited by end-of-file (wanted `PYEOF')";
const WRITE_CMD = "cat > /tmp/kb5_030_write.py <<'PYEOF'\nprint(1)\nPYEOF";

describe("P3-40 heredoc hint honesty", () => {
  test("a heredoc whose body reached python is never called unsupported", () => {
    const hints = hintsFor(FAY_KEYERROR, FAY_CMD);
    assert.ok(!hints.includes(FALSE_CLAIM), "false claim must be gone");
    assert.match(hints, /heredoc body DID reach the interpreter/);
  });

  test("…and it names the failing line the traceback already proves", () => {
    const hints = hintsFor(FAY_KEYERROR, FAY_CMD);
    assert.match(hints, /`<stdin>` line 10/);
    const pdf = hintsFor(FAY_PDF, FAY_PDF_CMD);
    assert.match(pdf, /`<stdin>` line 17/);
  });

  test("a SyntaxError inside the body is also 'the transport worked'", () => {
    const hints = hintsFor(FAY_SYNTAX_BODY, FAY_CMD);
    assert.ok(!hints.includes(FALSE_CLAIM));
    assert.match(hints, /`<stdin>` line 11/);
  });

  test("terminal claim is kept ONLY when the shell named a here-document", () => {
    const hints = hintsFor(HEREDOC_BROKE, WRITE_CMD);
    assert.ok(!hints.includes(FALSE_CLAIM), "even here, no blanket 'unsupported' claim");
    assert.match(hints, /BODY never terminated/);
    assert.match(hints, /save_file/);
  });

  test("unclosed-quote failure with a heredoc present does not invent a terminator story", () => {
    const hints = hintsFor(ERIC_UNCLOSED_QUOTE, ERIC_UNCLOSED_CMD);
    assert.ok(!hints.includes(FALSE_CLAIM));
    assert.ok(!/never terminated/.test(hints), "cause was a quote, not the heredoc");
  });

  test("a failure that has nothing to do with the heredoc gets shape advice only", () => {
    const cmd =
      "cd /Users/macmini1/YOY/Fay/workspace/projects/ame3 && cat > /tmp/n.py <<'EOF'\nprint(1)\nEOF\ncd /tmp && git log";
    const hints = hintsFor("fatal: not a git repository (or any of the parent directories): .git", cmd);
    assert.ok(!hints.includes(FALSE_CLAIM));
    assert.match(hints, /most brittle shape/);
  });

  test("back-compat: 2-arg call (no failure text) still yields a heredoc shape hint", () => {
    const hints = shellPreflightHints("cat > /tmp/x.py << 'PYEOF'\nprint(1)\nPYEOF");
    assert.ok(
      hints.some((h) => h.includes("heredoc")),
      "shape detector still reports heredocs",
    );
    assert.ok(!hints.some((h) => h.includes(FALSE_CLAIM)));
  });

  test("`<<` inside quotes is not a heredoc", () => {
    assert.deepStrictEqual(shellPreflightHints('git commit -m "fix a<<b comparison"', MAC), []);
  });

  test("P3-37 regression: `;` inside a heredoc body is still not lectured", () => {
    const cmd = "cat > /tmp/a.sh <<'WEOF'\nls ; echo hi\nWEOF";
    const hints = shellPreflightHints(cmd, MAC, "");
    assert.ok(!hints.some((h) => h.includes("multi-statement")));
  });

  test("success results are still untouched", () => {
    const ok = { success: true, output: "fine" };
    assert.deepStrictEqual(attachShellHints(ok, FAY_CMD, MAC), ok);
  });

  test("e2e: real _runCommand failure shape ({success,error,stderr}) gets the honest hint", () => {
    const res = attachShellHints({ success: false, error: FAY_KEYERROR, stderr: "" }, FAY_CMD, MAC);
    assert.match(res.error, /heredoc body DID reach the interpreter/);
    assert.ok(!res.error.includes(FALSE_CLAIM));
    assert.strictEqual(res.success, false, "failure flag is never flipped");
  });
});
