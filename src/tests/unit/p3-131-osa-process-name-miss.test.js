/**
 * [P3-131 2026-10-31] `(-1719)` from a PROCESS lookup — two mistakes share one
 * error code and they need opposite advice.
 *
 *   index   → "the tab/window moved, read the bounds inside the same script"
 *   process → "you searched RUNNING APPS with a window/page title"
 *
 * The hint set only knew the first. Fleet rows (hand-written osascript; the
 * focus_window TOOL was fixed in P3-113, these are inline `osascript -e` probes):
 *   • Brian     2026-10-27T03:00:10.110Z `first process whose name contains "Supabase"`
 *   • GraceRoy  2026-10-28T11:44:02.411Z `… "Translate & Adapt"`
 *   • GraceRoy  2026-10-29T06:28:43.581Z `… "Pure Marble Australia · Translate & Adapt"`
 * Each got "Chrome renumbers tabs as they open and close … read the bounds
 * INSIDE the same script", which cannot help: a page title is not a process name.
 *
 * Reproduced on this Mac 2026-10-31 (the exact string AppleScript prints):
 *   osascript -e 'tell application "System Events" to set frontmost of first
 *     process whose name contains "Translate & Adapt" to true'
 *   → 40:106: execution error: System Events got an error: Can't get process 1
 *     whose name contains "Translate & Adapt". Invalid index. (-1719)
 *
 * Behaviour locks:
 *  1. every real fleet row yields the process-name diagnosis
 *  2. the tab/window-index lead is withdrawn for these (wrong lead = a turn)
 *  3. the `;` / heredoc / "DID run" shape leads stay withdrawn too
 *  4. a REAL index failure (`Can't get tab 3 of window 1`) keeps the index text
 *  5. -1728 (window title) and -2741 (compile) rows are untouched
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { shellPreflightHints, _osaHint } = require(path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"));

const SHAPE_LINES = [
  /multi-statement lines are unreliable/,
  /in a `&&` chain, ANY failing step/,
  /this command DID run/,
  /split into ONE command/,
  /renumbers tabs/,
];

function textOf(cmd, out) {
  return shellPreflightHints(cmd, { platform: "darwin" }, out).join("\n");
}

function assertNoWrongLead(text, label) {
  for (const shape of SHAPE_LINES) assert.ok(!shape.test(text), `${label}: wrong lead leaked: ${shape}`);
}

// The three live rows, byte-for-byte from the failure logs.
const LIVE = [
  {
    label: "Brian Supabase",
    cmd: 'osascript -e tell application "System Events" to set frontmost of first process whose name contains "Supabase" to true',
    out: '40:97: execution error: System Events got an error: Can’t get process 1 whose name contains "Supabase". Invalid index. (-1719)',
  },
  {
    label: "GraceRoy Translate & Adapt",
    cmd: 'osascript -e tell application "System Events" to set frontmost of first process whose name contains "Translate & Adapt" to true',
    out: '40:106: execution error: System Events got an error: Can’t get process 1 whose name contains "Translate & Adapt". Invalid index. (-1719)',
  },
  {
    label: "GraceRoy long window title",
    cmd: 'osascript -e tell application "System Events" to set frontmost of first process whose name contains "Pure Marble Australia · Translate & Adapt" to true',
    out: '40:130: execution error: System Events got an error: Can’t get process 1 whose name contains "Pure Marble Australia · Translate & Adapt". Invalid index. (-1719)',
  },
];

describe("P3-131 osascript process-name (-1719)", () => {
  it("every live fleet row gets the process-name diagnosis, not the tab-index lead", () => {
    for (const row of LIVE) {
      const text = textOf(row.cmd, row.out);
      assert.match(text, /no PROCESS matches that name/, `${row.label}: missing process diagnosis`);
      // The one thing the model CAN act on: read the real process names.
      assert.match(text, /get name of every process whose background only is false/, `${row.label}: no probe`);
      // And the tab-shaped route, because a page title is not a process.
      assert.match(text, /get_windows/, `${row.label}: no window route`);
      assert.match(text, /focus_window/, `${row.label}: no tool route`);
      assertNoWrongLead(text, row.label);
    }
  });

  it("_osaHint routes it to its own kind", () => {
    const hit = _osaHint(LIVE[1].cmd, LIVE[1].out);
    assert.strictEqual(hit.kind, "osa-process-name-miss");
  });

  it("a REAL index failure keeps the index advice (no over-capture)", () => {
    const cmd = "osascript -e 'tell application \"Google Chrome\" to get URL of tab 3 of window 1'";
    const out = "execution error: Google Chrome got an error: Can’t get tab 3 of window 1. Invalid index. (-1719)";
    const text = textOf(cmd, out);
    assert.match(text, /renumbers tabs/, "index case lost its advice");
    assert.ok(!/no PROCESS matches that name/.test(text), "index case captured the process advice");
    assert.strictEqual(_osaHint(cmd, out).kind, "osa-invalid-index");
  });

  it("matches the ASCII apostrophe spelling too", () => {
    const text = textOf(
      'osascript -e \'tell application "System Events" to get first process whose name contains "X"\'',
      'execution error: System Events got an error: Can\'t get process 1 whose name contains "X". Invalid index. (-1719)',
    );
    assert.match(text, /no PROCESS matches that name/, "ASCII apostrophe spelling not recognised");
  });

  it("no cross-talk with -1728 or -2741", () => {
    const wind = textOf(
      'osascript -e \'tell application "Google Chrome" to get window "Nope"\'',
      'execution error: Google Chrome got an error: Can’t get window "Nope". Invalid index. (-1728)',
    );
    assert.ok(!/no PROCESS matches that name/.test(wind), "-1728 row captured the process advice");
    const syn = textOf(
      'osascript -e \'tell application "System Events" to get first process whose name contains "X" +\'',
      "40:106: syntax error: Expected “given”, “with”, “without”, other parameter name, etc. but found unknown token. (-2741)",
    );
    assert.ok(!/no PROCESS matches that name/.test(syn), "-2741 row captured the process advice");
  });
});
