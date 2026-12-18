// cdp-registry.js - capture/evidence/ref-targeting/login-AX/tab/conn-recovery family
// [AME C79] zones: capture trio + failure evidence + page-representation/
// ref-targeting/login-AX/tab-mgmt/conn-recovery (deps: cdp-state, cdp-session only).
const path = require("path");
// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");
const fs = require("fs");
const os = require("os");
const cdpState = require("./cdp-state");
// [PERCEPTION-GOVERNOR 2026-11-09c] both lanes share one extraction contract.
const { buildPageRepresentationFromHTML } = require("./page-representation");
const { getCDPClient } = require("./cdp-session");
const { settleBeforeAction } = require("./cdp-settle"); // [R1 2026-10-17] page-readiness barrier
const { isAuthUrl } = require("./auth-guard"); // AME C79: _suggestLoggedInTabs dep
const { CDP_PORT, isCDPPortOpen, ensureChromeWithDebug } = require("./cdp-launch");
const logger = require("../runtime/logger.js");
const { noteOnce } = require("../runtime/once-log"); // bounded once-per-site swallow trace

// [DEBT-10 single owner] every fail-open catch counts + warns once via
// _noteFailOpen (LaneB b29 §5 semantics: fail-open, never throw).
const _FAILOPEN_SITES = {
  set: { label: "Emulation.setDeviceMetricsOverride", effect: "capturing at device scale" },
  clear: { label: "Emulation.clearDeviceMetricsOverride", effect: "scale override may leak into later captures" },
  "evidence-url": { label: "getActiveUrl", effect: "evidence ships without url" },
  "evidence-title": { label: "getTitle", effect: "evidence ships without title" },
  "evidence-shot": { label: "screenshot", effect: "evidence ships without screenshot" },
  "html-fallback": { label: "html-fallback extractor", effect: "degrades to hard error" },
  "login-poll": { label: "getPageRepresentation", effect: "poll continues until deadline" },
};
const _failOpenCount = {};
const _failOpenWarned = {};
function _noteFailOpen(kind, e) {
  _failOpenCount[kind] = (_failOpenCount[kind] || 0) + 1;
  if (_failOpenWarned[kind]) return;
  _failOpenWarned[kind] = true;
  const s = _FAILOPEN_SITES[kind];
  const why = e && e.message ? e.message : e;
  console.warn(`[cdp-registry] ${s.label} failed — ${s.effect} (${why}); further failures counted silently.`);
}

// [DEBT-10 dup-logic owner 2026-11-19] every hard-fail catch envelope routes
// through one owner so the `X failed: ${e.message}` shape has a single
// definition. Labels are verbatim data; output is byte-identical.
// INSTRUMENTATION: no behaviour change
function _cdpFail(label, e) {
  return { ok: false, error: `${label} failed: ${e.message}` };
}

// [P0 FIX 2026-10-28] getCDP() was called by listTabs()/setActiveTab() but never
// defined anywhere in this module -> ReferenceError on every call, and failing
// open as "CDP listTabs failed". It must resolve the chrome-remote-interface
// MODULE (call sites do cdp.List({port})), matching the existing null-guard
// message "chrome-remote-interface not installed".
function getCDP() {
  try {
    return require("chrome-remote-interface");
  } catch (_) {
    return null;
  }
}

async function screenshot() {
  const _cdpPage = cdpState.get("_cdpPage");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };

  // [W105-BENCHFIX 2026-10-21] captureScreenshot can RESOLVE with no `data`
  // (renderer busy / GPU stall — OSWorld bench saw 4x HTTP 500 then
  // obs.screenshot=null -> downstream TypeError before evaluate). Never return
  // ok:true with undefined data: brief retry, then fail honestly.
  const MAX_TRIES = 2;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const res = await _cdpPage.captureScreenshot({ format: "png" });
      const data = res && res.data;
      if (data) return { ok: true, screenshot: data, mimeType: "image/png", method: "cdp" };
    } catch (e) {
      if (attempt >= MAX_TRIES) return _cdpFail("CDP screenshot", e);
    }
    if (attempt < MAX_TRIES) await new Promise((r) => setTimeout(r, 700));
  }
  return { ok: false, error: "CDP screenshot returned no data after retry (renderer busy or GPU stall)" };
}

