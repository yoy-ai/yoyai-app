"use strict";
// [W5l m-579173a6] amazon (Bedrock) — transport wiring tests
// Evidence: live wire probes 2026-10-23 (see provider-tuning evidenceLog)

/* eslint-disable no-undef */
// test come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)
const assert = require("node:assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const { getEndpointForProvider } = require(path.join(ROOT, "src/ai/engine-helpers.js"));
const { PROVIDER_TUNING, buildTuningParams } = require(path.join(ROOT, "src/ai/provider-tuning.js"));

test("W5l T1: amazon endpoint wired to Bedrock OpenAI-compatible path (wire-probe evidence)", () => {
  const ep = getEndpointForProvider("amazon");
  assert.ok(ep.includes("bedrock-runtime"), `endpoint should hit bedrock-runtime, got: ${ep}`);
  assert.ok(
    ep.includes("/openai/v1/chat/completions"),
    "should use the OpenAI-compatible layer, not native /invoke (SigV4)",
  );
});

test("W5l T2: amazon is in the OpenAI tool loop (agent-capable)", () => {
  // indirect assertion via buildTuningParams not throwing + tuning entry shape
  const entry = PROVIDER_TUNING["amazon"];
  assert.ok(entry, "amazon tuning entry must exist");
  assert.equal(entry.transport, "openai-compatible");
  assert.ok(entry.defaultsVerified.toolLoop === true, "toolLoop verified");
});

test("W5l T3: buildTuningParams returns {} for amazon (documented-absence — no pins without primary source)", () => {
  const params = buildTuningParams("amazon", "amazon-nova-micro", [], false);
  assert.deepEqual(params, {}, "no parameter pins until AWS primary docs verified");
});

test("W5l T4: buildTuningParams for amazon with tools still {} — tool_choice/effort NOT pinned (unverified surface)", () => {
  const params = buildTuningParams("amazon", "amazon-nova-pro", [{ type: "function", function: { name: "x" } }], true);
  assert.deepEqual(params, {});
});
