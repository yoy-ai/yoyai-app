import { readFileSync as _sdkRead } from "node:fs";
/**
 * r143 — thinking-depth reset must cover the LIVE flag.
 *
 * WHY THIS EXISTS
 *   providers.js keeps two flags:
 *     _zaiThinkingDepth    — written by setZaiThinkingDepth(), read ONLY by
 *                            _createZaiFetch(), which nothing calls (dead).
 *     _compatThinkingDepth — written by setCompatThinkingDepth(), read by
 *                            _createCompatThinkingFetch(), which IS attached
 *                            (providers.js:611 / :829) whenever the provider
 *                            declares a thinking type.
 *
 *   buildProviderOptions() returns `undefined` immediately on `!depth`
 *   (provider-options.js:8), so a plain request never calls
 *   setCompatThinkingDepth(..., 0). Therefore the ONLY place that can clear the
 *   live flag is the post-call reset in agent.js — which used to be gated to
 *   zai/zai-coding AND called the dead setter. Net effect: one Think request
 *   left _compatThinkingDepth > 0 forever, and every later plain request on a
 *   compat provider (deepseek/mistral/groq/minimax/x-ai/qwen-coding/zai) still
 *   had `thinking` injected into its body — silent latency + token cost on a
 *   request the user asked to be cheap.
 *
 * SCOPE — what this test does NOT prove (scope.doesNotProve)
 *   1. It is a source-contract test: it proves the reset is present, unconditional
 *      and aimed at the live setter. It does not spin a live HTTP call.
 *   2. It does not prove each provider's server honours the injected param; that
 *      is the provider's contract, not ours.
 *   3. It does not prove depth is reset on the throwing path — the reset sits
 *      after a successful await; an aborted call can still strand the flag.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

// [P3-197+u264 2026-11-04] Pin union: the u264 seam split lifted the run body out
// of agent.js / agent-run-inner.js into run-inner-*.js, stream-*.js and friends.
// Pins must read the whole pipeline or they fail on code that merely moved.
const _sdkNames = [
  "agent.js",
  "agent-run-inner.js",
  "run-inner-catch-cascade.js",
  "run-inner-catch-tail.js",
  "run-inner-exhausted-error.js",
  "run-inner-post-response.js",
  "run-inner-prepare-step.js",
  "run-inner-provider-reset-task-card.js",
  "run-inner-request-preamble.js",
  "run-inner-stop-when.js",
  "run-inner-stream-success.js",
  "stream-delta-consume.js",
  "stream-timers-consume.js",
  "stream-leak-guard.js",
  "recall-orchestrator.js",
  "token-accounting.js",
  "lesson-search.js",
  "memory-recall.js",
  "completion-gate.js",
  "abort-gate.js",
  "turn-resume.js",
  "task-card-gate.js",
  "progress-watchdog.js",
  "dci-mem-block.js",
  "system-prompt-assembly.js",
  "secret-masking.js",
  "stream-error-normalizer.js",
  "output-limit-truncation.js",
];
// _sdkRead comes from the explicit node:fs import at the top of this file
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(new URL("../../runtime/sdk/" + f, import.meta.url), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.resolve(__dirname, "../../..");
const AGENT = path.join(ROOT, "src/runtime/sdk/agent.js");
const AGENT_RI = path.join(ROOT, "src/runtime/sdk/agent-run-inner.js"); // [u209 split]
const readAgent = () => sdkUnion(); // [u209 split] union
const PROVIDERS = path.join(ROOT, "src/runtime/sdk/providers.js");
const OPTIONS = path.join(ROOT, "src/runtime/sdk/provider-options.js");

const agentSrc = readAgent();
const providersSrc = fs.readFileSync(PROVIDERS, "utf8");
const optionsSrc = fs.readFileSync(OPTIONS, "utf8");

describe("r143 thinking-depth reset", () => {
  it("P1: the live flag is the one the attached wrapper reads; the zai flag is write-only", () => {
    // the attached wrapper gates on _compatThinkingDepth
    expect(providersSrc).toMatch(/_compatThinkingDepth > 0/);
    // _zaiThinkingDepth is assigned but never used as a gate => it is inert
    const readGates = providersSrc.match(/_zaiThinkingDepth\s*>/g) || [];
    expect(readGates.length).toBe(0);
    const writes = providersSrc.match(/_zaiThinkingDepth\s*=/g) || [];
    expect(writes.length).toBeGreaterThan(0);
  });

  it("P2: _createZaiFetch (the only reader of the zai flag) no longer exists", () => {
    expect(providersSrc.includes("_createZaiFetch")).toBe(false);
  });

  it("P3: depth 0 short-circuits before any setter runs (why the leak needed a reset)", () => {
    expect(optionsSrc).toMatch(/if\s*\(!depth\s*\|\|\s*depth === 0\)\s*return undefined;/);
  });

  it("P4: post-call reset clears the LIVE flag and is NOT zai-gated", () => {
    const anchor = "setCompatThinkingDepth(provider, 0);";
    expect(agentSrc).toContain(anchor);

    const idx = agentSrc.indexOf(anchor);
    const before = agentSrc.slice(Math.max(0, idx - 700), idx);
    // the reset must sit at the same indent as the zai block's closing brace,
    // i.e. outside the `if (provider === "zai" ...)` guard
    const zaiGuardEnd = before.lastIndexOf("}");
    const tail = before.slice(zaiGuardEnd + 1);
    expect(tail.trim()).toBe("");
  });

  it("P5: the zai reset is retained (belt and braces, export contract intact)", () => {
    expect(agentSrc).toContain("setZaiThinkingDepth(0);");
    expect(providersSrc).toMatch(/\n\s+setZaiThinkingDepth,/);
  });

  it("P6: providers.js stays under the 40,960B red line (no growth from this fix)", () => {
    expect(fs.statSync(PROVIDERS).size).toBeLessThan(40960);
  });
});