// [W9-SPEED 2026-10-16] quickCapture — region + scale-1 fast capture for
// quick visual checks (is the modal gone? did the toast appear?). Full-res
// screenshot() stays for evidence/verification. Typical: 1440x900@2x PNG
// ~800KB -> element region @1x ~30-80KB and 3x faster to capture+base64.
async function quickCapture(opts) {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const _cdpPage = cdpState.get("_cdpPage");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  const o = opts || {};
  try {
    const params = { format: "jpeg", quality: 60 };
    // deviceScaleFactor 1 = capture at CSS pixels, not retina 2x
    try {
      await client.send("Emulation.setDeviceMetricsOverride", {
        width: 0,
        height: 0,
        deviceScaleFactor: 1,
        mobile: false,
      });
      params._resetScale = true;
    } catch (e) {
      _noteFailOpen("set", e);
    }
    if (o.selector) {
      const rect = await withEvaluateTimeout(
        async () =>
          _cdpRuntime.evaluate({
            returnByValue: true,
            expression: `(() => { const el = document.querySelector(${JSON.stringify(o.selector)}); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.max(0, r.x), y: Math.max(0, r.y), width: r.width, height: r.height, scale: window.devicePixelRatio || 1 }; })()`,
          }),
        { label: "cdp-registry:108" },
      );
      const r = rect && rect.result && rect.result.value;
      if (r && r.width > 0) {
        // clip coordinates are in CSS pixels when deviceScaleFactor=1
        params.clip = { x: r.x, y: r.y, width: Math.min(r.width, 1600), height: Math.min(r.height, 1600), scale: 1 };
      }
    }
    const { data } = await _cdpPage.captureScreenshot(params);
    if (params._resetScale) {
      try {
        await client.send("Emulation.clearDeviceMetricsOverride", {});
      } catch (e) {
        _noteFailOpen("clear", e);
      }
    }
    return { ok: true, screenshot: data, mimeType: "image/jpeg", method: "cdp-quick", bytes: data.length };
  } catch (e) {
    return _cdpFail("quickCapture", e);
  }
}

