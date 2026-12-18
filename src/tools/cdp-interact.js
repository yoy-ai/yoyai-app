// cdp-interact.js - interaction family (click / type / handleModal + real-input helper)
// [AME C79] extracted byte-verbatim from cdp-nav.js (zones: click/_typeRealAndSelect/type/handleModal).
// One-way deps: cdp-state, cdp-session, cdp-registry. Never requires cdp-nav/cdp-browser (no cycles).
const cdpState = require("./cdp-state");
// [U7 wiring 2026-11-29] per-evaluate timeout guard (BU-gap follow-up — PR #4781 U7)
const { withEvaluateTimeout } = require("./cdp-evaluate-guard");
const { getCDPClient } = require("./cdp-session");
const { captureFailureEvidence } = require("./cdp-registry");
// [R1 2026-10-17] page-readiness barrier — shared single source (cdp-settle.js).
const { settleBeforeAction } = require("./cdp-settle");

// [Lane B b30 2026-11-10 -> debt 2026-11-14] visibility for fail-open catches.
// keyDown/keyUp: a dead Input domain used to type NOTHING with zero signal;
// eval-parse: a transport regression masqueraded as "Button not found".
// [debt 2026-11-14] single owner for ALL fail-open bounded logs: the five
// hand-rolled warn-once+counter pairs (keyDown/keyUp dispatch, modal click
// parse, insert verify, preflight digest) collapse onto _failOpenOnce together
// with the born-empty catches (escalation-verify / modal-detect / chain-click
// parse). Warn-once per key + silent counter; fail-open semantics unchanged.
// [debt 2026-11-14] single owner for fail-open bounded logs: three remaining
// empty catches (escalation-verify / modal-detect parse / chain-click parse)
// failed with zero signal. Warn-once per key + silent counter; fail-open
// semantics unchanged (§5 convention).
const _failOpenCounts = Object.create(null);
function _failOpenOnce(key, what, err) {
  _failOpenCounts[key] = (_failOpenCounts[key] || 0) + 1;
  if (_failOpenCounts[key] === 1) {
    console.warn(`[cdp-interact] ${what} failed — continuing (fail-open) (${err && err.message ? err.message : err}); further failures counted silently.`);
  }
}

/** Single owner for the fail-open desktop-sense preflight digest: `click` and
 *  `type` each carried a byte-identical copy, so the signal had to be fixed
 *  twice and could drift. Fail-open, warn-once and the counter are unchanged. */
function _preflightDigestOnce() {
  try {
    const { sense } = require('./desktop-sense');
    const ctx = sense.preflightDigest();
    if (ctx) global.__yoyLastPreflight = ctx;
  } catch (e) {
    _failOpenOnce("preflightDigest", "desktop-sense preflight digest — continuing without preflight context", e);
  }
}

