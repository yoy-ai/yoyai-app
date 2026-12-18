/**
 * YOY Topic Sidebar — UI Component
 *
 * Renders the topic sidebar in the renderer process.
 * Handles topic list display, switching, creation, and active state.
 * Communicates with main process via IPC.
 */

// ═══════════════════════════════════════════════════════════════════════════
// TOPIC SIDEBAR MODULE
// ═══════════════════════════════════════════════════════════════════════════

const TopicSidebar = {
  // ── State ────────────────────────────────────────────────────────────────
  _topics: [],
  _activeTopicId: "home",
  _sidebarVisible: false,
  _sidebarWidth: 280,
  _searchQuery: "",
  _topicStatus: {}, // { topicId: "idle"|"streaming"|"result-pending"|"read" }
  _initialized: false, // double-init guard (DOMContentLoaded + 3s safety-net both fired)
  _creating: false, // re-entrancy guard for createNewTopic (prevents stacked modals)
  _cachedMessages: {}, // { topicId: [DOM elements] } — cache rendered messages
  _drafts: {}, // { topicId: string } — per-topic unsent input drafts (survive topic switches)

  // ── DOM Elements ──────────────────────────────────────────────────────────
  _el: null, // Root sidebar element
  _listEl: null, // Topic list container
  _searchEl: null, // Search input

  // ── CSS (injected once) ─────────────────────────────────────────────────
  _cssInjected: false,

  ...topicSidebarCssPart(),

  // ── Initialization ────────────────────────────────────────────────────────

  async init() {
    if (this._initialized) return; // guard: DOMContentLoaded + setTimeout(3000) both call init()
    this._initialized = true;
    this._injectCSS();
    this._createSidebarDOM();

    // ── Register event listeners ──
    // Listen for topic history rendering
    window.addEventListener("yoy:topic-switched", (e) => this._onTopicSwitched(e));

    // Listen for topic updates from backend (create/delete/switch from other sources)
    if (window.electronAPI?.receive) {
      window.electronAPI.receive("topic:updated", (data) => {
        this.refresh();
      });
      // Listen for topic status updates (streaming/result-pending/read)
      window.electronAPI.receive("topic:status", (data) => {
        if (data?.topicId && data.status) {
          this.setTopicStatus(data.topicId, data.status);
        }
      });
      // Listen for stream-chunk to mark active topic as streaming
      window.electronAPI.receive("stream-chunk", (data) => {
        // Use the stream's bound topicId (parallel multi-task safe) — NOT the current
        // active topic, which may have changed since this topic started streaming.
        this.setTopicStatus(data?.topicId || this._activeTopicId, "streaming");
      });
      // Listen for stream-done to mark active topic as result-pending
      window.electronAPI.receive("stream-done", (data) => {
        const _doneTopicId = data?.topicId || this._activeTopicId;
        if (_doneTopicId !== "home") {
          this.setTopicStatus(_doneTopicId, "result-pending");
        }
      });
    }

    await this.refresh();

    // ── SPLIT-BRAIN FIX: Sync renderer active topic with BACKEND at boot ──
    // The relay restores its active topic from meta.json (persisted across restarts),
    // but this renderer defaulted to "home" — so streams tagged with the backend's
    // active topic were dropped by the topic-isolation guard ("not my topic — drop
    // rendering"). Sync from topic:list (which returns activeTopicId) so both sides
    // agree BEFORE any stream-chunk can arrive. This was the root cause of
    // "response visible on Telegram but main chatroom blank" (2026-08-23).
    // ── BOOT HISTORY LOAD WITH RETRY (2026-09-04) ──────────────────────────────
    // The old code gave up after ONE failed topic:list/topic:history call. When
    // the relay lost the init race, the chatroom stayed empty for the whole
    // session until the user manually switched topics. Now: retry the sync+load
    // with backoff until history actually renders (max ~15s), because a blank
    // HOME after restart is the single worst UX this app has.
    const _bootLoad = async () => {
      try {
        const sync = await window.electronAPI.invoke("topic:list");
        if (sync?.success && sync.activeTopicId) {
          if (sync.activeTopicId !== this._activeTopicId) {
            console.log(
              `[TopicSidebar] Boot sync: "${this._activeTopicId}" → "${sync.activeTopicId}" (backend persisted topic)`,
            );
            this._activeTopicId = sync.activeTopicId;
          }
          // ALWAYS load the active topic's history at boot — even when it equals the
          // renderer default ("home"). Previously this only ran when IDs differed, so
          // a backend-persisted "home" topic booted an EMPTY chatroom while all real
          // history sat on disk in topics/home/history.json (root cause of
          // "lost chart history after restart", 2026-08-25).
          try {
            const hist = await window.electronAPI.invoke("topic:history", sync.activeTopicId);
            const histArr = hist?.history || [];
            if (!Array.isArray(histArr) || histArr.length === 0) return false; // retry — disk may still be syncing
            // 2026-10-15: the legacy boot path's 2s mutex window can beat this
            // retry loop on a slow boot. If it already rendered, do NOT render
            // again (prevents duplicate history bubbles after restart).
            if (window._yoyBootHistoryRendered === true) return true;
            window._yoyBootHistoryRendered = true; // v1.5.218: claim boot mutex — legacy relay path must skip
            try {
              if (typeof window._yoyHideBootSkeleton === "function") window._yoyHideBootSkeleton();
            } catch (err) { _yoySidebarHeadDegraded.log("boot_skeleton_hide_head", err); }
            window.dispatchEvent(
              new CustomEvent("yoy:topic-switched", {
                detail: { topicId: sync.activeTopicId, history: histArr },
              }),
            );
            // [2026-10-06 fix] Show the active topic label AT BOOT. Previously
            // _updateHeaderLabel only ran on manual topic switches, so after a
            // restart the header label stayed empty until the user switched
            // topics once — users could not tell whether they were on HOME.
            try {
              const tid = sync.activeTopicId;
              const known = (this._topics || []).find((t) => t && t.id === tid);
              this._updateHeaderLabel(known || { isHome: tid === "home", name: tid === "home" ? "HOME" : tid });
            } catch (err) { _yoySidebarHeadDegraded.log("header_label_restore", err); }
            return true;
          } catch (_) {
            return false; /* retry */
          }
        }
        return false; // relay not ready yet — retry
      } catch (_) {
        return false; /* topic list unavailable — retry */
      }
    };
    for (let attempt = 1; attempt <= 6; attempt++) {
      if (await _bootLoad()) break;
      if (attempt < 6) await new Promise((r) => setTimeout(r, attempt * 500)); // 0.5s,1s,1.5s,2s,2.5s
    }

    // RETRY GUARD: if the first refresh failed (e.g. electronAPI bridge not ready
    // yet, transient IPC error), retry up to 5 times with 500ms delay so the topic
    // sidebar ALWAYS populates. An empty _topics = broken topic switching UX.
    if (!this._topics || this._topics.length === 0) {
      for (let attempt = 1; attempt <= 5; attempt++) {
        await new Promise((r) => setTimeout(r, 500));
        await this.refresh();
        if (this._topics && this._topics.length > 0) {
          console.log(`[TopicSidebar] Topic list populated on retry #${attempt}`);
          break;
        }
      }
    }

    // Restore sidebar width from localStorage
    const savedWidth = localStorage.getItem("yoy-topic-sidebar-width");
    if (savedWidth) {
      this._sidebarWidth = parseInt(savedWidth, 10);
      document.documentElement.style.setProperty("--topic-sidebar-width", savedWidth + "px");
    }

    this._setupResizeHandle();
    this._setupEventListeners();
    console.log("[TopicSidebar] Initialized with topic status tracking");

    // ── i18n: re-render on language change (P0-3) ──
    window.addEventListener("yoy-language-changed", () => {
      try {
        if (this._listEl) this.refresh();
      } catch (err) {
        /* sidebar not mounted yet — ignore */ _yoySidebarHeadDegraded.log("language_rerender", err);
      }
    });
  },

  // ── Event listeners ──
  _setupEventListeners() {
    const homeBtn = this._el?.querySelector(".yoy-topic-home-btn");
    if (homeBtn) homeBtn.addEventListener("click", () => this.switchTo("home"));

    const newBtn = this._el?.querySelector("#yoy-topic-new-btn");
    if (newBtn) newBtn.addEventListener("click", () => this.createNewTopic());

    if (this._searchEl) {
      this._searchEl.addEventListener("input", (e) => {
        this._searchQuery = e.target.value.toLowerCase();
        this._renderTopicList();
      });
    }

    if (window.electronAPI?.receive) {
      window.electronAPI.receive("topic:updated", () => this.refresh());
    }
  },

  // ── Topic History Renderer ────────────────────────────────────────────────
  // Called when yoy:topic-switched event fires
  _onTopicSwitched(e) {
    const { topicId, history } = e.detail;
    const messagesEl = document.querySelector(".messages") || document.getElementById("messages");
    if (!messagesEl) return;

    // Clear any existing content
    messagesEl.innerHTML = "";

    // v1.5.218 (B): flush buffered stream text for THIS topic into a live
    // continuation bubble — the user sees 'continue from streaming' instead of
    // a dead gap when returning mid-response.
    try {
      const _buf = window._topicStreamBuffers && window._topicStreamBuffers[topicId];
      if (_buf && typeof _buf.text === "string" && _buf.text.trim().length > 0) {
        const _bEl = document.createElement("div");
        _bEl.className = "message ai-message";
        _bEl.id = "stream-msg-" + (_buf.streamId || "buffered-" + topicId);
        _bEl.textContent = _buf.text;
        messagesEl.appendChild(_bEl);
        console.log(
          "[TopicSidebar] Flushed " +
            _buf.text.length +
            " buffered chars for topic " +
            topicId +
            (_buf.done ? " (stream done)" : " (still streaming)"),
        );
        if (_buf.done) {
          delete window._topicStreamBuffers[topicId];
        }
      } else if (window._topicStreamBuffers) {
        delete window._topicStreamBuffers[topicId]; // stale entry — nothing buffered
      }
    } catch (err) {
      /* flush must never break topic render */ _yoySidebarHeadDegraded.log("stream_flush", err);
    }

    // HISTORY-RESTORE FIX: If backend returned empty but we have cached DOM messages
    // for this topic (from a previous visit this session), restore those instead —
    // the backend file may have been emptied by a topic-switch race.
    let historyToRender = history || [];
    if (
      (!historyToRender || historyToRender.length === 0) &&
      this._cachedMessages &&
      this._cachedMessages[topicId] &&
      this._cachedMessages[topicId].length > 0
    ) {
      const cached = this._cachedMessages[topicId];
      historyToRender = cached; // v1.5.218 (A2): keep full objects — richCards ride along
      console.log(`[TopicSidebar] Restored ${cached.length} cached messages for topic ${topicId} (backend was empty)`);
    }

    // ── TOPIC-SWITCH TTS FIX: suppress auto-speak while re-rendering history ──
    // Without this, addMessage() auto-speaks EVERY assistant history message on
    // topic switch (same bug as startup history load). Set _suppressTTS so history
    // bubbles are rendered silently, then restore after.
    const _wasSuppressing = typeof window._suppressTTS !== "undefined" ? window._suppressTTS : false;
    if (typeof window._setSuppressTTS === "function") window._setSuppressTTS(true);

    if (historyToRender && historyToRender.length > 0) {
      historyToRender.forEach((msg) => {
        // [2026-11-20 Charles] A message body is not guaranteed to be a string. Content parts, tool payloads and
        // error objects all reach here, and the user branch below calls .replace() — which threw
        // "cleanText.replace is not a function" twice per turn on a live instance. The normalisation must happen
        // here AND inside the guard, because the guard below exists precisely to survive one poisoned message.
        const rawText = msg && (msg.text !== undefined && msg.text !== null ? msg.text : msg.content);
        const text = typeof rawText === "string" ? rawText : rawText == null ? "" : (() => {
          try { return JSON.stringify(rawText); } catch (_) { return String(rawText); }
        })();
        if (!text) return;

        // Skip system error messages
        if (text.startsWith("[AI error:") || text.startsWith("❌ Error:") || text.startsWith("❌ No response")) return;

        let cleanText =
          msg.role === "user"
            ? text
                .replace(/^__YOY_THINK__\s*/i, "")
                .replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*?\[\[\/INTERNAL-MEMORY-CONTEXT\]\]\s*/g, "")
                .replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*$/g, "")
                .replace(/\[\[\/INTERNAL-MEMORY-CONTEXT\]\]/g, "")
            : text;

        // Use addMessage if available, otherwise create raw bubble
        // 2026-11-08 (Boss blocker): per-message guard — one poisoned history
        // message must never abort the whole topic render loop (the "chat
        // history disappeared after restart" blank-chatroom signature).
        // addMessage is now also unthrowable (wrapper); belt-and-suspenders.
        let _anchorEl = null;
        try {
          if (typeof window.addMessage === "function" || typeof addMessage === "function") {
            const fn = typeof addMessage === "function" ? addMessage : window.addMessage;
            _anchorEl = fn(cleanText, msg.role === "user" ? "user" : "assistant", false, msg.timestamp);
          } else {
            // Fallback: create raw message bubble
            const bubble = document.createElement("div");
            bubble.className = "message " + (msg.role === "user" ? "user-message" : "ai-message");
            bubble.textContent = cleanText;
            messagesEl.appendChild(bubble);
            _anchorEl = bubble;
          }
        } catch (_msgErr) {
          console.log(
            "[TopicSidebar] history msg render failed — skipped:",
            (_msgErr && _msgErr.message) || _msgErr,
          );
        }

        // v1.5.214: re-hydrate persisted rich cards for this topic message
        // v1.5.215: anchor each card right after its OWN message (not chat bottom)
        // v1.5.217: topicSwitch flag re-enables card render (restart suppression
        // stays in force — v1.5.216 — because anchor reliability differs between
        // the two paths; topic switch renders sequentially so anchors are stable)
        if (msg.richCards?.length) {
          msg.richCards.forEach((rc) => {
            try {
              if (typeof window.addRichCard === "function") {
                window.addRichCard({ ...rc, restoreOnly: false, topicSwitch: true, anchorEl: _anchorEl });
              }
            } catch (err) {
              /* one card failing must not break topic render */ _yoySidebarHeadDegraded.log("rich_card_restore", err);
            }
          });
        }

        // v1.5.218 (A): re-hydrate persisted user attachments (images/files).
        // _attachments carry {name, mimeType, url, localPath} per relay.js history.
        // Without this, switching topics/restart shows text-only history —
        // uploaded images and file cards vanish (UX bug Boss hit 2026-09-17).
        if (Array.isArray(msg._attachments) && msg._attachments.length) {
          msg._attachments.forEach((att) => {
            try {
              if (!att) return;
              const src = att.url || att.localPath || att.fileUrl || null;
              const mime = att.mimeType || att.type || "";
              const isImg = mime.startsWith("image/") || /\.(png|jpe?g|gif|webp|svg)$/i.test(att.name || "");
              if (isImg && src) {
                const img = document.createElement("img");
                img.className = "message user-message msg-attachment-img";
                img.src = src;
                img.alt = att.name || "attachment";
                img.style.maxWidth = "280px";
                img.style.maxHeight = "220px";
                img.style.borderRadius = "12px";
                img.style.marginTop = "6px";
                img.style.display = "block";
                img.style.cursor = "pointer";
                img.onclick = () => window.open(src, "_blank");
                messagesEl.appendChild(img);
              } else if (att.name) {
                const chip = document.createElement("div");
                chip.className = "message user-message msg-attachment-chip";
                chip.textContent = "📎 " + att.name + (att._inlineStripped ? " (on disk)" : "");
                chip.style.fontSize = "13px";
                chip.style.opacity = "0.85";
                chip.style.marginTop = "4px";
                messagesEl.appendChild(chip);
              }
            } catch (err) {
              /* one attachment failing must not break topic render */ _yoySidebarHeadDegraded.log("attachment_chip_restore", err);
            }
          });
        }
      });
    }

    // Restore _suppressTTS state after history render (see TOPIC-SWITCH TTS FIX above)
    if (typeof window._setSuppressTTS === "function") window._setSuppressTTS(_wasSuppressing);

    // Scroll to bottom
    messagesEl.scrollTop = messagesEl.scrollHeight;
  },

  // ── Topic Status Management ───────────────────────────────────────────────
  setTopicStatus(topicId, status) {
    this._topicStatus[topicId] = status;
    // Boss UX spec: 'read' = seen = no indicator at all (only streaming spinner / result-pending green dot exist)
    this._updateTopicStatusUI(topicId);
  },

  _updateTopicStatusUI(topicId) {
    const item = this._el?.querySelector(`.yoy-topic-item[data-topic-id="${topicId}"]`);
    if (!item) return;

    // Remove old status indicator
    const oldDot = item.querySelector(".yoy-topic-item-status");
    if (oldDot) oldDot.remove();

    const status = this._topicStatus[topicId] || "idle";
    if (status === "idle") return;

    // Add status indicator dot
    const dot = document.createElement("span");
    dot.className = `yoy-topic-item-status ${status}`;
    dot.title = status.charAt(0).toUpperCase() + status.slice(1);
    item.appendChild(dot);
  },

  _updateAllTopicStatuses() {
    Object.keys(this._topicStatus).forEach((id) => this._updateTopicStatusUI(id));
  },

  // (stream listeners wired in init())

  ...topicSidebarDomPart(),
};

