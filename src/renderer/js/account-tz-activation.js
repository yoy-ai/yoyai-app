// AME Cycle 633 (2026-11-06): account-tz-activation.js - extracted from
// account-profile.js at pin 349dccadc (tail cut L625-920, 296 lines, byte-verbatim).
// W1110 (2026-11-10): showActivationScreen hardened fail-closed (missing gate
// nodes -> app hidden + _accTrail, no throw); sanctioned re-pin per C140/W126 playbook.
// Family: tz selector + activation gate + usage tracking. Sole dep: doSignOut.
// Guard: r151.
// ── i18n (R84b) ────────────────────────────────────────────────────────
// Every user-facing string in this pane resolves through the shared
// dictionary. window.t(key, englishFallback) returns the English sentence when
// a key is missing or blank, so this can never regress the English UI — it only
// stops a 繁體中文 / 日本語 / العربية screen from showing English buttons in the
// account panes (same class as the #4534 ef-api-strip fix).
function _accTr(key, fallback) {
  try {
    var v = typeof window !== "undefined" && typeof window.t === "function" ? window.t(key, fallback) : "";
    return v || fallback;
  } catch (err) {
    return fallback;
  }
}

// ── S4: Timezone selector ─────────────────────────────────────────────
let _tzClockTimer = null;

// ── Degraded-path trail (W1109) ────────────────────────────────────────
// Every swallow in this family is now answerable in the log: one line per
// (site, code) pair, hard-capped per page lifetime, and the reporter itself
// can never throw. Codes only — err.message is never logged (storage/Intl
// failures can embed user paths and payload text).
const _ACC_TRAIL_CAP = 6;
const _accTrailSeen = Object.create(null);
let _accTrailEmitted = 0;

function _accTrailCode(err) {
  try {
    const raw =
      (err && (err.code || err.name)) ||
      (err && err.constructor && err.constructor.name) ||
      "unknown";
    return String(raw).slice(0, 40);
  } catch (_) {
    return "unknown";
  }
}

function _accTrail(site, err) {
  try {
    const code = _accTrailCode(err);
    const key = site + ":" + code;
    if (_accTrailSeen[key]) return null;
    _accTrailSeen[key] = true; // seen even when the cap blocks the line
    if (_accTrailEmitted >= _ACC_TRAIL_CAP) return null;
    _accTrailEmitted += 1;
    console.warn("[acc-degraded] " + site + " failed (" + code + ")");
    return key;
  } catch (_) {
    return null; // a trail must never be the reason something breaks
  }
}

function _accSafeGet(key) {
  try {
    return localStorage.getItem(key);
  } catch (err) {
    _accTrail("storage-read", err);
    return null;
  }
}

function _accSafeSet(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    _accTrail("storage-write", err);
    return false;
  }
}

function _tzLabel(tz) {
  try {
    const now = new Date();
    const offset =
      new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        timeZoneName: "shortOffset",
      })
        .formatToParts(now)
        .find((p) => p.type === "timeZoneName")?.value || "";
    const city = tz.split("/").pop().replace(/_/g, " ");
    return `${city} (${offset})`;
  } catch (err) {
    _accTrail("tz-label", err);
    return tz;
  }
}

