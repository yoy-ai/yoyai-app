"use strict";
/**
 * SafariActions — JXA action layer for Safari (Wave 3, 2026-10-23)
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY: W34 gave us Safari SENSING (tab list via JXA, never auto-launch).
 * Boss division (2026-10-23): Charles owns browser control — Safari until now
 * could be SEEN but not DRIVEN. This module adds the ACTION layer with the
 * same doctrines:
 *   - NEVER auto-launch Safari (sense-first: not running → explicit {ok:false,
 *     code:'safari-not-running'} — caller decides, mirrors W34)
 *   - consent-guarded: doJavaScript ONLY works if user enabled "Allow JavaScript
 *     from Apple Events"; we detect denial and degrade gracefully (never retry-storm)
 *   - fail-open wrappers, every catch voiced (silent-catch doctrine)
 *   - single JXA round-trip per action (osascript spawn ≈ 150-300ms — no polling loops)
 *
 * Actions: navigate / get_url / get_title / list_tabs / do_js (opt-in) /
 * activate_window (bring Safari to front WITHOUT opening new windows).
 * NOT in scope: raw event synthesis (click/type) — needs AX permission and is
 * the desktop-agent's job, not the browser layer.
 */
const TIMEOUT_MS = 6000;

// NOTE: child_process accessed INLINE at call time (audit rule-d shape,
// execFile = internally guarded API per W69) — also keeps the test seam
// monkeypatchable (tests stub require("child_process").execFile).
/**
 * [P3-111 2026-10-30 fleet audit] osascript puts the ONLY usable diagnosis on
 * stderr, and execFile's err.message is just a command echo.
 *
 * Live fleet rows: `safari_control navigate` came back as
 *   "Command failed: osascript -l JavaScript -e JSON.stringify((function(){…"
 * — 2KB of the agent's own request, zero diagnosis — 6 rows across Brian, Fay
 * and GraceRoy. The real answer sat in stderr the whole time:
 *   "0:496: syntax error: Error on line 1: SyntaxError: Unexpected token ';'.
 *    Expected '}' to end an object literal. (-2700)"
 * A wrapper that drops the one stream carrying the reason teaches the agent
 * that Safari is broken, so it retries or blames Automation permissions.
 *
 * @returns {{ok:false,code:string,error:string,detail?:string,debug:string}}
 */
function _jxaFailed(err, stderr, src) {
  const raw = String((err && err.message) || "").trim();
  const se = String(stderr || "").trim();
  // osascript prefixes the useful line with "line:col: "; take the last one.
  const detail = se ? se.split("\n").filter(Boolean).pop().slice(0, 400) : "";
  const syntax = /syntax error|SyntaxError/i.test(se) || /SyntaxError|syntax error/i.test(raw);
  // Never hand the caller its own script back: one line of reason, the full
  // command + streams stay behind `debug` for a human/diagnostic.
  const error =
    detail ||
    (raw.startsWith("Command failed:")
      ? "osascript exited before running the script and wrote nothing to stderr"
      : raw.slice(0, 400));
  return {
    ok: false,
    code: syntax ? "jxa-syntax" : "jxa-failed",
    error,
    ...(detail ? { detail } : {}),
    debug: `${raw}\n--- stderr ---\n${se}\n--- jxa ---\n${String(src || "").slice(0, 800)}`,
  };
}

function _jxa(src, timeoutMs = TIMEOUT_MS) {
  return new Promise((resolve) => {
    require("child_process").execFile(
      "osascript",
      ["-l", "JavaScript", "-e", src],
      { timeout: timeoutMs },
      (err, stdout, stderr) => {
        if (err) return resolve(_jxaFailed(err, stderr, src));
        const out = String(stdout || "").trim();
        if (!out) return resolve({ ok: false, error: "empty-jxa-output" });
        try {
          resolve({ ok: true, value: JSON.parse(out) });
        } catch (e) {
          console.debug("[SafariActions] non-JSON jxa output:", out.slice(0, 120));
          resolve({ ok: true, value: out });
        }
      },
    );
  });
}

/**
 * Guard: is Safari running AND responsive? (never launches it)
 * [2026-10-23 zombie fix] JXA .running() lies when Safari is half-dead
 * (background process alive, UI dead — live-caught: is-running:true then
 * -600/-1701 on any real call). AppleScript `version` ping is the
 * authoritative responsiveness probe: not running → -600; zombie → timeout
 * or error; healthy → version string.
 */
