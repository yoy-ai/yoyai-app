/**
 * YOY RegistryClient  —  v2 (Encrypted-App-Safe)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * PROBLEM: When the YOY app is encrypted (asar), files inside the bundle
 * become read-only. The old approach of shipping a pre-built latest.json
 * inside src/registry/models/ won't work for updates.
 *
 * SOLUTION: Build the registry at runtime from the bundled SOURCE file
 * (ai-model-registry.json), save to the user's workspace, and auto-update
 * weekly from GitHub.
 *
 * ARCHITECTURE:
 *
 *   Source of truth (bundled, read-only):
 *     src/ai/ai-model-registry.json
 *
 *   Runtime build (at startup):
 *     1. Read bundled ai-model-registry.json
 *     2. Convert to flat model list (add provider, id, yoyTrusted, costTier)
 *     3. Save to workspace: {DATA_DIR}/system/cache/registry.json
 *
 *   Weekly auto-update (from GitHub):
 *     1. Check if cache is >7 days old
 *     2. Fetch raw ai-model-registry.json from GitHub
 *     3. Rebuild + save to workspace
 *
 *   Load chain (fastest first):
 *     1. Workspace cache (< 7 days old) — instant
 *     2. Build from bundled source — ~50ms
 *     3. Emergency fallback — resources/registry-fallback.json
 *
 * STAGGERED FETCH:
 *   Each YOY install gets a random 0-1439 minute offset on first run.
 *   10,000 users = ~7 fetches/minute across the day — zero spike.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { getDataDir } = require("../paths"); // canonical data dir (encryption-safe)
const https = require("https");
const logger = require("../logger.js");
const { writeFileAtomicSync } = require("../util/atomic-write");

// ── Config ─────────────────────────────────────────────────────────────────
// GitHub raw URL for the ONLY TRUTH registry (official public repo).
// Bundled source is always available as the final fallback.
// GitHub raw URL for the ONLY TRUTH registry — weekly auto-sync.
// Env override: YOY_REGISTRY_URL always wins (used for testing).
// ── Registry feed chain - official only (2026-09-16) ───────────────────────
// PRIMARY:   official public registry repo (works for ALL production users)
// (retired) the old public mirror was removed 2026-09-16 - superseded by the product feed.
// CHINA:     nindeai.cn mirror (GFW-friendly, set by China builds via env)
// The old URL pointed at the PRIVATE sandbox repo — 404 for every production
// user. Weekly sync silently never worked. Env always wins for testing.
const REGISTRY_SOURCE_URL = process.env.YOY_REGISTRY_URL || "https://yoy-registry.pages.dev/ai-model-registry.json"; // [2026-12-05] yoy-ai/registry is not writable by us (frozen at
// 5.9.6 since 2026-11-07). The feed is now a Cloudflare Pages project we control; see scripts/publish-registry-feed.sh.
const REGISTRY_CHINA_MIRROR_URL =
  process.env.YOY_REGISTRY_CN_URL || "https://nindeai.cn/registry/ai-model-registry.json";

const MAX_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days — weekly updates
const FETCH_TIMEOUT_MS = 15 * 1000; // 15s network timeout
const CACHE_FILE = "registry.json";
const OFFSET_CONFIG = "registry-offset.json";

// Bundled source paths (inside app — read-only in encrypted mode, but readable)
function _readVersionOf(p) {
  try {
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    return (j._meta && j._meta.version) || j.version || null;
  } catch (_e) {
    return null;
  }
}

// [2026-12-05] VERSION decides now, not directory order. See registry-source-pick.js for the incident.
function _getBundledSourcePath() {
  const shipped = [
    path.join(__dirname, "..", "..", "ai", "ai-model-registry.json"), // src/runtime/registry → src/ai/
    path.join(__dirname, "..", "..", "..", "ai", "ai-model-registry.json"), // src/runtime/registry → root/ai/
    path.join(__dirname, "..", "..", "..", "src", "ai", "ai-model-registry.json"), // outside src
    path.join(process.resourcesPath || "", "ai-model-registry.json"), // Electron resources
    path.join(__dirname, "..", "..", "..", "resources", "ai-model-registry.json"), // resources/
  ];
  const workspace = [
    path.join(getDataDir(), "workspace", "ai-model-registry.json"), // user-updatable copy
    path.join(os.homedir(), "YOY", "workspace", "ai-model-registry.json"), // legacy HQ dev path
  ];
  const candidates = [];
  for (const p of shipped) {
    if (fs.existsSync(p)) candidates.push({ path: p, version: _readVersionOf(p), kind: "shipped" });
  }
  for (const p of workspace) {
    if (fs.existsSync(p)) candidates.push({ path: p, version: _readVersionOf(p), kind: "workspace" });
  }
  if (!candidates.length) return null;
  const { pickNewestSource } = require("./registry-source-pick");
  const picked = pickNewestSource(candidates);
  if (picked.ignored.length) {
    (logger?.info || console.log)(
      "[RegistryClient] registry source: " +
        picked.reason +
        " (workspace copies never shadow a newer shipped registry)",
    );
  }
  return picked.winner.path;
}

function _getBundledFallbackPath() {
  const candidates = [
    path.join(__dirname, "..", "..", "..", "resources", "registry-fallback.json"),
    path.join(process.resourcesPath || "", "registry-fallback.json"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

// ── Version-aware cache guard (2026-09-16) ──────────────────────────────────
// A stale-but-young cache must never shadow a newer ONLY TRUTH shipped with
// the app or pushed to the official repo. Without this, "restart" showed old
// models for up to 7 days after every registry update.
function _parseVer(v) {
  const m = String(v || "").match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function _bundledNewerThan(bundledV, cacheV) {
  const a = _parseVer(bundledV);
  const b = _parseVer(cacheV);
  if (!a) return false;
  if (!b) return true;
  return a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] > b[2];
}
function _readBundledSourceVersion() {
  try {
    const p = _getBundledSourcePath();
    if (!p) return null;
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    return (j._meta && j._meta.version) || j.version || null;
  } catch (_) {
    return null;
  }
}

/**
 * Build a flat model list from the source registry (ai-model-registry.json format).
 * Source format: { providers: { openai: { name, models: { "gpt-5.5": {...} } } } }
 * Output format: { version, updated, models: [ { id, provider, label, ... } ] }
 */
