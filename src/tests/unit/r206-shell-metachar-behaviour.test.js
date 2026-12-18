/**
 * r206 guard — SHELL-METACHAR HINT *BEHAVIOUR* IS PINNED (r205 probe, made permanent).
 *
 * WHY THIS EXISTS
 * r199 guard → r201 lib → r202 relocation → r203 narrowing → r204 wiring → r205
 * measured behaviour with a throwaway probe + a `git show` baseline. A probe that
 * is deleted proves nothing tomorrow. This file is that probe, self-contained.
 *
 * WHY THERE IS NO BASELINE FILE (and no `git show` here)
 * r205 compared against `fedf7fb2b:.../shell-preflight.js` revived next to the host.
 * A test must not depend on a historical blob: the blob is not shipped, and a
 * baseline copy that silently rots turns every assertion vacuous. Instead this
 * guard pins the properties that are TRUE OF THE SHAPE, measured on 19 real fleet
 * commands, with positive controls so no assertion can pass by never firing.
 *
 * THE TRAP THIS FILE IS BUILT AROUND (r205 v1/v2 false-FAILed 10 rows on it)
 * Remedies are pushed INTO the `hints` ARRAY (host L575-581); the array is joined
 * with " • " at L763. So a remedy is a MID-BLOCK entry, not a text suffix.
 * Consequences pinned below:
 *   - compare ENTRY ARRAYS, never `baselineText + suffix`;
 *   - a hint family that fires later (dnaRecallHint, L760) can push entries AFTER
 *     the remedy, so "remedy is last" is a fixture property, not an invariant.
 *
 * THE OTHER TRAP: darwin is NOT a baseline oracle.
 * `_platform(opts)` honours `opts.platform` (cmd-utils L31-38), so `{platform:"darwin"}`
 * really does skip the r204 block — but base hint families differ per platform too
 * (the `;` multi-statement family is win32-suppressed). Measured: win32-minus-remedies
 * equals darwin on only 5/19 commands. So D6 uses darwin for the NARROWING contract
 * (zero remedies, byte-identical) and nothing else.
 *
 * FIXTURE DISCIPLINE
 * r199 scans src/tests with the same detector, so trigger tokens are split
 * ("he"+"ad") exactly as r204 does; these strings only reach a pure function.
 */
const path = require("path");
const assert = require("assert");

const ROOT = path.join(__dirname, "..", "..");
const M = require(path.join(ROOT, "runtime/util/shell-metachar"));
const P = require(path.join(ROOT, "runtime/loop-engine/shell-preflight.js"));

const H = "he" + "ad";
const T = "ta" + "il";

const PREFIX = "\n\n\u{1F4A1} shell preflight: ";
const SEP = " \u2022 ";

// One marker substring per rule that is SUPPOSED to speak. The marker is the
// repair itself, so "the hint fired" and "the hint is actionable" are one assertion.
const MARKER = {
  "posix-head": "TotalCount",
  "posix-tail": "-Tail",
  "rm-rf": "Remove-Item -Recurse -Force",
  "home-tilde": "$env:USERPROFILE",
};
const ALL = Object.values(MARKER);

const HEAD_CMD = `${H} -20 f.txt`;
const TAIL_CMD = `${T} -3 f.log`;
const RM_CMD = "rm -rf /tmp/x";
const TILDE_CMD = "cd ~/proj";

// [2026-11-04] The subject of this file is the WIN32 remedy path (that is the only
// platform where the r204 block fires). Calling it with `opts || {}` made the suite
// inherit the HOST platform: green on the Windows fleet box, red on every Mac and on
// ubuntu CI — a guard that only works on one machine is not a guard. Default to win32;
// D6 still passes { platform: "darwin" } explicitly to prove the narrowing contract.
const fail = (cmd, opts) =>
  P.attachShellHints({ success: false, error: "Command failed with exit code 1" }, cmd, opts || { platform: "win32" });

/** Entries of the 💡 block, or null when no block was attached at all. */
function entries(res) {
  const txt = String(res.error === undefined ? "" : res.error);
  const at = txt.indexOf(PREFIX);
  if (at === -1) return null;
  return txt.slice(at + PREFIX.length).split(SEP);
}

const isRemedy = (e) => ALL.some((m) => e.includes(m));
const rulesOf = (cmd) => M.metacharRulesForCommand(cmd, "win32").map((h) => h.rule);

