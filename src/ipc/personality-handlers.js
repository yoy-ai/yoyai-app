const logger = require("../runtime/logger.js");

// [Debt 31.1 2026-11-22] Single owner for "key saved before relay.yar existed".
const psc = require("../chatroom/pending-sdk-config");

// Single owner: best-effort side effects. Every catch in this file logged via
// console.*, which bypasses the file logger (no stdout in packaged builds —
// effectively a silent catch). One bounded warn per failure, never throws.
function safely(label, fn) {
  try {
    fn();
  } catch (e) {
    logger.warn(`[Personality] ${label} skipped: ${e.message}`);
  }
}

// Single owner: cache invalidation — was 2 inline owners (save-personality's
// system-prompt flush + save-api-keys' provider cache clear).
function invalidateCachesBestEffort() {
  safely("system-prompt cache flush", () => {
    const ctx = require("../runtime/sdk/context");
    if (typeof ctx?._flushSystemPromptCache === "function") ctx._flushSystemPromptCache();
  });
  safely("provider cache clear", () => require("../runtime/sdk/providers").clearProviderCache());
}

// ── Personality/Skills/Routing/API-Keys/Ollama IPC Handlers ──────────────────
// Extracted from main.js — Wave 3 Monolith Extraction

module.exports = function registerPersonalityHandlers(ipcMain, deps) {
  const { loadConfig, saveConfig, BrowserWindow } = deps;
  const getRelay = () => deps.chatroomRelay();
  const syncRelay = (config) => {
    const r = getRelay();
    if (r) r.config = config;
  };
  const loadSection = (key, empty) => loadConfig()[key] || empty;

  // [A2-NAME-LIVE 2026-11-23] save-config already broadcast `config-saved` to every
  // window (security-config-handlers.js:87). save-personality did NOT — so a Settings
  // → Personality rename landed on disk and in getConfig() but the header name tag
  // kept the old value until restart (confirmed live on :9260). Broadcast here so
  // every renderer-side subscriber (header tag, model chip) re-renders immediately.
  const broadcastConfigSaved = (groups) => {
    try {
      const wins = BrowserWindow && typeof BrowserWindow.getAllWindows === "function" ? BrowserWindow.getAllWindows() : [];
      for (const w of wins) {
        if (w && !w.isDestroyed()) w.send("config-saved", { groups: groups || ["personality"] });
      }
    } catch (e) {
      logger.debug("[MAIN] config-saved broadcast skipped (save-personality): " + (e && e.message));
    }
  };

  ipcMain.handle("save-personality", (event, personality) => {
    const config = loadConfig();
    // [FIX 2026-09-23 AI-NAME-WIPE] Renderer auto-save fires before Settings
    // DOM fields are populated (boot debounce / tab switches / API-key saves),
    // sending an EMPTY aiName that would wipe a previously configured agent
    // name. Guard: never overwrite a real saved aiName with blank/"YOY"
    // default unless the incoming payload EXPLICITLY carries a user-set name.
    const prevName = config.personality && config.personality.aiName ? String(config.personality.aiName).trim() : "";
    const incomingName = personality && personality.aiName ? String(personality.aiName).trim() : "";
    const BLANK_DEFAULTS = new Set(["", "YOY", "YOY AI", "YOY AI AGENT"]);
    if (personality && prevName && !BLANK_DEFAULTS.has(prevName) && BLANK_DEFAULTS.has(incomingName)) {
      logger.debug(`[MAIN] save-personality: preserving aiName "${prevName}" (incoming was blank/default)`);
      personality = { ...personality, aiName: prevName };
    }
    // [FIX 2026-11-24 VOICE-WIPE] Same class as aiName above, and the same silent
    // data loss: the renderer builds this payload from the LIVE Settings DOM
    // (personality-settings.js:184 `voice: document.getElementById("voice-select")?.value || ""`),
    // so any auto-save that fires before the voice picker is populated sends "",
    // and `config.personality = personality` below then replaced the user's saved
    // voice with "" — no error, toast said "Saved". Every real picker value is an
    // id (kokoro::/native::/edge::/ws::/enhanced::); "" only ever means "picker
    // absent", never a user choice. Preserve the saved voice when the payload is blank.
    const prevVoice = config.personality && config.personality.voice ? String(config.personality.voice).trim() : "";
    const incomingVoice = personality && personality.voice ? String(personality.voice).trim() : "";
    if (personality && prevVoice && !incomingVoice) {
      logger.debug(`[MAIN] save-personality: preserving voice "${prevVoice}" (incoming was blank)`);
      personality = { ...personality, voice: prevVoice };
    }
    config.personality = personality;
    const result = saveConfig(config);
    if (!result || result.success !== false) broadcastConfigSaved(["personality"]);
    syncRelay(config);
    if (getRelay()) {
      logger.debug("[MAIN] Relay config updated with new personality");
      // 2026-09-17 UX FIX: flush the SDK system-prompt cache so personality
      // changes apply on the next message, not after the 3-minute TTL.
      invalidateCachesBestEffort();
    }
    if (getRelay()?.memorySystem?.identityCore) {
      const ic = getRelay().memorySystem.identityCore;
      const ownerPatch = {};
      // [P0-hardening 2026-11-01] renderer auto-save can fire before the
      // Settings DOM is populated and deliver an undefined/empty payload —
      // the aiName guard above handles blanks, but these reads crashed on
      // undefined (Boss-visible red banner class, same family as the
      // config-store TDZ bug).
      if (personality?.userCallMe) ownerPatch.preferredAddress = personality.userCallMe;
      if (personality?.userCity) ownerPatch.city = personality.userCity;
      if (personality?.userCountry) ownerPatch.country = personality.userCountry;
      if (Object.keys(ownerPatch).length > 0) {
        ic.updateOwner(ownerPatch);
        logger.debug("[MAIN] Identity core synced from personality save:", ownerPatch);
      }
    }
    return result;
  });

  ipcMain.handle("load-personality", () =>
    loadSection("personality", {
      // ── First-install defaults: English, Kokoro Bella voice ──
      langPrimary: "en",
      responseLang: "en",
      responseLangMode: "auto",
      voice: "kokoro::af_bella",
      gender: "neutral",
      style: "concise",
      language: "en",
      customInstructions: "",
    }),
  );

  ipcMain.handle("save-skills", (event, skills) => {
    const config = loadConfig();
    config.skills = skills;
    const result = saveConfig(config);
    // [DEBT w8c] drift fix: relay was never synced here (stale skills until restart) — now via syncRelay owner.
    syncRelay(config);
    return result;
  });

  ipcMain.handle("load-skills", () =>
    loadSection("skills", {
      websearch: true,
      webfetch: true,
      translate: false,
      weather: false,
    }),
  );

  ipcMain.handle("save-routing", (event, routing) => {
    const config = loadConfig();
    config.routing = { ...(config.routing || {}), ...routing };
    const result = saveConfig(config);
    syncRelay(config);
    if (getRelay()) logger.debug("[MAIN] Relay config updated with new routing");
    return result;
  });

  ipcMain.handle("load-routing", () => loadSection("routing", {}));

  ipcMain.handle("save-advanced-setting", (event, { category, setting }) => {
    const config = loadConfig();
    if (!config.advanced) config.advanced = {};
    config.advanced[category] = setting;
    const result = saveConfig(config);
    syncRelay(config);
    if (getRelay()) {
      if (getRelay().yar && typeof getRelay().yar.updateConfig === "function") {
        getRelay().yar.updateConfig(config);
      }
      logger.debug(`[MAIN] Advanced setting saved: ${category}`, setting);
    }
    return result;
  });

  ipcMain.handle("save-api-keys", (event, { keys }) => {
    const config = loadConfig();
    config.apiKeys = keys;
    if (Array.isArray(keys) && keys.length > 0) {
      const newPriorityList = keys.map((k, i) => (k?.key ? (k.provider || "unknown") + ":" + i : null)).filter(Boolean);
      if (newPriorityList.length > 0) {
        config.routing = config.routing || {};
        config.routing.priorityList = newPriorityList;
        config.routing.autoFailover = config.routing.autoFailover !== false;
        logger.debug("[MAIN] Auto-generated priorityList:", JSON.stringify(newPriorityList));
      }
    } else {
      if (config.routing) config.routing.priorityList = [];
    }
    const result = saveConfig(config);
    syncRelay(config);
    const relay = getRelay();
    if (relay) {
      invalidateCachesBestEffort();
      // 2026-09-25 fix: hot-reload the SDK agent with the NEW key set +
      // routing. Previously only save-routing called yar.updateConfig —
      // save-api-keys left the agent on its boot-time keys/models, so the
      // chat-room model label kept showing the OLD primary (or a fallback)
      // until restart. Mirrors save-routing behaviour.
      // [Debt 31.1 2026-11-22] was: silent inner guard `if (getRelay().yar ...)`
      // — a save in the relay-init window (or after a YAR init failure, where
      // relay.yar stays null) persisted the key but NEVER told the SDK layer,
      // so the next turn died on "No API key or trial token configured" until
      // restart. Live path unchanged; dead window now queues the saved config
      // for the relay-init consumer (pending-sdk-config, single owner) + one
      // bounded warn. Never silent again.
      if (relay.yar && typeof relay.yar.updateConfig === "function") {
        safely("SDK agent hot-reload", () => {
          relay.yar.updateConfig(config);
          logger.debug("[MAIN] SDK agent hot-reloaded with new API keys/routing");
        });
      } else {
        psc.setPendingSdkConfig(config, "relay exists but relay.yar not ready at save time");
        logger.warn("[Personality] save-api-keys: SDK agent not live yet — key queued for hot-reload at relay init (restart still guarantees it)");
      }
      // 2026-09-09: sync health monitor with the NEW key set — registers new
      // ids, purges legacy/stale states, and re-checks never-pinged keys.
      if (getRelay().healthMonitor) {
        safely("Health monitor sync", () => {
          getRelay().healthMonitor.updateConfig(config);
          logger.debug("[MAIN] Health monitor synced with new API keys");
        });
      }
      // 2026-09-18 fix: the internal chain (summarizer/DCIAgent) resolved its
      // provider ONCE at boot. A dead key or stale model id 400/401'd on every
      // turn after key changes — this was the 25-day silent fact-starvation
      // root cause. Re-resolve NOW with failed providers skipped.
      safely("Internal chain re-resolve", () => {
        const memSys = getRelay().memorySystem;
        if (memSys && typeof memSys.setProviderConfig === "function") {
          memSys.setProviderConfig({ apiKeys: config.apiKeys || [], primaryProvider: config.primaryProvider || null });
          memSys._skipProviders = []; // user changed keys — fresh start, un-skip
          if (typeof memSys.refreshProviders === "function") {
            const okR = memSys.refreshProviders(memSys._providerConfig, { skipProviderIds: [] });
            logger.debug("[MAIN] Internal chain re-resolved after key save:", okR ? "OK" : "no provider");
          }
        }
      });
      logger.debug("[MAIN] Relay config updated with new API keys");
    } else {
      // [Debt 31.1] the OTHER dead window: no relay AT ALL yet (boot window —
      // UAT scenario (a)). Same queue, same relay-init consumer applies it.
      psc.setPendingSdkConfig(config, "no relay/SDK agent yet at save time");
      logger.warn("[Personality] save-api-keys: SDK agent not live yet — key queued for hot-reload at relay init (restart still guarantees it)");
    }
    return result;
  });

  ipcMain.handle("load-api-keys", () => loadSection("apiKeys", []));

  // ── Ollama ──────────────────────────────────────────────────────────────
  ipcMain.handle("ollama-status", async () => {
    try {
      const { OllamaBridge } = require("../runtime/ollama-bridge");
      const bridge = new OllamaBridge({ host: "http://127.0.0.1:11434" });
      const avail = await bridge.isAvailable();
      let models = [];
      if (avail.available) {
        const raw = await bridge.listModels();
        models = (raw || []).map((m) => ({ name: m.name, size: m.size, modified: m.modified_at || m.modified }));
      }
      const os = require("os");
      const ramGb = Math.round(os.totalmem() / 1024 ** 3);
      return { available: avail.available, version: avail.version || null, models, ramGb };
    } catch (e) {
      return { available: false, error: e.message, models: [], ramGb: 0 };
    }
  });

  ipcMain.handle("ollama-pull", async (event, { model }) => {
    try {
      if (!model) return { success: false, error: "No model specified" };
      const { spawn } = require("child_process");
      const win = BrowserWindow.fromWebContents(event.sender);
      const send = (d) => {
        safely("ollama pull progress push", () => win?.webContents.send("ollama-pull-progress", d));
      };

      return await new Promise((resolve) => {
        const proc = spawn("ollama", ["pull", model], { windowsHide: true, timeout: 600000 });
        let buf = "";

        proc.stdout.on("data", (chunk) => {
          buf += chunk.toString();
          const lines = buf.split("\n");
          buf = lines.pop();
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const json = JSON.parse(trimmed);
              if (json.total && json.completed) {
                const pct = Math.round((json.completed / json.total) * 100);
                send({ step: "downloading", model, pct, completed: json.completed, total: json.total });
              }
              if (json.status === "success") {
                send({ step: "installing", model, status: json.status });
              }
            } catch (e) {
              // expected: not every ollama stdout line is JSON — debug-level + truncated so the hot stdout loop can never flood the log
              logger.debug("[Ollama] pull stdout non-JSON line skipped:", String(trimmed).slice(0, 120), e.message);
            }
          }
        });

        proc.stderr.on("data", (chunk) => {
          const msg = chunk.toString().trim();
          if (msg) send({ step: "status", model, status: msg });
        });

        proc.on("close", (code) => {
          send({ step: code === 0 ? "done" : "error", model, code });
          if (code === 0) resolve({ success: true, model });
          else resolve({ success: false, error: `Exit code ${code}` });
        });

        proc.on("error", (e) => {
          send({ step: "error", model, status: e.message });
          resolve({ success: false, error: e.message });
        });
      });
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
};
