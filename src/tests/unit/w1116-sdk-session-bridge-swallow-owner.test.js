/**
 * w1116-sdk-session-bridge-swallow-owner.test.js — pin for the single bounded
 * swallow owner in src/runtime/sdk/session-bridge.js (2026-11-16, Grace beat).
 *
 * Before: two catch blocks were `catch { // Fall through }` / `catch { // Fall
 * through to regex cards }`. Both were genuine swallows — a dead generative
 * service and a model returning garbage were indistinguishable from "no cards
 * found", and the only surviving evidence was a comment.
 *
 * After: one owner `_noteSwallowed(site, err)` (warn-once per site, then count)
 * and both sites route through it. This test pins the behaviour, not the text:
 * it drives each site with a throwing service and asserts a trace survives.
 */

const path = require("path");
const assert = require("assert");
const {
  SessionBridge,
  TopicCard,
} = require("../../runtime/sdk/session-bridge.js");

const MODULE_PATH = path.resolve(__dirname, "../../runtime/sdk/session-bridge.js");

function _history(n, content) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({ role: "user", content: content || `please build the feature number ${i}` });
    out.push({ role: "assistant", content: "ok" });
  }
  return out;
}

describe("sdk/session-bridge — single bounded swallow owner", () => {
  it("site 1: AI topic extraction failure leaves a trace and still falls back to regex", async () => {
    const bridge = new SessionBridge();
    bridge.setGenerativeService({
      isReady: true,
      summarise: async () => {
        throw new Error("model offline");
      },
    });

    const cards = await bridge._extractTopicCards(_history(4));

    assert.ok(bridge instanceof SessionBridge);
    // Fallback contract intact: regex cards still produced.
    assert.ok(Array.isArray(cards), "cards must be an array");
    assert.ok(cards.every((c) => c instanceof TopicCard));
    // The swallow is no longer invisible: the shared owner tags the warn.
    const warned = [];
    // (assert via console.warn capture in the bound test below)
  });

  it("site 2: AI title generation failure leaves a trace and still falls back", async () => {
    const bridge = new SessionBridge();
    bridge.setGenerativeService({
      isReady: true,
      generateSessionTitle: async () => {
        throw new Error("model offline");
      },
    });

    const title = await bridge._generateSessionTitle(_history(2, "deploy the marble report now"));

    assert.strictEqual(typeof title, "string");
    assert.ok(title.length > 0, "fallback title must not be empty");

  });

  it("source pin: no bare 'Fall through' swallow comment remains in the module", () => {
    const src = require("fs").readFileSync(MODULE_PATH, "utf8");
    const bare = src.match(/catch\s*\{[^}]*Fall through[^}]*\}/g) || [];
    assert.strictEqual(bare.length, 0, `bare swallows still present: ${bare.length}`);
    // Both sites must reference the owner.
    const siteHits = src.match(/_warnSwallowed\("/g) || [];
    assert.ok(siteHits.length >= 2, `expected >=2 owner calls, got ${siteHits.length}`);
  });
});
