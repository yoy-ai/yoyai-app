"use strict";

/**
 * P3-202 — "drop THAT ONE token" when the command throws stderr away in 4 places.
 *
 * P3-86 taught the model to remove the single `2>/dev/null` that ate the
 * diagnostic. That advice presumes ONE suppressor, sitting on the step that
 * broke. A `&&` chain that silences every step has no "ONE token": the model
 * drops one, three keep deleting, and the identical blank failure comes back
 * (the P3-50 white-turn loop, now with an unfalsifiable instruction).
 *
 * Replay of 1,200 shell rows (6 agents, 2026-10-29..11-02): P3-86 fires on 28 of
 * them and **19 silence 2–5 steps**. Canonical rows:
 *   DavidParker 2026-11-01T17:54:08Z — `… && git -C desktop branch --show-current
 *     2>/dev/null && git -C desktop log --oneline -3 2>/dev/null && … 2>/dev/null
 *     && … 2>/dev/null` → `Exit code 128 with no stderr.` + "drop THAT ONE token"
 *   Fay 2026-11-01T06:08:08Z — same shape ×5.
 *
 * Contract (additive, one-way):
 *   - count > 1 → the singular instruction is NOT emitted; the count is named,
 *     the "failing step is unidentified" fact is stated, and the recipe recovers
 *     every suppressed stream in ONE re-run (`2>>/tmp/step.err`, then grep it)
 *   - count <= 1 → P3-86's text is byte-identical to before this change
 *   - a stderr redirect to a real file still wins (P3-124), regardless of count
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const SILENCE = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight", "stderr-silence.js");
const { attachShellHints, shellPreflightHints } = require(SRC);
const { _stderrSuppressorCount } = require(SILENCE);

const MAC = { platform: "darwin" };
const MULTI = /more than one, so there is no single token to drop/;
const SINGULAR = /drop THAT ONE token/;
const EMPTY = "Exit code 1 with no stderr. No output.";

// ── Verbatim fleet rows
const DAVID_4 =
  "cd /Users/andyliteco.com.au/YOY/DavidParker/workspace/missions/m-chatlink-rnd-20261024 && " +
  "ls -d */ && echo '===desktop===' && git -C desktop branch --show-current 2>/dev/null && " +
  "git -C desktop log --oneline -3 2>/dev/null && echo '===chat-web===' && " +
  "git -C chat-web branch --show-current 2>/dev/null && git -C chat-web log --oneline -3 2>/dev/null";
const FAY_5 =
  "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && echo '=== sectors data ===' && " +
  "python3 -c \"import json; m=json.load(open('data/calc-model.json'))\" 2>/dev/null; " +
  "echo '=== states ===' && ls site/states/ 2>/dev/null | head -12; " +
  "echo '=== industries ===' && ls site/industries/ 2>/dev/null; " +
  "echo '=== venue list ===' && ls site/compliance/venue/ 2>/dev/null; " +
  "echo '=== directory counts ===' && python3 -c \"import json; json.load(open('data/directory.json'))\" 2>/dev/null";
const TESSERACT_1 = "tesseract /tmp/house_full.png /tmp/ocr_full --psm 11 2>/dev/null && cat /tmp/ocr_full.txt";

const hintsFor = (cmd, out = EMPTY) => shellPreflightHints(cmd, MAC, out + "\n[cmd] Command failed: " + cmd);

