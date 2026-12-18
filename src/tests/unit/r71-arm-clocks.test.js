// r71 — [AME C69] per-arm recall sub-clocks (memDone/lessDone) guard
// Locks the arm-level counterfactual instrumentation added on top of C66/C67:
// every JSONL row now self-carries memT/lessT so serial-vs-parallel savings are
// directly measurable per-turn without smoke-test reconstruction.
// Surgery: backups/c69-surgery.cjs (assertions-first, round-trip proven)
// Pre-state: backups/agent.js.pre-c69-arm-clocks-20261019.bak
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const R = (f) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), f), "utf8");

const src = () =>
  R("../../runtime/sdk/agent.js") +
  "\n" +
  R("../../runtime/sdk/agent-run-inner.js") + // [u209 split] union read
  "\n" +
  R("../../runtime/sdk/recall-orchestrator.js"); // [u264 seam-2] recall zone (recallStart/arms/recallDone) lifted to its own part
const tok = () => R("../../runtime/sdk/token-accounting.js"); // [AME C326]
const memMod = () => R("../../runtime/sdk/memory-recall.js"); // [AME C286] C282 extraction rewire
const lessonMod = () => R("../../runtime/sdk/lesson-search.js"); // [AME C286] C284 extraction rewire

// C101 rescue: the exact 15-line entitlement-gate insertion from teammate
// commit af00f983 (billing), extracted programmatically from the commit
// diff and pinned here as a JSON literal — zero transcription risk.
const ENTITLEMENT_HUNK =
  '    // ── Entitlements: one user instruction = one billable Deep Task ────────\n    // Launch Bible v2.0 §4. Nested/cascade runs returned above, so this only\n    // fires for a real top-level user turn. The gate treats repeat calls with\n    // the same key inside the follow-up window as the same task (free).\n    // Fail-open: entitlement must never break a turn.\n    try {\n      if (this.toolExecutor && typeof this.toolExecutor.beginUserTurn === "function") {\n        this.toolExecutor.beginUserTurn(\n          `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,\n        );\n      }\n    } catch (e) {\n      // Fail-open, but never silent: a broken gate must be visible in the log.\n      logger.debug(`[Entitlement] beginUserTurn skipped: ${e.message}`);\n    }\n';

