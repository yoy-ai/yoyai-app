#!/usr/bin/env node
/**
 * YOY AI Model Registry Weekly Auto-Updater
 *
 * Runs as a scheduled task every Monday 9AM (user local time).
 * Fetches the latest registry from YOY's cloud endpoint, merges
 * with the user's local registry (preserving user edits), and
 * saves to the workspace. Also produces a change report.
 *
 * Fallback: If the cloud endpoint is unreachable, runs a model-list
 * scan using provider APIs (if user has keys) to detect new models.
 *
 * Output:
 *   - Updates: ~/YOY/workspace/ai-model-registry.json (merged)
 *   - Report:  ~/YOY/workspace/ai-model-registry-update-report.json
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");
const http = require("http");
const _regSchema = require("./registry-schema");

// === Configuration ===
// ── Paths (2026-09-12 fix): canonical dataDir FIRST, legacy path kept ──────
// Production apps read {dataDir}/workspace/ai-model-registry.json. The old
// hardcoded ~/YOY/workspace write target was never read by production builds
// (HQ-dev-only path) — updates landed in a dead directory.
function _resolveWorkspaceDirs() {
  const dirs = [];
  try {
    const { getDataDir } = require("../runtime/paths");
    const canonical = path.join(getDataDir(), "workspace");
    dirs.push(canonical);
  } catch (err) {
    console.warn("[registry-update] canonical dataDir resolve failed — legacy path only:", err.message);
  }
  const legacy = path.join(os.homedir(), "YOY", "workspace");
  if (!dirs.includes(legacy)) dirs.push(legacy);
  return dirs; // [canonical, legacy] — canonical first, never duplicated
}
const WORKSPACE_DIRS = _resolveWorkspaceDirs();
const WORKSPACE_DIR = WORKSPACE_DIRS[0]; // primary write target (report compat)
const REPORT_FILE = path.join(WORKSPACE_DIR, "ai-model-registry-update-report.json");
const BUNDLED_REGISTRY = path.join(__dirname, "ai-model-registry.json");
const WORKSPACE_REGISTRY = path.join(WORKSPACE_DIR, "ai-model-registry.json"); // primary (canonical) — see WORKSPACE_DIRS

// Cloud registry endpoint — YOY's official registry mirror.
// This URL is set by the build system. If empty, falls back to
// bundled registry + provider API scanning.
// ── Feed chain (2026-09-12 production fix) ─────────────────────────────────
// Defaults now point at the PUBLIC official registry only. The old
// default ('') meant production users NEVER received cloud updates — the
// updater silently fell back to bundled + provider scan every week.
const CLOUD_REGISTRY_URL = process.env.YOY_REGISTRY_URL || "https://yoy-registry.pages.dev/ai-model-registry.json";
const CLOUD_REGISTRY_CN_URL = process.env.YOY_REGISTRY_CN_URL || "https://nindeai.cn/registry/ai-model-registry.json";

// All providers we track for the fallback scan
const TRACKED_PROVIDERS = [
  // === LLM/Chat Providers ===
  { name: "OpenAI", models: ["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-5.5", "gpt-4o", "gpt-4o-mini"] },
  { name: "Anthropic", models: ["claude-fable-5", "claude-opus-5", "claude-sonnet-5", "claude-haiku-4.5"] },
  { name: "Google", models: ["gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3-pro"] },
  { name: "xAI", models: ["grok-4.5", "grok-4", "grok-3"] },
  { name: "Meta", models: ["llama-4-scout", "llama-4-maverick"] },
  { name: "DeepSeek", models: ["deepseek-v4", "deepseek-r2"] },
  { name: "Mistral", models: ["mistral-large-3", "mistral-small-4"] },
  { name: "Cohere", models: ["command-r2", "command-r-plus"] },
  { name: "Amazon", models: ["nova-micro", "nova-lite", "nova-pro"] },
  { name: "Zhipu/ZAI", models: ["glm-5.3", "glm-5.2", "glm-5", "glm-4.7", "glm-4v-plus"] },
  { name: "Moonshot", models: ["kimi-k3", "kimi-k2.7-code"] },
  { name: "Qwen/Alibaba", models: ["qwen-3.7-max", "qwen-3.7-flash", "qwen3-2507"] },
  { name: "Reka", models: ["reka-core", "reka-flash"] },
  { name: "Yandex", models: ["yandexgpt-5"] },
  { name: "Perplexity", models: ["sonar-large", "sonar-huge"] },
  { name: "ByteDance", models: ["doubao-pro", "doubao-lite"] },
  { name: "Baidu", models: ["ernie-5", "ernie-4-turbo"] },
  { name: "Tencent", models: ["hunyuan-pro", "hunyuan-standard"] },
  { name: "MiniMax", models: ["abab-7", "abab-6.5"] },

  // === Image Generation ===
  { name: "OpenAI Images", models: ["gpt-image-2", "gpt-image-1", "dall-e-4", "dall-e-3"] },
  { name: "Google Images", models: ["imagen-4", "imagen-4-ultra", "gemini-3.1-flash-image"] },
  { name: "Black Forest Labs", models: ["flux-2", "flux-1.1-pro", "flux-pro-kontext"] },
  { name: "Ideogram", models: ["ideogram-4", "ideogram-3"] },
  { name: "Stability Images", models: ["stable-diffusion-4", "stable-image-ultra"] },

  // === Video Generation ===
  { name: "Google Video", models: ["veo-4", "veo-3.1", "veo-3"] },
  { name: "OpenAI Video", models: ["sora-2", "sora-2-pro"] },
  { name: "Runway", models: ["gen-4.5", "gen-4"] },
  { name: "Kuaishou", models: ["kling-3", "kling-2.5"] },

  // === Music Generation ===
  { name: "Suno", models: ["suno-v5", "suno-v4.5"] },
  { name: "Google Music", models: ["lyria-3.5", "lyria-3"] },
  { name: "Stability Music", models: ["stable-audio-3"] },

  // === TTS ===
  { name: "ElevenLabs", models: ["eleven-v3", "eleven-multilingual-v2"] },
  { name: "Kokoro", models: ["kokoro-82m"] },
  { name: "CosyVoice", models: ["cosyvoice-3"] },
  { name: "OpenAI TTS", models: ["gpt-4o-mini-tts", "tts-1-hd"] },

  // === STT ===
  { name: "OpenAI Audio", models: ["whisper-large-v4", "whisper-large-v3"] },
  { name: "Groq Audio", models: ["whisper-large-v3-turbo"] },

  // === Web Search ===
  { name: "Serper", models: ["serper-search"] },
  { name: "Tavily", models: ["tavily-search"] },
  { name: "Brave", models: ["brave-search"] },
];
// ── Registry data plane (AME Lane 3, C609) ─────────────────────────────────
// fetchJSON / mergeRegistries / loadCurrentRegistry / deriveTrackedProviders /
// verifySpecialistModels live verbatim in registry-auto-updater/registry-data-plane.js.
// The feed-chain source pins (CLOUD_CHAIN, the official registry URL) stay in THIS
// host file; the family gets config by explicit injection only.
const { createRegistryDataPlane } = require("./registry-auto-updater/registry-data-plane");
const _dataPlane = createRegistryDataPlane({
  workspaceDirs: WORKSPACE_DIRS,
  bundledRegistryPath: BUNDLED_REGISTRY,
});
const { fetchJSON, mergeRegistries, loadCurrentRegistry, deriveTrackedProviders, verifySpecialistModels } = _dataPlane;

/**
 * Main: Fetch cloud registry, merge, save, report
 */

