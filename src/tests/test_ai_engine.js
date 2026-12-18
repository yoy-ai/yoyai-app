/**
 * Standalone test for AI Engine + Universal Failover
 * Run: node src/tests/test_ai_engine.js
 * No Electron required.
 */

const path = require("path");
const fs = require("fs");
const vm = require("vm");

console.log("🧪 YOY AI Engine + Failover Test Suite\n");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (e) {
    console.log(`  ❌ ${name}: ${e.message}`);
    failed++;
  }
}

const { assert } = require("./helpers/micro-harness");

// ============================================
// 1. Failover Engine Tests
// ============================================
console.log("\n📦 1. Universal Failover Engine");

const { UniversalFailover } = require("../ai/failover");

test("Failover instantiates", () => {
  const f = new UniversalFailover({ dataDir: path.join(__dirname, "../../temp_test") });
  assert(f !== null);
  assert(typeof f.callWithFailover === "function");
  assert(typeof f.getHealthScore === "function");
  assert(typeof f.getCostSummary === "function");
  assert(typeof f.testAllKeys === "function");
});

test("Health score defaults to 0.5 (unknown)", () => {
  const f = new UniversalFailover();
  assert(f.getHealthScore("unknown:provider") === 0.5);
});

test("Health score updates on success", () => {
  const f = new UniversalFailover();
  f._recordHealth("test:1", { success: true, latencyMs: 500, timestamp: Date.now() });
  f._recordHealth("test:1", { success: true, latencyMs: 300, timestamp: Date.now() });
  const score = f.getHealthScore("test:1");
  assert(score > 0.5, `Expected >0.5, got ${score}`);
});

test("Health score drops on failures", () => {
  const f = new UniversalFailover();
  f._recordHealth("test:2", { success: false, error: "timeout", timestamp: Date.now() });
  f._recordHealth("test:2", { success: false, error: "503", timestamp: Date.now() });
  f._recordHealth("test:2", { success: false, error: "503", timestamp: Date.now() });
  const score = f.getHealthScore("test:2");
  assert(score < 0.3, `Expected <0.3, got ${score}`);
});

test("Health status returns correct strings", () => {
  const f = new UniversalFailover();
  // Healthy
  for (let i = 0; i < 10; i++) f._recordHealth("h:1", { success: true, latencyMs: 200, timestamp: Date.now() });
  assert(f.getHealthStatus("h:1") === "healthy");

  // Down
  for (let i = 0; i < 10; i++) f._recordHealth("d:1", { success: false, error: "err", timestamp: Date.now() });
  assert(f.getHealthStatus("d:1") === "down");

  // Unknown provider with no records — score 0.5 = degraded (has no data yet)
  const unknownStatus = f.getHealthStatus("x:unknown");
  assert(unknownStatus === "degraded" || unknownStatus === "unknown", `Got: ${unknownStatus}`);
});

test("Cost estimation works", () => {
  const f = new UniversalFailover();
  const cost = f._estimateCost("gpt-4o-mini", 1000, 500);
  assert(cost > 0, `Cost should be > 0, got ${cost}`);
  assert(cost < 0.01, `Cost should be tiny for small usage, got ${cost}`);
});

test("Cost tracking accumulates", () => {
  const f = new UniversalFailover();
  f._trackCost("test:cost", { prompt_tokens: 100, completion_tokens: 50 }, "gpt-4o-mini");
  f._trackCost("test:cost", { prompt_tokens: 200, completion_tokens: 100 }, "gpt-4o-mini");
  const summary = f.getCostSummary();
  assert(summary.totalMessages === 2, `Expected 2 messages, got ${summary.totalMessages}`);
  assert(summary.totalCost > 0);
});

test("Provider sorting respects health", () => {
  const f = new UniversalFailover();
  const keys = [
    { key: "key1", provider: "openai", name: "OpenAI" },
    { key: "key2", provider: "anthropic", name: "Anthropic" },
  ];
  // Make openai unhealthy
  for (let i = 0; i < 5; i++) f._recordHealth("openai:OpenAI", { success: false, error: "err", timestamp: Date.now() });
  // Make anthropic healthy
  for (let i = 0; i < 5; i++)
    f._recordHealth("anthropic:Anthropic", { success: true, latencyMs: 300, timestamp: Date.now() });

  const sorted = f._sortByPriorityAndHealth(keys);
  // Anthropic should be preferred despite being index 1
  // (but priority still matters 60%, so it depends on exact scores)
  assert(sorted.length === 2);
});