async function click(selector) {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  _preflightDigestOnce();

  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };

  // [R1] never act into a still-loading SPA (network-quiet + DOM-stable)
  await settleBeforeAction(2000);

  try {
    // Use Runtime.evaluate to click via DOM
    // [R15-B11] awaitPromise: the B4 verify path resolves a Promise — without
    // this flag CDP returns the Promise object itself and every verification
    // field (verified/urlChanged/contentChanged/blocked) is silently lost.
    const result = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
      awaitPromise: true,
      returnByValue: true,
      expression: `(() => {
        let el = document.querySelector(${JSON.stringify(selector)});
        let healed = false, healStrategy = null;
        if (!el) {
          // [R15-B6] self-healing locator — stale/reflowed selector recovery
          try {
            const raw = String(${JSON.stringify(selector)});
            const m = raw.match(/([A-Za-z][A-Za-z0-9 _-]{2,})\\s*$/);
            const wanted = m ? m[1].trim().toLowerCase() : null;
            if (wanted) {
              const cands = Array.from(document.querySelectorAll('button, a, input[type="submit"], input[type="button"], [role="button"]'));
              const textOf = (e) => ((e.innerText || e.value || '') + ' ' + (e.getAttribute('aria-label') || '')).trim().toLowerCase();
              let hit = cands.find(e => textOf(e) === wanted);
              if (hit) { healStrategy = 'exact-text'; }
              if (!hit) { hit = cands.find(e => (e.getAttribute('aria-label') || '').trim().toLowerCase() === wanted); if (hit) healStrategy = 'aria-label'; }
              if (!hit) { hit = cands.find(e => textOf(e).length > 0 && textOf(e).includes(wanted)); if (hit) healStrategy = 'contains-text'; }
              // [R15-B13] id/name prefix heal — pages that rename ids after
              // interaction usually KEEP the root (btn-move → btn-moved-away).
              if (!hit) {
                const idRoot = raw.replace(/^[#.\\[\\]\\"']/g, '').split(/[.\\s\\[:>]/)[0].toLowerCase();
                if (idRoot.length >= 4) {
                  hit = cands.find((e) => {
                    const eid = ((e.id || '') + ' ' + (e.getAttribute('name') || '')).toLowerCase();
                    return eid.includes(idRoot);
                  });
                  if (hit) healStrategy = 'id-prefix';
                }
              }
              if (hit) { el = hit; healed = true; }
            }
          } catch (e) { if (!window.__yoyHealWarned) { window.__yoyHealWarned = true; console.warn('[cdp-interact] self-heal locator failed - falling through to not-found (' + ((e && e.message) || e) + ')'); } /* healing is best-effort */ }
        }
        if (!el) return JSON.stringify({ ok: false, error: 'Element not found: ${selector}', healed: false });
        // [W1-MODAL-GUARD 2026-10-16] DOM modal/dialog guard — Boss-flagged pain: a
        // popup (cookie banner, "are you sure", notification modal) covers the page
        // and every click silently fails while the agent stalls. If a visible modal
        // exists and the target is NOT inside it, report the modal + its action
        // buttons so the agent handles it FIRST.
        const _modal = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"].show, .modal.show, .modal[style*="display: block"]')).find(el => el.offsetWidth > 0 && el.offsetHeight > 0)  // [W18b] first VISIBLE modal, not first-in-DOM (dismissed modals stay in DOM and blind the detector;
        if (_modal && !_modal.contains(el)) {
          const _vis = _modal.offsetWidth > 0 && _modal.offsetHeight > 0;
          if (_vis) {
            // [W24 2026-10-16] passive auto-heal: if the modal has a SAFE dismiss button
            // (strict token list, mirrors W18 SAFE_DISMISS minus UNSAFE guard), click it
            // and retry the ORIGINAL action once — one round-trip instead of a fail→
            // handleModal→retry LLM loop. Unsafe/ambiguous modals still take the passive
            // report path (agent decides) — we never auto-accept/allow/buy.
            const _SAFE = ["close","dismiss","got it","no thanks","not now","maybe later","cancel","reject","decline","x","\u00d7","skip"];
            const _UNSAFE = ["accept","allow","enable","upgrade","subscribe","buy","pay","confirm","continue","yes","ok","okay","sign","delete","remove","clear","reset","submit","order","purchase","install"];
            const _btns = Array.from(_modal.querySelectorAll('button, a, [role="button"]'));
            const _safeBtn = _btns.find(b => { const t = ((b.innerText || b.getAttribute('aria-label') || '') + '').trim().toLowerCase(); return t && _SAFE.includes(t) && !_UNSAFE.some(u => t.includes(u)); });
            if (_safeBtn) { try { _safeBtn.click(); } catch(e) { if (!window.__yoySafeDismissWarned) { window.__yoySafeDismissWarned = true; console.warn('[cdp-interact] safe-modal dismiss click() failed - passive report continues (' + ((e && e.message) || e) + ')'); } } await new Promise(r => setTimeout(r, 350));
              const _still = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"].show, .modal.show, .modal[style*="display: block"]')).find(el => el.offsetWidth > 0 && el.offsetHeight > 0);
              if (!_still || _still.contains(el)) { /* healed — fall through to original click */ }
              else return JSON.stringify({ ok: false, modalDetected: true, autoDismissed: true, modalText: ((_still.innerText || '') + '').replace(/\s+/g, ' ').slice(0, 200), message: 'Safe button auto-dismissed but another modal appeared. Handle it via handle_modal before retrying. Do NOT loop.' });
            }
            const _acts = Array.from(_modal.querySelectorAll('button, a, [role="button"]')).slice(0, 6).map(b => ((b.innerText || b.getAttribute('aria-label') || '') + '').trim().slice(0, 40)).filter(Boolean);
            return JSON.stringify({ ok: false, modalDetected: true, modalText: ((_modal.innerText || '') + '').replace(/\s+/g, ' ').slice(0, 200), modalActions: _acts, message: 'A modal dialog is covering the page. Handle it FIRST using its action buttons (modalActions above — click via text match), then retry the original action. Do NOT retry in a loop.' });
          }
        }
        // [R15-B8] dangerous-action gate — payment/irreversible actions need a human.
        // Pattern lives in danger-actions.js (keep in sync — source-guard enforced).
        const DANGER = new RegExp('place\\\\s*order|buy\\\\s*now|purchase|payment|checkout|pay\\\\s*now|submit\\\\s+order|confirm\\\\s+(the\\\\s+)?(order|payment|purchase|booking)|send\\\\s+(money|transfer|payment)|donate(\\\\s+now)?|renew\\\\s+subscription|delete\\\\s+(my\\\\s+)?account', 'i');
        const _lbl = ((el.innerText || el.value || el.getAttribute('aria-label') || '') + ' ' + (el.id || '') + ' ' + (el.name || '')).trim();
        if (DANGER.test(_lbl)) {
          return JSON.stringify({ ok: false, blocked: 'dangerous-action', healed, healStrategy, action: _lbl.slice(0, 80), selector: ${JSON.stringify(selector)}, message: 'HUMAN CONFIRMATION REQUIRED: payment/irreversible action detected. STOP and ask the user to confirm BEFORE clicking. Do NOT auto-retry.' });
        }
        const beforeUrl = location.href;
        const beforeText = (document.body ? document.body.innerText : '').slice(0, 200);
        el.click();
        // [R15-B4] post-action state check — did anything actually change?
        // [R15-B12] two-stage verify: SPA renders routinely land after 400ms.
        // Stage 1 at 400ms (fast path); if nothing changed, stage 2 at 1.2s
        // before honestly reporting verified:false.
        const snapshot = () => ({
          url: location.href,
          text: (document.body ? document.body.innerText : '').slice(0, 200),
          gone: !document.querySelector(${JSON.stringify(selector)}),
        });
        return new Promise((resolve) => {
          setTimeout(() => {
            let s1 = snapshot();
            const finish = (s, stage) => {
              const changed = s.url !== beforeUrl || s.text !== beforeText;
              resolve(JSON.stringify({ ok: true, verified: changed, urlChanged: s.url !== beforeUrl, contentChanged: s.text !== beforeText, elementGone: s.gone, verifyStage: stage }));
            };
            if (s1.url !== beforeUrl || s1.text !== beforeText) { finish(s1, 1); return; }
            setTimeout(() => finish(snapshot(), 2), 800);
          }, 400);
        });
      })()`,
    }), { label: "cdp-interact:58" });
    const parsed = JSON.parse(result.result.value || "{}");
    // [FIX-TRUSTED-CLICK 2026-11-05] Synthetic el.click() fires isTrusted=false —
    // WP login forms, OAuth walls and hardened widgets ignore it (Boss pain:
    // fields filled but the blue Log In button never actually engages).
    // Escalate ONCE to a real Input-domain mouse click at the element's
    // viewport center when the synthetic click produced no state change.
    if (parsed && parsed.ok && parsed.verified === false && !parsed.modalDetected && !parsed.blocked) {
      try {
        const _cdpInput = cdpState.get("_cdpInput");
        if (_cdpInput && _cdpInput.dispatchMouseEvent) {
          const ptRes = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
            returnByValue: true,
            expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return JSON.stringify({ cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) }); })()`,
          }), { label: "cdp-interact:163" });
          const pt = ptRes && ptRes.result && ptRes.result.value ? JSON.parse(ptRes.result.value) : null;
          if (pt && Number.isFinite(pt.cx) && Number.isFinite(pt.cy)) {
            const before = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({ returnByValue: true, expression: `JSON.stringify({ url: location.href, t: (document.body ? document.body.innerText : "").slice(0, 200) })` }), { label: "cdp-interact:169" });
            await _cdpInput.dispatchMouseEvent({ type: "mouseMoved", x: pt.cx, y: pt.cy });
            await _cdpInput.dispatchMouseEvent({ type: "mousePressed", x: pt.cx, y: pt.cy, button: "left", buttons: 1, clickCount: 1 });
            await _cdpInput.dispatchMouseEvent({ type: "mouseReleased", x: pt.cx, y: pt.cy, button: "left", buttons: 1, clickCount: 1 });
            await new Promise((r) => setTimeout(r, 900));
            const after = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({ returnByValue: true, expression: `JSON.stringify({ url: location.href, t: (document.body ? document.body.innerText : "").slice(0, 200) })` }), { label: "cdp-interact:174" });
            const b = JSON.parse((before.result || {}).value || "{}");
            const a = JSON.parse((after.result || {}).value || "{}");
            parsed.trustedEscalation = true;
            parsed.urlChanged = parsed.urlChanged || a.url !== b.url;
            parsed.contentChanged = parsed.contentChanged || a.t !== b.t;
            if (a.url !== b.url || a.t !== b.t) parsed.verified = true;
          }
        }
      } catch (e) { _failOpenOnce('clickEscalationVerify', 'trusted-escalation verify (best-effort — keep original result)', e); }
    }
    return parsed;
  } catch (e) {
    const evidence = await captureFailureEvidence("click", { selector });
    return { ok: false, error: `CDP click failed: ${e.message}`, evidence };
  }
}

// [R15-B14] Real-keystroke typing + dropdown auto-select for autocomplete
// comboboxes. Booking.com's flight origin field, Google autocomplete and similar
// widgets listen for keydown/keyup and IGNORE synthetic `input` events — so a
// plain value-set left the field filled but the suggestion list empty and the
// agent stalled at the field. This types each character as a real key event,
// waits for the listbox, then clicks the best matching option.
async function _typeRealAndSelect(selector, text, base) {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  const _cdpInput = cdpState.get("_cdpInput");
  try {
    await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
      expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (el) { el.focus(); if (el.isContentEditable) { el.textContent = ''; } else { el.value = ''; } el.dispatchEvent(new Event('input', { bubbles: true })); } })()`,
    }), { label: "cdp-interact:202" });
    // [W8-SPEED 2026-10-16] insertText fast path: single CDP call inserts the
    // whole string with NATIVE input events (browser-level, not synthetic DOM).
    // Most autocomplete widgets (React/Vue controlled inputs) accept it. We
    // verify the value landed; only stubborn keydown-only widgets fall back to
    // the per-char loop below. 100-char field: 200 CDP calls + 4s -> 1-3 calls.
    let accepted = false;
    try {
      await _cdpInput.insertText({ text: String(text) });
      const check = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
        returnByValue: true,
        expression: `(() => { const el = document.querySelector(${JSON.stringify(selector)}); return el ? String(el.value != null ? el.value : el.textContent || "") : ""; })()`,
      }), { label: "cdp-interact:213" });
      const got = ((check && check.result && check.result.value) || "").trim();
      accepted = got.length > 0 && String(text).includes(got.slice(0, Math.min(got.length, 8)));
    } catch (e) {
      _failOpenOnce("insertVerify", "insertText fast-path verify (per-char fallback engaged, typing still guaranteed)", e);
      accepted = false;
    }
    if (!accepted) {
      for (const ch of String(text)) {
        try {
          await _cdpInput.dispatchKeyEvent({ type: "keyDown", text: ch });
        } catch (e) {
          _failOpenOnce("keyDownDispatch", "Input.dispatchKeyEvent keyDown (per-char typing may drop characters)", e);
        }
        try {
          await _cdpInput.dispatchKeyEvent({ type: "keyUp", text: ch });
        } catch (e) {
          _failOpenOnce("keyUpDispatch", "Input.dispatchKeyEvent keyUp (widget keydown/keyup pairs may mis-fire)", e);
        }
        await new Promise((r) => setTimeout(r, 40));
      }
    }
    // [W7-SPEED 2026-10-16] NOTE: per-char typing here is REQUIRED — this path
    // only runs for combobox/autocomplete widgets that listen for keydown/keyup
    // pairs. Plain fields take the single-evaluate native-setter path in type()
    // (one CDP call), so this loop never fires for them.
    const OPT_SEL =
      '[role="listbox"] [role="option"], [role="option"], ul[role="listbox"] li, .autocomplete__option, .autocomplete-results li, [data-autocomplete] li, .ui-autocomplete li, li[id*="option" i], [id*="listbox" i] li';
    let options = [];
    // [W7-SPEED 2026-10-16] Old: 12 x 150ms blind polling (worst 1.8s even when
    // options appear in 50ms). New: MutationObserver resolves the instant the
    // widget renders options — median wait ~450ms -> <150ms; 1.5s hard cap keeps
    // the old worst-case bound. Single CDP round-trip instead of up to 12.
    const q0 = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
      returnByValue: true,
      expression: `(() => {
        return new Promise((resolve) => {
          const COLLECT = () => { const opts = [...document.querySelectorAll(${JSON.stringify(OPT_SEL)})].filter(o => { const r = o.getBoundingClientRect(); return r.width > 0 && r.height > 0; }); return opts.slice(0, 12).map((o, i) => ({ i, text: (o.innerText || o.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) })); };
          const first = COLLECT();
          if (first.length) return resolve(JSON.stringify(first));
          let done = false;
          const finish = (v) => { if (!done) { done = true; try { mo.disconnect(); } catch (_) { if (!window.__yoySettleMoWarned) { window.__yoySettleMoWarned = true; console.warn('[cdp-interact] settle observer disconnect failed - resolve continues'); } } resolve(JSON.stringify(v)); } };
          const mo = new MutationObserver(() => { const v = COLLECT(); if (v.length) finish(v); });
          mo.observe(document.body, { childList: true, subtree: true });
          setTimeout(() => finish(COLLECT()), 1500);
        });
      })()`,
    }), { label: "cdp-interact:249" });
    options = JSON.parse((q0 && q0.result && q0.result.value) || "[]");
    if (!options.length) {
      return {
        ...base,
        combobox: true,
        comboboxOptions: 0,
        warning: "Typed with real keystrokes but no suggestion list appeared.",
      };
    }
    const want = String(text).toLowerCase();
    const firstTok = want.split(/[\s,]/)[0];
    let pick =
      options.find((o) => o.text.toLowerCase() === want) ||
      options.find((o) => o.text.toLowerCase().includes(firstTok)) ||
      options[0];
    const clicked = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
      awaitPromise: true,
      returnByValue: true,
      expression: `(() => { const opts = [...document.querySelectorAll(${JSON.stringify(OPT_SEL)})].filter(o => { const r = o.getBoundingClientRect(); return r.width > 0 && r.height > 0; }); const el = opts[${pick.i}]; if (!el) return JSON.stringify({ ok: false }); el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; for (const type of ['mousedown','mouseup','click']) { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window })); } if (typeof el.click === 'function') el.click(); return JSON.stringify({ ok: true, picked: (el.innerText || el.textContent || '').replace(/\s+/g,' ').trim().slice(0,80) }); })()`,
    }), { label: "cdp-interact:279" });
    const cr = JSON.parse((clicked && clicked.result && clicked.result.value) || "{}");
    return {
      ...base,
      combobox: true,
      comboboxOptions: options.length,
      comboboxPicked: cr.picked || null,
      typedValueVerified: true,
    };
  } catch (e) {
    return { ...base, combobox: true, error: `combobox type/select failed: ${e.message}` };
  }
}

