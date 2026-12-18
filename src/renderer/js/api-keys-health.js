// api-keys-health.js — API Health Monitor UI family (split owner: r208).
// Loads AFTER api-keys.js so the `renderApiKeys` wrapper + 30s refresh can hook
// the head's render path.
// Public surface kept identical: updateApiHealthUI, checkAllApiKeys, testApiKey.

// Bounded diagnostic for the badge render loop below: one line per session,
// 200-char cap. It changes no control flow, only makes a silently-swallowed
// render failure visible once.
let _badgeRenderLogged = false;

// ── Per-key badge decision — the ONE owner ────────────────────────────
// A reachable key is NOT a funded key: GET /models returns 200 even when the credit balance
// is spent, and the preferred funding signal is a real credit reading from
// the provider's FREE account endpoint (zero tokens burned) — the only thing
// that works for DeepSeek / Moonshot / OpenRouter, which never emit
// x-ratelimit-remaining on GET /models. Both surfaces (the API tab badges
// rendered below, and the Capabilities tab via _quotaBadgeForEntry) read
// this single table. DISPLAY ONLY — routing is still driven by real-call
// failures.
function _quotaLeftText(k) {
  if (k.balanceExhausted === true) return " \u00B7 0 left";
  if (k.balanceText) return " \u00B7 " + k.balanceText + " left";
  const mins = k.quotaResetAt && k.quotaResetAt > Date.now() ? Math.max(1, Math.round((k.quotaResetAt - Date.now()) / 60000)) : 0;
  if (k.quotaExhausted) return " \u00B7 0 left" + (mins ? " \u00B7 reset " + mins + "m" : "");
  if (k.quotaRemaining !== undefined && k.quotaRemaining !== null && k.quotaRemaining !== "") return " \u00B7 " + k.quotaRemaining + " left";
  if (k.retryAfterAt && k.retryAfterAt > Date.now()) return " \u00B7 retry " + Math.max(1, Math.round((k.retryAfterAt - Date.now()) / 60000)) + "m";
  return "";
}

const _HEALTH_COLORS = { healthy: "#16A34A", degraded: "#D97706", dead: "#DC2626", half_open: "#D97706", unknown: "#9CA3AF" };

function _badgeForHealth(k) {
  const c = _HEALTH_COLORS[k.status] || "#9CA3AF";
  const latency = k.latencyMs ? " \u00B7 " + k.latencyMs + "ms" : "";
  if (k.status === "dead") {
    const mins = k.cooldownUntil ? Math.max(0, Math.round((k.cooldownUntil - Date.now()) / 60000)) : 0;
    return {
      kind: "down",
      display: "inline",
      bg: "#FEF2F2",
      fg: c,
      border: "#FECACA",
      text: (k.errorLabel || k.errorType || "Down") + (mins > 0 ? " \u00B7 retry " + mins + "m" : ""),
      title: k.lastErrorDetail || "",
    };
  }
  if (k.status === "degraded" || k.status === "half_open") {
    return {
      kind: "degraded",
      display: "inline",
      bg: "#FFFBEB",
      fg: c,
      border: "#FDE68A",
      text: k.errorLabel || k.errorType || "Degraded",
      title: k.lastErrorDetail || k.errorType || "",
    };
  }
  if (k.status === "healthy" && (k.quotaExhausted || k.balanceExhausted === true)) {
    // Reachable but out of credit — the case that used to lie.
    return {
      kind: "spent",
      display: "inline",
      bg: "#FFFBEB",
      fg: "#D97706",
      border: "#FDE68A",
      text: "Quota spent" + _quotaLeftText(k),
      title: k.balanceSource
        ? "Key answers GET /models, but the provider\u0027s own balance endpoint reports an empty account (" +
          k.balanceSource +
          ")."
        : "Key responds, but the provider reports no quota remaining.",
    };
  }
  if (k.status === "healthy" && k.balanceExhausted !== true && !k.quotaExhausted && k.quotaRemaining === undefined && !k.balanceSource) {
    // GET /models proves reachability only. If the provider exposes no
    // free credit signal, do not present "Healthy" as funded.
    return {
      kind: "unknown-quota",
      display: "inline",
      bg: "#F8FAFC",
      fg: "#64748B",
      border: "#CBD5E1",
      text: "Quota unknown" + latency,
      title:
        "The key is reachable, but this provider exposes no zero-token credit signal. A real AI call is required to confirm usable quota.",
    };
  }
  if (k.status === "healthy") {
    return { kind: "healthy", display: "inline", bg: "#F0FDF4", fg: c, border: "#BBF7D0", text: "Connected" + latency + _quotaLeftText(k), title: "" };
  }
  return null; // unmapped status → hide the badge
}

