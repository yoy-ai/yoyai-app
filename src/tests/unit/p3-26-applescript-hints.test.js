/**
 * [P3-26 2026-10-27] AppleScript error codes: one was misrouted, one unmapped.
 *
 * 4h fleet audit (18:00 Sydney): 5× shell_exec died on an AppleScript COMPILE
 * error and got no hint at all, and 1× runtime -1719 got the Accessibility hint
 * — the wrong dialog to chase. Both are one-line-class problems: the model can
 * fix them itself the moment it is told what the error actually means.
 *
 * Every string below is a real recorded failure (byte-for-byte from
 * ~/YOY/*\/system/failure-log.jsonl, apostrophes included).
 */
const fs = require("fs");
const path = require("path");
const { shellHint, HINTS } = require("../../runtime/shell-hints.js");

const FOT = path.resolve(__dirname, "../../tool-handlers/shell-exec-engine-family.js"); // [AME C592] engine moved; guard follows
const SRC = fs.readFileSync(FOT, "utf8");

describe("P3-26 AppleScript compile errors (-2741 / -1723)", () => {
  test("reserved word used as a variable: `set st to …` (Brian 2026-10-27T03:34:08Z)", () => {
    const err = "258:260: syntax error: Expected expression but found “st”. (-2741)";
    const h = shellHint(err, "");
    expect(h).toBeTruthy();
    // names the real cause, not "the app said no"
    expect(h).toMatch(/reserved word|keyword/);
    expect(h).toMatch(/`st`/);
    expect(h).toMatch(/rename/i);
    // and kills the trap: 258:260 is NOT a line number
    expect(h).toMatch(/character range|not a line number/i);
    // the actionable escape hatch (map offset -> line)
    expect(h).toMatch(/osascript \/tmp\/|to a file/i);
  });

  test("the same failure inside a tell block (Brian 2026-10-27T03:00:54Z, 488:490)", () => {
    const err = "488:490: syntax error: Expected expression but found “st”. (-2741)";
    expect(shellHint(err, "")).toMatch(/`st`/);
  });

  test("JS/Python syntax leaked into AppleScript: unknown token (Brian 04:25:17Z)", () => {
    const err = "305:306: syntax error: Expected end of line, etc. but found unknown token. (-2741)";
    const h = shellHint(err, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/unknown token|dialect/i);
    expect(h).toMatch(/-l JavaScript/);
  });

  test("JS property access (`left of b`) is a compile error, not an access denial", () => {
    const h = shellHint("1:20: syntax error: Can’t get left of b. Access not allowed. (-1723)", "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/dialect|JavaScript/i);
    // must NOT be read as a permissions problem
    expect(h).not.toMatch(/Accessibility/);
    expect(h).not.toMatch(/Privacy & Security/);
  });

  test("no false positive: a plain failure with no AppleScript in it stays null", () => {
    expect(shellHint("Exit code 1 with no stderr.", "")).toBeNull();
    // unrelated classes keep their own hint and never borrow the AppleScript one
    const other = shellHint("Error: listen EADDRINUSE: address already in use :::3000", "");
    expect(other).toMatch(/lsof/);
    expect(other).not.toMatch(/AppleScript/);
  });
});

describe("P3-26 -1719 is overloaded — specific wording beats the bare code", () => {
  const REAL =
    "40:97: execution error: System Events got an error: Can’t get process 1 whose name " +
    'contains "Supabase". Invalid index. (-1719)';

  test("the real -1719 record is NOT an Accessibility problem", () => {
    const h = shellHint(REAL, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/not running|index shifted|Nothing exists/i);
    // the old behaviour sent the agent to a System Settings dialog that cannot help
    expect(h).not.toMatch(/Accessibility/);
    expect(h).not.toMatch(/Privacy & Security/);
    expect(h).not.toMatch(/enable it/i);
    // and it must offer a way to enumerate instead of guessing again
    expect(h).toMatch(/pgrep|every process|count of windows/i);
  });

  test("localized macOS output (mini2 logged Chinese) hits the same rule", () => {
    const zh =
      "40:106: execution error: 「System Events」發生錯誤：無法取得「process 1 whose name " +
      'contains "Rich Results Test"」。索引錯誤。 (-1719)';
    const h = shellHint(zh, "");
    expect(h).toMatch(/pgrep|every process|count of windows/i);
    expect(h).not.toMatch(/Accessibility/);
  });

  test("a genuinely denied Accessibility prompt still gets the Settings path", () => {
    const h = shellHint("osascript is not allowed assistive access. (-1719)", "");
    expect(h).toMatch(/Accessibility/);
    expect(h).toMatch(/System Settings → Privacy & Security → Accessibility/);
  });

  test("ordering is load-bearing: the specific rule is listed before the generic code", () => {
    const idxSpecific = HINTS.findIndex((r) => /索引錯誤/.test(String(r.re)));
    const idxA11y = HINTS.findIndex((r) => /not allowed assistive access/.test(String(r.re)));
    expect(idxSpecific).toBeGreaterThan(-1);
    expect(idxA11y).toBeGreaterThan(idxSpecific); // generic -1719 fallback must come last
  });
});

describe("P3-26 wiring — the hint actually reaches the shell_exec result", () => {
  test("file-ops-tools still computes and spreads the hint on failure", () => {
    expect(SRC).toMatch(/const \{ shellHint \} = require\("\.\.\/runtime\/shell-hints"\)/);
    // [P3-82 2026-10-29] measured hint first, static table as the fallback
    expect(SRC).toMatch(/const _hint = _gitHint \|\| shellHint\(_realErr, _outData\);/);
    // [P3-60 2026-10-29] same field, now also carrying the offset→line mapping
    expect(SRC).toMatch(/\.\.\.\(_hintFull \? \{ hint: _hintFull \} : \{\}\)/);
  });

  test("the recorded failure text survives the 500-char stderr clamp", () => {
    // _errMsg keeps the first 500 chars of stderr; the -2741 line is far inside
    // that window, so the hint sees the signature exactly as the fleet logged it.
    const err = "258:260: syntax error: Expected expression but found “st”. (-2741)";
    expect(err.length).toBeLessThan(500);
    expect(shellHint(err.slice(0, 500), "")).toBeTruthy();
  });
});

describe("P3-91 -2741 from a SCRIPT FILE says `script error:`, not `syntax error:`", () => {
  // GraceRoy, 2026-10-29 08:19:20Z / 08:20:00Z / 08:21:49Z — one agent, three
  // rewrites of near-identical .applescript files, zero hints returned. The code
  // is the same -2741 compile failure the rows above already cover; only the
  // wording changes when osascript compiles a FILE instead of an `-e` string.
  const REAL =
    "/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/" +
    "p12_grace_kbd_1915.applescript:471:478: script error: Expected end of line but found " +
    "identifier. (-2741)\n[cmd] Command failed: osascript /Users/macmini1/YOY/GraceRoy/" +
    "workspace/missions/m-mvrz9khm/p12_grace_kbd_1915.applescript 2>&1";

  test("the real file-based record now gets the compile hint (was null)", () => {
    const h = shellHint(REAL, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/COMPILE error/i);
    expect(h).toMatch(/character range|not a line number/i);
    expect(h).toMatch(/osascript \/tmp\/|to a file/i);
  });

  test("the second and third rewrites (473:480, 435:442) hit the same rule", () => {
    for (const range of ["473:480", "435:442"]) {
      const err = `/tmp/x.applescript:${range}: script error: Expected end of line but found identifier. (-2741)`;
      expect(shellHint(err, "")).toMatch(/COMPILE error/i);
    }
  });

  test("no over-match: `script error:` with a refusal/other code keeps its own meaning", () => {
    // -1723 is a permission refusal — the script DID compile and run.
    const refused = "/tmp/x.applescript:73:82: script error: Can’t get left of b. Access not allowed. (-1723)";
    const hRefused = shellHint(refused, "");
    expect(hRefused).toBeTruthy();
    expect(hRefused).not.toMatch(/COMPILE error/i);
    // a bare code-9 tab index failure is not a compile error either
    const tabIdx = "/tmp/x.applescript:12:20: script error: Invalid tab index entered. (9)";
    const hTab = shellHint(tabIdx, "");
    expect(hTab || "").not.toMatch(/COMPILE error/i);
  });

  test("an unrelated `script error:` with no code is still left alone", () => {
    expect(shellHint("script error: Expected end of line but found identifier.", "")).toBeNull();
  });
});

/**
 * [P3-92 2026-10-30] `Expected end of line but found identifier` — the stop token
 * is the VICTIM, not the cause.
 *
 * P3-91 got the [where] mapper to name the stop token, but the rule text still
 * said "the named token is usually a reserved word used as a variable … rename
 * to `stx`". For this wording that is the wrong repair: the parser had already
 * accepted everything BEFORE the token as a complete statement, so renaming the
 * token or re-targeting the object cannot compile. GraceRoy 2026-10-29
 * 08:19–08:21Z did exactly that three times on near-identical files — line 17
 * stayed `set fe to focused element of …` (only `front window` → `window 1`
 * changed), three white turns, zero new information.
 *
 * Verified on this box (macOS 26, osacompile = compile only, nothing executed):
 *   focused element of front window          → Expected end of line but found identifier. (-2741)
 *   focused UI element of front window       → Expected end of line but found class name. (-2741)
 *   the focused element of front window      → Expected end of line but found identifier. (-2741)
 *   focused of front window                  → compiles
 *   value of attribute "AXFocused" of …      → compiles
 *   value of attribute "AXFocusedUIElement"  → compiles
 * AppleScript reads an unknown word as a PROPERTY name and then requires
 * end-of-line, so a class word (`element`, `UI element`) can never follow it.
 */
describe("P3-92 Expected end of line: the predecessor is the bug", () => {
  const REAL =
    "/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/p12_grace_kbd_1915.applescript" +
    ":471:478: script error: Expected end of line but found identifier. (-2741)";

  test("names the predecessor, not the stop token", () => {
    const h = shellHint(REAL, "");
    expect(h).toBeTruthy();
    // the parser-closure fact — this is what makes the rewrite pointless
    expect(h).toMatch(/already (accepted|parsed|closed)/i);
    expect(h).toMatch(/property/i);
    expect(h).toMatch(/before/i);
    // the verified repair for the real record
    expect(h).toMatch(/AXFocusedUIElement/);
  });

  test("does NOT send the model off renaming the token or the window", () => {
    const h = shellHint(REAL, "");
    expect(h).not.toMatch(/rename to `stx`/);
    expect(h).not.toMatch(/named token is usually a reserved word/i);
  });

  test("`focused UI element` (found class name) gets the same rule", () => {
    const err = "/tmp/x.applescript:2: error: Expected end of line but found class name. (-2741)";
    expect(shellHint(err, "")).toMatch(/property/i);
  });

  test("the reserved-word wording keeps its own hint (still `found “st”`)", () => {
    const h = shellHint("258:260: syntax error: Expected expression but found “st”. (-2741)", "");
    expect(h).toMatch(/`st`/);
    expect(h).toMatch(/rename/i);
  });
});