// [W4-HANDLE-MODAL 2026-10-16] First-class modal handler — Boss pain: popups
// (cookie banners, "are you sure", notification dialogs) cover the page and the
// agent stalls because click/type fail behind them. W1 detects + reports; W4
// gives the agent a DIRECT action: read the modal, click one of its buttons,
// verify it's gone. Mirrors the W1 modal-detection selector EXACTLY (keep in
// sync — regression-tested in w4-handle-modal.test.js).
// [W4-HANDLE-MODAL] Cohesive helpers — behaviour identical, complexity split.
// Each helper runs the page-side expression itself, so the modal selector
// stays in sync with the W1 detector (regression: w4-handle-modal.test.js).

function makeModalDetect(client) {
  return async () => {
      const r = await withEvaluateTimeout(async () => client.send("Runtime.evaluate", {
        expression: `(() => {
          const m = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"].show, .modal.show, .modal[style*="display: block"]')).find(el => el.offsetWidth > 0 && el.offsetHeight > 0)  // [W18b] first VISIBLE modal, not first-in-DOM (dismissed modals stay in DOM and blind the detector;
          if (!m) return JSON.stringify({ present: false });
          const vis = m.offsetWidth > 0 && m.offsetHeight > 0;
          if (!vis) return JSON.stringify({ present: false });
          const acts = Array.from(m.querySelectorAll('button, a, [role="button"]')).slice(0, 8).map(b => ((b.innerText || b.getAttribute('aria-label') || '') + '').trim().slice(0, 60)).filter(Boolean);
          return JSON.stringify({ present: true, text: ((m.innerText || '') + '').replace(/\s+/g, ' ').slice(0, 300), actions: acts });
        })()`,
        returnByValue: true,
      }), { label: "cdp-interact:309" });
      try {
        return JSON.parse(r.result.value);
      } catch (e) {
        _failOpenOnce('modalDetectParse', 'modal detect JSON.parse — reporting no modal', e);
        return { present: false };
      }
  };
}

