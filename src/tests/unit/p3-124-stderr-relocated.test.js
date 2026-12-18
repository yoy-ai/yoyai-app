"use strict";

/**
 * P3-124 — an empty stderr stream is not always a DELETED diagnostic, and a
 * runtime error that already named the cause must not be followed by "re-run
 * the same command".
 *
 * Two fleet-proven defects in the P3-86 tail (1113 shell_exec rows: 6 local
 * agents + both minis, 2026-10-26..31, replayed through `shellPreflightHints`):
 *
 *  A. RELOCATED, NOT DELETED — `cmd > /tmp/x.log 2>&1` moves stderr into a file
 *     the agent can still read, but the wrapper says `no stderr` exactly as it
 *     does for `2>/dev/null`. P3-86 then named some *other* `2>/dev/null` on the
 *     line and told the model to re-run, which overwrites the same log.
 *     Canonical row (GraceRoy 2026-10-27T18:58:30Z):
 *       `python3 j3_audit_0600.py > /tmp/j3_audit.log 2>&1; echo EXIT=$? >>
 *        /tmp/j3_audit.log; cat … >> /tmp/j3_audit.log 2>/dev/null`
 *       → `Exit code 1 with no stderr. No output.` + "drop THAT ONE token and
 *          re-run" — with the traceback sitting in /tmp/j3_audit.log.
 *
 *  B. CONTRADICTION AFTER A RUNTIME DIAGNOSIS — when osascript already reached
 *     RUN time and threw (-1700), P3-86 appended "re-run the same command with
 *     everything else unchanged". GraceRoy obeyed and re-sent the identical
 *     bytes 23 s later (2026-10-30T06:40:37Z → 06:41:00Z) for the same -1700:
 *     a white turn caused by our own second hint.
 *
 * Contract (one-way, additive — same rule as P3-40/P3-79/P3-88/P3-118/P3-123):
 *  1. stderr redirected into a REAL file → name that file and say "read it";
 *     never say the diagnostic was deleted, never ask for a re-run.
 *  2. `/dev/null` targets keep today's P3-86 text, byte-for-byte.
 *  3. `cmd 2>&1 > file` is NOT stderr-into-file (stderr goes to the original
 *     stdout) → no file claim.
 *  4. an osascript runtime diagnosis owns the failure → P3-86 stands down.
 *  5. nothing fires without the wrapper's own `no stderr` phrasing.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { shellPreflightHints } = require(SRC);
const { fail, hints } = require("../helpers/shell-preflight-fail.js");

const MAC = { platform: "darwin" };
const CLAIM = /your OWN command threw it away/;
const FILE_CLAIM = /because your OWN redirect moved the child's stderr into/;

/** Build the failure text the shell wrapper produces for a command. */

// ── verbatim fleet rows ────────────────────────────────────────────────────
const GRACE_LOG =
  "cd /Users/macmini1/YOY/GraceRoy/workspace/projects && python3 j3_audit_0600.py > /tmp/j3_audit.log 2>&1; echo EXIT=$? >> /tmp/j3_audit.log; cat /tmp/j3_audit_view.txt >> /tmp/j3_audit.log 2>/dev/null";
const GRACE_1700 =
  'cd /tmp && osascript -l JavaScript p12_write_field.js product_type_cn /tmp/p12_clip_type.txt "Product type" 2>&1; echo "---RESULT---"; cat /tmp/p12_write_result.json 2>/dev/null';
const GRACE_1700_ERR = [
  "Exit code 1 with no stderr. Last output:",
  "p12_write_field.js: execution error: Error: Error: Can't convert types. (-1700)",
  "---RESULT---",
  "[cmd] Command failed: " + GRACE_1700,
].join("\n");
const TESSERACT = "tesseract /tmp/house_full.png /tmp/ocr_full --psm 11 2>/dev/null && cat /tmp/ocr_full.txt";
const CURL9222 = 'curl -s http://localhost:9222/json 2>&1 | python3 -c "import sys,json; json.load(sys.stdin)" 2>&1';

