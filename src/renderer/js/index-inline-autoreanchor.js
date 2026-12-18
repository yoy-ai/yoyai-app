// W332 (2026-11-06) — Auto re-anchor scroll after async DOM growth.
// Root cause: addMessage() scrolls once at append time, but rich cards /
// link previews / summary cards inject AFTER that (async), growing
// scrollHeight with no follow-up scroll → latest content lands below the
// fold (observed: 338px gap, yoy-link phone messages invisible).
// Fix: MutationObserver + rAF re-anchor. Same smart-scroll contract as the
// stream handler: only re-pin when the user is still near the bottom, so
// reading history is never yanked. Image/video load events are caught via
// capture-phase 'load' listener (height changes without mutations).
(function () {
  const messages = document.getElementById("messages");
  if (!messages || messages.dataset.w332Observer) return;
  messages.dataset.w332Observer = "1";
  let _raf = 0;
  const _reanchor = () => {
    _raf = 0;
    if (typeof autoScroll !== "undefined" && !autoScroll) return;
    const d = messages.scrollHeight - messages.scrollTop - messages.clientHeight;
    if (d < 260) messages.scrollTop = messages.scrollHeight;
  };
  const _schedule = () => {
    if (!_raf) _raf = requestAnimationFrame(_reanchor);
  };
  new MutationObserver(_schedule).observe(messages, { childList: true, subtree: true });
  messages.addEventListener("load", _schedule, true); // img/video late height
  window.__W332_ACTIVE = true;
})();