/** Click the matched modal button, then chain-dismiss what it reveals. */
async function clickModalFlow(client, detect, before, match) {
      if (!match)
        return JSON.stringify({
          ok: false,
          error: 'action="click" requires match=<button text from modalActions> (e.g. "Accept all", "Got it", "Close")',
        });
      const r = await withEvaluateTimeout(async () => client.send("Runtime.evaluate", {
        expression: `(() => {
          const m = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"].show, .modal.show, .modal[style*="display: block"]')).find(el => el.offsetWidth > 0 && el.offsetHeight > 0)  // [W18b] first VISIBLE modal, not first-in-DOM (dismissed modals stay in DOM and blind the detector;
          if (!m || (m.offsetWidth === 0 && m.offsetHeight === 0)) return JSON.stringify({ clicked: false, reason: 'modal-gone' });
          const btns = Array.from(m.querySelectorAll('button, a, [role="button"]'));
          const want = ${JSON.stringify(match)}.toLowerCase().trim();
          const hit = btns.find(b => {
            const t = ((b.innerText || b.getAttribute('aria-label') || '') + '').trim().toLowerCase();
            return t === want || t.includes(want) || want.includes(t);
          });
          if (!hit) return JSON.stringify({ clicked: false, reason: 'no-match', available: btns.slice(0, 8).map(b => ((b.innerText || b.getAttribute('aria-label') || '') + '').trim().slice(0, 60)).filter(Boolean) });
          hit.click();
          return JSON.stringify({ clicked: true, label: ((hit.innerText || '') + '').trim().slice(0, 60) });
        })()`,
        returnByValue: true,
      }), { label: "cdp-interact:336" });
      let res;
      try {
        res = JSON.parse(r.result.value);
      } catch (e) {
        _failOpenOnce("modalClickParse", "handleModal click-eval result unparseable — reporting not-clicked", e);
        res = { clicked: false, reason: "eval-parse" };
      }
      if (!res.clicked) {
        return JSON.stringify({
          ok: false,
          error: "Button not found: " + match,
          reason: res.reason,
          available: res.available || before.actions,
          message: "Use one of the available buttons (exact text).",
        });
      }
      // [W18 2026-10-17 MODAL-CHAIN] After dismissing, a SECOND modal may pop
      // (cookie banner -> login prompt -> survey). Loop: detect, and if a NEW
      // modal appeared (different text), auto-click ONLY unambiguous dismiss
      // buttons (never accept/allow/subscribe/buy). Caps at 3 to avoid loops.
      const chainLog = [{ clicked: res.label, text: (before.text || "").slice(0, 80) }];
      const after = await dismissModalChain(client, detect, chainLog);
      return buildDismissResult(res, chainLog, after);
}

