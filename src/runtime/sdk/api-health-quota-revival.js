/**
 * api-health-quota-revival — a REAL chat probe that can lift a quota/billing lock.
 *
 * WHY (Boss directive 2026-12-07):
 *   The user's key list is a pure preference order: key #1 first, #2 next, and so on. That part
 *   already works. What was missing is the way BACK: once #1 cooled down, nothing ever proved it
 *   was healthy again, so the fleet stayed on a worse key for hours after the quota reset.
 *   Boss: "regular check whether key 1 works again; if it works, jump back to key 1".
 *
 * WHY NOT GET /models:
 *   A /models ping answers 200 while chat is still quota-blocked — that is the exact trap the
 *   2026-09-18 note in api-health-monitor.js warns about. Only a real chat call is evidence.
 *   This probe sends ONE token (`max_tokens: 1`) so the check costs effectively nothing, and it
 *   only ever runs for a key that is ALREADY locked out — never as a per-turn cost.
 *
 * NEVER SPECULATE about accounts: this module knows nothing about who owns a key. It asks one
 * question — "does this key answer a chat request right now?" — and reports the answer.
 *
 * Contract:
 *   probeQuotaRevival({provider, apiKey, model, baseURL, fetchImpl, timeoutMs})
 *     → { ok: true,  latencyMs, status }                      key answers chat → lift the lock
 *     → { ok: false, stillLocked: true, reason, status }      quota/billing/identity still blocks
 *     → { ok: false, unknown: true, reason }                  network/5xx/unsupported: change NOTHING
 *
 * No module-level mutable state. Deps: globalThis.fetch / AbortController / setTimeout only.
 */

"use strict";

// OpenAI-compatible chat surfaces. `provider` in config may carry an ordinal suffix
// ("zai-coding-2") or a slash ("openai/gpt-4.1") — normalise before matching.
const OPENAI_COMPATIBLE_BASE = {
  openai: "https://api.openai.com/v1",
  zai: "https://open.bigmodel.cn/api/paas/v4",
  "zai-coding": "https://api.z.ai/api/coding/paas/v4",
  deepseek: "https://api.deepseek.com/v1",
  qwen: "https://coding-intl.dashscope.aliyuncs.com/v1",
  stepfun: "https://api.stepfun.ai/step_plan/v1",
  minimax: "https://api.minimax.io/v1",
};

/** "zai-coding-2" → "zai-coding"; "OpenAI/gpt-4.1" → "openai" */
function normaliseProvider(provider) {
  return String(provider || "")
    .trim()
    .toLowerCase()
    .split("/")[0]
    .replace(/-\d+$/, "");
}

function _baseFor(provider, baseURL) {
  if (baseURL) return String(baseURL).replace(/\/+$/, "");
  return OPENAI_COMPATIBLE_BASE[provider] || null;
}

async function _post(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = Date.now();
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    return { res, latencyMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
}

async function _readBody(res) {
  try {
    const text = await res.text();
    return String(text || "").substring(0, 400);
  } catch (_e) {
    // body is only used for the reason string; a stream that dies here must not fail the probe
    return "";
  }
}

function _classify(status, body) {
  if (status >= 200 && status < 300) return { ok: true };
  if (status === 429 || status === 402) {
    return { ok: false, stillLocked: true, reason: "quota-or-billing (" + status + ")" };
  }
  if (status === 401 || status === 403) {
    return { ok: false, stillLocked: true, reason: "identity (" + status + ")" };
  }
  if (status === 400 || status === 404) {
    // The key answered — the request shape/model is what it disliked. Not evidence of a lock,
    // but also not proof chat works; leave the record untouched.
    return { ok: false, unknown: true, reason: "request-shape (" + status + "): " + body.slice(0, 120) };
  }
  return { ok: false, unknown: true, reason: "http-" + status };
}

/**
 * One minimal chat call. Never throws.
 */
async function probeQuotaRevival(opts = {}) {
  const provider = normaliseProvider(opts.provider);
  const apiKey = opts.apiKey || "";
  const model = opts.model || "";
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 8000;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;

  if (!apiKey || !model) return { ok: false, unknown: true, reason: "missing-key-or-model" };
  if (typeof fetchImpl !== "function") return { ok: false, unknown: true, reason: "no-fetch" };

  let url;
  let init;

  const prompt = [{ role: "user", content: "hi" }];

  if (provider === "anthropic") {
    url = "https://api.anthropic.com/v1/messages";
    init = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({ model, max_tokens: 1, messages: prompt }),
    };
  } else if (provider === "google") {
    url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent";
    init = {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({ contents: [{ parts: [{ text: "hi" }] }], generationConfig: { maxOutputTokens: 1 } }),
    };
  } else {
    // Every other supported provider speaks the OpenAI chat surface.
    const base = _baseFor(provider, opts.baseURL);
    if (!base) return { ok: false, unknown: true, reason: "unsupported-provider:" + provider };
    url = base + "/chat/completions";
    init = {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + apiKey },
      body: JSON.stringify({ model, messages: prompt, max_tokens: 1, stream: false }),
    };
  }

  let res;
  let latencyMs;
  try {
    ({ res, latencyMs } = await _post(fetchImpl, url, init, timeoutMs));
  } catch (err) {
    const name = err && err.name;
    return {
      ok: false,
      unknown: true,
      reason: name === "AbortError" ? "timeout" : "network: " + ((err && err.message) || name || "?"),
    };
  }

  const verdict = _classify(res.status, await _readBody(res));
  return { ...verdict, latencyMs, status: res.status };
}

/**
 * When is the next revival probe due for a locked key?
 *
 * Boss: "每過一段時間都去 check 下第二、第一會唔會 work 返". So:
 *   - nothing is due while the provider's own reset time (quotaResetAt) is still in the future;
 *   - after it passes, probe with a 10-minute gap that doubles on each miss, capped at 60 minutes.
 * Pure: takes the health record and now, returns {due, gapMs}.
 */
const PROBE_BASE_GAP_MS = 10 * 60 * 1000;
const PROBE_MAX_GAP_MS = 60 * 60 * 1000;

function revivalDue(health, now = Date.now()) {
  if (!health) return { due: false, gapMs: PROBE_BASE_GAP_MS };
  const fails = Number(health.revivalProbeFails || 0);
  const gapMs = Math.min(PROBE_BASE_GAP_MS * Math.pow(2, Math.min(fails, 3)), PROBE_MAX_GAP_MS);

  const resetAt = Number(health.quotaResetAt || 0);
  const cooldownUntil = Number(health.cooldownUntil || 0);
  // The earliest point at which the provider says it might work again.
  const gate = Math.max(0, Math.min(resetAt || Infinity, cooldownUntil || Infinity));
  const opensAt = Number.isFinite(gate) ? gate : 0;
  if (now < opensAt) return { due: false, gapMs };

  const last = Number(health.lastRevivalProbe || 0);
  if (last && now - last < gapMs) return { due: false, gapMs };
  return { due: true, gapMs };
}

module.exports = { probeQuotaRevival, revivalDue, normaliseProvider, PROBE_BASE_GAP_MS, PROBE_MAX_GAP_MS };