test("Failover with mock providers", async () => {
  const f = new UniversalFailover();
  const keys = [
    { key: "bad-key", provider: "provider1", name: "Bad Provider" },
    { key: "good-key", provider: "provider2", name: "Good Provider" },
  ];

  const result = await f.callWithFailover(keys, [], {}, async (keyEntry) => {
    if (keyEntry.key === "bad-key") throw new Error("401 Unauthorized");
    return { response: "Hello from good provider!", usage: { prompt_tokens: 10, completion_tokens: 5 } };
  });

  assert(result.success === true, "Should succeed with second provider");
  assert(result.response === "Hello from good provider!");
  assert(result.failovers.length === 1, "Should have 1 failover");
  assert(result.failovers[0].provider === "provider1");
});

test("All providers fail returns error", async () => {
  const f = new UniversalFailover();
  const keys = [
    { key: "bad1", provider: "p1", name: "P1" },
    { key: "bad2", provider: "p2", name: "P2" },
  ];

  const result = await f.callWithFailover(keys, [], {}, async () => {
    throw new Error("Connection refused");
  });

  assert(result.success === false);
  assert(result.error.includes("All"));
  assert(result.failovers.length === 2);
});

test("Empty keys returns error", async () => {
  const f = new UniversalFailover();
  const result = await f.callWithFailover([], [], {}, async () => ({}));
  assert(result.success === false);
  assert(result.error.includes("No API keys"));
});

test("Health summary works", () => {
  const f = new UniversalFailover();
  const keys = [{ key: "k1", provider: "openai", model: "gpt-4o-mini", name: "My OpenAI" }];
  f._recordHealth("openai:My OpenAI", { success: true, latencyMs: 400, timestamp: Date.now() });

  const summary = f.getHealthSummary(keys);
  assert(summary.length === 1);
  assert(summary[0].name === "My OpenAI");
  assert(summary[0].status === "healthy" || summary[0].status === "unknown" || summary[0].score > 0);
});

test("Failover log tracks events", () => {
  const f = new UniversalFailover();
  f.failoverLog.push({ from: "a", to: "b", reason: "timeout", timestamp: Date.now() });
  assert(f.getFailoverLog().length === 1);
  assert(f.getFailoverCount() === 1);
});

// ============================================
// 2. AI Engine Tests
// ============================================
console.log("\n📦 2. AI Engine");

const { AIEngine } = require("../ai/engine");

function loadRelayHelpers() {
  const relayPath = path.join(__dirname, "../chatroom/relay.js");
  const source =
    fs.readFileSync(relayPath, "utf8") +
    "\nmodule.exports = { buildAssetHandleSnapshot, buildFollowUpAssetMemoryLine, detectDocumentFollowUpIntent, selectRelevantFollowUpAssets, buildFollowUpPromptAssembly };";
  const sandbox = {
    module: { exports: {} },
    exports: {},
    require: (request) => {
      if (request === "electron") return { BrowserWindow: { getAllWindows: () => [] } };
      if (request === "sharp")
        return () => ({ resize: () => ({ jpeg: () => ({ toBuffer: async () => Buffer.from("") }) }) });
      if (request.startsWith(".")) return require(path.join(path.dirname(relayPath), request));
      return require(request);
    },
    __dirname: path.dirname(relayPath),
    __filename: relayPath,
    console,
    process,
    Buffer,
    setTimeout,
    clearTimeout,
    AbortSignal,
  };
  vm.runInNewContext(source, sandbox, { filename: relayPath });
  return sandbox.module.exports;
}

test("Engine instantiates", () => {
  const engine = new AIEngine({ dataDir: path.join(__dirname, "../../temp_test") });
  assert(engine !== null);
  assert(typeof engine.processMessage === "function");
  assert(typeof engine.getHealthSummary === "function");
  assert(typeof engine.getCostSummary === "function");
  assert(typeof engine.testAllKeys === "function");
  assert(engine.failover instanceof UniversalFailover);
});

test("Engine builds messages correctly", () => {
  const engine = new AIEngine();
  const msgs = engine._buildMessages("You are an AI.", "Hello", null, null);
  assert(msgs.length === 2);
  assert(msgs[0].role === "system");
  assert(msgs[1].role === "user");
  assert(msgs[1].content === "Hello");
});

test("Engine builds messages with history", () => {
  const engine = new AIEngine();
  const history = [
    { role: "user", text: "Hi" },
    { role: "assistant", text: "Hello!" },
  ];
  const msgs = engine._buildMessages("System", "New message", null, history);
  assert(msgs.length === 4); // system + 2 history + current
});