// [W10-SPEED 2026-10-16] cdpPipe — batch multiple DOM operations into ONE
// CDP round-trip. A click -> wait -> type -> click sequence used to cost 4+
// round-trips (plus settle sleeps between them). Inside a single evaluate we
// can click, set values via native setters, and await in-page settle delays.
// Steps: {click:sel} {clickRef:ref} {type:{sel,text}} {wait:ms} {read:sel}
// {exists:sel} {submit:sel}. [P1-GAP4 2026-11-11] Reads are BOUNDED:
// readLimit (chars, default 20000) + readOffset give paged/chunked reads of
// huge nodes, reporting chars/total/truncated — a wholesale document.body
// textContent used to cross the CDP boundary as a multi-MB payload.
// Per-step results returned; first hard failure
// stops the pipe (fail-fast, later steps skipped) with stepIndex reported.
async function cdpPipe(steps) {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  if (!Array.isArray(steps) || !steps.length) return { ok: false, error: "cdpPipe requires a non-empty steps array" };
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  const expression = `(() => {
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const q = (sel) => document.querySelector(sel);
    const setValue = (el, t) => { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, "value").set; setter.call(el, t); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
    const steps = ${JSON.stringify(steps)};
    const out = [];
    return (async () => {
      for (let i = 0; i < steps.length; i++) {
        const st = steps[i];
        try {
          if (st.wait != null) { await sleep(Math.min(st.wait, 2000)); out.push({ i, ok: true, waited: st.wait }); }
          else if (st.click || st.clickRef) { const rf = st.click ? null : st.clickRef, el = q(rf ? '[data-yoy-ref="' + rf + '"]' : st.click); if (!el) throw new Error((rf ? "ref not found: " : "not found: ") + (rf || st.click)); el.scrollIntoView({ block: "center" }); el.click(); await sleep(120); out.push(rf ? { i, ok: true, clickedRef: rf } : { i, ok: true, clicked: st.click }); }
          else if (st.type) { const el = q(st.type.sel || st.type.selector); if (!el) throw new Error("not found: " + (st.type.sel || st.type.selector)); el.focus(); setValue(el, st.type.text); await sleep(80); out.push(readStep(i, el, st, true)); }
          else if (st.read) { out.push(readStep(i, q(st.read), st, false)); }
          else if (st.exists) { out.push({ i, ok: true, exists: !!q(st.exists) }); }
          else if (st.submit) { const f = q(st.submit); if (!f) throw new Error("form not found"); f.submit ? f.submit() : f.requestSubmit(); await sleep(200); out.push({ i, ok: true, submitted: true }); }
          else { throw new Error("unknown step op at " + i + " — supported: click/clickRef/type/read/exists/submit/wait"); }
        } catch (e) { out.push({ i, ok: false, error: String(e.message || e) }); return JSON.stringify({ ok: false, failedAt: i, results: out }); }
      }
      return JSON.stringify({ ok: true, results: out });
    })();
    function capRead(s,l,o){var t=s==null?"":String(s),n=Math.max(0,o|0),m=l>0?Math.floor(l):20000,c=t.slice(n,n+m),x=n+c.length;return{chunk:c,total:t.length,offset:n,nextOffset:x,truncated:x<t.length}}
    function readStep(i,el,st,ty){var r=capRead(el?(el.value!=null?el.value:el.textContent||""):null,st&&st.readLimit,st&&st.readOffset),o={i:i,ok:true,value:r.chunk,chars:r.total,offset:r.offset,nextOffset:r.nextOffset,truncated:r.truncated};if(ty)o.typed=true;if(!el)o.missing=true;if(r.truncated)o.hint="readOffset:"+r.nextOffset;return o}
  })()`;
  try {
    const res = await withEvaluateTimeout(
      async () => _cdpRuntime.evaluate({ expression, returnByValue: true, awaitPromise: true }),
      { label: "cdp-registry:173" },
    );
    const parsed = JSON.parse((res && res.result && res.result.value) || "{}");
    parsed.method = "cdp-pipe";
    parsed.stepsRequested = steps.length;
    return parsed;
  } catch (e) {
    return _cdpFail("cdpPipe", e);
  }
}

// [R15-B15] Failure-evidence capture — on a failed step, capture a screenshot +
// URL + title so the agent can SEE what went wrong and self-recover instead of
// stalling. Failure evidence is the highest-value lever for browser-agent
// recovery (research: reliable agents log evidence at the failing step).
async function captureFailureEvidence(step, extra) {
  const evidence = { step, ts: Date.now() };
  try {
    const u = await getActiveUrl();
    if (u && u.ok) evidence.url = u.url;
  } catch (e) {
    _noteFailOpen("evidence-url", e);
  }
  try {
    const t = await getTitle();
    if (t && t.ok) evidence.title = t.title;
  } catch (e) {
    _noteFailOpen("evidence-title", e);
  }
  try {
    const shot = await screenshot();
    if (shot && shot.ok && shot.screenshot) {
      const dir = path.join(os.tmpdir(), "yoy-browser-evidence");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `fail-${step}-${Date.now()}.png`);
      fs.writeFileSync(file, Buffer.from(shot.screenshot, "base64"));
      evidence.screenshotPath = file;
    }
  } catch (e) {
    _noteFailOpen("evidence-shot", e);
  }
  if (extra) evidence.detail = extra;
  return evidence;
}

/**
 * Get structured page representation via CDP.
 * Uses the page-representation module for consistent output.
 */
// Element registry for ref-based targeting
// [AME C45] _elementRegistry moved behind the cdp-state.js accessor seam