// ── API Health Monitor UI ──────────────────────────────────────────────
// r118 debt: was one 100-line renderer (CC 60) — now single-owner helpers below.
function _renderSummaryBar(s) {
  const bar = document.getElementById("api-health-summary");
  const barText = document.getElementById("api-health-text");
  if (!bar || s.total <= 0) return;
  const dots = [];
  if (s.healthy > 0) dots.push('<span style="color:#16A34A;">\u{1F7E2} ' + s.healthy + " connected</span>");
  if (s.degraded > 0) dots.push('<span style="color:#D97706;">\u{1F7E1} ' + s.degraded + " degraded</span>");
  if (s.dead > 0) dots.push('<span style="color:#DC2626;">\u{1F534} ' + s.dead + " down</span>");
  if (s.unknown > 0) dots.push('<span style="color:#9CA3AF;">\u26AA ' + s.unknown + " unchecked</span>");
  const timeAgo = s.lastCheck ? Math.round((Date.now() - s.lastCheck) / 60000) + "m ago" : "never";
  const tone =
    s.dead > 0
      ? { bg: "#FEF2F2", border: "#FECACA", fg: "#991B1B" }
      : s.degraded > 0
        ? { bg: "#FFFBEB", border: "#FDE68A", fg: "#92400E" }
        : { bg: "#F0FDF4", border: "#BBF7D0", fg: "#166534" };
  bar.style.display = "block";
  bar.style.background = tone.bg;
  bar.style.borderColor = tone.border;
  bar.style.color = tone.fg;
  // v3 + dedup: the summary HTML string had TWO owners (barText vs bar) — one now.
  if (barText) barText.innerHTML = _summaryHtml(dots, timeAgo);
  else bar.innerHTML = _summaryHtml(dots, timeAgo);
  // Match button border to bar theme
  const _cBtn = document.getElementById("api-health-check-all-btn");
  if (_cBtn) {
    _cBtn.style.borderColor = tone.border;
    _cBtn.style.color = tone.fg;
  }
}

function _summaryHtml(dots, timeAgo) {
  return "<strong>API Health:</strong> " + dots.join(" \u00B7 ") + ' \u00B7 <span style="opacity:0.7">Last check: ' + timeAgo + "</span>";
}

// keyId contract `provider:<8 hex sha256>`: see api-health-monitor._keyId (2026-09-14). Recompute the fingerprint to map keyId -> slot.
async function _buildIdToIdxMap() {
  const map = new Map();
  try {
    const _keys = typeof apiKeys !== "undefined" && Array.isArray(apiKeys) ? apiKeys : [];
    for (let _i = 0; _i < _keys.length; _i++) {
      const _id = await _keyIdForEntry(_keys[_i]);
      if (_id) map.set(_id, _i);
    }
  } catch (_) {
    /* optional: fingerprint map is a display aid only — badges fall back to legacy ids */
  }
  return map;
}

// Fingerprint hit, else legacy `provider:<index>` id (pre-2026-09-14 state files).
function _badgeSlotFor(k, _idToIdx) {
  if (_idToIdx.has(k.keyId)) return _idToIdx.get(k.keyId);
  return parseInt(String(k.keyId || "").split(":").pop(), 10);
}

function _renderKeyBadges(result, idToIdx) {
  if (!result.keys) return;
  for (const k of result.keys) {
    const idx = _badgeSlotFor(k, idToIdx);
    if (isNaN(idx)) continue;
    const badge = document.getElementById("health-badge-" + idx);
    if (!badge) continue;
    const v = _badgeForHealth(k);
    if (!v) {
      badge.style.display = "none";
      continue;
    }
    badge.style.display = v.display;
    badge.style.background = v.bg;
    badge.style.color = v.fg;
    badge.style.border = "1px solid " + v.border;
    badge.textContent = v.text;
    badge.title = v.title;
  }
}

async function updateApiHealthUI() {
  try {
    // B3 fix: health functions are on window.YOY, not window.electronAPI
    if (!window.YOY?.apiHealthGetStatus) return;
    const result = await window.YOY.apiHealthGetStatus();
    if (!result?.summary) return;
    _renderSummaryBar(result.summary);
    _renderKeyBadges(result, await _buildIdToIdxMap());
  } catch (e) {
    // bounded: first failure only — a frozen badge reads as a stale "Connected" (#2911 convention)
    if (!_badgeRenderLogged) {
      _badgeRenderLogged = true;
      console.warn("[api-keys-health] badge render failed: " + String((e && e.message) || e).slice(0, 200));
    }
  }
}

