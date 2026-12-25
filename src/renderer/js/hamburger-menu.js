/**
 * Hamburger Menu — v3 (Boss-approved draft-v3 spec, 2026-10-16)
 *
 * Menu order (Boss v3 feedback):
 *   1. ⚙️ All Settings          ← FIRST (Boss: "setting 行先，第一個")
 *   2. Assistant depth quick-settings (🧠 Think / ⚖️ Context / 🌐 Research)
 *   3. 🔊 TTS toggle
 *   4. 📚 Topics — LAST, flex-fill, unlimited scroll (Google-style)
 *      + per-topic status indicator (wave animation / unread dot / nothing)
 *      + ✏️ rename (inline) + 🗑 delete (confirm) + ＋ New Topic
 *
 * Header: gear + TTS hidden (.hm-hidden). Toolbar: depth buttons hidden.
 * All logic REUSES existing singletons — zero new behavior:
 *   topics IPC (topic:list/create/rename/delete), TopicSidebar.switchTo,
 *   cycleThinkDepth / cycleContextProfile / cycleResearchMode,
 *   toggleTTSFromHeader, openSettings, TopicSidebar._topicStatus
 */
(function () {
  "use strict";

  const MENU_ID = "yoy-hamburger-menu";
  let _el = null;
  let _open = false;
  let _topics = [];
  let _boundStatus = false;
  let _statusTimer = null;

  // ── Build & mount ──────────────────────────────────────────────
  // ── Build & mount ──────────────────────────────────────────────
  // (extracted AME C668 to hamburger-menu-ensure-family.js — call-time resolve via window.HMEnsure)
  function _ensure() {
    _el = window.HMEnsure.build(MENU_ID, _bindDismiss, _bindStatus, _el);
    return _el;
  }

  // Click-outside / Esc to close
  function _bindDismiss() {
    document.addEventListener("click", (e) => {
      if (!_open) return;
      const t = e.target;
      if (t.closest("#" + MENU_ID) || t.closest("#yoy-topic-toggle")) return;
      hide();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && _open) hide();
    });
  }

  // Live status: re-render topic indicators when topic:status / topic:updated fires
  function _bindStatus() {
    if (_boundStatus) return;
    _boundStatus = true;
    try {
      if (window.electronAPI && window.electronAPI.receive) {
        window.electronAPI.receive("topic:status", () => { if (_open) _refreshTopicStatus(); });
        window.electronAPI.receive("topic:updated", () => { if (_open) _render(); });
      }
    } catch (_e) { /* receive not available — degrade silently */ }
    // Also poll TopicSidebar state (single source of truth) while open
    _startStatusPoll();
  }

  // [W1109 timer-leak fix] handle bound; poll runs ONLY while menu is open.
  // Was: dropped setInterval(() => { if (_open) _refreshTopicStatus(); }, 2000)
  // which woke the event loop every 2s forever, even with the menu closed.
  // Settle-once: interval self-terminates within one tick if _open goes false.
  function _startStatusPoll() {
    if (_statusTimer) return;
    _statusTimer = setInterval(() => {
      if (!_open) { _stopStatusPoll(); return; }
      _refreshTopicStatus();
    }, 2000);
    if (_statusTimer && _statusTimer.unref) _statusTimer.unref(); // deliberate re-pin: preserve renderer teardown contract

  }

  function _stopStatusPoll() {
    if (!_statusTimer) return;
    clearInterval(_statusTimer);
    _statusTimer = null;
  }

  // ── Section helpers ────────────────────────────────────────────
  // [AME L2 knife] _label/_item/_divider/_depthRow moved VERBATIM to
  // hamburger-menu-widgets.js (loads after this file via <script defer>).
  // Wrappers resolve window.HMWidgets at CALL time — module-load order safe.
  const _label = (text) => window.HMWidgets._label(text);
  const _item = (opts) => window.HMWidgets._item(opts);
  const _divider = () => window.HMWidgets._divider();
  const _depthRow = (icon, label, desc, btnId, labelId, cycleFn) =>
    window.HMWidgets._depthRow(icon, label, desc, btnId, labelId, cycleFn);

  // ── Topic status indicator (Boss spec 2026-10-16) ─────────────
  // Helpers resolve window.HMTopics at CALL time — family load-order safe.
  const _statusBadge = (topicId) => window.HMTopics.statusBadge(topicId);
  const _refreshTopicStatus = () => window.HMTopics.refreshStatus();

  // ── Topics section ─────────────────────────────────────────────
  // Topic loading and row actions resolve the family at CALL time.
  const _topicDeps = () => ({
    statusBadge: _statusBadge,
    renameTopic: (id, name, label) => window.HMTopicActions.renameTopic(id, name, label, _render),
    deleteTopic: (id, name, row) => window.HMTopicActions.deleteTopic(id, name, row, _render),
    hide,
  });
  const _loadTopics = () => window.HMTopicActions.loadTopics((topics) => { _topics = topics; });
  const _topicItem = (tp) => window.HMTopicActions.topicItem(tp, _topicDeps());

  // AME C741: render family resolves dependencies at call time.
  const _render = () => window.HMRender.render({
    el: _el, topics: _topics, setTopics: (topics) => { _topics = topics; },
    // [2026-12-01 first-open fix] loadTopics() REASSIGNS _topics, so the `topics`
    // snapshot above goes stale the moment it resolves. The render family reads this
    // getter AFTER awaiting, otherwise the first open builds an empty Topics section
    // and the user has to close and reopen the menu to see their topics.
    getTopics: () => _topics,
    loadTopics: _loadTopics, topicItem: _topicItem, item: _item, divider: _divider,
    label: _label, depthRow: _depthRow, syncTTS: _syncTTS, hide,
  });

  // ── TTS sync family ────────────────────────────────────────────
  // Resolves at CALL time because this classic script's family loads after the host.
  const _syncTTS = () => window.HMMenuTTS.sync();

  // ── Public API ─────────────────────────────────────────────────
  function toggle() {
    if (_open) return hide();
    _ensure();
    _render().then(() => {
      _el.style.display = "flex";
      _open = true;
      _startStatusPoll();
      var _tb = document.getElementById("yoy-topic-toggle");
      if (_tb) _tb.setAttribute("aria-expanded", "true");
      _el.style.opacity = "0";
      _el.style.transform = "translateY(-6px)";
      _el.style.transition = "opacity .15s ease, transform .15s ease";
      requestAnimationFrame(() => {
        _el.style.opacity = "1";
        _el.style.transform = "translateY(0)";
      });
    });
  }

  function hide() {
    if (_el) _el.style.display = "none";
    _open = false;
    _stopStatusPoll();
    var _tb = document.getElementById("yoy-topic-toggle");
    if (_tb) _tb.setAttribute("aria-expanded", "false");
  }

  window.HamburgerMenu = { toggle, hide, show: toggle };
})();