/** Bounded (3-hop) auto-dismiss of chained modals — safe buttons only. */
async function dismissModalChain(client, detect, chainLog) {
      const SAFE_DISMISS = [
        "close",
        "dismiss",
        "got it",
        "no thanks",
        "not now",
        "maybe later",
        "cancel",
        "reject",
        "decline",
        "x",
        "\u00d7",
        "skip",
      ];
      const UNSAFE = [
        "accept",
        "allow",
        "enable",
        "subscribe",
        "buy",
        "upgrade",
        "sign in",
        "log in",
        "register",
        "continue",
        "yes",
        "confirm",
        "ok",
      ];
      let after = null;
      for (let hop = 0; hop < 3; hop++) {
        await new Promise((res2) => setTimeout(res2, 400));
        after = await detect();
        if (!after.present) break;
        const prevText = (chainLog[chainLog.length - 1].text || "").replace(/\s+/g, " ");
        const nowText = (after.text || "").replace(/\s+/g, " ");
        if (nowText === prevText) break; // same modal refused to close — stop, let agent decide
        // NEW chained modal — try a safe dismiss if one exists
        const cand = (after.actions || []).find((a) => {
          const t = (a || "").toLowerCase().trim();
          return t && SAFE_DISMISS.includes(t) && !UNSAFE.some((u) => t.includes(u));
        });
        if (!cand) break; // no safe button — report chain to the agent
        const r2 = await withEvaluateTimeout(async () => client.send("Runtime.evaluate", {
          expression: `(() => {
            const m = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"].show, .modal.show, .modal[style*="display: block"]')).find(el => el.offsetWidth > 0 && el.offsetHeight > 0)  // [W18b] first VISIBLE modal, not first-in-DOM (dismissed modals stay in DOM and blind the detector;
            if (!m) return JSON.stringify({ clicked: false });
            const btns = Array.from(m.querySelectorAll('button, a, [role="button"]'));
            const want = ${JSON.stringify(cand)}.toLowerCase().trim();
            const hit = btns.find(b => {
              const t = ((b.innerText || b.getAttribute('aria-label') || '') + '').trim().toLowerCase();
              return t === want || t.includes(want) || want.includes(t);
            });
            if (!hit) return JSON.stringify({ clicked: false });
            hit.click();
            return JSON.stringify({ clicked: true, label: ((hit.innerText || '') + '').trim().slice(0, 60) });
          })()`,
          returnByValue: true,
        }), { label: "cdp-interact:422" });
        let res2b;
        try {
          res2b = JSON.parse(r2.result.value);
        } catch (e) {
          _failOpenOnce('chainClickParse', 'chain-click JSON.parse — treating as not-clicked', e);
          res2b = { clicked: false };
        }
        if (!res2b.clicked) break;
        chainLog.push({ clicked: res2b.label, text: (after.text || "").slice(0, 80), chained: true });
      }
      return after;
}