function accPopulateTimezones() {
  const sel = document.getElementById("acc-timezone-select");
  if (!sel) return;
  let zones = [];
  try {
    zones = Intl.supportedValuesOf("timeZone");
  } catch (err) {
    _accTrail("tz-zones", err); // curated fallback — announced, not silent

    zones = [
      "Australia/Sydney",
      "Australia/Melbourne",
      "Australia/Brisbane",
      "Australia/Perth",
      "Asia/Hong_Kong",
      "Asia/Singapore",
      "Asia/Tokyo",
      "Asia/Shanghai",
      "Asia/Taipei",
      "Asia/Seoul",
      "Asia/Kolkata",
      "Asia/Dubai",
      "Europe/London",
      "Europe/Berlin",
      "Europe/Paris",
      "America/New_York",
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
      "America/Toronto",
      "America/Vancouver",
      "America/Sao_Paulo",
      "Pacific/Auckland",
    ];
  }
  const saved = _accSafeGet("YOY-timezone") || "";
  let sys = "UTC";
  try {
    sys = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch (err) {
    _accTrail("tz-resolve", err);
  }
  const chosen = saved || sys;

  // Common zones first, then the rest alphabetically
  const common = [
    "Australia/Sydney",
    "Australia/Melbourne",
    "Australia/Brisbane",
    "Australia/Perth",
    "Asia/Hong_Kong",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Asia/Shanghai",
    "Asia/Taipei",
    "Asia/Seoul",
    "Asia/Kolkata",
    "Europe/London",
    "Europe/Berlin",
    "America/New_York",
    "America/Los_Angeles",
    "America/Toronto",
    "Pacific/Auckland",
  ];
  const rest = zones.filter((z) => !common.includes(z)).sort();
  const ordered = [...common.filter((z) => zones.includes(z)), ...rest];

  sel.innerHTML =
    ordered.map((z) => `<option value="${z}"${z === chosen ? " selected" : ""}>${_tzLabel(z)}</option>`).join("") ||
    `<option value="${sys}">${_tzLabel(sys)}</option>`;

  const hint = document.getElementById("acc-timezone-hint");
  if (hint) {
    if (saved && saved !== sys) {
      hint.textContent = _accTr(
        "acc_custom_timezone_system_detected",
        "Custom timezone. System detected: {tz}."
      ).replace("{tz}", _tzLabel(sys));
    } else {
      hint.textContent = _accTr("acc_detected_sys", "Detected from your system.");
    }
  }
  accTickTimezoneClock();
  if (_tzClockTimer) clearInterval(_tzClockTimer);
  _tzClockTimer = setInterval(accTickTimezoneClock, 30000);
}

function accTickTimezoneClock() {
  const sel = document.getElementById("acc-timezone-select");
  const clock = document.getElementById("acc-timezone-clock");
  if (!sel || !clock || !sel.value) return;
  try {
    clock.textContent = new Intl.DateTimeFormat(undefined, {
      timeZone: sel.value,
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date());
  } catch (err) {
    _accTrail("tz-clock", err);
    clock.textContent = "--:--";
  }
}

function accTimezoneChanged() {
  const sel = document.getElementById("acc-timezone-select");
  if (!sel?.value) return;
  _accSafeSet("YOY-timezone", sel.value);
  let profile = {};
  const rawProfile = _accSafeGet("YOY-profile");
  if (rawProfile) {
    try {
      profile = JSON.parse(rawProfile) || {};
    } catch (err) {
      _accTrail("tz-profile-parse", err); // corrupt profile blob — rebuilt, not fatal
      profile = {};
    }
  }
  if (!profile || typeof profile !== "object") profile = {};
  profile.timezone = sel.value;
  try {
    _accSafeSet("YOY-profile", JSON.stringify(profile));
  } catch (err) {
    _accTrail("tz-profile-write", err); // timezone stays in YOY-timezone
  }
  accTickTimezoneClock();
  const hint = document.getElementById("acc-timezone-hint");
  let sys = "UTC";
  try {
    sys = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch (err) {
    _accTrail("tz-resolve", err);
  }
  if (hint) {
    hint.textContent =
      sel.value === sys
        ? _accTr("acc_matches_system_timezone", "Matches system timezone. ✓")
        : _accTr("acc_saved_system_detected", "Saved. System detected: {tz}.").replace(
            "{tz}",
            _tzLabel(sys)
          );
  }
}

// ── Activation Gate ────────────────────────────────────────────────────
function showActivationScreen({ title, icon, message, showLogout, showRetry, showContact }) {
  // Hide main app
  const app = document.querySelector(".app");
  if (app) app.style.display = "none";

  // W1110 fail-closed: this gate is the LAST barrier for suspended/banned
  // accounts. If any critical node is missing (partial DOM), a half-drawn
  // gate would let the caller's catch run hideActivationScreen() and unwind
  // the gate entirely. Instead: keep the app hidden, leave a trail line,
  // return without throwing.
  const MISSING_IDS = ["ag-icon", "ag-title", "ag-message", "ag-actions"];
  const screen = document.getElementById("activation-gate-screen");
  const missing = MISSING_IDS.filter((id) => !document.getElementById(id));
  if (!screen || missing.length) {
    // _accTrail is code-only by design (W1109), so WHICH node is missing goes
    // into the site token, not the error message.
    _accTrail(
      !screen
        ? "activation-gate-missing-screen"
        : "activation-gate-missing:" + missing.join("+"),
      new Error("activation gate incomplete")
    );
    return;
  }

  document.getElementById("ag-icon").textContent = icon || "⏳";
  document.getElementById("ag-title").textContent = title || "";
  document.getElementById("ag-message").textContent = message || "";

  const actions = document.getElementById("ag-actions");
  actions.innerHTML = "";

  if (showRetry) {
    const btn = document.createElement("button");
    btn.textContent = _accTr("acc_try_again", "Try Again");
    btn.onclick = () => window.location.reload();
    btn.style.cssText =
      "background:var(--brand-teal);color:#fff;border:none;padding:11px 28px;border-radius:8px;cursor:pointer;font-size:14px;font-weight:600;";
    actions.appendChild(btn);
  }
  if (showContact) {
    const btn = document.createElement("button");
    btn.textContent = _accTr("acc_contact_support", "Contact Support");
    btn.onclick = () => {
      try {
        window.YOY.openExternal("mailto:support@yoyai.io");
      } catch (err) {
        _accTrail("activation-contact", err);
      }
    };
    btn.style.cssText =
      "background:#f0f0f0;color:#333;border:none;padding:11px 28px;border-radius:8px;cursor:pointer;font-size:14px;";
    actions.appendChild(btn);
  }
  if (showLogout) {
    const btn = document.createElement("button");
    btn.textContent = _accTr("acc_sign_out", "Sign Out");
    btn.onclick = () => doSignOut();
    btn.style.cssText =
      "background:transparent;color:#999;border:1.5px solid #ddd;padding:11px 28px;border-radius:8px;cursor:pointer;font-size:14px;";
    actions.appendChild(btn);
  }

  screen.style.display = "flex";
}

function hideActivationScreen() {
  const screen = document.getElementById("activation-gate-screen");
  if (screen) screen.style.display = "none";
  const app = document.querySelector(".app");
  if (app) app.style.display = "";
}

async function checkAndHandleActivation(activation) {
  if (!activation) return true; // No gate data — allow through
  const { status, reason, displayName } = activation;
  if (status === "active") {
    hideActivationScreen();
    return true;
  }
  if (status === "pending") {
    showActivationScreen({
      icon: "⏳",
      title: "Almost there...",
      message: `Hi ${displayName || "there"}, your YOY account is pending activation.\n\nWe review beta signups manually. You'll receive an email when your account is ready.`,
      showLogout: true,
    });
    return false;
  }
  if (status === "suspended") {
    showActivationScreen({
      icon: "⚠️",
      title: "Account Suspended",
      message: `Your account has been temporarily suspended.\n\nReason: ${reason || "Please contact support@yoyai.io"}`,
      showLogout: true,
      showContact: true,
    });
    return false;
  }
  if (status === "banned") {
    showActivationScreen({
      icon: "🚫",
      title: "Account Unavailable",
      message: `This account is no longer active.\n\n${reason || "Please contact support@yoyai.io for more information."}`,
      showLogout: false,
      showContact: true,
    });
    return false;
  }
  // Unknown status — fail safe
  showActivationScreen({
    icon: "❌",
    title: "Unable to verify account",
    message: "We could not verify your account status. Please check your internet connection and try again.",
    showRetry: true,
    showLogout: true,
  });
  return false;
}

// ── Usage Tracking ─────────────────────────────────────────────────────
window._usageSessionId = null;
window._sessionStartTime = Date.now();
window._sessionMessageCount = 0;
window._sessionAiCallCount = 0;
window._sessionToolsUsed = new Set();
window._sessionModelsUsed = new Set();
window._sessionFeaturesUsed = new Set();

async function _startUsageTracking() {
  try {
    if (!window.YOY?.account?.startSession) return;
    const result = await window.YOY.account.startSession();
    window._usageSessionId = result?.sessionId || null;
    window._sessionStartTime = Date.now();
    window._sessionMessageCount = 0;
    window._sessionAiCallCount = 0;
    window._sessionToolsUsed = new Set();
    window._sessionModelsUsed = new Set();
    window._sessionFeaturesUsed = new Set();
  } catch (err) {
    _accTrail("usage-start", err); // no session id ⇒ this window goes untracked
  }
}

async function _endUsageTracking() {
  try {
    if (!window._usageSessionId || !window.YOY?.account?.endSession) return;
    await window.YOY.account.endSession(window._usageSessionId, {
      startedAt: window._sessionStartTime,
      messages: window._sessionMessageCount,
      aiCalls: window._sessionAiCallCount,
      toolsUsed: [...window._sessionToolsUsed],
      modelsUsed: [...window._sessionModelsUsed],
      featuresUsed: [...window._sessionFeaturesUsed],
    });
  } catch (err) {
    _accTrail("usage-end", err); // session totals lost on close
  }
}

// End session on app close
window.addEventListener("beforeunload", () => {
  _endUsageTracking();
});

// Track tab switches as feature usage
function _trackTabView(tabName) {
  window._sessionFeaturesUsed.add(tabName);
  if (window._usageSessionId && window.YOY?.account?.logEvent) {
    window.YOY.account.logEvent(window._usageSessionId, "tab_viewed", { tab: tabName }).catch((err) => {
      _accTrail("usage-tab-event", err);
    });
  }
}