async function _probe() {
  return new Promise((resolve) => {
    require("child_process").execFile(
      "osascript",
      ["-e", 'tell application "Safari" to version'],
      { timeout: 4000 },
      (err, stdout) => {
        if (err) {
          const msg = String(err.message || "");
          if (/-600|isn.t running/i.test(msg)) return resolve({ state: "not-running" });
          return resolve({ state: "zombie", error: msg.slice(0, 120) });
        }
        resolve({ state: "ok", version: String(stdout || "").trim() });
      },
    );
  });
}

async function isRunning() {
  return (await _probe()).state === "ok";
}

/** Three-state Safari status for callers that care about zombies. */
async function status() {
  return _probe();
}

function _err(code, extra = {}) {
  return { ok: false, code, ...extra };
}

/** Shape a `_jxa` failure into the caller-facing -err() (P3-111). */
function _jxaErr(r) {
  return _err(r.code || "jxa-failed", {
    error: r.error,
    ...(r.detail ? { detail: r.detail } : {}),
    ...(r.debug ? { debug: r.debug } : {}),
  });
}

/** [debt beat 2026-11-13] 3x identical `_jxa` tail -> one owner. */
function _finish(r) {
  return r.ok ? _shaped(r) : _jxaErr(r);
}

// [debt beat 2026-11-13] single owner for the 5x copy-pasted running/zombie pre-flight gate (_gate) and the 3 divergent result-shaping ternaries (_shaped).
async function _gate() {
  const s = await _probe();
  if (s.state === "not-running") return _err("safari-not-running");
  if (s.state === "zombie") return _err("safari-zombie", { detail: s.error || "unresponsive" });
  return null;
}
function _shaped(r) {
  return typeof r.value === "object" && r.value !== null ? r.value : _err("bad-shape", { value: r.value });
}

/** [debt beat 2026-11-13] 2x best-effort lane-governor audit try/catch -> one owner (fail-open, bounded voice). */
function _audit(fn, payload) {
  try {
    require("./lane-governor")[fn](payload);
  } catch (e) {
    console.debug("[SafariActions] governor " + fn + " fail-open:", String((e && e.message) || e).slice(0, 200));
  }
}

/**
 * [Gap-3 W3 2026-11-11] Enumerate Safari windows+tabs WITH urls via JXA.
 * This is the ACTION lane's listing (direct Apple Event to Safari — allowed
 * here because the caller is about to act on Safari anyway). The passive
 * watcher (SafariTabWatcher) stays System-Events-only by design.
 * IDs follow the `safari-w{win}-t{tab}` shape lane-governor.browserOf() knows.
 */
async function listTabs() {
  const gated = await _gate();
  if (gated) return gated;
  const jxa = `JSON.stringify((function(){ try { var app=Application('Safari'); var wins=app.windows(); var tabs=[],bad=[]; function rd(f,k){try{return f()||'';}catch(e){if(bad.length<5)bad.push(k+':'+String(e).slice(0,60));return '';}} for(var wi=0; wi<wins.length; wi++) { var w=wins[wi]; var ts=[]; try { ts=w.tabs(); } catch(e) { continue; } for(var ti=0; ti<ts.length; ti++) { var tb=ts[ti]; var u=rd(function(){return tb.url();},'url'), n=rd(function(){return tb.name();},'name'); tabs.push({id:'safari-w'+wi+'-t'+ti, url:u, title:n, type:'page', browser:'safari', tabIndex:ti, winIdx:wi}); } } var res={ok:true, tabs:tabs}; if(bad.length)res.degraded=bad; return res; } catch(e0) { return {ok:false, code:'list-failed', error:String(e0)}; } })())`;
  return _finish(await _jxa(jxa));
}

/**
 * Navigate the FRONT window's current tab. Never opens a window.
 *
 * [Gap-3 W3 2026-11-11] LANE GOVERNOR INTEGRATION — Safari was the last lane
 * with zero arbitration + zero audit. Now navigate() asks the same
 * LaneGovernor every other lane asks (L0 identity → L1 same-origin → L2 blank
 * → L3 create). Fail-open: any governor error (or kill switch
 * YOY_DISABLE_LANE_GOVERNOR=1) falls through to the original front-tab
 * navigate, so behaviour can only improve, never break.
 */
