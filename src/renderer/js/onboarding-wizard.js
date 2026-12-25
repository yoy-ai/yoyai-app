/**
 * Onboarding Wizard v3 (2026-11-12) — migrated from approved draft
 * (onboarding-new-layout-draft-v3-english-default.html, Boss-approved 2026-11-10)
 *
 * 5-step wizard: Language → Provider → Key tutorial → Enter+Test key → Done.
 * Replaces the legacy 3-step ob-step-1/2/3 modal UI (connect-onboarding.js family).
 *
 * Integration contract (wired to existing app plumbing — NO new IPC):
 *  - window.YOY.loadApiKeys / saveApiKeys  (same as legacy obConnectKey)
 *  - window.YOY.apiHealthCheckNow          (same real-ping as api-keys-health.js testApiKey)
 *  - applyI18n(lang)                        (i18n-apply.js — set app language, English default)
 *  - window.YOY.openExternal               (safe external link open)
 *  - localStorage "YOY-onboarding-dismissed" (existing dismissal flag, reused as-is)
 *
 * English-default rule: ALL wizard strings are English by design (Boss directive
 * 2026-11-10: default must be English first). Language picked in Step 1 only
 * changes the APP language — the wizard itself stays English. No data-i18n keys
 * on wizard markup (deliberate: avoids half-translated state mid-flow).
 *
 * Provider data mirrors OB_PROVIDERS ids (google/openai/x-ai/deepseek/anthropic/qwen)
 * used by connect-tab.js (order hook) + connect-details.js (local copy). The wizard-v2
 * ob- consumers are GONE (r46b renderObProviderGrid #4340; r46e ob-trio #4360) — the
 * v3 wizard owns the flow; nothing legacy consumes this mirror shape.
 */
"use strict";

/* ═══════════ Wizard state — SINGLE OWNER (P2) ═══════════
   ONE object owns every wizard field. The legacy _obw* names are accessors onto it,
   so each value has exactly one home. Defaults, reset points and call sites are unchanged.
   WHY: 13 fix commits in 30 days all hit this file — each fix added another loose
   global instead of narrowing the state space. */
var _obwState = {
  step: 1, // current step 1..5
  lang: "en", // selected language (English default)
  langPicked: false, // true once a chip is clicked in this wizard — a pick outranks the running language
  langPickedAt: null, // the language the app was running when that chip was clicked
  prov: null, // selected provider id
  testing: false, // key-test in flight
  /* Did a real test request actually pass for the key currently in the box?
     WHY (2026-11-19): step 5 used to say "Your AI is ready — start using it right now" and "<provider> is now
     powering YOY!" unconditionally — including for a user who never tested, tested and failed, or skipped with no key
     at all. That is a claim presented as fact that nobody measured: the user sends one message, it fails, and they were
     just told it was ready. Reset to false on every key edit and every wizard open. */
  verified: false,
  provRegPolls: 0, // [2026-12-07] how long Step 4 has been waiting for the registry provider list
  compRows: [], // component rows shown in the component step
};
function obwStateGet() {
  return _obwState;
}
function obwStatePatch(patch) {
  if (!patch || typeof patch !== "object") return _obwState;
  Object.keys(patch).forEach(function (k) {
    if (Object.prototype.hasOwnProperty.call(_obwState, k)) _obwState[k] = patch[k];
  });
  return _obwState;
}
/* [P2 Phase 3, 2026-12-23] The nine legacy window._obw* accessors are GONE.
   They were an accessor layer onto _obwState that no code path had read since the Phase 1/2
   refactor — verified by repo-wide grep (only the declarations themselves matched). Two sets of
   names mirroring one state object is exactly the duplication P2 set out to end. */

/* ═══════════ Provider tutorial data (from approved draft — verbatim) ═══════════ */
var OBW_PROV = {
  google: {
    e: "🔵",
    n: "Google Gemini",
    tag: "★ Recommended",
    tagCls: "obw-tag-rec",
    note: "Most generous free tier · Vision · Image generation included. Best first choice for beginners.",
    url: "https://aistudio.google.com/apikey",
    hint: "💡 Your key will start with: AIza...",
    ben: "✨ The same key also unlocks: Image generation (Imagen), vision analysis, long documents — no separate signup needed.",
    steps: [
      "Go to aistudio.google.com and sign in with your Google account",
      'Click "Get API Key → Create API Key"',
      "Copy the key and paste it back here below",
    ],
    ph: "Paste your key here… (AIza…)",
  },
  openai: {
    e: "🟢",
    n: "OpenAI",
    tag: "Most Popular",
    tagCls: "obw-tag-pop",
    note: "Start with an affordable model (GPT-5 Mini) — just cents a day. Same key unlocks DALL·E + Whisper.",
    url: "https://platform.openai.com/api-keys",
    hint: "💡 Your key will start with: sk-...",
    ben: "✨ Tip: start with GPT-5 Mini — just cents a day. The same key unlocks DALL·E image generation + Whisper voice.",
    steps: [
      "Go to platform.openai.com and sign up",
      'Click "API Keys → Create new secret key"',
      "Copy the key and paste it back here below",
    ],
    ph: "Paste your key here… (sk-…)",
  },
  "x-ai": {
    e: "𝕏",
    n: "xAI Grok",
    tag: "$25 Free Credits",
    tagCls: "obw-tag-free",
    note: "$25 monthly credit on signup · Grok has vision · Start at zero cost.",
    url: "https://console.x.ai",
    hint: "💡 Your key will start with: xai-...",
    ben: "✨ Your $25 monthly credit is applied automatically — vision analysis included, zero cost to start.",
    steps: [
      "Go to console.x.ai and sign up",
      "Your $25 free credit is applied automatically each month",
      'Click "API Keys" → generate a key → copy it below',
    ],
    ph: "Paste your key here… (xai-…)",
  },
  deepseek: {
    e: "💎",
    n: "DeepSeek",
    tag: "Best Value",
    tagCls: "obw-tag-val",
    note: "$0.28 per million tokens — 1/40th the price of GPT-5. 1M ultra-long context.",
    url: "https://platform.deepseek.com",
    hint: "💡 Your key will start with: sk-...",
    ben: "✨ 1/40th the price of GPT-5 with a 1M-token context window — the best value per dollar on this list.",
    steps: [
      "Go to platform.deepseek.com and sign up",
      "Top up a small amount (from $2) — trial credits may apply",
      'Click "API Keys" → create → copy it below',
    ],
    ph: "Paste your key here… (sk-…)",
  },
  anthropic: {
    e: "🔶",
    n: "Anthropic Claude",
    tag: "Premium — Priciest",
    tagCls: "obw-tag-prem",
    note: "The most expensive, top-tier quality — honestly labeled. Not recommended for beginners.",
    url: "https://console.anthropic.com",
    hint: "💡 Your key will start with: sk-ant-...",
    ben: "✨ Claude models — top-tier quality at premium pricing. Heads-up: no free tier, billing required from day one.",
    steps: [
      "Go to console.anthropic.com and sign up",
      "Add a payment method — Claude has no free tier",
      'Click "API Keys" → create → copy it below',
    ],
    ph: "Paste your key here… (sk-ant-…)",
  },
  qwen: {
    e: "🌏",
    n: "Qwen",
    tag: "Free Quota",
    tagCls: "obw-tag-val",
    note: "Generous free quota · Popular across Asia · Strong Asian-language performance.",
    url: "https://bailian.console.alibabacloud.com/",
    hint: "💡 Your key will start with: sk-...",
    ben: "✨ Generous free quota, granted automatically — the strongest Asian-language performance on this list.",
    steps: [
      "Go to bailian.console.alibabacloud.com (Alibaba Model Studio) and sign up",
      "Enable the DashScope API — free quota is granted automatically",
      'Click "API-KEY" → create → copy it below',
    ],
    ph: "Paste your key here… (sk-…)",
  },
};

/* Provider order — mirrors OB_PROVIDERS order; China-region reorder hook kept
   for parity with connect-tab.js legacy behavior. */
var OBW_ORDER = ["google", "openai", "x-ai", "deepseek", "anthropic", "qwen"];

