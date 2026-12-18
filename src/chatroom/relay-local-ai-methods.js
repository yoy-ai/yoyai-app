

const chatroomFs = require("./chatroom-fs");
const { BrowserWindow } = require("electron");

const logger = require("../runtime/logger");
const fs = require("fs");
const path = require("path");
const { buildPersonalityPrompt } = require("./personality-prompt"); // [FIX 2026-09-15] referenced undeclared

// Single owner: bounded catch log (was 3 inline "[catch]" copies + 1 truly empty catch).
function logCaught(e, tag, level = "debug") {
  logger[level](tag || "[catch]", e?.message ? e.message : String(e).slice(0, 80));
}


function _registerModelDefaults(proto) {
  proto.getDefaultModel = (provider) => {
    // Updated 2026-03-30: aligned with model-capability-registry v2 current model IDs
    const defaults = {
      openai: "gpt-5.4",
      anthropic: "claude-sonnet-4-6",
      google: "gemini-2.0-flash",
      groq: "llama-3.3-70b-versatile",
      minimax: "MiniMax-M2.7",
      deepseek: "deepseek-chat",
      mistral: "mistral-large-latest",
      xai: "grok-3",
      "x-ai": "grok-3",
      cerebras: "gpt-oss-120b", // Featured model per inference-docs.cerebras.ai
      cohere: "command-a-03-2025",
      perplexity: "sonar-pro",
      together: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
      qwen: "qwen3-32b",
      moonshot: "moonshot-v1-auto",
      zhipu: "glm-4",
      yi: "yi-lightning",
      // Gateway providers — passthrough, safe fallback slug
      stepfun: "step-3.5-flash",
      "stepfun-plan": "step-3.5-flash-2603",
      zai: "glm-5.2",
      "zai-coding": "glm-5.2",
      "qwen-coding": "qwen3-coder-plus",
      "qwen-coding-cn": "qwen3-coder-plus",
      lmstudio: "default",
      "anthropic-claude": "claude-sonnet-4-6",
    };
    return defaults[provider] || "MiniMax-M2.5";
  }

  // Legacy compatibility only - deterministic resolution should happen before request assembly
  proto.filterModel = function(model, provider) {
    if (!model || model === "default") return this.getDefaultModel(provider);
    return model;
  }

  // Call AI with the selected model (attachments = optional image/file array for vision)
  // AI methods extracted to relay-ai-methods.js
  // (callAI, logFailure, generateSessionSummary, _saveContextSnapshot, _autoContextReset, callAIWithTools)
  // query routed locally to save tokens (ROAL efficiency).
  // ────────────────────────────────────────────────────────────────────────────
}

function _registerLocalModelQuery(proto) {
  proto._queryLocalModel = async function(userText, systemPrompt, history = []) {
    // Ensure OllamaBridge is available
    if (!this.ollamaBridge) {
      try {
        const { OllamaBridge } = require("../runtime/ollama-bridge");
        this.ollamaBridge = new OllamaBridge({
          host: this.config?.ollamaHost || "http://127.0.0.1:11434", // Force IPv4
          defaultModel: this.config?.localModel || this.config?.ollamaModel || "qwen2.5:3b",
        });
      } catch (e) {
        return { success: false, response: null, model: null, error: "OllamaBridge unavailable: " + e.message };
      }
    }

    // Check Ollama is running
    const available = await this.ollamaBridge.isAvailable().catch(() => ({ available: false }));
    if (!available.available) {
      logger.debug("[Wave9] Ollama not running — local AI unavailable");
      return { success: false, response: null, model: null, error: "Ollama not running" };
    }

    // Select model — prefer config model, fallback to qwen2.5:3b
    const localModel = this.config?.localModel || this.config?.ollamaModel || "qwen2.5:3b";

    // Build messages for Ollama (system + recent history + current)
    const messages = [];
    if (systemPrompt) {
      messages.push({ role: "system", content: systemPrompt });
    }
    // Include last 10 history messages for context
    const recentHistory = (history || []).slice(-10);
    for (const h of recentHistory) {
      if (h.role === "user" || h.role === "assistant") {
        messages.push({ role: h.role, content: h.text || "" });
      }
    }
    messages.push({ role: "user", content: userText || "" });

    logger.debug(`[Wave9] Routing to local Qwen2.5 (${localModel}) — ${messages.length} messages`);
    const t0 = Date.now();

    try {
      const result = await this.ollamaBridge.chat(messages, localModel, {
        temperature: 0.7,
        max_tokens: 1024,
      });
      const latencyMs = Date.now() - t0;
      logger.debug(`[Wave9] Local response in ${latencyMs}ms (${result.evalCount || "?"} tokens)`);
      return {
        success: true,
        response: result.content || "",
        model: result.model || localModel,
        latencyMs,
        evalCount: result.evalCount,
      };
    } catch (e) {
      logger.debug("[Wave9] Local model call failed:", e.message);
      return { success: false, response: null, model: localModel, error: e.message };
    }
  }

  // Execute a scheduled task — called by RoutineAgent when a task fires
  // Phase 4: Smart Task Classifier + Multi-Executor Engine
  // ── Scheduled Task Execution (YAR.run-powered) ──────────────────────
  // FIX v3 (May 2026): Configurable timeout, simple reminder fast-path,
  //   stream header prefix, dedup-safe delivery, smart task classification

  /**
   * Classify a scheduled task to determine the optimal execution path.
   * Returns: { type: 'simple-reminder' | 'complex', timeoutMs, reason }
   */
}