/** Provider identity + provider-level metadata onto one model. */
function applyProviderMetadata(model, provKey, modelKey, provData) {
  model.provider = provKey;
  model.id = model.id || `${provKey}/${modelKey}`;

  // Propagate provider-level metadata (endpoint + display name) so
  // renderer surfaces (Capabilities tab overlay, API tab) can wire
  // endpoints without hardcoded lists — keeps the registry the ONLY TRUTH.
  if (provData.baseUrl) model.providerBaseUrl = provData.baseUrl;
  if (provData.endpoint && !model.providerBaseUrl) model.providerBaseUrl = provData.endpoint;
  if (provData.name) model.providerName = provData.name;
}

/** Selectability + trust + visibility defaults for one model. */
function applyModelDefaults(model) {
  // Determine chatSelectable from uiPlacement
  const ui = model.uiPlacement || {};
  model.chatSelectable = ui.mainApiSelectable !== false; // default true unless explicitly false

  // Trust + visibility defaults
  model.yoyTrusted = model.yoyTrusted !== false; // default true
  model.hidden = model.hidden || false;
}

/** Derive costTier from costIn when the source did not declare one. */
function deriveCostTier(model) {
  if (model.costTier) return;
  const ci = parseFloat(model.costIn || 0);
  model.costTier = ci === 0 ? "free" : ci < 1 ? "$" : ci < 5 ? "$$" : ci < 15 ? "$$$" : "$$$$";
}

/** Flatten nested capability booleans into flat model flags. */
function flattenCapabilities(model) {
  const caps = model.capabilities || {};
  model.supportsVision = !!(caps.imageIn || caps.visionChat);
  model.supportsTools = !!caps.toolCalling;
  model.maxOutputTokens = model.maxOutput || 4096;
}

const COST_TIER_ORDER = { free: 0, $: 1, $$: 2, $$$: 3, $$$$: 4 };

/** Sort: chat-selectable first, then provider, then cost (cheapest first). */
function compareModels(a, b) {
  if (a.chatSelectable !== b.chatSelectable) return a.chatSelectable ? -1 : 1;
  if (a.provider !== b.provider) return (a.provider || "").localeCompare(b.provider || "");
  return (COST_TIER_ORDER[a.costTier] || 5) - (COST_TIER_ORDER[b.costTier] || 5);
}