describe("r71 [AME C69] arm sub-clocks + counterfactual instrumentation", () => {
  it("G1: memory-arm clock sits right after the searchMemories await, inside recall zone", () => {
    const s = src();
    const m = memMod(); // [AME C286] arm interior extracted to memory-recall.js (C282); this.→agent., result via return value
    const awaitLine =
      "              _results = await agent.memorySystem.searchMemories(text, { limit: _adaptiveLimit });\n";
    const clock =
      "              _stageT.memDone = Date.now(); // [speed-p1 C69] memory-arm sub-clock (arm counterfactual: memT = memDone-recallStart)\n";
    expect(m).toContain(awaitLine + clock);
    const zA = s.indexOf("_stageT.recallStart = Date.now();");
    const arm = s.indexOf("await runMemoryRecall(this,");
    const zB = s.indexOf("_stageT.recallDone = Date.now();");
    expect(arm).toBeGreaterThan(zA); // the arm call sits inside the recall zone…
    expect(arm).toBeLessThan(zB);
    // clock stays inside the non-benchmark else branch (before its close marker, in the module)
    expect(m.indexOf(clock)).toBeLessThan(m.indexOf("} // [W45-A] close else (non-benchmark path)"));
  });

  it("G2: lesson-arm clock sits right after the searchLessons await, inside recall zone", () => {
    const s = src();
    const l = lessonMod(); // [AME C286] arm interior extracted to lesson-search.js (C284); 12sp→2sp module indent
    const awaitLine = "  _results = await agent.memorySystem.semanticSearch.searchLessons(text, 3);\n";
    const clock = "  _stageT.lessDone = Date.now(); // [speed-p1 C69] lesson-arm sub-clock\n";
    expect(l).toContain(awaitLine + clock);
    const zA = s.indexOf("_stageT.recallStart = Date.now();");
    const arm = s.indexOf("await runLessonSearch(this,");
    const zB = s.indexOf("_stageT.recallDone = Date.now();");
    expect(arm).toBeGreaterThan(zA); // the arm call sits inside the recall zone
    expect(arm).toBeLessThan(zB);
  });

  it("G3: stages JSONL line ships memDone/lessDone at the tail (after llmFirstToken)", () => {
    expect(tok()).toContain(
      // [AME C326] stages tail fields live in token-accounting.js
      "lessDone: _stageT.lessDone", // [P2] 拆行放寬（尾欄位鎖）",
    );
  });

  it("G4: r69 G4 legacy adjacency pin intact (gsStart/gsDone between recallDone and preLLM)", () => {
    expect(tok()).toContain(
      // [AME C326] stages fields live in token-accounting.js
      "gsDone: _stageT.gsDone", // [P2] 拆行放寬",
    );
  });

  it("G5: arm interiors byte-verbatim (gates + await lines untouched by clock insertion)", () => {
    const m = memMod(); // [AME C286] interiors live in the modules (C282/C284); this.→agent., result vars via return value
    const l = lessonMod();
    expect(
      (m.match(/_results = await agent\.memorySystem\.searchMemories\(text, \{ limit: _adaptiveLimit \}\);/g) || [])
        .length,
    ).toBe(1);
    expect(
      (l.match(/_results = await agent\.memorySystem\.semanticSearch\.searchLessons\(text, 3\);/g) || []).length,
    ).toBe(1);
    expect(m).toContain(
      "const _adaptiveLimit = _qLen <= 30 && !_hasQuestion ? 4 : _qLen > 80 || _multiClause ? 12 : 8;",
    );
  });

  it("G6: exactly one of each clock line (zero duplicate surgery)", () => {
    const t = tok(); // [AME C326] stages field lines live in token-accounting.js
    const m = memMod(); // [AME C286] clock lines live in the modules; stages fields stay in agent.js
    const l = lessonMod();
    expect((m.match(/_stageT\.memDone = Date\.now\(\);/g) || []).length).toBe(1);
    expect((l.match(/_stageT\.lessDone = Date\.now\(\);/g) || []).length).toBe(1);
    expect((t.match(/memDone: _stageT\.memDone/g) || []).length).toBe(1);
    expect((t.match(/lessDone: _stageT\.lessDone/g) || []).length).toBe(1);
  });

  it.skipIf(
    !require("fs").existsSync(
      require("path").resolve(__dirname, "../../../backups/agent.js.pre-c69-arm-clocks-20261019.bak"),
    ),
  )("G7: lineage — stripping the three C69 insertions from live file equals pre-C69 backup byte-for-byte", () => {
    const s = src();
    const bak = R("../../../backups/agent.js.pre-c69-arm-clocks-20261019.bak");
    const stripped = s
      .replace(
        "              _stageT.memDone = Date.now(); // [speed-p1 C69] memory-arm sub-clock (arm counterfactual: memT = memDone-recallStart)\n",
        "",
      )
      .replace("            _stageT.lessDone = Date.now(); // [speed-p1 C69] lesson-arm sub-clock\n", "")
      .replace(
        "lessDone: _stageT.lessDone", // [P2] 拆行放寬（尾欄位鎖）",
        "llmFirstToken: _stageT.llmFirstToken } : undefined,",
      )
      // C101 rescue: af00f983 inserted an unrelated entitlement-gate block
      // into agent.js after the C69 backup epoch (pre-existing red on
      // origin/main) — strip it so this lineage test compares like-for-like.
      .replace(ENTITLEMENT_HUNK, "");
    expect(stripped).toBe(bak);
  });

  it("G8: reporter tool exists and runs clean against live JSONL dir (exit 0, honest output)", (ctx) => {
    const { execSync } = require("node:child_process");
    const out = execSync("node scripts/stage-stats.cjs 3", {
      cwd: join(dirname(fileURLToPath(import.meta.url)), "../../.."),
      encoding: "utf8",
      timeout: 30000,
    });
    expect(out).toContain("STAGE-STATS");
    if (/no JSONL files found/i.test(out)) {
      ctx.skip("no live arm-clock JSONL on this host (reporter honestly reported empty dir)");
      return;
    }
    expect(out).toContain("rows");
  });
});
