// ── Model/API Key Management + Health Monitor IPC Handlers ──────────────────
// Extracted from main.js — Wave 3 Monolith Extraction

const { COMPAT_PROVIDERS, normalizeProviderId } = require("../runtime/sdk/providers-data");
// [deep-audit w55] `logger` was used below without ever being defined. The `typeof` guard stopped the
// ReferenceError, which also guaranteed the debug line NEVER ran — the trace existed only in source. Same logger
// every sibling ipc module uses.
const logger = require("../runtime/logger.js");

// [LAUNCH-READINESS row 837] Single runtime vision owner, exposed to the renderer.
// The capabilities-tab vision badge used to resolve its provider with its own
// key-scan (skDetectAuto) — a DIFFERENT owner from the one the real vision path
// consults (detectVisionProvider). When the two disagree, the badge names a
// provider that will never serve the request. The badge now asks THIS owner via
// "vision-resolve:runtime"; the response never carries raw key bytes.
let _detectVisionProvider = null;
try {
  _detectVisionProvider = require("../tools/vision-client").detectVisionProvider;
} catch (e) {
  console.warn("[model-handlers] vision-client unavailable:", e.message);
}

/**
 * Resolve the /models URL for a discovery request.
 *
 * Order of authority: an explicit baseURL from the caller beats everything. The registry table is a convenience for
 * known providers, not the definition of which providers exist — treating it as the definition is what produced
 * `Unsupported provider: custom` for users who had configured a perfectly good endpoint (launch-backlog row 59).
 */
function _modelsEndpointFor(provider, baseURL, endpoints) {
  const raw = typeof baseURL === "string" ? baseURL.trim() : "";
  if (/^https?:\/\//i.test(raw)) {
    const trimmed = raw.replace(/\/+$/, "");
    return /\/v1$/i.test(trimmed) ? `${trimmed}/models` : `${trimmed}/v1/models`;
  }
  const byId = endpoints[provider];
  if (byId) return byId;
  const canonical = normalizeProviderId(String(provider || "").trim());
  return endpoints[canonical] ?? null;
}

/**
 * Registry fallback for discovery.
 *
 * [2026-12-02 00:45 Charles, ported from Alex's window-sandbox branch alex/fix-model-handlers-probe]
 * `_modelsEndpointFor` correctly refuses to invent an endpoint, but refusing was the END of the path: for every
 * provider with no public /models route — llama-cpp and every localhost/self-hosted setup (those baseURLs are
 * filtered out of the derived table on purpose), plus any provider that answers 404 there — the model dropdown
 * dead-ended on `Unsupported provider: <id>` or `HTTP 404` even though we SHIP that provider's model list in the
 * bundled registry. The registry is not a substitute for discovery; it is what the user should see when discovery
 * is impossible, and it is marked as such (`discoverySource: "registry"`) so nobody mistakes it for a live answer.
 *
 * Returns null (never throws) when the registry knows nothing about the provider, so the caller keeps its original
 * specific error.
 */
function _modelsFromRegistry(provider) {
  try {
    const { getModelsByProvider } = require("../ai/registry-loader");
    const rows = (getModelsByProvider(provider) || []).filter((m) => m && m.modelId);
    if (!rows.length) return null;
    return rows.map((m) => ({
      id: m.modelId,
      label: m.label || m.modelId,
      filterable: false,
      description: m.description || "",
      categories: m.category ? [m.category] : ["chat"],
      chatRole: "primary",
      uiPlacement: { mainApiSelectable: true },
      capabilities: m.capabilities || {},
      limits: { contextWindow: m.contextWindow || null },
      discoverySource: "registry",
    }));
  } catch (e) {
    logger.debug("[fetch-models] registry fallback failed:", String((e && e.message) || e).slice(0, 200));
    return null;
  }
}

/**
 * A key probe has THREE outcomes, and the app used to collapse them into one
 * `valid:false` — which is why a network blip blocked a perfectly good key
 * (Charles, 2026-11-22 22:02; the save gate from #4368 refuses any false).
 *
 *   "rejected"    the provider read the key and refused it (401/403) — a verdict
 *   "unknown"     the probe never got an answer (timeout/DNS/TLS/5xx/429) — NOT a verdict
 *   "unsupported" we have no probe for this provider at all — a verdict, of a
 *                 different kind: the key was never sent anywhere
 *
 * The default is "unknown" on purpose: when we cannot tell, refusing would lock a
 * valid key out of the app (worse, and previously reported as "check your API
 * key", which is actively misleading). A wrong key that slips through fails
 * loudly on first real call; a blocked valid key has no workaround.
 */