function buildFromSource(sourceData) {
  const providers = sourceData.providers || {};
  const models = [];
  const meta = sourceData._meta || {};

  for (const [provKey, provData] of Object.entries(providers)) {
    const provModels = provData.models || {};
    for (const [modelKey, modelData] of Object.entries(provModels)) {
      const model = { ...modelData };
      applyProviderMetadata(model, provKey, modelKey, provData);
      applyModelDefaults(model);
      deriveCostTier(model);
      flattenCapabilities(model);
      models.push(model);
    }
  }

  models.sort(compareModels);

  return {
    version: meta.version || "5.0.0",
    updated: meta.updated || new Date().toLocaleDateString("en-CA"), // [RUNTIM-08] local date
    source: "built-from-bundled",
    builtAt: new Date().toISOString(),
    models,
  };
}

class RegistryClient {
  /**
   * @param {object} opts
   * @param {string} opts.cacheDir   — writable dir for workspace cache
   * @param {string} opts.sourcePath — override path to ai-model-registry.json
   */
  constructor(opts = {}) {
    // Platform-aware default cache dir (2026-09-12 fix): Windows keeps APPDATA
    // legacy path; macOS/Linux use the canonical dataDir/cache. The old code
    // hardcoded the Windows path on every platform, creating a phantom
    // ~/AppData/Roaming/yoyai/cache on macOS that served a stale registry.
    let _defaultCacheDir;
    try {
      const { getDataDir } = require("../../runtime/paths");
      _defaultCacheDir = path.join(getDataDir(), "cache");
    } catch (_) {
      const appData = process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
      _defaultCacheDir = path.join(appData, "yoyai", "cache");
    }
    this.cacheDir = opts.cacheDir || _defaultCacheDir;
    this.sourcePath = opts.sourcePath || _getBundledSourcePath();
    this._data = null;
    this._ready = false;
    this._initTime = null;
    this._loadedStamp = null;
  }

  // ── Public API ────────────────────────────────────────────────────────────

  async getAll() {
    await this._ensureLoaded();
    return this._data?.models || [];
  }

  async getById(id) {
    const all = await this.getAll();
    return all.find((m) => m.id === id) || null;
  }

  async getMaxTokens(id) {
    const m = await this.getById(id);
    return m?.maxOutputTokens ?? 4096;
  }

  async getTimeout(id) {
    const m = await this.getById(id);
    return m?.timeoutMs ?? 90000;
  }

  async supportsVision(id) {
    const m = await this.getById(id);
    return m?.supportsVision ?? false;
  }

  async supportsTools(id) {
    const m = await this.getById(id);
    return m?.supportsTools ?? false;
  }

  async getTier(id) {
    const m = await this.getById(id);
    return m?.tier ?? 2;
  }

  async getMaxRounds(id, intent = "default") {
    const m = await this.getById(id);
    if (!m?.maxRounds) return 6;
    return m.maxRounds[intent] ?? m.maxRounds.default ?? 6;
  }

  async getVisible() {
    const all = await this.getAll();
    return all.filter((m) => m.yoyTrusted && !m.hidden);
  }

  // ── Sync accessors ──────────────────────────────────────────────────────

  getMaxTokensSync(id) {
    if (!this._ready || !this._data?.models) return null;
    const m = this._data.models.find((m) => m.id === id || m.id.endsWith("/" + id));
    return m?.maxOutputTokens ?? null;
  }

  getTimeoutSync(id) {
    if (!this._ready || !this._data?.models) return null;
    const m = this._data.models.find((m) => m.id === id || m.id.endsWith("/" + id));
    return m?.timeoutMs ?? null;
  }

  getContextWindowSync(id) {
    if (!this._ready || !this._data?.models) return null;
    const m = this._data.models.find((m) => m.id === id || m.id.endsWith("/" + id));
    return m?.contextWindow ?? null;
  }

  getModelsByProviderSync(provider) {
    if (!this._ready || !this._data?.models) return null;
    const p = (provider || "").toLowerCase();
    return this._data.models.filter((m) => (m.provider || "").toLowerCase() === p && !m.hidden);
  }

  /** Force a fresh build + save */
  async refresh() {
    const fresh = this._buildAndSave();
    if (fresh) {
      this._data = fresh;
      this._ready = true;
      this._loadedStamp = this._cacheStamp();
    }
    return this._data;
  }

  async getVersion() {
    await this._ensureLoaded();
    return this._data?.version || "unknown";
  }

  // ── Internal: Load Strategy ───────────────────────────────────────────────