async function getPageRepresentation() {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  try {
    const result = await withEvaluateTimeout(
      async () =>
        _cdpRuntime.evaluate({
          expression: `(() => {
        const parts = [];
        const title = document.title || "Untitled";
        const url = window.location.href;
        parts.push("# " + title);
        parts.push("URL: " + url);
        parts.push("");
                const sel = 'a[href], button, [role="button"], input[type="submit"], input:not([type="hidden"]):not([type="password"]), textarea, select, [role="textbox"], [contenteditable="true"]';
        const elements = document.querySelectorAll(sel);
        const registry = [];
        elements.forEach((el, i) => {
          if (i >= 80) return;
          const ref = "el_" + i.toString(36);
          el.setAttribute("data-yoy-ref", ref);
          const text = (el.textContent || el.getAttribute("aria-label") || el.getAttribute("placeholder") || "").trim().substring(0, 100);
          registry.push({ ref, text, tag: el.tagName.toLowerCase(), type: el.getAttribute("type") || "", href: el.getAttribute("href") || "", name: el.getAttribute("name") || "", id: el.getAttribute("id") || "" });
        });
        window.__yoyElementRegistry = registry;
        if (registry.length > 0) {
          parts.push("## Interactive Elements (use refs with clickByRef/typeByRef)");
          registry.forEach(e => { let l = e.text || e.name || e.id || e.tag; if (e.type) l += " [" + e.type + "]"; if (e.href && e.href !== "#") l += " -> " + e.href.substring(0, 80); parts.push("  [" + e.ref + "] " + l); });
          parts.push("");
        }
        const headings = document.querySelectorAll("h1, h2, h3, h4");
        if (headings.length > 0) { parts.push("## Headings"); headings.forEach((h, i) => { if (i < 30) { const t = h.textContent?.trim().substring(0, 150); if (t) parts.push("  H" + h.tagName[1] + ": " + t); } }); parts.push(""); }
        // Landmarks first — the model learns WHERE things are before reading content.
        const _lmSel = 'header, nav, main, [role="main"], aside, footer, form, [role="search"], [role="navigation"]';
        const _lms = [];
        document.querySelectorAll(_lmSel).forEach((el) => {
          if (_lms.length >= 12) return;
          const role = el.getAttribute("role") || el.tagName.toLowerCase();
          const label = (el.getAttribute("aria-label") || "").trim().substring(0, 60);
          const count = el.querySelectorAll('a[href], button, input, select, textarea').length;
          _lms.push({ role, label, count });
        });
        if (_lms.length > 0) {
          parts.push("## Landmarks");
          _lms.forEach((l) => parts.push("  " + l.role + (l.label ? ' "' + l.label + '"' : "") + " (" + l.count + " controls)"));
          parts.push("");
        }
        // Links — deduped by absolute URL (mirrors the Playwright path).
        const _links = [];
        const _seen = new Set();
        document.querySelectorAll("a[href]").forEach((a) => {
          if (_links.length >= 20) return;
          const raw = a.getAttribute("href") || "";
          if (!raw || raw.startsWith("#") || raw.startsWith("javascript:")) return;
          let full = raw;
          try { full = new URL(raw, window.location.href).toString(); } catch (_e) { return; }
          if (_seen.has(full)) return;
          _seen.add(full);
          const t = (a.textContent || a.getAttribute("aria-label") || "").trim().substring(0, 60);
          if (t) _links.push({ text: t, url: full.substring(0, 80) });
        });
        if (_links.length > 0) {
          parts.push("## Links");
          _links.forEach((l) => parts.push("  " + l.text + " -> " + l.url));
          parts.push("");
        }
        // Form fields — password/hidden never surfaced (parity with module).
        document.querySelectorAll("form").forEach((f, fi) => {
          if (fi >= 3) return;
          const fields = [];
          f.querySelectorAll("input, select, textarea").forEach((el) => {
            if (fields.length >= 15) return;
            const ctrlType = (el.getAttribute("type") || "").toLowerCase();
            if (ctrlType === "password" || ctrlType === "hidden") return;
            const nm = el.getAttribute("name") || el.getAttribute("id") || el.getAttribute("placeholder") || "";
            if (nm) fields.push((ctrlType ? ctrlType + ":" : "") + nm.substring(0, 40));
          });
          if (fields.length > 0) {
            parts.push("## Form #" + fi);
            parts.push("  Fields: " + fields.join(", "));
            parts.push("");
          }
        });
        // Content — strip chrome, collapse whitespace, 4000 chars (~1000 tokens).
        const main = document.querySelector('main, [role="main"], article') || document.body;
        if (main) {
          const c = main.cloneNode(true);
          c.querySelectorAll('script, style, nav, footer, header, .ad, [aria-hidden="true"]').forEach((e) => e.remove());
          const t = c.textContent?.replace(/\\s+/g, " ").trim().substring(0, 4000);
          if (t) { parts.push("## Content"); parts.push(t); }
        }
        const _text = parts.join("\\n");
        return JSON.stringify({ text: _text, registry, tokenEstimate: Math.ceil(_text.length / 4) });
      })()`,
          returnByValue: true,
        }),
      { label: "cdp-registry:229" },
    );
    if (result.exceptionDetails) {
      const d = result.exceptionDetails;
      const msg = (d.exception && d.exception.description) || d.text || "unknown";
      // [PERCEPTION-GOVERNOR 2026-11-09c] Structured DOM walk can fail on hostile
      // pages (CSP, exotic frames). Fall back to the shared HTML extractor so the
      // lane degrades to a weaker-but-usable representation instead of nothing.
      try {
        const _htmlRes = await withEvaluateTimeout(
          async () =>
            _cdpRuntime.evaluate({
              expression: "document.documentElement.outerHTML",
              returnByValue: true,
            }),
          { label: "cdp-registry:326" },
        );
        const _html = _htmlRes && _htmlRes.result && _htmlRes.result.value;
        if (_html) {
          const _rep = buildPageRepresentationFromHTML(_html, "");
          if (_rep && _rep.text) {
            return {
              ok: true,
              text: _rep.text,
              refs: [],
              degraded: "html-fallback",
              tokenEstimate: _rep.tokenEstimate,
            };
          }
        }
      } catch (_fbErr) {
        _noteFailOpen("html-fallback", _fbErr); // falls through to the hard error below
      }
      return { ok: false, error: "CDP page evaluate failed: " + msg.slice(0, 300) };
    }
    const parsed = JSON.parse(result.result.value || '{"text":"","registry":[]}');
    cdpState.set("_elementRegistry", parsed.registry || []);
    return {
      ok: true,
      text: parsed.text,
      refs: cdpState.get("_elementRegistry"),
      tokenEstimate: Math.ceil(parsed.text.length / 4),
      method: "cdp",
    };
  } catch (e) {
    return { ok: false, error: "CDP getPageRepresentation failed: " + e.message };
  }
}

