"use strict";

/**
 * P3-149 — `Exit code 1 with no stderr` where the failing step is a read-only
 * EXISTENCE PROBE the caller silenced on purpose.
 *
 * P3-86 ("drop THAT ONE token and re-run — the cause is in the message you
 * deleted") is correct for a real command's error and useless for a probe: the
 * deleted line is `No such file or directory`, which the empty output already
 * proves. Fleet evidence (local failure logs, 14 h window
 * 2026-10-31T09:31Z..23:31Z, Brian + DavidParker): 23 rows match the shape, 20
 * of them carry the P3-86 re-run order, and in every one of those the
 * suppressor sat on a probe.
 *
 * Contract (one-way, additive — same rule as P3-79/P3-124/P3-143):
 *  1. every `2>/dev/null` on the line is a read-only probe → say "it is not
 *     there, act on the absence", never ask for a re-run;
 *  2. one silenced non-probe (`python3 x.py 2>/dev/null`) → return null, P3-86
 *     keeps the failure;
 *  3. `for … do [ -f … ] && … ; done` → the loop guard's own status, no `;` or
 *     `&&` shape claim;
 *  4. stderr relocated into a real file is P3-124's case, timeouts are nobody's;
 *  5. nothing fires without the wrapper's own `with no stderr` phrasing.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const MOD = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight", "existence-probe.js");
const { shellPreflightHints, attachShellHints } = require(SRC);
const { fail, hints } = require("../helpers/shell-preflight-fail.js");

const MAC = { platform: "darwin" };
const PROBE_CLAIM = /sits on a READ-ONLY probe/;
const GUARD_CLAIM = /ended on its own `\[ -f … \]` guard/;
// [P3-202 2026-11-02] P3-86 now speaks in two registers: the singular "drop THAT
// ONE token" when the command silences ONE step, and the counted "no single
// token to drop" when it silences several. Both mean the same thing to this
// file's assertions — the self-silence guard owns the row — so ownership is
// matched on either phrasing (N2's fixture happens to silence two steps).
const RERUN_ORDER = /drop THAT ONE token|no single token to drop/;
const SEMI_CLAIM = /`;` multi-statement lines are unreliable/;
const CHAIN_CLAIM = /in a `&&` chain, ANY failing step/;

/** Build the failure text the shell wrapper produces for a command. */

// ── verbatim fleet rows (args.command from failure-log.jsonl) ─────────────
const BRIAN_LEDGER =
  'ls -la ~/YOY/Brian/workspace/missions/m-mvvw90pj/; echo "===LEDGER==="; cat ~/YOY/Brian/workspace/missions/m-mvvw90pj/ledger.json 2>/dev/null | head -80; echo "===JOURNAL-TAIL==="; tail -40 ~/YOY/Brian/workspace/missions/m-mvvw90pj/journal.md 2>/dev/null';
const BRIAN_LEDGER_OUT = [
  "Exit code 1 with no stderr. Last output:",
  "total 24",
  "-rw-r--r--   1 andyliteco.com.au  staff  1862 Oct 31 19:26 journal.jsonl",
  "-rw-r--r--   1 andyliteco.com.au  staff  5506 Oct 31 15:21 mission.json",
  "===LEDGER===",
  "===JOURNAL-TAIL===",
].join("\n");

const DAVID_W291 =
  "ls ~/YOY/deploy-main/scripts/w291-phone-qa.js 2>/dev/null && head -30 ~/YOY/deploy-main/scripts/w291-phone-qa.js";

const BRIAN_MISSION_LOOP =
  'for f in ~/YOY/logs/charles*.log ~/YOY/charles*.log; do [ -f "$f" ] && echo "=== $f ===" && tail -30 "$f"; done';

const DAVID_PLAN =
  'ls -lt /Users/andyliteco.com.au/YOY/workspace/missions/m-chatlink-rnd-20261024/ | head -15; echo "====="; head -80 /Users/andyliteco.com.au/YOY/workspace/missions/m-chatlink-rnd-20261024/PLAN.md 2>/dev/null';

const DAVID_FETCH_HEAD =
  'cd /Users/andyliteco.com.au/YOY/deploy-main && echo "== local main =="; git rev-parse --short main 2>/dev/null; echo "== origin/main =="; git rev-parse --short origin/main 2>/dev/null || echo "no origin/main"; echo "== last fetch =="; ls -la .git/FETCH_HEAD 2>/dev/null';

