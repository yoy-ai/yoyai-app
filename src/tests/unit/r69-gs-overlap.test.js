import { readFileSync as _sdkRead } from "node:fs";
// r69 — [AME C67] GS-overlap guard (P3 speed second knife)
// Locks: GraduatedSummarizer history compression as 3rd arm of the recall
// Promise.all window; buildMessages relocated AFTER recallDone (live-binding
// read of compressedHistory); gsStart/gsDone sub-clocks in JSONL stages.
// Surgery: backups/agent.js.pre-c67-gs-overlap-20261019.bak (pre-state pin).

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// [P3-197+u264 2026-11-04] Pin union: the u264 seam split lifted the run body out
// of agent.js / agent-run-inner.js into run-inner-*.js, stream-*.js and friends.
// Pins must read the whole pipeline or they fail on code that merely moved.
const _sdkNames = [
  "agent.js",
  "agent-run-inner.js",
  "run-inner-catch-cascade.js",
  "run-inner-catch-tail.js",
  "run-inner-exhausted-error.js",
  "run-inner-post-response.js",
  "run-inner-prepare-step.js",
  "run-inner-provider-reset-task-card.js",
  "run-inner-request-preamble.js",
  "run-inner-stop-when.js",
  "run-inner-stream-success.js",
  "stream-delta-consume.js",
  "stream-timers-consume.js",
  "stream-leak-guard.js",
  "recall-orchestrator.js",
  "token-accounting.js",
  "lesson-search.js",
  "memory-recall.js",
  "completion-gate.js",
  "abort-gate.js",
  "turn-resume.js",
  "task-card-gate.js",
  "progress-watchdog.js",
  "dci-mem-block.js",
  "system-prompt-assembly.js",
  "secret-masking.js",
  "stream-error-normalizer.js",
  "output-limit-truncation.js",
];
// _sdkRead comes from the explicit node:fs import at the top of this file
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(new URL("../../runtime/sdk/" + f, import.meta.url), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const R = (f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), f), "utf8");

// [P3-197 2026-11-02] PIN REPOINT — agent.js owns _runInner again: the u209 split
// (PR #385) lifted the body into agent-run-inner.js, then the PR #1056 lineage
// merged the monolith back and nothing requires agent-run-inner.js any more.
// The old union read therefore matched the stale copy's indentation (2-space
// module function) instead of the live class method (4-space body / 6-space
// arms), and G2 counted ZERO arms. Read the live file; the orphan itself is
// locked by p3-196-agent-run-inner-orphan.test.js.
// [u264 seam-2] The window now lives in recall-orchestrator.js and the run body only
// CALLS it. Order pins must therefore be expressed per file: declarations + call +
// buildMessages inside agent-run-inner.js, the window itself inside the orchestrator.
const run = () => R("../../runtime/sdk/agent-run-inner.js");
const orch = () => R("../../runtime/sdk/recall-orchestrator.js");
const src = () => run();
const tok = () => R("../../runtime/sdk/token-accounting.js"); // [AME C326]
const gsMod = () => R("../../runtime/sdk/gs-history-compression.js"); // [AME C286] C281 extraction rewire

const windowStart = (s) => s.indexOf("const _recallAll = Promise.all([");