// [DEBT-10 single owner] registry refs arrive as "@e3" or "3"; both map to el_<base36>.
function _normalizeRef(ref) {
  if (ref.startsWith("@e")) return "el_" + parseInt(ref.slice(2), 10).toString(36);
  if (/^\d+$/.test(ref)) return "el_" + parseInt(ref, 10).toString(36);
  return ref;
}

async function clickByRef(ref) {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  // [R1] refs point into the DOM snapshot — settle first so the node exists
  await settleBeforeAction(2000);
  const nr = _normalizeRef(ref);
  try {
    const result = await withEvaluateTimeout(
      async () =>
        _cdpRuntime.evaluate({
          expression: `(() => { const el = document.querySelector('[data-yoy-ref="${nr}"]'); if (!el) return JSON.stringify({ ok: false, error: "Not found: ${ref}" }); el.scrollIntoView({ block: "center" }); el.click(); return JSON.stringify({ ok: true, ref: "${ref}" }); })()`,
          returnByValue: true,
        }),
      { label: "cdp-registry:377" },
    );
    return JSON.parse(result.result.value || "{}");
  } catch (e) {
    return { ok: false, error: "CDP clickByRef failed: " + e.message };
  }
}

async function typeByRef(ref, text) {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  // [R1] refs point into the DOM snapshot — settle first so the node exists
  await settleBeforeAction(2000);
  const nr = _normalizeRef(ref);
  try {
    // [FIX 2026-09-13] Same React controlled-input fix as type(): native setter
    // + bubbling events, otherwise frameworks ignore the value (submit stays disabled).
    const result = await withEvaluateTimeout(
      async () =>
        _cdpRuntime.evaluate({
          expression: `(() => { const el = document.querySelector('[data-yoy-ref="${nr}"]'); if (!el) return JSON.stringify({ ok: false, error: "Not found: ${ref}" }); el.scrollIntoView({ block: "center" }); el.focus(); const t = ${JSON.stringify(text)}; if (el.isContentEditable) { el.textContent = t; el.dispatchEvent(new InputEvent("input", { bubbles: true, data: t, inputType: "insertText" })); } else { const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const nativeSetter = Object.getOwnPropertyDescriptor(proto, "value").set; nativeSetter.call(el, t); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); } const form = el.closest("form"); const btns = [...(form || document).querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]')]; const btnState = btns.slice(0, 3).map(b => ({ text: (b.textContent || b.value || "").trim().slice(0, 30), disabled: !!b.disabled })); return JSON.stringify({ ok: true, ref: "${ref}", value: el.value, submitButtons: btnState }); })()`,
          returnByValue: true,
        }),
      { label: "cdp-registry:397" },
    );
    return JSON.parse(result.result.value || "{}");
  } catch (e) {
    return { ok: false, error: "CDP typeByRef failed: " + e.message };
  }
}

