// [launch-2 re-anchor 2026-12-20] agent-run-inner.js +10L (primeEmotionalTick() call before buildSystemPrompt — EMOTIONAL STATE section no longer lags one message) — pin re-verified green same-change per C771 刀3; no assertion flips.
// [w1219 re-anchor 2026-12-19] agent-run-inner.js +10L (setLastModelUsed() recorder right before the provider call) — pin re-verified green same-change per C771 刀3; no assertion flips.
"use strict";

/**
 * [A3 topics:compaction-recall] RED-FIRST test — V5 card must enter the
 * model's context when ACO compresses, carrying the resolvable span that
 * recall_original() needs.
 *
 * RED on main before 2026-11-23: agent-run-inner injected ONLY legacy
 * label/summary cards (no span), so grep of the merged context for a
 * recall pointer (fromIndex/toIndex + topicId) found nothing.
 * GREEN after: the v5 seam renders the archive card into the merge.
 */

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// The function under test is the real production flow fragment: run a fake
// "inner turn" far enough to reach the context-merge seam. We exercise the
// seam modules directly the way agent-run-inner composes them (same requires,
// same shapes) — but we assert on the REAL composition by reading
// agent-run-inner.js source and requiring its exact dependencies.
const SEAM = () => require("../../runtime/sdk/topic-card-v5-seam");
const MERGE = () => require("../../runtime/sdk/topic-context-merge");
const ACO = () => require("../../runtime/sdk/aco");
const HP = () => require("../../runtime/sdk/history-projection");
const PATHS = () => require("../../runtime/paths");

describe("A3 topics:compaction-recall — V5 card reaches the model context", () => {
  let tmp;
  let topicsRoot;
  const TOPIC_ID = "a3-red-first-topic";

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "a3-v5-"));
    topicsRoot = path.join(tmp, "topics");
    fs.mkdirSync(topicsRoot, { recursive: true });
    // Archive is maintained by other paths; seed it as they would.
    const msgs = [];
    const base = 1770000000000;
    for (let i = 0; i < 12; i++) {
      msgs.push({
        role: i % 2 === 0 ? "user" : "assistant",
        timestamp: base + i * 60000,
        content:
          i % 2 === 0
            ? `Turn ${i}: decided to adopt projection-based recall for topic arc ${i}`
            : `Reply ${i}: archived the decision at /src/runtime/sdk/aco.js line ${i}`,
      });
    }
    HP().appendToArchive(topicsRoot, TOPIC_ID, msgs);
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
    delete process.env.YOY_TOPIC_PROJECTION;
  });

  it("buildV5CardBlock returns a rendered card with the resolvable span (topicId + range)", () => {
    const block = SEAM().buildV5CardBlock({
      dataDir: tmp,
      topicContext: { id: TOPIC_ID, name: "A3 red-first" },
    });
    expect(typeof block).toBe("string");
    expect(block.length).toBeGreaterThan(0);
    // The span is what makes recall possible (Topic Card V5 design contract).
    expect(block).toContain(TOPIC_ID);
    expect(block).toContain("recall_original");
    expect(/from_index=\d+[^\n]*to_index=\d+/.test(block)).toBe(true);
  });

  it("RED->GREEN: when ACO compresses, the merged context contains the V5 span, not only label/summary", () => {
    // Compose the production shapes exactly as agent-run-inner does.
    const legacyCards = [{ label: "Prior Work", summary: "legacy shape, no span" }];
    const v5 = SEAM().buildV5CardBlock({
      dataDir: tmp,
      topicContext: { id: TOPIC_ID, name: "A3 red-first" },
    });
    // agent-run-inner (post-fix): v5 block prepended when didCompress.
    const contextSummary = "";
    const merged = MERGE().mergeTopicContext(legacyCards, v5 ? `${v5}\n${contextSummary}` : contextSummary);
    // RED on main: merged was built from legacyCards only → no span pointer.
    expect(merged).toContain(TOPIC_ID);
    expect(/from_index=\d+[^\n]*to_index=\d+/.test(merged)).toBe(true);
  });

  it("agent-run-inner.js wires the seam on the didCompress path (source-level contract)", () => {
    const src = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/agent-run-inner.js"), "utf8");
    // [#960-d re-anchor 2026-12-09] agent-run-inner.js +4L — the stream-loop ctx now
    // carries actionLedger + toolResultDigest (inputs of the with-work runtime-abort
    // hand-over in ./run-inner-catch-cascade.js). Content-only anchors below are
    // untouched by that addition: re-verified green in the same change per C771 刀3; no flips.
    expect(src).toContain("topic-card-v5-seam");
    expect(src).toMatch(
      /acoResult\.didCompress[\s\S]{0,200}buildV5CardBlock|buildV5CardBlock[\s\S]{0,200}acoResult\.didCompress/,
    );
  });

  it('fail-closed: no topic / no dataDir / empty archive → "" and the turn proceeds unchanged', () => {
    expect(SEAM().buildV5CardBlock({ dataDir: null, topicContext: { id: TOPIC_ID } })).toBe("");
    expect(SEAM().buildV5CardBlock({ dataDir: tmp, topicContext: null })).toBe("");
    expect(SEAM().buildV5CardBlock({ dataDir: tmp, topicContext: { id: "never-archived" } })).toBe("");
  });

  it("no double-write: the seam never appends to the archive", () => {
    const before = fs.readFileSync(path.join(topicsRoot, TOPIC_ID, "archive.jsonl"), "utf8");
    SEAM().buildV5CardBlock({ dataDir: tmp, topicContext: { id: TOPIC_ID } });
    const after = fs.readFileSync(path.join(topicsRoot, TOPIC_ID, "archive.jsonl"), "utf8");
    expect(after).toBe(before);
  });
});
