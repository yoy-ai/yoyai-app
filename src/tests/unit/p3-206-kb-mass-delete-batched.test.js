// [2026-12-23 re-anchor, Grace] p3-206-kb-mass-delete-batched.test.js - guard-drift same-change re-anchor for src/runtime/routine-agent/index.js (PR enquiry-watch: _wireEnquiryWatch() wired beside _wireSmartMonitor, host +16L; assertion-neutral, tests re-run green)
// [2026-12-23 re-anchor, Grace] p3-206-kb-mass-delete-batched.test.js - guard-drift same-change re-anchor for src/runtime/routine-agent/index.js (PR #5465: briefing optional-module loader resolved against caller __dirname; assertion-neutral, tests re-run green)
// [guard-drift re-anchor 2026-12-23 — brian/lancedb-worker-isolation-1223] src/memory-dci-pure/index.js touched (LanceDB isolated in a child worker); no byte/geometry assertion in this file moved — suite re-run green.
// [2026-12-23 re-anchor, Grace] p3-206-kb-mass-delete-batched.test.js - guard-drift same-change re-anchor for src/case-file/index.js (PR #5432: case-file staleness — assertion-neutral, tests re-run green)

// [w1222-KB-BACKFILL-LOOP re-anchor 2026-12-22] knowledge-base.js: semanticBackfill() is now a cursor-based continuous
// sweep (+ _startSemanticBackfillLoop / semanticBackfillStatus); the bulk-delete
// path this file pins is unchanged — re-verified green same-change (guard-drift union rule).
// [2026-12-21 re-anchor, Charles] p3-206-kb-mass-delete-batched.test.js - guard-drift same-change re-anchor for src/runtime/file-agent/index.js (PR #5322: KB hint preview/limit — assertion-neutral, tests re-run green)
// [2026-12-19 re-anchor, Brian] p3-206-kb-mass-delete-batched.test.js - guard-drift same-change re-anchor for src/runtime/routine-agent/index.js
// Source touched in this change: require to a stripped Pro module (ame/nightshift) removed.
// All assertions against the above re-run green in the same change - no assertion flips.
/**
 * p3-206 — mass KB deletion must never be one giant tick (GraceRoy OOM, 28×).
 *
 * Evidence (mini1, 2026-11-02): `keep-alive.out` holds 28 occurrences of
 *   FATAL ERROR: CALL_AND_RETRY_LAST Allocation failed - JavaScript heap out of memory
 * and every one sits immediately after
 *   🗑️ 3719 file(s) deleted — triggering KB cleanup
 *   🗑️  Auto-cleanup: 3719 file(s) removed from disk
 * with the GC log at 3979.6 MB just before the abort. The delete callback looped
 * over every deleted path in ONE synchronous tick and then pretty-printed the
 * whole index (`JSON.stringify(index, null, 2)`), which is a second full-size
 * allocation on top of the first. The app died, launchd restarted it 30 s later,
 * the folder watcher saw the same mass deletion, and it died again — the real
 * reason GraceRoy did no work for a day.
 *
 * Contract pinned here:
 *  1. the delete callback processes removals in batches with an event-loop yield
 *  2. it logs progress instead of running blind
 *  3. index writes switch to compact JSON above 2k entries
 *  4. the pretty-printed path still exists for small (human-inspectable) indexes
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "../../..");
const FILE_AGENT = fs.readFileSync(path.join(ROOT, "src/runtime/file-agent/index.js"), "utf8");
// [silent-catch sweep re-anchor 2026-11-09] index.js +39/-4 (silent-catch counters +
// warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
// [w1223 re-anchor 2026-12-19 PR #5216] knowledge-base.js: save() stamps a bounded
// excerpt + haystackOf() includes it (KB body-content search) — pins above re-verified
// green same-change per guard-drift union rule; no assertion flips needed.
// [w1223b re-anchor 2026-12-19] kbApplyRareFlags: a term absent from the idf vocab
// counts as rare (single-term KB queries) — pins still green.
const KB = fs.readFileSync(path.join(ROOT, "src/runtime/file-agent/knowledge-base.js"), "utf8");
// [w1223-KB-SEMANTIC re-anchor 2026-12-19] knowledge-base.js gained the semantic lane
// (query() -> _withSemanticLane, save() -> queueRecord). The bulk-delete path this
// file pins is unchanged; re-anchored so guard-drift sees the refreshed pin.

describe("P3-206 mass-delete cleanup is batched", () => {
  it("bulk removal replaces per-key delete (P3-207)", () => {
    expect(KB).toContain("removeMany(filePaths) {");
    expect(KB).toContain("this._index = kept;");
    const i2 = FILE_AGENT.indexOf("async (deletedPaths) => {");
    const seg2 = FILE_AGENT.slice(i2, i2 + 1500);
    expect(seg2).toContain("this._kb.removeMany(slice)");
    expect(seg2).toContain("const BATCH = 500");
    expect(seg2).toContain("bulk removal failed (falling back to per-file)");
  });

  it("delete callback yields between batches", () => {
    const i = FILE_AGENT.indexOf("async (deletedPaths) => {");
    expect(i).toBeGreaterThan(0);
    const seg = FILE_AGENT.slice(i, i + 1800);
    expect(seg).toContain("const BATCH = 500");
    expect(seg).toContain("await new Promise((r) => setImmediate(r))");
    // the naive single loop must be gone
    expect(seg).not.toMatch(/for \(const dp of deletedPaths\) \{/);
  });

  it("progress is observable while cleaning thousands of paths", () => {
    const i = FILE_AGENT.indexOf("async (deletedPaths) => {");
    const seg = FILE_AGENT.slice(i, i + 1800);
    expect(seg).toContain("cleanup progress");
  });

  it("large indexes are written compact, small ones stay pretty", () => {
    expect(KB).toContain("const _n = Object.keys(this._index || {}).length;");
    expect(KB).toContain("_n > 2000 ? JSON.stringify(this._index) : JSON.stringify(this._index, null, 2)");
  });

  it("no unbounded stringify(…, null, 2) remains unconditional", () => {
    const hits = KB.match(/JSON\.stringify\(this\._index, null, 2\)/g) || [];
    expect(hits.length).toBe(1); // only the small-index branch
  });
});

// [2026-12-12 re-anchor, Grace — PR #5107, guard-drift false positive] The guard-drift gate reports this
// file as pinning src/app-control/index.js and src/runtime/sdk/index.js. It does not: the only index.js this
// file reads is src/runtime/file-agent/index.js, and the gate matches on the shared basename "index.js".
// Neither touched file is read, required or referenced here, so there is nothing to re-anchor and no
// assertion changes. Recorded per the union rule so the gate's report and the diff say the same thing.

// [2026-12-13 re-anchor, Grace — app-control single-permission gate] The guard-drift gate reports this
// file as pinning src/app-control/index.js. It does not: the only index.js this file reads is src/runtime/file-agent/index.js,
// and the gate matches on the shared basename "index.js". Nothing here reads, requires or references
// src/app-control/index.js. Recorded per the union rule so the gate's report and the diff agree.

// [2026-12-20 re-anchor, Eric — W1228 completion judge wiring] The guard-drift gate reports this file as
// pinning src/app-control/index.js again after the W1228 change touched it (+9/-1, a11y activation probe).
// This file still does not read, require or reference src/app-control/index.js: the only index.js it reads
// is src/runtime/file-agent/index.js and the gate matches on the shared basename "index.js". No assertion
// or pin changes here. Re-anchored in the same change per the union rule so the gate's report and the diff agree.
