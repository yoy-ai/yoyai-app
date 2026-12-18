/**
 * captcha-solver-tier.js — [BU-gap U6] G1 captcha solver tier (additive)
 * BU mirror: repl/captcha.py bounded 95s solve window.
 * Default OFF. Opt-in via env. Tier "human" = existing pause-modal flow.
 * Key NEVER in URLs, returns, or error text (POST body only, redacted).
 */

const SOLVE_WINDOW_S = 95;
const POLL_INTERVAL_MS = 2000;
// [2026-11-29 Charles] Per-request HTTP bound. A stalled solver peer must never
// hang the solve loop past its own window; fetch() never rejects on a dead
// socket, so every request carries an abort budget (W49 fetch-timeout ratchet).
const REQUEST_TIMEOUT_MS = 15000;

const PROVIDERS = {
  "2captcha": { submit: "https://2captcha.com/in.php", poll: "https://2captcha.com/res.php" },
  capsolver: { submit: "https://api.capsolver.com/createTask", poll: "https://api.capsolver.com/getTaskResult" },
};

// [U6 2026-11-29] config-first injection: the main process wires this to the
// persisted Settings → Security card state (config.security.captchaSolver).
// UI value WINS; env vars stay the headless fallback. Provider is whitelisted
// here — anything outside PROVIDERS never reaches the network.
let _configProvider = null;
function __setConfigProvider(fn) {
  _configProvider = typeof fn === "function" ? fn : null;
}

function _configFirstSettings() {
  if (typeof _configProvider !== "function") return null;
  let cfg = null;
  try {
    cfg = _configProvider();
  } catch (_e) {
    return null;
  }
  if (!cfg || typeof cfg !== "object") return null;
  return cfg;
}

function getCaptchaSolverConfig() {
  const cfg = _configFirstSettings();
  if (cfg) {
    const provider = String(cfg.provider || "")
      .trim()
      .toLowerCase();
    const key = String(cfg.key || "");
    const supported = Object.prototype.hasOwnProperty.call(PROVIDERS, provider);
    const enabled = Boolean(cfg.enabled && provider && key && supported);
    return {
      enabled,
      tier: enabled ? "solver" : "human",
      provider: enabled ? provider : "",
      keyConfigured: Boolean(key),
      solveWindowS: SOLVE_WINDOW_S,
    };
  }
  const provider = String(process.env.YOY_CAPTCHA_SOLVER || "")
    .trim()
    .toLowerCase();
  const key = process.env.YOY_CAPTCHA_SOLVER_KEY;
  const supported = Object.prototype.hasOwnProperty.call(PROVIDERS, provider);
  const enabled = Boolean(provider && key && supported);
  return {
    enabled,
    tier: enabled ? "solver" : "human",
    provider: enabled ? provider : "",
    keyConfigured: Boolean(key),
    solveWindowS: SOLVE_WINDOW_S,
  };
}

const __testHooks = {
  _fetcher: null,
  _pollDelayMs: null,
  setFetcher(fn) {
    this._fetcher = fn;
  },
  setPollDelayMs(v) {
    this._pollDelayMs = v;
  },
};

function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function safeFetch(url, options) {
  try {
    if (typeof fetch !== "function") return null;
    const opts = Object.assign({}, options);
    if (!opts.signal) opts.signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    return await fetch(url, opts);
  } catch (_e) {
    return null;
  }
}

function isHcaptcha(detection) {
  return (
    String((detection && detection.type) || "")
      .toLowerCase()
      .indexOf("hcaptcha") >= 0
  );
}

