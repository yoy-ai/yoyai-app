/**
 * P3-75 — the shell catch-all must not out-shout a named cause.
 *
 * P3-63 added a last-resort line for a failure that is nothing but an exit code:
 *   "this command DID run — the exit code is simply the last command's own
 *    status … Nothing here is a quoting or wrapper problem: read the output
 *    above and act on it instead of re-sending the same text."
 * It fires when the shape hint set is empty. The bug: it only looks at its OWN
 * hint list, not at the symptom-specific hint the shell-hints.js table already
 * attached to the result. When one exists, the catch-all contradicts it in the
 * same tool result — one field says "this is a one-time macOS permission
 * toggle, switch to CDP", the other says "nothing here is a problem".
 *
 * Fleet evidence (14h, this box + 2 minis): 9 apple-event + 12 "Exit code N
 * with no stderr" rows got both. Brian 2026-10-29T02:15:38Z is the canonical
 * row: `osascript -e '… click menu item "Allow JavaScript from Apple Events" …'`
 * → output carried "Executing JavaScript through AppleScript is turned off …"
 * and the result shipped the permission hint AND the catch-all; he then spent
 * two more turns (02:16:26Z, 02:18:33Z) on osascript.
 *
 * Two-sided gate: with no class hint the catch-all stays EXACTLY as shipped
 * (P3-63's white-turn protection is untouched), and a class hint is never
 * dropped by this rule — only the catch-all line is.
 */

const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const PREFLIGHT = path.join(ROOT, "src", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, shellPreflightHints } = require(PREFLIGHT);
const { shellHint } = require(path.join(ROOT, "src", "runtime", "shell-hints.js"));

const MAC = { platform: "darwin" };
const CATCH_ALL = /this command DID run/;

function hintText(result) {
  const text = result.error || result.output || "";
  const marker = "💡 shell preflight: ";
  const i = text.indexOf(marker);
  return i === -1 ? "" : text.slice(i + marker.length);
}

// ── Real fleet rows ────────────────────────────────────────────────────────
// Brian 2026-10-29T02:15:38.126Z (verbatim failure text, command trimmed to the
// shape that matters: two `;`-chained osascript calls, no heredoc).
const R_BRIAN_ERR =
  "Exit code 1 with no stderr. Last output:\n" +
  "menu item Allow JavaScript from Apple Events of menu Developer of menu item Developer of menu View of menu bar item View of menu bar 1 of application process Google Chrome\n" +
  "36:97: execution error: Google Chrome got an error: Executing JavaScript through AppleScript is turned off. " +
  "To turn it on, from the menu bar, go to View > Developer > Allow JavaScript from Apple Events. " +
  "For more information: https://support.google.com/chrome/?p=applescript (12)";
const R_BRIAN_CMD =
  'osascript -e \'tell application "System Events" to tell process "Google Chrome" click menu item "Allow JavaScript from Apple Events"\' 2>&1; ' +
  "sleep 1; osascript -e 'tell application \"Google Chrome\" to execute front window'\''s active tab javascript \"document.title\"' 2>&1";

// A BARE exit code (no class hint, no `;`, no `&&` chain): P3-63 must still
// teach here. Real shape — Brian's `osascript` row began with this pgrep.
const R_BARE_CMD = 'pgrep -x "Microsoft Edge"';
const R_BARE_ERR = "Exit code 1 with no stderr. Last output:\nEdge NOT running";

