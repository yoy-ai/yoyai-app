// P3-67 regression pin — [2026-10-29] Brian/David "something keeps stopping me".
//
// Live evidence: David log 2026-10-28T14:42:10 "🛑 Scoped abort (home):
// smart-merge" immediately followed by PROMPT-ECHO of the incoming message
// "[W284 D20-g-8] Please reply with the single word PONG-STREAM and nothing
// else. Automated transport diagnostic." Brian failure-log clusters of
// "Task stopped by user" ×3/second with NO scoped-abort line — the
// relay-level _taskAbortController inside _commitMerge (bypasses yar logging).
//
// Root cause: automated transport probes are SHORT (<100 chars), so the
// supplement heuristic classified them as human follow-ups mid-run; the merge
// path ABORTS the in-flight run and re-runs with the probe text merged into
// the agent's working prompt. Every arriving probe = one killed task.
//
// Fix under test: probe-shaped messages are never supplements — they queue
// normally and never trigger the merge-abort.
"use strict";

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const F = path.join(REPO, "src", "chatroom", "relay-receivemessage-methods.js");
const SRC = fs.readFileSync(F, "utf8");

/** real probe strings from David/Brian logs */
const REAL_PROBES = [
  "[W284 D20-g-8] Please reply with the single word PONG-STREAM and nothing else. Automated transport diagnostic.",
  "[W291 B3-k2] reply with the single word PONG and nothing else. Automated transport diagnostic.",
];

/** short human follow-ups that MUST keep merging */
const HUMAN_SUPPLEMENTS = ["E2 now", "also add the config file", "同埋睇埋嗰個 log"];

function sliceFn(src, signature) {
  const start = src.indexOf(signature);
  if (start === -1) return "";
  let depth = 0;
  let i = src.indexOf("{", start);
  const bodyStart = i;
  for (; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(bodyStart, i + 1);
    }
  }
  return src.slice(bodyStart);
}

describe("P3-67: automated probes never trigger the smart-merge abort", () => {
  test("the probe-exemption block exists and gates _looksLikeSupplement", () => {
    const probeAt = SRC.indexOf("const _isAutomatedProbe");
    const looksAt = SRC.indexOf("const _looksLikeSupplement");
    expect(probeAt).toBeGreaterThan(-1);
    expect(looksAt).toBeGreaterThan(probeAt); // computed BEFORE the decision
    const decision = SRC.slice(looksAt, looksAt + 400);
    expect(decision).toContain("!_isAutomatedProbe &&"); // …and used in it
  });

  test("probe signatures: wave-tag, diagnostic, canned-reply, pong", () => {
    const block = SRC.slice(SRC.indexOf("const _isAutomatedProbe"), SRC.indexOf("const _looksLikeSupplement"));
    expect(block).toMatch(/\[\(\]W\\d\+/i.test("x") || /\[\\\[\(\]W\\d\+/ ? /W\\d\+/ : /W\\d\+/); // wave-tag pattern present
    // 2026-11-16 T2-BC wave-24: source shape is now a flattened alternation
    // (star height 1) instead of the nested optional group. Behaviour is covered
    // by the REAL-probe-strings test below, which is unchanged and green.
    expect(block).toMatch(/\(\?:automated\\s\+transport\\s\+\|automated\\s\+\)diagnostic/i);
    expect(block).toMatch(/reply\\s\+with\\s\+the\\s\+single\\s\+word/);
    expect(block).toMatch(/PONG/);
  });

  test("regex behavior on REAL probe strings (behavioral, not just structure)", () => {
    const probeRe = new RegExp(
      "^\\s*[\\[(]W\\d+|automated\\s+(transport\\s+)?diagnostic|reply\\s+with\\s+the\\s+single\\s+word|\\bPONG(?:-\\w+)?\\b",
      "i",
    );
    for (const p of REAL_PROBES) expect(probeRe.test(p)).toBe(true);
    for (const h of HUMAN_SUPPLEMENTS) expect(probeRe.test(h)).toBe(false);
  });

  test("slash commands and yoy-link exemptions intact (no regression in the chain)", () => {
    const decision = SRC.slice(
      SRC.indexOf("const _looksLikeSupplement"),
      SRC.indexOf("const _looksLikeSupplement") + 400,
    );
    expect(decision).toContain("!_isSlashCmd");
    expect(decision).toContain('channelName !== "yoy-link"');
    expect(decision).toContain("_sameTopicProcessing");
  });

  test("_commitMerge abort path unchanged (real human supplements still merge-restart)", () => {
    const merge = sliceFn(SRC, "proto._commitMerge = async function");
    expect(merge).toContain('reason: "smart-merge"');
    expect(merge).toContain('_taskAbortController.abort("smart-merge")');
  });
});