// ── Key id helper — mirrors api-health-monitor._keyId (provider:sha256(provider:tail8hex)) ──
async function _keyIdForEntry(entry) {
  if (!entry || !entry.key) return null;
  const provider = entry.provider || "unknown";
  try {
    const data = new TextEncoder().encode(provider + ":" + String(entry.key).slice(-12));
    const buf = await crypto.subtle.digest("SHA-256", data);
    const hex = Array.from(new Uint8Array(buf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return provider + ":" + hex.slice(0, 8);
  } catch (_) {
    return null;
  }
}

// ── [2026-11-09 U6 BADGE-HONESTY] Shared quota honesty label ─────────
// Single source for the “configured ≠ funded” warning on BOTH surfaces:
// the API tab health badges render via _badgeForHealth above, and the
// Capabilities tab skill badges (capabilities-skills.js) call THIS
// function, which reads that same decision table. A drained/dead/degraded
// provider can no longer show a plain green badge on the skills surface.
// DISPLAY ONLY — never blocks; routing stays driven by real-call failures.
async function _quotaBadgeForEntry(entry) {
  const e = typeof entry === "string" ? { key: entry } : entry;
  if (!e || !e.key) return null;
  const keyId = await _keyIdForEntry(e);
  if (!keyId || !window.YOY?.apiHealthGetStatus) return null;
  let result;
  try {
    result = await window.YOY.apiHealthGetStatus();
  } catch (_) {
    return null;
  }
  const health = (result?.keys || []).find((k) => k.keyId === keyId) || null;
  const v = health && _badgeForHealth(health);
  return v && (v.kind === "down" || v.kind === "degraded" || v.kind === "spent") ? { kind: v.kind, text: v.text, title: v.title } : null;
}
window._quotaBadgeForEntry = _quotaBadgeForEntry;

// ── Test one key now — real ping, bypasses cooldown ────────────────
async function testApiKey(index) {
  const entry = typeof apiKeys !== "undefined" && Array.isArray(apiKeys) ? apiKeys[index] : null;
  if (!entry) return;
  const btn = document.getElementById("ap-test-" + index);
  const badge = document.getElementById("health-badge-" + index);
  if (btn) {
    btn.disabled = true;
    btn.textContent = "\u2026";
  }
  if (badge) {
    badge.style.display = "inline";
    badge.style.background = "#EFF6FF";
    badge.style.color = "#1D4ED8";
    badge.style.border = "1px solid #BFDBFE";
    badge.textContent = "Testing\u2026";
  }
  let res = null;
  try {
    if (window.YOY?.apiHealthCheckNow) res = await window.YOY.apiHealthCheckNow({ keyEntry: entry });
    else if (badge)
      badge.textContent =
        (typeof window.t === "function" && window.t("api_health_unavailable", "Health monitor unavailable")) ||
        "Health monitor unavailable";
  } catch (e) {
    if (badge) badge.textContent = "Test failed";
  }
  if (btn) {
    btn.disabled = false;
    btn.textContent = "Test";
  }
  if (res && !res.keyId && badge) badge.textContent = res.error || "No result";
  await updateApiHealthUI();
}

// Single owner of the Check All button label (was inlined twice below).
function _checkAllLabel() {
  return (typeof window.t === "function" && window.t("api_check_all_now", "Check All Now")) || "Check All Now";
}

// ── Check All Now — manual health check trigger ────────────────────
async function checkAllApiKeys() {
  const btn = document.getElementById("api-health-check-all-btn");
  if (!btn) return;
  if (btn.disabled) return; // Already checking
  btn.disabled = true;
  btn.textContent = "Checking...";
  try {
    if (window.YOY?.apiHealthCheckAll) {
      await window.YOY.apiHealthCheckAll();
    }
    // Wait a moment for the health monitor to process, then refresh UI
    setTimeout(() => {
      updateApiHealthUI();
      btn.disabled = false;
      btn.textContent = _checkAllLabel();
    }, 2000);
  } catch (_) {
    btn.disabled = false;
    btn.textContent = _checkAllLabel();
  }
}

const _apiHealthPollTimer = setInterval(updateApiHealthUI, 30000);
if (_apiHealthPollTimer && _apiHealthPollTimer.unref) _apiHealthPollTimer.unref(); // AME W1109: bind handle — 30s UI poll must not pin renderer teardown
const _origRenderApiKeys = renderApiKeys;
renderApiKeys = () => {
  _origRenderApiKeys();
  setTimeout(updateApiHealthUI, 500);
};

if (window.YOY?.onApiHealthChange) {
  window.YOY.onApiHealthChange(() => updateApiHealthUI());
}

// ── Load-order fix: these functions live HERE, so the window exports must
// happen HERE too. api-keys.js used to export them before this file had loaded,
// which threw "checkAllApiKeys is not defined" and aborted the rest of that file.
window.checkAllApiKeys = checkAllApiKeys;
window.updateApiHealthUI = updateApiHealthUI;
window.testApiKey = testApiKey;