/* Key goes in the POST body, never the URL. */
function buildSubmitRequest(provider, key, detection) {
  const p = PROVIDERS[provider];
  const sitekey = String((detection && detection.sitekey) || "");
  const pageurl = String((detection && detection.pageurl) || "");
  if (provider === "capsolver") {
    const taskType = isHcaptcha(detection) ? "HCaptchaTaskProxyLess" : "RecaptchaV2TaskProxyLess";
    return {
      url: p.submit,
      options: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientKey: key, task: { type: taskType, websiteURL: pageurl, websiteKey: sitekey } }),
      },
    };
  }
  const method = isHcaptcha(detection) ? "hcaptcha" : "userrecaptcha";
  return {
    url: p.submit,
    options: { method: "POST", body: new URLSearchParams({ key, method, sitekey, pageurl, json: "1" }) },
  };
}

function buildPollRequest(provider, key, submitPayload) {
  const p = PROVIDERS[provider];
  if (provider === "capsolver") {
    return {
      url: p.poll,
      options: {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ clientKey: key, taskId: String((submitPayload && submitPayload.taskId) || "") }),
      },
    };
  }
  const id = String((submitPayload && submitPayload.request) || "");
  return { url: p.poll, options: { method: "POST", body: new URLSearchParams({ key, action: "get", id, json: "1" }) } };
}

function extractToken(payload) {
  if (!payload || typeof payload !== "object") return "";
  if (typeof payload.request === "string") return payload.request;
  if (payload.solution && typeof payload.solution.token === "string") return payload.solution.token;
  return "";
}

function isUnsolvable(payload) {
  return Boolean(
    payload && payload.status === 0 && String(payload.request || "").toUpperCase() === "CAPTCHA_UNSOLVABLE",
  );
}

async function solveCaptcha(detection) {
  const cfg = getCaptchaSolverConfig();
  if (!cfg.enabled) {
    const provider = String(process.env.YOY_CAPTCHA_SOLVER || "")
      .trim()
      .toLowerCase();
    const supported = Object.prototype.hasOwnProperty.call(PROVIDERS, provider);
    if (provider && !supported) return { tier: "human", action: "pause-for-user", reason: "provider-not-supported" };
    return { tier: "human", action: "pause-for-user" };
  }
  if (!detection || !detection.detected) {
    return { tier: "human", action: "pause-for-user", reason: "no-detection" };
  }
  const cfgKey = _configFirstSettings();
  const key = (cfgKey && String(cfgKey.key || "")) || process.env.YOY_CAPTCHA_SOLVER_KEY || "";
  const expiresAt = Date.now() + SOLVE_WINDOW_S * 1000;
  try {
    const fetcher = __testHooks._fetcher || safeFetch;
    const submitReq = buildSubmitRequest(cfg.provider, key, detection);
    const submitRes = await fetcher(submitReq.url, submitReq.options);
    if (!submitRes || !submitRes.ok) {
      return { tier: "human", reason: "solver-failed", provider: cfg.provider };
    }
    const submitPayload = await submitRes.json();
    let first = true;
    while (Date.now() < expiresAt) {
      if (!first) {
        await delay(__testHooks._pollDelayMs != null ? __testHooks._pollDelayMs : POLL_INTERVAL_MS);
      }
      first = false;
      const pollReq = buildPollRequest(cfg.provider, key, submitPayload);
      const pollRes = await fetcher(pollReq.url, pollReq.options);
      if (!pollRes || !pollRes.ok) {
        return { tier: "human", reason: "solver-failed", provider: cfg.provider };
      }
      const payload = await pollRes.json();
      const token = extractToken(payload);
      if (payload && payload.status === 1 && token) {
        return { tier: "solver", solved: true, token, provider: cfg.provider };
      }
      if (isUnsolvable(payload)) {
        return { tier: "human", reason: "solver-unsolvable", provider: cfg.provider };
      }
    }
    return { tier: "human", reason: "solver-timeout", provider: cfg.provider };
  } catch (_e) {
    return { tier: "human", reason: "solver-failed", provider: cfg.provider };
  }
}

module.exports = { getCaptchaSolverConfig, solveCaptcha, SOLVE_WINDOW_S, __testHooks, __setConfigProvider };
