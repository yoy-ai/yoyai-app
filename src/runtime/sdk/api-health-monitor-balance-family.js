/**
 * APIHealthMonitor — provider balance/credit probe family (Brian, 2026-11-08)
 *
 * WHY THIS EXISTS
 * ---------------
 * The 2026-11-08 QUOTA-VISIBILITY fix read `x-ratelimit-remaining` from the
 * free GET /models ping. That header is only emitted by a handful of providers
 * (OpenAI-compatible rate-limit accounts). DeepSeek, Moonshot/Kimi, OpenRouter,
 * Z.AI coding plans and most others DO NOT send it on /models — so a key with a
 * completely drained credit balance still rendered as a green "Healthy" badge.
 * Boss: "if it has no quota, can we detect it? without sending messages /
 * without wasting tokens".
 *
 * HOW IT STAYS ZERO-TOKEN
 * -----------------------
 * Every probe below is a plain GET against a provider-published *account*
 * endpoint. None of them generate completions, so none of them consume tokens
 * or credit. The call is also failure-safe: any non-200, any parse error, any
 * timeout returns null and the UI simply shows nothing (never a false "funded").
 *
 * DISPLAY ONLY
 * ------------
 * These fields NEVER influence key selection. Routing still learns from real
 * call failures. A wrong/absent balance reading can therefore never stall a turn
 * or hide a working key — it can only make the badge more honest.
 *
 * ctx contract
 *   IN  : `this` must expose opts.checkTimeoutMs
 *   OUT : { balanceText, balanceValue, currency, exhausted, funded, source }
 *         or null when the provider publishes no free balance endpoint.
 */

const logger = require("../logger.js"); // observability: fetch failures must leave a trail

// Re-usable fetch wrapper — always resolves, never throws.
async function _balFetch(url, headers, signal, timeoutMs) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs || 5000);
  const onAbort = () => ctl.abort();
  if (signal) signal.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(url, { headers, signal: ctl.signal });
    const text = await res.text().catch(() => "");
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch (_parseErr) {
      // Observability: non-JSON body (HTML error page, empty gateway reply) used
      // to degrade to null silently; log a short sample so the provider's answer
      // is diagnosable. Truncate hard — never log headers (they carry the key).
      logger.debug(
        "[APIHealthMonitor] balance probe body not JSON:",
        String(url),
        JSON.stringify(String(text).slice(0, 120)),
      );
      body = null;
    }
    return { status: res.status, ok: res.ok, body, text };
  } catch (_fetchErr) {
    // Observability: status 0 used to vanish with zero trail — a persistently
    // unreachable balance endpoint was indistinguishable from "unsupported".
    // Never log headers (they carry the API key); URL alone is safe.
    logger.debug(
      "[APIHealthMonitor] balance probe fetch failed:",
      String(url),
      _fetchErr && _fetchErr.name === "AbortError" ? "timeout/abort" : (_fetchErr && _fetchErr.message) || String(_fetchErr),
    );
    return { status: 0, ok: false, body: null, text: "" };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onAbort);
  }
}

function _fmtMoney(v, currency) {
  // Number(null) === 0 and Number("") === 0 — both would render a fake "$0.00"
  // for an UNKNOWN balance. Guard the raw value before coercing.
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  const cur = (currency || "").toUpperCase();
  const sym = cur === "USD" || cur === "" ? "$" : cur === "CNY" ? "\u00A5" : cur + " ";
  const abs = Math.abs(n);
  const digits = abs > 0 && abs < 1 ? 3 : 2;
  return sym + n.toFixed(digits);
}

function _pack(value, currency, source, extra) {
  const n = Number(value);
  const exhausted = Number.isFinite(n) ? n <= 0 : null;
  return Object.assign(
    {
      balanceValue: Number.isFinite(n) ? n : null,
      currency: currency || null,
      balanceText: Number.isFinite(n) ? _fmtMoney(n, currency) : null,
      exhausted,
      funded: exhausted === null ? null : !exhausted,
      source,
      checkedAt: Date.now(),
    },
    extra || {},
  );
}

// ── DeepSeek — GET /user/balance (free, documented) ──────────────
async function _balDeepSeek(apiKey, signal, timeoutMs) {
  const r = await _balFetch(
    "https://api.deepseek.com/user/balance",
    { Authorization: "Bearer " + apiKey },
    signal,
    timeoutMs,
  );
  if (!r.ok || !r.body) return null;
  const infos = Array.isArray(r.body.balance_infos) ? r.body.balance_infos : [];
  const first = infos[0] || null;
  if (!first) {
    // is_available:false with no balance rows also means drained
    if (r.body.is_available === false) return _pack(0, "CNY", "deepseek:/user/balance");
    return null;
  }
  return _pack(first.total_balance, first.currency || "CNY", "deepseek:/user/balance", {
    detail: { granted: first.granted_balance, toppedUp: first.topped_up_balance },
  });
}

// ── Moonshot / Kimi — GET /users/me/balance (free) ──────────────
async function _balMoonshot(apiKey, keyEntry, signal, timeoutMs) {
  const bases = [];
  if (keyEntry && keyEntry.baseURL) bases.push(String(keyEntry.baseURL).replace(/\/+$/, ""));
  bases.push("https://api.moonshot.ai/v1", "https://api.moonshot.cn/v1");
  for (const base of bases) {
    const r = await _balFetch(
      base.replace(/\/v1$/, "") + "/v1/users/me/balance",
      { Authorization: "Bearer " + apiKey },
      signal,
      timeoutMs,
    );
    if (r.ok && r.body) {
      const d = r.body.data || r.body;
      const v =
        d.available_balance !== undefined
          ? d.available_balance
          : d.cash_balance !== undefined
            ? Number(d.cash_balance) + Number(d.voucher_balance || 0)
            : undefined;
      if (v !== undefined) return _pack(v, "CNY", "moonshot:/users/me/balance", { detail: d });
    }
  }
  return null;
}

// ── OpenRouter — GET /credits (free) ────────────────────────────
async function _balOpenRouter(apiKey, signal, timeoutMs) {
  const r = await _balFetch(
    "https://openrouter.ai/api/v1/credits",
    { Authorization: "Bearer " + apiKey },
    signal,
    timeoutMs,
  );
  if (!r.ok || !r.body) return null;
  const d = r.body.data || r.body;
  const total = Number(d.total_credits);
  const used = Number(d.total_usage);
  if (!Number.isFinite(total)) return null;
  const remaining = Number.isFinite(used) ? total - used : total;
  return _pack(remaining, "USD", "openrouter:/credits", {
    detail: { total, used },
  });
}

/**
 * Probe a provider's free balance endpoint.
 * @returns {Promise<object|null>} packed balance, or null when unsupported.
 */
async function _probeBalance(provider, apiKey, keyEntry, signal) {
  const p = String(provider || "").toLowerCase();
  const timeoutMs = this && this.opts ? this.opts.balanceTimeoutMs || 6000 : 6000;
  try {
    switch (p) {
      case "deepseek":
        return await _balDeepSeek(apiKey, signal, timeoutMs);
      case "moonshot":
      case "kimi":
        return await _balMoonshot(apiKey, keyEntry, signal, timeoutMs);
      case "openrouter":
        return await _balOpenRouter(apiKey, signal, timeoutMs);
      default:
        return null;
    }
  } catch (_) {
    return null;
  }
}

module.exports = {
  _probeBalance,
  _balDeepSeek,
  _balMoonshot,
  _balOpenRouter,
  _balFetch,
  _fmtMoney,
};
