// ipc-result.js — one rule: an IPC that answers {success:false} is a FAILURE, even though it did not throw.
//
// WHY (Boss 2026-11-23, after six defects in one morning): every one of them had the same shape. The main process answers
// {success:false, error} — that is this codebase's convention, it does not throw — and the renderer either ignored the
// answer or only wrapped the call in try/catch (which covers thrown errors only). So the UI showed a green toast while
// nothing had been saved. Users read that as "the app forgets my settings", and no error was ever shown to diagnose.
//
// assertIpcOk(res, label) turns that silent convention into an exception at the call site, so the existing catch blocks
// finally do the job they look like they are doing:
//     try { assertIpcOk(await window.YOY.saveChannel(...), "save channel"); toast(ok) }
//     catch (e) { toast(e.message, "error") }
(function () {
  "use strict";

  function assertIpcOk(res, label) {
    const what = label || "operation";
    if (res === false) {
      throw new Error(what + " failed");
    }
    if (res && typeof res === "object") {
      if (res.success === false || res.ok === false) {
        throw new Error(what + " failed: " + (res.error || res.message || "unknown error"));
      }
    }
    return res;
  }

  /** Non-throwing variant for places that must report inline instead of unwinding. */
  function ipcFailed(res) {
    return !!(res && typeof res === "object" && (res.success === false || res.ok === false));
  }

  const api = { assertIpcOk: assertIpcOk, ipcFailed: ipcFailed };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  /* global window */
  if (typeof window !== "undefined") {
    window.assertIpcOk = assertIpcOk;
    window.ipcFailed = ipcFailed;
  }
})();
