// chat-order.js — P3-170 chat message ordering
// Owner/spec: src/tests/unit/p3-170-chat-message-order.test.js (behaviour +
// cross-file pins). chatTarget() is the single append-target indirection —
// during boot history staging it resolves to the staging container, so all
// live bubbles land where addMessage() appends. mergeStagedIntoReal() swaps
// the staged history in and keeps live arrivals BELOW it:
// pre-existing content → history → live.
(() => {
  function chatTarget() {
    // During boot history staging, _historyStaging (script-global from
    // index-inline-1.js) points at the detached container addMessage uses.
    // typeof check keeps this correct under any load order.
    return (typeof _historyStaging !== "undefined" && _historyStaging) || document.getElementById("messages");
  }

  // Merge the staged history into the real container, keeping live bubbles
  // that bypassed the indirection BELOW the history.
  //   real      — the real #messages element
  //   stage     — the detached staging element holding history children
  //   preCount  — real.children.length captured when staging STARTED
  // Returns { staged: <n>, relocated: <n> } for telemetry/tests.
  function mergeStagedIntoReal(real, stage, preCount) {
    if (!real || !stage) return { staged: 0, relocated: 0 };
    var liveArrivals = Array.prototype.slice.call(real.children, preCount || 0);
    var staged = 0;
    var relocated = 0;
    var i;
    while (stage.firstChild) {
      real.appendChild(stage.firstChild); // appendChild MOVES the node
      staged++;
    }
    for (i = 0; i < liveArrivals.length; i++) {
      real.appendChild(liveArrivals[i]); // move live bubbles back to the bottom
      relocated++;
    }
    return { staged: staged, relocated: relocated };
  }

  window._yoyChatTarget = chatTarget;
  window._yoyMergeStagedIntoReal = mergeStagedIntoReal;
})();
