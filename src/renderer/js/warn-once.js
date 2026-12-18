// warn-once.js — bounded, de-duplicated console warning for the renderer.
//
// WHY (2026-11-23 14:20): the empty-catch ratchet counts a catch whose body is only a comment as EMPTY (by design: a
// comment is not an observation). Seven renderer sites documented an invariant in a comment and swallowed the error
// completely — "log never throws", "locked localStorage", "bubble already detached". The intent was right, the
// implementation was silent. This is the honest replacement: one warning per tag, never a flood, and the catch now
// actually records that something happened.
//
// Usage: catch (e) { yoyWarnOnce("ctx:selection", e); }
(function () {
  var seen = Object.create(null);
  var count = 0;
  var MAX = 200;
  window.yoyWarnOnce = function (tag, err) {
    try {
      var key = String(tag || "unknown");
      if (seen[key] || count >= MAX) return false;
      seen[key] = true;
      count += 1;
      var msg = err && err.message ? err.message : String(err === undefined ? "unknown" : err);
      console.warn("[yoy:" + key + "] (first occurrence only): " + msg);
      return true;
    } catch (_e) {
      return false; // a broken console must never break the caller's cleanup path
    }
  };
})();
