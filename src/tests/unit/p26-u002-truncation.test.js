// p26-u002 â€” cut-off root-cause regression tests
// D1: a plain-text reply truncated by finish_reason="length" must be marked.
// D2: tool-carrying (agentic) turns must not keep the flat 60s abort.
// (vitest globals injected â€” same convention as p26-u001)
const fs = require("fs");
const path = require("path");

const HELPERS = path.join(__dirname, "..", "..", "ai", "engine-helpers.js");
const ENGINE = path.join(__dirname, "..", "..", "ai", "engine.js");
// [re-pin 2026-11-17 COMPLEXITY BATCH 4 row 8.0] pin follows the owner (r43 G7 / W7
// m-579173a6 precedent): the silent-truncation marking + toolCount wiring were moved
// byte-verbatim out of engine.js into the clamps module by merge 66a0db48d, so the shape
// pins below read the file that now owns the code instead of the emptied call site.
const CLAMPS = path.join(__dirname, "..", "..", "ai", "engine-provider-clamps.js");

const { resolveProviderTimeout, STREAMING_TURN_TIMEOUT_MS } = require(HELPERS);

describe("p26-u002 D2 â€” timeout ceiling for agentic turns", () => {
  it("non-streaming single-shot call keeps the tight 60s cap", () => {
    expect(resolveProviderTimeout("glm-5.3", 60000, {})).toBe(60000);
  });

  it("streaming turn gets the 300s ceiling", () => {
    expect(resolveProviderTimeout("glm-5.3", 60000, { streaming: true })).toBe(STREAMING_TURN_TIMEOUT_MS);
  });

  it("NON-streaming turn carrying tools also gets 300s (the cut-off fix)", () => {
    const t = resolveProviderTimeout("glm-5.3", 60000, { streaming: false, toolCount: 4 });
    expect(t).toBe(STREAMING_TURN_TIMEOUT_MS);
  });

  it("never shortens an already-longer timeout", () => {
    expect(resolveProviderTimeout("glm-5.3", 900000, { toolCount: 4 })).toBe(900000);
  });

  it("engine passes toolCount into the resolver", () => {
    const src = fs.readFileSync(CLAMPS, "utf8"); // [re-pin row 8.0] owner = engine-provider-clamps.js (resolveProviderTurnClamps)
    expect(src).toContain("toolCount: Array.isArray(tools) ? tools.length : 0");
  });
});

describe("p26-u002 D1 â€” silent truncation is surfaced", () => {
  const src = fs.readFileSync(CLAMPS, "utf8"); // [re-pin row 8.0] owner = finalizeOpenAIReply (
  // silent-truncation marking). Anti-duplication guard kept below: the marking code must NOT
  // reappear in engine.js, otherwise the carve grows a second owner.

  it("marking code lives ONLY in the clamps owner, not left behind in engine.js", () => {
    const head = fs.readFileSync(ENGINE, "utf8");
    expect(head).not.toContain("Reply truncated by output limit");
    expect(head).not.toMatch(/let reply = normalizeContentChunks/);
  });

  it("detects finish_reason==='length' on a TEXT reply", () => {
    expect(src).toMatch(/choice\.finish_reason === "length" && reply/);
  });

  it("logs the truncation with provider/model/token numbers", () => {
    expect(src).toContain("Reply truncated by output limit");
    expect(src).toContain("completion_tokens=");
  });

  it("appends a continue hint at most once", () => {
    expect(src).toContain("hit the model's output limit");
    // guard prevents stacking the hint on repeated truncations
    expect(src).toMatch(/if \(!\/\\\*\\u2026/);
  });

  it("reply is declared mutable (let, not const)", () => {
    expect(src).toMatch(/let reply = normalizeContentChunks/);
  });
});