describe("P3-149 — a silenced probe's exit code is its answer", () => {
  test("G1: canonical Brian row names the probe, drops the re-run order and the `;` claim", () => {
    const h = hints(BRIAN_LEDGER, BRIAN_LEDGER_OUT);
    const mine = h.find((x) => PROBE_CLAIM.test(x));
    assert.ok(mine, "expected the probe hint, got: " + JSON.stringify(h));
    assert.match(mine, /journal\.md/, "must name the probe's target");
    assert.match(mine, /No such file or directory/);
    assert.match(mine, /Do NOT re-run it/);
    assert.ok(!RERUN_ORDER.test(h.join("\n")), "P3-86 must stand down: " + JSON.stringify(h));
    assert.ok(!SEMI_CLAIM.test(h.join("\n")), "no `;` shape claim on a probe failure");
  });

  test("G2: `ls <missing> 2>/dev/null && head …` names the absent script", () => {
    const h = hints(DAVID_W291, "Exit code 1 with no stderr. No output.");
    const mine = h.find((x) => PROBE_CLAIM.test(x));
    assert.ok(mine, JSON.stringify(h));
    assert.match(mine, /w291-phone-qa\.js/);
    assert.ok(!RERUN_ORDER.test(h.join("\n")), JSON.stringify(h));
  });

  test("G3: the loop guard is the exit code — no `;`/`&&` accusations", () => {
    const h = hints(BRIAN_MISSION_LOOP, "Exit code 1 with no stderr. No output.");
    const mine = h.find((x) => GUARD_CLAIM.test(x));
    assert.ok(mine, "expected the guard hint, got: " + JSON.stringify(h));
    assert.match(mine, /glob matched no files/);
    assert.ok(!SEMI_CLAIM.test(h.join("\n")), JSON.stringify(h));
    assert.ok(!CHAIN_CLAIM.test(h.join("\n")), JSON.stringify(h));
  });

  test("G4: PLAN.md row reports absence instead of a second read", () => {
    const h = hints(DAVID_PLAN, "Exit code 1 with no stderr. Last output:\ntotal 0\ndrwxr-xr-x  4 … evidence\n=====");
    const mine = h.find((x) => PROBE_CLAIM.test(x));
    assert.ok(mine, JSON.stringify(h));
    assert.match(mine, /PLAN\.md/);
  });

  test("G5: a git read probe says 'unknown revision', not 'No such file'", () => {
    const h = hints(DAVID_FETCH_HEAD, "Exit code 1 with no stderr. Last output:\na2fd6890d\n== last fetch ==");
    const mine = h.find((x) => PROBE_CLAIM.test(x));
    assert.ok(mine, JSON.stringify(h));
    assert.match(mine, /FETCH_HEAD/, "the last silenced probe owns the code");
  });

  test("G7: several silenced probes → no single-owner claim (the 17:26:19Z row)", () => {
    // `git reflog 2>/dev/null` is a silenced probe that NEVER RAN (the chain
    // stopped at `ls supabase/functions/trial-relay/ 2>/dev/null`); naming it as
    // the owner was false, so the hint must name the set, not one scapegoat.
    const cmd =
      'cd /Users/andyliteco.com.au/YOY/deploy-main && echo "BRANCH: $(git branch --show-current)" && git status -sb | head -8 && echo "---FUNCTIONS DIR---" && ls supabase/functions/ 2>/dev/null && ls supabase/functions/trial-relay/ 2>/dev/null && echo "---RECENT REFLOG---" && git reflog -8 --date=iso 2>/dev/null';
    const h = hints(
      cmd,
      "Exit code 1 with no stderr. Last output:\nBRANCH:\n## HEAD (no branch)\n---FUNCTIONS DIR---\nstripe-webhook",
    );
    const mine = h.find((x) => PROBE_CLAIM.test(x));
    assert.ok(mine, JSON.stringify(h));
    assert.match(mine, /^every stderr suppressor/);
    assert.match(mine, /trial-relay/, "the absent directory must be listed");
    assert.match(mine, /\d+ probes were silenced here/, "must say the owner is ambiguous");
  });

  test("G6: appended, never replaces the wrapper text (attachShellHints path)", () => {
    const base = fail(DAVID_W291, "Exit code 1 with no stderr. No output.");
    const r = attachShellHints({ success: false, error: base }, DAVID_W291, MAC);
    assert.match(r.error, /Exit code 1 with no stderr/);
    assert.match(r.error, /sits on a READ-ONLY probe/);
  });
});