const _REJECTED_SIGNALS =
  /(incorrect|invalid|malformed)[^.]{0,20}\bapi[_ -]?key\b|\bapi[_ -]?key\b[^.]{0,20}(invalid|expired|revoked|incorrect)|unauthori[sz]ed|forbidden|authentication failed|\b401\b|\b403\b/i;
const _TRANSIENT_SIGNALS =
  /timeout|timed out|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ECONNABORTED|EPIPE|socket hang up|fetch failed|network|getaddrinfo|certificate|unreachable|aborted|\b(429|5\d\d)\b/i;

function classifyKeyProbeFailure(message) {
  const msg = typeof message === "string" ? message : "";
  if (_REJECTED_SIGNALS.test(msg)) return "rejected";
  if (_TRANSIENT_SIGNALS.test(msg)) return "unknown";
  return "unknown";
}

module.exports = function registerModelHandlers(ipcMain, deps) {
  const { chatWithAI } = deps;
  // [2026-11-29 win#911 port] deps.modelProbe may be the module itself (unit
  // tests, older callers) or a getter function (qa-nerve-zone-registration
  // passes `modelProbe: () => modelProbe` so main.js can inject the real
  // probe after its lazy require). Destructuring ONCE meant `.probeEndpoint`
  // on the getter answered "is not a function" at runtime and silently
  // disabled endpoint probing + probed-limit writes. Resolve at CALL time.
  const _probe = () => (typeof deps.modelProbe === "function" ? deps.modelProbe() : deps.modelProbe);

  // Single owner for the IPC fail envelope — handler catches share one shape;
  // user-facing bytes stay identical (pure substitution, lane d).
  const _ipcFail = (e) => ({ success: false, error: e.message });

  // [W1110] Bounded discovery diagnostics. Three discovery catches used to be
  // bare EMPTY swallows: a non-"not running" failure (bad baseURL, DNS, TLS,
  // 5s timeout) collapsed into the same "not reachable" copy with zero
  // evidence, so a user reporting "Ollama not running" could never be told
  // apart from a broken URL. Warn ONCE per source per process (hot path),
  // keep every user-facing message byte-identical.
  const _discoveryWarned = new Set();
  function _warnDiscoveryOnce(source, err) {
    if (_discoveryWarned.has(source)) return;
    _discoveryWarned.add(source);
    const detail = err && err.message ? err.message : String(err);
    console.warn(
      `[model-handlers] ${source} failed (${detail}) — reporting unreachable until it succeeds; further ${source} failures stay silent.`,
    );
  }

  ipcMain.handle("test-model", async (event, { apiKey, model }) => {
    return await chatWithAI("Hi", apiKey, model || "MiniMax-M2.5");
  });

  // Validate API key - test if key works
  ipcMain.handle("validate-api-key", async (event, { key, provider }) => {
    try {
      // [2026-11-18 Boss] This table had no zai-coding/zhipu entry, so probing a GLM key fell back to a MiniMax model
      // id AND (via api-request) to the OpenAI endpoint — the user saw OpenAI's "Incorrect API key" for a valid key.
      // The resolver knows every provider the registry knows, and refuses the ones it does not.
      const { validationModelFor } = require("../ai/provider-endpoint");
      const model = validationModelFor(provider);
      if (!model) {
        return {
          valid: false,
          kind: "unsupported",
          error:
            `Unknown provider "${provider}" — the key was NOT sent anywhere. ` +
            `Add the provider to src/ai/provider-endpoint.js (or the model registry) and retry.`,
        };
      }
      const result = await chatWithAI("Hi", key, model, null, provider);
      let errorMsg = "Validation failed - please check your API key";
      if (result.success === true) {
        errorMsg = "";
      } else if (typeof result.error === "string" && result.error.length > 0) {
        errorMsg = result.error;
      } else if (result.success === false) {
        errorMsg = "API key validation failed - please check your key";
      }
      return {
        valid: result.success === true,
        kind: result.success === true ? null : classifyKeyProbeFailure(errorMsg),
        error: errorMsg,
      };
    } catch (e) {
      // A throw is never a verdict on the key — we did not hear back.
      return { valid: false, kind: "unknown", error: e.message };
    }
  });

  // ── IPC: API Health Monitor ──────────────────────────────────────────────
  ipcMain.handle("api-health:get-status", async () => {
    const relay = global.chatroomRelay;
    if (!relay?.healthMonitor) return { keys: [], summary: { total: 0, healthy: 0, degraded: 0, dead: 0, unknown: 0 } };
    return {
      keys: Array.from(relay.healthMonitor.getAllStatuses().entries()).map(([k, v]) => ({ keyId: k, ...v })),
      summary: relay.healthMonitor.getSummary(),
    };
  });

  ipcMain.handle("api-health:check-now", async (event, { keyEntry }) => {
    const relay = global.chatroomRelay;
    if (!relay?.healthMonitor) return { error: "Health monitor not available" };
    // user-initiated test - force a real ping even during a money lockdown
    return await relay.healthMonitor.checkKey(keyEntry, { force: true });
  });

  ipcMain.handle("api-health:check-all", async () => {
    const relay = global.chatroomRelay;
    if (!relay?.healthMonitor) return { error: "Health monitor not available" };
    // user-initiated test-all - force real pings even during a money lockdown
    return await relay.healthMonitor.checkAll(undefined, { force: true });
  });

  // [LAUNCH-READINESS row 837] The renderer asks the RUNTIME vision owner
  // (the same resolver the real vision path uses) which provider/model would
  // actually serve a vision request. No raw key bytes cross the bridge.
  ipcMain.handle("vision-resolve:runtime", async (event, { currentProvider } = {}) => {
    const relay = global.chatroomRelay;
    const keys = relay?.config?.apiKeys;
    if (!Array.isArray(keys) || !keys.length || typeof _detectVisionProvider !== "function") return null;
    const resolved = _detectVisionProvider(keys, currentProvider || null);
    if (!resolved) return null;
    return { provider: resolved.provider, model: resolved.model, free: !!resolved.free };
  });

  // ── Helper: extract context length from LM Studio model entry ────────────
  function _extractLMSContext(m) {
    const fields = ["context_length", "max_context_length", "context_window", "n_ctx", "max_model_len"];
    for (const f of fields) {
      if (typeof m[f] === "number" && m[f] > 0) return m[f];
    }
    return null;
  }

  // Fetch models from provider
  ipcMain.handle("fetch-models", async (event, { provider, apiKey, baseURL }) => {
    // ── Local AI providers ──────────────────────────────────────────────────
    if (provider === "ollama") {
      const ollamaBase = (baseURL || "http://localhost:11434").replace(/\/v1\/?$/, "").replace(/\/$/, "");
      try {
        const res = await fetch(`${ollamaBase}/api/tags`, { signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          const data = await res.json();
          const ollamaModels = (data.models || []).map((m) => ({
            id: m.name,
            label: m.name,
            description: m.details?.parameter_size || "Ollama model",
            categories: ["chat"],
            chatRole: "primary",
            uiPlacement: { mainApiSelectable: true },
            capabilities: {},
            limits: { contextWindow: null },
            discoverySource: "ollama-api-tags",
          }));
          return {
            success: true,
            provider: "ollama",
            source: "ollama-api-tags",
            models: ollamaModels,
            buckets: { mainApi: ollamaModels },
          };
        }
      } catch (e) {
        _warnDiscoveryOnce("ollama-discovery", e);
      }
      return {
        success: false,
        error: "Ollama not running or not reachable — start Ollama and try again",
      };
    }

    if (provider === "lmstudio") {
      const lmsBase = (baseURL || "http://localhost:1234/v1").replace(/\/$/, "");
      try {
        const res = await fetch(`${lmsBase}/models`, { signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          const data = await res.json();
          const lmsModels = (data.data || []).map((m) => ({
            id: m.id,
            label: m.id,
            description: "LM Studio loaded model",
            categories: ["chat"],
            chatRole: "primary",
            uiPlacement: { mainApiSelectable: true },
            capabilities: {},
            limits: { contextWindow: _extractLMSContext(m) },
            discoverySource: "lmstudio-v1-models",
          }));
          return {
            success: true,
            provider: "lmstudio",
            source: "lmstudio-v1-models",
            models: lmsModels,
            buckets: { mainApi: lmsModels },
          };
        }
      } catch (e) {
        _warnDiscoveryOnce("lmstudio-discovery", e);
      }
      return {
        success: false,
        error: "LM Studio not running or server not started — enable the server in LM Studio and try again",
      };
    }

    // ── Cloud providers ──────────────────────────────────────────────────────
    // [W235] endpoints DERIVED from COMPAT_PROVIDERS (single owner: src/runtime/sdk/providers-data.js); bespoke ids appended. w235 suite locks the matrix.
    const endpoints = Object.assign(
      Object.fromEntries(
        Object.entries(COMPAT_PROVIDERS)
          .filter(([, e]) => typeof (e && e.baseURL) === "string" && !/^https?:\/\/(localhost|127\.)/.test(e.baseURL))
          .map(([id, e]) => [id, e.baseURL.replace(/\/$/, "") + "/models"]),
      ),
      {
        openai: "https://api.openai.com/v1/models",
        anthropic: "https://api.anthropic.com/v1/models",
        google: "https://generativelanguage.googleapis.com/v1beta/models?key=" + apiKey,
        together: "https://api.together.xyz/v1/models",
      },
    );
    // Direct id wins; else canonicalise via the registry alias owner (z.ai / gemini / llama-cpp …).
    // [2026-11-21 09:20 Charles] A USER-SUPPLIED baseURL MUST WIN. The table above is derived from the static
    // COMPAT_PROVIDERS registry, so a custom OpenAI-compatible endpoint (provider "custom" + the baseURL the user
    // typed in Settings) had no entry at all and the whole listing failed with `Unsupported provider: custom` — the
    // user was told their provider does not exist instead of being shown their own models. Root cause: the lookup
    // treated the registry as the ONLY source of endpoints, when an explicit baseURL is authoritative by definition.
    // A key entry that carries a baseURL is a promise we can reach that endpoint; honour it.
    const endpoint = _modelsEndpointFor(provider, baseURL, endpoints);
    if (!endpoint) {
      // No reachable /models route (localhost/self-hosted providers are filtered out of the derived table, and
      // some providers simply do not publish one). Show the models we ship for that provider rather than telling
      // the user their provider does not exist — the error below stays the last resort, not the first answer.
      const fallback = _modelsFromRegistry(provider);
      if (fallback)
        return {
          success: true,
          models: fallback,
          chatModels: fallback,
          discoverySource: "registry",
          note: "no /models endpoint for this provider",
        };
      return {
        success: false,
        error: `Unsupported provider: ${provider}${baseURL ? " (baseURL given but not a usable http(s) URL)" : ""}`,
      };
    }

    try {
      const res = await fetch(endpoint, {
        headers: apiKey ? { Authorization: "Bearer " + apiKey } : {},
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        const fallback = _modelsFromRegistry(provider);
        if (fallback)
          return {
            success: true,
            models: fallback,
            chatModels: fallback,
            discoverySource: "registry",
            note: `HTTP ${res.status} from ${provider}`,
          };
        return { success: false, error: `HTTP ${res.status} from ${provider}` };
      }
      const data = await res.json();
      const rawModels = data.data || data.models || [];
      // Classify each discovered model so specialists never land in the chat
      // dropdown: image/video/audio/embedding/moderation stay on their own surfaces.
      const SPECIALIST_PATTERNS = [
        {
          re: /(^|[-/._])(dall-e|gpt-image|imagen|flux|seedream|seededit|recraft|ideogram|stable-image|stable-diffusion|nano-banana|cogview|imagine|photogen|image)([-/._]|$)/i,
          cat: "image_generation",
        },
        {
          re: /(^|[-/._])(sora|veo|kling|hailuo|video|videogen|runway|luma|pixverse|vidu|wan|gen[34])([-/._]|$)|video-generation|image-to-video|text-to-video/i,
          cat: "video_generation",
        },
        { re: /(^|[-/._])(music|suno|lyria|song|stable-audio)/i, cat: "music_generation" },
        { re: /(^|[-/._])(sonar)([-/._]|$)|web-search|websearch/i, cat: "web_search" },
        { re: /embed|rerank/i, cat: "embedding" },
        { re: /moderation|guard|shield/i, cat: "moderation" },
        {
          re: /(^|[-/._])(whisper|transcribe|realtime|tts|orpheus|voxtral|kokoro|canopylabs|scribe|stt|speech-to-text)([-/._]|$)|-tts-|-audio-|audio-preview|native-audio/i,
          cat: "stt",
        },
      ];
      const models = rawModels.map((m) => {
        const id = m.id || m.name || "";
        let cats = ["chat"];
        for (const p of SPECIALIST_PATTERNS) {
          if (p.re.test(id)) {
            cats = [p.cat];
            break;
          }
        }
        return {
          id,
          label: id,
          filterable: false,
          description: m.owned_by ? `by ${m.owned_by}` : "",
          categories: cats,
          chatRole: cats[0] === "chat" ? "primary" : undefined,
          uiPlacement: { mainApiSelectable: cats[0] === "chat" },
          capabilities: {},
          limits: { contextWindow: null },
          discoverySource: `${provider}-v1-models`,
        };
      });
      const chatModels = models.filter((m) => m.categories[0] === "chat");
      return {
        success: true,
        provider,
        _discoveredAll: models,
        models: chatModels,
        buckets: { mainApi: chatModels },
      };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── Model Capability Probe ──────────────────────────────────────────────
  ipcMain.handle("probe-endpoint", async (_event, { endpoint, apiKey, modelId, authHeader, authPrefix }) => {
    try {
      if (!(_probe())) return { success: false, error: "Model probe not available" };
      const caps = await _probe().probeEndpoint({ endpoint, apiKey, modelId, authHeader, authPrefix });
      if (!caps) return { success: false, error: "No capability data found for this endpoint/model" };
      if (modelId && caps.contextWindow) _probe().setProbedLimits(modelId, caps);
      return { success: true, ...caps };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── OpenRouter oracle lookup ────────────────────────────────────────────
  ipcMain.handle("lookup-model-oracle", async (_event, { modelId }) => {
    try {
      const mp = _probe();
      if (!mp) return { success: false, error: "Model probe not available" };
      // [2026-11-29 win#911 port] model-probe exports lookupRegistry();
      // "lookupOracle" never existed, so this channel always answered
      // "modelProbe.lookupOracle is not a function".
      const lookup = mp.lookupRegistry || mp.lookupOracle;
      if (typeof lookup !== "function") return { success: false, error: "Model probe lookup unavailable" };
      const caps = await lookup.call(mp, modelId);
      if (!caps) return { success: false, error: "Model not found in oracle" };
      return { success: true, ...caps };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // Sessions
  ipcMain.handle("create-session", () => {
    return "session-" + Date.now();
  });

  // Test Twilio connection
  ipcMain.handle("test-twilio", async (event, { accountSid, authToken, testUrl }) => {
    try {
      const res = await fetch(testUrl, {
        headers: { Authorization: "Basic " + Buffer.from(accountSid + ":" + authToken).toString("base64") },
        signal: AbortSignal.timeout(10000),
      });
      const data = await res.json();
      if (res.ok && data.sid) return { success: true, friendlyName: data.friendly_name };
      return { success: false, error: data.message || "HTTP " + res.status };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── URL validation helpers (exported for use by other handlers) ──────────
  // S5: only allow http/https URLs
  function _isSafeUrl(url) {
    try {
      const u = new URL(url);
      return u.protocol === "https:" || u.protocol === "http:";
    } catch {
      return false;
    }
  }

  // S5 / D32-F001: prevent directory traversal AND keep the target inside the
  // user's own roots. The previous version computed `resolved` and then THREW IT
  // AWAY — the only effective test was the literal ".." substring, so absolute
  // system paths (/etc/passwd) and directly-launchable bundles passed straight
  // through to shell.openPath(), which EXECUTES .app/.command/.scpt on macOS.
  const _LAUNCHABLE_EXT = new Set([
    ".app",
    ".command", // yoy-blocklist-ok: blocklist entry — this extension is BLOCKED, never opened
    ".scpt",
    ".scptd",
    ".workflow",
    ".terminal",
    ".action", // yoy-blocklist-ok: these are BLOCKED, not launched
    ".applescript",
    ".jar",
    ".sh",
    ".bash",
    ".zsh",
    ".bat",
    ".cmd",
    ".exe",
    ".msi",
    ".ps1",
    ".vbs",
    ".desktop",
    ".pkg",
    ".dmg",
  ]);

  function _isSafePath(p) {
    if (!p || typeof p !== "string") return false;
    const path = require("path");
    const boundary = require("../runtime/util/boundary-fs");
    const os = require("os");
    if (p.includes("\u0000")) return false; // NUL truncation (real NUL, not literal backslash-0)
    if (p.includes("..")) return false; // traversal syntax (kept from S5)

    // [G1-D32 2026-10-24] Relative filenames are user/app-relative, NOT cwd-relative.
    // cwd is whatever launched the process (can be "/" in packaged apps) — a
    // cwd-dependent containment check is flaky in tests and WRONG in production.
    // Anchor bare names to homedir so "report.pdf" means ~/report.pdf: still
    // inside a root, still subject to the symlink + launchable-ext defences.
    if (!path.isAbsolute(p)) p = path.join(os.homedir(), p);

    // Fail closed on an unresolvable symlink: if the link target cannot be
    // canonicalised we cannot prove containment, so the path must be rejected.
    try {
      const _rp = path.resolve(p);
      if (boundary.lstat(_rp).isSymbolicLink()) {
        try {
          boundary.realpath(_rp);
        } catch (_) {
          return false;
        }
      }
    } catch (_) {
      console.debug("[model-handlers] lstat: path does not exist yet (normal for a new file)");
    }

    // Canonicalise: walk up to the deepest EXISTING ancestor, realpath it (so a
    // symlink cannot escape), then re-append the not-yet-created tail.
    function canonical(v) {
      const r = path.resolve(v);
      let dir = r;
      const tail = [];
      while (!boundary.exists(dir)) {
        const parent = path.dirname(dir);
        if (parent === dir) return r; // nothing on this chain exists
        tail.unshift(path.basename(dir));
        dir = parent;
      }
      let base = dir;
      try {
        base = boundary.realpath(dir);
      } catch (e) {
        // [W1110] Security-relevant: if realpath fails the escape check below
        // runs on the UNRESOLVED path. Fallback stays identical (fail-safe),
        // but it must never be invisible again.
        _warnDiscoveryOnce("canonical-realpath", e);
      }
      return tail.length ? path.join(base, ...tail) : base;
    }

    const resolved = canonical(p);
    const roots = [os.homedir(), os.tmpdir()];
    try {
      const { app } = require("electron");
      if (app && typeof app.getPath === "function") roots.push(app.getPath("userData"));
    } catch (_) {
      console.debug("[model-handlers] electron unavailable for userData root");
    }
    const inside = roots
      .filter(Boolean)
      .map(canonical)
      .some((root) => resolved === root || resolved.startsWith(root + path.sep));
    if (!inside) return false;
    // Defence in depth: never hand a directly-launchable bundle/script to the OS.
    if (_LAUNCHABLE_EXT.has(path.extname(resolved).toLowerCase())) return false;
    return true;
  }

  ipcMain.handle("probe-custom-endpoint", async (_event, { endpoint, apiKey, modelId, authHeader, authPrefix }) => {
    try {
      if (!(_probe())) return { success: false, error: "Model probe not available" };
      const caps = await _probe().probeEndpoint({ endpoint, apiKey, modelId, authHeader, authPrefix });
      if (!caps) return { success: false, error: "No capability data found for this endpoint/model" };
      if (modelId && caps.contextWindow) _probe().setProbedLimits(modelId, caps);
      return { success: true, ...caps };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // Export validation helpers for reuse (must be last — handlers register above)
  return { _isSafeUrl, _isSafePath };
};

// Test seam: the endpoint resolver is pure and worth pinning directly (row 59). Keeping it attached to the exported
// factory means a unit test can assert the authority order without booting Electron or faking ipcMain.
module.exports._modelsEndpointFor = _modelsEndpointFor;
