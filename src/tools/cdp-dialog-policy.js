// === G14 φd 2026-11-11 — cdp-dialog-policy.js ==============================
// Policy-tiered native JS dialog handling for the CDP lane.
//
// BEFORE: cdp-session.js auto-dismiss was a blanket accept:true for ALL
//   dialog types — a beforeunload ("Leave site?") was ALWAYS answered LEAVE,
//   silently abandoning unsaved user state, with zero decision trail.
//
// TWO-LANE POLICY (mirrors beforeunload-guard.js vocabulary):
//   - CDP lane      (automation's own Chrome): default LEAVE — navigation
//     continuity for automation flows; legacy-compat. Override with
//     CDP_BEFOREUNLOAD_POLICY=stay to protect unsaved state.
//   - User-browser lane (AppleScript, beforeunload-guard.js): default STAY —
//     it is the user's real session; never silently abandon unsaved forms.
//
// LAWS (same discipline as G12/G13 modules):
//   L1 policy tiers, never blanket.  L2 env override, case-insensitive,
//   unknown values fall to lane default.  L3 structured reason for the log
//   line (decision trail).  L4 never-throw on weird input (structured out).
//   L5 zero dependencies — pure functions, trivially testable.

const POLICY_ENV = "CDP_BEFOREUNLOAD_POLICY";

function resolvePolicy(env) {
  const v = String(env || "")
    .trim()
    .toLowerCase();
  return v === "stay" ? "stay" : "leave"; // CDP automation lane default LEAVE
}

function decideAction(type, env) {
  const t = String(type || "").toLowerCase();
  if (t === "beforeunload") {
    const policy = resolvePolicy(env);
    return {
      accept: policy === "leave",
      reason:
        policy === "stay"
          ? "beforeunload policy=stay (protect unsaved state)"
          : "beforeunload policy=leave (automation lane default)",
    };
  }
  // alert / confirm / prompt / unknown → accept; keep automation flowing
  return { accept: true, reason: `${t || "js"} auto-accept` };
}

module.exports = { decideAction, resolvePolicy, POLICY_ENV };