/* [2026-11-21 10:58 row 121] One owner for the question "did the key test actually pass?".
   The wizard used to answer it with `res.ok === true || res.healthy === true || res.keyId || res.model` — the last two
   operands are identity metadata present on a FAILED probe too, which is exactly how a garbage key earned
   "✅ Key works!". A verdict is a boolean; metadata is not a verdict. Anything that is not an explicit true is
   reported as unverified, so the user is told the truth and can still save the key. */
function obwKeyVerdict(res) {
  if (!res || typeof res !== "object") return false;
  return res.ok === true || res.healthy === true;
}

/* ═══════════ Progress across restarts ═══════════ */
/* WHY (2026-12-11, A6 reliability/restart-during-onboarding): the wizard kept its whole state in
 * closure variables. A restart part-way through (reboot, crash relaunch, update, or the user just
 * quitting before entering a key) re-opened the wizard at step 1 with no provider, so the user
 * re-did every choice they had already made. Measured: obwGo(4) then a fresh boot landed on step 1,
 * and obwPickProv("openai") then a fresh boot read back null.
 * WHAT: the step and the picked provider are persisted whenever they change, and restored when the
 * wizard re-opens. Fail-soft per doctrine — storage can be unavailable (private mode, quota) or
 * hold a corrupt payload, and neither may ever stop the wizard from opening.
 * Step 1 is the starting state, so it is NOT progress: only step 2+ counts as "the user began". */
var _OBW_PROGRESS_KEY = "YOY-onboarding-progress.v1";
function _obwProgressClear() {
  try {
    localStorage.removeItem(_OBW_PROGRESS_KEY);
  } catch (e) {
    console.warn(
      "[OBW] progress clear skipped:",
      e && (e.name || e.message),
    ); /* storage unavailable — nothing to clear */
  }
}
function obwSaveProgress() {
  try {
    /* never persist the key field or anything typed into it — only where the user is */
    localStorage.setItem(_OBW_PROGRESS_KEY, JSON.stringify({ step: _obwState.step, prov: _obwState.prov }));
  } catch (e) {
    console.warn("[OBW] progress save skipped — a restart will not resume this step:", e && (e.name || e.message));
  }
}
/** Returns { step, prov } saved earlier, or null when there is nothing worth resuming. */
function obwLoadProgress() {
  try {
    var raw = localStorage.getItem(_OBW_PROGRESS_KEY);
    if (!raw) return null;
    var m = JSON.parse(raw);
    var stepRaw = m && Number(m.step);
    var step = stepRaw >= 2 && stepRaw <= 6 ? Math.floor(stepRaw) : 1;
    var prov = m && typeof m.prov === "string" && m.prov ? m.prov : null;
    /* Progress means EITHER the user got past step 1 OR picked a provider while still on it.
     * WHY: the Step 2 chips and the "I already have a key" shortcut can set the provider before
     * any step advance is recorded; dropping that made the user pick the provider again. */
    if (step === 1 && !prov) return null;
    return { step: step, prov: prov };
  } catch (e) {
    return null; /* corrupt payload = treat as no progress, never throw at boot */
  }
}

/* ═══════════ Step navigation ═══════════ */
/* Step order (1-based): 1 language · 2 provider · 3 get-key · 4 paste-key · 5 OPTIONAL COMPONENTS
 * (first-install consent, Boss 2026-11-30) · 6 done. The consent card carries a stable id
 * (obw-comp-step) so pins survive; obwGo steps over it like any numbered step. */
var _OBW_STEP_IDS = ["obw-s1", "obw-s2", "obw-s3", "obw-s4", "obw-comp-step", "obw-s5"];
/* ═══════════ Step state machine — the ONE declaration of which moves are legal (P2 Phase 3) ═══════════
 * WHY: obwGo(n) accepted any 1..6 from any step, so a stray call could paint a step the user had not
 * earned (the tutorial with no provider chosen, or the "done" screen without a key ever saved).
 * The edges below are exactly the moves the product makes: 1→2 language picked · 2→1 back ·
 * 2→3 next · 2→4 "I already have a key" · 3→2 back · 3→4 got my key · 4→3 back to tutorial ·
 * 4→5 save & finish · 5→6 components done. 1→3 and 1→4 stay because step 1 is also the state every
 * boot/restore starts from and the shipped callers jump from there; 5/6 (the finished screens) are
 * reachable only through finish. A restore of a persisted position passes { restore: true }. */
var OBW_TRANSITIONS = { 1: [2, 3, 4], 2: [1, 3, 4], 3: [2, 4], 4: [2, 3, 5], 5: [6], 6: [] };
function obwTransitionAllowed(from, to) {
  if (from === to) return true; // repaint, not a move
  var edges = OBW_TRANSITIONS[from] || [];
  return edges.indexOf(to) !== -1;
}
function obwGo(n, opts) {
  if (n < 1) n = 1;
  if (n > 6) n = 6;
  var from = _obwState.step;
  if (!(opts && opts.restore) && !obwTransitionAllowed(from, n)) {
    console.warn("[OBW] refused step transition " + from + " → " + n + " (not in OBW_TRANSITIONS)");
    return;
  }
  /* Step 3 renders the tutorial OF a provider — entering it with none picked is a half-built screen. */
  if (n === 3 && !_obwState.prov) {
    console.warn("[OBW] refused step 3 — no provider chosen yet");
    return;
  }
  _obwState.step = n;
  /* Steps 2..4 are the only in-progress steps. 5 and 6 are the finished screens: obwFinish clears the
   * progress and THEN calls obwGo(5), so persisting there re-created a stale record after finish. */
  if (n >= 2 && n <= 4) obwSaveProgress();
  for (var i = 1; i <= 6; i++) {
    var el = document.getElementById(_OBW_STEP_IDS[i - 1]);
    if (el) el.classList.toggle("active", i === n);
  }
  var fill = document.getElementById("obw-pfill");
  var txt = document.getElementById("obw-ptext");
  if (fill) fill.style.width = (n / 6) * 100 + "%";
  if (txt) txt.textContent = "Step " + n + " of 6";
  // Step 3 renders tutorial from selected provider
  if (n === 3 && _obwState.prov) obwRenderTutorial();
  // Step 5: entering the components step only READS the registry (list) — never installs.
  if (n === 5 && typeof obwCompEnter === "function") obwCompEnter();
  // Step 4: always sync the provider picker, including the path where the user jumped here
  // directly via "I already have a key" and no provider has been chosen yet.
  if (n === 4) {
    if (_obwState.prov) {
      var p = OBW_PROV[_obwState.prov];
      var inp = document.getElementById("obw-keyin");
      if (inp && p) inp.placeholder = p.ph;
    }
    if (typeof obwSyncProvSelect === "function") obwSyncProvSelect();
  }
}

/* ═══════════ Step 5: optional components (first-install consent — Boss 2026-11-30) ═══════════
 * Reuses the SAME component-manager IPC as Settings → Capabilities → Components (window.YOY.components —
 * preload src/preload-parts/ipc-events.js:278-286; manager src/runtime/components/component-manager.js).
 * Contract: entry only LISTS (nothing downloads before the explicit click); Install calls the
 * manager once per checked row; a failed row is marked and never blocks finishing; after the
 * loop the rows are re-rendered from a fresh components.list read-back so DOM == IPC truth. */

function obwCompBridge() {
  return (window.YOY && window.YOY.components) || null;
}

async function obwCompEnter() {
  var host = document.getElementById("obw-comp-rows");
  var bridge = obwCompBridge();
  if (!bridge) {
    if (host)
      host.textContent =
        "Component installs are unavailable in this build — add them later in Settings → Capabilities → Components.";
    return;
  }
  try {
    var res = await bridge.list(); // READ-ONLY: registry + installed state, never an install
    obwCompRenderRows(res, false);
  } catch (e) {
    // [2026-11-30] This catch shows the user a sentence but used to swallow the
    // reason entirely — audit-silent-catch counted it as a new silent site
    // (204 -> 205) and w1110-a38 went red. Log with context: a failed list read
    // is the difference between "no optional components" and "we could not ask".
    console.warn("[onboarding] component list read failed:", (e && (e.message || e)) || "unknown");
    if (host)
      host.textContent = "Could not read the component list — you can retry from Settings → Capabilities → Components.";
  }
  obwCompSubscribeProgress();
}

