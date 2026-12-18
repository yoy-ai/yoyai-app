/**
 * [P3-114 2026-10-30] `(-10006)` — "Can't set <property> … to <value>" — is the
 * TARGET APP refusing a WRITE, one step further into the turn than -1719/-1728
 * (which are read failures). Every fleet row landed on a shell-shape lead:
 *
 *   • grace 2026-10-29T11:49:41.723Z (heredoc, `set active tab index`)
 *       → "this command DID run — the exit code is simply the last command's
 *          own status … read the output above and act on it"
 *   • grace 2026-10-28T16:52:06.932Z (`;` line, AXManualAccessibility)
 *       → "`;` multi-statement lines are unreliable … split into ONE command"
 *   • grace 2026-10-28T15:23:11.781Z / 15:23:22.850Z (`-e`, AXManualAccessibility)
 *       → NO hint at all
 *
 * All three claims send the model to re-send the same `set` in a different
 * shape. The measured truth (live on this Mac, 2026-10-30):
 *   osascript -e 'tell application "Google Chrome" to set version to "9.9"'
 *   → Google Chrome got an error: Can't set version of application to "9.9". (-10006)
 * i.e. the script compiled, ran, and the write was refused.
 *
 * Behaviour locks:
 *  1. each real fleet row yields the -10006 diagnosis
 *  2. the `;` / "DID run" / heredoc leads are withdrawn (they cost a turn each)
 *  3. the two families route differently: AX attribute → read the tree;
 *     tab/window index → browser lane
 *  4. nothing else starts matching (no cross-talk with -1719 / -2741 rows)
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
];

function textOf(cmd, out) {
  return shellPreflightHints(cmd, { platform: "darwin" }, out).join("\n");
}

function assertNoShapeLeak(text, label) {
  for (const shape of SHAPE_LINES) assert.ok(!shape.test(text), `${label}: shape lead leaked: ${shape}`);
}

describe("P3-114 (-10006) can't-set is a target-state refusal, not a shell shape", () => {
  it("real fleet row: `set index of tab id …` via heredoc (grace 11:49Z)", () => {
    const cmd =
      "osascript << 'EOF' 2>&1\ntell application \"Google Chrome\"\n  tell front window\n" +
      '    set newTab to make new tab with properties {URL:"https://puremarble.com.au/products/abisso-nero"}\n' +
      "    set active tab index to (index of newTab)\n  end tell\n  delay 4\n  return URL of active tab of front window\nend tell\nEOF";
    const out =
      "Exit code 1 with no stderr. Last output:\n163:179: execution error: Google Chrome got an error: " +
      'Can’t set index of tab id "439263453" of window id "439263385" to index of tab id "439263453" ' +
      "of window id \"439263385\". (-10006)\n[cmd] Command failed: osascript << 'EOF' 2>&1";
    const text = textOf(cmd, out);
    assert.ok(/\(-10006\)/.test(text), "must quote the code");
    assert.ok(/compiled and RAN/.test(text), "must say the shell/compiler did its job");
    assert.ok(/not a writable property/.test(text), "must name the real cause");
    assert.ok(/re-sending it, splitting it into one command per call/.test(text), "must close the resend loop");
    assert.ok(/browser_\*/.test(text) && /CDP, not Apple events/.test(text), "must route to the browser lane");
    assertNoShapeLeak(text, "heredoc tab-index row");
  });

  it("real fleet row: AX attribute on a `;` line — the `;` lead is withdrawn (grace 16:52Z)", () => {
    const cmd =
      "cat /tmp/pm_ax_ta_v3.txt; echo '======'; osascript -e 'tell application \"System Events\" to set value of " +
      'attribute "AXManualAccessibility" of process "Google Chrome" to true\' 2>&1 && echo AXMANUAL_SET_OK';
    const out =
      "Exit code 1 with no stderr. Last output:\n  [AXButton] Close  @?  <w/0/0/0/0/2/1/0/1/0>\n======\n" +
      '36:117: execution error: System Events got an error: Can’t set attribute "AXManualAccessibility" of ' +
      'process "Google Chrome" to true. (-10006)';
    const text = textOf(cmd, out);
    assert.ok(/\(-10006\)/.test(text));
    assert.ok(/ATTRIBUTES?|attribute/.test(text));
    assert.ok(/READ-ONLY/.test(text), "must say read-only");
    assert.ok(/read the tree instead/.test(text) && /a11y_snapshot/.test(text), "must route to a read lane");
    assert.ok(/a11y_click/.test(text), "must name the click follow-up");
    assertNoShapeLeak(text, "AX + semicolon row");
  });

  it("real fleet row: AX attribute via single -e (grace 15:23Z) — previously zero hint", () => {
    const cmd =
      'osascript -e \'tell application "System Events" to tell process "Google Chrome" to set value of attribute ' +
      '"AXManualAccessibility" of window 1 to true\' 2>&1';
    const out =
      "Exit code 1 with no stderr. Last output:\n68:134: execution error: System Events got an error: " +
      'Can’t set attribute "AXManualAccessibility" of window 1 of process "Google Chrome" to true. (-10006)';
    const hit = _osaHint(cmd, out);
    assert.ok(hit, "must not return null any more");
    assert.strictEqual(hit.kind, "osa-cant-set");
    assertNoShapeLeak(hit.text, "AX single -e row");
  });

  it("live-measured read-only app property (Chrome `set version`) is diagnosed, not blamed on quoting", () => {
    const cmd = 'osascript -e \'tell application "Google Chrome" to set version to "9.9"\'';
    const out =
      '40:47: execution error: Google Chrome got an error: Can’t set version of application to "9.9". (-10006)';
    const text = textOf(cmd, out);
    assert.ok(
      /set version of application to "9\.9"`? is not a writable property/.test(text),
      "must quote what was refused",
    );
    assert.ok(/sdef /.test(text), "must point at the scripting dictionary for writable props");
    assertNoShapeLeak(text, "read-only property row");
  });

  it("straight apostrophe variant matches too", () => {
    const cmd = "osascript -e 'tell application \"Finder\" to set name to 5'";
    const out = "12:19: execution error: Finder got an error: Can't set name to 5. (-10006)";
    const hit = _osaHint(cmd, out);
    assert.ok(hit && hit.kind === "osa-cant-set");
  });

  it("no cross-talk: -1719 and -2741 rows keep their own diagnosis", () => {
    const idx = _osaHint(
      "osascript -e 'tell application \"Google Chrome\" to get URL of tab 2 of window 1'",
      "214:217: execution error: Google Chrome got an error: Can’t get tab 2 of window 1. Invalid index. (-1719)",
    );
    assert.strictEqual(idx.kind, "osa-invalid-index");
    const syn = _osaHint("osascript /tmp/a.applescript", "/tmp/a.applescript:566:566: syntax error: x (-2741)");
    assert.strictEqual(syn.kind, "osa-syntax-file");
  });

  it("a -10006 mentioned by a non-osascript failure stays untouched", () => {
    const text = textOf("python3 /tmp/x.py", "some log line about -10006 from a test fixture");
    assertNoShapeLeak(text, "non-osascript");
    assert.ok(!/compiled and RAN/.test(text), "must not claim an osascript diagnosis");
  });
});
