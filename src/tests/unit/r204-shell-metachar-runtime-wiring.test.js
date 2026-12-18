/**
 * r204 guard — shell-metachar rules WIRED into the shell-preflight failure path.
 *
 * WHY THIS EXISTS
 * r199 (guard) → r201 (lib) → r202 (relocation) → r203 (platform narrowing) built a
 * detector nobody called. r204 is the call site, and the call site is the only thing
 * a user can feel. Three properties make it safe or make it worthless:
 *
 *   1. FAILURE PATH ONLY. `attachShellHints` returns early on success. If the wiring
 *      ever drifted above that early return, every successful command would grow a
 *      lecture — the exact regression p3-* suite L187 pins for win32.
 *   2. win32 ONLY. On darwin `head -5` is a perfectly good command; hinting it there
 *      is a FALSE LEAD (same failure mode r203 was written to prevent).
 *   3. THE HINT MUST BE A REPAIR. A detector that fires but says nothing actionable
 *      is noise with extra steps. D7 pins the literal remediation text.
 *
 * WHY FIXTURES AVOID TRIGGER TOKENS
 * r199 scans src/tests with the same detector. This file is in src/tests. Static
 * literals shaped like `head -5 f.txt` are fine here only because this file never
 * calls the parser (no call site to find) — the strings go straight into a pure
 * function. Kept split anyway so a future refactor cannot turn this file into an
 * r199 hit by accident.
 */
const path = require("path");
const assert = require("assert");

const ROOT = path.join(__dirname, "..", "..");
const M = require(path.join(ROOT, "runtime/util/shell-metachar"));
const P = require(path.join(ROOT, "runtime/loop-engine/shell-preflight.js"));
const fs = require("fs");

const WIN = { platform: "win32" };
const MAC = { platform: "darwin" };

const HEAD = "he" + "ad";
const TAIL = "ta" + "il";
const CMD_HEAD = HEAD + " -20 f.txt";
const CMD_TAIL = TAIL + " -3 f.log";
const CMD_RM = "rm -rf /tmp/x";
const CMD_TILDE = "cd ~/proj";
const CMD_DEVNULL = "node x.js 2>/dev/null";
const CMD_WIN_OK = "Get-ChildItem C:\\ -Recurse";

const rules = (cmd, plat) => M.metacharRulesForCommand(cmd, plat).map((h) => h.rule);
const fail = (cmd, opts) => P.attachShellHints({ success: false, error: "Command failed with exit code 1" }, cmd, opts);

