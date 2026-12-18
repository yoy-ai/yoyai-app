/**
 * [P3-88 2026-10-29] osascript failures get a diagnosis that names the SOURCE or
 * the TARGET STATE — never a shell-shape claim.
 *
 * Fleet evidence (14h audit 2026-10-29 21:30, 69 osascript rows across the six
 * agent logs): 19× `NNN:NNN: syntax error: … (-2741)`, 9× `Invalid index
 * (-1719)`, 9× `Executing JavaScript through AppleScript is turned off (12)`,
 * 3× `(-2700)`, plus `Can't get window "…" (-1728)`.
 *
 * Behaviour locks:
 *  1. every fixture below yields the specific cause, not the `&&`/`;`/heredoc line
 *  2. a -2741 on a real .applescript file names the file AND the character offset
 *  3. non-osascript commands are untouched (zero noise)
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { shellPreflightHints, _osaHint } = require(path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"));

const SHAPE_LINES = [/multi-statement lines are unreliable/, /in a `&&` chain, ANY failing step/];

function joinHints(hints) {
  return hints.join("\n");
}

describe("P3-88 osascript diagnostics", () => {
  it("(-2741) on a .applescript file: names the file and the character offset, and drops the && lead", () => {
    const cmd =
      "osascript /Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/p6_nav_storefront_2102.applescript && " +
      'sleep 6 && osascript -e \'tell application "Google Chrome" to execute tab 1 of window 2 javascript "document.title"\'';
    // exact fleet row: grace 2026-10-29T10:04:09.632Z
    const out =
      'Exit code 1 with no stderr. Last output:\nnavigated\n566:566: syntax error: Expected “"” but found end of script. (-2741)\n' +
      "[cmd] Command failed: osascript /Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/p6_nav_storefront_2102.applescript";
    const hints = shellPreflightHints(cmd, { platform: "darwin" }, out);
    const text = joinHints(hints);
    assert.ok(/p6_nav_storefront_2102\.applescript/.test(text), "must name the file");
    assert.ok(/CHARACTER 566/.test(text), "must quote the reported offset");
    assert.ok(/did NOT compile/.test(text), "must say compilation failed");
    assert.ok(/python3 -c/.test(text), "must give the offset-inspection probe");
    for (const shape of SHAPE_LINES) assert.ok(!shape.test(text), `shape lead leaked: ${shape}`);
  });

  it("(-2741) with -e: says it is a quoting error and routes the body into a file", () => {
    const cmd = "osascript -e 'tell application \"Google Chrome\" to get URL of active tab of front window'";
    const out = '300:301: syntax error: Expected “"” but found unknown token. (-2741)';
    const hints = shellPreflightHints(cmd, { platform: "darwin" }, out);
    const text = joinHints(hints);
    assert.ok(/QUOTING error/.test(text));
    assert.ok(/save_file/.test(text) && /osascript \/tmp\/task\.applescript/.test(text));
    assert.ok(!/_osaScriptFile/.test(text)); // sanity: helper not stringified in
    for (const shape of SHAPE_LINES) assert.ok(!shape.test(text), `shape lead leaked: ${shape}`);
  });

  it("(-1719) Invalid index: names the stale index and the in-script loop fix", () => {
    const cmd =
      'osascript -e \'tell application "Google Chrome"\nset tabInfo to ""\nset winCount to count of windows\n' +
      "repeat with w from 1 to winCount\n  set tabCount to count of tabs of window w\n  repeat with t from 1 to tabCount\n" +
      "    set tabInfo to tabInfo & (URL of tab t of window w)\n  end repeat\nend repeat\nend tell'";
    // exact fleet row: brian 2026-10-29T07:57:35.681Z
    const out =
      "214:217: execution error: Google Chrome got an error: Can’t get tab 2 of window 1. Invalid index. (-1719)";
    const hints = shellPreflightHints(cmd, { platform: "darwin" }, out);
    const text = joinHints(hints);
    assert.ok(/-1719/.test(text));
    assert.ok(/renumbers tabs/.test(text), "must explain WHY the index is stale");
    assert.ok(/repeat with w from 1 to \(count of windows\)/.test(text), "must give the in-script loop");
    assert.ok(!/shell preflight: this command DID run/.test(text));
  });

  it("(-1728) by title: says titles change and to enumerate by id", () => {
    const cmd =
      'osascript -e \'tell application "Google Chrome"\nset w to window "Application overview | YOY AI Agent | Partner Center - Google Chrome – Andy (yoyai.io)"\n' +
      'execute (active tab of w) javascript "document.title"\nend tell\' 2>&1';
    // exact fleet row: brian 2026-10-29T02:18:33.826Z
    const out =
      '42:137: execution error: Google Chrome got an error: Can’t get window "Application overview | YOY AI Agent | Partner Center - Google Chrome – Andy (yoyai.io)". (-1728)';
    const hints = shellPreflightHints(cmd, { platform: "darwin" }, out);
    const text = joinHints(hints);
    assert.ok(/-1728/.test(text));
    assert.ok(/BY TITLE/.test(text));
    assert.ok(/every window/.test(text), "must give the enumeration probe");
  });

  it("(-2700) JS idioms inside a tell block: names the language mix", () => {
    const cmd =
      'osascript <<\'EOF\'\ntell application "Google Chrome" to activate\ndelay 1\ntell application "System Events"\n' +
      '  tell process "Google Chrome"\n    try\n      set value of attribute "AXManualAccessibility" to true\n    end try\n  end tell\nend tell\nEOF';
    // exact fleet row: grace 2026-10-28T16:09:04.210Z
    const out =
      "1678:1729: syntax error: Error on line 34: SyntaxError: Return statements are only valid inside functions. (-2700)";
    const hints = shellPreflightHints(cmd, { platform: "darwin" }, out);
    const text = joinHints(hints);
    assert.ok(/JAVASCRIPT parser/.test(text));
    assert.ok(/osascript -l JavaScript/.test(text), "must name the JXA escape hatch");
    assert.ok(!/multi-line heredocs are the most brittle shape/.test(text), "heredoc lead must be withdrawn");
  });

  it("(-2700) with -l JavaScript says to drop the tell wrapper", () => {
    const cmd = "osascript -l JavaScript /tmp/ax.js";
    const out =
      "/tmp/ax.js:12:34: syntax error: SyntaxError: Return statements are only valid inside functions. (-2700)";
    const text = joinHints(shellPreflightHints(cmd, { platform: "darwin" }, out));
    assert.ok(/Application\('Google Chrome'\)/.test(text));
  });

  it("(-1743) automation permission is named as a settings change, not a retry", () => {
    const cmd = "osascript -e 'tell application \"Google Chrome\" to activate'";
    const out = "execution error: Not authorized to send Apple events to Google Chrome. (-1743)";
    const text = joinHints(shellPreflightHints(cmd, { platform: "darwin" }, out));
    assert.ok(/Privacy & Security → Automation/.test(text));
    assert.ok(/Do not retry the same command/.test(text));
  });

  it("Invalid tab index entered (9) is the same stale-index cause as -1719", () => {
    const cmd = "osascript /Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/p8_tabs_0821.applescript";
    // exact fleet row: grace 2026-10-29T02:33:44Z
    const out = "89:126: execution error: Google Chrome got an error: Invalid tab index entered. (9)";
    const text = joinHints(shellPreflightHints(cmd, { platform: "darwin" }, out));
    assert.ok(/renumbers tabs/.test(text));
  });

  it("assistive access is named as the Accessibility toggle, not Automation", () => {
    const cmd = 'osascript -e \'tell application "System Events" to keystroke "a"\'';
    // exact fleet row: 2026-10-27T17:21:29.351Z
    const out =
      "88:108: execution error: System Events got an error: osascript is not allowed assistive access. (-1719)";
    const text = joinHints(shellPreflightHints(cmd, { platform: "darwin" }, out));
    assert.ok(/Accessibility permission/.test(text));
    assert.ok(/different toggle from Automation/.test(text));
  });

  it("the Apple-events-off row is left to its existing class hint", () => {
    const cmd =
      'osascript -e \'tell application "Google Chrome" to execute active tab of front window javascript "1"\'';
    const out =
      "36:97: execution error: Google Chrome got an error: Executing JavaScript through AppleScript is turned off. " +
      "To turn it on, from the menu bar, go to View > Developer > Allow JavaScript from Apple Events. (12)";
    assert.strictEqual(_osaHint(cmd, out), null);
    const hints = shellPreflightHints(cmd, { platform: "darwin" }, out);
    assert.ok(!hints.some((h) => /compile|Invalid index|BY TITLE/.test(h)));
  });

  it("non-osascript commands get no osascript hint (zero noise)", () => {
    assert.strictEqual(_osaHint("python3 /tmp/x.py", "300:301: syntax error: bad token"), null);
    assert.strictEqual(_osaHint("", ""), null);
    assert.strictEqual(_osaHint("osascript -e 'x'", "Task stopped by user."), null);
    assert.deepStrictEqual(
      shellPreflightHints("git status", { platform: "darwin" }, "fatal: not a git repository"),
      [],
    );
  });

  it("Windows keeps the PowerShell set — no osascript block is spliced in", () => {
    const out = "214:217: execution error: Can’t get tab 2 of window 1. Invalid index. (-1719)";
    const hints = shellPreflightHints("osascript -e 'x'", { platform: "win32" }, out);
    assert.ok(!hints.some((h) => /renumbers tabs/.test(h)));
  });
});