function obwCompRenderRows(res, keepChecks) {
  var host = document.getElementById("obw-comp-rows");
  if (!host) return;
  var comps = (res && res.components) || [];
  var prev = {};
  if (keepChecks) {
    document.querySelectorAll("#obw-comp-rows .obw-comp-check").forEach(function (b) {
      prev[b.getAttribute("data-id")] = b.checked;
    });
  }
  var html = "";
  comps.forEach(function (c) {
    /* checked by default = the recommendation; one uncheck opt-out per row */
    var checked = keepChecks ? prev[c.id] !== false : true;
    var size = c.sizeLabel || (c.sizeBytes ? Math.round(c.sizeBytes / 1048576) + " MB" : "size shown at download");
    html +=
      '<div class="obw-comp-row" data-id="' +
      c.id +
      '" style="display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-top:1px solid rgba(0,0,0,.08)">' +
      '<input type="checkbox" class="obw-comp-check" data-id="' +
      c.id +
      '"' +
      (checked ? " checked" : "") +
      ' onchange="obwCompSyncSelAll()">' +
      '<div style="flex:1">' +
      '<div style="font-weight:600">' +
      (c.name || c.id) +
      "</div>" +
      '<div style="opacity:.75;font-size:.92em">' +
      (c.why || c.description || "") +
      "</div>" +
      '<div style="opacity:.6;font-size:.85em">Publisher: ' +
      (c.publisher || "—") +
      " · Licence: " +
      (c.license || "—") +
      " · " +
      size +
      "</div>" +
      "</div>" +
      '<div class="obw-comp-status" style="font-size:.85em;opacity:.85;white-space:nowrap">' +
      (c.status === "installed" ? "✅ Installed" : "Not installed") +
      "</div>" +
      "</div>";
  });
  host.innerHTML = html || "No optional components available.";
  _obwState.compRows = comps;
  obwCompSyncSelAll();
}

/* [2026-12-21] Boss UX report: the step had 5 checkboxes with no way to opt out
 * in one click and no number telling the user how many rows would install.
 * One owner for 'how many are ticked', used by the count label, the label on
 * the toggle button and the Install button text. */
function obwCompSyncSelAll() {
  var boxes = document.querySelectorAll("#obw-comp-rows .obw-comp-check");
  var total = boxes.length;
  var n = 0;
  boxes.forEach(function (b) {
    if (b.checked) n++;
  });
  var cnt = document.getElementById("obw-comp-count");
  if (cnt) cnt.textContent = total ? n + " of " + total + " selected" : "";
  var btn = document.getElementById("obw-comp-toggleall");
  if (btn) {
    btn.textContent = total && n === total ? "Uncheck all" : "Check all";
    btn.disabled = !total;
  }
  var inst = document.getElementById("obw-comp-install");
  if (inst) {
    /* the button text must never claim an in-flight install finished */
    inst.textContent = n ? "⬇ Install selected (" + n + ")" : "Finish without installing";
  }
}

/* One click: all checked -> uncheck everything; anything unchecked -> check all. */
function obwCompToggleAll() {
  var boxes = document.querySelectorAll("#obw-comp-rows .obw-comp-check");
  var total = boxes.length;
  if (!total) return;
  var n = 0;
  boxes.forEach(function (b) {
    if (b.checked) n++;
  });
  var makeChecked = n !== total;
  boxes.forEach(function (b) {
    b.checked = makeChecked;
  });
  obwCompSyncSelAll();
}

function obwCompRowState(id, state, reason) {
  var row = document.querySelector('#obw-comp-rows .obw-comp-row[data-id="' + id + '"]');
  if (!row) return;
  var st = row.querySelector(".obw-comp-status");
  if (!st) return;
  if (state === "installing") st.textContent = "⏳ Installing…";
  else if (state === "installed") st.textContent = "✅ Installed";
  else if (state === "failed") st.textContent = "❌ Failed — " + reason;
}

function obwCompSubscribeProgress() {
  /* components.installProgress events → per-row pct (cosmetic; the post-loop
   * components.list read-back is the authoritative status) */
  var bridge = obwCompBridge();
  if (!bridge || !bridge.onInstallProgress) return;
  try {
    bridge.onInstallProgress(function (p) {
      if (!p || !p.id) return;
      var pct = typeof p.pct === "number" ? p.pct : typeof p.percent === "number" ? p.percent : null;
      var row = document.querySelector('#obw-comp-rows .obw-comp-row[data-id="' + p.id + '"]');
      if (!row) return;
      var st = row.querySelector(".obw-comp-status");
      if (!st) return;
      st.textContent = pct !== null ? "⏳ " + Math.round(pct) + "%" : "⏳ " + (p.phase || "Downloading…");
    });
  } catch (e) {
    console.warn("[OBW] install-progress subscription failed — progress display off:", e && (e.message || e));
  }
}

/* [2026-12-21] BACKGROUND INSTALL — Boss UX report: this used to await every
 * download one after another and only THEN advance to the done step, so the
 * user sat on a progress bar for the whole queue (5 sequential downloads).
 * Now each checked row is fired at the component manager and the wizard
 * advances immediately: the manager lives in the main process and keeps
 * downloading precisely as it does from Settings -> Capabilities, whose own
 * copy already promises "you can leave this page, it keeps going".
 * Per-row outcome is still painted if the user scrolls back, and a failure
 * never blocks finishing (same contract as before). */
async function obwCompInstall() {
  var bridge = obwCompBridge();
  if (!bridge) {
    obwCompFinish();
    return;
  }
  /* ONLY checked rows install — unchecking everything means zero install calls */
  var selected = [];
  document.querySelectorAll("#obw-comp-rows .obw-comp-check").forEach(function (b) {
    if (b.checked) selected.push(b.getAttribute("data-id"));
  });
  if (selected.length === 0) {
    obwCompFinish();
    return;
  }
  selected.forEach(function (id) {
    obwCompRowState(id, "installing", "");
    Promise.resolve()
      .then(function () {
        return bridge.install(id); /* one manager call per selected id — NOT awaited here */
      })
      .then(function (res) {
        if (res && res.ok === false) {
          var why = (res && (res.userMessage || res.error)) || "download failed";
          obwCompRowState(id, "failed", why);
          console.warn("[OBW] background install failed:", id, why);
        } else {
          obwCompRowState(id, "installed", "");
        }
      })
      .catch(function (e) {
        var reason = (e && (e.userMessage || e.message)) || "download failed";
        obwCompRowState(id, "failed", reason);
        console.warn("[OBW] background install failed:", id, reason);
      });
  });
  /* advance now — the installs keep running in the main process */
  obwCompFinish();
}

function obwCompSkip() {
  /* One click, no dependence on any download state — the wizard finishes immediately. */
  obwCompFinish();
}

function obwCompFinish() {
  obwGo(6); // done step — reachable regardless of install outcomes
}

/* ═══════════ Step 1: language ═══════════ */
/* WHY (2026-12-11, A1 first-run:lang-modal-reopens-ROOTCAUSE): the markup ships with the
 * English chip already marked `sel` and this module ships with `_obwState.lang = "en"`, and
 * nothing re-derived either one when the wizard opened. A user who picked zh-HK, applied it
 * and quit before entering a key relaunches into a zh-HK app whose re-opened wizard showed
 * English as the chosen language — and one press of Next wrote English back as a deliberate
 * pick. Measured on main 32857c9c1 with the real wizard in jsdom (two boots):
 * selected chip ["en"], setUiLanguage("en", {userPicked:true}) called.
 * WHAT: the selection now follows the language the app is running in, every time the
 * wizard opens. The user's explicit pick in this wizard still wins over that — for as long
 * as the app keeps running the language it ran when the chip was clicked. */
