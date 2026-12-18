const { test, assert, summary } = require("./helpers/micro-harness");
const { PreflightBudgeter } = require("../ai/preflight-budgeter");

const budgeter = new PreflightBudgeter();

test("allows small plain text request", () => {
  const result = budgeter.buildPreflight({
    provider: "openai",
    model: "gpt-4.1",
    userText: "hello",
    systemPrompt: "You are helpful.",
    conversationText: "",
    attachments: [],
  });
  assert(result.decision === "allow", `Expected allow, got ${result.decision}`);
});

test("warns on extract route presence for document payloads", () => {
  const result = budgeter.buildPreflight({
    provider: "anthropic",
    model: "claude-sonnet-4-20250514",
    userText: "Summarise this document",
    attachments: [{ type: "pdf", filename: "report.pdf", sizeBytes: 200000 }],
    routePlan: { assetRoutes: [{ assetType: "pdf", mode: "extract" }] },
  });
  assert(result.decision === "warn", `Expected warn, got ${result.decision}`);
  assert(result.actions.includes("route-document-as-extract-or-hybrid"), "Expected document routing action");
});

test("blocks extreme inline payload sizes", () => {
  const result = budgeter.buildPreflight({
    provider: "openai",
    model: "gpt-4.1",
    userText: "Analyse this",
    attachments: [
      { type: "image", url: "data:image/png;base64," + "a".repeat(12 * 1024 * 1024), sizeBytes: 12 * 1024 * 1024 },
    ],
    routePlan: { assetRoutes: [{ assetType: "image", mode: "raw" }] },
  });
  assert(result.decision === "block", `Expected block, got ${result.decision}`);
  assert(
    result.blockers.some((x) => x.includes("inline asset payload")),
    "Expected payload blocker",
  );
});

test("adds model risk warnings for lower TPM models", () => {
  const result = budgeter.buildPreflight({
    provider: "openai",
    model: "gpt-4.1-long-context",
    userText: "Review this image",
    attachments: [{ type: "image", url: "data:image/png;base64,abc123", sizeBytes: 10000 }],
    registryModel: { riskFlags: ["lower-tpm-than-primary-chat"] },
    routePlan: { assetRoutes: [{ assetType: "image", mode: "hybrid" }] },
  });
  assert(result.decision === "warn", `Expected warn, got ${result.decision}`);
  assert(result.reasons.includes("model-risk-flag-lower-tpm"), "Expected lower TPM reason");
});

summary();
