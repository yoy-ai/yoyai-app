/**
 * [P3-60 2026-10-29] AppleScript compile errors name a CHARACTER RANGE, not a line.
 *
 * P3-26 taught the model what `-2741` means (reserved word used as a variable)
 * and told it to "write the script to a file so the offset can be mapped to a
 * line". Fleet data after it shipped: GraceRoy hit the SAME script 5× in 14h —
 * a .sh wrapper feeding osascript a heredoc — because the advice was already
 * satisfied (it was a file) and nothing said the range counts from the heredoc
 * BODY, not from line 1 of the .sh. Each attempt also slept 25s, so the loop
 * cost minutes of wall time for a one-token fix.
 *
 * Fixtures below are the real artifacts from that mission (byte-for-byte), and
 * the offset semantics were verified against osascript on this box:
 * `set st to 1` → `4:6` and slice(4, 6) === "st" (0-based, exclusive end).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { locateAppleScriptFault, parseOffset, isReserved } = require("../../runtime/applescript-offset.js");

const FOT = path.resolve(__dirname, "../../tool-handlers/shell-exec-engine-family.js"); // [AME C592] engine moved; guard follows

// Real file from ~/YOY/GraceRoy/workspace/missions/m-mvrz9khm/gsc_overview_nav_0505.sh
const GRACE_SH = [
  "#!/bin/bash",
  "# Attempt 5: navigate to Page indexing OVERVIEW + probe reason table (AppleScript strings = double quotes only)",
  "osascript <<'APPLESCRIPT'",
  'tell application "Google Chrome"',
  '  set URL of front window\'s active tab to "https://search.google.com/search-console/index?resource_id=sc-domain%3Apuremarble.com.au"',
  '  return "navigating"',
  "end tell",
  "APPLESCRIPT",
  "sleep 25",
  "osascript <<'APPLESCRIPT'",
  'tell application "Google Chrome"',
  "  set st to execute front window's active tab javascript \"document.readyState + ' | ' + document.title + ' | bodyLen:' + document.body.innerText.length\"",
  '  set r to execute front window\'s active tab javascript "(function(){ var t=document.body.innerText; return t; })()"',
  '  return st & " >>> " & r',
  "end tell",
  "APPLESCRIPT",
].join("\n");

// Real file from the same mission (p7_cni_nav_0727.applescript) — the recorded
// failure was `/…/p7_cni_nav_0727.applescript:180:182: script error: … “st”`.
const P7 = [
  'tell application "Google Chrome"',
  '\tset URL of front window\'s active tab to "https://search.google.com/search-console/index?resource_id=sc-domain%3Apuremarble.com.au"',
  "\tdelay 28",
  "\tset st to execute front window's active tab javascript \"location.href + ' || ' + document.readyState + ' || ' + document.title\"",
  '\tset r to execute front window\'s active tab javascript "document.body.innerText.substring(0, 2600)"',
  '\treturn st & " >>> " & r',
  "end tell",
].join("\n");

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "p3-60-"));
}

// One owner for what every macOS-only case copy-pasted: the win32 skip.
// TODO(windows-variant): macOS-only feature (osascript/screencapture/applescript) — skip on win32
const macOnly = (name, fn) => test.skipIf(process.platform === "win32")(name, fn);

// osascript prints "<range>: <tail>", file-prefixed when the script came from one.
// Hand-built at 5 sites before this, with the message core re-spelled 4x — a drifted
// copy could pair a stale offset with a fresh tail and stay green.
const EXPECTED_ST = "Expected expression but found “st”. (-2741)";
const ST_ERR = `syntax error: ${EXPECTED_ST}`;
const ST_SCRIPT_ERR = `script error: ${EXPECTED_ST}`;
const IDENT_ERR = "syntax error: Expected end of line but found identifier. (-2741)";
function errAt(start, end, tail = ST_ERR, file = "") {
  return `${file ? `${file}:` : ""}${start}:${end}: ${tail}`;
}
// The stopped-on token is always backticked; 3 copies collapsed to one owner.
const NAMED_ST = /`st`/;
function locateIn(cmd, body, needle, span = 2, tail = ST_ERR) {
  const i = body.indexOf(needle);
  return locateAppleScriptFault(cmd, errAt(i, i + span, tail));
}
// Both real-case tests hand-built this scaffold (temp dir + named file + bytes).
function writeFixture(name, content) {
  const dir = tmpdir();
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return { dir, file };
}

describe("P3-60 AppleScript offset → line mapping", () => {
  test("the offset semantics match osascript (0-based, exclusive end)", () => {
    expect(parseOffset(errAt(39, 41))).toEqual({
      start: 39,
      end: 41,
      file: null,
    });
    // `set st to 1` really compiles to 4:6 on this box
    const src = "set st to 1";
    expect(src.slice(4, 6)).toBe("st");
    expect(isReserved("st")).toBe(true);
    expect(isReserved("stx")).toBe(false);
  });

  macOnly("GraceRoy's .sh wrapper: offset 39:41 → line 12 of the file, token `st` (real case)", () => {
    const { dir, file: f } = writeFixture("gsc_overview_nav_0505.sh", GRACE_SH);
    const where = locateAppleScriptFault(`chmod +x ${f} && ${f}`, errAt(39, 41), dir);
    expect(where).toBeTruthy();
    // the line a human can actually edit
    expect(where).toMatch(/line 12 of gsc_overview_nav_0505\.sh/);
    // and it must not pretend the offset was a line number
    expect(where).toMatch(/characters from the first character of the AppleScript source/);
    expect(where).toMatch(NAMED_ST);
    expect(where).toMatch(/keyword/);
    // the two-heredoc trap: it must land in the SECOND body, not the first
    expect(where).toMatch(/starts at line 11/);
    expect(where).toMatch(/set st to execute front window's active tab javascript/);
  });

  macOnly("a .applescript file named on the command line maps 180:182 → line 4 (real case)", () => {
    const { dir, file: f } = writeFixture("p7_cni_nav_0727.applescript", P7);
    // precondition: the recorded offset must still point at the reserved word
    expect(P7.indexOf("st to execute")).toBe(180);
    const where = locateAppleScriptFault(`osascript "${f}"`, errAt(180, 182, ST_SCRIPT_ERR, f), dir);
    expect(where).toMatch(/line 4 of p7_cni_nav_0727\.applescript/);
    expect(where).toMatch(/Chars 180–182 are `st`/);
    expect(where).toMatch(/rename that ONE token/);
  });

  test("inline heredoc: offset counts from the body, not from the shell line", () => {
    const body = 'tell application "System Events"\n\tset st to value of attribute "X" of m\nend tell';
    const where = locateIn(`osascript <<'EOF' 2>&1\n${body}\nEOF`, body, "st to value");
    expect(where).toMatch(/line 2 of the heredoc body/);
    expect(where).toMatch(/starts at line 2 of the command/);
    expect(where).toMatch(NAMED_ST);
  });

  test("osascript -e payload is located too", () => {
    const body = 'tell application "Google Chrome"\n  set st to 1\nend tell';
    const where = locateIn(`osascript -e '${body}' 2>&1`, body, "st to 1");
    expect(where).toMatch(/line 2 of the AppleScript text you passed/);
    expect(where).toMatch(NAMED_ST);
  });

  test("non-keyword token is reported without the rename advice", () => {
    const body = 'tell application "Google Chrome"\n  set mymark to 1\nend tell';
    const where = locateIn(`osascript -e '${body}'`, body, "mymark", 6, IDENT_ERR);
    expect(where).toMatch(/the token the compiler stopped on/);
    expect(where).not.toMatch(/keyword/);
  });

  test("no guessing: unrelated commands, missing sources and stale offsets all return null", () => {
    // no AppleScript source anywhere in the command
    expect(
      locateAppleScriptFault("ls -la /nope", errAt(39, 41, "syntax error: Expected expression (-2741)")),
    ).toBeNull();
    // error without a character range
    expect(locateAppleScriptFault("osascript -e 'x'", "osascript: execution error (-2741)")).toBeNull();
    // recorded offsets longer than the source we could find (script edited since)
    expect(
      locateAppleScriptFault("osascript /tmp/missing-file-xyz.applescript", errAt(900, 902, "script error: (-2741)")),
    ).toBeNull();
    // no AppleScript error at all → other hints keep their own lane
    expect(locateAppleScriptFault("curl x | python3 -c 'x'", "JSONDecodeError: Expecting value: line 1")).toBeNull();
  });

  test("shell_exec wiring: the mapped line is appended to the hint", () => {
    const src = fs.readFileSync(FOT, "utf8");
    expect(src).toMatch(/require\("\.\.\/runtime\/applescript-offset"\)/);
    expect(src).toMatch(/locateAppleScriptFault\(command, _realErr \|\| _outData, process\.cwd\(\)\)/);
    expect(src).toMatch(/\[_hint, _where\]\.filter\(Boolean\)\.join\("\\n"\)/);
  });
});