  async _ensureLoaded() {
    if (this._ready) {
      // [2026-12-16] Weekly auto-update writes a NEW registry while the app is
      // still running. Previously _ready=true short-circuited forever, so the
      // API / capability tabs kept serving the stale snapshot until restart.
      // Re-stat the cache file on every call: if it changed on disk, drop the
      // in-memory snapshot and reload through the normal path below.
      const stamp = this._cacheStamp();
      if (stamp === null || stamp === this._loadedStamp) return;
      (logger?.debug || console.log)("[RegistryClient] ♻️ Registry changed on disk — reloading");
      this._ready = false;
      this._data = null;
    }
    try {
      await this._loadSources();
    } finally {
      this._loadedStamp = this._cacheStamp();
    }
  }

  async _loadSources() {
    // 1. Try remote fetch if it's time (weekly auto-update)
    if (this._shouldFetch() && REGISTRY_SOURCE_URL) {
      try {
        const freshSource = await this._fetchRemote();
        if (freshSource) {
          // Version guard (2026-12-02): a remote registry OLDER than the bundled
          // source must never downgrade the app. The weekly feed can lag behind
          // the shipped registry (observed: GitHub feed at 5.9.6 while bundled
          // source was 5.9.14). Same rule the workspace-cache path already
          // enforces via _bundledNewerThan — applied here to the fetch path.
          let remoteVer = null;
          try {
            // [2026-12-13] _fetchRemote returns a PARSED feed (buildFromSource reads
            // `.providers` off the object), but this line used to call JSON.parse() on it
            // unconditionally. JSON.parse(object) throws, so remoteVer stayed null, the
            // guard below was skipped as "unparsable", and the documented "older than
            // bundled" protection could NEVER fire — leaving only the _saveCache choke
            // point between a stale feed and a downgrade. Accept either shape so the
            // guard is alive (string kept for back-compat with stubs/sibling callers).
            const parsed = typeof freshSource === "string" ? JSON.parse(freshSource) : freshSource;
            remoteVer = (parsed && ((parsed._meta && parsed._meta.version) || parsed.version)) || null;
          } catch (parseErr) {
            /* unparsable remote registry → version unknown, accept remote (sibling style: worktree-zone.js) */
            if (global.YOY_DEBUG)
              console.warn(
                "[RegistryClient] weekly remote unparsable — version guard skipped:",
                (parseErr && parseErr.message) || parseErr,
              );
          }
          const bundledV = _readBundledSourceVersion();
          if (remoteVer && bundledV && _bundledNewerThan(bundledV, remoteVer)) {
            const msg = `[RegistryClient] ⛔ Weekly fetch older than bundled (remote ${remoteVer} < bundled ${bundledV}) — skipping to prevent downgrade`;
            (logger?.warn || console.warn)(msg);
            this._updateFetchTimestamp(); // don't re-fetch every startup for a week
          } else {
            const built = buildFromSource(freshSource);
            built.source = "github-weekly";
            // [2026-12-05] Refusal must mean NOT ADOPTED. Previously _data was set before the cache guard ran, so
            // the UI kept serving the older registry the guard had just rejected (Fay: cache clean, models stale).
            if (this._saveCache(built)) {
              this._data = built;
              this._ready = true;
              this._updateFetchTimestamp();
              logger?.debug?.("[RegistryClient] ✅ Weekly update fetched from GitHub") ||
                console.log("[RegistryClient] ✅ Weekly update fetched from GitHub");
              return;
            }
            (logger?.warn || console.warn)(
              "[RegistryClient] weekly update rejected by the cache guard — building from the shipped registry instead",
            );
          }
        }
      } catch (err) {
        console.warn("[RegistryClient] Remote fetch failed, using cache/bundled:", err.message);
      }
    }

    // 2. Try workspace cache (< 7 days old) — BUT a newer bundled source wins
    const cached = this._loadCache();
    const cacheFresh = cached && this._cacheAge() !== null && this._cacheAge() < MAX_CACHE_AGE_MS;
    const bundledV = _readBundledSourceVersion();
    if (cacheFresh && !_bundledNewerThan(bundledV, cached.version)) {
      this._data = cached;
      this._ready = true;
      (logger?.debug || console.log)("[RegistryClient] 📦 Using workspace cache");
      return;
    }

    // 3. Build from bundled source → save to workspace
    const built = this._buildAndSave();
    if (built) {
      this._data = built;
      this._ready = true;
      (logger?.debug || console.log)(
        `[RegistryClient] 🔨 Built registry from bundled source (${built.models.length} models)`,
      );
      return;
    }

    // 4. Last resort: emergency fallback
    const fallback = this._loadFallback();
    if (fallback) {
      this._data = fallback;
      this._ready = true;
      console.warn("[RegistryClient] ⚠️  Using emergency fallback registry");
      return;
    }

    console.error("[RegistryClient] ❌ No registry source available");
    this._data = { version: "0", models: [] };
    this._ready = true;
  }

