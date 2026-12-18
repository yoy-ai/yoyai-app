// [W410 2026-11-12] Regression pin — vector-index starvation (see memories/
// vector-index-starvation-rootcause-20261112.json).
//
// Why this exists: DCIPureMemory was rebuilt ~30×/day (hot restarts, specialist
// wiring). Every rebuild ran `new DCISemantic()` — a FRESH _embedBuffer with
// _table=null until its init raced, while the RAM governor re-bound to the
// newest instance. store.setSemantic() handed the store whichever instance ITS
// init saw, so turns queued into buffers nobody drained, or never queued at
// all (_writeReady() false on an un-init'd instance). Measured: lance tables
// dci_conversations/dci_lessons stalled from 2026-08-23 (mtime frozen 50 days)
// while corpus JSONL stayed healthy — data safe, index starved, semantic
// recall silently degraded to keyword fallback. Fleet-wide (Brian 11-06,
// Charles 11-01, Eric 10-17).
//
// The fix: one process-wide semantic singleton. This test makes instance
// sharing across DCIPureMemory rebuilds a hard, visible contract.

import { describe, expect, it } from "vitest";

describe("[W410] vector-starvation — semantic singleton across DCIPureMemory rebuilds", () => {
  it("two DCIPureMemory instances share the SAME DCISemantic instance", async () => {
    const { DCIPureMemory } = await import("../../memory-dci-pure/index.js");
    const a = new DCIPureMemory("/tmp/w410-test-a");
    const b = new DCIPureMemory("/tmp/w410-test-b");
    // Before W410 these were two distinct DCISemantic objects — the rebuild
    // orphaned the old buffer and the store kept writing through a stale one.
    expect(a._semantic).toBe(b._semantic);
  });

  it("the shared instance survives garbage-collecting a memory system (rebuild semantics)", async () => {
    const { DCIPureMemory } = await import("../../memory-dci-pure/index.js");
    const first = new DCIPureMemory("/tmp/w410-test-c");
    const semanticFromFirst = first._semantic;
    // Simulate a hot restart: drop the reference, force GC pressure, rebuild.
    // (global.localEmbedder etc. are untouched — we only assert identity.)
    let rebuilt = null;
    for (let i = 0; i < 50; i++) {
      rebuilt = new DCIPureMemory("/tmp/w410-test-c");
      if (rebuilt._semantic !== semanticFromFirst) {
        // Fail fast with a useful message instead of awaiting the loop end.
        expect(rebuilt._semantic, `rebuild #${i} lost the shared semantic`).toBe(semanticFromFirst);
      }
    }
    expect(rebuilt._semantic).toBe(semanticFromFirst);
  });
});