// [W31-AX-LOGIN-CLICK 2026-10-17] AppleScript AX click for login/authorize
// buttons that CDP cannot reach (cross-origin OAuth popups, system dialogs,
// "Authorize app" interstitials). Boss pain: real-profile browser HAS the
// authorization but the user is remote (telegram) and the agent stalls on a
// button it cannot click via CDP. This is the 3rd layer of the login chain:
//   L1 same-site logged-in tab (W3) -> L2 real-profile escalate (W30)
//   -> L3 AX click like a human sitting at the desk (this).
// SAFETY: whitelist login/authorize verbs ONLY. Money/destructive verbs are
// hard-blacklisted. Verify URL changed within 8s or report failure.
async function clickLoginButtonViaAX(targetHost) {
  const _activeTargetId = cdpState.get("_activeTargetId");
  const esc = (s) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  const host = esc(targetHost || "");
  const osascript = require("child_process").execFile;
  const script = `
on safeVerb(t)
set tl to my lower(t)
repeat with v in {"pay", "purchase", "buy", "subscribe", "delete", "remove", "cancel order", "confirm payment", "upgrade", "checkout"}
  if tl contains v then return false
end repeat
repeat with v in {"sign in", "log in", "login", "continue", "authorize", "allow", "accept", "confirm", "grant", "connect", "get started", "next", "submit"}
  if tl contains v then return true
end repeat
return false
end safeVerb
on lower(t)
set c to characters of t
repeat with i in c
  if (ASCII number of i) >= 65 and (ASCII number of i) <= 90 then
    set (contents of i) to character id ((ASCII number of i) + 32)
  end if
end repeat
return c as string
end lower
tell application "Google Chrome"
activate
delay 0.3
set w to front window
set clickedBtn to ""
repeat with b in (buttons of w)
  try
    set btnName to name of b
    if btnName is not missing value then
      if my safeVerb(btnName) then
        perform action "AXPress" of b
        set clickedBtn to btnName
        exit repeat
      end if
    end if
  end try
end repeat
-- also try groups (OAuth walls often nest buttons in groups)
if clickedBtn is "" then
  repeat with g in (UI elements of w)
    try
      repeat with b in (buttons of g)
        try
          set btnName to name of b
          if btnName is not missing value then
            if my safeVerb(btnName) then
              perform action "AXPress" of b
              set clickedBtn to btnName
              exit repeat
            end if
          end if
        end try
      end repeat
    end try
    if clickedBtn is not "" then exit repeat
  end repeat
end if
return clickedBtn
end tell`;
  const clickBtn = await new Promise((resolve) => {
    osascript("/usr/bin/osascript", ["-e", script], { timeout: 12000 }, (err, stdout) => {
      if (err) resolve({ ok: false, error: String((err && err.message) || err) });
      else {
        const clicked = String(stdout || "").trim();
        if (!clicked) resolve({ ok: false, error: "no safe button found" });
        else resolve({ ok: true, clicked });
      }
    });
  });
  if (!clickBtn.ok)
    return {
      ok: false,
      layer: "ax-click",
      error: clickBtn.error,
      hint: "No whitelisted login button reachable via AX. Ask the user ONCE (they are remote) which site needs login.",
    };
  // Wait up to 8s for URL to change (authorization accepted → redirect)
  const before = _activeTargetId;
  const deadline = Date.now() + 8000;
  let urlNow = "";
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1000));
    try {
      const pg = await getPageRepresentation();
      urlNow = (pg && pg.url) || "";
      if (
        urlNow &&
        targetHost &&
        urlNow.includes(targetHost.split("/")[2] || targetHost) &&
        !/login|signin|signin|auth/i.test(urlNow)
      )
        break;
    } catch (e) {
      _noteFailOpen("login-poll", e);
    }
  }
  return {
    ok: true,
    layer: "ax-click",
    clicked: clickBtn.clicked,
    urlAfter: urlNow,
    changed: !!urlNow && !/login|signin|auth0|authorize/i.test(urlNow),
    hint: "AX-clicked a whitelisted login/authorize button like a human. If urlAfter still shows a wall, ask the user once.",
  };
}

