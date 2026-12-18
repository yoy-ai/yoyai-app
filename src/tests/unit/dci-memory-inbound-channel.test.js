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
const _sdkRead = require("node:fs").readFileSync;
const sdkUnion = () =>
  _sdkNames
    .map((f) => {
      try {
        return _sdkRead(require("node:path").join(__dirname, "../../runtime/sdk", f), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

const fs = require("fs");
const path = require("path");

// [AME C293W] re-pinned after block construction extraction to dci-mem-block.js:
// structural channel pins stay on agent.js; marker/banner content pins now scan
// the module (same rewire pattern as 79f23994 after C265 P2).
const SRC = sdkUnion();
const MOD = fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/dci-mem-block.js"), "utf8");
const INNER = sdkUnion(); // [AME u209 seam-1] _runInner body moved here
const ASSEMBLY_SRC = fs.readFileSync(path.resolve(__dirname, "../../runtime/sdk/system-prompt-assembly.js"), "utf8");

describe("DCI memory inbound channel (agent.js)", () => {
  it('does NOT build the block as a role:"user" message', () => {
    expect(SRC.includes("const _dciMemoryMessages = _dciMemoryMsg")).toBe(false);
    expect(/role:\s*"user",\s*content:\s*_DCI_MEM_OPEN/.test(SRC)).toBe(false);
    expect(MOD.includes('role: "user"')).toBe(false);
  });

  it("keeps the block as an out-of-band string (_dciMemBlockText)", () => {
    // [C293W] construction lives in the module; agent.js keeps the variable
    // and the require wiring.
    expect(INNER.includes("const _dciMemBlockText = _buildDciMemBlock(_dciMemoryMsg)")).toBe(true); // [u209] moved with _runInner
    expect(MOD.includes("function buildDciMemBlockText")).toBe(true);
  });

  it("does NOT spread any injected memory message into allMessages", () => {
    const m = INNER.match(/const allMessages = \[[\s\S]{0,240}?\];/); // [u209] moved with _runInner
    expect(m).toBeTruthy();
    expect(m[0].includes("_dciMemoryMessages")).toBe(false);
    expect(m[0].includes("INTERNAL-MEMORY-CONTEXT")).toBe(false);
  });

  it("folds the block into the top-level system prompt", () => {
    // [AME C354] the fold itself was extracted VERBATIM to
    // system-prompt-assembly.js; agent.js now just awaits and consumes the
    // result. Same rewire as [C293W] above — content pins follow the code.
    // [2026-12-16 Charles re-anchor] the fold is now wrapped in the orphan-surrogate sweep
    // (a half-cut emoji in the block made DeepSeek reject every request with 400). The
    // pin follows: the fold still starts from _dciMemBlockText, now inside sanitizeModelText.
    expect(/const effectiveSystemPrompt = _mts\.sanitizeModelText\(\s*_dciMemBlockText/.test(ASSEMBLY_SRC)).toBe(true);
    expect(ASSEMBLY_SRC.includes('require("./model-text-sanitize")')).toBe(true);
    expect(ASSEMBLY_SRC.includes("INTERNAL MEMORY CONTEXT (system-injected")).toBe(true);
    // structural pin stays on agent.js: it must consume the fold as THE
    // system prompt handed to the SDK.
    expect(INNER.includes('await require("./system-prompt-assembly")')).toBe(true); // [u209] moved with _runInner
    expect(/system:\s*effectiveSystemPrompt/.test(INNER)).toBe(true); // [u209] moved with _runInner
    // the invariant travels with the code: still never a user message.
    expect(ASSEMBLY_SRC.includes('role: "user"')).toBe(false);
  });

  it("still keeps markers + banner for outbound strip paths", () => {
    // [C293W] constants moved to dci-mem-block.js — pin them there
    expect(MOD.includes('const DCI_MEM_OPEN = "[[INTERNAL-MEMORY-CONTEXT]]"')).toBe(true);
    expect(MOD.includes('const DCI_MEM_CLOSE = "[[/INTERNAL-MEMORY-CONTEXT]]"')).toBe(true);
    expect(MOD.includes("const DCI_MEM_BANNER =")).toBe(true);
  });
});