async function navigate(url, opts = {}) {
  if (!url || !/^https?:\/\//i.test(url)) return _err("bad-url", { url });
  const gated = await _gate();
  if (gated) return gated;

  // ── [Gap-3] Governor decision (fail-open) ─────────────────────────────────
  let _govDecision = null;
  let _govTarget = null; // { winIdx, tabIndex } if governor picked a specific tab
  try {
    const laneGov = require("./lane-governor");
    const listing = await listTabs();
    const tabs = listing && listing.ok && Array.isArray(listing.tabs) ? listing.tabs : [];
    const d = laneGov.decide({
      lane: "safari",
      wantUrl: url,
      tabs,
      wantAccount: opts.wantAccount || undefined,
      why: opts.why || "navigate",
    });
    _govDecision = d;
    if (d.governed && d.action === "reuse-tab" && d.tabId && /^safari-w\d+-t\d+$/.test(d.tabId)) {
      // Parse "safari-w{win}-t{tab}" back into indices
      const m = d.tabId.match(/^safari-w(\d+)-t(\d+)$/);
      if (m) _govTarget = { winIdx: parseInt(m[1], 10), tabIndex: parseInt(m[2], 10) };
    }
  } catch (govErr) {
    // Fail-open — governor broken must NEVER break navigation
    console.debug("[SafariActions] lane-governor fail-open:", govErr && govErr.message);
  }

  // If governor picked a specific Safari tab, bring THAT tab to current first
  // (single JXA round-trip: set currentTab by index), then navigate it.
  if (_govTarget) {
    const focusJxa = `JSON.stringify((function(){ try { var app=Application('Safari'); var wins=app.windows(); var w=wins[${_govTarget.winIdx}]; if(!w) return {ok:false,code:'no-window'}; var ts=w.tabs(); var t=ts[${_govTarget.tabIndex}]; if(!t) return {ok:false,code:'no-tab'}; w.currentTab=t; try { t.url = ${JSON.stringify(url)}; return {ok:true,url:${JSON.stringify(url)},via:'governor-reuse',tabId:'safari-w${_govTarget.winIdx}-t${_govTarget.tabIndex}'}; } catch(e1) { try { app.openLocation(${JSON.stringify(url)}); return {ok:true,url:${JSON.stringify(url)},via:'governor-reuse-openLocation'}; } catch(e2) { return {ok:false,code:'nav-failed',error:String(e2)}; } } } catch(e0) { return {ok:false,code:'nav-failed',error:String(e0)}; } })())`;
    const fr = await _jxa(focusJxa);
    if (fr.ok && typeof fr.value === "object" && fr.value.ok) {
      _audit("auditReuse", {
        lane: "safari",
        wantUrl: url,
        tabId: "safari-w" + _govTarget.winIdx + "-t" + _govTarget.tabIndex,
      });
      return fr.value;
    }
    // Governor-targeted navigate failed → fall through to front-tab navigate
    // (fail-open; the _jxaFailed diagnosis is preserved in fr)
  }

  // single-line JXA (osascript -e chokes on leading-newline multiline via
  // spawn args — W34 watcher's one-line pattern is the proven shape)
  // [P3-111] The object literal below used to close with `;` instead of `}`
  // (`return {ok:true,url:"…"; }`) — a hard SyntaxError, so this action could
  // never run at all: osascript rejected the script before touching Safari.
  const jxa = `JSON.stringify((function(){ try { var app=Application('Safari'); var w=app.windows()[0]; if(!w) return {ok:false,code:'no-window'}; try { w.currentTab().url = ${JSON.stringify(url)}; return {ok:true,url:${JSON.stringify(url)}}; } catch(e1) { try { app.openLocation(${JSON.stringify(url)}); return {ok:true,url:${JSON.stringify(url)},via:'openLocation'}; } catch(e2) { return {ok:false,code:'nav-failed',error:String(e2)}; } } } catch(e0) { return {ok:false,code:'nav-failed',error:String(e0)}; } })())`;
  const out = _finish(await _jxa(jxa));
  // Audit: front-tab navigate (no governor reuse) — still recorded so the
  // "點解呢個 tab" question always has an answer for the Safari lane too.
  if (out && out.ok) {
    _audit("auditCreate", {
      lane: "safari",
      wantUrl: url,
      why: opts.why || "navigate",
      decision: _govDecision || { reason: "ungoverned" },
    });
  }
  return out;
}

/** Current tab url/title of front window. */
async function getState() {
  const gated = await _gate();
  if (gated) return gated;
  const jxa = `JSON.stringify((function(){ try { var app=Application('Safari'); var w=app.windows()[0]; if(!w) return {ok:false,code:'no-window'}; var t=w.currentTab(); var bad=[]; function rd(f,k){try{return f()||'';}catch(e){if(bad.length<5)bad.push(k+':'+String(e).slice(0,60));return '';}} var u=rd(function(){return t.url();},'url'), n=rd(function(){return t.name();},'name'); var res={ok:true,url:u,title:n}; if(bad.length)res.degraded=bad; return res; } catch(e0) { return {ok:false,code:'state-failed',error:String(e0)}; } })())`;
  return _finish(await _jxa(jxa));
}

/**
 * Opt-in JS evaluation in the current tab (Safari pref: Develop → Allow
 * JavaScript from Apple Events). Denial → single explicit error, NO retry.
 *
 * [P3-112 2026-10-30 fleet audit] this action could never work at all.
 *
 * Live rows (Fay / mini2, 2026-10-30T05:57Z, twice 9s apart):
 *   error: "Error: Named parameters must be passed as an object."
 * That is the JXA bridge rejecting the ARGUMENT SHAPE — not the page, not the
 * caller's JavaScript — and the old template asked for exactly that shape:
 *   w.currentTab().doJavaScript(<js>)      // command sent to a tab ELEMENT
 * In JXA a command that has a direct parameter plus named parameters goes to
 * the APPLICATION as cmd(directParam, {namedParams}). An element-targeted call
 * makes the element the target, so the positional argument lands where named
 * parameters are expected. Reproduced on a live host without touching Safari:
 *   var a=Application.currentApplication(); a.includeStandardAdditions=true;
 *   a.doShellScript("echo hi", false)        → Error: Named parameters must be
 *                                              passed as an object.   (the bug)
 *   a.doShellScript("pwd", {in:"/tmp"})      → "/tmp"                (the shape)
 * Safari.sdef agrees: `do JavaScript` = direct parameter <text> + optional
 * named `in` (document|tab) → app.doJavaScript(code, {in: tab}).
 *
 * Live round-trip through Safari itself is still unproven (Safari was not
 * running on the audit host, and Apple Events over SSH hit TCC), so the old
 * element-targeted call is kept as a FALLBACK: a wrong guess then degrades to
 * today's behaviour instead of a new dead end. Either way a shape rejection is
 * now reported as `jxa-args` (bridge defect) rather than `js-failed`, which
 * reads to the agent as "your JavaScript is broken" and invites a retry loop.
 */
async function doJs(js, { timeoutMs = TIMEOUT_MS } = {}) {
  if (!js || typeof js !== "string") return _err("bad-js");
  const gated = await _gate();
  if (gated) return gated;
  const jsLit = JSON.stringify(js);
  const jxa = `JSON.stringify((function(){ try { var app=Application('Safari'); var w=app.windows()[0]; if(!w) return {ok:false,code:'no-window'}; var tab=w.currentTab(); var out=undefined,e1=''; try { out=app.doJavaScript(${jsLit}, {in:tab}); return {ok:true,result:(out===undefined?null:out),via:'app-in-tab'}; } catch(x1) { e1=String(x1); } if(/named parameters/i.test(e1)){ try { out=tab.doJavaScript(${jsLit}); return {ok:true,result:(out===undefined?null:out),via:'tab-command'}; } catch(x2) { e1=e1+' | '+String(x2); } } var denied=/not allowed|AppleEvents|JavaScript from Apple Events/i.test(e1); var shape=/named parameters/i.test(e1); return {ok:false,code:(shape?'jxa-args':(denied?'js-denied':'js-failed')),error:e1}; } catch(e0) { return {ok:false,code:'js-failed',error:String(e0)}; } })())`;
  return _finish(await _jxa(jxa, timeoutMs));
}

/** Bring Safari frontmost WITHOUT opening anything (activate only). */
async function activate() {
  const gated = await _gate();
  if (gated) return gated;
  const r = await _jxa(`JSON.stringify((function(){Application('Safari').activate(); return true;})())`, 4000);
  return r.ok ? { ok: true } : _jxaErr(r);
}

module.exports = { isRunning, status, navigate, listTabs, getState, doJs, activate };