function obwRunningLanguage() {
  try {
    var running = typeof window.getUiLanguage === "function" ? window.getUiLanguage() : null;
    return typeof running === "string" && running ? running : null;
  } catch (e) {
    // Not silent on purpose (W50): say why the selection is not following the app.
    console.warn("[onboarding] running language could not be read — keeping the previous selection:", e && e.message);
    return null;
  }
}
function obwSyncLangSelection() {
  /* 1. A language the user picked in THIS wizard is the truth for as long as the app keeps
   *    running the language it ran at the click (the app settling on something else must
   *    not pull the click away). Once the app has moved to another language after the click,
   *    that is the user's newer choice — made e.g. in Settings after leaving the wizard —
   *    and this step must show it, not offer to write the old click back over it.
   *    Measured before this rule: pick zh-HK, leave, switch to ja in Settings, re-open —
   *    Step 1 still showed zh-HK. */
  var running = obwRunningLanguage();
  if (_obwState.langPicked && running && running !== _obwState.langPickedAt) {
    _obwState.langPicked = false;
    _obwState.langPickedAt = null;
  }
  var lang = _obwState.langPicked ? _obwState.lang : null;
  /* 2. Otherwise take the language the app is running in — never the module default. */
  if (!lang) lang = running;
  if (!lang) lang = _obwState.lang;
  _obwState.lang = lang;
  /* 3. Paint the chips to match. A running language with no chip selects none of them:
   *    it must not leave English (or any other chip) marked as the user's choice. */
  var matched = false;
  var chips = document.querySelectorAll("#onboarding-modal .obw-lang-chip");
  chips.forEach(function (c) {
    var isLang = false;
    var m = /obwPickLang\(this,\s*['"]([^'"]+)['"]\s*\)/.exec(c.getAttribute("onclick") || "");
    if (m && m[1] === lang) {
      isLang = true;
      matched = true;
    }
    c.classList.toggle("sel", isLang);
  });
  return matched;
}
function obwPickLang(chip, lang) {
  _obwState.lang = lang;
  _obwState.langPicked = true; // an explicit in-wizard pick — obwSyncLangSelection must not override it
  _obwState.langPickedAt = obwRunningLanguage(); // it stays valid while the app keeps running this
  var chips = document.querySelectorAll("#onboarding-modal .obw-lang-chip");
  chips.forEach(function (c) {
    c.classList.remove("sel");
  });
  if (chip) chip.classList.add("sel");
}
function obwApplyLangAndNext() {
  // [2026-12-05 w1205] PERSIST, don't just paint. applyI18n() alone repaints the DOM
  // but writes nothing — a restart landed back on English, and (pre-w1205) the legacy
  // lang-picker modal then re-asked: the "language selection twice" field report.
  // setUiLanguage() persists localStorage + config langPicked AND applies, so the
  // Step 1 pick survives restarts. English is persisted too — an explicit pick is a
  // pick.
  // [2026-12-11 A1] Only a language the user can actually point at on this step is a
  // pick. The old fallback called applyI18n(), which is private to the i18n-apply.js
  // IIFE (exported as window.__i18nApply) — that branch never ran. It now paints
  // through the real export, and only when the selection maps to a chip.
  var chipLang = null;
  try {
    var chips = document.querySelectorAll("#onboarding-modal .obw-lang-chip.sel");
    if (chips.length === 1) {
      var m = /obwPickLang\(this,\s*['"]([^'"]+)['"]\s*\)/.exec(chips[0].getAttribute("onclick") || "");
      if (m) chipLang = m[1];
    }
  } catch (e) {
    chipLang = null;
    // Not silent on purpose (W50): a swallowed read here would quietly skip the language pick.
    console.warn(
      "[onboarding] selected language chip could not be read — no language recorded on this step:",
      e && e.message,
    );
  }
  try {
    if (_obwState.lang && chipLang && typeof window.setUiLanguage === "function") {
      window.setUiLanguage(_obwState.lang, { toast: false, userPicked: true });
    } else if (_obwState.lang !== "en" && chipLang && typeof window.__i18nApply === "function") {
      window.__i18nApply(_obwState.lang);
    }
  } catch (e) {
    /* language apply is best-effort; wizard continues */
  }
  obwGo(2);
}

/* ═══════════ Step 2: provider ═══════════ */
function obwPickProv(card, id) {
  _obwState.prov = id;
  obwSaveProgress();
  var cards = document.querySelectorAll("#onboarding-modal .obw-prov-card");
  cards.forEach(function (c) {
    c.classList.remove("sel");
  });
  if (card) card.classList.add("sel");
  var next = document.getElementById("obw-prov-next");
  if (next) next.disabled = false;
}

/* ═══════════ Step 3: tutorial render ═══════════ */
function obwRenderTutorial() {
  var p = OBW_PROV[_obwState.prov];
  /* [2026-11-23 w1123] Generic fallback: registry providers beyond the curated six have no
     OBW_PROV card, so Step 3 used to render blank. Never blank — say so and keep going. */
  if (!p) {
    var rid = _obwState.prov || "this provider";
    var set0 = function (id, text) {
      var el = document.getElementById(id);
      if (el) el.textContent = text;
    };
    set0("obw-tut-title", 'Get your "' + rid + '" key in 3 steps — generic guide');
    set0("obw-tut-emoji", "🔑");
    set0("obw-tut-pname", rid);
    set0("obw-tut-hint", "💡 Create the key on the provider's own console, then paste it below.");
    set0(
      "obw-tut-benefit",
      "✨ This provider comes from your API tab registry — sign up on the provider's site to get a key.",
    );
    var stepsEl = document.getElementById("obw-tut-steps");
    if (stepsEl)
      stepsEl.innerHTML =
        '<div class="obw-tut-step"><div class="obw-tut-num">1</div>' +
        '<div class="obw-tut-text">Open the provider\'s website and sign in or create an account</div></div>' +
        '<div class="obw-tut-step"><div class="obw-tut-num">2</div>' +
        '<div class="obw-tut-text">Find the API Keys section and create a new key</div></div>' +
        '<div class="obw-tut-step"><div class="obw-tut-num">3</div>' +
        '<div class="obw-tut-text">Copy the key and paste it on the next step</div></div>';
    var desc0 = document.getElementById("obw-key-desc");
    if (desc0)
      desc0.textContent =
        'Paste your "' + rid + "\" key. We'll run a real test request right away — you're done once it passes.";
    var a2 = document.getElementById("obw-tut-url");
    if (a2) a2.style.display = "none"; // no real console URL for generic providers — hide the dead link
    return;
  }
  var set = function (id, text) {
    var el = document.getElementById(id);
    if (el) el.textContent = text;
  };
  set("obw-tut-title", "Get your " + p.n + " key in 3 steps");
  set("obw-tut-emoji", p.e);
  set("obw-tut-pname", p.n);
  set("obw-tut-hint", p.hint);
  set("obw-tut-benefit", p.ben);
  var a = document.getElementById("obw-tut-url");
  if (a) {
    a.style.display = ""; // [2026-11-23 w1123] re-show the real console link (shared element; generic path hides it)
    a.href = p.url;
    a.onclick = function (ev) {
      ev.preventDefault();
      try {
        window.YOY.openExternal(p.url);
      } catch (e) {
        console.warn("[OBW] openExternal unavailable, native nav fallback:", e && e.code); /* fall back to native nav */
      }
    };
  }
  var steps = document.getElementById("obw-tut-steps");
  if (steps) {
    steps.innerHTML = p.steps
      .map(function (s, i) {
        return (
          '<div class="obw-tut-step"><div class="obw-tut-num">' +
          (i + 1) +
          '</div><div class="obw-tut-text">' +
          s +
          "</div></div>"
        );
      })
      .join("");
  }
  var desc = document.getElementById("obw-key-desc");
  if (desc)
    desc.textContent =
      "Paste the " +
      p.n +
      " key you just created. We'll run a real test request right away — you're done once it passes.";
}

/* ═══════════ Step 4: key input + REAL test ═══════════ */

/** The model the user chose on Step 4 (null = let smart-route decide). */
function _obwChosenModel() {
  var sel = document.getElementById("obw-model-sel");
  return sel && sel.value ? sel.value : null;
}

/* Provider selection on Step 4.
   WHY: the "I already have a key — enter it directly" shortcut on Step 2 jumps straight to
   Step 4 without ever setting _obwState.prov. obwTestKey() then did `if (!key || !p ...) return;`
   — a silent no-op, so the user pasted a key, pressed the button, and nothing happened.
   This gives Step 4 its own provider picker (auto-detected from the key prefix when
   possible) and makes every failure path say something. */
var OBW_KEY_PREFIX = [
  ["AIza", "google"],
  ["sk-ant-", "anthropic"],
  ["sk-proj-", "openai"],
  ["sk-or-", "openrouter"],
  ["xai-", "x-ai"],
  ["gsk_", "groq"],
];

function obwDetectProv(key) {
  var k = String(key || "").trim();
  for (var i = 0; i < OBW_KEY_PREFIX.length; i++) {
    if (k.indexOf(OBW_KEY_PREFIX[i][0]) === 0) {
      /* registry ids beyond OBW_PROV (openrouter, groq…) are valid picks — keep them */
      return OBW_KEY_PREFIX[i][1];
    }
  }
  return null;
}

