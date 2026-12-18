(function () {
  "use strict";

  // ── Topic status indicator (Boss spec 2026-10-16) ─────────────
  // streaming  → signature ai-bar wave animation (3 bars, blue)
  // result-pending → green dot (response ready, unread)
  // idle/read  → nothing at all
  function _statusBadge(topicId) {
    let st = "idle";
    try {
      st = (window.TopicSidebar && window.TopicSidebar._topicStatus && window.TopicSidebar._topicStatus[topicId]) || "idle";
    } catch (_e) { /* TopicSidebar not ready */ }
    const s = document.createElement("span");
    s.className = "hm-topic-status " + st;
    s.dataset.topicId = topicId;
    if (st === "streaming") {
      s.innerHTML = "<i></i><i></i><i></i>"; // wave bars
    }
    return s;
  }

  function _refreshTopicStatus() {
    if (!window.TopicSidebar || !window.TopicSidebar._topicStatus) return;
    const stMap = window.TopicSidebar._topicStatus;
    document.querySelectorAll(".hm-topic-status").forEach((el) => {
      const st = stMap[el.dataset.topicId] || "idle";
      if (el.className !== "hm-topic-status " + st) {
        el.className = "hm-topic-status " + st;
        el.innerHTML = st === "streaming" ? "<i></i><i></i><i></i>" : "";
      }
    });
  }

  window.HMTopics = {
    statusBadge: _statusBadge,
    refreshStatus: _refreshTopicStatus,
  };
})();
