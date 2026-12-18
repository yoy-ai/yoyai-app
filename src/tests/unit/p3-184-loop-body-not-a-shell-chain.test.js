/**
 * P3-184 — a `for … do … done` body is not a top-level shell chain.
 *
 * Fay 2026-11-02T00:26:42.379Z (verbatim args.command, local failure log):
 *
 *   for f in …/Fay/missions/*.json …/Fay/workspace/missions/*.json; do
 *     [ -f "$f" ] && echo "### $f" && python3 -c "…" 2>/dev/null; done;
 *   echo '=== dirs ===';
 *   ls -d …/Fay/*mission* …/Fay/workspace/*mission* 2>/dev/null
 *
 *   → `Exit code 1 with no stderr. Last output:\n=== dirs ===\n…/workspace/missions`
 *
 * The wrapper answered with TWO contradictory accusations:
 *  1. "the `&&` chain ran — its exit code is the FIRST step that returned
 *     non-zero, and every step before it succeeded (their output is above)":
 *     the only `&&`s on the line are inside the loop body, and a loop's status
 *     is the LAST command of the last iteration — here the trailing `ls -d`
 *     (one of its two globs matched nothing) owned exit 1.
 *  2. P3-86's "your OWN command threw it away — drop THAT ONE token and re-run
 *     the same command": the `2>/dev/null` that mattered belonged to `ls -d`,
 *     a read-only probe whose deleted line is `No such file or directory` —
 *     the partial output already showed which of the two paths exists.
 * Both readings buy another empty round-trip, which is the white turn.
 *
 * Two one-way fixes:
 *  • `_onlyAmpersandsInsideLoop()` withdraws the `&&` shape hint when no `&&`
 *    escapes a loop body (a false negative only keeps the old hint).
 *  • `_existenceProbeHint()` attributes the suppressed stream to the silenced
 *    statements OUTSIDE every loop; when every suppressor sits in a loop body
 *    it still returns null (P3-149 N9 — the loop's status is not attributable).
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { shellPreflightHints, attachShellHints } = require(SRC);

const MAC = { platform: "darwin" };
const PROBE_CLAIM = /sits on a READ-ONLY probe/;
const RERUN_ORDER = /drop THAT ONE token/;
const CHAIN_OWNER_CLAIM = /the `&&` chain ran — its exit code is the FIRST step/;
const CHAIN_HIDES_CLAIM = /in a `&&` chain, ANY failing step/;
const SEMI_CLAIM = /`;` multi-statement lines are unreliable/;
const RAN_PLAIN = /this command DID run — the exit code is simply the last command's own status/;

function hints(cmd, tail) {
  return shellPreflightHints(cmd, MAC, `${tail}\n[cmd] Command failed: ${cmd}`);
}

// ── verbatim fleet row ─────────────────────────────────────────────────────
const FAY_LOOP =
  "for f in /Users/macmini1/YOY/Fay/missions/*.json /Users/macmini1/YOY/Fay/workspace/missions/*.json; do [ -f \"$f\" ] && echo \"### $f\" && python3 -c \"import json,sys;d=json.load(open('$f'));print('status:',d.get('status'));print('cursor:',d.get('cursor'));u=d.get('units',[]);print('units:',len(u));[print(' -',x.get('id'),x.get('status')) for x in u[:40]]\" 2>/dev/null; done; echo '=== dirs ==='; ls -d /Users/macmini1/YOY/Fay/*mission* /Users/macmini1/YOY/Fay/workspace/*mission* 2>/dev/null";
const FAY_LOOP_OUT =
  "Exit code 1 with no stderr. Last output:\n=== dirs ===\n/Users/macmini1/YOY/Fay/workspace/missions";

describe("P3-184 — a loop body's `&&` chain does not own the exit code", () => {
  test("G1: the Fay row is read as the trailing `ls -d` probe, not as a chain", () => {
    const h = hints(FAY_LOOP, FAY_LOOP_OUT);
    const all = h.join("\n");
    assert.ok(!CHAIN_OWNER_CLAIM.test(all), "the loop's `&&`s do not own the code: " + all);
    assert.ok(!CHAIN_HIDES_CLAIM.test(all), all);
    assert.ok(!RERUN_ORDER.test(all), "P3-86 must stand down: " + all);
    const probe = h.find((x) => PROBE_CLAIM.test(x));
    assert.ok(probe, "expected the probe reading, got: " + all);
    assert.match(
      probe,
      /ls \/Users\/macmini1\/YOY\/Fay\/workspace\/\*mission\*/,
      "must name the probe that owned exit 1",
    );
    assert.match(probe, /No such file or directory/);
    assert.match(probe, /Do NOT re-run it/);
  });

  test("G2: subset phrasing — never claim to have surveyed the whole line", () => {
    const h = hints(FAY_LOOP, FAY_LOOP_OUT).join("\n");
    assert.ok(!/the only stderr suppressor on this line/.test(h), h);
    assert.match(h, /the stderr suppressor that owns this exit code sits on a READ-ONLY probe/);
  });

  test("G3: a suppressor-free loop body drops the chain claim, keeps the plain reading", () => {
    const cmd =
      'for d in ~/YOY/deploy-main ~/YOY/app; do [ -d "$d/.git" ] && echo "REPO: $d" && ls "$d" > /dev/null; done';
    const h = hints(cmd, "Exit code 1 with no stderr. Last output:\nREPO: /Users/x/YOY/app").join("\n");
    assert.ok(!CHAIN_OWNER_CLAIM.test(h), h);
    assert.ok(!CHAIN_HIDES_CLAIM.test(h), h);
  });

  test("G4: appended, never replaces the wrapper text (attachShellHints path)", () => {
    const base = `${FAY_LOOP_OUT}\n[cmd] Command failed: ${FAY_LOOP}`;
    const r = attachShellHints({ success: false, error: base }, FAY_LOOP, MAC);
    assert.match(r.error, /Exit code 1 with no stderr/);
    assert.match(r.error, /sits on a READ-ONLY probe/);
  });
});