function obwPopulateProvSelect() {
  /* [2026-11-22 Boss] The picker must mirror the API tab (the only-truth registry), not a
     hardcoded six. A user who owns, say, a Mistral key must find Mistral here — exactly the
     provider set the API tab offers, in the same order. Tutorial cards (OBW_PROV) stay
     curated-six on Step 2/3 by design; this dropdown is Step 4 and follows the registry. */
  var sel = document.getElementById("obw-prov-sel");
  if (!sel) return;
  var reg = document.getElementById("new-key-provider");
  var registryReady = !!(reg && reg.options.length > 1); // the placeholder alone is not a list

  if (!registryReady) {
    /* [2026-12-07 Charles — keyed first-run E2E on a KEYLESS instance] The API-tab list is filled from
       the registry ASYNCHRONOUSLY. This used to run ONCE when the step opened and never again, and its
       curated fallback never fired because the placeholder already occupied one slot — measured: the
       dropdown held only "Select your provider…" for minutes while 32 providers sat in the API tab.
       A first-time user could not choose a provider, so could not enter a key. Now: the curated six
       appear at once so nobody is stuck, and the registry is polled until it arrives, then mirrored. */
    if (sel.options.length <= 1) obwFillProvOptions(sel, null);
    if (_obwState.provRegPolls < 60) {
      _obwState.provRegPolls += 1;
      setTimeout(obwPopulateProvSelect, 500);
    }
    return;
  }
  if (sel.getAttribute("data-obw-registry") === "1") return; // already mirroring the registry
  obwFillProvOptions(sel, reg);
  sel.setAttribute("data-obw-registry", "1");
  if (_obwState.prov && OBW_PROV[_obwState.prov]) sel.value = _obwState.prov; // keep a deliberate choice
}

/** Rebuild the picker: placeholder + the registry's providers (same set, same order), or the curated six. */
function obwFillProvOptions(sel, reg) {
  var keep = sel.value;
  while (sel.options.length > 1) sel.remove(1);
  var seen = {};
  if (reg && reg.options.length > 1) {
    for (var r = 0; r < reg.options.length; r++) {
      var rid = reg.options[r].value;
      if (!rid || seen[rid]) continue;
      seen[rid] = true;
      var meta = OBW_PROV[rid];
      var o = document.createElement("option");
      o.value = rid;
      var label = reg.options[r].textContent.replace(/\s+/g, " ").trim();
      o.textContent = (meta && meta.e ? meta.e + "  " : "") + (meta ? meta.n : label) + " — " + label;
      sel.appendChild(o);
    }
    return;
  }
  /* fallback: registry not in the DOM yet — keep the curated six so the step is never a dead end */
  for (var i = 0; i < OBW_ORDER.length; i++) {
    var id = OBW_ORDER[i];
    var p = OBW_PROV[id];
    if (!p) continue;
    var o2 = document.createElement("option");
    o2.value = id;
    o2.textContent = (p.e ? p.e + "  " : "") + p.n;
    sel.appendChild(o2);
  }
  if (keep) sel.value = keep;
}

function obwProvSelected(id) {
  _obwState.prov = id || null;
  /* [2026-11-22 Boss] Registry providers beyond the curated six have no OBW_PROV card —
     fall back to generic copy so the dropdown never dead-ends. */
  var p = OBW_PROV[_obwState.prov] || { ph: "Paste your key here…", n: _obwState.prov || "your provider" };
  var desc = document.getElementById("obw-key-desc");
  var inp = document.getElementById("obw-keyin");
  if (inp) inp.placeholder = p.ph;
  if (desc)
    desc.textContent =
      "Paste your " + p.n + " key. We'll run a real test request right away — you're done once it passes.";
  obwPopulateModels();
  obwKeyChanged();
}

/* Model picker on Step 4.
   Boss's report: onboarding offered only providers, never models — so a user who already owns
   an OpenAI key had no way to say which model to use, while the API-keys tab has offered exactly
   that all along. Mirrors the tab, narrowed: one recommended default, the rest available. */
function obwModelsFor(prov) {
  // ONE SOURCE OF TRUTH (dispatch 2026-11-29): the model list the wizard shows
  // must come from the same resolver the API-keys tab uses — getSurfaceModels,
  // registry-first, DEFAULT_MODELS fallback. No third list, no drift.
  // `typeof` guards are safe by construction — a swallowed catch here would be
  // a ratchet violation ([2026-11-22 Charles] silent-catch EMPTY sites may not grow).
  if (typeof getSurfaceModels === "function") {
    var viaRegistry = getSurfaceModels(prov, "mainApi");
    if (viaRegistry && viaRegistry.length) return viaRegistry;
  }
  if (typeof DEFAULT_MODELS !== "undefined" && DEFAULT_MODELS[prov]) return DEFAULT_MODELS[prov];
  return [];
}

function obwPopulateModels() {
  var sel = document.getElementById("obw-model-sel");
  if (!sel) return;
  var list = obwModelsFor(_obwState.prov);
  sel.innerHTML = "";
  if (!list.length) {
    var o0 = document.createElement("option");
    o0.value = "";
    o0.textContent = "Automatic (YOY picks the best model)";
    sel.appendChild(o0);
    sel.disabled = true;
    return;
  }
  sel.disabled = false;
  // RECOMMENDATION RULE (dispatch 2026-11-29): the tag and the default are
  // derived from price tier + capability via the shared pickBestValueModel —
  // never array position 0, never the $$$$+ flagship. Beginners get the best
  // capability-per-dollar model; the flagship stays selectable but untagged.
  var bestId = null;
  if (typeof pickBestValueModel === "function") bestId = pickBestValueModel(list);
  // NO value pick (e.g. an all-$$$$ list): lead with the Automatic sentinel and
  // preselect it — NEVER list[0]; the flagship must not sneak back as the
  // default (gap pin G3, 2026-11-29).
  if (!bestId) {
    var o0 = document.createElement("option");
    o0.value = "";
    o0.textContent = "Automatic (YOY picks the best model)";
    sel.appendChild(o0);
  }
  list.forEach(function (m) {
    var o = document.createElement("option");
    o.value = m.id;
    o.textContent = m.label + (m.id === bestId ? "  ← Best value" : "");
    sel.appendChild(o);
  });
  if (!bestId) {
    sel.value = "";
    return;
  }
  // default to the Best value model so a beginner needs to make no decision at all
  sel.value = bestId;
}

/* Called when Step 4 becomes visible: keep the picker in sync with the tutorial path. */
function obwSyncProvSelect() {
  obwPopulateProvSelect();
  var sel = document.getElementById("obw-prov-sel");
  if (sel && _obwState.prov && OBW_PROV[_obwState.prov]) sel.value = _obwState.prov;
  obwKeyChanged();
}

function obwKeyChanged() {
  var inp = document.getElementById("obw-keyin");
  var btn = document.getElementById("obw-testbtn");
  if (!inp || !btn) return;
  var key = inp.value.trim();
  // Editing the key invalidates any earlier pass — a verified badge must never survive a key change.
  _obwState.verified = false;
  // Auto-detect the provider as soon as the prefix is unambiguous, so the common path needs
  // no extra click; never overwrite a deliberate choice.
  if (!_obwState.prov && key.length >= 4) {
    var guess = obwDetectProv(key);
    if (guess) {
      var sel = document.getElementById("obw-prov-sel");
      if (sel) sel.value = guess;
      obwProvSelected(guess);
      return;
    }
  }
  btn.disabled = key.length < 10 || !_obwState.prov || _obwState.testing;
  // A disabled button with no explanation is the same trap one layer deeper: say why.
  var box = document.getElementById("obw-testbox");
  if (box && key.length >= 10 && !_obwState.prov) {
    box.className = "obw-test-result obw-test-fail";
    box.textContent = "👇 Choose which provider this key belongs to.";
  } else if (box && !key) {
    /* [2026-12-07 Charles — first-run E2E] With an empty field the Test button is disabled, and the box
       used to be blanked here: a greyed-out button with no reason on the very first screen. Say what to do. */
    box.className = "obw-test-result";
    box.textContent =
      "👇 Paste your API key first — Test lights up once it looks like a key." +
      (!_obwState.prov ? " Then pick its provider above." : "");
  } else if (box && key.length < 10) {
    box.className = "obw-test-result";
    box.textContent = "✍️ Keep going — an API key is longer than that.";
  }
}
/** [2026-12-07 Charles — first-run E2E] A provider's raw JSON error body is not a message for a
 *  first-time user: on a keyless instance the Gemini test printed
 *  `❌ { "error": { "code": 400, "message": "API key not valid. Please pass a valid API key." …`
 *  Human text passes through untouched; a JSON body is reduced to its own message field. */
