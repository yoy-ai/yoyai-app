/**
 * [AME C275] Extracted verbatim from agent.js (_runInner phase-1, L832-848) —
 * lifecycle pre-flight for local AI providers (ollama, lmstudio, jan, llamacpp).
 * Pattern follows C273 security-telemetry.js: module returns a result object;
 * the call-site decides whether to return (early-return control flow preserved).
 *
 * [AMEND 2026-11-23, row A6 test-infra:local-provider-11434-orphan-mock]
 * ROOT CAUSE: lifecycle.ensure() only proves PORT LIVENESS — `_ping(healthUrl)`
 * returns `res.ok` for ANY process holding the port. A mock, or a provider whose
 * account is quota-dead, therefore satisfied preflight with `{ready:true}` and
 * the user only discovered the problem mid-answer ("insufficient_quota 429"),
 * after the run had already started and burned a turn.
 * FIX: after liveness passes, probe the provider's OWN API surface once and fail
 * closed on a definitive auth/quota answer (401/402/403/429). Network errors and
 * 5xx do NOT fail closed: liveness is already proven and a blip must not block a
 * provider that is actually up.
 */
const lifecycle = require("../lifecycle");
const { LOCAL_AI_PROVIDERS } = require("../lifecycle");
const logger = require("../logger");

const DISPLAY_NAME = { ollama: "Ollama", lmstudio: "LM Studio", jan: "Jan", llamacpp: "llama.cpp" };

// Real API surface per provider (not the health URL). llamacpp is deliberately
// absent: its port comes from user config, so a fixed probe URL would be wrong.
const API_PROBE_URL = {
  ollama: "http://localhost:11434/api/tags",
  lmstudio: "http://localhost:1234/v1/models",
  jan: "http://localhost:1337/v1/models",
};

// Answers that mean "this provider will reject every request" — not transient.
const DEFINITIVE_REJECT = new Set([401, 402, 403, 429]);

async function probeProviderApi(provider, timeoutMs = 2_500) {
  const url = API_PROBE_URL[provider];
  if (!url || typeof fetch !== "function") return { ok: true, skipped: true };
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (DEFINITIVE_REJECT.has(res.status)) return { ok: false, status: res.status };
    return { ok: true, status: res.status };
  } catch {
    return { ok: true, skipped: true };
  }
}

function notAvailableMessage(provider, error) {
  const displayName = DISPLAY_NAME[provider] || provider;
  return [
    `⚠️ ${displayName} is not available.`,
    error,
    "Tip: Add a cloud API key (OpenAI, Google, etc.) in the API Keys tab as a fallback.",
  ].join("\n\n");
}

function rejectMessage(provider, status) {
  const displayName = DISPLAY_NAME[provider] || provider;
  const why =
    status === 429
      ? "it answered 429 (rate limit or exhausted quota)"
      : status === 402
        ? "it answered 402 (payment required)"
        : `it rejected our API call (HTTP ${status})`;
  return [
    `⚠️ ${displayName} is running but cannot serve requests — ${why}.`,
    "YOY checks the provider's own API before a run, so this stops here instead of failing mid-answer.",
    "Tip: fix the provider's account/credits, or add a cloud API key (OpenAI, Google, etc.) in the API Keys tab as a fallback.",
  ].join("\n\n");
}

/**
 * Pure decision step — no I/O, so the contract is unit-testable.
 * @param {string} provider
 * @param {{ready:boolean, external?:boolean, error?:string}} lc  lifecycle.ensure() result
 * @param {{ok:boolean, status?:number, skipped?:boolean}} probe provider API probe result
 */
function evaluatePreflight(provider, lc, probe) {
  // [row OPS/ensure-429-misreported-as-crashed] A provider that answers its own
  // API with a definitive auth/quota rejection is RUNNING, even when lifecycle
  // could not own it: an incumbent holding the port makes our spawned copy exit,
  // so ensure() reports "crashed during startup. Check it is properly
  // installed." That copy sends the user to reinstall a working install while
  // the real cause is the incumbent's account. Report the cause, not the crash.
  if (probe && probe.ok === false && !(lc && lc.ready)) {
    return { ready: false, message: rejectMessage(provider, probe.status), probeStatus: probe.status };
  }
  if (!lc || !lc.ready) {
    return { ready: false, message: notAvailableMessage(provider, lc && lc.error) };
  }
  if (probe && probe.ok === false) {
    return { ready: false, message: rejectMessage(provider, probe.status), probeStatus: probe.status };
  }
  return { ready: true, external: !!lc.external };
}

async function preflightLocalAI(provider, opts = {}) {
  if (!LOCAL_AI_PROVIDERS.has(provider)) return { ready: true, skipped: true };
  const lc = await lifecycle.ensure(provider);
  if (!lc || !lc.ready) {
    console.warn(`[SDK:Agent] ${provider} lifecycle check failed:`, lc && lc.error);
    // Liveness failed — but "failed to start" and "something else owns the port
    // and is rejecting every request" are different user problems. One cheap
    // probe separates them; a network error leaves it as a start failure.
    let deadProbe = null;
    try {
      const p = opts.probeApi ? await opts.probeApi(provider) : await probeProviderApi(provider);
      if (p && p.ok === false) deadProbe = p;
    } catch (err) {
      // Keep the start-failure message; a probe that cannot answer is not a verdict.
      logger.debug(`[SDK:Agent] ${provider} post-failure probe errored: ${err && err.message}`);
      deadProbe = null;
    }
    return evaluatePreflight(provider, lc, deadProbe);
  }

  // Liveness is not capability: prove the provider will actually answer.
  let probe;
  try {
    probe = opts.probeApi ? await opts.probeApi(provider) : await probeProviderApi(provider);
  } catch {
    // A probe that cannot answer is not a verdict (liveness already passed).
    probe = { ok: true, skipped: true };
  }

  const result = evaluatePreflight(provider, lc, probe);
  if (!result.ready) {
    console.warn(`[SDK:Agent] ${provider} is up but rejected the API probe (HTTP ${probe && probe.status})`);
    return result;
  }
  if (!lc.external) logger.debug(`[SDK:Agent] ${provider} started by LifecycleManager ✅`);
  return result;
}

module.exports = { preflightLocalAI, probeProviderApi, evaluatePreflight, rejectMessage };
