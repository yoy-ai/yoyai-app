/* eslint-disable security/detect-unsafe-regex --
 * The chrome-stripping regex runs only on the last 256 characters of the message (the caller caps the window), so
its cost is constant in message length — measured flat earlier in this file.
 */
// topic-sidebar-dom.js — DOM/render family pack for TopicSidebar (AME Cycle 19)
// Pinned-lineage extraction of topic-sidebar.js L811-L1595 (20 methods) from commit f13ec8ae
// (blob 810ab5aa). Loaded via <script defer> immediately BEFORE topic-sidebar.js;
// head composes the full object literal via spread — `this` binds to the composite at
// call time, so cross-half method calls and state fields are unchanged. Zone sha256:
// 1eb582dda3fcbdc37161f741089b341def02739959e408cb84fc8ca80bb4e152
// W1111: bounded, redaction-safe degraded trail for the sidebar DOM pack.
// Never throws (observability must not break rendering); one line per code,
// max 10 codes per process; only err.code/err.name is reported (never message).
var _yoySidebarDomDegradedSeen = Object.create(null);
var _yoySidebarDomDegradedCount = 0;
var _YOY_SIDEBAR_DOM_DEGRADED_CAP = 10;
var _yoySidebarDomDegraded = {
  log: function (code, err) {
    if (_yoySidebarDomDegradedCount >= _YOY_SIDEBAR_DOM_DEGRADED_CAP) return;
    if (_yoySidebarDomDegradedSeen[code]) return;
    _yoySidebarDomDegradedSeen[code] = 1;
    _yoySidebarDomDegradedCount += 1;
    var detail = (err && (err.code || err.name)) || "unknown";
    if (typeof console === "undefined" || typeof console.warn !== "function") return;
    try {
      console.warn("[TOPIC-SIDEBAR-DEGRADED] " + code + " (" + detail + ")");
    } catch (_e) {
      return;
    }
  },
};
function topicSidebarDomPart() {
  return {
  _createSidebarDOM() {
    // Check if already exists
    if (document.getElementById("yoy-topic-sidebar")) return;

    const sidebar = document.createElement("div");
    sidebar.id = "yoy-topic-sidebar";
    sidebar.className = "yoy-topic-sidebar";
    sidebar.innerHTML = `
      <div class="yoy-topic-sidebar-header">
        <span class="yoy-topic-sidebar-title">Topics</span>
      </div>
      <div class="yoy-topic-home-btn" data-topic-id="home" title="Home — your default chatroom">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M3 9.5L12 3l9 6.5V20a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1V9.5z"/>
        </svg>
        HOME
      </div>
      <input type="text" class="yoy-topic-search" placeholder="Search topics..." id="yoy-topic-search-input">
      <div class="yoy-topic-new-btn" id="yoy-topic-new-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <line x1="12" y1="5" x2="12" y2="19"/>
          <line x1="5" y1="12" x2="19" y2="12"/>
        </svg>
        ${typeof t !== "undefined" ? t("ts_new_topic", "New Topic") : "New Topic"}
      </div>
      <div class="yoy-topic-list" id="yoy-topic-list"></div>
    `;

    // Create resize handle
    const resizeHandle = document.createElement("div");
    resizeHandle.className = "yoy-topic-resize-handle";
    resizeHandle.id = "yoy-topic-resize-handle";

    // Store references
    this._el = sidebar;
    this._listEl = sidebar.querySelector("#yoy-topic-list");
    this._searchEl = sidebar.querySelector("#yoy-topic-search-input");

    // Find the messages container
    const messagesEl = document.querySelector(".messages") || document.getElementById("messages");
    if (!messagesEl) {
      console.warn("[TopicSidebar] Could not find .messages container");
      return;
    }

    // Create wrapper if needed
    let wrapper = messagesEl.parentElement;
    if (!wrapper?.classList.contains("yoy-topic-row")) {
      wrapper = document.createElement("div");
      wrapper.className = "yoy-topic-row";
      wrapper.style.display = "flex";
      wrapper.style.flex = "1";
      wrapper.style.minHeight = "0";
      wrapper.style.overflow = "hidden";

      messagesEl.parentElement.insertBefore(wrapper, messagesEl);
      wrapper.appendChild(sidebar);
      wrapper.appendChild(resizeHandle);
      wrapper.appendChild(messagesEl);

      // Ensure messages takes remaining space
      messagesEl.style.flex = "1";
      messagesEl.style.minWidth = "0";
    }

    this._setupEventListeners();
  },

  // (duplicate _setupEventListeners removed)

  _setupResizeHandle() {
    const handle = document.getElementById("yoy-topic-resize-handle");
    if (!handle) return;

    let isDragging = false;
    let startX = 0;
    let startWidth = 0;

    handle.addEventListener("mousedown", (e) => {
      isDragging = true;
      startX = e.clientX;
      startWidth = this._sidebarWidth;
      handle.classList.add("dragging");
      document.body.style.userSelect = "none";
      e.preventDefault();
    });

    document.addEventListener("mousemove", (e) => {
      if (!isDragging) return;
      const delta = e.clientX - startX;
      const newWidth = Math.max(200, Math.min(380, startWidth + delta));
      this._sidebarWidth = newWidth;
      document.documentElement.style.setProperty("--topic-sidebar-width", newWidth + "px");
    });

    document.addEventListener("mouseup", () => {
      if (isDragging) {
        isDragging = false;
        handle.classList.remove("dragging");
        document.body.style.userSelect = "";
        localStorage.setItem("yoy-topic-sidebar-width", this._sidebarWidth.toString());
      }
    });
  },

  // ── Data Operations ─────────────────────────────────────────────────────

  async refresh() {
    try {
      const result = await window.electronAPI.invoke("topic:list");
      if (result?.success) {
        this._topics = result.topics || [];
        this._renderTopicList();
        this._updateHomeButton();
      }
    } catch (e) {
      console.warn("[TopicSidebar] Failed to refresh:", e);
    }
  },

  async switchTo(topicId) {
    try {
      // ── DRAFT STASH: save leaving topic's unsent input BEFORE switching ──
      // (Boss 2026-09-11: text typed but not sent was lost on every topic switch)
      if (this._activeTopicId) this._saveDraftFor(this._activeTopicId);
      const result = await window.electronAPI.invoke("topic:switch", topicId);
      if (result?.success) {
        // ── Topic-aware TTS: stop all audio + reset progressive TTS state ──
        this._stopTTSAudio();
        // ── Save current chat DOM state BEFORE switching ──
        const messagesEl = document.querySelector(".messages") || document.getElementById("messages");
        if (messagesEl) {
          const prevTopicId = this._activeTopicId;
          // Cache the CURRENT (about-to-be-previous) topic's messages —
          // must happen BEFORE changing _activeTopicId.
          this._cacheVisibleMessages(messagesEl, prevTopicId);
          // ── Draft preservation: per-topic half-typed input (fixes
          // "打咗嘅嘢唔見咗" — switching topics used to lose the input draft)
          this._saveDraftFor(prevTopicId);
          this._activeTopicId = topicId;
          // ── TOPIC-ISOLATION FIX: swap per-topic send/stream state so the
          // leaving topic's partial response cannot leak into the next send ──
          this._swapTopicSendState(prevTopicId, topicId);
          // Clear messages container
          messagesEl.innerHTML = "";
          // Apply/remove purple zone styling
          messagesEl.classList.toggle("topic-active", topicId !== "home");
          // ── Draft restoration: bring back entering topic's saved draft ──
          this._restoreDraftFor(topicId);
          // Render history messages via the event listener
          window.dispatchEvent(
            new CustomEvent("yoy:topic-switched", {
              detail: { topicId, history: result.history || [] },
            }),
          );
        }
        // Update header label
        this._updateHeaderLabel(result.topic);
        // Mark topic as "read" since user just switched to it
        this.setTopicStatus(topicId, "read");
        this._renderTopicList();
        this._updateHomeButton();
      }
    } catch (e) {
      console.error("[TopicSidebar] Failed to switch topic:", e);
    }
  },

  // Single owner for the per-topic draft stash (was 2 inlined copies in
  // switchTo — pre-invoke and post-cache — writing identical bytes).
  _saveDraftFor(topicId) {
    // ── DRAFT STASH: save the topic's unsent input before it is torn down ──
    // (Boss 2026-09-11: text typed but not sent was lost on every topic switch)
    try {
      const input = document.getElementById("message-input");
      if (!input) return;
      const text = input.value || "";
      if (text.trim()) {
        this._drafts[topicId] = text;
      } else {
        delete this._drafts[topicId];
      }
    } catch (err) {
      _yoySidebarDomDegraded.log("draft_stash", err);
    }
  },

  // Single owner for the per-topic draft restore (was 2 inlined copies — one
  // silent catch, one bare rewrite — around the yoy:topic-switched dispatch).
  _restoreDraftFor(topicId) {
    try {
      const input = document.getElementById("message-input");
      if (input) {
        input.value = this._drafts[topicId] || "";
      }
    } catch (err) {
      _yoySidebarDomDegraded.log("draft_restore", err);
    }
  },

  // Single owner for topic-aware TTS teardown on switch (was inlined in switchTo).
  _stopTTSAudio() {
    if (typeof window._stopAllTTS === "function") {
      window._stopAllTTS();
    }
    // Reset progressive TTS state so new topic starts fresh
    if (typeof window._streamTTSActive !== "undefined") {
      window._streamTTSActive = false;
    }
  },

  // Single owner for the TOPIC-ISOLATION send/stream state swap (was inlined
  // in switchTo). Prevents cross-topic contamination via
  // "[Previous partial response was interrupted]".
  _swapTopicSendState(prevTopicId, topicId) {
    try {
      if (typeof window.__swapTopicSendState === "function") {
        window.__swapTopicSendState(prevTopicId, topicId);
      }
    } catch (e) {
      console.warn("[TopicIsolation] state swap failed:", e);
    }
  },

  // Single owner for caching the leaving topic's visible messages as
  // {text, role[, richCards]} (byte-verbatim migration of the switchTo
  // forEach, incl. the T2-BC-b7 #3239 chrome-strip cap and the W1111
  // session_cache_rich_card bounded catch).
  _cacheVisibleMessages(messagesEl, prevTopicId) {
    const msgElements = messagesEl.querySelectorAll(".message");
    const cachedArr = [];
    msgElements.forEach((el) => {
      // Use the CLEAN bubble text (dataset.rawText) if available — NOT textContent,
      // which includes the already-rendered speaker icon (🔊) + timestamp chrome.
      // Falling back to textContent (rendered) causes the DISTORTION bug where
      // rendered time/speaker text gets re-injected as message content.
      const bubble = el.querySelector(".message-bubble");
      let cleanText = "";
      if (bubble) {
        cleanText = bubble.dataset.rawText || bubble.getAttribute("data-raw-text") || "";
        if (!cleanText) cleanText = bubble.textContent || "";
      } else {
        cleanText = el.textContent || "";
      }
      // Strip any timestamp+speaker chrome artifact if it leaked into rawText
      // Strip any timestamp+speaker chrome artifact if it leaked into rawText.
      // T2-BC-b7 (ReDoS, MEASURED): the old end-anchored pattern had no ^, so the engine
      // retried it at every start position => O(n^2) in the length of a space run
      // (measured x3.6-x4.2 per doubling: 1068ms at 16k chars, >3s at 32k). The input is
      // message content, so it was attacker-reachable. Same pattern language, but the
      // window it may scan is capped to the suffix where chrome can actually live, which
      // makes the cost constant in message length (measured flat 0.0ms at 64k chars).
      {
        const _chromeRe = /(?:\d{1,2}:\d{2} [ap]m[ \u{1F50A}]*)+$/u;
        const _t = cleanText.trimEnd();
        if (_t.length <= 256) {
          cleanText = _t.replace(_chromeRe, "").trim();
        } else {
          const _tail = _t.slice(-256);
          const _stripped = _tail.replace(_chromeRe, "");
          cleanText = _stripped === _tail
            ? _t.trim()
            : (_t.slice(0, _t.length - 256) + _stripped).trim();
        }
      }
      // Role: real class is 'message user' / 'message assistant' (NOT 'user-message')
      const isUser = /(?:^|\s)user(?:\s|$)/.test(el.className) || el.classList.contains("user");
      // v1.5.218 (A2): preserve rich cards + attachments in the session cache.
      // The cache previously stored {text, role} only, so a cache-restore
      // (backend empty race) lost charts and attachment chips entirely.
      const _rc = el.querySelectorAll(".rich-card");
      const richCards = [];
      _rc.forEach((c) => {
        try {
          richCards.push({
            kind: c.dataset.kind || "file",
            fileName: c.dataset.fileName || (c.textContent || "").trim().slice(0, 60),
            filePath: c.dataset.filePath || "",
            ext: c.dataset.ext || "",
          });
        } catch (err) { _yoySidebarDomDegraded.log("session_cache_rich_card", err); }
      });
      const cachedArr2 = { text: cleanText, role: isUser ? "user" : "assistant" };
      if (richCards.length) cachedArr2.richCards = richCards;
      cachedArr.push(cachedArr2);
    });
    if (cachedArr.length > 0) {
      if (!this._cachedMessages[prevTopicId]) {
        this._cachedMessages[prevTopicId] = [];
      }
      this._cachedMessages[prevTopicId] = cachedArr;
    }
  },

  async createNewTopic() {
    if (this._creating) return; // guard: no stacked "New Topic" modals (double-click / double-listener)
    this._creating = true;
    try {
      const name = await this._showInputModal(t("ts_new_topic", "New Topic"), t("ts_enter_name", "Enter topic name:"));
      if (!name?.trim()) return;

      try {
        const result = await window.electronAPI.invoke("topic:create", name.trim());
        if (result?.success) {
          await this.refresh();
          await this.switchTo(result.topic.id);
        }
      } catch (e) {
        console.error("[TopicSidebar] Failed to create topic:", e);
      }
    } finally {
      this._creating = false;
    }
  },

  async deleteTopic(topicId) {
    if (topicId === "home") return;
    // PRE-LAUNCH GUARD: block delete while AI is still responding in this topic.
    // Deleting mid-stream would orphan the stream (it persists to a removed
    // history ref) and could resurrect a zombie topic folder on the next save.
    if (this._topicStatus[topicId] === "streaming") {
      this._showConfirmModal(
        "Still Responding",
        "YOY is still responding in this topic. Please stop the response first, then delete.",
      );
      return;
    }
    if (
      !(await this._showConfirmModal("Delete Topic", "Delete this topic and all its history? This cannot be undone."))
    )
      return;

    try {
      await window.electronAPI.invoke("topic:delete", topicId);
      if (this._activeTopicId === topicId) {
        await this.switchTo("home");
      }
      await this.refresh();
    } catch (e) {
      console.error("[TopicSidebar] Failed to delete topic:", e);
    }
  },

  /**
   * Custom confirm modal — replaces window.confirm() which Electron blocks.
   */
  _showConfirmModal(title, message) {
    return new Promise((resolve) => {
      const overlay = document.createElement("div");
      overlay.className = "yoy-topic-input-overlay";
      overlay.style.cssText = `
        position: fixed; top: 0; left: 0; width: 100%; height: 100%;
        background: rgba(0,0,0,0.4); z-index: 999999;
        display: flex; align-items: center; justify-content: center;
        animation: fadeIn 0.15s ease;
      `;

      const dialog = document.createElement("div");
      dialog.style.cssText = `
        background: var(--bg-primary, #ffffff); border-radius: 12px;
        padding: 24px; min-width: 360px; max-width: 460px;
        box-shadow: 0 8px 32px rgba(0,0,0,0.18);
        animation: slideUp 0.2s ease;
      `;

      const heading = document.createElement("h3");
      heading.textContent = title;
      heading.style.cssText = "margin: 0 0 8px 0; font-size: 16px; font-weight: 600;";

      const body = document.createElement("p");
      body.textContent = message;
      body.style.cssText =
        "margin: 0 0 18px 0; font-size: 13px; color: var(--text-secondary, #64748b); line-height: 1.5;";

      const btnRow = document.createElement("div");
      btnRow.style.cssText = "display: flex; gap: 10px; justify-content: flex-end;";

      const cancelBtn = document.createElement("button");
      cancelBtn.textContent = "Cancel";
      cancelBtn.style.cssText =
        "padding: 8px 16px; border-radius: 8px; border: 1px solid var(--border-light, #e2e8f0); background: transparent; font-size: 13px; cursor: pointer;";

      const deleteBtn = document.createElement("button");
      deleteBtn.textContent = "Delete";
      deleteBtn.style.cssText =
        "padding: 8px 16px; border-radius: 8px; border: none; background: #ef4444; color: white; font-size: 13px; font-weight: 600; cursor: pointer;";

      btnRow.appendChild(cancelBtn);
      btnRow.appendChild(deleteBtn);
      dialog.appendChild(heading);
      dialog.appendChild(body);
      dialog.appendChild(btnRow);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      const cleanup = () => {
        overlay.remove();
      };
      const doConfirm = () => {
        cleanup();
        resolve(true);
      };
      const doCancel = () => {
        cleanup();
        resolve(false);
      };

      deleteBtn.addEventListener("click", doConfirm);
      cancelBtn.addEventListener("click", doCancel);
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) doCancel();
      });
      document.addEventListener("keydown", function escHandler(e) {
        if (e.key === "Escape") {
          cleanup();
          resolve(false);
          document.removeEventListener("keydown", escHandler);
        }
      });
    });
  },

  async renameTopic(topicId) {
    const topic = this._topics.find((t) => t.id === topicId);
    const newName = await this._showInputModal(
      t("ts_rename", "Rename Topic"),
      t("ts_enter_new_name", "Enter new name:"),
      topic ? topic.name : "",
    );
    if (!newName?.trim()) return;

    try {
      await window.electronAPI.invoke("topic:rename", topicId, newName.trim());
      await this.refresh();
    } catch (e) {
      console.error("[TopicSidebar] Failed to rename topic:", e);
    }
  },

  /**
   * Custom input modal — replaces window.prompt() which Electron blocks.
   * Shows an overlay with a text input, returns a Promise<string>.
   */
  _showInputModal(title, label, defaultValue) {
    return new Promise((resolve) => {
      // Create overlay
      const overlay = document.createElement("div");
      overlay.className = "yoy-topic-input-overlay";
      overlay.style.cssText = `
        position: fixed; top: 0; left: 0; width: 100%; height: 100%;
        background: rgba(0,0,0,0.4); z-index: 999999;
        display: flex; align-items: center; justify-content: center;
        animation: fadeIn 0.15s ease;
      `;

      const dialog = document.createElement("div");
      dialog.style.cssText = `
        background: var(--bg-primary, #ffffff); border-radius: 12px;
        padding: 24px; min-width: 360px; max-width: 460px;
        box-shadow: 0 8px 32px rgba(0,0,0,0.18);
        animation: slideUp 0.2s ease;
      `;

      const heading = document.createElement("h3");
      heading.textContent = title;
      heading.style.cssText = "margin: 0 0 8px 0; font-size: 16px; font-weight: 600;";

      const sublabel = document.createElement("p");
      sublabel.textContent = label;
      sublabel.style.cssText = "margin: 0 0 14px 0; font-size: 13px; color: var(--text-secondary, #64748b);";

      const input = document.createElement("input");
      input.type = "text";
      input.value = defaultValue || "";
      input.placeholder = "Topic name...";
      input.style.cssText = `
        width: 100%; padding: 10px 12px; border: 1px solid var(--border-light, #e2e8f0);
        border-radius: 8px; font-size: 14px; outline: none; box-sizing: border-box;
        background: var(--bg-secondary, #f8fafc); color: var(--text-primary, #1e293b);
      `;

      const btnRow = document.createElement("div");
      btnRow.style.cssText = "display: flex; gap: 8px; margin-top: 16px; justify-content: flex-end;";

      const cancelBtn = document.createElement("button");
      cancelBtn.textContent = "Cancel";
      cancelBtn.style.cssText = `
        padding: 8px 16px; border: none; border-radius: 8px; font-size: 13px;
        cursor: pointer; background: transparent; color: var(--text-secondary, #64748b);
      `;

      const okBtn = document.createElement("button");
      okBtn.textContent = "OK";
      okBtn.style.cssText = `
        padding: 8px 18px; border: none; border-radius: 8px; font-size: 13px;
        cursor: pointer; background: var(--accent, #6366f1); color: white;
        font-weight: 600;
      `;

      btnRow.appendChild(cancelBtn);
      btnRow.appendChild(okBtn);
      dialog.appendChild(heading);
      dialog.appendChild(sublabel);
      dialog.appendChild(input);
      dialog.appendChild(btnRow);
      overlay.appendChild(dialog);
      document.body.appendChild(overlay);

      // Focus input
      setTimeout(() => {
        input.focus();
        input.select();
      }, 50);

      // Cleanup helper
      const cleanup = () => {
        overlay.remove();
        document.removeEventListener("keydown", keyHandler);
      };

      // Resolve helpers
      const confirm = () => {
        cleanup();
        resolve(input.value);
      };
      const cancel = () => {
        cleanup();
        resolve(null);
      };

      // Event handlers
      okBtn.addEventListener("click", confirm);
      cancelBtn.addEventListener("click", cancel);
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) cancel();
      });

      const keyHandler = (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          confirm();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      };
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          confirm();
        }
        if (e.key === "Escape") {
          e.preventDefault();
          cancel();
        }
      });
    });
  },

  // ── Rendering ────────────────────────────────────────────────────────────

  _renderTopicList() {
    if (!this._listEl) return;

    // Defensive: ensure every topic has a string name (corrupt data from old
    // test harnesses stored {name: X} objects — crash on .toLowerCase())
    let topics = this._topics
      .filter((t) => !t.archived && !t.isHome)
      .map((t) => {
        let safeName = "Untitled";
        if (typeof t.name === "string") safeName = t.name;
        else if (t.name && typeof t.name === "object" && typeof t.name.name === "string") safeName = t.name.name;
        else if (t.name !== null && t.name !== undefined) {
          try {
            safeName = String(t.name);
          } catch (err) { _yoySidebarDomDegraded.log("topic_name_coerce", err); }
        }
        return { ...t, name: safeName };
      });

    // Filter by search query
    if (this._searchQuery) {
      topics = topics.filter((t) => t.name.toLowerCase().includes(this._searchQuery));
    }

    if (topics.length === 0) {
      this._listEl.innerHTML = `<div style="padding: 20px 12px; text-align: center; color: #94a3b8; font-size: 12px;">${typeof t !== "undefined" ? t("ts_no_topics", "No topics yet.") : "No topics yet."}<br>${typeof t !== "undefined" ? t("ts_click_new", "Click the New Topic button to start.") : "Click the New Topic button to start."}</div>`;
      return;
    }

    this._listEl.innerHTML = topics
      .map(
        (t) => `
      <div class="yoy-topic-item ${t.id === this._activeTopicId ? "active" : ""}" data-topic-id="${this._escapeHtml(String(t.id))}">
        <div class="yoy-topic-item-status ${this._topicStatus[t.id] === "streaming" ? "streaming" : this._topicStatus[t.id] === "result-pending" ? "result-pending" : "idle"}" title="${this._topicStatus[t.id] === "streaming" ? "Responding" : this._topicStatus[t.id] === "result-pending" ? "New response ready" : ""}">${this._topicStatus[t.id] === "streaming" ? "<i></i>" : this._topicStatus[t.id] === "result-pending" ? "✓" : ""}</div>
        <span class="yoy-topic-item-name">${this._escapeHtml(t.name)}</span>
        ${t.unreadCount > 0 ? `<span class="yoy-topic-item-badge">${t.unreadCount}</span>` : ""}
        <button class="yoy-topic-kebab" title="Topic options" aria-label="Topic options">⋯</button>
      </div>
    `,
      )
      .join("");

    // Add click listeners
    this._listEl.querySelectorAll(".yoy-topic-item").forEach((item) => {
      const topicId = item.getAttribute("data-topic-id");
      item.addEventListener("click", () => this.switchTo(topicId));
      item.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        this._showContextMenu(e, topicId);
      });
      // Kebab (⋯) button — discoverable management menu (no right-click needed)
      const kebab = item.querySelector(".yoy-topic-kebab");
      if (kebab) {
        kebab.addEventListener("click", (e) => {
          e.stopPropagation();
          e.preventDefault();
          this._showContextMenu(e, topicId);
        });
      }
    });
    this._renderArchivedSection();
  },

  // ── Archived Section (pre-launch: archived topics are no longer a black hole) ──
  _renderArchivedSection() {
    if (!this._listEl) return;
    const archivedTopics = this._topics.filter((t) => t.archived && !t.isHome);
    if (archivedTopics.length === 0) return;
    const arcWrap = document.createElement("div");
    arcWrap.innerHTML = `
      <div class="yoy-topic-archived-head">
        <span>🗂 Archived (${archivedTopics.length})</span><span class="yoy-topic-archived-caret">▸</span>
      </div>
      <div class="yoy-topic-archived-list" style="display:none">
        ${archivedTopics
          .map(
            (t) => `
          <div class="yoy-topic-item archived" data-topic-id="${this._escapeHtml(String(t.id))}">
            <span class="yoy-topic-item-name">${this._escapeHtml(t.name)}</span>
            <button class="yoy-topic-kebab" title="Topic options" aria-label="Topic options">⋯</button>
          </div>`,
          )
          .join("")}
      </div>`;
    this._listEl.appendChild(arcWrap);

    const head = arcWrap.querySelector(".yoy-topic-archived-head");
    const listEl = arcWrap.querySelector(".yoy-topic-archived-list");
    const caret = arcWrap.querySelector(".yoy-topic-archived-caret");
    head.addEventListener("click", () => {
      const open = listEl.style.display !== "none";
      listEl.style.display = open ? "none" : "block";
      caret.textContent = open ? "▸" : "▾";
    });

    arcWrap.querySelectorAll(".yoy-topic-item.archived").forEach((item) => {
      const topicId = item.getAttribute("data-topic-id");
      const kebab = item.querySelector(".yoy-topic-kebab");
      const openMenu = (e) => {
        e.stopPropagation();
        e.preventDefault();
        this._showContextMenu(e, topicId, true);
      };
      if (kebab) kebab.addEventListener("click", openMenu);
      item.addEventListener("contextmenu", openMenu);
    });
  },

  _updateHomeButton() {
    const homeBtn = this._el?.querySelector(".yoy-topic-home-btn");
    if (homeBtn) {
      if (this._activeTopicId === "home") {
        homeBtn.classList.add("active");
      } else {
        homeBtn.classList.remove("active");
      }
    }
  },

  _updateHeaderLabel(topic) {
    // Find or create header label element
    let label = document.getElementById("yoy-topic-header-label");
    if (!label) {
      // Try to find the header area
      const header = document.querySelector(".header") || document.querySelector("header");
      if (header) {
        label = document.createElement("div");
        label.id = "yoy-topic-header-label";
        label.className = "yoy-topic-header-label";
        const headerRight = header.querySelector(".header-right") || header.lastElementChild;
        if (headerRight && headerRight !== label) {
          header.insertBefore(label, headerRight);
        } else {
          header.appendChild(label);
        }
      }
    }
    if (label) {
      if (topic?.isHome) {
        label.textContent = "HOME";
        label.className = "yoy-topic-header-label home";
      } else if (topic) {
        label.textContent = topic.name;
        label.className = "yoy-topic-header-label topic";
      }
    }
  },

  _showContextMenu(e, topicId, isArchived = false) {
    // Remove existing menu
    const existing = document.querySelector(".yoy-topic-context-menu");
    if (existing) existing.remove();

    const menu = document.createElement("div");
    menu.className = "yoy-topic-context-menu";
    menu.style.left = e.clientX + "px";
    menu.style.top = e.clientY + "px";
    menu.innerHTML = `${isArchived ? `<div class="yoy-topic-context-item" data-action="unarchive">📂 Unarchive</div>` : `<div class="yoy-topic-context-item" data-action="archive">🗂 Archive</div>`}\n        <div class="yoy-topic-context-item" data-action="rename">Rename</div>
      <div class="yoy-topic-context-item" data-action="archive">Archive</div>
      <div class="yoy-topic-context-item" data-action="pin">Pin to Top</div>
      <div class="yoy-topic-context-divider"></div>
      <div class="yoy-topic-context-item danger" data-action="delete">Delete</div>`;
    document.body.appendChild(menu);

    menu.querySelectorAll(".yoy-topic-context-item").forEach((item) => {
      item.addEventListener("click", () => {
        const action = item.getAttribute("data-action");
        if (action === "rename") this.renameTopic(topicId);
        if (action === "archive") this.archiveTopic(topicId);
        if (action === "unarchive") this.archiveTopic(topicId); // toggle → unarchives
        if (action === "pin") this.pinTopic(topicId);
        if (action === "delete") this.deleteTopic(topicId);
        menu.remove();
      });
    });

    // Close on outside click
    setTimeout(() => {
      document.addEventListener("click", function closeMenu() {
        menu.remove();
        document.removeEventListener("click", closeMenu);
      });
    }, 0);
  },

  // ── Archive / Pin ─────────────────────────────────────────────────────────

  async archiveTopic(topicId) {
    const topic = this._topics.find((t) => t.id === topicId);
    if (!topic) return;
    const newState = !topic.archived;
    try {
      await window.electronAPI.invoke("topic:archive", topicId, newState);
      topic.archived = newState;
      this.refresh();
    } catch (err) {
      console.error("[TopicSidebar] Archive failed:", err);
    }
  },

  async pinTopic(topicId) {
    const topic = this._topics.find((t) => t.id === topicId);
    if (!topic) return;
    const newState = !topic.pinned;
    try {
      await window.electronAPI.invoke("topic:pin", topicId, newState);
      topic.pinned = newState;
      this.refresh();
    } catch (err) {
      console.error("[TopicSidebar] Pin failed:", err);
    }
  },

  // ── Toggle Visibility ───────────────────────────────────────────────────

  toggle() {
    if (!this._el) return;
    this._sidebarVisible = !this._sidebarVisible;
    if (this._sidebarVisible) {
      this._el.classList.add("visible");
      this.refresh();
    } else {
      this._el.classList.remove("visible");
    }
  },

  show() {
    if (!this._el) return;
    this._sidebarVisible = true;
    this._el.classList.add("visible");
    this.refresh();
  },

  hide() {
    if (!this._el) return;
    this._sidebarVisible = false;
    this._el.classList.remove("visible");
  },

  // ── Utilities ───────────────────────────────────────────────────────────

  _escapeHtml(text) {
    const div = document.createElement("div");
    div.textContent = text;
    return div.innerHTML;
  },
  };
}
window.topicSidebarDomPart = topicSidebarDomPart;
