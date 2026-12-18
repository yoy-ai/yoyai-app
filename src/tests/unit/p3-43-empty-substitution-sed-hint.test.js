/**
 * P3-43 — an EMPTY `$(…)` substitution must be named, not left as a syntax ghost.
 *
 * Fleet evidence (all rows byte-accurate from the failure logs; 5 rows /
 * 3 agents / 48h, one single shape):
 *   `N=$(grep -n "<symbol>" <file> | head -1 | cut -d: -f1); sed -n "${N},$((N+40))p" <file>`
 *   → `sed: 1: ",40p": invalid command code ,`
 *
 * The symbol had moved (the big files were split into mixins), so grep printed
 * nothing, `$((N+40))` read the empty N as 0, and sed got a range starting with
 * a comma. Nothing in that message says "your grep matched nothing", so the
 * agent retried the same sed with another offset 23s later — a white turn.
 *
 * Verified live before writing this: `sed -n '2,+2p'` DOES work on BSD sed, so
 * the relative range is NOT the bug and the hint must never blame it.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, shellPreflightHints } = require(SRC);

const MAC = { platform: "darwin" };

function hintsFor(error, command, opts = MAC) {
  const out = attachShellHints({ success: false, error }, command, opts);
  const text = out.error || out.output || "";
  const marker = "💡 shell preflight: ";
  const i = text.indexOf(marker);
  // [DNA-T1 2026-11-02] drop the DNA recall POINTER segment(s) — these tests
  // assert the causal-hint text only; the pointer is additive, not a claim.
  const segments = i === -1 ? [] : text.slice(i + marker.length).split(" • ");
  return segments.filter((seg) => !/^\[DNA recall\]/.test(seg)).join(" • ");
}

// ── Real fleet rows ────────────────────────────────────────────────────────
const R_SCHEDULER_CMD =
  'cd /Users/macmini1/YOY/source && grep -rn "scheduleTask" src/runtime/scheduler/index.js | head -3; sed -n "$(grep -n \'scheduleTask\' src/runtime/scheduler/index.js | head -1 | cut -d: -f1),+40p" src/runtime/scheduler/index.js';
const R_SCHEDULER_ERR =
  'sed: 1: ",+40p\n": invalid command code ,\n[cmd] Command failed: cd /Users/macmini1/YOY/source && grep -rn "scheduleTask" src/runtime/scheduler/index.js | head -3; sed -n "$(grep -n \'scheduleTask\' src/runtime/scheduler/index.js | head -1 | cut -d: -f1),+40p" src/runtime/scheduler/index.js';

const R_DESKTOP_CMD =
  'cd /Users/macmini1/YOY/source && echo "=== case delegation after 1592 ==="; sed -n \'1592,1605p\' src/tool-executor.js; echo; echo "=== _caseDesktopCoreFamily def ==="; grep -n "async _caseDesktopCoreFamily" src/tool-executor.js; N=$(grep -n "async _caseDesktopCoreFamily" src/tool-executor.js | head -1 | cut -d: -f1); sed -n "${N},$((N+40))p" src/tool-executor.js';
const R_DESKTOP_ERR = 'sed: 1: ",40p\n": invalid command code ,';

const R_ARM_CMD =
  'cd /Users/macmini1/YOY/source; echo "=== _armTask body ==="; N=$(grep -n "_armTask(t)" src/runtime/scheduler/index.js | tail -1 | cut -d: -f1); grep -n "  _armTask" src/runtime/scheduler/index.js; N=$(grep -n "  _armTask" src/runtime/scheduler/index.js | tail -1 | cut -d: -f1); sed -n "${N},$((N+25))p" src/runtime/scheduler/index.js';
const R_ARM_ERR = 'sed: 1: ",25p\n": invalid command code ,';

const R_GITSHOW_CMD =
  'cd ~/YOY/Brian/workspace/tmp/rehearsal-20261027 && echo "=== K branch version ===" && git show fix/scheduler-notice-nextfire-20261027:src/runtime/scheduler/index.js | sed -n "$(git show fix/scheduler-notice-nextfire-20261027:src/runtime/scheduler/index.js | grep -n \'Execute the task (not just notify)\' | head -1 | cut -d: -f1),+70p"';
const R_GITSHOW_ERR = 'sed: 1: ",+70p\n": invalid command code ,';

// A sed failure that is NOT an empty range (2026-10-25 row) — must stay silent.
const R_OTHER_SED_ERR = 'sed: 1: "s/=.\{8\}.*/=\\1.../: RE error: invalid repetition count(s)';

// ── The identified bug ────────────────────────────────────────────────────

