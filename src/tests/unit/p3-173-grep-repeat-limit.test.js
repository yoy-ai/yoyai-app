/**
 * P3-173 — `grep`/`sed`: "maximum repetition exceeds 255".
 *
 * Evidence: 6 rows in the 1,200-row fleet sample (2026-10-27T14:30Z..
 * 2026-11-01T20:04Z), 2 agents (Fay 4, GraceRoy 2). Every row got only the
 * P3-79 catch-all. Fay re-typed the identical 300-bound `sed` truncation
 * 46 minutes apart (18:50:48Z → 19:36:22Z) — the repeat this hint prevents.
 *
 * Measured on this host (Darwin, `grep (BSD grep, GNU compatible) 2.6.0-FreeBSD`):
 *   grep -o '.\{300\}'  → rc 2  maximum repetition exceeds 255
 *   grep -Eo '.{300}'   → rc 2  same message (-E does NOT lift the cap)
 *   grep -Eo '.{255}'   → ok
 *   sed with a 256-bound truncation → RE error: maximum repetition exceeds 255
 *   perl -ne 'print "$1\n" if /(.{300})/' → ok
 *   cut -c1-300 → ok
 *
 * Contract under test:
 *  1. grep's own complaint produces the ceiling + working fixes;
 *  2. sed's variant of the same complaint is covered, and the truncation idiom
 *     is routed to `cut`;
 *  3. the illegal bound is named from the command, and `-E` is ruled out;
 *  4. `;` / `&&` shape claims are withdrawn (the command DID run);
 *  5. unrelated grep/sed failures stay silent (no-match exit 1, missing file,
 *     bad option) and Windows keeps the PowerShell branch.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const MOD = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight", "grep-repeat.js");
const { _grepRepeatLimitHint } = require(MOD);
const { fail, hints } = require("../helpers/shell-preflight-fail.js");

const SEMI_CLAIM = /`;` multi-statement lines are unreliable/;
const CHAIN_CLAIM = /in a `&&` chain, ANY failing step/;
const CATCH_ALL = /this command DID run and the stderr above names what failed/;
const CEILING = /caps every repeat count at 255/;
/** Single owners for the three mechanisms the guards below had hand-copied. */
const EXIT1_TAIL = "Exit code 1 with no stderr.";
const expectBoundNamed = (h, n, m) =>
  assert.ok(h.includes("The illegal bound is " + n + " in `\\{" + n + "\\}`"), m || "must name the illegal bound");
const expectNoCeiling = (h) =>
  assert.strictEqual(h.filter((x) => CEILING.test(x)).length, 0, "ceiling hint must not fire here");

const GREP_TAIL = "grep: maximum repetition exceeds 255\nExit code 2 with no stderr.";

/** Fay 2026-11-01T19:49:24Z, decoded verbatim. */
const FAY_GREP =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3/site && sed -n '186,196p' assets/design-v3.css; echo \"=== 338-352 ===\"; sed -n '338,352p' assets/design-v3.css; echo \"=== 478,495 ===\"; sed -n '478,495p' assets/design-v3.css; echo \"=== HEADER MARKUP ===\"; grep -o '<header class=\"nav3\">.\\{0,700\\}' index.html";

/** Fay 2026-11-01T18:50:48Z — the sed row that was re-sent 46 min later. */
const FAY_SED =
  "sed -n '/## 5. WORK QUEUE/,$p' /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3/MISSION-WEBSITE-FINAL.md | grep -n \"^- \\\\[\" | sed 's/\\(.\\{300\\}\\).*/\\1…/'";
const SED_TAIL = 'sed: 1: "s/\\(.\\{300\\}\\).*/\\1…/\n": RE error: maximum repetition exceeds 255\n' + EXIT1_TAIL;

/** GraceRoy 2026-11-01T17:17:49Z, decoded verbatim. */
const GRACE_GREP = "cd /tmp && grep -o '.\\{300\\}litecoki\\.ivd\\.net\\.au.\\{300\\}' hosp_home.html";