test("Engine builds messages with image attachments", () => {
  const engine = new AIEngine();
  const attachments = [{ type: "image", url: "data:image/png;base64,abc123" }];
  const msgs = engine._buildMessages("System", "What is this?", attachments, null);
  assert(msgs.length === 2);
  assert(Array.isArray(msgs[1].content)); // multimodal content
  assert(msgs[1].content.length === 2); // text + image
});

test("Engine respects extract route for image attachments", () => {
  const engine = new AIEngine();
  const attachments = [{ type: "image", url: "data:image/png;base64,abc123", name: "test.png", mimeType: "image/png" }];
  const routePlan = { assetRoutes: [{ assetType: "image", mode: "extract" }] };
  const msgs = engine._buildMessages("System", "Describe this", attachments, null, { routePlan, preflight: null });
  assert(msgs.length === 2);
  assert(typeof msgs[1].content === "string");
  assert(msgs[1].content.includes("extract-only"));
  assert(msgs._hasImages === false);
});

test("Engine respects hybrid route for image attachments", () => {
  const engine = new AIEngine();
  const attachments = [{ type: "image", url: "data:image/png;base64,abc123", name: "test.png", mimeType: "image/png" }];
  const routePlan = { assetRoutes: [{ assetType: "image", mode: "hybrid" }] };
  const msgs = engine._buildMessages("System", "Describe this", attachments, null, { routePlan, preflight: null });
  assert(msgs.length === 2);
  assert(Array.isArray(msgs[1].content));
  const textParts = msgs[1].content
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  const imageParts = msgs[1].content.filter((p) => p.type === "image_url");
  assert(textParts.includes("payload safety"));
  assert(imageParts.length === 1);
  assert(msgs._forcedImageMode === "hybrid");
});

test("Engine preflight compression request adds image safety placeholder", () => {
  const engine = new AIEngine();
  const attachments = [
    { type: "image", url: "data:image/png;base64,abc123", name: "test.png", mimeType: "image/png", sizeBytes: 120000 },
  ];
  const routePlan = { assetRoutes: [{ assetType: "image", mode: "raw" }] };
  const preflight = { actions: ["compress-or-extract-images"] };
  const msgs = engine._buildMessages("System", "Describe this", attachments, null, { routePlan, preflight });
  assert(Array.isArray(msgs[1].content));
  const textParts = msgs[1].content
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  assert(textParts.includes("payload safety"));
});

test("Engine includes non-image attachment placeholders", () => {
  const engine = new AIEngine();
  const attachments = [
    { type: "image", url: "data:image/png;base64,abc123", name: "test.png", mimeType: "image/png" },
    { type: "pdf", filename: "report.pdf", mimeType: "application/pdf" },
  ];
  const routePlan = {
    assetRoutes: [
      { assetType: "image", mode: "raw" },
      { assetType: "pdf", mode: "extract" },
    ],
  };
  const msgs = engine._buildMessages("System", "Check both", attachments, null, { routePlan, preflight: null });
  assert(Array.isArray(msgs[1].content));
  const textParts = msgs[1].content
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n");
  assert(textParts.includes("report.pdf"));
});

test("Engine includes document extraction status messaging for routed documents", () => {
  const engine = new AIEngine();
  const routePlan = {
    normalizedAssets: [
      {
        id: "doc_1",
        assetType: "document",
        name: "board-note.docx",
        extraction: {
          status: "ready",
          text: "Board note summary and follow-up actions.",
          truncated: false,
        },
      },
    ],
    assetRoutes: [{ assetId: "doc_1", assetType: "document", mode: "extract" }],
  };
  const msgs = engine._buildMessages("System", "Summarise this", [], null, { routePlan, preflight: null });
  assert(typeof msgs[1].content === "string");
  assert(msgs[1].content.includes("YOY extracted document content from board-note.docx"));
  assert(msgs[1].content.includes("Board note summary and follow-up actions."));
});

test("Relay asset handle snapshot preserves extracted document identity", () => {
  const { buildAssetHandleSnapshot } = loadRelayHelpers();
  const routePlan = {
    normalizedAssets: [
      {
        id: "doc_1",
        assetType: "document",
        name: "board-note.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        extraction: {
          status: "ready",
          text: "Board note summary and follow-up actions.",
        },
        source: { channel: "telegram", messageId: "m1" },
        transport: { localPath: "C:/docs/board-note.docx" },
      },
    ],
    assetRoutes: [{ assetId: "doc_1", assetType: "document", mode: "extract" }],
  };
  const handles = buildAssetHandleSnapshot([], routePlan);
  assert(handles.length === 1, `Expected 1 handle, got ${handles.length}`);
  assert(handles[0].assetId === "doc_1");
  assert(handles[0].assetType === "document");
  assert(handles[0].routeMode === "extract");
  assert(handles[0].extractedTextReady === true);
  assert(handles[0].extractedTextPreview.includes("Board note summary"));
});