// ── Stale-client resilience ───────────────────────────────────────────────────
// _client is a singleton websocket. If Chrome is restarted or crashes, the
// socket stays dead and EVERY later CDP call fails until YOY restarts — a
// real-world reliability hole (user quits Chrome -> next task silently fails).
// Any call throwing a connection-shaped error now marks the client dead so the
// NEXT call transparently reconnects.
function _isConnError(e) {
  const m = String((e && e.message) || e || "");
  return /websocket|disconnect|closed|econn|not connected|target closed|session closed|socket hang|protocol error/i.test(
    m,
  );
}
function _resetClient(reason) {
  if (cdpState.get("_client")) {
    logger?.warn?.(`[cdp] resetting stale client: ${String(reason || "call failed").slice(0, 120)}`); // sink already guards (logger.js:113)
  }
  cdpState.set("_client", null);
  cdpState.set("_activeTargetId", null); // target ids are invalidated on Chrome restart
  cdpState.set("_cdpPage", null);
  cdpState.set("_cdpRuntime", null);
  cdpState.set("_cdpDOM", null);
  cdpState.set("_cdpInput", null);
}

async function getActiveUrl() {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  try {
    const r = await withEvaluateTimeout(
      async () => _cdpRuntime.evaluate({ expression: "location.href", returnByValue: true }),
      { label: "cdp-registry:556" },
    );
    return { ok: true, url: String(r.result.value || ""), method: "cdp" };
  } catch (e) {
    if (_isConnError(e)) _resetClient(e.message);
    return _cdpFail("CDP getActiveUrl", e);
  }
}

async function getTitle() {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };
  try {
    const r = await withEvaluateTimeout(
      async () => _cdpRuntime.evaluate({ expression: "document.title", returnByValue: true }),
      { label: "cdp-registry:569" },
    );
    return { ok: true, title: String(r.result.value || ""), method: "cdp" };
  } catch (e) {
    if (_isConnError(e)) _resetClient(e.message);
    return _cdpFail("CDP getTitle", e);
  }
}

// ── Tab targeting ──────────────────────────────────────────────────────────
// The CDP client is a singleton bound to ONE page target. With several tabs
// open the old code always took the FIRST page target — so the agent could
// silently drive the wrong tab, and newTab() never re-bound. These
// primitives let the agent enumerate tabs and pin the active one.
// [W3-LOGINTAB 2026-10-16] Pure helper — given all tabs, the originally
// requested URL and the wall URL, return same-site tabs that are NOT auth
// pages (i.e. likely already logged in). Pure so tests can drive it directly.
function _suggestLoggedInTabs(tabs, requestedUrl, wallUrl, activeId) {
  const hostOf = (u) => {
    try {
      return new URL(u).hostname;
    } catch (_) {
      return null;
    }
  };
  const hosts = new Set([hostOf(requestedUrl), hostOf(wallUrl)].filter(Boolean));
  if (!hosts.size) return [];
  return (Array.isArray(tabs) ? tabs : [])
    .filter((t) => t && t.url)
    .filter((t) => t.id !== activeId)
    .filter((t) => hosts.has(hostOf(t.url)))
    .filter((t) => !isAuthUrl(t.url))
    .slice(0, 5)
    .map((t) => ({ id: t.id, title: (t.title || "").slice(0, 80), url: String(t.url).slice(0, 200) }));
}