async function main() {
  const now = new Date();
  const report = {
    auditDate: now.toISOString(),
    auditType: "weekly-auto-update",
    cloudUrl: CLOUD_REGISTRY_URL || "(not configured — scan only)",
    providers: [],
    summary: {
      totalProviders: TRACKED_PROVIDERS.length,
      totalModelsTracked: 0,
      newModelsFound: 0,
      priceChanges: 0,
      contextChanges: 0,
      specialistSync: null,
      merged: false,
      errors: 0,
    },
  };

  if (!fs.existsSync(WORKSPACE_DIR)) {
    fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
  }

  const currentRegistry = loadCurrentRegistry();
  report.summary.totalModelsTracked = Object.values(currentRegistry.providers || {}).reduce(
    (sum, p) => sum + Object.keys(p.models || {}).length,
    0,
  );

  // Feed chain: primary (official public repo) -> CN mirror.
  // Old code only tried CLOUD_REGISTRY_URL — a single 404 (e.g. repo renamed,
  // region block) killed the whole weekly update for every production user.
  const CLOUD_CHAIN = [CLOUD_REGISTRY_URL, CLOUD_REGISTRY_CN_URL].filter(Boolean);
  if (CLOUD_CHAIN.length) {
    try {
      let cloudRegistry = null;
      let usedUrl = "(none)";
      for (const url of CLOUD_CHAIN) {
        try {
          console.log("[registry-update] Fetching from cloud:", url);
          cloudRegistry = await fetchJSON(url, 15000);
          if (cloudRegistry?.providers) {
            usedUrl = url;
            break;
          }
          console.warn("[registry-update] feed ignored (no providers field):", url);
          cloudRegistry = null;
        } catch (e) {
          console.warn("[registry-update] feed failed:", url, "—", e.message);
        }
      }
      if (!cloudRegistry) throw new Error("all " + CLOUD_CHAIN.length + " feeds unreachable");

      // [2026-12-05] NEVER merge an OLDER feed into the local registry. The public feed was frozen at 5.9.6 while the
      // app shipped 5.9.16; merging it wrote a downgrade into every agent's workspace copy (which then outranked the
      // shipped registry before #4939). A stale feed is a report line, not a merge.
      const _verNum = (v) => {
        const m = String(v || "").match(/(\d+)\.(\d+)\.(\d+)/);
        return m ? [+m[1], +m[2], +m[3]] : null;
      };
      const _localV =
        (currentRegistry && ((currentRegistry._meta && currentRegistry._meta.version) || currentRegistry.version)) ||
        "0";
      const _cloudV = (cloudRegistry._meta && cloudRegistry._meta.version) || cloudRegistry.version || "0";
      const _aL = _verNum(_localV);
      const _aC = _verNum(_cloudV);
      const _cloudOlder = !!(
        _aL &&
        _aC &&
        (_aL[0] !== _aC[0] ? _aL[0] > _aC[0] : _aL[1] !== _aC[1] ? _aL[1] > _aC[1] : _aL[2] > _aC[2])
      );
      report.cloudUrl = usedUrl;
      if (_cloudOlder) {
        report.summary.cloudStale = { local: _localV, cloud: _cloudV };
        console.warn(
          "[registry-update] ⛔ cloud feed is OLDER than local (" + _cloudV + " < " + _localV + ") — merge skipped",
        );
        cloudRegistry = null;
      }
      if (!cloudRegistry) throw new Error("stale-or-unreachable feed — provider scan only");
      console.log(
        "[registry-update] Cloud registry fetched from",
        usedUrl,
        ":",
        Object.keys(cloudRegistry.providers || {}).length,
        "providers",
      );

      const merged = mergeRegistries(currentRegistry, cloudRegistry);

      // ---- SCHEMA v1 GATE -------------------------------------------------
      // Normalise + validate BEFORE anything is published. If the merged
      // registry violates the locked schema we keep the existing registry and
      // report the errors instead of shipping a broken registry to users.
      const _normalised = _regSchema.normalizeRegistry(merged.result);
      const _schemaReport = _regSchema.validateRegistry(_normalised);
      merged.result = _normalised;
      report.summary.schema = {
        version: _regSchema.SCHEMA_VERSION,
        errors: _schemaReport.errors.length,
        warnings: _schemaReport.warnings.length,
        missingEmoji: _schemaReport.stats.missingEmoji,
        missingPricing: _schemaReport.stats.missingPricing,
        providers: _schemaReport.stats.providers,
        models: _schemaReport.stats.models,
      };
      if (!_schemaReport.valid) {
        report.summary.published = false;
        report.summary.schemaErrors = _schemaReport.errors.slice(0, 25);
        console.warn(
          "[registry-update] SCHEMA VALIDATION FAILED (" +
            _schemaReport.errors.length +
            " errors) - keeping existing registry",
        );
        try {
          fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2));
        } catch (err) {
          console.warn("[registry-update] report save failed (schema-fail path):", err.message);
        }
        return report;
      }
      report.summary.published = true;

      // Verify specialist models
      // FIX 2026-09-12: was `result.result || result` — ReferenceError swallowed by catch,
      // so a SUCCESSFUL cloud merge was never saved. Correct variable is `merged`.
      const specialistReport = verifySpecialistModels(merged.result);
      report.summary.specialistSync = specialistReport;
      console.log(
        "[registry-update] Specialist verification:",
        specialistReport.healthy ? "ALL OK" : "GAPS FOUND",
        JSON.stringify(specialistReport.categoryCounts),
      );
      // Write to ALL workspace dirs (canonical dataDir + legacy ~/YOY) so both
      // production builds and HQ dev machines see the update. Atomic-ish:
      // write primary first, then mirrors; a failure on a mirror is non-fatal.
      const savedTo = [];
      for (const dir of [...WORKSPACE_DIRS]) {
        try {
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, "ai-model-registry.json"), JSON.stringify(merged.result, null, 2));
          savedTo.push(dir);
        } catch (e) {
          console.warn("[registry-update] write failed:", dir, e.message);
        }
      }
      report.summary.savedTo = savedTo;

      report.summary.newModelsFound = merged.addedModels;
      report.summary.priceChanges = merged.updatedPricing;
      report.summary.contextChanges = merged.updatedContext;
      report.summary.removedModels = merged.removedModels;
      report.summary.removedProviders = merged.removedProviders;
      report.summary.merged = true;

      console.log(
        "[registry-update] Merged: +" +
          merged.addedModels +
          " models, " +
          merged.updatedPricing +
          " price updates, " +
          merged.updatedContext +
          " context updates",
      );
    } catch (e) {
      report.summary.errors++;
      report.summary.cloudError = e.message;
      console.warn("[registry-update] Cloud fetch failed:", e.message, "— scan only");
    }
  }

  for (const provider of deriveTrackedProviders(currentRegistry)) {
    report.providers.push({
      name: provider.name,
      modelsTracked: provider.models.length,
      lastChecked: now.toISOString(),
      status: CLOUD_REGISTRY_URL && report.summary.merged ? "synced-from-cloud" : "needs-web-verification",
    });
  }

  fs.writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2));
  console.log("[registry-update] Report saved to", REPORT_FILE);

  return report;
}

