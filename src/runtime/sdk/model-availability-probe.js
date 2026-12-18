// P2 (2026-09-18) — daily FREE model-availability probe.
//
// WHY THIS EXISTS
// The OnlyTruth registry only refreshes weekly, so a model that a provider silently
// retires (or renames) can stay routable for up to 7 days — every attempt burning a
// user turn on a 404. This probe calls each provider's FREE `GET /models` endpoint
// (zero tokens, same endpoint family the ACO context-window query already uses) once
// a day and reports DRIFT:
//   - declared in our registry but no longer listed by the provider -> dead / renamed
//   - listed by the provider but unknown to our registry             -> new model
//
// Detection latency drops from ~7 days to <= 24h. The report is consumed by the daily
// health path (and the weekly registry audit task) so the registry can be corrected
// before users ever hit the dead id.
//
// ADDING A PROVIDER: only add an entry here after verifying the URL returns a JSON
// model list WITHOUT burning tokens. Unverified endpoints stay out on purpose.
const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");
const { writeFileAtomicSync } = require("../util/atomic-write");

const DEFAULT_MAX_AGE_MS = 20 * 60 * 60 * 1000; // run at most ~once a day
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000; // check the throttle every 6h
const MAX_SAMPLE = 25; // cap sample lists so a big provider list can't bloat the report
// [LaneB b16] provider scan failure visibility: counter + warn-once, fail-open unchanged.
const laneBProbeState = { providerScanFailures: 0, warned: false };

const PROBE_ENDPOINTS = {
  openai: {
    url: "https://api.openai.com/v1/models",
    ids: (d) => ((d && d.data) || []).map((m) => m && m.id).filter(Boolean),
  },
  zai: {
    url: "https://api.z.ai/api/paas/v4/models",
    ids: (d) => ((d && d.data) || []).map((m) => m && m.id).filter(Boolean),
  },
  "zai-coding": {
    url: "https://api.z.ai/api/paas/v4/models",
    ids: (d) => ((d && d.data) || []).map((m) => m && m.id).filter(Boolean),
  },
  qwen: {
    url: "https://dashscope.aliyuncs.com/compatible-mode/v1/models",
    ids: (d) => ((d && d.data) || []).map((m) => m && m.id).filter(Boolean),
  },
  deepseek: {
    url: "https://api.deepseek.com/models",
    ids: (d) => ((d && d.data) || []).map((m) => m && m.id).filter(Boolean),
  },
};

let _timer = null;

function reportPath(dataDir) {
  return path.join(getPath("systemDir", dataDir), "model-availability.json");
}

function readReport(dataDir) {
  try {
    const p = reportPath(dataDir);
    if (!fs.existsSync(p)) return null;
    const parsed = JSON.parse(fs.readFileSync(p, "utf-8"));
    if (!parsed || typeof parsed !== "object" || !parsed.ts) return null;
    return parsed;
  } catch (_) {
    return null;
  }
}

// Windows-safe atomic write — delegates to the shared atomic-write owner.
function writeReport(dataDir, report) {
  try {
    const p = reportPath(dataDir);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    writeFileAtomicSync(p, JSON.stringify(report, null, 2), "utf-8");
    return true;
  } catch (_) {
    return false;
  }
}

function isFresh(report, maxAgeMs) {
  if (!report || !report.ts) return false;
  return Date.now() - report.ts < maxAgeMs;
}

/** Raw registry entries for a provider. The ONLY place this module touches the real registry, so a test can
 *  swap it (vi.mock the registry-loader) and stay independent of whichever registry copy the runner resolves. */
function readDeclaredFor(provider) {
  try {
    const loader = require("../../ai/registry-loader");
    if (!loader || typeof loader.getModelsByProvider !== "function") return [];
    const list = loader.getModelsByProvider(provider);
    return Array.isArray(list) ? list : list && typeof list === "object" ? Object.values(list) : [];
  } catch (_) {
    return [];
  }
}