  // ── Internal: Build from source ──────────────────────────────────────────

  _buildAndSave() {
    try {
      if (!this.sourcePath || !fs.existsSync(this.sourcePath)) {
        console.warn("[RegistryClient] No bundled source found at:", this.sourcePath);
        return null;
      }
      const raw = fs.readFileSync(this.sourcePath, "utf8");
      const sourceData = JSON.parse(raw);
      const built = buildFromSource(sourceData);
      this._saveCache(built);
      return built;
    } catch (e) {
      console.warn("[RegistryClient] Build from source failed:", e.message);
      return null;
    }
  }

  // ── Internal: Stagger Logic (weekly) ─────────────────────────────────────

  _shouldFetch() {
    const cfg = this._loadOffsetConfig();

    if (cfg.offset === undefined || cfg.offset === null) {
      cfg.offset = Math.floor(Math.random() * 1440);
      this._saveOffsetConfig(cfg);
    }

    const cacheAge = this._cacheAge();
    if (cacheAge === null) return true; // no cache → fetch
    if (cacheAge < MAX_CACHE_AGE_MS) return false; // fresh enough

    // Cache stale (>7 days) — check fetch window
    const now = new Date();
    const sydneyOffset = 11 * 60;
    const minuteOfDay = (now.getUTCHours() * 60 + now.getUTCMinutes() + sydneyOffset) % 1440;
    const windowStart = cfg.offset;
    const windowEnd = (cfg.offset + 60) % 1440; // 60-min window (weekly = wider OK)

    const inWindow =
      windowStart <= windowEnd
        ? minuteOfDay >= windowStart && minuteOfDay < windowEnd
        : minuteOfDay >= windowStart || minuteOfDay < windowEnd;

    if (inWindow) return true;

    // Very stale (>10.5 days) — fetch regardless of window
    if (cacheAge > MAX_CACHE_AGE_MS * 1.5) {
      return true;
    }

    return false;
  }

  // ── Internal: Remote Fetch ───────────────────────────────────────────────

  async _fetchRemote() {
    // Try the full chain: primary → fallback → China mirror.
    // Each URL gets the full timeout; a 404 on primary no longer kills sync.
    //
    // [2026-12-13] VERSION decides across the chain, not ORDER. This loop used to
    // `return` on the first payload carrying a `providers` field, so a reachable
    // but STALE primary beat a fresher CN mirror. The caller then refused that
    // stale payload against the bundled registry AND stamped a fetch timestamp,
    // which suppresses the next attempt for a full week — so remote updates froze
    // while the fresh feed sat one URL away in the same chain. Same doctrine as
    // _saveCache and pickNewestSource: newest wins; a tie keeps the earlier
    // (primary) feed so repeated runs stay deterministic.
    const chain = [REGISTRY_SOURCE_URL, REGISTRY_CHINA_MIRROR_URL].filter(Boolean);
    let best = null; // { url, data, version }
    for (const url of chain) {
      try {
        const raw = await this._fetchWithTimeout(url, FETCH_TIMEOUT_MS);
        const data = JSON.parse(raw);
        if (!data || !data.providers) {
          console.warn(`[RegistryClient] feed ignored (no providers field): ${url}`);
          continue;
        }
        const version = (data._meta && data._meta.version) || data.version || null;
        if (!best) {
          best = { url, data, version };
          continue;
        }
        // Unparsable incoming version never displaces a comparable feed (sibling
        // semantics: _bundledNewerThan returns false when its first arg is null).
        if (_bundledNewerThan(version, best.version)) {
          (logger?.info || console.log)(
            `[RegistryClient] chain: ${version} beats ${best.version} — newest wins, not first-response`,
          );
          best = { url, data, version };
        }
      } catch (e) {
        console.warn(`[RegistryClient] feed failed (${url.split("/").slice(-2)[0] || url}):`, e.message);
      }
    }
    return best ? best.data : null;
  }

  _fetchWithTimeout(url, timeoutMs) {
    return new Promise((resolve, reject) => {
      const req = https.get(url, { timeout: timeoutMs }, (res) => {
        if (res.statusCode !== 200) {
          // Drain the body so the socket is released instead of leaked.
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve(data));
        // A response-stream error (mid-transfer reset / aborted socket) is NOT a
        // request error, so req.on("error") never sees it. Without this handler the
        // promise never settles and _ensureLoaded() hangs forever — registry never
        // becomes ready for the whole session.
        res.on("error", reject);
      });
      req.on("timeout", () => {
        req.destroy();
        reject(new Error("Timeout"));
      });
      req.on("error", reject);
    });
  }

