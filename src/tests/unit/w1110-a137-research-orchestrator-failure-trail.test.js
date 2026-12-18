/**
 * W1110-A137 — "the research pipeline degraded in total silence"
 *
 * research-orchestrator.js had two EMPTY catch blocks, both on paths that decide
 * whether the user is told the answer is thinner than advertised:
 *
 *   1. _emit() L96 — the onProgress callback throws. 14 call sites, every research
 *      run hits it. The UI stops receiving progress events and looks hung, while
 *      nothing in any log says the callback died. Later _emit calls still try.
 *   2. _reSearchGaps() L581 — a gap re-search throws. The gap is skipped, its
 *      learnings vanish, and the report is still emitted as if coverage were
 *      complete. Silent coverage loss is the worst failure mode for a research
 *      product: the answer looks authoritative and is simply narrower.
 *
 * Contract pinned here:
 *   A137-1  a throwing onProgress is reported AND never breaks the pipeline
 *   A137-2  …but only ONCE per process — this is the per-run hot path
 *   A137-3  happy path stays silent (noise floor = 0 warns) and args pass through
 *   A137-4  a hostile thrown object is never inspected (no throw inside handler)
 *   A137-5  a failed gap re-search is reported with the gap description
 *   A137-6  repeated gap failures count up while still warning only once
 *   A137-7  surviving gaps still contribute their learnings (no all-or-nothing)
 *
 * Hermetic: ResearchEngine is stubbed through the require cache. No network,
 * no real LLM, no real search.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const nodeRequire = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ORCH_PATH = path.resolve(__dirname, "../../runtime/research-orchestrator.js");
const ENGINE_PATH = path.resolve(__dirname, "../../runtime/research-engine.js");

let warns = [];
let warnSpy;

/**
 * Fresh module instance per test → module-scope counters reset, so the
 * warn-once contract can be asserted on the FIRST call every time.
 * engineImpl lets a test decide whether a gap re-search throws.
 */
function freshOrchestrator(engineImpl) {
  delete nodeRequire.cache[ORCH_PATH];
  nodeRequire.cache[ENGINE_PATH] = {
    id: ENGINE_PATH,
    filename: ENGINE_PATH,
    loaded: true,
    exports: {
      ResearchEngine: class StubResearchEngine {
        async research() {
          return engineImpl
            ? engineImpl()
            : { learnings: ["stub learning that is long enough to survive"], sources: ["https://example.test/a"] };
        }
      },
    },
  };
  return nodeRequire(ORCH_PATH).ResearchOrchestrator;
}

const noopDeps = () => ({
  llmCall: async () => ({}),
  webSearch: async () => [],
  webFetch: async () => "",
});

beforeEach(() => {
  warns = [];
  warnSpy = vi.spyOn(console, "warn").mockImplementation((...a) => {
    warns.push(a.map((x) => (x && x.message) || String(x)).join(" "));
  });
});

afterEach(() => {
  warnSpy.mockRestore();
  delete nodeRequire.cache[ORCH_PATH];
  delete nodeRequire.cache[ENGINE_PATH];
});

describe("W1110-A137 research-orchestrator failure trail", () => {
  it("A137-1: a throwing onProgress is reported and never breaks the pipeline", () => {
    const Orchestrator = freshOrchestrator();
    const orch = new Orchestrator({
      ...noopDeps(),
      onProgress: () => {
        throw new Error("ui-callback-boom");
      },
    });

    expect(() => orch._emit("decomposing", { query: "q" })).not.toThrow();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("[research-orchestrator]");
    expect(warns[0]).toContain("onProgress");
    expect(warns[0]).toContain("decomposing");
  });

  it("A137-2: repeated onProgress throws warn only once (per-run hot path)", () => {
    const Orchestrator = freshOrchestrator();
    const orch = new Orchestrator({
      ...noopDeps(),
      onProgress: () => {
        throw new Error("persistent-boom");
      },
    });

    for (let i = 0; i < 14; i += 1) orch._emit("researching", { i });
    expect(warns).toHaveLength(1); // not 14 — a dead UI callback must not flood
    expect(warns[0]).toContain("只 warn 一次");
  });

  it("A137-3: happy path is silent and forwards event + payload unchanged", () => {
    const Orchestrator = freshOrchestrator();
    const seen = [];
    const orch = new Orchestrator({
      ...noopDeps(),
      onProgress: (evt, data) => seen.push([evt, data]),
    });

    orch._emit("complete", { ok: true });
    expect(warns).toHaveLength(0); // noise floor
    expect(seen).toEqual([["complete", { ok: true }]]);
  });

  it("A137-4: a hostile thrown object is never inspected inside the handler", () => {
    const Orchestrator = freshOrchestrator();
    const hostile = {
      get message() {
        throw new Error("getter-boom");
      },
      get stack() {
        throw new Error("stack-boom");
      },
    };
    const orch = new Orchestrator({
      ...noopDeps(),
      onProgress: () => {
        throw hostile;
      },
    });

    expect(() => orch._emit("start", {})).not.toThrow();
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("onProgress");
  });

  it("A137-5: a failed gap re-search is reported with the gap description", async () => {
    const Orchestrator = freshOrchestrator(() => {
      throw new Error("engine-boom");
    });
    const orch = new Orchestrator(noopDeps());
    const stats = {};

    const out = await orch._reSearchGaps(
      [{ description: "missing regulatory timeline", searchQuery: "reg timeline" }],
      { breadth: 2, depth: 1 },
      stats,
    );

    expect(out).toEqual({ learnings: [], sources: [] }); // still never throws
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("gap 補研究失敗");
    expect(warns[0]).toContain("missing regulatory timeline");
    expect(stats.gapReSearchFailures).toBe(1);
  });

  it("A137-6: repeated gap failures count up while warning only once", async () => {
    const Orchestrator = freshOrchestrator(() => {
      throw new Error("engine-boom");
    });
    const orch = new Orchestrator(noopDeps());
    const stats = {};

    await orch._reSearchGaps(
      [
        { description: "gap-a", searchQuery: "a" },
        { description: "gap-b", searchQuery: "b" },
      ],
      { breadth: 2, depth: 1 },
      stats,
    );

    expect(warns).toHaveLength(1); // warn-once per process
    expect(stats.gapReSearchFailures).toBe(2); // …but every loss is counted
  });

  it("A137-7: surviving gaps still contribute learnings (no all-or-nothing)", async () => {
    let call = 0;
    const Orchestrator = freshOrchestrator(() => {
      call += 1;
      if (call === 1) throw new Error("first-gap-boom");
      return { learnings: ["second gap learning, long enough"], sources: ["https://example.test/b"] };
    });
    const orch = new Orchestrator(noopDeps());
    const stats = {};

    const out = await orch._reSearchGaps(
      [
        { description: "gap-a", searchQuery: "a" },
        { description: "gap-b", searchQuery: "b" },
      ],
      { breadth: 2, depth: 1 },
      stats,
    );

    expect(out.learnings).toHaveLength(1);
    expect(out.learnings[0].fromGapResearch).toBe(true);
    expect(out.sources).toEqual(["https://example.test/b"]);
    expect(stats.gapReSearchFailures).toBe(1);
    expect(warns).toHaveLength(1);
  });
});