describe("P3-173 — BSD grep/sed repetition ceiling", () => {
  test("G1: the Fay grep row gets the ceiling + real fixes, not the catch-all", () => {
    const h = hints(FAY_GREP, GREP_TAIL);
    assert.strictEqual(h.length, 1, "expected exactly one hint, got: " + JSON.stringify(h));
    const [mine] = h;
    assert.match(mine, CEILING);
    assert.match(mine, /The illegal bound is 700 in `\\\{0,700\\\}`/, "must name the offending quantifier");
    assert.match(mine, /does NOT lift it/, "must rule out -E");
    assert.match(mine, /perl -ne/, "must offer the measured perl fix");
    assert.match(mine, /rg -o/, "must offer ripgrep where installed");
    assert.match(mine, /did NOT|NOTHING|says NOTHING about the file/, "must not let empty output imply an empty file");
    assert.match(mine, /the command DID run/);
    assert.match(mine, /Do not re-send the same pattern unchanged/);
    assert.doesNotMatch(mine, SEMI_CLAIM, "`;` shape claim must stand down");
    assert.doesNotMatch(mine, CHAIN_CLAIM, "`&&` shape claim must stand down");
    assert.doesNotMatch(mine, CATCH_ALL, "the useless catch-all must be replaced, not appended");
  });

  test("G2: the repeated sed row is covered by sed's own variant of the message", () => {
    const h = _grepRepeatLimitHint(FAY_SED, SED_TAIL);
    assert.ok(h, "sed's RE error must fire the same hint");
    expectBoundNamed(h, 300);
    assert.match(h, /cut -c1-255/, "the truncation idiom must route to cut");
    assert.match(h, /`sed 's\//, "must quote the sed truncation idiom it is replacing");
    // The exact retry that happened at 19:36Z carries no new information.
    const h36 = _grepRepeatLimitHint(FAY_SED.replace("…", "..."), SED_TAIL);
    assert.match(h36, /The illegal bound is 300/);
  });

  test("G3: two illegal bounds in one pattern — the larger one is named", () => {
    const h = _grepRepeatLimitHint(GRACE_GREP, GREP_TAIL);
    expectBoundNamed(h, 300, "BRE spelling must be recovered from the command");
  });

  test("G4: an open-ended range `{400,}` counts its lower bound", () => {
    const h = _grepRepeatLimitHint("grep -o '.\\{400,\\}' f.txt", GREP_TAIL);
    assert.match(h, /The illegal bound is 400/);
  });

  test("G5: a legal pattern under the same complaint still names no bound", () => {
    // Command text lost/truncated: the complaint is still enough to teach the rule.
    const h = _grepRepeatLimitHint("grep -o …[truncated]", GREP_TAIL);
    assert.ok(h, "complaint alone must fire");
    assert.doesNotMatch(h, /The illegal bound is \d+/, "must not invent a bound it cannot see");
    assert.match(h, /repeat count above 255/);
  });

  test("G6: a plain no-match grep (exit 1) produces no grep-repeat hint", () => {
    assert.strictEqual(_grepRepeatLimitHint("grep -n foo bar.txt", EXIT1_TAIL), null);
  });

  test("G7: a missing-file grep produces no grep-repeat hint", () => {
    const cmd = "grep -o '.\\{300\\}' nope.html";
    assert.strictEqual(
      _grepRepeatLimitHint(cmd, "grep: nope.html: No such file or directory\nExit code 2 with no stderr."),
      null,
    );
  });

  test("G8: shellPreflightHints leaves an unrelated grep failure to the existing families", () => {
    expectNoCeiling(hints("grep -rn TODO src/", EXIT1_TAIL));
  });

  test("G9: Windows keeps the PowerShell branch (no BSD ceiling advice there)", () => {
    expectNoCeiling(hints(FAY_GREP, GREP_TAIL, { platform: "win32" }));
  });

  test("G10: the facade wiring is present (module cannot be dropped silently)", () => {
    const src = require("node:fs").readFileSync(SRC, "utf8");
    assert.match(src, /shell-preflight\/grep-repeat/);
    assert.match(src, /_grepRepeatLimitHint\(cmd, out\)/);
    assert.match(src, /!grepRepeat &&/, "shape claims must consult the named failure");
  });
});
