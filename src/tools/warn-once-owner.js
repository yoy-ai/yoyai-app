"use strict";
/**
 * warn-once-owner.js — SINGLE OWNER for the copy-pasted bounded warn-once trio.
 *
 * The (`_warned` map + `_emsg` + tag-prefixed `_warnOnce`) pattern was
 * duplicated verbatim across src/tools/hover-primitive.js,
 * src/tools/desktop-sense.js and src/chatroom/relay-config-helpers.js
 * (the copy-paste-drift shape debt-scan flags as dup_name). Semantics:
 * each failure site logs at most once per process — never silent, never
 * spammy. Log lines only; no behaviour change.
 */
function emsg(e) {
  return (e && e.message) || String(e);
}

function makeWarnOnce(tag) {
  const warned = {};
  // `detail` optional: omitted -> byte-identical 1-arg console.warn as before.
  function warnOnce(key, msg, detail) {
    if (warned[key]) return;
    warned[key] = true;
    if (detail === undefined) console.warn("[" + tag + "] " + msg);
    else console.warn("[" + tag + "] " + msg, detail);
  }
  warnOnce.reset = () => { for (const k of Object.keys(warned)) delete warned[k]; };
  return warnOnce;
}

module.exports = { makeWarnOnce, emsg };