function obwHumanizeKeyError(msg) {
  var text = typeof msg === "string" ? msg.trim() : String(msg == null ? "" : msg);
  if (!text) return "The key didn't pass the live test — double-check it and try again.";
  if (text.charAt(0) !== "{" && text.charAt(0) !== "[") return text;
  try {
    var parsed = JSON.parse(text);
    var own = parsed && parsed.error && parsed.error.message;
    var flat = parsed && parsed.message;
    var out =
      (typeof own === "string" && own) || (typeof flat === "string" && flat) || "The provider rejected this key.";
    return out + " — double-check it and try again.";
  } catch (_e) {
    return "The provider rejected this key — double-check it and try again.";
  }
}

function obwToggleEye() {
  var k = document.getElementById("obw-keyin");
  if (!k) return;
  k.type = k.type === "password" ? "text" : "password";
}
function obwTestKey() {
  var key = (document.getElementById("obw-keyin")?.value || "").trim();
  var p = OBW_PROV[_obwState.prov] || { n: _obwState.prov || "provider", ph: "Paste your key here…" };
  var box0 = document.getElementById("obw-testbox");
  _obwState.testing = false;
  /* Never fail silently: a guard that returns without telling the user is how this screen
     got reported as "stuck". Each precondition gets its own actionable message. */
  if (!key) {
    if (box0) {
      box0.className = "obw-test-result obw-test-fail";
      box0.textContent = "❌ Paste your API key first.";
    }
    return;
  }
  if (!p) {
    if (box0) {
      box0.className = "obw-test-result obw-test-fail";
      box0.textContent = "❌ Choose which provider this key belongs to (dropdown above the key).";
    }
    var selEl = document.getElementById("obw-prov-sel");
    if (selEl && typeof selEl.focus === "function") selEl.focus();
    return;
  }
  if (_obwState.testing) return;
  var box = document.getElementById("obw-testbox");
  var btn = document.getElementById("obw-testbtn");
  _obwState.testing = true;
  if (btn) btn.disabled = true;
  if (box) {
    box.className = "obw-test-result obw-test-spin";
    box.textContent = "⏳ Testing your key with a real request…";
  }

  // REAL test via existing health-check IPC (same channel as api-keys-health.js)
  var keyEntry = {
    key: key,
    provider: _obwState.prov,
    model: _obwChosenModel(),
    smartRoute: !_obwChosenModel(),
    routeProfile: "balanced",
  };
  var finish = function (ok, msg) {
    _obwState.testing = false;
    if (box) {
      box.className = "obw-test-result " + (ok ? "obw-test-ok" : "obw-test-fail");
      box.textContent = (ok ? "✅ " : "❌ ") + obwHumanizeKeyError(msg);
    }
    if (btn) btn.disabled = false;
    _obwState.verified = !!ok;
    /* A failed test must not trap the user. The old flow left "Save & Finish" permanently disabled on any
       failure — bad key, exhausted free tier, region block, corporate proxy — and the only exit was a ghost link
       whose label ("Set it up later") reads as "don't save my key". Now the same button stays available with a
       label that states exactly what it does and what we have not confirmed. */
    var doneBtn = document.getElementById("obw-finish-btn");
    if (doneBtn) {
      doneBtn.disabled = false;
      doneBtn.textContent = ok ? "⚡ Save & Finish" : "Save key anyway (not verified yet)";
    }
  };
  if (window.YOY && typeof window.YOY.apiHealthCheckNow === "function") {
    window.YOY.apiHealthCheckNow({ keyEntry: keyEntry })
      .then(function (res) {
        /* [2026-11-21 10:58 row 121] A boolean outcome must never be inferred from identity fields. The old test was
           `res.ok === true || res.healthy === true || res.keyId || res.model` — the last two are METADATA that a health
           record carries whether the probe passed or failed, so any key that produced a record at all (garbage
           included) satisfied the condition and the wizard printed "Key works!". Success now requires an explicit
           boolean verdict; everything else is reported as unverified, in words the user can act on. */
        if (obwKeyVerdict(res)) {
          finish(true, "Key works! Connected to " + p.n + ". You're good to go.");
        } else {
          finish(
            false,
            (res && (res.error || res.message)) || "The key didn't pass the live test — double-check it and try again.",
          );
        }
      })
      .catch(function (e) {
        finish(
          false,
          "Test request failed: " +
            (e && e.message ? e.message : "network/provider error") +
            " — you can still save the key and test later.",
        );
      });
  } else {
    // Health IPC unavailable (older build): allow save with warning
    finish(true, "Key saved (live test unavailable in this build — verified after save).");
  }
}

/* ═══════════ Save key + finish (same persistence as legacy obConnectKey) ═══════════ */
async function obwFinish() {
  var key = (document.getElementById("obw-keyin")?.value || "").trim();
  var p = OBW_PROV[_obwState.prov];
  if (!key || !p) {
    /* [2026-11-21 16:02 launch-backlog row 82] A silent step-change is not feedback. Clicking "Save & Finish" with an
       empty key used to jump back to step 4 with nothing said — measured in the field as "the button does nothing".
       Say why, say what to do, and keep the escape hatch visible (a user may deliberately want to explore without AI). */
    var why = !key
      ? '❌ Enter your API key first — or choose "Skip for now" to explore YOY without AI.'
      : "❌ Choose which provider this key belongs to (dropdown above the key), then save.";
    var box = document.getElementById("obw-testbox");
    if (box) {
      box.className = "obw-test-result obw-test-fail";
      box.textContent = why;
    }
    var kEl = document.getElementById("obw-keyin");
    if (kEl && typeof kEl.focus === "function") kEl.focus();
    obwGo(4);
    return;
  }
  var btn = document.getElementById("obw-finish-btn");
  if (btn) {
    btn.textContent = "⏳ Saving…";
    btn.disabled = true;
  }
  try {
    var loaded = (await window.YOY.loadApiKeys()) || [];
    var arr = Array.isArray(loaded)
      ? loaded.filter(function (k) {
          return k && typeof k === "object" && k.key;
        })
      : [];
    var payload = {
      key: key,
      provider: p.id || _obwState.prov,
      model: _obwChosenModel(), // null = smart-route picks the best model
      smartRoute: true,
      routeProfile: "balanced",
      label: p.n + " (onboarding)",
    };
    var idx = arr.findIndex(function (k) {
      return k && k.provider === payload.provider;
    });
    if (idx >= 0) arr[idx] = payload;
    else arr.push(payload);
    await window.YOY.saveApiKeys(arr);
    try {
      if (typeof apiKeys !== "undefined") apiKeys = arr;
    } catch (e) {
      console.warn("[OBW] apiKeys global sync skipped:", e && e.code); /* lexical global not reachable from this file */
    }
    try {
      if (typeof updateApiStatus === "function") updateApiStatus();
    } catch (e) {
      /* status UI optional */
    }
    localStorage.setItem("YOY-onboarding-dismissed", "1");
    _obwProgressClear(); // finished — there is no part-way state left to resume
    obwResumeCta(); // key saved — the CTA must vanish
    obwRenderDone(p);
    obwGo(5);
    setTimeout(function () {
      var msgInput = document.getElementById("message-input");
      if (msgInput) msgInput.focus();
    }, 1200);
  } catch (e) {
    if (btn) {
      btn.textContent = "⚡ Save & Finish";
      btn.disabled = false;
    }
    try {
      if (typeof showToast === "function") showToast("Could not save key: " + e.message, "error");
    } catch (_) {
      console.warn("[OBW] showToast unavailable, DOM fallback used:", _ && _.code);
      var box = document.getElementById("obw-testbox");
      if (box) {
        box.className = "obw-test-result obw-test-fail";
        box.textContent = "❌ Could not save key: " + e.message;
      }
    }
  }
}

