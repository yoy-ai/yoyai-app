/**
 * [AME L2 C667] Topics-section family for the Hamburger Menu.
 * Extracted VERBATIM from hamburger-menu.js _render():
 *   band sha256 801bf8bcf32a7fef1e6a052c750c19c060ade47371d735da4ceab06429a09b05
 *   36 lines, byte-identical, occurrences-in-pre-cut-host proof: 1.
 * Loads AFTER the host via <script defer> in index.html.
 * Dependencies are passed EXPLICITLY (factory pattern): topics array,
 * topicItem factory, root element. No module-scope capture from the host.
 */
(function () {
  "use strict";

  function build(_topics, _topicItem, _el) {
    // Header row with New Topic button
    const topicsHead = document.createElement("div");
    topicsHead.style.cssText = "display:flex;align-items:center;justify-content:space-between;padding:2px 12px 6px 16px;flex-shrink:0";
    const th = document.createElement("span");
    th.textContent = _topics.length + " topic" + (_topics.length === 1 ? "" : "s");
    th.style.cssText = "font-size:10px;color:#94a3b8";
    const newBtn = document.createElement("button");
    newBtn.textContent = "＋ New Topic";
    newBtn.style.cssText = [
      "background:#eef2ff", "color:#4f46e5", "border:1px solid #e0e7ff",
      "border-radius:999px", "padding:3px 10px", "font-size:11px", "font-weight:700",
      "cursor:pointer", "font-family:inherit",
    ].join(";");
    newBtn.onclick = (e) => {
      e.stopPropagation();
      if (window.TopicSidebar && typeof window.TopicSidebar.createNewTopic === "function") {
        window.TopicSidebar.createNewTopic();
      }
    };
    topicsHead.appendChild(th);
    topicsHead.appendChild(newBtn);
    _el.appendChild(topicsHead);

    // Scrollable topic list — flex:1 eats remaining height, scrolls forever
    const listWrap = document.createElement("div");
    listWrap.id = "hm-topic-list";
    listWrap.style.cssText = "flex:1;min-height:0;overflow-y:auto;overscroll-behavior:contain;padding-bottom:8px";
    if (!_topics.length) {
      const empty = document.createElement("div");
      empty.textContent = "No topics yet — create one!";
      empty.style.cssText = "font-size:12px;color:#94a3b8;padding:4px 16px 8px";
      listWrap.appendChild(empty);
    } else {
      _topics.forEach((tp) => listWrap.appendChild(_topicItem(tp)));
    }
    _el.appendChild(listWrap);
  }

  window.HMTopicsSection = { build };
})();