describe("P3-202 — multi-suppressor commands (behaviour)", () => {
  test("G1: David's 4-suppressor chain names the count and drops the singular advice", () => {
    const h = hintsFor(DAVID_4);
    const mine = h.find((x) => MULTI.test(x));
    assert.ok(mine, "expected the multi-suppressor hint, got: " + JSON.stringify(h, null, 1));
    assert.match(mine, /\*\*4\*\* places/);
    assert.match(mine, /`2>\/dev\/null` ×4/);
    assert.ok(!h.some((x) => SINGULAR.test(x)), "must NOT tell the model to drop one token when there are four");
  });

  test("G2: Fay's 5-suppressor paragraph reports 5, not 4", () => {
    const mine = hintsFor(FAY_5).find((x) => MULTI.test(x));
    assert.ok(mine, "expected the multi-suppressor hint");
    assert.match(mine, /\*\*5\*\* places/);
    assert.match(mine, /leaves the other 4 deleting/);
  });

  test("G3: the recipe recovers EVERY suppressed stream in one re-run", () => {
    const mine = hintsFor(DAVID_4).find((x) => MULTI.test(x));
    assert.match(mine, /2>>\/tmp\/step\.err/, "must name the recovery redirect");
    assert.match(mine, /grep -n \. \/tmp\/step\.err/, "must name how to read it");
    assert.match(mine, /Splitting the chain into separate calls/, "must offer the no-edit route");
  });

  test("G4: a single suppressor keeps P3-86's text byte-for-byte", () => {
    const h = hintsFor(TESSERACT_1);
    const legacy = h.find((x) => SINGULAR.test(x));
    assert.ok(legacy, "single-suppressor row must keep the P3-86 advice");
    assert.strictEqual(
      legacy,
      "this failure says `no stderr` because your OWN command threw it away (`2>/dev/null`). " +
        "The failing step's diagnostic went to /dev/null, so only the exit code survived" +
        ": drop THAT ONE token and re-run the same command with everything else unchanged — the cause is in the message you deleted. " +
        "If you suppressed stderr only to keep stdout parseable, use `2>&1` instead (keeps both, changes no exit code).",
    );
    assert.ok(!h.some((x) => MULTI.test(x)), "single-suppressor row must not get the multi hint");
  });

  test("G5: a redirect to a real file still wins over the multi-suppressor branch", () => {
    const cmd = "ls /tmp/a 2>/dev/null; ls /tmp/b 2>/dev/null; node x.js > /tmp/run.log 2>&1";
    const h = hintsFor(cmd);
    const file = h.find((x) => /stderr into `\/tmp\/run\.log`/.test(x));
    assert.ok(file, "P3-124 file branch must still fire, got: " + JSON.stringify(h, null, 1));
    assert.ok(!h.some((x) => MULTI.test(x)), "file redirect is not a deletion — no count hint");
  });

  test("G6: attachShellHints carries the same hint onto the failure result", () => {
    const out = attachShellHints({ success: false, error: EMPTY, stderr: "" }, DAVID_4, { platform: "darwin" });
    const text = JSON.stringify(out);
    assert.match(text, /no single token to drop/);
    assert.ok(!SINGULAR.test(text), "singular advice must not survive on the result either");
  });
});

describe("P3-202 — suppressor counting", () => {
  test("G7: counts each redirect form, ignores non-redirect /dev/null text", () => {
    assert.strictEqual(_stderrSuppressorCount("ls a 2>/dev/null"), 1);
    assert.strictEqual(_stderrSuppressorCount("ls a 2>>/dev/null"), 1);
    assert.strictEqual(_stderrSuppressorCount("ls a &>/dev/null"), 1);
    assert.strictEqual(_stderrSuppressorCount("ls a &>>/dev/null; ls b 2> /dev/null"), 2);
    assert.strictEqual(_stderrSuppressorCount("echo /dev/null; cat /dev/null.bak"), 0);
    assert.strictEqual(_stderrSuppressorCount("/dev/null"), 0);
    assert.strictEqual(_stderrSuppressorCount(""), 0);
    assert.strictEqual(_stderrSuppressorCount(null), 0);
  });

  test("G8: two suppressors is already ambiguous — threshold is > 1", () => {
    const cmd = "git -C desktop branch --show-current 2>/dev/null && git -C chat-web branch --show-current 2>/dev/null";
    assert.strictEqual(_stderrSuppressorCount(cmd), 2);
    const h = hintsFor(cmd);
    const mine = h.find((x) => MULTI.test(x));
    assert.ok(mine, "2 suppressors must take the multi branch, got: " + JSON.stringify(h, null, 1));
    assert.match(mine, /\*\*2\*\* places/);
    assert.match(mine, /leaves the other 1 deleting/);
  });

  test("G9: read-only-probe rows keep P3-149's answer, not the count", () => {
    // Both suppressors sit on `ls` existence probes: the absent message IS the
    // answer, so P3-149 stands P3-86 (and this count) down entirely.
    const cmd = "which stripe; ls /opt/homebrew/bin/stripe 2>/dev/null; ls /usr/local/bin/stripe 2>/dev/null";
    const h = hintsFor(cmd);
    assert.ok(!h.some((x) => MULTI.test(x)), "probe rows must not get the count hint");
    assert.ok(!h.some((x) => SINGULAR.test(x)), "nor the singular re-run advice");
    assert.ok(
      h.some((x) => /READ-ONLY probe/.test(x)),
      "P3-149 must own it",
    );
  });
});
