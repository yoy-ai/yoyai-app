/**
 * whenReady COMM PHASE 1 — extracted from src/main.js (AME C179, HugoDay).
 * Router init + runtimeAiProcessor + router.setAIProcessor, moved VERBATIM
 * from main.js L1621-1858 @ b8cb2f25 (2026-10-22). Statement order unchanged.
 * DI per whenready-init-core C171 idiom — 9 ctx getters (live bindings for
 * the two `let` bindings CONFIG_FILE/memorySystem; const refs stay live too).
 * Sibling requires rewritten ./ → ../ (C172 rule). Catch + fallback kept here.
 */
'use strict';
const { resolveAiCredentials, localAiFallback, dispatchAi } = require("./whenready-comm-helpers");

module.exports = function createWhenreadyComm(ctx) {
  return async function initWhenreadyComm() {
  try {
    const { MessageRouter, UnifiedHistory, UnifiedSettings } = require("../communication");
    const { AdapterRegistry } = require("../communication/adapters");

    // Initialize communication system
    const commConfig = ctx.loadConfig();
    const history = new UnifiedHistory();
    const settings = new UnifiedSettings();
    settings.load(commConfig);
    settings.setConfigPath(ctx.CONFIG_FILE); // per-instance path — never the legacy ~/YOY/config.json
    history.init();

    // Create message router
    const router = new MessageRouter();
    // Router owns its OWN settings/history instances — wire them like the standalone
    // ones above. Without history.init(), the first store() rewrites conversations.json
    // from an empty array (QA router route data wipe). (review/COMMUN-01)
    router.settings.load(commConfig);
    router.settings.setConfigPath(ctx.CONFIG_FILE);
    router.history.init();

    // CRITICAL: Expose router globally so Telegram polling can use it
    global.messageRouter = router;
    console.log("[Main] Router exposed globally");

    // CRITICAL: Connect Memory System for SOUL.md identity
    if (ctx.memorySystem) {
      router.setMemorySystem(ctx.memorySystem);
      console.log("[Main] Memory System connected to Router");
    } else {
      console.log("[Main] Memory System not available");
    }

    // Initialize adapters
    const registry = new AdapterRegistry();
    await registry.init(commConfig);

    // Register adapters only when initialized
    const telegramAdapter = registry.get("telegram");
    const desktopAdapter = registry.get("desktop");
    if (telegramAdapter) router.registerAdapter("telegram", telegramAdapter);
    if (desktopAdapter) router.registerAdapter("desktop", desktopAdapter);

    // CRITICAL: Set AI processor for the router
    // This is how router calls AI - it uses chatWithAI from main.js
    const runtimeAiProcessor = async ({ text, systemPrompt, context, task }) => {
      const config = ctx.loadConfig();
      // Credential resolution deduped to helper (C180) — vars kept for the QA DEBUG log below.
      const aiCreds = resolveAiCredentials(
        config,
        context?.ai?.provider || null,
        context?.envelope?.metadata?.model || context?.ai?.model || null,
      );
      const { primaryApiEntry, preferredProvider, preferredModel, apiEntry, apiKey, resolvedProvider, resolvedModel } = aiCreds;

      console.log(
        "[QA DEBUG runtimeAiProcessor]",
        JSON.stringify({
          apiKeysCount: Array.isArray(config.apiKeys) ? config.apiKeys.length : 0,
          primaryApiEntry: primaryApiEntry
            ? { provider: primaryApiEntry.provider, model: primaryApiEntry.model, hasKey: !!primaryApiEntry.key }
            : null,
          preferredProvider,
          preferredModel,
          selectedApiEntry: apiEntry
            ? { provider: apiEntry.provider, model: apiEntry.model, hasKey: !!apiEntry.key }
            : null,
          resolvedProvider,
          resolvedModel,
          hasApiKey: !!apiKey,
        }),
      );

      // AI dispatch deduped to helper (C191) — tag=null preserves legacy string shapes.
      return dispatchAi(ctx, text, systemPrompt, { apiKey, resolvedProvider, resolvedModel }, null);
    };

    ctx.initAgentRuntime(runtimeAiProcessor);
    ctx.initChatroomRelay(ctx.chatroomInitCtx);

    router.setAIProcessor(async (text, systemPrompt, aiConfig) => {
      const config = ctx.loadConfig();
      // Credential resolution deduped to helper (C180).
      const { apiKey, resolvedProvider, resolvedModel } = resolveAiCredentials(config, aiConfig?.provider || null, aiConfig?.model || null);

      const textNorm = String(text || "")
        .trim()
        .toLowerCase();
      const looksLikeTimeQuery =
        /\b(what\s+(day|date|time)|what\s+time\s+is\s+it|what\s+day\s+is\s+it|current\s+time|current\s+date|today'?s\s+date|date\s+and\s+time|day\s+and\s+time|time\s+is\s+now|time\s+now|date\s+now|day\s+is\s+now)\b/i.test(
          textNorm,
        );
      if (looksLikeTimeQuery) {
        try {
          const now = new Date();
          const dayText = now.toLocaleDateString("en-AU", {
            weekday: "long",
            day: "numeric",
            month: "long",
            year: "numeric",
          });
          const timeText = now.toLocaleTimeString("en-AU", {
            hour: "2-digit",
            minute: "2-digit",
            second: "2-digit",
            hour12: false,
          });
          const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "local time";
          return `It is **${dayText}** and the current time is **${timeText}** (${tz}).`;
        } catch (_) {
          const now = new Date();
          return `It is **${now.toDateString()}** and the current time is **${now.toTimeString().split(" GMT")[0]}**.`;
        }
      }

      // AI dispatch deduped to helper (C191) — tag="router" preserves the object not-configured shape.
      return dispatchAi(ctx, text, systemPrompt, { apiKey, resolvedProvider, resolvedModel }, "router");
    });
    console.log("[Main] AI Processor set on Router");

    // Start listening - communication registry owns adapter polling
    if (typeof router.startListening === "function") {
      router.startListening();
    }
    console.log("[Main] Communication module initialized");
  } catch (e) {
    console.log("[Main] Communication module error:", e.message);
    // Fall back to simple chatroom relay only on actual startup failure
    ctx.initChatroomRelay(ctx.chatroomInitCtx);
  }

  };
};
