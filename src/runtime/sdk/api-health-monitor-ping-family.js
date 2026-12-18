/**
 * APIHealthMonitor — provider ping family (verbatim extraction, AME C571)
 *
 * Extracted byte-for-byte from src/runtime/sdk/api-health-monitor.js (former L582-L745).
 * The host mixes these onto APIHealthMonitor.prototype via Object.assign, so `this`
 * is always the live monitor instance — scope is identical to class-method scope.
 *
 * ctx contract
 *   IN  : `this` must expose opts.checkTimeoutMs (set by the host constructor)
 *   OUT : { success: true } on a reachable provider, or a thrown Error carrying
 *         .status / .headers, consumed by the host's _classifyError.
 * No module-level state. Deps: global fetch / AbortController / setTimeout only.
 *
 * All pings use GET /models — ZERO token burn.
 */

// ── Single owner: "response is not ok" -> tagged Error ───────────
// ROOT CAUSE this exists: six ping arms (OpenAI, Anthropic, Google, ZAI, Qwen,
// StepFun) re-derived this identical 5-line tail inline, so the error contract the
// host's _classifyError consumes — err.status MUST be the HTTP status and
// err.headers the rate-limit snapshot — had six independent places to drift out of
// sync. MiniMax's arm differed ONLY in where the message text comes from (JSON
// body), so the message is the parameter rather than a second copy of the tail.

function _taggedError(res, message) {
  const e = new Error(message);
  e.status = res.status;
  e.headers = this._extractHeaders(res);
  return e;
}

async function _throwForResponse(res) {
  const t = await res.text().catch(() => "");
  throw this._taggedError(res, t.substring(0, 200));
}

// ── Provider pings (ALL use GET /models — ZERO token burn) ───────

async function _pingProvider(provider, apiKey, keyEntry) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), this.opts.checkTimeoutMs);
  try {
    switch (provider) {
      case "openai":
        return await this._pingOpenAI(apiKey, controller.signal);
      case "anthropic":
        return await this._pingAnthropic(apiKey, controller.signal);
      case "google":
        return await this._pingGoogle(apiKey, controller.signal);
      case "minimax":
        return await this._pingMiniMax(apiKey, controller.signal);
      case "zai":
      case "glm":
      case "zai-coding":
        return await this._pingZAI(apiKey, keyEntry, controller.signal);
      case "zhipu":
      case "zai-cn": {
        // GET open.bigmodel.cn/api/paas/v4/models. Was an inline fetch passing a bare
        // `signal` that nothing defined -> ReferenceError, so the probe never ran.
        return await this._pingBearerModels(apiKey, keyEntry, controller.signal, "https://open.bigmodel.cn/api/paas/v4");
      }
      case "qwen-coding":
      case "qwen-coding-cn":
        return await this._pingQwen(keyEntry, controller.signal);
      case "stepfun-plan":
        return await this._pingStepFun(apiKey, controller.signal);
      case "deepseek":
        // [2026-11-18] explicit ping — DeepSeek has no entry in the provider
        // table and entries carry no baseURL, so it fell to _pingGeneric's
        // "No baseURL — can't ping, assume OK" path: an INVALID key rendered
        // healthy forever (verified live on the Windows fleet: 401 from
        // api.deepseek.com while the badge showed green, 0ms passes for days).
        return await this._pingDeepSeek(apiKey, keyEntry, controller.signal);
      default:
        return await this._pingGeneric(provider, apiKey, keyEntry, controller.signal);
    }
  } finally {
    clearTimeout(timeout);
  }
}

async function _pingOpenAI(apiKey, signal) {
  return await this._pingBearerModels(apiKey, null, signal, "https://api.openai.com/v1");
}

async function _pingAnthropic(apiKey, signal) {
  const res = await fetch("https://api.anthropic.com/v1/models", {
    headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    signal,
  });
  if (res.ok) return { success: true, headers: this._extractHeaders(res) };
  return await this._throwForResponse(res);
}

