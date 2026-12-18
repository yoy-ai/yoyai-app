// AME C741: hamburger render family extracted verbatim.
(function () {
  "use strict";
  // ── Render ─────────────────────────────────────────────────────
  async function _render({ el, topics, getTopics, loadTopics, item, divider, label, depthRow, topicItem, syncTTS, hide }) {
    await loadTopics();
    // [2026-12-01 first-open fix] read the list AFTER the await: loadTopics replaces the
    // array (setTopics assigns), so the destructured `topics` is the pre-load snapshot.
    // Using it built an empty Topics section on the first open — Boss had to close and
    // reopen the menu before his topics appeared.
    const _topicsNow = typeof getTopics === "function" ? getTopics() : topics;
    el.innerHTML = "";

    // ══ 1. SETTINGS FIRST (Boss v3) ══
    el.appendChild(
      item({
        icon: "⚙️",
        text: "All Settings",
        sub: "API keys, channels, memory…",
        onclick: () => {
          if (typeof window.openSettings === "function") window.openSettings();
          hide();
        },
      })
    );
    el.appendChild(divider());

    // ══ 2. Assistant depth quick-settings ══
    el.appendChild(label("Assistant"));
    el.appendChild(
      depthRow("🧠", "Think Depth", "Fast → Think → Deep → Ultra", "think-depth-btn", "think-depth-label",
        typeof window.cycleThinkDepth === "function" ? window.cycleThinkDepth : null)
    );
    el.appendChild(
      depthRow("⚖️", "Context Memory", "How much history is kept", "context-profile-btn", "context-profile-label",
        typeof window.cycleContextProfile === "function" ? window.cycleContextProfile : null)
    );
    el.appendChild(
      depthRow("🌐", "Research Depth", "Search depth when researching", "research-mode-btn", "research-mode-label",
        typeof window.cycleResearchMode === "function" ? window.cycleResearchMode : null)
    );

    el.appendChild(divider());

    // ══ 3. TTS toggle ══
    const ttsRow = item({
      icon: "🔊",
      text: "Voice (TTS)",
      sub: "Read replies aloud",
      id: "hm-tts-row",
      onclick: () => {
        if (typeof window.toggleTTSFromHeader === "function") window.toggleTTSFromHeader();
        requestAnimationFrame(_syncTTS);
      },
    });
    el.appendChild(ttsRow);

    el.appendChild(divider());

    // ══ 4. TOPICS — LAST, flex-fill, unlimited scroll (Boss v3) ══
    el.appendChild(label("Topics"));

    // [AME L2 knife C667] topics-section band (header row + New Topic btn +
    // scrollable list, 36L) moved VERBATIM to hamburger-menu-topics-section-family.js
    // (loads after this file via <script defer>). Delegate passes deps explicitly.
    window.HMTopicsSection.build(_topicsNow, topicItem, el);

    syncTTS();
  }

  window.HMRender = { render: _render };
})();