describe("r69 [AME C67] GS overlap into recall window + sub-clocks", () => {
  it("G1: GS gate sits INSIDE the Promise.all window (3rd arm), not before it", () => {
    const s = orch(); // [u264 seam-2] the window is the orchestrator
    const g = gsMod(); // [AME C286] GS gate interior extracted to gs-history-compression.js (C281)
    const pal = windowStart(s);
    const arm = s.indexOf("await runGsCompression(this,");
    const gate = g.indexOf(
      "if (agent._scm?.graduatedSummarizer && !freshSession && cleanHistory.length > 30 && !acoResult.needsReset) {",
    );
    const rd = s.indexOf("_stageT.recallDone");
    expect(pal).toBeGreaterThan(-1);
    expect(arm).toBeGreaterThan(pal); // the arm call sits inside the window…
    expect(arm).toBeLessThan(rd); // …before recallDone; the gate it delegates to lives in the module
    expect(gate).toBeGreaterThan(-1);
  });

  it("G2: exactly three arms close inside the window", () => {
    const s = orch(); // [u264 seam-2]
    const pal = windowStart(s);
    const close = s.indexOf("\n  ]);", pal); // [C602 fix] module-scope body: 2-space closer
    const win = s.slice(pal, close);
    expect(close).toBeGreaterThan(pal);
    expect((win.match(/\(\) \(\) => \{/g) || []).length).toBe(0); // arm-shape pinned below instead
    // [C602 fix] arms are 4-space indented inside the Promise.all array
    expect((win.match(/^ {4}\(async \(\) => \{$/gm) || []).length).toBe(3);
    expect((win.match(/^ {4}\}\)\(\),$/gm) || []).length).toBe(3);
  });

  it("G3: gsStart/gsDone clocks bracket the processMessages call", () => {
    const g = gsMod(); // [AME C286] clock interior lives in gs-history-compression.js (C281); this.→agent.
    const gsS = g.indexOf("_stageT.gsStart = Date.now(); // [speed-p1] GS sub-clock (C67)");
    const call = g.indexOf("const gsResult = await agent._scm.graduatedSummarizer.processMessages({");
    const gsD = g.indexOf("_stageT.gsDone = Date.now(); // [speed-p1] GS done (overlapped since C67)");
    expect(gsS).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(gsS);
    expect(gsD).toBeGreaterThan(call);
  });

  it("G4: stages JSONL ships gsStart/gsDone between recallDone and preLLM", () => {
    const t = tok(); // [AME C326] stages fields shipped in token-accounting.js (single owner)
    // [P2] formatter 可拆行 — 逐欄位驗證（內容鎖不變）
    expect(t).toContain("recallDone: _stageT.recallDone");
    expect(t).toContain("gsStart: _stageT.gsStart");
    expect(t).toContain("gsDone: _stageT.gsDone");
    expect(t).toContain("preLLM: _stageT.preLLM");
  });

  it("G5: GS interior survivors byte-verbatim (trim + write-back + ledger)", () => {
    const g = gsMod(); // [AME C286] GS interior lives in gs-history-compression.js (C281); write-back now via return value
    expect(g).toContain("const trimResult = aco.trimToFitBudget(gsResult.messages, maxChars);");
    expect(g).toContain("_compressed = trimResult.trimmed;");
    expect(g).toContain("buildCompactedHistory(gsResult.messages, {");
    expect(g).toContain("writeBackHistory({");
    // [C773] ledger call still present — now fed real provider traffic only
    // [2026-11-15 re-anchor] #1846 adds a 4th options argument
    // ({ requestClass: "internal" }). The invariant is that the ledger is fed
    // realTokens for graduated_summarizer — not the argument count.
    expect(g).toMatch(/recordUsage\(realTokens,\s*realModel,\s*"graduated_summarizer"/);
  });

  it("G6: compressedHistory declared BEFORE the recall call; buildMessages reads it AFTER it returns", () => {
    const s = run();
    // [w1130a] the declaration is still ONE line, before the recall call; the cliff/fold decision moved into
    // compact-contract.resolveHistory (host is line-ratcheted).
    const decl = s.indexOf(
      'let compressedHistory = await require("./compact-contract").resolveHistory(acoResult, cleanHistory, this);',
    );
    const call = s.indexOf("await runRecallOrchestration.call(this,");
    const bm = s.indexOf(": buildMessages(compressedHistory, tier, fullContextSummary, null, contextProfile);");
    expect(decl).toBeGreaterThan(-1);
    expect(call).toBeGreaterThan(decl); // [u264 seam-2] the window is a call, not inline code
    expect(bm).toBeGreaterThan(call); // …and the prompt is built only after it settles
    expect(windowStart(orch())).toBeGreaterThan(-1); // the window itself is still a single Promise.all
  });

  it("G7: GS gate comment documents the overlap (C67 marker)", () => {
    const s = orch(); // [u264 seam-2] marker moved with the zone
    const g = gsMod(); // [AME C286] rationale header moved with the interior (C281); arm marker stays in agent.js
    expect(s).toContain("[speed-p1 AME C67] GS history compression overlapped into the recall window.");
    expect(g).toContain("buildMessages reads it AFTER");
  });

  it("G8: pre-surgery sequential shape gone — GS gate no longer directly follows its banner block", () => {
    const s = src();
    // Old adjacency: banner → decl → gate → ... → buildMessages banner (sequential).
    // New shape: decl → recall comments → Promise.all → (GS arm | mem arm | lesson arm) → recallDone → buildMessages.
    const oldSeq =
      /\/\/ buildMessages: just normalise format \+ apply char budget[^\n]*\n\s*const messages = freshSession/;
    const m = s.match(oldSeq);
    expect(m).not.toBeNull();
    const idx = s.indexOf(m[0]);
    expect(idx).toBeGreaterThan(s.indexOf("await runRecallOrchestration.call(this,")); // [u264 seam-2]
    expect(s.indexOf("let _memorySearchResults = null;")).toBeGreaterThan(-1); // still declared in the host
    expect(windowStart(orch())).toBeGreaterThan(-1); // and the window is in the seam module
  });
});