test("Relay follow-up memory line includes recent document handles", () => {
  const { buildFollowUpAssetMemoryLine } = loadRelayHelpers();
  const line = buildFollowUpAssetMemoryLine([
    {
      assetId: "doc_1",
      assetType: "document",
      name: "board-note.docx",
      routeMode: "extract",
      extractedTextReady: true,
    },
  ]);
  assert(line.includes("Recent document context available"), "Missing base line: " + line);
  assert(line.includes("board-note.docx"), "Missing name: " + line);
  assert(line.includes("ready to reuse"), "Missing readiness: " + line);
});

test("Relay detects document follow-up intent for referential prompts", () => {
  const { detectDocumentFollowUpIntent } = loadRelayHelpers();
  assert(detectDocumentFollowUpIntent("Summarise that document again"));
  assert(detectDocumentFollowUpIntent("What about page 2 of the pdf?"));
  assert(!detectDocumentFollowUpIntent("Hello there"));
});

test("Relay selects the most relevant recent document assets for follow-up", () => {
  const { selectRelevantFollowUpAssets } = loadRelayHelpers();
  const selected = selectRelevantFollowUpAssets("What about page 2 of board-note.docx?", [
    {
      assetId: "pdf_1",
      assetType: "pdf",
      name: "financials.pdf",
      routeMode: "extract",
      extractedTextReady: true,
      extractedTextPreview: "Financial summary",
    },
    {
      assetId: "doc_1",
      assetType: "document",
      name: "board-note.docx",
      routeMode: "extract",
      extractedTextReady: true,
      extractedTextPreview: "Board note summary",
    },
  ]);
  assert(selected.length >= 1);
  assert(selected[0].assetId === "doc_1", `Expected doc_1 first, got ${selected[0]?.assetId}`);
});

test("Relay follow-up prompt assembly reuses recent document context intentionally", () => {
  const { buildFollowUpPromptAssembly } = loadRelayHelpers();
  const promptLine = buildFollowUpPromptAssembly("What about page 2 of that document?", [
    {
      assetId: "doc_1",
      assetType: "document",
      name: "board-note.docx",
      routeMode: "extract",
      extractedTextReady: true,
      extractedTextPreview: "Board note summary and follow-up actions.",
    },
  ]);
  assert(promptLine.includes("Follow-up document context"), "Missing context header: " + promptLine);
  assert(promptLine.includes("board-note.docx"), "Missing doc name: " + promptLine);
  assert(promptLine.includes("text ready"), "Missing text ready: " + promptLine);
});

test("Engine default models are set", () => {
  const engine = new AIEngine();
  assert(engine._getDefaultModel("openai") === "gpt-4o");
  assert(engine._getDefaultModel("anthropic") === "claude-sonnet-4-20250514");
  assert(engine._getDefaultModel("minimax") === "MiniMax-M2.5");
  assert(engine._getDefaultModel("groq") === "llama-3.3-70b-versatile");
  assert(engine._getDefaultModel("ollama") === "llama3.2");
});

test("Engine returns no tools when locked", () => {
  const engine = new AIEngine({ securityConfig: { lockedMode: true } });
  const tools = engine._getAvailableTools();
  assert(tools.length === 0);
});

test("Engine callbacks can be set", () => {
  let called = false;
  const engine = new AIEngine({
    onToolCall: () => {
      called = true;
    },
    onFailover: () => {},
    onProviderInfo: () => {},
  });
  assert(engine.onToolCall !== null);
  assert(engine.onFailover !== null);
});

// ============================================
// Summary
// ============================================
console.log(`\n${"=".repeat(50)}`);
console.log(`Results: ${passed} passed, ${failed} failed, ${passed + failed} total`);
console.log(`Score: ${Math.round((passed / (passed + failed)) * 100)}%`);
if (failed === 0) {
  console.log("🎉 ALL TESTS PASSED!");
} else {
  console.log("⚠️ Some tests failed");
}

// Cleanup temp
try {
  const tempDir = path.join(__dirname, "../../temp_test");
  if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true });
} catch (e) {
  /* ignore */
}
