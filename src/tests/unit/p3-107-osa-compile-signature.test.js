/**
 * P3-107 — an osascript COMPILE failure must be diagnosed from its own
 * signature, not from the word `osascript` or the spelling `syntax error`.
 *
 * Measured, same source, two transports (macOS 15, 2026-10-30):
 *   file  → `/tmp/t.applescript:45:46: script error: Expected class name but found “&”. (-2741)`
 *   stdin → `45:46: syntax error: Expected class name but found “&”. (-2741)`
 * Two independent slips made 8 of the fleet's 23 `(-2741)` rows unreadable:
 *  a. the regex required `syntax error:`, so every `osascript <file>.applescript`
 *     row was NOT recognised as an osascript failure at all and fell through to
 *     the P3-63 line "this command DID run — the exit code is simply the last
 *     command's own status (a `grep` with no match …)" — the exact opposite of
 *     the truth: nothing compiled, nothing ran (4 rows: GraceRoy 2026-10-28T20:34:31Z,
 *     2026-10-29T08:19:20Z / 08:20:00Z / 08:21:49Z).
 *  b. the entry gate demanded the literal word `osascript`, but a script that
 *     lives INSIDE a wrapper `.sh` is invoked as `bash foo.sh`, so the command
 *     names no osascript while osascript compiles the heredoc body and prints
 *     the error (4 rows, incl. 18:07:49Z and its identical 71-second retry
 *     18:09:00Z — a proven white turn).
 *
 * Behaviour locks:
 *  1. a `n:m: syntax|script error: … (-2741)` row is osascript even with no
 *     `osascript` in the command, and the wrapper `.sh` is named with the
 *     character-offset semantics stated (offset restarts after the heredoc line).
 *  2. `osascript <file>.applescript` + `script error:` names the file and its
 *     character offset, and suppresses the "this command DID run" line.
 *  3. unrelated syntax errors (bash / python / node / PowerShell) never fire it.
 *  4. a genuine runtime -1700 keeps its own P3-105 diagnosis.
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { attachShellHints, _osaHint } = require(path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"));

const MAC = { platform: "darwin" };
const DID_RUN = "this command DID run";
const MISHAP = "/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm";

function hints(err, cmd) {
  return _osaHint(cmd, err) || null;
}
function attached(err, cmd) {
  return attachShellHints({ success: false, error: err, stderr: "" }, cmd, MAC).error || "";
}

// ── GraceRoy 2026-10-28T18:07:49.313Z — wrapper .sh, no `osascript` in cmd ───
const WRAP_CMD = `chmod +x ${MISHAP}/gsc_overview_nav_0505.sh && ${MISHAP}/gsc_overview_nav_0505.sh`;
const WRAP_ERR =
  "39:41: syntax error: Expected expression but found “st”. (-2741)\n" +
  `[cmd] Command failed: chmod +x ${MISHAP}/gsc_overview_nav_0505.sh && /Users/m`;

// ── GraceRoy 2026-10-28T18:09:00.620Z — the same command, 71 s later ────────
// (byte-identical: the first turn was spent entirely on this failure)

// ── GraceRoy 2026-10-28T20:34:31.286Z — osascript on a real .applescript ────
const FILE_CMD = `osascript "${MISHAP}/p7_cni_nav_0727.applescript"`;
const FILE_ERR =
  `${MISHAP}/p7_cni_nav_0727.applescript:180:182: script error: Expected expression but found “st”. (-2741)\n` +
  `[cmd] Command failed: osascript "${MISHAP}/p7_cni_nav_0727.applescript"`;

// ── GraceRoy 2026-10-29T08:19:20.464Z — same, behind `Exit code 1` ──────────
const EXIT_CMD = `osascript ${MISHAP}/p12_grace_kbd_1915.applescript 2>&1`;
const EXIT_ERR =
  "Exit code 1 with no stderr. Last output:\n" +
  `${MISHAP}/p12_grace_kbd_1915.applescript:471:478: script error: Expected end of line but found identifier. (-2741)\n` +
  `[cmd] Command failed: osascript ${MISHAP}/p12_grace_kbd_`;

describe("P3-107 osascript compile failures are read from their own signature", () => {
  describe("(a) the word `osascript` is not required — wrapper .sh", () => {
    it("diagnoses the wrapper script and names the file", () => {
      const hit = hints(WRAP_ERR, WRAP_CMD);
      assert.ok(hit, "a (-2741) row must not fall through to no diagnosis");
      assert.strictEqual(hit.kind, "osa-syntax-wrapper");
      assert.ok(hit.text.includes("gsc_overview_nav_0505.sh"), "must name the wrapper file");
      assert.ok(/CHARACTER 39/.test(hit.text), "must keep osascript's character offset");
      assert.ok(/NOT line 39/.test(hit.text), "must kill the line-number reading");
      assert.ok(/heredoc BODY/.test(hit.text), "must say where the source actually lives");
      assert.ok(/already worked/.test(hit.text), "nothing ran: the shell half is not the bug");
      assert.ok(/Do not re-send/.test(hit.text), "must forbid the identical retry");
      assert.ok(hit.text.includes("gsc_overview_nav_0505.sh')"), "the probe command must use the real path");
    });

    it("gives the identical answer to the 71-second identical retry", () => {
      assert.deepStrictEqual(hints(WRAP_ERR, WRAP_CMD), hints(WRAP_ERR, WRAP_CMD));
    });

    it("no longer says the command ran and to just read the output", () => {
      const out = attached(WRAP_ERR, WRAP_CMD);
      assert.ok(!out.includes(DID_RUN), `must not claim the command ran:\n${out}`);
      assert.ok(out.includes("osa-syntax-wrapper") === false, "kind is internal, not model text");
      assert.ok(out.includes("💡 shell preflight:"), "must carry a hint block");
    });

    it("names the wrapper even when it is invoked through chmod + a bare path", () => {
      const hit = hints(WRAP_ERR, `chmod +x ${MISHAP}/p7_cni_nav_0727.sh && ${MISHAP}/p7_cni_nav_0727.sh`);
      assert.strictEqual(hit.kind, "osa-syntax-wrapper");
      assert.ok(hit.text.includes("p7_cni_nav_0727.sh"));
    });
  });

  describe("(b) the file form says `script error:`, not `syntax error:`", () => {
    it("names the .applescript file and its character offset", () => {
      const hit = hints(FILE_ERR, FILE_CMD);
      assert.ok(hit, "`script error:` must be recognised");
      assert.strictEqual(hit.kind, "osa-syntax-file");
      assert.ok(hit.text.includes("p7_cni_nav_0727.applescript"));
      assert.ok(hit.text.includes("CHARACTER 180"));
      assert.ok(/did NOT compile/.test(hit.text));
    });

    it("still fires behind `Exit code 1 with no stderr. Last output:`", () => {
      const hit = hints(EXIT_ERR, EXIT_CMD);
      assert.strictEqual(hit.kind, "osa-syntax-file");
      assert.ok(hit.text.includes("p12_grace_kbd_1915.applescript"));
    });

    it("suppresses the P3-63 `this command DID run … grep with no match` line", () => {
      const out = attached(EXIT_ERR, EXIT_CMD);
      assert.ok(!out.includes(DID_RUN), `nothing compiled, nothing ran:\n${out}`);
      assert.ok(/did NOT compile/.test(out));
    });
  });

  describe("(c) precision — no other tool prints this signature", () => {
    const NEG = [
      ["bash token error", "line 39: syntax error near unexpected token `;;'"],
      ["bash unexpected EOF", "line 3: unexpected EOF while looking for matching `\"'"],
      ["python traceback", '  File "/tmp/x.py", line 39, in <module>\nSyntaxError: invalid syntax'],
      ["node stack", "SyntaxError: Unexpected token '}'\n    at /tmp/x.js:12:34"],
      ["python -c offset", "  File \"<string>\", line 1\n    print('x')\n          ^\nSyntaxError: invalid syntax"],
      [
        "powershell",
        "At line:1 char:39\n+ echo hi\n+       ~~\nParserError: (:) [], ParentContainsErrorRecordException",
      ],
      ["plain exit code", "Exit code 1 with no stderr. Last output:"],
      ["grep no match", "Exit code 1 with no stderr. Last output:\n"],
    ];
    for (const [name, err] of NEG) {
      it(`stays silent for ${name}`, () => {
        assert.strictEqual(hints(err, "grep -q foo /tmp/x"), null);
      });
    }

    it("does not steal a JXA runtime -2700 row", () => {
      const err =
        "1:1: syntax error: Return statements are only valid inside functions. (-2700)\n[cmd] Command failed: osascript -e 'return 1'";
      const hit = hints(err, "osascript -e 'return 1'");
      assert.strictEqual(hit.kind, "osa-jxa-in-applescript");
    });

    it("does not steal a P3-105 -1700 coercion row", () => {
      const err = "/tmp/p12_verify_cells.js: execution error: Error: Error: Can't convert types. (-1700)";
      const hit = hints(err, "osascript -l JavaScript /tmp/p12_verify_cells.js");
      assert.strictEqual(hit.kind, "osa-type-coercion");
    });

    it("keeps the stdin spelling unchanged (`syntax error:` with -2741)", () => {
      const cmd = 'osascript -e \'tell application "Google Chrome"\nreturn st & "x"\nend tell\'';
      const hit = hints("45:46: syntax error: Expected class name but found “&”. (-2741)", cmd);
      assert.strictEqual(hit.kind, "osa-syntax-inline");
      assert.ok(/could not compile/.test(hit.text));
      assert.ok(!/you passed with `-e`/.test(hit.text), "must not claim a transport we cannot see");
      assert.ok(/save_file/.test(hit.text));
    });
  });
});
