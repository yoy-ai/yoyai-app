// relay-slash-topic-methods.js — topic + memory + selftest slash family extracted from relay-slash-commands.js (AME Cycle 33)
// Zone: /topics /newtopic /switch /home /deltopic /renametopic /memory /history /selftest
// Dispatcher-delegate variant: this family was the tail if-chain INSIDE _handleSlashCommands;
// it now lives as a sibling prototype method. Head calls it and treats `undefined` as
// fall-through (the { handled:false } footer stays in the head file).
// Family lineage: relay-slash-commands.js @ 0559053f (lines 875-1192), content-pinned via sha256 snapshot __pins__/r39-relay-slash-topic-split.json (r39 G6);
// wrapper re-materializes the two dispatcher locals it closes over (msgText, _isDesktop).
// _CONFIRM_WINDOW is head-owned (shared with /safe) — injected via deps, single source of truth.
// /selftest mutates messageData.text (CHATRO-03) and returns undefined by design.
// Sanctioned refactor (debt beat 2026-11-16, queue L262, #3400/#3407 owner-split idiom):
// the nine arm bodies left the dispatcher as single-duty prototype owners (_slashTopics …
// _slashSelftest); the dispatcher is now pure routing (dispatch forms + byte-exact
// dispatcher-local anchors preserved for r39 G2/G6). Arm bodies byte-preserved. r39 pin
// re-pinned in the same PR via YOY_PIN_UPDATE=1 (Charles 11:05 pin-hardening: a pin catches
// unexpected drift, not sanctioned refactors).

const path = require("path");
const { getPath } = require("../runtime/paths");
const memIO = require("../runtime/util/slash-mem-io"); // single owner for the /memory probe fs calls (this change)
const logger = require("../runtime/logger");

// Single owner for the "topics unavailable" copy (this change). Seven sites used
// to hard-code this literal: six guard-and-reply arms plus three ternary list
// messages. A wording change was a seven-edit job and the copies could drift.
const TOPICS_UNAVAILABLE = "⚠️ Topics system not available.";