describe("P3-124 — stderr relocated, not deleted (behaviour)", () => {
  test("G1: canonical row names the log file and never asks for a re-run", () => {
    const h = hints(GRACE_LOG, "Exit code 1 with no stderr. No output.");
    const mine = h.find((x) => FILE_CLAIM.test(x));
    assert.ok(mine, "expected the file-redirect hint, got: " + JSON.stringify(h));
    assert.match(mine, /\/tmp\/j3_audit\.log/);
    assert.match(mine, /tail -n 40 \/tmp\/j3_audit\.log/);
    assert.ok(!/re-run the same command with everything else unchanged/.test(mine), "must not ask for the same re-run");
    assert.ok(!CLAIM.test(h.join("\n")), "the deletion claim must stand down when stderr went to a file");
  });

  test("G2: `2> file`, `&> file` and `>> file 2>&1` are all recognised", () => {
    for (const [cmd, file] of [
      ["make build 2> /tmp/build.err", "/tmp/build.err"],
      ["rsync -a a b &> /tmp/rsync.log", "/tmp/rsync.log"],
      ["npm test >> /tmp/vitest.log 2>&1", "/tmp/vitest.log"],
      ['python3 x.py > "$HOME/out.log" 2>&1', "$HOME/out.log"],
    ]) {
      const mine = hints(cmd, "Exit code 1 with no stderr. No output.").find((x) => FILE_CLAIM.test(x));
      assert.ok(mine, "expected a file hint for " + cmd);
      assert.ok(mine.includes(file), `${cmd} → expected ${file} in: ${mine}`);
    }
  });

  test("G3: the file hint is appended, never replaces the wrapper text (attachShellHints path)", () => {
    const { attachShellHints } = require(SRC);
    const base = fail(GRACE_LOG, "Exit code 1 with no stderr. No output.");
    const r = attachShellHints({ success: false, error: base }, GRACE_LOG, MAC);
    assert.match(r.error, /Exit code 1 with no stderr/);
    assert.match(r.error, /\/tmp\/j3_audit\.log/);
  });
});

describe("P3-124 — no contradiction after a runtime diagnosis", () => {
  test("G4: canonical -1700 row keeps the -1700 diagnosis and drops the re-run order", () => {
    const h = shellPreflightHints(GRACE_1700, MAC, GRACE_1700_ERR);
    assert.ok(
      h.some((x) => /-1700/.test(x)),
      "the runtime diagnosis must survive",
    );
    assert.ok(!CLAIM.test(h.join("\n")), "P3-86 must stand down: " + JSON.stringify(h));
    assert.ok(!FILE_CLAIM.test(h.join("\n")));
    assert.ok(!/drop THAT ONE token/.test(h.join("\n")));
  });
});

describe("P3-124 — negative controls (one-way: no false claims)", () => {
  test("N1: /dev/null targets keep the P3-86 deletion text", () => {
    for (const cmd of [TESSERACT, "make build &>/dev/null", "rsync -a a b >/dev/null 2>&1"]) {
      const h = hints(cmd, "Exit code 1 with no stderr. No output.");
      assert.ok(h.some(CLAIM.test.bind(CLAIM)), "P3-86 must still fire for " + cmd);
      assert.ok(!h.some((x) => FILE_CLAIM.test(x)), "no file claim for " + cmd);
    }
  });

  test("N2: `cmd 2>&1 > file` sends stderr to the ORIGINAL stdout — no file claim", () => {
    const cmd = "npm test 2>&1 > /tmp/out.log";
    const h = hints(cmd, "Exit code 1 with no stderr. Last output:\nboom\n");
    assert.ok(!h.some((x) => FILE_CLAIM.test(x)), JSON.stringify(h));
  });

  test("N3: `curl -s` true positive is untouched by the osaHit gate", () => {
    const h = hints(
      CURL9222,
      [
        "Exit code 1 with no stderr. Last output:",
        "json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)",
      ].join("\n"),
    );
    assert.ok(CLAIM.test(h.join("\n")), "P3-86 still owns the curl -s row: " + JSON.stringify(h));
  });

  test("N4: no failure text → nothing (failure-gated)", () => {
    for (const cmd of [GRACE_LOG, GRACE_1700, TESSERACT]) {
      const h = shellPreflightHints(cmd, MAC, "").join("\n");
      assert.ok(!CLAIM.test(h), cmd);
      assert.ok(!FILE_CLAIM.test(h), cmd);
    }
  });

  test("N5: a file redirect alone (no `no stderr` phrase) is silent", () => {
    const h = hints("python3 x.py > /tmp/x.log 2>&1", "Exit code 1. Last output:\nboom");
    assert.ok(!h.some((x) => FILE_CLAIM.test(x)), JSON.stringify(h));
  });

  test("N6: timeouts are not redirect problems, even with a log file", () => {
    const h = hints("npm test > /tmp/vitest.log 2>&1", "Command timed out after 120 seconds.");
    assert.ok(!h.some((x) => FILE_CLAIM.test(x)), JSON.stringify(h));
  });
});