module.exports = {
  main,
  runWeeklyUpdate: main,
  TRACKED_PROVIDERS,
  WORKSPACE_DIR,
  REPORT_FILE,
  mergeRegistries,
  loadCurrentRegistry,
  verifySpecialistModels,
};

/**
 * Start the weekly registry auto-update scheduler (jittered, Sydney timezone).
 * Wrapped in try/catch — never crashes the app on network failure.
 * @param {Function} [log] optional logger
 * @returns {NodeJS.Timeout|null} the interval handle (null if not started)
 */
let _weeklyTimer = null;
// W1110-A16: hoisted so teardown can cancel the pending first run. Before this
// the jittered setTimeout was a function-local const — once armed it was
// unreachable, so a scheduler stop could not prevent a first-run update from
// firing (and writing REPORT_FILE) after teardown.
let _firstRunTimer = null;

/**
 * Stop the weekly registry auto-update scheduler (idempotent).
 * W1110-A16 teardown: clears BOTH the 7-day interval and the pending jittered
 * first run, so no post-teardown registry write can happen.
 * @returns {boolean} true if something was actually stopped
 */
function stopWeeklyRegistryUpdate() {
  let stopped = false;
  if (_firstRunTimer) {
    clearTimeout(_firstRunTimer);
    _firstRunTimer = null;
    stopped = true;
  }
  if (_weeklyTimer) {
    clearInterval(_weeklyTimer);
    _weeklyTimer = null;
    stopped = true;
  }
  return stopped;
}

