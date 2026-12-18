/**
 * fay-registry-maxoutput-ceiling.test.js — a model must never advertise more
 * output tokens than its whole context window can hold.
 *
 * WHY THIS EXISTS (measured 2026-12-13 on origin/main b5a5a9c4f)
 *   cerebras/gpt-oss-20b shipped with:
 *
 *     contextWindow: 8192
 *     maxOutput:     16384      <-- 2x the entire context window
 *
 *   That is a self-contradicting config: the request ceiling is larger than the
 *   budget it is spent from, so any client that honours maxOutput can be driven
 *   straight past the model's context limit. It is also an order-of-magnitude
 *   outlier against every other Cerebras entry on the SAME provider:
 *
 *     gpt-oss-120b          ctx=131072  maxOut=16384
 *     qwen-3.8-27b          ctx=131072  maxOut=16384
 *     qwen-3-235b-a22b      ctx=128000  maxOut=8192
 *     llama3.1-8b           ctx=128000  maxOut=4096
 *     gpt-oss-20b           ctx=  8192  maxOut=16384   <-- offender
 *
 *   8192 is a truncated 131072 (the leading "131" was dropped), and gpt-oss
 *   models are 131k-context models (OpenAI gpt-oss release notes; Cerebras
 *   gpt-oss-120b = 131k, as the sibling entry already records).
 *
 *   validateRegistry() returned 0 errors and 77 warnings on this registry —
 *   it does NOT check maxOutput against contextWindow at all, so this shipped
 *   to yoy-ai/registry and the China mirror with no gate able to see it.
 *
 *   Per precedent (fay-registry-capability-vocabulary.test.js) this test pins
 *   the shipped DATA to the invariant instead of raising a warning's severity,
 *   so a red main can never come from a pre-existing advisory.
 *
 * INVARIANTS
 *   M1 no shipped copy may carry maxOutput > contextWindow (both positive).
 *   M2 the specific repaired entry keeps the canonical 131072, matching its
 *      gpt-oss-120b sibling — this is a truncation fix, not a capability loss.
 *   M3 the registry still validates clean (0 errors) after the repair.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const readJSON = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), "utf8"));

// Both on-disk copies the runtime can read (truth file + legacy duplicate).
const COPIES = ["src/ai/ai-model-registry.json", "src/ai-model-registry.json"];

const { validateRegistry } = require("../../ai/registry-schema.js");

function eachModel(reg) {
  const out = [];
  for (const [pid, p] of Object.entries((reg && reg.providers) || {})) {
    for (const [mid, m] of Object.entries((p && p.models) || {})) {
      out.push({ id: pid + "/" + mid, m });
    }
  }
  return out;
}

const isPosNum = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;

describe("registry maxOutput ceiling", () => {
  it.each(COPIES)("M1: %s never advertises maxOutput > contextWindow", (rel) => {
    const offenders = [];
    for (const { id, m } of eachModel(readJSON(rel))) {
      const cw = m && m.contextWindow;
      const mo = m && m.maxOutput;
      if (isPosNum(cw) && isPosNum(mo) && mo > cw) {
        offenders.push(id + " contextWindow=" + cw + " maxOutput=" + mo);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("M2: gpt-oss-20b keeps its canonical 131072 context, matching its sibling", () => {
    const reg = readJSON(COPIES[0]);
    const cerebras = reg.providers.cerebras;
    const m = cerebras.models["gpt-oss-20b"];
    expect(m.contextWindow).toBe(131072);
    // Same provider, same gpt-oss family: the sibling is the internal reference.
    expect(cerebras.models["gpt-oss-120b"].contextWindow).toBe(m.contextWindow);
    // The output ceiling must still fit inside the window it is spent from.
    expect(m.maxOutput).toBeLessThanOrEqual(m.contextWindow);
    // A truncation repair must not downgrade the advertised output ceiling.
    expect(m.maxOutput).toBe(16384);
  });

  it("M3: shipped registry still validates with zero errors", () => {
    const r = validateRegistry(readJSON(COPIES[0]));
    expect((r.errors || []).map((e) => e.path || e.msg || String(e))).toEqual([]);
  });
});