  // ── Internal: Cache ──────────────────────────────────────────────────────

  _cacheFilePath() {
    return path.join(this.cacheDir, CACHE_FILE);
  }

  _loadCache() {
    try {
      const p = this._cacheFilePath();
      if (!fs.existsSync(p)) return null;
      const raw = fs.readFileSync(p, "utf8");
      const data = JSON.parse(raw);
      if (data && Array.isArray(data.models)) return data;
      return null;
    } catch {
      return null;
    }
  }

  _saveCache(data) {
    try {
      // [2026-12-05 P0] ONE choke point against every downgrade writer. A restart resolved shipped 5.9.16, then a
      // stale writer put 5.9.6 back into the cache minutes later — the guard on the fetch path cannot protect
      // against OTHER writers, so the cache itself refuses to go backwards.
      const _incoming = data && (data.version || (data._meta && data._meta.version));
      const _shipped = _readBundledSourceVersion();
      const _existing = this._loadCache();
      const _existingV = _existing && (_existing.version || (_existing._meta && _existing._meta.version));
      if (_incoming && _shipped && _bundledNewerThan(_shipped, _incoming)) {
        (logger?.warn || console.warn)(
          `[RegistryClient] ⛔ cache write refused: ${_incoming} is older than shipped ${_shipped}`,
        );
        return false;
      }
      if (_incoming && _existingV && _bundledNewerThan(_existingV, _incoming)) {
        (logger?.warn || console.warn)(
          `[RegistryClient] ⛔ cache write refused: ${_incoming} is older than the current cache ${_existingV}`,
        );
        return false;
      }
      if (!fs.existsSync(this.cacheDir)) fs.mkdirSync(this.cacheDir, { recursive: true });
      writeFileAtomicSync(this._cacheFilePath(), JSON.stringify(data, null, 2)); /* atomic [ame port 2026-11-01] */
      return true;
    } catch (err) {
      console.warn("[RegistryClient] Failed to save cache:", err.message);
      return false;
    }
  }

  _cacheAge() {
    const p = this._cacheFilePath();
    if (!fs.existsSync(p)) return null;
    try {
      const stat = fs.statSync(p);
      return Date.now() - stat.mtimeMs;
    } catch {
      return null;
    }
  }

  /** Identity of the on-disk cache file — changes when the weekly updater rewrites it. */
  _cacheStamp() {
    const p = this._cacheFilePath();
    try {
      if (!fs.existsSync(p)) return null;
      const stat = fs.statSync(p);
      return `${Math.round(stat.mtimeMs)}:${stat.size}`;
    } catch {
      return null;
    }
  }

  // ── Internal: Fallback ───────────────────────────────────────────────────

  _loadFallback() {
    try {
      const p = _getBundledFallbackPath();
      if (!p) return null;
      const raw = fs.readFileSync(p, "utf8");
      const data = JSON.parse(raw);
      if (data && Array.isArray(data.models)) return data;
      return null;
    } catch {
      return null;
    }
  }

  // ── Internal: Offset Config ──────────────────────────────────────────────

  _offsetConfigPath() {
    return path.join(this.cacheDir, OFFSET_CONFIG);
  }

  _loadOffsetConfig() {
    try {
      const p = this._offsetConfigPath();
      if (!fs.existsSync(p)) return {};
      return JSON.parse(fs.readFileSync(p, "utf8"));
    } catch {
      return {};
    }
  }

  _saveOffsetConfig(cfg) {
    try {
      if (!fs.existsSync(this.cacheDir)) fs.mkdirSync(this.cacheDir, { recursive: true });
      writeFileAtomicSync(this._offsetConfigPath(), JSON.stringify(cfg, null, 2)); /* atomic [ame port 2026-11-01] */
    } catch (err) {
      console.warn("[RegistryClient] Failed to save offset config:", err.message);
    }
  }

  _updateFetchTimestamp() {
    const p = this._cacheFilePath();
    if (fs.existsSync(p)) {
      const now = new Date();
      fs.utimesSync(p, now, now);
    }
  }
}

// ── Singleton export ───────────────────────────────────────────────────────
let _instance = null;

module.exports = {
  RegistryClient,
  buildFromSource,
  getRegistry(opts) {
    if (!_instance) _instance = new RegistryClient(opts);
    return _instance;
  },
};