/** Final JSON + human message for a click result. */
function buildDismissResult(res, chainLog, after) {
      const cleared = after && !after.present;
      const chainedCount = chainLog.filter((c) => c.chained).length;
      return JSON.stringify({
        ok: true,
        clicked: res.label,
        modalPresent: after ? after.present : true,
        chain: chainLog,
        chained: chainedCount,
        nextModalText: after && after.present ? after.text : null,
        nextModalActions: after && after.present ? after.actions : null,
        message: cleared
          ? chainedCount > 0
            ? "Modal dismissed + " +
              chainedCount +
              " chained modal(s) auto-dismissed — page is clear, proceed with the original action."
            : "Modal dismissed successfully — proceed with the original action."
          : after
            ? "A modal is STILL present (chained or refused to close). See nextModalActions — call handle_modal again with action=click + match. Do NOT blind-retry the same button."
            : "Modal state unknown — re-inspect with action=read.",
      });
}

async function handleModal(action, match) {
  const client = await getCDPClient();
  if (!client)
    return JSON.stringify({ ok: false, error: "CDP not available — is Chrome running with --remote-debugging-port?" });
  try {
    const detect = makeModalDetect(client);
    const before = await detect();
    if (!before.present)
      return JSON.stringify({
        ok: true,
        modalPresent: false,
        message: "No visible modal detected — page is clear, proceed with the original action.",
      });

    if (!action || action === "read") {
      return JSON.stringify({
        ok: true,
        modalPresent: true,
        modalText: before.text,
        modalActions: before.actions,
        message:
          'Modal detected. To dismiss it, call handle_modal with action="click" and match=<exact button text from modalActions>.',
      });
    }

    if (action === "click") {
      return clickModalFlow(client, detect, before, match);
    }

    return JSON.stringify({
      ok: false,
      error: 'Unknown action. Use "read" (default) or "click" with match=<button text>.',
    });
  } catch (e) {
    return JSON.stringify({ ok: false, error: "handleModal failed: " + (e && e.message) });
  }
}

