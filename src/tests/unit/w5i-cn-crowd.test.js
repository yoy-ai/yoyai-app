/**
 * w5i-cn-crowd.test.js — W5i m-579173a6 CN crowd (doubao / ernie /
 * hunyuan / stepfun-plan), evidence pass 2026-10-23:
 *
 *  1. REGISTRY: all four get documented-absence entries — official params
 *     pages (volcengine Ark, qianfan v2, tencent cloud 111007, stepfun
 *     platform) are ALL SPA-shelled; per the mission evidence bar
 *     (w5b/w5g precedent) NOTHING is pinned without a primary source.
 *  2. DEAD-WIRE FIX: stepfun-plan was MISSING from ENDPOINTS (every request
 *     silently fell back to api.openai.com — same bug class as the W5h
 *     cerebras/together fix). All four were also missing from
 *     TOOL_PROVIDERS_OPENAI (keyless fallback path). Both fixed here.
 *  3. W6 flags preserved in w5i-research-facts.json: PLAN.md's "meta 5 /
 *     yi 5" are audit-era leftovers — meta/yi have ZERO registry presence.
 */
"use strict";
const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)
const fs = require("node:fs");
const path = require("node:path");

const { PROVIDER_TUNING, getProviderTuning, buildTuningParams } = require("../../ai/provider-tuning");
const helpers = require("../../ai/engine-helpers");

const CN_CROWD = ["doubao", "ernie", "hunyuan", "stepfun-plan"];

describe("[W5i] CN crowd registry entries", () => {
  it("all four providers have explicit tuning entries", () => {
    for (const p of CN_CROWD) assert.ok(PROVIDER_TUNING[p], `missing entry: ${p}`);
  });

  it("entries are documented-absence — no wire pins (SPA-unreadable params)", () => {
    for (const p of CN_CROWD) {
      const t = PROVIDER_TUNING[p];
      assert.strictEqual(t.defaultsVerified.paramsTable, "SPA-unreadable", `${p}`);
      assert.strictEqual(t.defaultsVerified.toolLoop, "openai-compat", `${p}`);
      assert.strictEqual(t.toolTurnReasoningEffort, undefined, `${p} must not pin effort`);
      assert.strictEqual(t.toolTurnTemperature, undefined, `${p} must not pin temperature`);
      assert.strictEqual(t.preservedThinking, undefined, `${p} must not pin preservedThinking`);
      assert.strictEqual(t.streamOptionsIncludeUsage, undefined, `${p} must not pin usage`);
    }
  });

  it("getProviderTuning resolves all four (no undefined leak)", () => {
    for (const p of CN_CROWD) assert.ok(getProviderTuning(p), `getProviderTuning(${p}) undefined`);
  });

  it("buildTuningParams returns {} — byte-identical wire for all four", () => {
    for (const p of CN_CROWD) {
      assert.deepStrictEqual(buildTuningParams(p, "any-model", true, false), {}, p);
    }
  });
});

describe("[W5i] dead-wire fix — endpoints + tool loop", () => {
  it("stepfun-plan → official Step Plan endpoint (was silent api.openai.com fallback)", () => {
    assert.match(helpers.getEndpointForProvider("stepfun-plan"), /api\.stepfun\.ai\/step_plan\/v1\/chat\/completions/);
  });

  it("doubao → volcengine Ark v3", () => {
    assert.match(helpers.getEndpointForProvider("doubao"), /ark\.cn-beijing\.volces\.com\/api\/v3/);
  });

  it("ernie → qianfan v2", () => {
    assert.match(helpers.getEndpointForProvider("ernie"), /qianfan\.baidubce\.com\/v2/);
  });

  it("hunyuan → tencent OpenAI-compat v1", () => {
    assert.match(helpers.getEndpointForProvider("hunyuan"), /api\.hunyuan\.cloud\.tencent\.com\/v1/);
  });

  it("all four in the OpenAI tool loop (was: keyless fallback)", () => {
    // [u274 f1756] seam-2 lifted TOOL_PROVIDERS_* into engine-helpers-capabilities.js;
    // read the union so this assertion still tracks the const wherever the lineage holds it.
    const src =
      fs.readFileSync(path.join(__dirname, "../../..", "src/ai/engine-helpers.js"), "utf8") +
      "\n" +
      fs.readFileSync(path.join(__dirname, "../../..", "src/ai/engine-helpers-capabilities.js"), "utf8");
    const m = src.match(/TOOL_PROVIDERS_OPENAI = \[([\s\S]*?)\];/); // note: up to ]; — inline [W5x] comments contain ] and would truncate a lazy \]
    const list = m ? (m[1].match(/"([^"]+)"/g) || []).map((s) => s.replace(/"/g, "")) : [];
    for (const p of CN_CROWD) assert.ok(list.includes(p), `${p} not in tool loop`);
  });
});