describe("P3-149 — negative controls (one-way: never out-shout a real cause)", () => {
  test("N1: a silenced REAL command keeps P3-86 (tesseract row)", () => {
    const cmd = "tesseract /tmp/house_full.png /tmp/ocr_full --psm 11 2>/dev/null && cat /tmp/ocr_full.txt";
    const h = hints(cmd, "Exit code 1 with no stderr. No output.");
    assert.ok(!h.some((x) => PROBE_CLAIM.test(x)), JSON.stringify(h));
    assert.ok(RERUN_ORDER.test(h.join("\n")), "P3-86 must still own it: " + JSON.stringify(h));
  });

  test("N2: ONE silenced non-probe withdraws the whole claim", () => {
    const cmd = "python3 audit.py 2>/dev/null; ls -la /tmp 2>/dev/null";
    const h = hints(cmd, "Exit code 1 with no stderr. No output.");
    assert.ok(!h.some((x) => PROBE_CLAIM.test(x)), JSON.stringify(h));
    assert.ok(RERUN_ORDER.test(h.join("\n")), JSON.stringify(h));
  });

  test("N3: stderr moved into a real file stays P3-124's case", () => {
    const cmd = "ls /nope 2>/dev/null; python3 x.py > /tmp/x.log 2>&1; ls -la /tmp 2>/dev/null";
    const h = hints(cmd, "Exit code 1 with no stderr. No output.");
    assert.ok(!h.some((x) => PROBE_CLAIM.test(x)), JSON.stringify(h));
  });

  test("N4: timeouts and pre-spawn blocks are not probe problems", () => {
    for (const tail of ["Command timed out after 120 seconds.", "BLOCKED pre-spawn: policy"]) {
      const h = hints("ls /nope 2>/dev/null", tail);
      assert.ok(!h.some((x) => PROBE_CLAIM.test(x)), tail);
    }
  });

  test("N5: a write dressed as `ls` is not a probe (`rm`, `-delete`, `-exec`, stdout write)", () => {
    for (const cmd of [
      "rm -f /tmp/x 2>/dev/null",
      "find /tmp -name '*.tmp' -delete 2>/dev/null",
      "find /tmp -name '*.tmp' -exec rm {} + 2>/dev/null",
      "ls -la /tmp > /tmp/listing.txt 2>/dev/null",
    ]) {
      const h = hints(cmd, "Exit code 1 with no stderr. No output.");
      assert.ok(!h.some((x) => PROBE_CLAIM.test(x)), cmd + " → " + JSON.stringify(h));
    }
  });

  test("N6: unsuppressed failures are untouched (P3-63 keeps its catch-all)", () => {
    const h = hints("ls /nope", "Exit code 1. Last output:\nls: /nope: No such file or directory");
    assert.ok(!h.some((x) => PROBE_CLAIM.test(x)), JSON.stringify(h));
  });

  test("N7: no failure text → nothing", () => {
    for (const cmd of [BRIAN_LEDGER, DAVID_W291, BRIAN_MISSION_LOOP]) {
      const h = shellPreflightHints(cmd, MAC, "").join("\n");
      assert.ok(!PROBE_CLAIM.test(h), cmd);
      assert.ok(!GUARD_CLAIM.test(h), cmd);
    }
  });

  test("N9: a probe inside a `for` body is not attributable (GraceRoy mission row)", () => {
    // The loop printed JSON and still exited 1 — so "the deleted line is No such
    // file" would have been a false claim. Loops defer to P3-63's plain reading.
    const cmd =
      'M=/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm; ls -la $M; echo "=== LEDGER ==="; for f in $M/*.json; do echo "--- $f ---"; head -100 "$f" 2>/dev/null; done';
    const h = hints(cmd, 'Exit code 1 with no stderr. Last output:\n"status": "pending",\n"attempts": 0,\n"counts": {');
    assert.ok(!h.some((x) => PROBE_CLAIM.test(x)), JSON.stringify(h));
    assert.ok(!h.some((x) => GUARD_CLAIM.test(x)), JSON.stringify(h));
    assert.ok(/DID run/.test(h.join("\n")), "P3-63 must keep the plain reading: " + JSON.stringify(h));
  });

  test("N8: `2>/dev/null` without the wrapper's `no stderr` phrase is silent", () => {
    const h = hints("ls /nope 2>/dev/null", "Exit code 1. Last output:");
    assert.ok(!h.some((x) => PROBE_CLAIM.test(x)), JSON.stringify(h));
  });
});

describe("P3-149 — statement scanner (unit)", () => {
  const { _statements, _asProbe, _guardLoop } = require(MOD);

  test("S1: splits top level only, keeps `$( … )` bodies separate", () => {
    const got = _statements('A=$(ls -t /x/*.json 2>/dev/null | head -1); [ -n "$A" ] && head -3 "$A"');
    const texts = got.map((s) => s.text);
    assert.deepStrictEqual(texts.slice(0, 3), [
      "A=$(ls -t /x/*.json 2>/dev/null | head -1)",
      '[ -n "$A" ]',
      'head -3 "$A"',
    ]);
    assert.ok(got[0].inner.length >= 1, "inner substitution must be scanned");
  });

  test("S2: quoted separators do not split", () => {
    const got = _statements('echo "a; b && c" ; ls /tmp');
    assert.deepStrictEqual(
      got.map((s) => s.text),
      ['echo "a; b && c"', "ls /tmp"],
    );
  });

  test("S3: probe target is the last real argument", () => {
    assert.deepStrictEqual(_asProbe("tail -40 /x/journal.md 2>/dev/null"), { verb: "tail", target: "/x/journal.md" });
    assert.deepStrictEqual(_asProbe("git rev-parse --short main 2>/dev/null"), {
      verb: "git rev-parse",
      target: "main",
    });
    assert.strictEqual(_asProbe("git commit -m 'x' 2>/dev/null"), null, "git write subcommands are not probes");
    assert.strictEqual(_asProbe("osascript -e 'x' 2>/dev/null"), null);
  });

  test("S4: guard loop only fires on an `[ -f … ]`-style test", () => {
    assert.ok(_guardLoop('for f in /a/*.log; do [ -f "$f" ] && tail -3 "$f"; done'));
    assert.strictEqual(_guardLoop('for d in /a/*/; do python3 -c "x"; done'), null);
  });
});
