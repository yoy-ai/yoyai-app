import { readFileSync as _sdkRead } from "node:fs";
// r68 — [AME C66] parallel recall guard (P3 speed directive)
// Locks the Promise.all parallelization of searchMemories + searchLessons
// and the recall sub-clocks added to the JSONL stages line.
// Surgery: backups/agent.js.pre-c66-parallel-recall-20261019.bak (pre-state pin).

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

// [P3-197 2026-11-02] PIN REPOINT — agent.js is the live owner of _runInner again.
// The u209 split (PR #385) lifted the body into agent-run-inner.js, but the
// PR #1056 lineage merged the monolith back: nothing in src/ requires
// agent-run-inner.js any more, so the union read counted its stale copy of the
// body twice (single-declaration pins went 1 -> 2 on main). Pin the file the
// process actually loads; the orphan itself is locked by
// p3-196-agent-run-inner-orphan.test.js so it cannot silently come back.
const src = () => R("../../runtime/sdk/agent-run-inner.js"); // [C66] declarations + surgery markers stay in the run body
const recall = () => R("../../runtime/sdk/recall-orchestrator.js"); // [u264 seam-2] the Promise.all window itself
const tok = () => R("../../runtime/sdk/token-accounting.js"); // [AME C326]
const memMod = () => R("../../runtime/sdk/memory-recall.js"); // [AME C286] C282 extraction rewire
const lessonMod = () => R("../../runtime/sdk/lesson-search.js"); // [AME C286] C284 extraction rewire

describe("r68 [AME C66] parallel recall + sub-clocks", () => {
  it("G1: Promise.all wrap present exactly once in recall zone", () => {
    const s = recall(); // [u264 seam-2] window lifted to recall-orchestrator.js
    // [P3-52 2026-10-28] The window is no longer awaited directly — it is bounded
    // by recall-budget (a stall inside recall froze whole turns for 231s with zero
    // logs). Still exactly ONE Promise.all with the same three arms.
    expect((s.match(/const _recallAll = Promise\.all\(\[/g) || []).length).toBe(1);
    expect((s.match(/Promise\.all\(\[/g) || []).length).toBe(1);
    expect(s).toContain('require("./recall-budget").withBudget');
    expect(s).toContain("    (async () => {\n");
  });

  it("G2: memory-search interior byte-verbatim (searchMemories adaptive limit call)", () => {
    const m = memMod(); // [AME C286] recall interior extracted to memory-recall.js (C282) — pin re-pointed
    expect(m).toContain("_results = await agent.memorySystem.searchMemories(text, { limit: _adaptiveLimit });");
    // adaptive-limit heuristics survive
    expect(m).toContain("const _multiClause = /,| and | then |同|然後|跟住/.test(text);");
  });

  it("G3: lesson-search interior byte-verbatim", () => {
    const l = lessonMod(); // [AME C286] lesson interior extracted to lesson-search.js (C284) — pin re-pointed
    expect(l).toContain("_results = await agent.memorySystem.semanticSearch.searchLessons(text, 3);");
    expect(l).toContain("[YAR:LessonSearch] ${");
  });

  it("G4: _lessonSearchResults hoisted to function scope, single declaration", () => {
    const s = src();
    expect((s.match(/let _lessonSearchResults/g) || []).length).toBe(1);
    expect(s).toContain(
      "let _lessonSearchResults = null; // hoisted for parallel recall (outer scope read by buildSystemPrompt)",
    );
  });

  it("G5: recall sub-clocks set in code and shipped in JSONL stages", () => {
    const s = recall(); // [u264 seam-2] clock ticks moved with the zone
    expect(s).toContain("_stageT.recallStart = Date.now(); // [speed-p1] recall sub-clock");
    expect(s).toContain("_stageT.recallDone = Date.now(); // [speed-p1] recall complete (parallel since C66)");
    // [AME C67] stages line extended with gsStart/gsDone (GS overlapped since C67) —
    // pin evolved from the C66 exact-string form; see r69 G4 for the GS clocks guard.
    // [AME C326] stages object shipped in token-accounting.js (single owner) — head-lock re-pointed
    expect(tok()).toContain(
      "stages: _stageT", // [P2] formatter 拆行 — 頭鎖; 欄位逐個下方補鎖",
    );
  });

  it("G6: w45-A3 source contract intact (non-benchmark else-branch calls searchMemories)", () => {
    const m = memMod(); // [AME C286] else-branch lives in memory-recall.js (C282)
    expect(m).toMatch(/else \{[\s\S]{0,80}searchMemories\(text/);
  });

  it("G7: sequential ordering removed — old 'decl immediately followed by if' adjacency gone", () => {
    const s = src();
    expect(s).not.toContain("let _lessonSearchResults = null;\n    if (");
  });

  it("G8: surgery rationale comment present (C66 marker)", () => {
    const s = src();
    expect(s).toContain("[speed-p1 AME C66]");
    expect(s).toContain("max(memT, lessonT)");
  });
});
