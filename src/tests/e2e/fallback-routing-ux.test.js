#!/usr/bin/env node
/**
 * E2E Smoke Test: Fallback Routing UX Fixes
 * Verifies all 7 fixes from PR #723
 *
 * 2026-08-25: Updated for renderer refactor — showToast/restoreChatInput
 * moved to js/ui-utilities.js, CSS moved to css/main.css. Checks now
 * read the CURRENT locations instead of the pre-refactor index.html.
 */

const fs = require("fs");
const path = require("path");

const SRC = path.resolve(__dirname, "..", "..");
let pass = 0,
  fail = 0;

function check(name, condition, detail = "") {
  if (condition) {
    console.log(`✅ ${name}`);
    pass++;
  } else {
    console.log(`❌ ${name} ${detail}`);
    fail++;
  }
}

// ------------------------------------------------------------------
// FIX 1: CSS fallback states exist (refactored: css/main.css)
// ------------------------------------------------------------------
const css = fs.readFileSync(path.join(SRC, "renderer/css/main.css"), "utf8");
check("FIX 1a: .api-dot.fallback CSS exists", css.includes(".api-dot.fallback"));
check("FIX 1b: .api-dot.all-failed CSS exists", css.includes(".api-dot.all-failed"));
check("FIX 1c: @keyframes pulse-fallback exists", css.includes("@keyframes pulse-fallback"));
check("FIX 1d: .failover-toast CSS exists", css.includes(".failover-toast"));
check("FIX 1e: .failover-toast-all-failed CSS exists", css.includes(".failover-toast-all-failed"));

// ------------------------------------------------------------------
// FIX 2: showToast supports failover types (refactored: js/ui-utilities.js)
// ------------------------------------------------------------------
const ui = fs.readFileSync(path.join(SRC, "renderer/js/ui-utilities.js"), "utf8");
check("FIX 2a: showToast handles failover type", ui.includes('type === "failover"'));
check("FIX 2b: showToast handles failover-all-failed type", ui.includes('type === "failover-all-failed"'));
check("FIX 2c: showToast has variable duration", ui.includes("duration ="));
check("FIX 2d: showToast clears existing timer", ui.includes("toast._timer"));

// ------------------------------------------------------------------
// FIX 3: Enhanced onAiEngineEvent listener (index.html)
// ------------------------------------------------------------------
const html = fs.readFileSync(path.join(SRC, "renderer/index.html"), "utf8");
const inline1 = fs.readFileSync(path.join(SRC, "renderer/js/index-inline-1.js"), "utf8"); // AME C490 re-pin: FIX3 renderer band moved out of index.html
const healthReport = fs.readFileSync(path.join(SRC, "chatroom/pm-run-health-report.js"), "utf8"); // AME C490 re-pin: FIX5 all-failed notif lives here
const cascade = fs.readFileSync(path.join(SRC, "runtime/sdk/cascade-failover.js"), "utf8"); // AME C490 re-pin: FIX6/7a hint strings live here
const coreWiring = fs.readFileSync(path.join(SRC, "chatroom/relay-core-wiring.js"), "utf8"); // AME C490 re-pin: failover wiring band lives here since C88
check("FIX 3a: _failoverChain tracking exists", inline1.includes("_failoverChain"));
check("FIX 3b: Chain depth logic exists", inline1.includes("chainDepth"));
check("FIX 3c: Multi-hop failover toast exists", inline1.includes("fallback #"));
check("FIX 3d: All-failed handler in listener", inline1.includes("all-failed"));
check(
  "FIX 3e: provider-info handler resolves primary and only badges non-primary",
  inline1.includes("_curProv === String(_primProv).toLowerCase()") && inline1.includes("} else if (_primProv) {"),
);

// ------------------------------------------------------------------
// FIX 4: _notifyDesktop includes safe error summary (chatroom/relay-desktop-notify.js — AME C490 extraction)
// ------------------------------------------------------------------
const relay = fs.readFileSync(path.join(SRC, "chatroom/relay.js"), "utf8");
const desktopNotify = fs.readFileSync(path.join(SRC, "chatroom/relay-desktop-notify.js"), "utf8");
check("FIX 4a: errorSummary field in _notifyDesktop", desktopNotify.includes("safeData.errorSummary"));
check("FIX 4b: API key redaction in _notifyDesktop", desktopNotify.includes("[REDACTED]"));
check("FIX 4c: URL stripping in _notifyDesktop", desktopNotify.includes("[URL]"));
check(
  "FIX 4d: mixin applied in relay.js (AME C490)",
  relay.includes("applyDesktopNotifyMethods(ChatroomRelay.prototype)"),
);

// ------------------------------------------------------------------
// FIX 5: All-failed notification
// ------------------------------------------------------------------
check("FIX 5a: all-failed check in relay.js", healthReport.includes('to: "all-failed"'));
check("FIX 5b: All providers failed check", healthReport.includes("!yarResult.provider"));

// ------------------------------------------------------------------
// FIX 6: Improved inline failover hint
// ------------------------------------------------------------------
const agent = fs.readFileSync(path.join(SRC, "runtime/sdk/agent.js"), "utf8");
check("FIX 6a: Improved hint message", cascade.includes("primary model unavailable"));
check("FIX 6b: Bold formatting in hint", cascade.includes("**Auto-switching"));

// ------------------------------------------------------------------
// FIX 7: onFailoverHint callback
// ------------------------------------------------------------------
check("FIX 7a: onFailoverHint in agent.js", cascade.includes("this.onFailoverHint"));
check("FIX 7b: onFailoverHint wired in relay.js", coreWiring.includes("onFailoverHint"));
check("FIX 7c: onFailoverHint calls _notifyDesktop", coreWiring.includes("Failover hint:"));

// ------------------------------------------------------------------
// INTEGRITY: Existing functionality still present (refactored locations)
// ------------------------------------------------------------------
check("INTEG: showToast still has restoreChatInput", ui.includes("restoreChatInput"));
check("INTEG: onFailover still exists in relay.js", coreWiring.includes("onFailover:"));
check("INTEG: cascadeFailover still exists", cascade.includes("cascadeFailover"));
check(
  "INTEG: isRetryableProviderError still exists",
  agent.includes("isRetryableProviderError") ||
    fs.readFileSync(path.join(SRC, "runtime/sdk/agent-run-inner.js"), "utf8").includes("isRetryableProviderError"),
); // [u209] moved with _runInner

console.log(`\n${"=".repeat(60)}`);
console.log(`Results: ${pass} passed, ${fail} failed out of ${pass + fail}`);
if (fail > 0) {
  // Throw rather than hard-killing the process: a bare hard exit inside a test
  // file tears down the whole runner shard mid-run, turning one red file into a
  // hang for every sibling. Throwing fails this file only, still non-zero.
  throw new Error(`routing-ux: ${fail} of ${pass + fail} checks failed`);
}