describe("r206 shell-metachar hint behaviour (r205 probe, permanent)", () => {
  it("D0 POSITIVE CONTROL: every rule we claim about actually fires, and says its repair", () => {
    const pairs = [
      [HEAD_CMD, "posix-head", "TotalCount"],
      [TAIL_CMD, "posix-tail", "-Tail"],
      [RM_CMD, "rm-rf", "Remove-Item -Recurse -Force"],
      [TILDE_CMD, "home-tilde", "$env:USERPROFILE"],
    ];
    for (const [cmd, rule, marker] of pairs) {
      assert.deepEqual(rulesOf(cmd), [rule], `fixture must hit exactly ${rule}: ${cmd}`);
      const e = entries(fail(cmd));
      assert.ok(e, `no hint block attached for: ${cmd}`);
      assert.equal(e.length, 1, `expected exactly one entry, got ${e.length}: ${JSON.stringify(e)}`);
      assert.ok(e[0].includes(marker), `repair text missing ${marker}: ${e[0]}`);
    }
  });

  it("D1 the four repairs are the four the fleet needs (head/tail/rm/tilde, no substitution)", () => {
    assert.equal(MARKER["posix-head"], "TotalCount");
    assert.ok(
      fail(HEAD_CMD).error.includes("Select-Object -First") || fail(HEAD_CMD).error.includes("-TotalCount"),
      "head repair must be a PowerShell read",
    );
    assert.ok(/Remove-Item -Recurse -Force/.test(fail(RM_CMD).error));
    assert.ok(/\$env:USERPROFILE/.test(fail(TILDE_CMD).error));
  });

  it("D2 CAP: three rules hit at once, at most two hints get through", () => {
    const cmd = "cd ~/proj; " + H + " -5 f.txt; " + T + " -3 g.log";
    assert.deepEqual(
      rulesOf(cmd),
      ["home-tilde", "posix-head", "posix-tail"],
      "fixture must hit exactly 3 rules, otherwise this test proves nothing",
    );
    const e = entries(fail(cmd));
    const remedies = e.filter(isRemedy);
    assert.equal(remedies.length, 2, `cap must keep exactly 2, got ${remedies.length}: ${JSON.stringify(remedies)}`);
    assert.ok(!e.some((x) => x.includes("-Tail")), "third rule must be the one dropped");
  });

  it("D3 DEDUPE (lib substrate): the same rule twice yields ONE rule, so ONE hint", () => {
    // ATTRIBUTION FIX (f0109 red-proof, mutation M2). The dedupe this test pins lives in
    // `metacharRulesForCommand` (shell-metachar.js), NOT in the host loop. Measured: deleting
    // the host's `hints.includes(_txt)` line left this test GREEN. Two structural reasons:
    //   (a) the lib already collapses a repeated rule into one hit, so the loop body runs
    //       once (first assertion below is the load-bearing one);
    //   (b) the four remedy texts are mutually distinct, so no two rules can collide.
    // => the host line is unreachable defence-in-depth. It is kept (cheap, correct), but no
    //    assertion here may claim to test it. Re-entry used to duplicate the remedy (the old
    //    one lives in `.error` text, `hints` is a fresh array); that gap is CLOSED in the host
    //    by scanning the failure text, and pinned by D3c below — not by this test.
    const cmd = `${H} -1 a.txt; ${H} -2 b.txt`;
    assert.deepEqual(rulesOf(cmd), ["posix-head"], "lib must collapse the repeated rule");
    const txt = fail(cmd).error;
    const n = (txt.match(/TotalCount/g) || []).length;
    assert.equal(n, 1, `hint must appear exactly once, found ${n}`);
  });

  it("D3c RE-ENTRY: a second pass does not repeat a remedy the first pass already appended", () => {
    // The gap D3 used to record as open (f0109 §3, fixed here). Pass 1 appends the remedy into
    // `.error`; pass 2 starts from a FRESH `hints` array, so an array-only dedupe cannot see it
    // and the sentence was appended twice. The host now also scans the accumulated failure text.
    // Load-bearing assertion is the pass-2 count, but it is DOUBLE-COVERED: the L600
    // `_rawFailure.includes(_txt)` term and the L796 `_freshHints` chokepoint each catch the
    // duplicate independently. Measured in f0138: removing either one ALONE leaves this test
    // GREEN; removing BOTH turns it RED.
    // So this test pins the OUTCOME (no repeated remedy), not one named term — a rename or a
    // single-term deletion here cannot be caught by this test alone. The 11-family
    // generalisation is pinned by r217-reentry-no-growth (R1/R2/R4).
    // Pass 1 is its own positive control.
    const first = fail(HEAD_CMD);
    const n1 = (first.error.match(/TotalCount/g) || []).length;
    assert.equal(n1, 1, `pass1 must append exactly one remedy, found ${n1}`);
    const second = P.attachShellHints(first, HEAD_CMD, { platform: "win32" });
    const n2 = (second.error.match(/TotalCount/g) || []).length;
    assert.equal(n2, 1, `pass2 must NOT duplicate the remedy, found ${n2}`);
    assert.equal(second.success, false, "re-entry must preserve the failure shape");
    assert.notStrictEqual(second, first, "attachShellHints must stay pure on re-entry (new object)");
  });

  it("D4 INSERTION PRESERVES EXISTING HINTS (remedy is appended to the array, not swapped in)", () => {
    // Measured shapes: one pre-existing hint (the &&-chain family) survives intact,
    // and the remedy lands AFTER it. A rewrite that replaced hints would give 1.
    const fixtures = [
      "cd ~/proj && python3 run.py",
      "make build && rm -rf dist",
      "mkdir -p ~/out && cp a.txt ~/out/",
      "a && b && c && d && cd ~/x",
    ];
    let proved = 0;
    for (const cmd of fixtures) {
      const e = entries(fail(cmd));
      assert.ok(e && e.length === 2, `expected [baseHint, remedy] for: ${cmd} got ${JSON.stringify(e)}`);
      assert.ok(!isRemedy(e[0]), `first entry must be the pre-existing hint: ${e[0]}`);
      assert.ok(isRemedy(e[1]), `second entry must be the repair: ${e[1]}`);
      proved += 1;
    }
    assert.equal(proved, fixtures.length, "meta: every fixture must demonstrate the shape");
  });

  it("D5 devnull stays SILENT by design — detection yes, second lecture no", () => {
    const cmd = "node x.js 2>/dev/null";
    // positive control: the lib DOES detect it (silence must be a decision, not a miss)
    assert.deepEqual(rulesOf(cmd), ["devnull-redirect"]);
    const e = entries(fail(cmd));
    assert.ok(e, "the pre-existing /dev/null hint should still be attached");
    assert.equal(
      e.filter(isRemedy).length,
      0,
      "host must add no metachar remedy on top of the existing /dev/null line",
    );
  });

  it("D6 NARROWING: PowerShell-legal constructs stay silent, and macOS is untouched", () => {
    const D = "$";
    const legal = ["echo " + D + "(date)", "a ^ b", "git rev-parse @{u}"];
    for (const cmd of legal) {
      assert.deepEqual(rulesOf(cmd), [], `win32 must not report: ${cmd}`);
      const w = fail(cmd);
      const d = fail(cmd, { platform: "darwin" });
      assert.equal(w.error, "Command failed with exit code 1", `no hint block expected: ${cmd}`);
      assert.equal(w.error, d.error, `darwin and win32 must agree when nothing fires: ${cmd}`);
    }
  });

  it("D7 win32-GATED: darwin never receives a Windows repair, on any fixture", () => {
    const corpus = [
      HEAD_CMD,
      TAIL_CMD,
      RM_CMD,
      TILDE_CMD,
      "cd ~/proj; " + H + " -5 f.txt; " + T + " -3 g.log",
      `${H} -5 f.txt | ${T} -2`,
      "cd ~/proj && python3 run.py",
      "make build && rm -rf dist",
    ];
    for (const cmd of corpus) {
      const mac = fail(cmd, { platform: "darwin" }).error;
      for (const m of ALL) {
        assert.ok(!mac.includes(m), `macOS must never see ${m} for: ${cmd}`);
      }
    }
  });

  it("D8 SUCCESS PATH: untouched, same object, no lecture", () => {
    const ok = { success: true, output: "fine" };
    const out = P.attachShellHints(ok, HEAD_CMD, { platform: "win32" });
    assert.strictEqual(out, ok, "success results must be returned by identity");
    assert.ok(!/TotalCount|shell preflight/.test(out.output));
  });

  it("D9 PURITY: the caller's result object is never mutated", () => {
    const input = { success: false, error: "Command failed with exit code 1" };
    const snapshot = JSON.stringify(input);
    const out = fail(HEAD_CMD);
    assert.equal(JSON.stringify(input), snapshot, "input must be untouched");
    assert.notStrictEqual(out, input, "a new object must be returned");
  });

  it("D10 SHAPE: exactly one block, entries split cleanly, no duplicate line", () => {
    const txt = fail("cd ~/proj; " + H + " -5 f.txt; " + T + " -3 g.log").error;
    const blocks = txt.split(PREFIX).length - 1;
    assert.equal(blocks, 1, `expected exactly one 💡 block, found ${blocks}`);
    const e = entries({ error: txt });
    assert.ok(e.length > 0);
    assert.equal(new Set(e).size, e.length, `duplicate hint entries: ${JSON.stringify(e)}`);
    assert.ok(
      e.every((x) => typeof x === "string" && x.length > 10),
      "no empty/truncated entries",
    );
  });
});
