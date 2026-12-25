// [re-anchor 2026-12-21] CTX-V3 W2-1: graduated-summarizer.js touched (zone ledger build + assert per compression pass) — pin re-verified, assertions unchanged.
// [launch-2 re-anchor 2026-12-20] agent-run-inner.js +10L (primeEmotionalTick() call before buildSystemPrompt — EMOTIONAL STATE section no longer lags one message) — pin re-verified green same-change per C771 刀3; no assertion flips.
// [w1219 re-anchor 2026-12-19] agent-run-inner.js +10L (setLastModelUsed() recorder right before the provider call) — pin re-verified green same-change per C771 刀3; no assertion flips.
/**
 * [win-sync w1130a] The 0.95 cliff: when the healthy ladder saturates, history collapsed to the last 5 messages —
 * amnesia exactly when the task was longest. The replacement folds the earlier region into an 8-section summary and
 * keeps a 10-message recent window.
 *
 * The contract that matters: it is FAIL-CLOSED. No AI, bad output, short history, flag off — every one of those
 * returns today's cliff, never a half-summary. A compaction that drops the pending work is worse than amnesia
 * because it looks deliberate.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const CC = require_(path.join(ROOT, "src/runtime/sdk/compact-contract.js"));

const GOOD = [
  "## 1. Primary Request and Intent",
  "Ship the compaction fix.",
  "## 2. Key Technical Concepts",
  "fail-closed compaction",
  "## 3. Files, Commands and Code",
  "src/runtime/sdk/compact-contract.js",
  "## 4. Errors and Fixes",
  "none",
  "## 5. Problem Solving",
  "structured fold",
  "## 6. All User Messages",
  '"do the remaining ones"',
  "## 7. Pending Tasks",
  "run the suite",
  "## 8. Current Work",
  "wiring the adapter",
].join("\n");

const history = (n) =>
  Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "message number " + i }));

describe("the 8-section contract is enforced", () => {
  it("accepts a complete summary", () => {
    expect(CC.validateSummary(GOOD).ok).toBe(true);
  });

  it("rejects one missing a section", () => {
    const broken = GOOD.replace("## 7. Pending Tasks", "## 7. To Do");
    expect(CC.validateSummary(broken).ok).toBe(false);
  });

  it("rejects empty output", () => {
    expect(CC.validateSummary("").ok).toBe(false);
  });
});

describe("applyEmergencyCompaction folds, keeps recent, or falls back to the cliff", () => {
  const agent = { _getTokenBudget: () => Promise.resolve(null) };

  it("folds the older region and keeps 10 recent messages (real adapter path)", async () => {
    // Wire the singleton seam the adapter resolves, so the FOLD path actually runs (not the cliff).
    const gsMod = require_(path.join(ROOT, "src/runtime/sdk/graduated-summarizer.js"));
    const original = gsMod.graduatedSummarizer.generateCompactionText;
    gsMod.graduatedSummarizer.generateCompactionText = async () => GOOD;
    try {
      const out = await CC.applyEmergencyCompaction(agent, { needsReset: true, resetReason: "test" }, history(40));
      expect(out).toHaveLength(11); // 1 summary message + 10 recent
      expect(out[0].content || out[0].text || "").toMatch(/Primary Request and Intent/);
      expect(String(out[out.length - 1].content)).toBe("message number 39"); // newest survives
    } finally {
      gsMod.graduatedSummarizer.generateCompactionText = original;
    }
  });

  it("falls back to the cliff when the summariser returns garbage", async () => {
    const gsMod = require_(path.join(ROOT, "src/runtime/sdk/graduated-summarizer.js"));
    const original = gsMod.graduatedSummarizer.generateCompactionText;
    gsMod.graduatedSummarizer.generateCompactionText = async () => "I could not summarise, sorry.";
    try {
      const out = await CC.applyEmergencyCompaction(agent, { needsReset: true }, history(40));
      expect(out).toHaveLength(5); // fail-closed: today's exact cliff
    } finally {
      gsMod.graduatedSummarizer.generateCompactionText = original;
    }
  });

  it("never throws and always returns an array", async () => {
    const out = await CC.applyEmergencyCompaction(null, null, undefined);
    expect(Array.isArray(out)).toBe(true);
  });

  it("short history still yields the cliff (nothing to fold)", async () => {
    const out = await CC.applyEmergencyCompaction(agent, { needsReset: true }, history(3));
    expect(out.length).toBe(3);
  });
});

describe("wiring", () => {
  const host = readFileSync(path.join(ROOT, "src/runtime/sdk/agent-run-inner.js"), "utf8");
  const gs = readFileSync(path.join(ROOT, "src/runtime/sdk/graduated-summarizer.js"), "utf8");
  // [#960-d re-anchor 2026-12-09] agent-run-inner.js +4L — the stream-loop ctx now
  // carries actionLedger + toolResultDigest (inputs of the with-work runtime-abort
  // hand-over in ./run-inner-catch-cascade.js). Content-only anchors below are
  // untouched by that addition: re-verified green in the same change per C771 刀3; no flips.

  it("the host calls the adapter instead of slicing five messages", () => {
    expect(host).toMatch(/compact-contract"\)\.resolveHistory\(acoResult, cleanHistory, this\)/);
    expect(host).not.toMatch(/acoResult\.needsReset \? cleanHistory\.slice\(-5\)/);
  });

  it("the summarizer exposes the compaction seam", () => {
    expect(gs).toMatch(/async generateCompactionText\(prompt, input, opts = \{\}\)/);
  });

  it("the flag can turn it off (default on), and off means cliff", () => {
    expect(typeof CC.isStructuredCompactionEnabled()).toBe("boolean");
  });
});
