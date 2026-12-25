// relay-slash-command-table.js — slash-command dispatch table + handler methods
// (debt 7.5 / COMPLEXITY BATCH 2, queue row 7.5). ${handleSlashCommands} kept a
// 193-pt cognitive-complexity if-chain; the 11 inline command bodies are lifted
// here byte-verbatim as proto methods, and dispatch is data-driven off
// SLASH_COMMAND_TABLE. Groups: core / admin (desktop-gated) / heal.
// Delegate families (welcome/language/stats/topic) are called from the host tail
// (byte-exact C33/C139/C663/C664 call sites); their original chain positions are
// marked by comments in the table below.
// ORIGINAL chain order (golden A/B: 48/48 cases byte-identical vs pre-split).
// /voice lives here as a two-tier split (_slashVoice -> _slashVoiceStatus/_slashVoiceSet).

const path = require("path");
const { readJsonOrDefault, pathExistsSync, writeJsonSync } = require("../runtime/util/config-io");
const { getPath } = require("../runtime/paths");
const { BrowserWindow } = require("electron");
const logger = require("../runtime/logger");
const { stageStatsLine } = require("../ai/stage-stats-lib.js");
const PriorityList = require("../shared/priority-list-resolver.js"); // single owner for priorityList read/write

// Window (ms) for double-confirm destructive remote commands (/safe, /deltopic)
const _CONFIRM_WINDOW = 30000;

// Single owner for masked key rendering (ledger A2 settings:key-list-shows-masked-tail,
// sealed FAIL 2026-11-23T04:21). [security 2026-10-29 doctrine] never emit key
// material — head OR tail — into chat output: transcripts persist locally and may
// bridge to Telegram. The debt 7.5 byte-verbatim lift of _slashKeys resurrected the
// pre-hardening substring(0,8)+tail-4 mask (8-char head leak per key); this owner is
// the only place allowed to spell a mask literal.
function maskKey(key) {
  return key ? "•••• (configured)" : "(empty)";
}