test("P3-75: 1. a class hint suppresses the catch-all (Brian 02:15:38Z) ──────", () => {
  // What _runCommand produces: error = failure text, hint = the table's answer.
  const classHint = shellHint("", R_BRIAN_ERR);
  assert.ok(classHint, "precondition: the shell-hints table must match this row");
  assert.match(classHint, /one-time macOS browser setting/);
  // Non-vacuous: the raw ladder WOULD emit the catch-all for this row (that is
  // the bug), so the suppression below is what has to be doing the work.
  assert.ok(
    shellPreflightHints(R_BRIAN_CMD, MAC, R_BRIAN_ERR).some((h) => CATCH_ALL.test(h)),
    "precondition: the catch-all fires for this row before the class-hint gate",
  );

  const out = attachShellHints({ success: false, error: R_BRIAN_ERR, stderr: "", hint: classHint }, R_BRIAN_CMD, MAC);

  const block = hintText(out);
  assert.ok(!CATCH_ALL.test(block), "the catch-all must NOT be appended when a named cause exists:\n" + block);
  assert.ok(!/Nothing here is a quoting or wrapper problem/.test(out.error || ""), "no contradiction in `error`");
  assert.strictEqual(out.hint, classHint, "the class hint itself must survive untouched");
});

test("P3-75: 2. without a class hint the P3-63 catch-all still fires ─────────", () => {
  const out = attachShellHints({ success: false, error: R_BARE_ERR, stderr: "" }, R_BARE_CMD, MAC);
  const block = hintText(out);
  assert.match(block, CATCH_ALL, "a bare exit code must still get the catch-all:\n" + block);
});

test("P3-75: 3. a class hint never suppresses the OTHER shape hints ──────────", () => {
  // 2+ `&&` steps → the chain hint must stay even though `hint` is present.
  const err = "Exit code 1 with no stderr. Last output:\nENOENT: no such file or directory";
  const out = attachShellHints(
    { success: false, error: err, stderr: "", hint: "some class hint" },
    "cd /tmp && ls a && ls b && ls c",
    MAC,
  );
  const block = hintText(out);
  assert.match(block, /&&/, "chain hint must survive:\n" + block);
  assert.ok(!CATCH_ALL.test(block), "catch-all stays suppressed:\n" + block);
});

test("P3-75: 4. an empty/absent hint field changes nothing ────────────────────", () => {
  for (const hint of [undefined, "", "   ", null, 42]) {
    const out = attachShellHints({ success: false, error: R_BARE_ERR, stderr: "", hint }, R_BARE_CMD, MAC);
    assert.match(hintText(out), CATCH_ALL, `hint=${JSON.stringify(hint)} must behave like no hint`);
  }
});

test("P3-75: 5. successful results are still returned untouched ──────────────", () => {
  const ok = { success: true, stdout: "fine", error: undefined, hint: "stale" };
  const out = attachShellHints(ok, "ls", MAC);
  assert.strictEqual(out, ok, "success must not be cloned/annotated");
});

test("P3-75: 6. the failure log records the hint that was delivered ───────────", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p375-"));
  const prev = process.env.YOY_DATA_DIR;
  process.env.YOY_DATA_DIR = dir;
  try {
    const TELEMETRY = path.join(ROOT, "src", "tool-telemetry.js");
    delete require.cache[require.resolve(TELEMETRY)];
    const fresh = require(TELEMETRY);
    const longHint = "x".repeat(900);
    fresh.captureFailurePacket(
      "shell_exec",
      { command: "osascript -e '…'" },
      { success: false, error: R_BRIAN_ERR, hint: longHint },
      1209,
    );
    fresh.captureFailurePacket("shell_exec", { command: "ls" }, { success: false, error: "boom" }, 3);

    const log = path.join(dir, "system", "failure-log.jsonl");
    const rows = fs
      .readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    assert.strictEqual(rows.length, 2);
    assert.ok(typeof rows[0].hint === "string" && rows[0].hint.length > 0, "a delivered hint must be on the row");
    assert.ok(rows[0].hint.length <= 500, "hint is clipped, not dumped");
    assert.ok(!("hint" in rows[1]), "a hint-free row must stay byte-identical (no `hint` key)");
  } finally {
    if (prev === undefined) delete process.env.YOY_DATA_DIR;
    else process.env.YOY_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("P3-75: 7. shellPreflightHints alone is unchanged (pure function) ────────", () => {
  const bare = shellPreflightHints(R_BARE_CMD, MAC, R_BARE_ERR);
  assert.ok(
    bare.some((h) => CATCH_ALL.test(h)),
    "the pure ladder still emits the catch-all",
  );
});