/* ═══════════ Step 5 copy — says only what we measured ═══════════ */
/**
 * Pure copy selector so the three real end-states stay distinguishable and testable:
 *   verified   — a real test request passed
 *   unverified — a key was saved but never confirmed (test failed, or the user skipped with a key present)
 *   none       — the user skipped with no key; nothing can answer yet
 */
function obwDoneCopy(verified, hasKey, providerName) {
  var pn = providerName || "Your provider";
  if (verified) {
    return {
      icon: "🎉",
      title: "You're all set!",
      sub: "Your AI is ready — start using it right now.<br>Here's what you can try first:",
      provider: pn + " is now powering YOY!",
    };
  }
  if (hasKey) {
    return {
      icon: "💾",
      title: "Key saved — not verified yet",
      sub: "The test request didn't come back clean, so we can't promise this key works.<br>Send a message and we'll test it again for real — if it fails, we'll tell you exactly why.",
      provider: pn + " key saved (unverified)",
    };
  }
  return {
    icon: "👀",
    title: "No key yet — take a look around",
    sub: "YOY can't answer anything until a provider key is added.<br>Add one any time in API Keys.",
    provider: "No provider configured yet",
  };
}

function obwRenderDone(p) {
  var key = (document.getElementById("obw-keyin")?.value || "").trim();
  var copy = obwDoneCopy(_obwState.verified, !!key, p && p.n);
  var setText = function (id, val) {
    var el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  setText("obw-done-icon", copy.icon);
  setText("obw-done-title", copy.title);
  setText("obw-done-provider", copy.provider);
  var sub = document.getElementById("obw-done-sub");
  if (sub) sub.innerHTML = copy.sub;
}

/* ═══════════ Dismiss / open ═══════════ */
/* ═══════════ Focus ownership (0432) ═══════════
 * Single owner of the modal's focus policy lives HERE — not in index-inline-1,
 * not in connect-tab. While .obw-show is up the overlay owns focus: it takes it
 * on open, keeps it against late boot focus steals (the measured ~6.5s state
 * where activeElement was TEXTAREA#message-input BEHIND the overlay), traps Tab
 * inside its focusable set, and hands focus back on dismiss. Enter-to-send is
 * bound on the textarea (index-inline-1 L355), so focus ownership alone stops
 * the "first-run types into hidden chat, gets an error bubble" J01 violation. */
function obwFocusables() {
  var modal = document.getElementById("onboarding-modal");
  if (!modal) return { modal: null, items: [] };
  var items = [];
  var nodes = modal.querySelectorAll(
    'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
  );
  for (var i = 0; i < nodes.length; i++) {
    if (nodes[i].offsetParent !== null || nodes[i] === document.activeElement) items.push(nodes[i]);
  }
  return { modal: modal, items: items };
}
function obwOwnFocus() {
  var f = obwFocusables();
  if (!f.modal || !f.modal.classList.contains("obw-show")) return;
  if (f.modal.contains(document.activeElement)) return; // already ours
  var ta = document.getElementById("message-input");
  if (ta && document.activeElement === ta) ta.blur(); // the measured steal: chat input behind the overlay
  (f.items[0] || f.modal).focus();
}
function obwOnKey(e) {
  var f = obwFocusables();
  if (!f.modal || !f.modal.classList.contains("obw-show")) return;
  if (e.key === "Escape") {
    e.preventDefault();
    obwDismiss();
    return;
  }
  if (e.key === "Tab" && f.items.length) {
    var first = f.items[0];
    var last = f.items[f.items.length - 1];
    var active = document.activeElement;
    if (e.shiftKey && (active === first || !f.modal.contains(active))) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (active === last || !f.modal.contains(active))) {
      e.preventDefault();
      first.focus();
    }
  }
}
function obwFocusTakeover(e) {
  // Late boot code (history-restore focus etc.) may grab focus while the
  // overlay is up. focusin on anything outside the modal pulls it back.
  if (!e.target || !e.target.closest) return;
  if (!e.target.closest("#onboarding-modal")) obwOwnFocus();
}
/* ═══ 41/P0 SINGLE-OWNER — this module is the only first-run surface ═══
 * The competing legacy layer (the 4-page first-run carousel, first-run-welcome.js) was DELETED on
 * 2026-12-12 (Boss directive): it taught a 14-day trial, 5 deep tasks a day and "try Pro" — none
 * of that is true while the app is free in early access. Its scripts, stylesheet, index.html tags,
 * governor surface and knip entry are gone, so nothing can paint a second first-run surface and
 * no retire code is needed here any more.
 */
/* [2026-11-23 Boss field report] "Skip for now" left the main screen with ZERO roads
   back into setup — banner removed, hint absent, Settings→API two layers deep
   (measured live on UAT 9302: 0 visible re-entry points after dismiss). The CTA
   below is the persistent one-click road back. Gate: shown only while the wizard
   was dismissed AND no working key exists — users who finished setup never see
   it. Re-evaluated on dismiss, finish and every boot. Fail-soft per doctrine. */
async function obwResumeCta() {
  try {
    var el = document.getElementById("obw-resume-cta");
    if (!el) return;
    if (localStorage.getItem("YOY-onboarding-dismissed") !== "1") {
      el.style.display = "none";
      return;
    }
    var loaded = (await window.YOY.loadApiKeys()) || [];
    /* [P2 Phase 3, 2026-12-23] ONE predicate owns "is this install configured?" — the gate module
       (shared/onboarding-gate.js → hasConfiguredKey). This function used to carry a second, hand-
       copied version of the same test; two copies drift the moment one of them learns a new key
       shape (that is how the sealed-key regression #4364 happened). The gate script is loaded
       before this one (index.html), so the owner is always present; the inline expression survives
       ONLY as the no-gate fallback for a harness that evaluates this file alone.
       [2026-11-23 11:45 code review] `k.key` alone was wrong after #4364: a sealed key is stored
       with its plaintext removed and _encrypted:true, so a fully configured user looked
       "unconfigured" and kept a permanent "finish setup" CTA on the main screen. */
    var gate = typeof window !== "undefined" && window.YOYOnboardingGate;
    var hasWorkingKey =
      gate && typeof gate.hasConfiguredKey === "function"
        ? gate.hasConfiguredKey(loaded)
        : Array.isArray(loaded) &&
          loaded.some(function (k) {
            return k && (k.key || k._encrypted === true || k._sealedFailed === true);
          });
    el.style.display = hasWorkingKey ? "none" : "";
  } catch (err) {
    console.warn("[onboarding] resume CTA eval failed:", err && err.message);
  }
}
function obwDismiss() {
  var modal = document.getElementById("onboarding-modal");
  if (modal) modal.classList.remove("obw-show");
  try {
    localStorage.setItem("YOY-onboarding-dismissed", "1");
  } catch (e) {
    // [2026-12-13 W2 R11] Safari private mode / a full quota throws on setItem.
    // Dismissing the wizard must never fail because the flag could not be saved:
    // the modal close, focus hand-back and resume CTA below must still run.
    console.warn("[OBW] dismiss flag not persisted:", e && e.message);
  }
  _obwProgressClear(); // dismissed = the user is not part-way through anything any more
  // Hand focus back so the dismissed user is typing into the real chat, not nowhere.
  var back = document.getElementById("message-input");
  if (back) back.focus();
  obwResumeCta(); // [2026-11-23] dismissed users keep a visible road back into setup
}
function obwOpenWizard() {
  var modal = document.getElementById("onboarding-modal");
  if (!modal) return;
  /* Restore where this user already got to (restart-during-onboarding). Read BEFORE the reset
   * below so the reset still clears the previous in-memory session, then re-apply on top. */
  var _obwSaved = obwLoadProgress();
  _obwState.step = 1;
  _obwState.prov = null;
  _obwState.testing = false;
  _obwState.verified = false;
  var inp = document.getElementById("obw-keyin");
  if (inp) inp.value = "";
  var box = document.getElementById("obw-testbox");
  if (box) {
    box.className = "obw-test-result";
    box.textContent = "";
  }
  var next = document.getElementById("obw-prov-next");
  if (next) next.disabled = true;
  var finishBtn = document.getElementById("obw-finish-btn");
  if (finishBtn) {
    finishBtn.disabled = true;
    finishBtn.textContent = "⚡ Save & Finish";
  }
  if (_obwSaved) {
    /* A restart mid-onboarding: put the user back where they were. The key field stays empty and
     * the "next"/"finish" buttons stay disabled — where the user got to is restored, permission to
     * proceed is re-earned in this session. */
    if (_obwSaved.prov) {
      _obwState.prov = _obwSaved.prov;
      /* Re-paint the chosen card without a hand-built CSS selector: the cards carry no data
       * attribute, only an inline onclick, so compare the attribute text the way the grid writes it. */
      var _obwSavedProv = _obwSaved.prov;
      var _obwCards = document.querySelectorAll("#onboarding-modal .obw-prov-card");
      for (var _obwCi = 0; _obwCi < _obwCards.length; _obwCi++) {
        var _obwOc = _obwCards[_obwCi].getAttribute("onclick") || "";
        if (_obwOc.indexOf("'" + _obwSavedProv + "'") !== -1) _obwCards[_obwCi].classList.add("sel");
      }
    }
    obwGo(_obwSaved.step, { restore: true }); // restore = the persisted position, not a user move
  } else {
    obwGo(1);
  }
  // [2026-12-11 A1] re-derive the selected language chip from the running app. This also drops
  // a pick left over from an earlier open once the app has moved to another language since
  // that click (e.g. a switch made in Settings). The rule lives in obwSyncLangSelection, so
  // a pick made while the app language did not change still survives a re-open.
  obwSyncLangSelection();
  modal.classList.add("obw-show");
  obwOwnFocus(); // 0432: the overlay takes focus the moment it is shown
}

