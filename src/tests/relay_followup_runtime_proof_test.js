const path = require("path");
const fs = require("fs");
const vm = require("vm");
const { test, assert, summary } = require("./helpers/micro-harness");

// Owners of the helpers the relay facade stopped re-exporting; requiring them
// here replaces the fabricated export list the vm loader used to pin.
const { buildRelayUserContent } = require("../chatroom/relay-user-content");
const { buildAssetHandleSnapshot } = require("../chatroom/relay-asset-helpers");

function loadRelayModule() {
  const relayPath = path.join(__dirname, "../chatroom/relay.js");
  const source = fs.readFileSync(relayPath, "utf8") + "\nmodule.exports = { ChatroomRelay };";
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

const { ChatroomRelay } = loadRelayModule();

test("runtime helper injects recent document follow-up context for referential turn", async () => {
  const userContentPlan = await buildRelayUserContent({
    userText: "What about page 2 of that document?",
    attachments: [],
    routePlan: { assetRoutes: [] },
    preflight: null,
    supportsVision: false,
    recentAssetHandles: [
      {
        assetId: "doc_1",
        assetType: "document",
        name: "board-note.docx",
        routeMode: "extract",
        extractedTextReady: true,
        extractedTextPreview: "Board note summary and follow-up actions.",
      },
    ],
  });

  assert(typeof userContentPlan.userContent === "string", "Expected string user content");
  assert(
    userContentPlan.userContent.includes("Recent document context available"),
    "Expected recent document context line",
  );
  assert(userContentPlan.userContent.includes("Follow-up document context"), "Expected follow-up assembly line");
  assert(userContentPlan.userContent.includes("board-note.docx"), "Expected referenced doc label");
});

test("runtime handle snapshot is persisted after attachment turn", async () => {
  const relay = new ChatroomRelay();
  relay.config = { apiKeys: [{ key: "fake", provider: "anthropic", model: "claude-sonnet-4-20250514" }] };
  relay.dataDir = path.join(__dirname, "../../temp_test_runtime");
  relay.telemetry = null;
  relay.toolExecutor = null;
  relay.memorySystem = null;
  relay.messageHandlers = new Map();
  relay.broadcastToDesktop = async () => {};
  relay.saveHistory = () => {};
  relay._loadSecurityConfig = () => ({ lockedMode: true });
  // [Wave 1 Cleanup] Removed contextManager mock — relay builds prompt directly now
  relay.modelRegistry = {
    getModel: () => ({ limits: { contextWindow: 200000, tpmHint: 40000 } }),
    getModelsByProvider: () => [],
  };
  relay.modelResolver = {
    resolveMainChatModel: ({ provider, requestedModelId }) => ({
      ok: true,
      resolvedModelId: requestedModelId || (provider === "anthropic" ? "claude-sonnet-4-20250514" : "gpt-4o"),
      reason: "exact-requested-main-chat-model",
    }),
  };
  relay.routingEngine = {
    routeRequest: ({ attachments }) => ({
      provider: "anthropic",
      model: "claude-sonnet-4-20250514",
      overallMode: "extract",
      warnings: [],
      normalizedAssets: buildAssetHandleSnapshot(attachments, null).map((asset) => ({
        id: asset.assetId,
        assetType: asset.assetType,
        name: asset.name,
        mimeType: asset.mimeType,
        extraction: {
          status: "ready",
          text: asset.assetType === "document" ? "Board note summary and follow-up actions." : null,
          truncated: false,
          reason: null,
        },
        source: asset.source,
        transport: asset.transport,
        display: { label: asset.name },
      })),
      assetRoutes: [{ assetId: "doc_1", assetType: "document", mode: "extract" }],
    }),
  };
  relay.preflightBudgeter = {
    buildPreflight: () => ({
      provider: "anthropic",
      model: "claude-sonnet-4-20250514",
      decision: "allow",
      warnings: [],
      blockers: [],
      actions: [],
      estimates: {
        estimatedInputTokens: 100,
        estimatedTotalRequestTokens: 150,
        contextUtilization: 0.01,
        tpmUtilization: 0.01,
      },
    }),
  };
  relay.aiEngine = {
    setSecurityConfig: () => {},
    setToolExecutor: () => {},
    processMessage: async () => ({
      success: true,
      response: "Done",
      provider: "anthropic",
      model: "claude-sonnet-4-20250514",
      latencyMs: 10,
      toolCalls: [],
      failovers: [],
    }),
    onStream: null,
  };

  const result = await relay.receiveMessage("desktop", {
    text: "Please summarise this board note",
    attachments: [
      {
        id: "doc_1",
        type: "docx",
        filename: "board-note.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    ],
  });

  assert(result.success === true, "Expected receiveMessage success");
  assert(Array.isArray(relay.recentAssetHandles), "Expected recentAssetHandles array");
  assert(relay.recentAssetHandles.length >= 1, "Expected persisted asset handle");
  assert(
    relay.recentAssetHandles[0].assetId === "doc_1",
    `Expected doc_1 handle, got ${relay.recentAssetHandles[0]?.assetId}`,
  );
});

summary();