describe("P3-184 — negative controls (withdraw only, never invent)", () => {
  test("N1: a top-level `&&` chain keeps the P3-63 owner claim", () => {
    const cmd =
      'cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 scripts/kb_render.py 2>&1 | grep -c "OK" && ls site/compliance/topic/ | head -5';
    const h = hints(cmd, "Exit code 2 with no stderr. Last output:\n333\nservice-counter-height").join("\n");
    assert.match(h, CHAIN_OWNER_CLAIM, "the non-loop chain must still be named: " + h);
  });

  test("N2: a `&&` chain inside a loop plus one outside keeps the claim", () => {
    const cmd = 'for f in x y; do echo "$f" && cat /tmp/nope 2>/dev/null; done && ls /tmp/a /tmp/b && echo ok';
    const h = hints(cmd, "Exit code 1 with no stderr. No output.").join("\n");
    assert.ok(CHAIN_OWNER_CLAIM.test(h) || CHAIN_HIDES_CLAIM.test(h), "an escaping `&&` keeps a chain reading: " + h);
  });

  test("N3: every suppressor inside a loop body stays unattributed (P3-149 N9)", () => {
    const cmd =
      'M=/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm; ls -la $M; echo "=== LEDGER ==="; for f in $M/*.json; do echo "--- $f ---"; head -100 "$f" 2>/dev/null; done';
    const h = hints(cmd, 'Exit code 1 with no stderr. Last output:\n"status": "pending",').join("\n");
    assert.ok(!PROBE_CLAIM.test(h), "no probe claim: " + h);
    assert.ok(!CHAIN_OWNER_CLAIM.test(h), h);
    assert.ok(RERUN_ORDER.test(h), "P3-86 keeps this one: " + h);
  });

  test("N4: a silenced REAL command outside the loop still wins (no probe claim)", () => {
    const cmd =
      'for f in /tmp/*.png; do [ -f "$f" ] && echo "$f"; done; tesseract /tmp/a.png /tmp/a 2>/dev/null; echo end';
    const h = hints(cmd, "Exit code 1 with no stderr. No output.").join("\n");
    assert.ok(!PROBE_CLAIM.test(h), h);
    assert.ok(RERUN_ORDER.test(h), h);
  });

  test("N5: no failure text → no P3-184 reading, legacy hints unchanged", () => {
    const h = shellPreflightHints(FAY_LOOP, MAC, "").join("\n");
    assert.ok(!PROBE_CLAIM.test(h), h);
    assert.ok(!CHAIN_OWNER_CLAIM.test(h), h);
    assert.ok(!RERUN_ORDER.test(h), h);
  });

  test("N6: a `while` body is a loop too", () => {
    const cmd = 'i=0; while [ $i -lt 2 ]; do i=$((i+1)) && echo "$i" && cat /tmp/nope.md; done';
    const h = hints(cmd, "Exit code 1 with no stderr. No output.").join("\n");
    assert.ok(!CHAIN_OWNER_CLAIM.test(h), h);
  });
});