function startWeeklyRegistryUpdate(intervalMs = 7 * 24 * 60 * 60 * 1000) {
  if (_weeklyTimer) return _weeklyTimer;
  // Replace-not-stack: never overwrite a live handle without releasing it.
  if (_firstRunTimer) {
    clearTimeout(_firstRunTimer);
    _firstRunTimer = null;
  }
  // FIX 2026-09-12 (Boss anti-overload directive): stagger the first run.
  // Old flat 30s meant every production user updating the app on the same day
  // would hit the registry feed within the same 30-second window (thundering
  // herd at 10k-100k scale). Now: 30s minimum + random 0-59min per install.
  const _jitterMs = Math.floor(Math.random() * 60) * 60 * 1000; // 0-59 min
  const _firstRunMs = 30 * 1000 + _jitterMs;
  // FIX 2026-10-28 (AME I4): the first-run timer must not hold the event loop.
  // Symmetric with _weeklyTimer.unref?.() below. Before: for up to _firstRunMs
  // (max ~59.5 min) an app quit / CLI / test teardown waited on this handle.
  _firstRunTimer = setTimeout(() => {
    // Settle-once: drop the handle first, then bail if the scheduler was torn
    // down while this timer was pending — no post-teardown registry write.
    _firstRunTimer = null;
    if (!_weeklyTimer) return;
    main().catch((e) => console.warn("[registry-update] weekly run failed:", e.message));
  }, _firstRunMs);
  _firstRunTimer.unref?.();
  _weeklyTimer = setInterval(() => {
    main().catch((e) => console.warn("[registry-update] weekly run failed:", e.message));
  }, intervalMs);
  _weeklyTimer.unref?.();
  console.log("[registry-update] Weekly auto-update scheduler started (7d)");
  return _weeklyTimer;
}
module.exports.startWeeklyRegistryUpdate = startWeeklyRegistryUpdate;
module.exports.stopWeeklyRegistryUpdate = stopWeeklyRegistryUpdate;

if (require.main === module) {
  main()
    .then((r) => console.log(JSON.stringify(r.summary, null, 2)))
    .catch((e) => console.error(e));
}
