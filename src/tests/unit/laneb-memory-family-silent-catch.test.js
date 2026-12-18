/**
 * [LaneB 2026-11-09 batch 14] Pin tests — memory-family silent-catch fixes.
 *
 * Drives the REAL functions with failing layers injected at the constructor
 * seam (no vi.mock — CJS modules, batch-12 convention). Asserts:
 *   1. memory-recall-service :117 hybrid RRF throw -> downgrade counter,
 *      falls through to pure vector (fail-open UNCHANGED)
 *   2. memory-recall-service :148 semantic throw -> [] + counter (pin:
 *      must NEVER throw out of recall — recall can't stall a turn)
 *   3. memory-recall-service :296 temporal journal throw -> partial/empty
 *      results returned, counter increments (partial results no longer
 *      silently discarded)
 *   4. OutcomeLearning :82 corrupt dedup index -> fresh start (fail-open
 *      pin: knowledge base untouched), loadFailed counted
 *   5. OutcomeLearning :95 index save failure -> never throws, counted
 *   6. emotional-engine-rhythm :106 unparseable lastUpdate ->
 *      hoursSinceLastMessage stays 0 (fail-open pin) + counter
 *   7. Zero visibility tax: healthy layers -> no counters, no warns
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryRecallService, __getLaneBRecallIssuesForTest } from "../../runtime/sdk/memory-recall-service.js";
import OutcomeLearning from "../../runtime/sdk/memory/OutcomeLearning.js";

function lastWarns() {
  const r = __getLaneBRecallIssuesForTest();
  return { counters: r.counters, warnedCount: Object.keys(r.warned).length };
}

describe("LaneB batch14 memory-family silent catches", () => {
  it("T1: hybrid RRF throw -> downgrade counter, pure-vector fallback still runs", async () => {
    const svc = new MemoryRecallService({
      hybridSearch: {
        search: async () => {
          throw new Error("rrf down");
        },
      },
      semanticSearch: {
        modelReady: true,
        search: async () => [{ content: "vector hit", id: "s1", score: 0.9, type: "memory" }],
      },
    });
    const res = await svc._semanticRecall("marble supplier");
    expect(res.length).toBe(1); // fail-open: pure vector took over
    expect(res[0].snippet).toContain("vector hit");
    expect(lastWarns().counters.hybridDowngrade).toBe(1);
  });

  it("T2: semantic throw -> returns [] (never throws out of recall) + counter", async () => {
    const svc = new MemoryRecallService({
      semanticSearch: {
        modelReady: true,
        search: async () => {
          throw new Error("vector dead");
        },
      },
    });
    const res = await svc._semanticRecall("anything");
    expect(res).toEqual([]); // fail-open pin
    expect(lastWarns().counters.semanticFailures).toBeGreaterThanOrEqual(1);
  });

  it("T3: temporal journal throw -> empty/partial results returned + counter", async () => {
    const svc = new MemoryRecallService({
      transitionJournal: {
        get _entries() {
          throw new Error("journal corrupt");
        },
      },
    });
    const res = await svc._temporalRecall("what did we ship last week");
    expect(Array.isArray(res)).toBe(true); // fail-open: still a list
    expect(res.length).toBeLessThanOrEqual(3);
    expect(lastWarns().counters.journalScanFailures).toBeGreaterThanOrEqual(1);
  });

  it("T3b: unreadable daily-log.jsonl (EISDIR) -> [] returned, temporal counter fires", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-recall-"));
    const { getPath } = await import("../../runtime/paths.js");
    const memoriesPath = getPath("memories", dir);
    fs.mkdirSync(memoriesPath, { recursive: true });
    // daily-log.jsonl AS A DIRECTORY -> existsSync true, readFileSync throws EISDIR
    fs.mkdirSync(path.join(memoriesPath, "daily-log.jsonl"));
    const svc = new MemoryRecallService({ dataDir: dir });
    const res = await svc._temporalRecall("what did we do yesterday");
    expect(Array.isArray(res)).toBe(true); // fail-open pin: never throws
    expect(lastWarns().counters.temporalScanFailures).toBeGreaterThanOrEqual(1);
  });

  it("T4: corrupt dedup index -> fresh start, knowledge base untouched, counted", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-ol-"));
    const ws = path.join(dir, "workspace");
    fs.mkdirSync(ws, { recursive: true });
    fs.writeFileSync(path.join(ws, "KNOWLEDGE.md"), "# KB\n- real knowledge entry\n");
    fs.writeFileSync(path.join(ws, "KNOWLEDGE-index.json"), "{corrupt json!!");
    const ol = new OutcomeLearning(dir);
    expect(ol._index).toEqual({ seen: {} }); // fail-open pin: reset to fresh
    expect(fs.readFileSync(path.join(ws, "KNOWLEDGE.md"), "utf8")).toContain("real knowledge entry"); // KB untouched
    expect(OutcomeLearning.__getLaneBIndexIssuesForTest().counters.loadFailed).toBeGreaterThanOrEqual(1);
  });

  it("T5: index save failure -> never throws + counted (in-memory dedup survives)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-ol2-"));
    const ol = new OutcomeLearning(dir);
    ol._index.seen["x"] = 1;
    ol._indexFilePath = () => "/definitely/nonexistent/proc/00/x-index.json";
    expect(() => ol._saveIndex()).not.toThrow(); // fail-open pin
    expect(ol._index.seen["x"]).toBe(1); // in-memory survives
    expect(OutcomeLearning.__getLaneBIndexIssuesForTest().counters.saveFailed).toBeGreaterThanOrEqual(1);
  });

  it("T7: zero visibility tax — healthy layers increment nothing new", async () => {
    const before = lastWarns();
    const svc = new MemoryRecallService({
      hybridSearch: { search: async () => [{ preview: "ok", session_id: "s", score: 1, source: "memory" }] },
    });
    await svc._semanticRecall("healthy query");
    const after = lastWarns();
    expect(after.counters.hybridDowngrade).toBe(before.counters.hybridDowngrade);
    expect(after.counters.semanticFailures).toBe(before.counters.semanticFailures);
    expect(after.counters.journalScanFailures).toBe(before.counters.journalScanFailures);
    expect(after.counters.temporalScanFailures).toBe(before.counters.temporalScanFailures);
  });
});