function _registerScheduledTaskClassification(proto) {
  proto._classifyScheduledTask = (task) => {
    const text = (task?.prompt || task?.message || "").toLowerCase();
    const label = (task?.label || task?.message || "").toLowerCase();

    // Simple reminder patterns — no tools needed, instant delivery
    const reminderPatterns = [
      /^(remind|reminder)\b/i,
      /\b(meet(ing)?|appointment|call|dentist|doctor|lunch|dinner|gym|flight|train|bus)\b/i,
      /\b(don'?t forget|upcoming|coming up)\b/i,
    ];
    const complexKeywords = [
      /\b(research|scan|analy[sz]e|investigate|deep|report|document|benchmark|test|audit|debug|fix|create|build|generate)\b/i,
      /\b(web_search|shell_exec|create_document|read_file|save_file)\b/i,
      /\b(every|hourly|daily|weekly|monitor|watch|track)\b/i,
    ];

    const isSimpleReminder = reminderPatterns.some((p) => p.test(text) || p.test(label));
    const isComplex = complexKeywords.some((p) => p.test(text) || p.test(label));

    if (isSimpleReminder && !isComplex) {
      return { type: "simple-reminder", timeoutMs: Infinity, reason: "Simple reminder — no LLM pipeline (no time limit per Boss directive)" };
    }
    if (isComplex || text.length > 200) {
      return { type: "complex", timeoutMs: Infinity, reason: "Complex task — needs full LLM pipeline with tools (no time limit per Boss directive)" };
    }
    return { type: "standard", timeoutMs: Infinity, reason: "Standard task — moderate LLM processing (no time limit per Boss directive)" };
  }

  /**
   * Execute a simple reminder — instant delivery, no LLM pipeline.
   * Used for "remind me about my meeting at 4pm" type tasks.
   */
  proto._executeSimpleReminder = function(task) {
    const label = task?.label || task?.task || task?.message || "Reminder";
    const message = task?.message || task?.prompt || "";

    // Extract any time mentioned in the message for context
    // Star height 1: two flat alternatives, no quantifier nested in a group.
    const timeMatch = message.match(/\b(\d{1,2}:\d{2}[ \t]{0,4}(?:am|pm)?|\d{1,2}[ \t]{0,4}(?:am|pm)?)\b/i);
    const timeStr = timeMatch ? timeMatch[0] : "";
    const cleanMessage = message
      .replace(/\bremind[ \t]+me\b[ \t]*|\bremind\b[ \t]*/i, "")
      .replace(/\b(in\s+\d+\s*(min(?:ute)?s?|hours?|seconds?))\b/i, "")
      .trim();

    const reminderText = timeStr
      ? `⏰ **Reminder:** You have ${cleanMessage || label} at ${timeStr}.`
      : `⏰ **Reminder:** ${cleanMessage || label}`;

    this._deliverScheduledResult(task, reminderText, "simple-reminder");
    this._trackExecution(task, { success: true, executor: "simple-reminder" });
    return { success: true, executor: "simple-reminder", content: reminderText };
  }

  // Scheduled task methods extracted to relay-scheduled-tasks.js

  // ── Execution Result Tracking ──────────────────────────────────────
}

function _registerExecutionTracking(proto) {
  proto._trackExecution = (task, result) => {
    try {
      const pathMod = require("path");
      const fs = require("fs");
      const historyPath = pathMod.join(
        process.env.HOME || process.env.USERPROFILE || "/tmp",
        ".yoy-execution-log.json",
      );
      let history = [];
      try {
        history = JSON.parse(chatroomFs.readFileSync(historyPath, "utf8"));
      } catch (e) { logCaught(e, "[ScheduledTask] execution log read failed (non-fatal)"); }
      history.push({
        taskId: task?.id || "unknown",
        taskLabel: task?.message || task?.label || task?.task || "unknown",
        executor: result?.executor || "unknown",
        success: result?.success || false,
        error: result?.error || null,
        timestamp: Date.now(),
      });
      if (history.length > 100) history = history.slice(-100);
      chatroomFs.writeFileSync(historyPath, JSON.stringify(history, null, 2));
    } catch (e) {
      logger.debug("[ScheduledTask] Track execution error (non-fatal):", e.message);
    }
  }
  // Send to Desktop UI via Electron IPC
}

function _registerDesktopBroadcast(proto) {
  proto.broadcastToDesktop = async function(messageData) {
    // INTERNAL-MEMORY-LEAK FIX (2026-09-14): broadcastToDesktop is the ONLY path
    // for AI responses to the desktop UI and non-desktop channels (Telegram etc.).
    // Sanitize AI text here as the final choke point so an internal-memory block
    // can never reach a user-facing surface (defence in depth on top of the
    // streaming guard in relay.js).
    if (
      messageData &&
      messageData.isAI &&
      typeof messageData.text === "string" &&
      typeof this._sanitizeResponse === "function"
    ) {
      try {
        messageData = { ...messageData, text: this._sanitizeResponse(messageData.text) };
      } catch (e) { logCaught(e, "[broadcastToDesktop] response sanitize failed (non-fatal)"); }
    }
    // ──── History sync fix: track every AI response in YOY Link buffer ────────────────────────────────────────────────────────────
    // broadcastToDesktop is the ONLY path for all AI responses (desktop channel).
    // Without this, _chatHistory only has responses from when the phone was online,
    // leaving phone history sync empty for desktop-only conversations.
    if (messageData.isAI && messageData.text && messageData.sender !== "System") {
      try {
        this.yoyLinkRef?.trackMessage("assistant", messageData.text);
      } catch (e) { logCaught(e, "[broadcastToDesktop] yoyLink history sync failed (non-fatal)"); }
    }
    try {
      // BUG-P5 fix (Alex Martin 2026-03-27): getAllWindows?.() safe in all contexts
      const windows = BrowserWindow.getAllWindows?.() || [];
      if (windows.length > 0) {
        windows[0].webContents.send("new-chat", {
          id: Date.now(),
          text: messageData.text,
          sender: messageData.sender || "Unknown",
          isAI: messageData.isAI || false,
          channel: messageData.channel || "unknown",
          timestamp: messageData.timestamp || Date.now(),
          attachments: messageData.attachments || undefined,
          toolCalls: messageData.toolCalls || undefined,
          responseId: messageData.responseId || undefined, // dedup key: matches stream-done responseId for same AI turn
          topicId: messageData.topicId || undefined, // TOPIC ISOLATION: renderer routes to correct chatroom
        });
      }
    } catch (e) { logCaught(e, "[broadcastToDesktop] desktop send failed (non-fatal)"); }
  }

  // Get conversation history
}

function _registerHistoryHelpers(proto) {
  proto.getHistory = function(limit = 50) {
    return this.history.slice(-limit);
  }

  // Clear history
  proto.clearHistory = function() {
    this.history = [];
    // [Wave 1 Cleanup] Removed: contextManager.reset() — no longer needed
  }

  // Build rich system prompt from personality settings
  proto._buildPersonalityPrompt = (p, activeModel = null) => buildPersonalityPrompt(p, activeModel)
}

function applyLocalAIMethods(proto) {
  _registerModelDefaults(proto);
  _registerLocalModelQuery(proto);
  _registerScheduledTaskClassification(proto);
  _registerExecutionTracking(proto);
  _registerDesktopBroadcast(proto);
  _registerHistoryHelpers(proto);
}

module.exports = { applyLocalAIMethods };