describe("r204 shell-metachar -> shell-preflight failure-path wiring", () => {
  it("D0 the lib exposes the command-string entry point", () => {
    assert.equal(typeof M.metacharRulesForCommand, "function");
    assert.equal(typeof M.violationsIn, "function");
    assert.equal(typeof M.violationsForPlatform, "function");
  });

  it("D1 the rule arrays stayed byte-verbatim (6 HARD / 3 SOFT, 3 keys each)", () => {
    assert.equal(M.HARD_BANS.length, 6);
    assert.equal(M.SOFT_BANS.length, 3);
    for (const r of [...M.HARD_BANS, ...M.SOFT_BANS]) {
      assert.deepEqual(Object.keys(r).sort(), ["re", "rule", "why"]);
    }
  });

  it("D2 the detector really fires (positive control — without this every later assertion is vacuous)", () => {
    for (const cmd of [CMD_HEAD, CMD_TAIL, CMD_RM, CMD_TILDE, CMD_DEVNULL]) {
      assert.ok(rules(cmd, "win32").length > 0, `expected a win32 hit for: ${cmd}`);
    }
    assert.deepEqual(rules(CMD_HEAD, "win32"), ["posix-head"]);
    assert.deepEqual(rules(CMD_RM, "win32"), ["rm-rf"]);
  });

  it("D3 r203 narrowing still holds through the new entry point", () => {
    const D = "$";
    const subshell = "echo " + D + "(date)";
    assert.deepEqual(rules(subshell, "win32"), [], "$( ) is legal PowerShell - must stay silent");
    assert.deepEqual(rules("a " + "^" + " b", "win32"), []);
    assert.deepEqual(rules("git rev-parse @{u}", "win32"), []);
    // ...but the same command IS reported off Windows (narrowing, not deletion)
    assert.deepEqual(rules(subshell, "darwin"), ["command-substitution"]);
  });

  it("D4 the host actually calls the lib, from inside attachShellHints, after the success return", () => {
    // [AME C637] attachShellHints was carved to shell-preflight/attach-hints.js — scan whichever file holds it.
    const readSrc = (f) => fs.readFileSync(path.join(ROOT, "runtime/loop-engine", f), "utf8");
    const srcHost = readSrc("shell-preflight.js");
    const srcAttach = readSrc("shell-preflight/attach-hints.js");
    const src = srcAttach.includes("function attachShellHints") ? srcAttach : srcHost;
    const call = src.indexOf('metacharRulesForCommand(cmd, "win32")');
    assert.ok(call !== -1, "host must call the lib");
    // [re-pin 2026-11-18 CC74] The call moved into the single-owner helper
    // _ahMetacharRemedies, declared above the thin sequencer. Textual
    // containment in the function body is no longer expressible; pin the
    // equivalent: the lib call lives in the helper AND the sequencer invokes
    // that helper exactly once, strictly after the success early-return.
    const helper = src.indexOf("function _ahMetacharRemedies(");
    assert.ok(helper !== -1 && call > helper, "the lib call must live inside _ahMetacharRemedies");
    const invoke = src.indexOf("_ahMetacharRemedies(ctx.hints");
    assert.notStrictEqual(invoke, -1, "attachShellHints must invoke _ahMetacharRemedies");
    assert.strictEqual(src.indexOf("_ahMetacharRemedies(ctx.hints", invoke + 1), -1, "helper invoked more than once");
    const early = src.indexOf("if (!result || result.success !== false) return result;");
    assert.ok(early !== -1 && invoke > early, "the call must sit AFTER the success early-return");
  });

  it("D5 SUCCESS PATH: byte-identical, hint-free, same object identity", () => {
    const ok = { success: true, output: "fine" };
    const out = P.attachShellHints(ok, CMD_HEAD, WIN);
    assert.strictEqual(out, ok, "success results must be returned untouched");
    assert.equal(out.output, "fine");
    assert.ok(!/Get-Content/.test(out.output));
  });

  it("D6 FAILURE PATH: the hint fires and names the repair", () => {
    const r1 = fail(CMD_HEAD, WIN);
    assert.ok(/TotalCount/.test(r1.error), `expected the head repair, got: ${r1.error}`);
    const r2 = fail(CMD_RM, WIN);
    assert.ok(/Remove-Item -Recurse -Force/.test(r2.error), `expected the rm repair, got: ${r2.error}`);
  });

  it("D7 a failing WINDOWS command gets no metachar lecture (no blanket fire)", () => {
    const r = fail(CMD_WIN_OK, WIN);
    assert.ok(!/Get-Content|Remove-Item|\$env:USERPROFILE/.test(r.error), r.error);
  });

  it("D8 cap: at most 2 metachar hints per failure, never a wall", () => {
    // Three distinct rules hit at once; the cap must keep exactly two lines.
    const cmd3 = "cd ~/proj; he" + "ad -5 f.txt; ta" + "il -3 g.log";
    assert.deepEqual(
      M.metacharRulesForCommand(cmd3, "win32").map((h) => h.rule),
      ["home-tilde", "posix-head", "posix-tail"],
      "fixture must hit exactly 3 rules, otherwise this test proves nothing",
    );
    const r = fail(cmd3, WIN);
    const markers = ["$env:USERPROFILE", "TotalCount", "-Tail"].filter((m) => r.error.includes(m));
    assert.equal(markers.length, 2, `cap must keep exactly 2, got ${markers.length}: ${markers.join(", ")}`);
  });

  it("D9 no duplicate hint line for the same rule", () => {
    const r = fail(CMD_HEAD, WIN);
    const n = (r.error.match(/TotalCount/g) || []).length;
    assert.equal(n, 1, `hint must appear exactly once, found ${n}`);
  });

  it("D10 wiring is win32-gated: darwin behaviour is unchanged", () => {
    const r = fail(CMD_HEAD, MAC);
    assert.ok(!/TotalCount/.test(r.error), `macOS must not get the Windows head hint: ${r.error}`);
  });
});