/* ═══════════ Boot: build provider grid + wire card ═══════════ */
(function obwBoot() {
  // [2026-12-11 A1] The overlay can be shown without going through obwOpenWizard (a caller
  // adds obw-show itself), so the chips are corrected once per launch as well. Step 1 is the
  // step every wizard opens on, so this is exactly what the user would otherwise see first.
  try {
    obwSyncLangSelection();
  } catch (e) {
    console.warn("[onboarding] language chip sync skipped:", e && e.message);
  }
  // [2026-12-11 A1] The app language can settle AFTER this script runs (the config
  // backstop in i18n-apply.js is async), and the user can switch language in Settings
  // while the wizard is open. Follow the real signal — but never override a chip the
  // user clicked in this session.
  // Fail-soft: this subscription must never be able to abort obwBoot (it also builds the
  // provider grid and evaluates the resume CTA), so a host without the event API skips it.
  if (typeof window.addEventListener === "function") {
    window.addEventListener("yoy-language-changed", function () {
      try {
        if (!_obwState.langPicked) obwSyncLangSelection();
      } catch (e) {
        console.warn("[onboarding] language chip follow skipped:", e && e.message);
      }
    });
  }
  // 0432: document-level keydown (Tab trap + Escape) and focusin (steal guard).
  // Registered once here — this file is the single owner of the modal's policy.
  document.addEventListener("keydown", obwOnKey, true);
  document.addEventListener("focusin", obwFocusTakeover, true);
  // If the overlay is already shown before this script runs (first-run path
  // renders it via CSS class from connect-tail), take focus now.
  obwOwnFocus();
  // [2026-11-23] evaluate the resume CTA on every launch
  obwResumeCta();
  // Provider grid (Step 2) — China-region reorder parity with legacy behavior
  try {
    if ((window.__YOY_BRAND__?.region || window.YOYBrand?.region) === "china") {
      var chinaFirst = ["zai", "qwen", "deepseek"];
      OBW_ORDER.sort(function (a, b) {
        var ai = chinaFirst.indexOf(a),
          bi = chinaFirst.indexOf(b);
        return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      });
    }
  } catch (_) {
    /* cosmetic ordering — non-fatal */
  }
  var grid = document.getElementById("obw-prov-grid");
  if (grid) {
    grid.innerHTML = OBW_ORDER.map(function (id) {
      var p = OBW_PROV[id];
      if (!p) return "";
      return (
        '<div class="obw-prov-card" onclick="obwPickProv(this,\'' +
        id +
        "')\">" +
        '<div class="obw-prov-head"><span class="obw-prov-emoji">' +
        p.e +
        '</span><span class="obw-prov-name">' +
        p.n +
        '</span><span class="obw-prov-tag ' +
        p.tagCls +
        '">' +
        p.tag +
        "</span></div>" +
        '<div class="obw-prov-note">' +
        p.note +
        "</div></div>"
      );
    }).join("");
    /* [2026-11-23 w1123] Boss: a user who already owns a key is not limited to the curated six.
       Registry providers beyond OBW_PROV render as compact chips here, sourced from the same
       #new-key-provider select the API tab ships — onboarding and API tab stay in lockstep. */
    var reg = document.getElementById("new-key-provider");
    if (reg && reg.options.length) {
      var seen = {};
      for (var i = 0; i < OBW_ORDER.length; i++) seen[OBW_ORDER[i]] = true;
      var extras = "";
      for (var r = 0; r < reg.options.length; r++) {
        var rid = reg.options[r].value;
        if (!rid || seen[rid]) continue;
        seen[rid] = true;
        /* [2026-12-05 w1205] Boss: the raw-id chip pile is unreadable — each chip now
           shows the same label the API tab ships for that provider. One string, from
           the registry option itself, so the two surfaces can never drift. */
        var label = (reg.options[r].textContent || rid).replace(/\s+/g, " ").trim();
        extras += '<div class="obw-prov-mini" onclick="obwPickProv(this,\'' + rid + "')\">" + (label || rid) + "</div>";
      }
      if (extras) {
        grid.innerHTML += '<div class="obw-prov-divider">More providers — matches your API tab</div>' + extras;
      }
    }
  }
})();

/* ═══════════ Window exports (inline onclick + connect-tail parity) ═══════════ */
window.obwGo = obwGo;
window.obwCompEnter = obwCompEnter;
window.obwCompInstall = obwCompInstall;
window.obwCompSkip = obwCompSkip;
window.obwPickLang = obwPickLang;
window.obwApplyLangAndNext = obwApplyLangAndNext;
window.obwPickProv = obwPickProv;
window.obwProvSelected = obwProvSelected;
window.obwKeyChanged = obwKeyChanged;
window.obwToggleEye = obwToggleEye;
window.obwTestKey = obwTestKey;
window.obwFinish = obwFinish;

/* FR-UNLOCK (2026-12-20): fresh-install first run was a dead end — Safe Mode defaults ON
 * (config.security || { lockedMode: true } in src/main/security-gate.js), so a brand-new user
 * finished onboarding with ZERO tools: _collectToolsForRequest() (src/main/ai-chat-helpers.js)
 * returns null and the done screen's "Drop in a file" / "Search the web" hints both fail
 * silently. Onboarding never mentioned the lock. This is the explicit, user-clicked unlock
 * for that screen: turn Safe Mode off, record consent, switch on the 5 core tools, persist. */
function obwUnlockPcTools() {
  try {
    var consent = document.getElementById("agent-mode-consent");
    if (consent) consent.checked = true;
    var lockedEl = document.getElementById("security-locked-mode");
    if (lockedEl && lockedEl.checked) {
      lockedEl.checked = false;
      if (typeof toggleLockedMode === "function") toggleLockedMode();
    }
    if (typeof onAgentModeConsentChange === "function") onAgentModeConsentChange(true);
    [
      "file-access",
      "shell-commands-enabled",
      "desktop-automation-enabled",
      "software-control-apps-enabled",
      "browser-control-user-toggle",
    ].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.checked = true;
    });
    if (typeof updateSecurityBanner === "function") updateSecurityBanner();
    if (typeof saveSecurity === "function") {
      Promise.resolve(saveSecurity(undefined, { silent: true })).catch(function (e) {
        console.warn("[OBW] unlock save failed:", e && e.message);
      });
    }
    var row = document.getElementById("obw-unlock-row");
    if (row) row.style.display = "none";
    if (typeof showToast === "function")
      showToast("\u{1F513} PC tools ON \u2014 YOY can now read files, search the web and control apps.", "success");
  } catch (e) {
    console.warn("[OBW] unlock failed:", e && e.message);
  }
}
window.obwUnlockPcTools = obwUnlockPcTools;

window.obwDismiss = obwDismiss;
window.obwOpenWizard = obwOpenWizard;
window.obwResumeCta = obwResumeCta;
