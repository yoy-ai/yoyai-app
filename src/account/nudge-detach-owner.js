// Single owner for nudge-hook teardown (replaces 2 byte-identical detach() copies).
// ROOT CAUSE: each copy wrapped restore+flag-delete in ONE swallowing try, so a
// throw from `host[method]=original` ALSO skipped `delete host[flag]`; detach()
// then returned false ("never attached") while the hook stayed installed AND
// flagged, so a caller could re-attach and double-fire the nudge, undiagnosably.
const logger = require("../runtime/logger.js");
const _reported = new Set();
function _teardownFault(m, e) {
  if (_reported.has(m)) return;
  _reported.add(m);
  logger.warn?.(`[NudgeDetach] teardown fault on ${m} (further hits suppressed): ${e && e.message}`);
}
function makeNudgeDetach(host, flag, methodName, original) {
  const detach = () => {
    let present = false;
    try {
      present = Boolean(host[flag]);
    } catch (e) {
      _teardownFault(methodName, e);
      return false;
    }
    if (!present) return false;
    let restored = true;
    let cleared = false;
    try {
      host[methodName] = original;
    } catch (e) {
      restored = false;
      _teardownFault(methodName, e);
    }
    try {
      delete host[flag];
      cleared = true;
    } catch (e) {
      _teardownFault(methodName, e);
    }
    return cleared && restored;
  };
  try {
    host[flag].detach = detach;
  } catch (e) {
    _teardownFault(methodName, e);
  }
  return detach;
}
module.exports = { makeNudgeDetach, _teardownFault, _reported };