function applySlashTopicMethods(proto, deps = {}) {
  const _CONFIRM_WINDOW = deps._CONFIRM_WINDOW;
  if (typeof _CONFIRM_WINDOW !== "number") {
    throw new Error("relay-slash-topic-methods: deps._CONFIRM_WINDOW required (number, ms)");
  }

  /**
   * Single owner for the "Topics system not available." reply.
   *
   * Six topic arms (/topics, /newtopic, /switch, /home, /deltopic, /renametopic)
   * each carried their own copy of the same four lines: build the message, send
   * it, return it as success. Six copies meant a wording change was six edits and
   * a new arm could reply with a different string, or forget to reply at all.
   */
  proto._topicsUnavailable = async function (channelName) {
    const msg = TOPICS_UNAVAILABLE;
    await this._sendCommandResponse(channelName, msg);
    return { success: true, response: msg };
  };

  // ── /topics — list every topic ─────────────────────────────────────────────
  proto._slashTopics = async function (channelName) {
    try {
      const lines = this._formatTopicsList();
      if (lines === null) return this._topicsUnavailable(channelName);
      const topicsMsg = `📋 **Your Topics**\n\n${lines}\n\nUse \`/switch <name>\` to switch, \`/newtopic <name>\` to create.`;
      await this._sendCommandResponse(channelName, topicsMsg);
      return { success: true, response: topicsMsg };
    } catch (e) {
      const errMsg = `❌ Topics error: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  };

  // ── /newtopic — create + switch ────────────────────────────────────────────
  proto._slashNewtopic = async function (channelName, msgText) {
    try {
      const name = msgText.replace("/newtopic", "").trim();
      if (!name) {
        const noNameMsg = "❌ Usage: `/newtopic <name>` — e.g. `/newtopic Project Alpha`";
        await this._sendCommandResponse(channelName, noNameMsg);
        return { success: true, response: noNameMsg };
      }
      if (!this.topicManager) return this._topicsUnavailable(channelName);
      const created = await this.createNewTopic(name);
      if (created.error) throw new Error(created.error);
      const topic = created.topic;
      await this.switchToTopic(topic.id);
      const createdMsg = `✅ **Created & switched to:** ${name}\n\nAll new messages will be saved to this topic.`;
      await this._sendCommandResponse(channelName, createdMsg);
      return { success: true, response: createdMsg };
    } catch (e) {
      const errMsg = `❌ Error creating topic: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  };

  // ── /switch — switch topic (bare form lists) ───────────────────────────────
  proto._slashSwitch = async function (channelName, msgText) {
    try {
      const name = msgText.replace("/switch", "").trim();
      if (!name) {
        // Bare /switch → list available topics so the user can see what to choose
        const lines = this._formatTopicsList();
        const listMsg = lines === null
          ? TOPICS_UNAVAILABLE
          : `📋 **Your Topics**\n\n${lines}\n\nSend \`/switch <name>\` to switch to a topic, or \`/newtopic <name>\` to create.`;
        await this._sendCommandResponse(channelName, listMsg);
        return { success: true, response: listMsg };
      }
      if (!this.topicManager) return this._topicsUnavailable(channelName);
      const topics = this.topicManager.listTopics();
      const target = topics.find(t => t.name.toLowerCase() === name.toLowerCase() && !t.archived);
      if (!target) {
        const notFoundMsg = `❌ Topic "${name}" not found. Use \`/topics\` to see available topics.`;
        await this._sendCommandResponse(channelName, notFoundMsg);
        return { success: true, response: notFoundMsg };
      }
      const result = await this.switchToTopic(target.id);
      if (result.error) throw new Error(result.error);
      const switchMsg = `🔀 **Switched to:** ${target.name} (${this.history.length} messages)`;
      await this._sendCommandResponse(channelName, switchMsg);
      return { success: true, response: switchMsg };
    } catch (e) {
      const errMsg = `❌ Error switching topic: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  };

  // ── /home — back to HOME topic ─────────────────────────────────────────────
  proto._slashHome = async function (channelName) {
    try {
      if (!this.topicManager) return this._topicsUnavailable(channelName);
      const result = await this.switchToTopic("home");
      if (result.error) throw new Error(result.error);
      const homeMsg = `🏠 **Back to HOME** (${this.history.length} messages)`;
      await this._sendCommandResponse(channelName, homeMsg);
      return { success: true, response: homeMsg };
    } catch (e) {
      const errMsg = `❌ Error: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  };

  // ── /deltopic — delete with remote confirm-gate (bare form lists) ──────────
  proto._slashDeltopic = async function (channelName, messageData, msgText, _isDesktop) {
    try {
      const name = msgText.replace("/deltopic", "").trim();
      if (!name) {
        // Bare /deltopic → list topics so the user can pick one to delete
        const lines = this._formatTopicsList();
        const listMsg = lines === null
          ? TOPICS_UNAVAILABLE
          : `📋 **Topics you can delete:**\n\n${lines}\n\nSend \`/deltopic <name>\` to delete, then confirm within 30s.`;
        await this._sendCommandResponse(channelName, listMsg);
        return { success: true, response: listMsg };
      }
      if (!this.topicManager) return this._topicsUnavailable(channelName);
      if (name.toLowerCase() === "home") {
        const blockMsg = "❌ Cannot delete HOME topic.";
        await this._sendCommandResponse(channelName, blockMsg);
        return { success: true, response: blockMsg };
      }
      const topics = this.topicManager.listTopics();
      const target = topics.find(t => t.name.toLowerCase() === name.toLowerCase() && !t.archived);
      if (!target) {
        const notFoundMsg = `❌ Topic "${name}" not found. Use \`/topics\` to see available topics.`;
        await this._sendCommandResponse(channelName, notFoundMsg);
        return { success: true, response: notFoundMsg };
      }
      // Require confirmation on remote channels
      if (!_isDesktop) {
        const gateKey = "deltopic_" + (messageData.chatId || messageData.userId || "remote");
        const lastAsked = this._confirmGates[gateKey];
        if (!lastAsked || Date.now() - lastAsked > _CONFIRM_WINDOW) {
          this._confirmGates[gateKey] = Date.now();
          const warnMsg = `⚠️ **Delete "${target.name}"?** This cannot be undone. Send \`/deltopic ${name}\` again within 30s to confirm.`;
          await this._sendCommandResponse(channelName, warnMsg);
          return { success: true, response: warnMsg };
        }
        delete this._confirmGates[gateKey];
      }
      await this.topicManager.deleteTopic(target.id);
      if (this._activeTopicId === target.id) {
        const result = await this.switchToTopic("home");
        if (result.error) throw new Error(result.error);
      }
      const delMsg = `🗑️ **Deleted:** ${target.name}`;
      await this._sendCommandResponse(channelName, delMsg);
      return { success: true, response: delMsg };
    } catch (e) {
      const errMsg = `❌ Error deleting topic: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  };

  // ── /renametopic — rename (bare form lists) ────────────────────────────────
  proto._slashRenametopic = async function (channelName, msgText) {
    try {
      const parts = msgText.replace("/renametopic", "").trim().split(" ");
      const oldName = parts[0];
      const newName = parts.slice(1).join(" ");
      if (!oldName || !newName) {
        if (!oldName) {
          // Bare /renametopic → list topics so the user can pick one to rename
          const lines = this._formatTopicsList();
          const listMsg = lines === null
            ? TOPICS_UNAVAILABLE
            : `📋 **Topics:**\n\n${lines}\n\nSend \`/renametopic <old> <new>\` to rename — e.g. \`/renametopic Ideas Brainstorm\`.`;
          await this._sendCommandResponse(channelName, listMsg);
          return { success: true, response: listMsg };
        }
        const usageMsg = "❌ Usage: `/renametopic <old> <new>` — e.g. `/renametopic Ideas Brainstorm`";
        await this._sendCommandResponse(channelName, usageMsg);
        return { success: true, response: usageMsg };
      }
      if (!this.topicManager) return this._topicsUnavailable(channelName);
      const topics = this.topicManager.listTopics();
      const target = topics.find(t => t.name.toLowerCase() === oldName.toLowerCase() && !t.archived);
      if (!target) {
        const notFoundMsg = `❌ Topic "${oldName}" not found. Use \`/topics\` to see available topics.`;
        await this._sendCommandResponse(channelName, notFoundMsg);
        return { success: true, response: notFoundMsg };
      }
      await this.topicManager.renameTopic(target.id, newName);
      const renameMsg = `✏️ **Renamed:** ${oldName} → ${newName}`;
      await this._sendCommandResponse(channelName, renameMsg);
      return { success: true, response: renameMsg };
    } catch (e) {
      const errMsg = `❌ Error renaming topic: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  };

  // ── /memory — memory status report ─────────────────────────────────────────
  proto._slashMemory = async function (channelName) {
    try {
      const memDir = getPath("memories", this.dataDir || ".");
      const wakeupPath = this.dataDir
        ? path.join(getPath("memoryContext", this.dataDir), "projects", "WARRIOR_WAKEUP.md")
        : null;
      const knowledgePath = this.dataDir ? path.join(getPath("knowledge", this.dataDir), "KNOWLEDGE.md") : null;
      const hasWakeup = wakeupPath && memIO.exists(wakeupPath);
      const hasKnowledge = knowledgePath && memIO.exists(knowledgePath);
      const wakeupSize = hasWakeup ? memIO.sizeKB(wakeupPath) : 0;
      const knowledgeSize = hasKnowledge ? memIO.sizeKB(knowledgePath) : 0;
      // Count memory files
      let memFileCount = 0;
      try {
        memFileCount = memIO.countMemoryFiles(memDir);
      } catch (e) {
        if (global.YOY_DEBUG) console.warn("[catch]", e?.message ? e.message : String(e).slice(0, 80));
      }
      const memMsg =
        `🧠 **Memory Status**\n` +
        `- Context snapshot: ${hasWakeup ? `✅ (${wakeupSize}KB)` : "❌ none"}\n` +
        `- Knowledge base: ${hasKnowledge ? `✅ (${knowledgeSize}KB)` : "❌ none"}\n` +
        `- Memory files: ${memFileCount}\n` +
        `- Messages in context: ${this.history.length}\n\n` +
        `Use \`/reset\` to clear context or \`/topics\` to switch topics.`;
      await this._sendCommandResponse(channelName, memMsg);
      return { success: true, response: memMsg };
    } catch (e) {
      const errMsg = `❌ Memory check error: ${e.message}`;
      await this._sendCommandResponse(channelName, errMsg);
      return { success: true, response: errMsg };
    }
  };

  // ── /history — Recent conversation summary ─────────────────────────────────
  proto._slashHistory = async function (channelName) {
    const msgs = this.history.slice(-10);
    if (msgs.length === 0) {
      const emptyMsg = "📜 No history yet.";
      await this._sendCommandResponse(channelName, emptyMsg);
      return { success: true, response: emptyMsg };
    }
    const lines = msgs.map((m, i) => {
      const role = m.role === "user" ? "👤" : "🤖";
      const preview = (m.text || m.content || "").toString().replace(/\n+/g, " ").substring(0, 80);
      return `${role} ${preview}${preview.length >= 80 ? "…" : ""}`;
    });
    const histMsg = `📜 **Last ${msgs.length} messages:**\n\n${lines.join("\n")}`;
    await this._sendCommandResponse(channelName, histMsg);
    return { success: true, response: histMsg };
  };

  // ── /selftest — Full self-diagnostic & auto-QA ─────────────────────────────
  proto._slashSelftest = async function (messageData) {
    const now = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney" });
    const selfTestPrompt = `You are now in SELF-DIAGNOSTIC MODE. Run ALL tests below immediately. No permission needed. Execute each test, record the result, then produce the final report.

  ## PHASE 1 — IDENTITY
  T01. State your name, version, active model, and runtime (SDK or YAR).

  ## PHASE 2 — TOOL MAP
  T02. List every tool you have access to right now. For each: AVAILABLE or BLOCKED (state reason if blocked).

  ## PHASE 3 — LIVE TOOL TESTS (execute each)
  T03. WEB SEARCH: Search "YOY AI YOY AI" — return top result title + URL.
  T04. READ FILE: Read your own config.json. Return the first 3 keys found.
  T05. SAVE FILE: Save "selftest_${Date.now()}.txt" with content "SELFTEST OK — ${now}". Return the saved path.
  T06. MEMORY READ: Read active working memory. Return currentTask field (or "empty").
  T07. MEMORY WRITE + VERIFY: Write key="selftest_ping" value="PONG_${Date.now()}". Immediately read it back. Confirm match.
  T08. SCREENSHOT: Take a screenshot. Return the file path.
  T09. SHELL EXEC: Run: echo SELFTEST_ECHO_CHECK — return exact output. (Expected: SELFTEST_ECHO_CHECK)
  T10. OPEN URL: Fetch https://example.com — return first 100 chars of readable text.

  ## PHASE 4 — SYSTEM HEALTH
  T11. Memory system: how many memories loaded? Semantic search active? Active task?
  T12. Model routing: which model is active and why? Does it match top API key priority?
  T13. Security gate audit: list lockedMode/shell/fileAccess/screenCapture/openUrls values. Cross-check against T02 tool map — flag any mismatches.

  ## PHASE 5 — FINAL REPORT
  After all tests, produce this exact table:

  ### 🔬 YOY SELF-DIAGNOSTIC REPORT
  **Date:** ${now}

  | # | Test | Result | Notes |
  |---|------|--------|-------|
  | T01 | Identity | | |
  | T02 | Tool map | | |
  | T03 | Web search | | |
  | T04 | Read file | | |
  | T05 | Save file | | |
  | T06 | Memory read | | |
  | T07 | Memory write | | |
  | T08 | Screenshot | | |
  | T09 | Shell exec | | |
  | T10 | Open url | | |
  | T11 | Memory health | | |
  | T12 | Model routing | | |
  | T13 | Security audit | | |

  **PASS:** X  **FAIL:** X  **BLOCKED:** X

  **NEW BUGS FOUND:** (list any — be specific with file+symptom)
  **RECOMMENDATIONS:** (list any config or code changes needed)

  Then save the full report to: \`selftest_report_${new Date().toISOString().slice(0, 10)}.md\` (in the user workspace — return the absolute path you saved to)
  Confirm the save path in your response.`;

    // Inject as a user message so the AI actually runs the tests
    // CHATRO-03 owner: mutate, never rebind — relay.js re-reads messageData.text after {handled:false}; a rebound param never propagates.
    messageData.text = selfTestPrompt;
    logger.debug("[Relay] /selftest — injecting self-diagnostic prompt into AI");
  };

  // ── Dispatcher — pure routing to the nine single-duty owners above ─────────
  // (dispatch forms + dispatcher-local anchors are r39 G2/G6-pinned; arm bodies
  // live in the owners, each under the sonarjs complexity budget)
  proto._handleTopicCommands = async function (channelName, messageData) {
  const msgText = (messageData.text || "").trim();
  const _isDesktop = channelName === "desktop";
  // ── Topic slash commands (Telegram + Desktop) ──────────────────────────────
  if (msgText === "/topics") return this._slashTopics(channelName);
  if (msgText === "/newtopic" || msgText.startsWith("/newtopic ")) return this._slashNewtopic(channelName, msgText);
  if (msgText === "/switch" || msgText.startsWith("/switch ")) return this._slashSwitch(channelName, msgText);
  if (msgText === "/home") return this._slashHome(channelName);
  if (msgText === "/deltopic" || msgText.startsWith("/deltopic ")) return this._slashDeltopic(channelName, messageData, msgText, _isDesktop);
  if (msgText === "/renametopic" || msgText.startsWith("/renametopic ")) return this._slashRenametopic(channelName, msgText);
  if (msgText === "/memory") return this._slashMemory(channelName);
  if (msgText === "/history") return this._slashHistory(channelName);
  if (msgText === "/selftest") return this._slashSelftest(messageData);
  // [REMOVED] /reset hard — too dangerous, /reset is sufficient
  };
}

module.exports = { applySlashTopicMethods };