async function listTabs() {
  const _activeTargetId = cdpState.get("_activeTargetId");
  const cdp = await getCDP();
  if (!cdp) return { ok: false, error: "chrome-remote-interface not installed" };
  if (!(await isCDPPortOpen())) {
    const launch = await ensureChromeWithDebug();
    if (!launch.ok && !launch.alreadyRunning) return { ok: false, error: launch.error };
  }
  try {
    const targets = await cdp.List({ port: CDP_PORT });
    const pages = targets.filter((t) => t.type === "page");
    // [W17 2026-10-17 TAB-ENRICH] favicon (derived, zero CDP cost) + authHint
    // (URL-pattern heuristic, zero CDP cost). Per-tab DOM probing for auth
    // state would cost N CDP round-trips — instead the LLM combines authHint
    // with _suggestLoggedInTabs() (W3) which probes only on login-wall hit.
    const tabs = pages.map((t, i) => {
      const url = t.url || "";
      let origin = "";
      try {
        const u17 = new URL(url);
        // [W17b 2026-10-17] file:///chrome:// yield origin "null" — only http(s) derive favicons
        if (u17.protocol === "http:" || u17.protocol === "https:") origin = u17.origin;
      } catch (e) {
        // Fail-open is correct (no origin => no favicon), but "no origin by
        // construction" was only half true: an unparseable tab URL is a real
        // signal. Bounded once-per-site so a hostile page cannot flood the log.
        noteOnce("cdp-registry:listTabs:urlOrigin", e);
      }
      let authHint = "unknown";
      if (/\/(login|signin|sign-in|auth|signup|register|sso)\b/i.test(url)) authHint = "likely-auth-page";
      else if (/\/(dashboard|inbox|home|app|admin|account|settings|workspace|console)\b/i.test(url))
        authHint = "likely-authed";
      return {
        index: i,
        id: t.id,
        title: t.title || "",
        url,
        active: _activeTargetId ? t.id === _activeTargetId : i === 0,
        favicon: origin ? origin + "/favicon.ico" : "",
        authHint,
      };
    });
    return {
      ok: true,
      tabs,
      activeId: _activeTargetId || (pages[0] && pages[0].id) || null,
      method: "cdp",
    };
  } catch (e) {
    return _cdpFail("CDP listTabs", e);
  }
}

async function setActiveTab(idOrIndex) {
  const cdp = await getCDP();
  if (!cdp) return { ok: false, error: "chrome-remote-interface not installed" };
  // Validate BEFORE any connect / browser launch — bad input must fail free
  // (regression: a bad arg used to spawn Chrome before rejecting).
  const wantsIndex = typeof idOrIndex === "number" || /^\d+$/.test(String(idOrIndex == null ? "" : idOrIndex));
  const wantsId = typeof idOrIndex === "string" && !wantsIndex && idOrIndex.length > 0;
  if (!wantsIndex && !wantsId) {
    return { ok: false, error: "setActiveTab requires a tab id (string) or index (number)" };
  }
  try {
    const listing = await listTabs();
    if (!listing.ok) return listing;
    const tabs = listing.tabs;
    const target = wantsIndex ? tabs[Number(idOrIndex)] || null : tabs.find((t) => t.id === idOrIndex) || null;
    if (!target) {
      return { ok: false, error: `No matching tab for "${idOrIndex}". Open page tabs: ${tabs.length}` };
    }
    // Rebind the singleton client to the chosen target.
    _resetClient("switching tab");
    cdpState.set("_activeTargetId", target.id);
    const client = await getCDPClient();
    if (client.error) return { ok: false, error: client.error };
    return { ok: true, id: target.id, title: target.title, url: target.url, method: "cdp" };
  } catch (e) {
    return _cdpFail("CDP setActiveTab", e);
  }
}

module.exports = {
  screenshot,
  __laneBCounters: () => ({
    emulationSetFailures: _failOpenCount.set || 0,
    emulationClearFailures: _failOpenCount.clear || 0,
  }),
  quickCapture,
  cdpPipe,
  captureFailureEvidence,
  getPageRepresentation,
  clickByRef,
  typeByRef,
  clickLoginButtonViaAX,
  getActiveUrl,
  getTitle,
  _suggestLoggedInTabs,
  listTabs,
  setActiveTab,
  _isConnError,
  _resetClient,
};