// W1111: bounded, redaction-safe degraded trail for the sidebar head part.
// Same doctrine as the css/dom parts: never throws (observability must not
// break boot/topic render), one line per code, hard cap 10 codes per process,
// only err.code/err.name is reported (never message — may carry user content).
var _yoySidebarHeadDegradedSeen = Object.create(null);
var _yoySidebarHeadDegradedCount = 0;
var _YOY_SIDEBAR_HEAD_DEGRADED_CAP = 10;
var _yoySidebarHeadDegraded = {
  log: function (code, err) {
    if (_yoySidebarHeadDegradedCount >= _YOY_SIDEBAR_HEAD_DEGRADED_CAP) return;
    if (_yoySidebarHeadDegradedSeen[code]) return;
    _yoySidebarHeadDegradedSeen[code] = 1;
    _yoySidebarHeadDegradedCount += 1;
    var detail = (err && (err.code || err.name)) || "unknown";
    if (typeof console === "undefined" || typeof console.warn !== "function") return;
    try {
      console.warn("[TOPIC-SIDEBAR-DEGRADED] " + code + " (" + detail + ")");
    } catch (_e) {
      return;
    }
  },
};

// Export for use in renderer
if (typeof module !== "undefined" && module.exports) {
  module.exports = TopicSidebar;
}
if (typeof window !== "undefined") {
  window.TopicSidebar = TopicSidebar;
}