function applySlashCommandTable(proto) {
  /** status — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashStatus = async function (channelName, messageData, msgText, _isDesktop) {
    const historyCount = this.history.length;
    const historyChars = this.history.reduce((sum, m) => sum + (m.text?.length || 0), 0);
    let keyInfo = "No keys configured";
    try {
      const configPath = getPath("config", this.dataDir || ".");
      if (pathExistsSync(configPath)) {
        const cfg = readJsonOrDefault(configPath, null);
        const keys = cfg.apiKeys || [];
        // [FIX 2026-10-29] report the key that ACTUALLY served the last turn,
        // not the static #1 preference (cascade never reorders priorityList).
        const _cur = this._resolveCurrentKey(cfg);
        if (_cur.idx >= 0 && _cur.key) {
          keyInfo = this._formatKeyEntry(_cur.key, _cur.idx);
          if (_cur.source === "served") keyInfo += " (serving)";
        } else if (keys.length > 0) {
          keyInfo = this._formatKeyEntry(keys[0], 0);
        }
      }
    } catch (e) {
      if (global.YOY_DEBUG) console.warn("[catch]", e?.message ? e.message : String(e).slice(0, 80));
    }
    // ACO pressure estimate from history size
    // Context pressure simplified

    const _wakeupPath = this.dataDir
      ? require("path").join(getPath("memoryContext", this.dataDir), "projects", "WARRIOR_WAKEUP.md")
      : null;
    const _hasWakeup = _wakeupPath && pathExistsSync(_wakeupPath);

    const _nerveInfo =
      _isDesktop && this.nerveBus
        ? (() => {
            try {
              const { getFormattedStatus } = require("./nerve-endpoints");
              return "\n" + getFormattedStatus();
            } catch (_) {
              return "";
            }
          })()
        : "";
    const statusMsg =
      `📊 **YOY Status**\n` +
      `- Messages in context: ${historyCount}\n` +
      `- Context size: ${historyChars.toLocaleString()} characters\n` +
      `- Context snapshot: ${_hasWakeup ? "✅ saved" : "❌ not yet"}\n` +
      `- Active model: ${keyInfo}\n` +
      _nerveInfo +
      `\nType /help to see all commands.`;
    return await _respond(this, channelName, statusMsg);
  };

  /** help — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashHelp = async function (channelName, messageData, msgText, _isDesktop) {
    // Build help text — hide admin commands on non-desktop
    const _helpCore =
      `\u{1F916} **YOY Commands**\n\n` +
      `**Topics:**\n` +
      `\`/topics\` — List all topics\n` +
      `\`/newtopic <name>\` — Create & switch to new topic\n` +
      `\`/switch <name>\` — Switch to a topic\n` +
      `\`/home\` — Back to HOME topic\n` +
      `\`/deltopic <name>\` — Delete a topic\n` +
      `\`/renametopic <old> <new>\` — Rename a topic\n\n` +
      `**Quick Controls:**\n` +
      `\`/stop\` — Abort current task\n` +
      `\`/regenerate\` — Re-run your previous question\n` +
      `\`/nextkey\` — Switch to next API key\n` +
      `\`/sync\` — Force save memory\n` +
      `\`/voice on|off\` — Toggle voice output\n` +
      `\`/restart\` — Restart YOY (remote needs confirm)\n\n` +
      `**Settings:**\n` +
      `\`/safe\` — Toggle safe mode\n` +
      `\`/language\` — Show/switch response language\n` +
      `\`/model\` — Show/switch AI model\n\n` +
      `**Context:**\n` +
      `\`/reset\` — Full context reset\n` +
      `\`/history\` — Last 10 messages\n\n` +
      `**Info:**\n` +
      `\`/status\` — System status\n` +
      `\`/memory\` — Memory status\n` +
      `\`/tokenstats\` — Token usage statistics\n` +
      `\`/help\` — Show this message`;
    const _helpDesktop =
      `\n\n**Desktop Only:**\n` +
      `\`/keys\` — Show API keys (masked)\n` +
      `\`/selftest\` — Run full self-diagnostic\n` +
      `\`/heal\` — Show subsystem health\n` +
      `\`/heal <name>\` — Trigger recovery for a subsystem`;
    const helpMsg = _isDesktop ? _helpCore + _helpDesktop : _helpCore;
    return await _respond(this, channelName, helpMsg);
  };

  /** keys — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashKeys = async function (channelName, messageData, msgText, _isDesktop) {
    if (!_isDesktop) {
      const keysBlock = "🔒 API keys are only visible on desktop for security.";
      await this._sendCommandResponse(channelName, keysBlock);
      return { success: false, response: keysBlock };
    }
    let keysMsg = "🔑 **YOY AI — Configured Keys**\n";
    try {
      const configPath = getPath("config", this.dataDir || ".");
      if (pathExistsSync(configPath)) {
        const cfg = readJsonOrDefault(configPath, null);
        const keys = cfg.apiKeys || [];
        if (keys.length === 0) {
          keysMsg += "No API keys configured. Add one in Settings → API.";
        } else {
          keys.forEach((k, i) => {
            keysMsg += `${i + 1}. **${this._formatKeyEntry(k, i)}** — \`${maskKey(k.key)}\`\n`;
          });
        }
        // Image gen config — hide provider name
        const imgCfg = cfg.enhanced?.imageGen || cfg.security?.enhancements?.imagegen || {};
        if (imgCfg.apiKey) {
          keysMsg += `\n🎨 Image Generation — \`${maskKey(imgCfg.apiKey)}\``;
        }
      }
    } catch (e) {
      // expected: config read can fail — the user-visible "Error reading config." note below is the designed degrade path
      keysMsg += "Error reading config.";
    }
    return await _respond(this, channelName, keysMsg);
  };

  /**
   * regenerate — re-run the PREVIOUS user question (#83).
   *
   * WHY: measured 2026-11-22 on :9240 (b8c95923b) with a full-DOM sweep: there is no Regenerate control anywhere in the
   * UI, and no slash equivalent either. A user who gets a wrong answer must retype the question, which creates a NEW turn
   * with the bad answer still in context — the retyped question is measured against its own failure.
   *
   * How: find the last user message in this topic's history, put its text back on messageData and return
   * `{ handled: false }` so the normal AI pipeline runs it as a fresh turn. Deliberately NOT a UI feature (that needs
   * history and token plumbing this table must not own) — a keyboard escape hatch that works today.
   *
   * Known and accepted cost: the re-run appears in history as another user turn. That is visible, not hidden.
   */
  proto._slashRegenerate = async function (channelName, messageData) {
    let last = "";
    try {
      const hist = Array.isArray(this.history) ? this.history : [];
      for (let i = hist.length - 1; i >= 0; i--) {
        const m = hist[i];
        if (m && m.role === "user") {
          // topic-history entries store the bubble text as .text (see dedup key topic-history-family.js:406 m.text||m.content); .content is never populated -> /regenerate always said "Nothing to regenerate" (A5 chat:regenerate-keeps-context R3 live FAIL 2026-11-22)
          const t = String(m.text || m.content || "").trim();
          if (t) {
            last = t;
            break;
          }
        }
      }
    } catch (e) {
      logger.debug("[Relay] /regenerate history scan failed:", e.message);
    }
    if (!last) {
      return await _respond(this, channelName, "⚠️ **Nothing to regenerate** — no earlier question in this topic.");
    }
    messageData.text = last;
    messageData._isRegenerate = true;
    logger.info("[Relay] /regenerate — re-running the previous user question");
    return { handled: false }; // fall through to the normal AI pipeline
  };

  /** stop — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashStop = async function (channelName, messageData, msgText, _isDesktop) {
    let stopped = false;
    // AutoLoop abort — stop any running auto-loop session first
    let autoLoopStopped = false;
    try {
      if (this.autoLoop) {
        const active = this.autoLoop.listActive();
        if (active.length > 0) {
          this.autoLoop.abortAll();
          autoLoopStopped = true;
        }
      }
    } catch (e) {
      logger.debug("[Relay] /stop autoLoop.abortAll() error:", e.message);
    }
    try {
      stopped = this.abortCurrentMission();
      logger.debug("[Relay] /stop abortCurrentMission() result:", stopped);
    } catch (e) {
      console.warn("[Relay] /stop error:", e.message);
    }
    const stopMsg = autoLoopStopped
      ? `⛔ **AutoLoop stopped** — all iterations aborted. Ready for your next message.`
      : stopped
        ? `⛔ **Stopped** — current task aborted. Ready for your next message.`
        : `⛔ **Stop** — no active task found (may have already finished). Ready for your next message.`;
    return await _respond(this, channelName, stopMsg);
  };

  /** nextkey — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashNextkey = async function (channelName, messageData, msgText, _isDesktop) {
    try {
      const cfg = _readCfg(this);
      const keys = cfg.apiKeys || [];
      // [2026-12-07 Charles — keyed E2E, P0] Keys on disk are SEALED at rest (secret-at-rest.js). The
      // live, DECRYPTED keys already sit in this.config.apiKeys. Use those for anything that selects,
      // labels or routes a key, and NEVER copy the disk list back into memory: that replaced the
      // decrypted keys with ciphertext, so every later call failed "Authentication Fails ****xpu8"
      // until restart (found by /model 2 on a keyed UAT instance, main 475e18c66).
      const liveKeys = Array.isArray(this.config?.apiKeys) && this.config.apiKeys.length ? this.config.apiKeys : keys;
      let keysMsg = "";
      if (keys.length === 0) {
        keysMsg += "No API keys configured. Add one in Settings → API.";
      } else {
        liveKeys.forEach((k, i) => {
          // [security 2026-10-29] never render key material in chat output (transcripts
          // persist locally and may bridge to Telegram). Provider+label is enough.
          keysMsg += `${i + 1}. **${this._formatKeyEntry(k, i)}** — ${maskKey(k.key)}\n`;
        });
      }
      // Image gen config — hide provider name
      const imgCfg = cfg.enhanced?.imageGen || cfg.security?.enhancements?.imagegen || {};
      if (imgCfg.apiKey) {
        keysMsg += `\n🎨 Image Generation — ${maskKey(imgCfg.apiKey)}`;
      }
      // FIX: Resolve current active key from priorityList — use provider match
      // instead of raw index (indices become stale after add/remove/move)
      const priorityList = cfg.routing?.priorityList || [];
      let currentIdx = 0;
      if (priorityList.length > 0) {
        // [2026-12-07 Grace] entry 0 is read with the LIST's format by the shared resolver — digits
        // alone are not an index (global vs provider ordinal differ when a provider's keys do not
        // start at 0). Provider match stays as the fallback for a stale entry.
        const firstHit = PriorityList.resolveFirst(priorityList, liveKeys);
        if (firstHit.index >= 0 && firstHit.key) {
          currentIdx = firstHit.index;
        } else {
          const matchIdx = liveKeys.findIndex((k) => k.provider === PriorityList.providerName(priorityList[0]));
          currentIdx = matchIdx >= 0 ? matchIdx : 0;
        }
      }
      // Rotate to next key (wrap around)
      const nextIdx = (currentIdx + 1) % liveKeys.length;
      const selectedKey = liveKeys[nextIdx];
      // Rebuild priorityList (canonical) — only routing changes, on disk AND in memory. The disk file
      // keeps its sealed keys byte-for-byte; memory keeps its decrypted ones.
      cfg.routing = cfg.routing || {};
      cfg.routing.priorityList = PriorityList.buildPriorityList(liveKeys, nextIdx);
      _writeCfg(this, cfg);
      this.config = { ...this.config, routing: cfg.routing };
      // The newly selected route gets a fresh start through the router's real API. (This used to call
      // smartRouter._degraded, which does not exist — every /nextkey ended in "Cannot read properties
      // of undefined (reading 'delete')" AFTER the switch had already been persisted.)
      if (this.smartRouter && typeof this.smartRouter.recordSuccess === "function") {
        this.smartRouter.recordSuccess(`${selectedKey.provider}:${nextIdx}`);
      }
      const switchMsg = `🔄 **Switched to Key ${nextIdx + 1} of ${keys.length}** — ${this._formatKeyEntry(selectedKey, nextIdx)}`;
      return await _respond(this, channelName, switchMsg);
    } catch (e) {
      const errMsg = `❌ Error switching key: ${e.message}`;
      return await _respond(this, channelName, errMsg);
    }
  };

  /** safe — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashSafe = async function (channelName, messageData, msgText, _isDesktop) {
    // Require confirmation on remote channels
    if (!_isDesktop) {
      const gateKey = "safe_" + (messageData.chatId || messageData.userId || "remote");
      const lastAsked = this._confirmGates[gateKey];
      if (!lastAsked || Date.now() - lastAsked > _CONFIRM_WINDOW) {
        this._confirmGates[gateKey] = Date.now();
        const warnMsg = "⚠️ **Safe Mode** toggles desktop security. Send `/safe` again within 30s to confirm.";
        return await _respond(this, channelName, warnMsg);
      }
      delete this._confirmGates[gateKey];
    }
    try {
      const cfg = _readCfg(this);
      cfg.security = cfg.security || {};
      const currentMode = cfg.security.lockedMode !== false; // default true
      cfg.security.lockedMode = !currentMode;
      _writeCfg(this, cfg);
      const safeMsg = cfg.security.lockedMode
        ? "🔒 **Safe Mode ON** — Desktop control restricted. Shell & file access disabled."
        : "🔓 **Safe Mode OFF** — Desktop control enabled. Full access restored.";
      return await _respond(this, channelName, safeMsg);
    } catch (e) {
      const errMsg = `❌ Error toggling safe mode: ${e.message}`;
      return await _respond(this, channelName, errMsg);
    }
  };

  /** restart — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashRestart = async function (channelName, messageData, msgText, _isDesktop) {
    const _rConfirm = msgText.trim().toLowerCase() === "/restart confirm";
    if (!_isDesktop && !_rConfirm) {
      const askConfirm =
        "⚠️ **Remote restart requested.**\nTo confirm, send `/restart confirm`\n(Ignore to cancel — nothing happened yet.)";
      await this._sendCommandResponse(channelName, askConfirm);
      return { success: false, response: askConfirm };
    }
    if (!_isDesktop) {
      const restartBlock = "🔒 /restart is desktop-only for security. Remote restart can destabilize your session.";
      await this._sendCommandResponse(channelName, restartBlock);
      return { success: false, response: restartBlock };
    }
    const restartMsg = "🔁 **Restarting YOY AI...** — I'll be back in a moment with your settings and memory intact.";
    await this._sendCommandResponse(channelName, restartMsg);
    // Trigger restart after a short delay so the message gets sent first
    setTimeout(() => {
      try {
        const { app } = require("electron");
        app.relaunch();
        app.exit(0);
      } catch (e) {
        console.error("[Relay] /restart failed:", e.message);
      }
    }, 1500);
    return { success: true, response: restartMsg };
  };

  /** heal — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashHeal = async function (channelName, messageData, msgText, _isDesktop) {
    const subsystem = msgText.replace("/heal", "").trim();
    if (!this.nerveBus) {
      await this._sendCommandResponse(channelName, "⚠️ Nerve system not active.");
      return { success: true, response: "Nerve system not active" };
    }
    if (!subsystem) {
      // Show available subsystems
      const statuses = this.nerveBus.getAllStatuses();
      const list = Object.entries(statuses)
        .map(
          ([name, info]) =>
            `${info.status === "healthy" ? "🟢" : info.status === "degraded" ? "🟡" : "🔴"} \`${name}\` — ${info.status}`,
        )
        .join("\n");
      await this._sendCommandResponse(
        channelName,
        `🧠 **Subsystem Health**\n\n${list}\n\nUse \`/heal <name>\` to trigger recovery.`,
      );
      return { success: true, response: list };
    }
    const result = await this.nerveBus.triggerRecovery(subsystem);
    if (result.success) {
      await this._sendCommandResponse(channelName, `✅ **${subsystem}** recovered successfully.`);
    } else {
      await this._sendCommandResponse(
        channelName,
        `❌ **${subsystem}** recovery failed: ${result.error}\nTry \`/restart\` for a full restart.`,
      );
    }
    return { success: true, response: JSON.stringify(result) };
  };

  /** sync — lifted byte-verbatim from _handleSlashCommands (debt 7.5). */
  proto._slashSync = async function (channelName, messageData, msgText, _isDesktop) {
    try {
      const syncResults = [];

      // 1. Save context snapshot (WARRIOR_WAKEUP)
      if (this._saveContextSnapshot) {
        try {
          await this._saveContextSnapshot();
          syncResults.push("✅ Context snapshot saved");
        } catch (e) {
          // best-effort: context snapshot is optional — failure lands in the user-visible sync report below
          syncResults.push(`⚠️ Context snapshot failed: ${e.message}`);
        }
      }

      // 2. Save chat history
      if (this.history && this.history.length > 0) {
        try {
          const histPath = path.join(this.dataDir || ".", "chat_history.json");
          writeJsonSync(histPath, this.history);
          syncResults.push(`✅ Chat history saved (${this.history.length} messages)`);
        } catch (e) {
          // best-effort: chat-history save is optional — failure lands in the user-visible sync report below
          syncResults.push(`⚠️ Chat history failed: ${e.message}`);
        }
      } else {
        syncResults.push("ℹ️ No chat history to save");
      }

      // 4. Save config
      if (this._saveConfig) {
        try {
          const cfg = _readCfg(this);
          this._saveConfig(cfg);
          syncResults.push("✅ Config saved");
        } catch (e) {
          // best-effort: config save is optional — failure lands in the user-visible sync report below
          syncResults.push(`⚠️ Config failed: ${e.message}`);
        }
      }

      const syncMsg = `💾 **Memory Sync Complete**\n\n${syncResults.join("\n")}`;
      return await _respond(this, channelName, syncMsg);
    } catch (e) {
      const errMsg = `❌ Sync error: ${e.message}`;
      return await _respond(this, channelName, errMsg);
    }
  };

  /** voice dispatcher — debt 7.5 two-tier split (31-pt -> status + set owners). */
  proto._slashVoice = async function (channelName, messageData, msgText, _isDesktop) {
    if (msgText === "/voice") return this._slashVoiceStatus(channelName);
    const arg = msgText.split(" ")[1]?.toLowerCase().trim();
    if (arg === "on") return this._slashVoiceSet(channelName, true);
    if (arg === "off") return this._slashVoiceSet(channelName, false);
    try {
      const usageMsg = "⚠️ Use `/voice on` or `/voice off`. Or just `/voice` to see current settings.";
      return await _respond(this, channelName, usageMsg);
    } catch (e) {
      return await _respond(this, channelName, _voiceFail(e));
    }
  };

  /** voice status — `/voice` (shows current settings; config read degrades to defaults). */
  proto._slashVoiceStatus = async function (channelName) {
    try {
      const cfg = _readCfg(this);
      const v = cfg.voice || {};
      const enabled = v.enabled !== false;
      const voiceName = v.voice || "Default";
      const premiumVoice = v.premium === true;
      const statusMsg =
        `🎙️ **Voice Settings**\n` +
        `- Status: ${enabled ? "✅ Enabled" : "❌ Disabled"}\n` +
        `- Voice: ${voiceName}${premiumVoice ? " (Premium)" : " (Standard)"}\n\n` +
        `Use \`/voice on\` or \`/voice off\` to toggle.`;
      return await _respond(this, channelName, statusMsg);
    } catch (e) {
      return await _respond(this, channelName, _voiceFail(e));
    }
  };

  /** voice set — `/voice on|off` (persist + push voice-toggle IPC to renderer). */
  proto._slashVoiceSet = async function (channelName, enabled) {
    try {
      const cfg = _readCfg(this);
      cfg.voice = cfg.voice || {};
      cfg.voice.enabled = enabled;
      _writeCfg(this, cfg);
      // v1.6.6: Push voice-toggle IPC to renderer so TTS (de)activates in real-time
      try {
        const wins = BrowserWindow.getAllWindows?.() || [];
        if (wins.length > 0) wins[0].webContents.send("voice-toggle", { enabled });
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
      const setMsg = enabled
        ? "🎙️ **Voice ON** — YOY will speak responses aloud."
        : "🔇 **Voice OFF** — YOY will respond in text only.";
      return await _respond(this, channelName, setMsg);
    } catch (e) {
      return await _respond(this, channelName, _voiceFail(e));
    }
  };

  /** tokenstats — lifted from _handleSlashCommands (debt 7.5; arrow+optional-chain to satisfy biome gate, 2026-11-17). */
  proto._slashTokenstats = async (channelName, messageData, msgText, _isDesktop) => {
    try {
      const { getTokenStatsSummary } = require("../ai/engine");
      const s = getTokenStatsSummary(msgText.slice(12).trim() || null);
      if (!s?.entries)
        return { success: true, response: "📊 Token stats: no entries for " + (s ? s.day : "today") + "." };
      const rows = Object.values(s.providers).sort((a, b) => b.calls - a.calls);
      const tot = rows.reduce((a, r) => ({ p: a.p + r.prompt, c: a.c + r.cached, n: a.n + r.calls }), {
        p: 0,
        c: 0,
        n: 0,
      });
      let out = "📊 **Token Stats — " + s.day + "** (" + s.entries + " calls)\n";
      for (const r of rows)
        out +=
          "• " +
          r.provider +
          "/" +
          r.model +
          ": " +
          r.calls +
          " calls, " +
          r.prompt.toLocaleString() +
          " prompt, **" +
          r.cacheHitPct +
          "% cached**\n";
      out += "\n**TOTAL**: " + tot.n + " calls | cacheHit " + (tot.p > 0 ? Math.round((tot.c / tot.p) * 100) : 0) + "%";
      out += stageStatsLine(); // [AME C139 / speed-p3] which stage eats the latency budget
      return { success: true, response: out };
    } catch (e) {
      return { success: true, response: "⚠️ /tokenstats failed: " + (e && e.message ? e.message : String(e)) };
    }
  };
}

const SLASH_COMMAND_TABLE = [
  // welcome (/start /reset /clear) delegate ran here in the original chain — now called from the host tail, same position
  { name: "status", match: ["/status"], handler: "_slashStatus", group: "core" },
  { name: "help", match: ["/help"], handler: "_slashHelp", group: "core" },
  { name: "keys", match: ["/keys"], handler: "_slashKeys", group: "admin" },
  { name: "regenerate", match: ["/regenerate", "/retry"], handler: "_slashRegenerate", group: "core" },
  { name: "stop", match: ["/stop", "/cancel"], handler: "_slashStop", group: "core" },
  { name: "nextkey", match: ["/nextkey"], handler: "_slashNextkey", group: "core" },
  { name: "safe", match: ["/safe"], handler: "_slashSafe", group: "admin" },
  { name: "restart", match: ["/restart"], prefix: "/restart ", handler: "_slashRestart", group: "admin" },
  { name: "heal", prefix: "/heal", handler: "_slashHeal", group: "heal" },
  { name: "sync", match: ["/sync"], handler: "_slashSync", group: "core" },
  { name: "voice", match: ["/voice"], prefix: "/voice ", handler: "_slashVoice", group: "core" },
  // language delegate ran here (after /voice, before /tokenstats) — now called from the host tail, same position
  { name: "tokenstats", match: ["/tokenstats"], handler: "_slashTokenstats", group: "core" },
  // stats (/model /usage) delegate ran here — now called from the host tail, same position
  // topic (topics/memory/selftest) delegate ran here LAST — now called from the host tail, same position
];

module.exports = { applySlashCommandTable, SLASH_COMMAND_TABLE, _CONFIRM_WINDOW };

// Single owner for the 17 hand-copied "send + {success,response}" reply envelopes above.
// Declared at EOF, not at the top: w1110-a59 pins sentinel comments at exact lines
// 144/356/368/383, so adding lines above them would break A59-1. Hoisting makes
// the position irrelevant to correctness. `return await` (not bare `return`) keeps
// a rejection from _sendCommandResponse catchable by each caller's own catch block.
async function _respond(relay, channelName, message) {
  await relay._sendCommandResponse(channelName, message);
  return { success: true, response: message };
}
// Single owner for the 3 hand-copied "❌ Voice toggle error" catch envelopes above.
function _voiceFail(e) {
  return `❌ Voice toggle error: ${e.message}`;
}
// Single owner for the 5 hand-copied getPath+readJsonOrDefault config-read preambles above.
function _readCfg(relay) {
  return readJsonOrDefault(getPath("config", relay.dataDir || "."), {});
}
// Single owner for the 3 config writes above (/nextkey /safe /voice), and the write-side
// twin of _readCfg: same derivation, so the path has exactly one owner per direction.
// Fixes the P1 runtime bug (debt row 8.0): those sites referenced an out-of-scope
// `configPath` and threw `ReferenceError: configPath is not defined` — a user typing
// the command got a crash instead of a switch.
function _writeCfg(relay, cfg) {
  writeJsonSync(getPath("config", relay.dataDir || "."), cfg);
}