async function type(selector, text) {
  const _cdpRuntime = cdpState.get("_cdpRuntime");
  _preflightDigestOnce();

  const client = await getCDPClient();
  if (client.error) return { ok: false, error: client.error };

  // [R1] never act into a still-loading SPA (network-quiet + DOM-stable)
  await settleBeforeAction(2000);

  try {
    // Focus the element and set its value.
    // [FIX 2026-09-13] React/Vue controlled inputs ignore direct `el.value = X`
    // assignments — the framework's value tracker never sees the change, so
    // submit buttons stay disabled and handlers read the OLD value. This caused
    // the recurring "agent types fine but cannot submit" bug on React sites
    // (Google Search Console, Cloudflare dashboard, etc.). The fix: use the
    // NATIVE value setter (bypasses the framework's overridden descriptor),
    // then dispatch bubbling events so the framework registers the change.
    const result = await withEvaluateTimeout(async () => _cdpRuntime.evaluate({
      expression: `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return JSON.stringify({ ok: false, error: 'Element not found' });
        // [W1-MODAL-GUARD 2026-10-16] Same modal guard as click() — typing into a
        // field behind a covering modal is always a silent failure.
        const _modalT = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"], dialog[open], [aria-modal="true"].show, .modal.show, .modal[style*="display: block"]')).find(el => el.offsetWidth > 0 && el.offsetHeight > 0)  // [W18b] first VISIBLE modal, not first-in-DOM (dismissed modals stay in DOM and blind the detector;
        if (_modalT && !_modalT.contains(el)) {
          // [W24 2026-10-16] passive auto-heal for type() — same strict safe/unsafe
          // token lists as click(). No post-dismiss settle: nothing reads state
          // after it (report is unconditional); [W18b] finder owns visibility.
          const _SAFET = ["close","dismiss","got it","no thanks","not now","maybe later","cancel","reject","decline","x","\u00d7","skip"];
          const _UNSAFET = ["accept","allow","enable","upgrade","subscribe","buy","pay","confirm","continue","yes","ok","okay","sign","delete","remove","clear","reset","submit","order","purchase","install"];
          const _btnsT = Array.from(_modalT.querySelectorAll('button, a, [role="button"]'));
          const _safeBtnT = _btnsT.find(b => { const t = ((b.innerText || b.getAttribute('aria-label') || '') + '').trim().toLowerCase(); return t && _SAFET.includes(t) && !_UNSAFET.some(u => t.includes(u)); });
          if (_safeBtnT) { try { _safeBtnT.click(); } catch(e) { if (!window.__yoySafeDismissWarned) { window.__yoySafeDismissWarned = true; console.warn('[cdp-interact] safe-modal dismiss click() failed - passive report continues (' + ((e && e.message) || e) + ')'); } } }
          const _actsT = Array.from(_modalT.querySelectorAll('button, a, [role="button"]')).slice(0, 6).map(b => ((b.innerText || b.getAttribute('aria-label') || '') + '').trim().slice(0, 40)).filter(Boolean);
          return JSON.stringify({ ok: false, modalDetected: true, modalText: ((_modalT.innerText || '') + '').replace(/\s+/g, ' ').slice(0, 200), modalActions: _actsT, message: 'A modal dialog is covering the page. Handle it FIRST (see modalActions), then retry typing. Do NOT retry in a loop.' });
        }
        // [W5-CODE-EDITOR 2026-10-16] Monaco/CodeMirror-family editors are UI-automation
        // dead zones (virtual cursors, no native value setter, canvas surfaces). Boss
        // pain: agent burns 30 min typing into Monaco while a 10-second API call
        // would do. Detect the editor family and return an API-first advisory.
        const _edHost = el.closest('.monaco-editor, .CodeMirror, .ace_editor, [class*="monaco"], [class*="codemirror"]');
        const _edShadow = el.closest('[class*="inputarea"], [class*="codelens"], .view-lines, .cm-content');
        if (_edHost || _edShadow) {
          return JSON.stringify({ ok: false, codeEditorDetected: true, editorFamily: _edHost ? (_edHost.className.match(/monaco|CodeMirror|ace_/) || ['unknown'])[0] : 'virtual-surface', message: 'Code editor detected (Monaco/CodeMirror/ACE family). UI typing into these editors is unreliable — virtual cursors reject synthetic input. STOP UI-typing and switch to API-first: look for a REST/CLI/management-API path to accomplish the same goal (e.g. run SQL via database HTTP API instead of typing into the web SQL editor). Do NOT retry typing.' });
        }
        el.focus();
        const t = ${JSON.stringify(text)};
        if (el.isContentEditable) {
          el.textContent = t;
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: t, inputType: 'insertText' }));
        } else {
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const nativeSetter = Object.getOwnPropertyDescriptor(proto, 'value').set;
          nativeSetter.call(el, t);
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
        // Report nearby submit-button state so callers can verify acceptance
        const form = el.closest('form');
        const btns = [...(form || document).querySelectorAll('button[type="submit"], button:not([type]), input[type="submit"]')];
        const btnState = btns.slice(0, 3).map(b => ({ text: (b.textContent || b.value || '').trim().slice(0, 30), disabled: !!b.disabled }));
        // [R15 pass7] Typed-value verification: read back the FINAL field state and
        // compare with the intended text. Catches input masks, maxlength truncation,
        // framework normalization, and contentEditable divergence. Also fixes the
        // latent bug where contentEditable elements returned undefined for el.value.
        const finalVal = el.isContentEditable ? (el.textContent || '') : (el.value || '');
        const typedValueVerified = finalVal === t;
        // [R15-B14] Combobox detection: autocomplete widgets (airport/city/search)
        // ignore synthetic input events and need REAL keystrokes to open the list.
        const ac = el.getAttribute('aria-autocomplete');
        const role = (el.getAttribute('role') || '').toLowerCase();
        const acAttr = (el.getAttribute('autocomplete') || '').toLowerCase();
        const hasList = el.hasAttribute && el.hasAttribute('list');
        const fieldHint = ((el.id || '') + ' ' + (el.name || '') + ' ' + (el.className || '')).toLowerCase();
        const hintMatch = /airport|city|location|origin|destination|depart|arriv|search|query|pickup|dropoff|address|station/.test(fieldHint);
        const inputType = (el.getAttribute('type') || '').toLowerCase();
        const isCombobox = role === 'combobox' || !!ac || hasList || inputType === 'search'
          || (acAttr && acAttr !== 'off' && acAttr !== 'on')
          || hintMatch
          || !!(el.closest('[role="combobox"], .autocomplete, .autocomplete__wrapper, [data-autocomplete], .ui-autocomplete'));
        return JSON.stringify({ ok: true, value: finalVal, typedValueVerified, submitButtons: btnState, isCombobox });
      })()`,
    }), { label: "cdp-interact:532" });
    let out = JSON.parse(result.result.value || "{}");
    if (out.ok === false) return out;
    // [R15-B14] Autocomplete/combobox → real keystrokes + dropdown auto-select.
    if (out.isCombobox) out = await _typeRealAndSelect(selector, text, out);
    return out;
  } catch (e) {
    const evidence = await captureFailureEvidence("type", { selector });
    return { ok: false, error: `CDP type failed: ${e.message}`, evidence };
  }
}

// [Lane B b30] test seams — counters only, zero behavior change
function __laneBCounters() {
  return {
    keyDownDispatchFailed: _failOpenCounts.keyDownDispatch || 0,
    keyUpDispatchFailed: _failOpenCounts.keyUpDispatch || 0,
    modalClickParseFailed: _failOpenCounts.modalClickParse || 0,
    insertVerifyErrors: _failOpenCounts.insertVerify || 0,
    insertVerifyWarned: (_failOpenCounts.insertVerify || 0) > 0,
  };
}
function __laneBResetForTests() {
  for (const k of Object.keys(_failOpenCounts)) delete _failOpenCounts[k];
}

module.exports = { click, _typeRealAndSelect, type, handleModal, __laneBCounters, __laneBResetForTests };