async function _pingGoogle(apiKey, signal) {
  const res = await fetch("https://generativelanguage.googleapis.com/v1/models?key=" + apiKey, { signal });
  if (res.ok) return { success: true, headers: this._extractHeaders(res) };
  return await this._throwForResponse(res);
}

// FIXED: MiniMax now uses GET /v1/models (free) instead of POST chatcompletion_pro (token-burning)
async function _pingMiniMax(apiKey, signal) {
  const res = await fetch("https://api.minimax.io/v1/models", {
    headers: { Authorization: "Bearer " + apiKey },
    signal,
  });
  if (res.ok) return { success: true, headers: this._extractHeaders(res) };
  const body = await res.json().catch(() => ({}));
  const errMsg = body?.error?.message || body?.base_resp?.status_msg || "HTTP " + res.status;
  throw this._taggedError(res, errMsg);
}

// Single owner: "GET <base>/models with a bearer token". Five arms (openai, zai,
// zhipu/zai-cn, qwen, stepfun) each rebuilt this tail; the zhipu copy passed a
// `signal` that was not in scope, so it threw before it could fetch.
async function _pingBearerModels(token, keyEntry, signal, fallbackBase) {
  const baseURL = keyEntry?.baseURL || fallbackBase;
  const res = await fetch(baseURL.replace(/\/+$/, "") + "/models", {
    headers: { Authorization: "Bearer " + token },
    signal,
  });
  if (res.ok) return { success: true, headers: this._extractHeaders(res) };
  return await this._throwForResponse(res);
}

async function _pingZAI(apiKey, keyEntry, signal) {
  return await this._pingBearerModels(apiKey, keyEntry, signal, "https://api.z.ai/api/coding/paas/v4/");
}

async function _pingQwen(keyEntry, signal) {
  return await this._pingBearerModels(keyEntry?.key || "", keyEntry, signal, "https://coding-intl.dashscope.aliyuncs.com/v1");
}

async function _pingStepFun(apiKey, signal) {
  return await this._pingBearerModels(apiKey, null, signal, "https://api.stepfun.ai/step_plan/v1");
}

async function _pingGeneric(provider, apiKey, keyEntry, signal) {
  const baseURL = keyEntry?.baseURL;
  if (baseURL) {
    try {
      const res = await fetch(baseURL.replace(/\/+$/, "") + "/models", {
        headers: { Authorization: "Bearer " + apiKey },
        signal,
      });
      if (res.ok) return { success: true, headers: this._extractHeaders(res) };
      throw this._taggedError(res, "HTTP " + res.status);
    } catch (err) {
      // /models endpoint might not exist for custom/local providers — treat connection success as OK
      if (err.status) throw err;
      // Connection itself failed — that's a real error
      const e = new Error(err.message);
      e.status = 0;
      throw e;
    }
  }
  // No baseURL — can't ping, assume OK
  return { success: true };
}

// ── Extract rate-limit headers from response ─────────────────────

function _extractHeaders(res) {
  if (!res?.headers) return null;
  try {
    return {
      "x-ratelimit-remaining": res.headers.get("x-ratelimit-remaining"),
      "x-ratelimit-reset": res.headers.get("x-ratelimit-reset"),
      "retry-after": res.headers.get("retry-after"),
    };
  } catch (_) {
    return null;
  }
}

async function _pingDeepSeek(apiKey, keyEntry, signal) {
  // OpenAI-compatible surface; a 401 here is the ground truth the badge needs.
  const baseURL = keyEntry?.baseURL || "https://api.deepseek.com";
  const res = await fetch(baseURL.replace(/\/+$/, "") + "/models", {
    headers: { Authorization: "Bearer " + apiKey },
    signal,
  });
  if (res.ok) return { success: true, headers: this._extractHeaders(res) };
  return await this._throwForResponse(res);
}

module.exports = {
  _pingProvider,
  _taggedError,
  _throwForResponse,
  _pingOpenAI,
  _pingAnthropic,
  _pingGoogle,
  _pingMiniMax,
  _pingBearerModels,
  _pingZAI,
  _pingQwen,
  _pingStepFun,
  _pingDeepSeek,
  _pingGeneric,
  _extractHeaders,
};