/** Model ids our registry declares for a provider (apiName wins — that's what goes on the wire). */
function declaredIdsFor(provider, includeHidden = false) {
  try {
    const arr = readDeclaredFor(provider);
    return arr
      .filter((m) => {
        if (!m || typeof m !== "object") return true; // plain string ids pass through
        if (includeHidden) return true; // used to decide what counts as "genuinely unknown"
        // Retired entries are hidden on purpose — they are NOT drift.
        if (m.hidden === true) return false;
        if (m._hiddenReason) return false;
        if (m.uiPlacement && m.uiPlacement.hidden === true) return false;
        return true;
      })
      .map((m) => (typeof m === "string" ? m : m && (m.apiName || m.modelId || m.id || m.model)))
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

/** Single owner for one provider probe: fetch, registry diff, stats/{error} shaping, and
 * warn-once laneB failure accounting — extracted so the scan loop stays flat. */
async function probeOneProvider({ provider, key, ep, fetchImpl, getDeclaredIds, log }) {
  try {
    const res = await fetchImpl(ep.url, {
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(6000),
    });
    if (!res || !res.ok) return { error: "HTTP " + ((res && res.status) || "?") };
    const data = await res.json();
    const ids = ep.ids(data);
    const declared = typeof getDeclaredIds === "function" ? getDeclaredIds(provider) : declaredIdsFor(provider);
    const lower = new Set(ids.map((x) => String(x).toLowerCase()));
    const missing = declared.filter((m) => !lower.has(String(m).toLowerCase()));
    // Guard: unseeded registry => emit no "unknown" list (false-alarm storm otherwise).
    const declaredUnavailable = declared.length === 0;
    // "unknown" = provider-listed AND unknown even counting hidden (retired on purpose).
    // [2026-12-07] When getDeclaredIds is injected it is the ONLY source of truth for "known" too. Reading the real
    // registry here made this comparison depend on whichever registry copy the runner resolved (workspace vs
    // bundled), so the same build went green on a dev box and red on a clean CI runner.
    const knownAll = new Set(
      (typeof getDeclaredIds === "function" ? declared : declaredIdsFor(provider, true)).map((d) =>
        String(d).toLowerCase(),
      ),
    );
    const unknown = declaredUnavailable ? [] : ids.filter((id) => !knownAll.has(String(id).toLowerCase()));
    return {
      listed: ids.length,
      declared: declared.length,
      declaredUnavailable,
      missingCount: missing.length,
      missing: missing.slice(0, MAX_SAMPLE),
      unknownCount: unknown.length,
      unknown: unknown.slice(0, MAX_SAMPLE),
    };
  } catch (e) {
    laneBProbeState.providerScanFailures += 1;
    if (!laneBProbeState.warned) {
      laneBProbeState.warned = true;
      if (log && typeof log.warn === "function") {
        log.warn(
          "[ModelProbe] provider scan failed (recorded in report as {error}): " + ((e && e.message) || String(e)),
        );
      }
    }
    return { error: (e && e.message) || String(e) };
  }
}

/**
 * Run the probe. Returns the report, or `{ skipped }` when throttled / unconfigured.
 * Injectable fetchImpl keeps it unit-testable with zero network access.
 */
async function runModelAvailabilityProbe(opts = {}) {
  const {
    apiKeys = [],
    dataDir,
    force = false,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
    fetchImpl = typeof fetch === "function" ? fetch : null,
    log = null,
    // Optional override so the comparison can be unit-tested without the real registry.
    getDeclaredIds = null,
  } = opts;

  if (!dataDir) return { skipped: "no-data-dir" };
  const prev = readReport(dataDir);
  if (!force && isFresh(prev, maxAgeMs)) return { skipped: "fresh", lastRun: prev.ts };

  const providers = {};
  for (const k of apiKeys) {
    const provider = k && k.provider;
    const ep = PROBE_ENDPOINTS[provider];
    if (!provider || !ep || !k.key || !fetchImpl) continue;
    providers[provider] = await probeOneProvider({ provider, key: k.key, ep, fetchImpl, getDeclaredIds, log });
  }

  const report = { ts: Date.now(), iso: new Date().toISOString(), providers };
  writeReport(dataDir, report);

  if (log && typeof log.warn === "function") {
    for (const [p, r] of Object.entries(providers)) {
      if (r && r.missingCount > 0) {
        log.warn(
          "[ModelProbe] " +
            p +
            ": " +
            r.missingCount +
            " declared model(s) no longer listed by the provider - " +
            r.missing.join(", "),
        );
      }
    }
  }
  return report;
}

/** Schedule the probe (idempotent). First attempt after a short delay, then a throttled re-check. */
function scheduleModelAvailabilityProbe(opts = {}) {
  if (_timer) return _timer;
  const tick = async () => {
    try {
      const keys = typeof opts.getKeys === "function" ? opts.getKeys() : opts.apiKeys || [];
      await runModelAvailabilityProbe({ apiKeys: keys, dataDir: opts.dataDir, log: opts.log });
    } catch (e) {
      if (opts.log && typeof opts.log.debug === "function") {
        opts.log.debug("[ModelProbe] run failed: " + ((e && e.message) || e));
      }
    }
  };
  if (opts.runNow !== false) {
    const t = setTimeout(tick, opts.startDelayMs || 60000);
    if (t.unref) t.unref();
  }
  _timer = setInterval(tick, opts.intervalMs || DEFAULT_INTERVAL_MS);
  if (_timer.unref) _timer.unref();
  return _timer;
}

module.exports = {
  runModelAvailabilityProbe,
  scheduleModelAvailabilityProbe,
  reportPath,
  __laneBProbeState: () => ({ ...laneBProbeState }),
};