test("P3-43: empty grep substitution is named as the cause", () => {
  const h = hintsFor(R_SCHEDULER_ERR, R_SCHEDULER_CMD);
  assert.match(h, /EMPTY/, "must say the substitution was empty");
  assert.match(h, /grep/, "must name the inner grep");
  assert.match(h, /matched NOTHING|matched nothing/, "must say it matched nothing");
  assert.match(h, /Do NOT retry/, "must stop the retry loop");
  assert.match(h, /sed -n 'A,Bp'/, "must give the working shape");
});

test("P3-43: arithmetic collapse ($((N+40)) with empty N → 0) is explained", () => {
  const h = hintsFor(R_DESKTOP_ERR, R_DESKTOP_CMD);
  assert.match(h, /EMPTY/);
  assert.match(h, /\$\(\( N \+ 40 \)\)/, "must quote the arithmetic expansion");
  assert.match(h, /as 0/, "must explain the empty-as-zero rule");
  assert.match(h, /,40p/, "must quote what sed actually received");
});

test("P3-43: the same shape at another offset is covered (no hard-coded number)", () => {
  const h = hintsFor(R_ARM_ERR, R_ARM_CMD);
  assert.match(h, /,25p/, "offset must be read from the command, not assumed");
  assert.match(h, /matched NOTHING|matched nothing/);
});

test("P3-43: pipe-into-sed shape (git show … | sed) is covered", () => {
  const h = hintsFor(R_GITSHOW_ERR, R_GITSHOW_CMD);
  assert.match(h, /EMPTY/);
  assert.match(h, /grep/);
  assert.match(h, /Do NOT retry/);
});

test("P3-43: never blames the relative range — `sed -n '2,+2p'` works on BSD sed", () => {
  for (const [err, cmd] of [
    [R_SCHEDULER_ERR, R_SCHEDULER_CMD],
    [R_DESKTOP_ERR, R_DESKTOP_CMD],
    [R_GITSHOW_ERR, R_GITSHOW_CMD],
  ]) {
    const h = hintsFor(err, cmd);
    assert.doesNotMatch(h, /does not support/i, "no blanket claim about the range form");
    assert.doesNotMatch(h, /BSD sed (does not|doesn't) support the \+N/i);
    assert.doesNotMatch(h, /not supported/i);
  }
});

// ── Negative controls ────────────────────────────────────────────────────

test("P3-43: a different sed rejection stays silent", () => {
  const h = hintsFor(R_OTHER_SED_ERR, "sed 's/=.\{8\}.*/=\\1.../' file.txt");
  assert.doesNotMatch(h, /EMPTY/);
  assert.doesNotMatch(h, /matched NOTHING|matched nothing/);
});

test("P3-43: empty start with no substitution → generic fix, no grep claim", () => {
  const h = hintsFor('sed: 1: ",10p\n": invalid command code ,', "sed -n ',10p' file.txt");
  assert.match(h, /STARTS with a comma/);
  assert.match(h, /sed -n '120,160p'/);
  assert.doesNotMatch(h, /grep/, "no grep was involved — must not invent one");
  assert.doesNotMatch(h, /matched NOTHING|matched nothing/);
});

test("P3-43: successful commands are returned untouched (zero noise)", () => {
  const ok = { success: true, output: "hello" };
  const out = attachShellHints(ok, R_SCHEDULER_CMD, MAC);
  assert.strictEqual(out, ok);
  assert.strictEqual(out.output, "hello");
});

test("P3-43: unrelated failure does not grow this hint", () => {
  const h = hintsFor("bash: foo: command not found", "foo");
  assert.strictEqual(h.trim(), "");
});

test("P3-43: existing hints still fire alongside (regression P3-37/P3-40)", () => {
  const h = hintsFor(R_SCHEDULER_ERR, R_SCHEDULER_CMD);
  // [P3-79 2026-10-29] The old assertion here demanded the generic `;` hint.
  // For THIS row that hint is a false accusation: `sed: 1: ",+40p"` is the
  // child's own stderr, so the `;` chain ran and named the statement that
  // broke. P3-79 withdraws the shape claim and says the true thing instead —
  // and P3-43's specific diagnosis must still arrive.
  assert.doesNotMatch(h, /`;` multi-statement/, "the `;` transport worked here (P3-79)");
  assert.match(h, /the substitution was EMPTY/, "the P3-43 diagnosis must survive");
  assert.match(h, /DID run/, "a withdrawn shape claim is replaced, never silence");
  const heredoc = shellPreflightHints("cat <<'EOF'\nhi\nEOF", MAC, 'File "<stdin>", line 3');
  assert.match(heredoc.join(" "), /heredoc body DID reach/);
});
