/**
 * YOY CLI-Anything Template Registry
 * ─────────────────────────────────────────────────────────────────────────────
 * BRIDGE between cli-anything-hub (101 proven Python CLI harnesses) and
 * YOY's app-control engine.
 *
 * PRIORITY: This is Tier 0 — checked BEFORE APP_CAPABILITY_MAP.
 *   If a cli-anything template exists for an installed app, use it.
 *   It has richer, tested commands with JSON output.
 *
 * FLOW:
 *   1. On init: scan cli-hub list → build { appName → template } map
 *   2. When app-control probes an app → check this registry first
 *   3. If match: return template's CLI entry point + capabilities
 *   4. If no match: fall through to APP_CAPABILITY_MAP (Tier 1)
 *
 * REQUIREMENTS:
 *   - cli-anything-hub installed (pipx install cli-anything-hub)
 *   - Individual CLI installed (cli-hub install <name>)
 *   - Python 3.10+ on PATH
 *
 * CONTEXT BUDGET: Zero tokens at rest. Only loaded when an app is probed.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const { exec } = require("child_process");
const { promisify } = require("util");
const execAsync = promisify(exec);
const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");

const hubBootstrap = require("./cli-hub-bootstrap");

// cli-hub binary path — now resolved at first use (see _ensureHubBin below).
const _IS_WIN = process.platform === "win32";
let CLI_HUB_BIN =
  process.env.CLI_HUB_BIN ||
  (_IS_WIN
    ? path.join(process.env.USERPROFILE || "", ".local", "bin", "cli-hub.exe")
    : path.join(process.env.HOME || process.env.USERPROFILE || "", ".local/bin/cli-hub"));

let _hubBootstrapInFlight = null;
let _hubBootstrapDone = false;
let _hubBootstrapFailed = false; // set by the catch in _ensureHubBin (observable, ratchet-safe)

/**
 * Tier-0 self-bootstrap (2026-12-18). Measured on a fresh install: cli-hub was
 * MISSING (no ~/.local/bin/cli-hub, no pipx, no uv) → every exec below threw
 * ENOENT, fetchTemplateList() returned [] and the whole cli-anything bridge was
 * a dead end that LOOKED like "this app has no template".
 *
 * This runs ONCE per process on the first Tier-0 call: cli-hub-bootstrap
 * resolves the binary from every real install location, and if it is absent
 * installs cli-anything-hub from PyPI (pipx → pip --user →
 * pip --user --break-system-packages for PEP 668 Homebrew python).
 * Failures are cooled down inside the bootstrap — a dead network never stalls
 * use_app (the probe simply falls through to Tier 1 APP_CAPABILITY_MAP).
 */
async function _ensureHubBin() {
  if (_hubBootstrapDone) return CLI_HUB_BIN;
  if (_hubBootstrapInFlight) return _hubBootstrapInFlight;
  _hubBootstrapInFlight = (async () => {
    try {
      const res = await hubBootstrap.ensureHub();
      if (res && res.bin) CLI_HUB_BIN = res.bin;
    } catch (_) {
      /* bootstrap never throws — keep the pre-set path and fall through */
      _hubBootstrapFailed = true;
      logger.warn("[template-registry] cli-hub bootstrap failed — falling back to Tier 1 capability map");
    }
    _hubBootstrapDone = true;
    _hubBootstrapInFlight = null;
    return CLI_HUB_BIN;
  })();
  return _hubBootstrapInFlight;
}

// Cache for template list (refreshed every 5 min)
let _templateCache = null;
let _templateCacheTime = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

// Cache for per-template install status (refreshed every 5 min)
// Eliminates redundant exec during capability routing (same CLI probed many times)
const _installCache = new Map();

// [2026-12-19] Hub-version probe memo — MEASURED engine.init() hang > 120 s.
// isHubAvailable() exec'd `cli-hub --version` (1,825 ms) for EVERY probed app;
// a cold init probes 68 discovered apps → ~124 s of serial subprocess time.
// A verified hub is remembered for CACHE_TTL; a failed probe is cooled down.
let _hubAvailableAt = 0;
let _hubVersionFailedAt = 0;
const HUB_VERSION_FAIL_COOLDOWN_MS = 60000;

// [2026-12-19] Per-process budget for the exec `cli-hub search` fallback.
// MEASURED: search = 1,070 ms per call, paid once per discovered app that
// missed the catalogue match (68 apps → ~73 s of the same init hang). Plausible
// hits are answered locally from the cached catalogue (_localTemplateMatch),
// so the subprocess search is a bounded fallback only.
const SEARCH_EXEC_BUDGET = 3;
let _searchExecUsed = 0;

// Map: normalized app name → cli-anything template entry
const _appToTemplate = null;

// ── Bounded degraded trail (AME W1109, 2026-11-09) ───────────────────
// This module is Tier 0 capability routing. Every catch below is an
// "assume not installed / fall back" path — and that is precisely the bug:
// a permanently-broken probe looks IDENTICAL to an app that genuinely has no
// template. The user just sees "no app control" with zero signal.
// Rules: (a) dedupe per (site, code), hard cap on total emissions;
// (b) NEVER read err.message — exec errors embed full command lines and the
// app/template names derived from user intent; (c) the trail itself can never
// throw, so logging cannot break the probe it is observing.
const _TREG_TRAIL_CAP = 6;
const _tregTrailSeen = new Set();
let _tregTrailEmitted = 0;
function _tregTrailCode(err) {
  try {
    const raw = (err && (err.code || err.name)) || (err && err.constructor && err.constructor.name) || "unknown";
    return String(raw).slice(0, 40);
  } catch (_) {
    return "unknown";
  }
}
function _tregTrail(site, err) {
  try {
    const code = _tregTrailCode(err);
    const key = `${site}|${code}`;
    if (_tregTrailSeen.has(key)) return null;
    _tregTrailSeen.add(key); // remember even when capped: never retry this key
    if (_tregTrailEmitted >= _TREG_TRAIL_CAP) return null;
    _tregTrailEmitted++;
    return `[template-registry] degraded ${site} (${code}) — reported as not-installed`;
  } catch (_) {
    return null;
  }
}

/**
 * Normalize app names for matching.
 * "Blender.app" → "blender", "Google Chrome" → "google chrome", etc.
 */
function normalizeAppName(name) {
  return String(name || "")
    .replace(/\.app$/i, "")
    .replace(/\.exe$/i, "")
    .trim()
    .toLowerCase();
}

/**
 * Fetch all available cli-anything templates as JSON.
 * Returns array of { name, display_name, description, category, entry_point, ... }
 */
// Timeout budget for `cli-hub list --json` — MEASURED on the build machine
// (2026-12-19): cold start = 11,557 ms (python import cost); --version 1,825 ms,
// search 1,070 ms, info 917 ms. The previous 10,000 ms budget sat BELOW the
// measured cost, so the list call timed out on every probe → this function
// returned [] → lookupTemplate() returned null → the whole Tier-0
// cli-anything bridge silently reported "app has no template" while the hub
// was installed and healthy. 30 s = 2.5× the measured worst case.
const TEMPLATE_LIST_TIMEOUT_MS = 30000;
// A timed-out list must NOT be retried by the next probe: with no negative
// cache each app probed at init paid its own 10 s timeout serially (15 probes
// ≈ 3 min — the measured engine-init stall). Remember the failure for a minute.
const TEMPLATE_LIST_FAIL_COOLDOWN_MS = 60000;
let _templateListFailedAt = 0;

// [2026-12-19] MEASURED: `cli-hub list --json` costs 6.6 s cold (11.5 s worst)
// and was paid by the FIRST probe of EVERY process start — i.e. on every YOY
// launch, even when nothing changed. The catalogue is machine-wide state, so
// persist it: a warm start reads the JSON off disk (~2 ms) and the in-memory
// TTL refresh re-execs cli-hub exactly as before once it expires.
const TEMPLATE_DISK_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
let _templateDiskChecked = false;

function _templateDiskCachePath() {
  const override = process.env.YOY_TEMPLATE_CACHE_PATH;
  if (override) return override;
  return path.join(require("os").homedir(), ".yoy", "cache", "cli-hub-templates.json");
}

function _readTemplateDiskCache() {
  try {
    const p = _templateDiskCachePath();
    const st = fs.statSync(p);
    if (Date.now() - st.mtimeMs > TEMPLATE_DISK_CACHE_TTL_MS) return null;
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!Array.isArray(parsed) || !parsed.length) return null;
    return parsed;
  } catch (err) {
    return null;
  }
}

function _writeTemplateDiskCache(templates) {
  try {
    const p = _templateDiskCachePath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(templates));
    return true;
  } catch (err) {
    // disk cache is an optimisation only — never fail a lookup because of it
    return false;
  }
}

async function fetchTemplateList() {
  const now = Date.now();
  if (_templateCache && now - _templateCacheTime < CACHE_TTL) {
    return _templateCache;
  }
  // Negative cache: a recent failure short-circuits every probe for a minute.
  if (_templateListFailedAt && now - _templateListFailedAt < TEMPLATE_LIST_FAIL_COOLDOWN_MS) {
    return [];
  }

  // Warm start: a previous process already paid the cli-hub list exec.
  if (!_templateDiskChecked) {
    _templateDiskChecked = true;
    const onDisk = _readTemplateDiskCache();
    if (onDisk) {
      _templateCache = onDisk;
      _templateCacheTime = now;
      return onDisk;
    }
  }

  try {
    await _ensureHubBin();
    const { stdout } = await execAsync(`"${CLI_HUB_BIN}" list --json 2>/dev/null`, {
      timeout: TEMPLATE_LIST_TIMEOUT_MS,
    });
    const templates = JSON.parse(stdout);
    _templateCache = templates;
    _templateCacheTime = now;
    _templateListFailedAt = 0;
    _writeTemplateDiskCache(templates);
    return templates;
  } catch (err) {
    _templateListFailedAt = Date.now();
    const _t = _tregTrail("fetchTemplateList/list", err);
    if (_t) logger.warn(_t);
    if (global.YOY_DEBUG) logger.warn(`[template-registry] Could not fetch template list: ${err.message}`);
    return [];
  }
}

/**
 * Build the app-name → template lookup map.
 * Maps various app name aliases to cli-anything template names.
 */
const APP_ALIASES = {
  // macOS app names → cli-anything template names
  blender: "blender",
  gimp: "gimp",
  inkscape: "inkscape",
  krita: "krita",
  audacity: "audacity",
  "obs studio": "obs-studio",
  obs: "obs-studio",
  libreoffice: "libreoffice",
  calibre: "calibre",
  vlc: "vlc",
  handbrake: "handbrake",
  musescore: "musescore",
  kdenlive: "kdenlive",
  shotcut: "shotcut",
  obsidian: "obsidian",
  godot: "godot",
  "draw.io": "drawio",
  drawio: "drawio",
  freecad: "freecad",
  qgis: "qgis",
  mermaid: "mermaid",
  zoom: "zoom",
  ollama: "ollama",
  openwebui: "openwebui",
  comfyui: "comfyui",
  n8n: "n8n",
  "obs-studio": "obs-studio",
  notion: "notion",
  slack: "slack",
  "1password": "1password-cli",
  "1password-cli": "1password-cli",
  iterm2: "iterm2",
  pm2: "pm2",
  sentry: "sentry",
  exa: "exa",
  "firefly iii": "firefly-iii",
  openrefine: "openrefine",
  chromadb: "chromadb",
  joplin: "joplin",
  zotero: "zotero",
  "arcgis pro": "arcgis-pro",
  arcgis: "arcgis-pro",
};

/**
 * Check if a specific cli-anything CLI is installed.
 *
 * RELIABILITY FIX (P1): cli-hub's `info` command reports "Status: not installed"
 * whenever it can't detect the underlying desktop app — even when the harness
 * entry-point binary IS on PATH (e.g. zoom, drawio, ollama, anygen).
 *
 * Strategy (in order of reliability):
 *   1. Entry-point binary on PATH (`command -v cli-anything-<name>`) — the
 *      harness binary is what YOY actually executes, so its presence is the
 *      ground truth.
 *   2. Fallback: cli-hub info Status field (covers harnesses without a
 *      conventional entry-point binary).
 */
/**
 * One-shot scan of installed cli-anything harness entry points.
 *
 * [2026-12-19] MEASURED: isCLITemplateInstalled() exec'd `command -v` AND
 * `cli-hub info` (917 ms) PER PROBED APP; 68 apps at init → ~13 s of the
 * remaining engine-init stall (after the hub-version memo). The installed
 * entry points are just cli-anything-* binaries in a handful of dirs, so ONE
 * scan answers every template with a local Set lookup.
 *
 * MEASURED on the build machine: the 4 installed harnesses live in
 * ~/Library/Python/3.15/bin — NOT on PATH — so the old PATH probe reported
 * them as "not installed". The Python user-bin glob covers them.
 *
 * Returns null on scan failure so the caller keeps the legacy per-template
 * probes as a fallback (never silently report "not installed" on error).
 */
let _harnessSetCache = null;
let _harnessSetCacheTime = 0;

async function getInstalledHarnessSet() {
  if (_IS_WIN) return null; // legacy per-template probes stay the Windows path
  if (_harnessSetCache && Date.now() - _harnessSetCacheTime < CACHE_TTL) return _harnessSetCache;
  try {
    const { stdout } = await execAsync(
      'ls -1 ~/.local/bin/cli-anything-* /opt/homebrew/bin/cli-anything-* /usr/local/bin/cli-anything-* "$HOME"/Library/Python/*/bin/cli-anything-* "$HOME"/.local/pipx/venvs/*/bin/cli-anything-* "$HOME"/Library/Application\\ Support/pipx/venvs/*/bin/cli-anything-* 2>/dev/null; true',
      { timeout: 5000 },
    );
    const set = new Set();
    for (const line of String(stdout || "").split("\n")) {
      const m = line.trim().match(/cli-anything-([a-z0-9_-]+)$/i);
      if (m) set.add(m[1].toLowerCase());
    }
    _harnessSetCache = set;
    _harnessSetCacheTime = Date.now();
    return set;
  } catch (err) {
    const _t = _tregTrail("getInstalledHarnessSet/scan", err);
    if (_t) logger.warn(_t);
    return null; // caller falls back to the legacy probes
  }
}

async function isCLITemplateInstalled(templateName) {
  // Sanitize templateName to prevent shell injection (allow [a-z0-9-_])
  const safe = String(templateName || "").replace(/[^a-z0-9\-_]/gi, "");
  if (!safe) return false;

  // Module-level cache — avoids redundant exec across capability routing
  // (same CLI probed by many capabilities/matrices in one router call).
  const cacheKey = `inst:${safe}`;
  if (_installCache.has(cacheKey) && Date.now() - _installCache.get(cacheKey).t < CACHE_TTL) {
    return _installCache.get(cacheKey).v;
  }

  // 0. One-shot installed-harness set (2026-12-19 perf) — replaces the
  //    per-app `command -v` + `cli-hub info` exec pair (~13 s over 68 apps).
  //    A null return (scan failed) falls through to the legacy probes below.
  const harnessSet = await getInstalledHarnessSet();
  if (harnessSet) {
    const hit = harnessSet.has(safe.toLowerCase());
    _installCache.set(cacheKey, { t: Date.now(), v: hit });
    return hit;
  }

  // 1. Entry-point binary on PATH (most reliable — this is what we execute)
  const entryPoint = `cli-anything-${safe}`;
  let result = false;
  try {
    const { stdout } = await execAsync(
      _IS_WIN
        ? `where ${entryPoint} >nul 2>&1 && echo FOUND`
        : `command -v ${entryPoint} >/dev/null 2>&1 && echo FOUND`,
      { timeout: 5000 },
    );
    if (stdout.includes("FOUND")) result = true;
  } catch (err) {
    // fall through to cli-hub info
    const _t = _tregTrail("isCLITemplateInstalled/path-probe", err);
    if (_t) logger.warn(_t);
  }

  // 2. Fallback: cli-hub info Status field
  if (!result) {
    try {
      await _ensureHubBin();
      const { stdout } = await execAsync(`"${CLI_HUB_BIN}" info ${safe} 2>/dev/null`, { timeout: 5000 });
      result = stdout.includes("Status:") && stdout.includes("installed") && !stdout.includes("not installed");
    } catch (err) {
      const _t = _tregTrail("isCLITemplateInstalled/hub-info", err);
      if (_t) logger.warn(_t);
      result = false;
    }
  }

  _installCache.set(cacheKey, { t: Date.now(), v: result });
  return result;
}

/**
 * Get the set of ALL installed cli-anything entry-point binaries in ONE exec.
 * Much faster than probing each CLI individually (capability routing needs this).
 * @returns {Promise<Set<string>>} Set of cli names (without "cli-anything-" prefix), e.g. {"blender","gimp",...}
 */
async function getInstalledCLISet() {
  const cacheKey = "installed-set";
  if (_installCache.has(cacheKey) && Date.now() - _installCache.get(cacheKey).t < CACHE_TTL) {
    return _installCache.get(cacheKey).v;
  }
  const set = new Set();
  try {
    // Probe common install locations; `; true` forces exit 0 even if a glob
    // path doesn't exist (ls returns non-zero when ANY arg is missing).
    const { stdout } = await execAsync(
      "ls -1 ~/.local/bin/cli-anything-* /opt/homebrew/bin/cli-anything-* /usr/local/bin/cli-anything-* 2>/dev/null; true",
      { timeout: 5000 },
    );
    for (const line of stdout.split("\n")) {
      const m = line.trim().match(/cli-anything-([a-z0-9_-]+)$/i);
      if (m) set.add(m[1]);
    }
  } catch (err) {
    // empty set — no installed harnesses found
    const _t = _tregTrail("getInstalledCLISet/scan", err);
    if (_t) logger.warn(_t);
  }
  _installCache.set(cacheKey, { t: Date.now(), v: set });
  return set;
}

/**
 * Check if cli-anything-hub itself is installed and functional.
 */
async function isHubAvailable() {
  const now = Date.now();
  // [2026-12-19] Memoised hit + failed-probe cooldown. Without this the
  // 1,825 ms `--version` exec ran once per probed app (68 apps ≈ 124 s).
  if (_hubAvailableAt && now - _hubAvailableAt < CACHE_TTL) return true;
  if (_hubVersionFailedAt && now - _hubVersionFailedAt < HUB_VERSION_FAIL_COOLDOWN_MS) return false;
  // [2026-12-19] MEASURED: a fresh process re-paid the 1,825 ms `--version`
  // exec on its FIRST probe (probeApp(Canva) = 2,840 ms) even though a <24 h
  // on-disk catalogue written by a successful `cli-hub list --json` already
  // proves the hub works. Trust that proof: read the disk cache (~2 ms) and
  // answer available without spawning python. A stale/missing cache still
  // falls through to the exec below, so this can only remove a proven-redudant
  // spawn — never add a false positive on a machine that never had the hub.
  if (_readTemplateDiskCache()) {
    _hubAvailableAt = now;
    _hubVersionFailedAt = 0;
    return true;
  }
  try {
    await _ensureHubBin();
    await execAsync(`"${CLI_HUB_BIN}" --version 2>/dev/null`, { timeout: 3000 });
    _hubAvailableAt = now;
    _hubVersionFailedAt = 0;
    return true;
  } catch (err) {
    _hubVersionFailedAt = Date.now();
    const _t = _tregTrail("isHubAvailable/version", err);
    if (_t) logger.warn(_t);
    return false;
  }
}

/**
 * Look up a template for an installed app.
 * @param {string} appName - e.g. "Blender", "GIMP", "Audacity"
 * @returns {Promise<object|null>} Template entry or null
 */
async function lookupTemplate(appName) {
  const normalized = normalizeAppName(appName);

  // Check aliases first
  const templateName = APP_ALIASES[normalized] || normalized;

  const templates = await fetchTemplateList();
  if (!templates.length) return null;

  const match = templates.find(
    (t) =>
      t.name === templateName ||
      normalizeAppName(t.display_name) === normalized ||
      normalizeAppName(t.name) === normalized,
  );

  if (match) return match;

  // LOCAL fuzzy pass (2026-12-19 perf): the catalogue is already in memory, so
  // a plausible name correlation costs no subprocess. MEASURED: the exec
  // `cli-hub search` fallback below costs 1,070 ms per call and was paid by
  // every discovered app that missed the exact match (68 apps → ~73 s of the
  // 120 s+ engine-init hang). Same plausibility rule as searchTemplate():
  // equal / prefix / containment — a mid-word substring hit is still rejected.
  const localHit = _localTemplateMatch(templates, normalized);
  if (localHit) return localHit;

  // AUTO-SEARCH fallback (2026-12-18): exact + alias match missed. The catalog
  // has 103 CLIs whose names rarely equal a macOS bundle name ("Notes" vs
  // "notes-cli", "Blender" vs "blender"). Ask cli-hub itself rather than
  // giving up — the returned entry is verified against the template list so a
  // fuzzy hit can never invent a CLI that is not installable.
  // Bounded (2026-12-19): at most SEARCH_EXEC_BUDGET subprocess searches per
  // process — the fallback must never scale with the number of installed apps.
  if (_searchExecUsed >= SEARCH_EXEC_BUDGET) return null;
  _searchExecUsed++;
  return await searchTemplate(appName);
}

/**
 * Local plausibility match over the cached template catalogue [2026-12-19].
 * Mirrors searchTemplate()'s acceptance rule without a subprocess: the
 * template name (or display name) must correlate with the query — equal, a
 * prefix of one another, or containment.
 */
function _localTemplateMatch(templates, nq) {
  if (!nq || !Array.isArray(templates)) return null;
  for (const t of templates) {
    const nn = normalizeAppName(t && t.name);
    const dn = normalizeAppName(t && t.display_name);
    const ok =
      nn === nq ||
      nn.startsWith(nq) ||
      nq.startsWith(nn) ||
      nq.includes(nn) ||
      (dn && (dn === nq || dn.startsWith(nq) || nq.startsWith(dn)));
    if (ok) return t;
  }
  return null;
}

/**
 * Local catalogue scan [2026-12-19 perf#3] — the exec `cli-hub search` this
 * replaces greps the SAME 103-row catalogue that fetchTemplateList() already
 * holds in memory (MEASURED: search blender/gimp/jimeng → rows that are all in
 * `cli-hub list --json`; search keynote/numbers → "No CLIs matching").
 * So a subprocess can only re-find a row we already have. Same acceptance
 * rule as the exec path (equal / prefix / containment on name + display
 * name); a description hit must be a WHOLE TOKEN, so a mid-word substring
 * (search "Notes" → "notebooklm") is still rejected.
 */
function _catalogueScan(templates, nq) {
  if (!nq || !Array.isArray(templates)) return null;
  for (const t of templates) {
    const nn = normalizeAppName(t && t.name);
    const dn = normalizeAppName(t && t.display_name);
    const ok =
      nn === nq ||
      nn.startsWith(nq) ||
      nq.startsWith(nn) ||
      nq.includes(nn) ||
      (dn && (dn === nq || dn.startsWith(nq) || nq.startsWith(dn)));
    if (ok) return t;
    const desc = normalizeAppName(t && t.description);
    if (desc && desc.split(/[^a-z0-9]+/).includes(nq)) return t;
  }
  return null;
}

/**
 * Ask cli-hub for CLIs matching free-text appName, then verify the hit exists
 * in the template catalog. Returns a template entry or null.
 * cli-hub search output: "    <name> [<category>] <src> — <description>"
 */
async function searchTemplate(appName) {
  const q = String(appName || "")
    .trim()
    .replace(/\.app$/i, "");
  if (!q) return null;

  // LOCAL-FIRST (2026-12-19 perf#3): the catalogue is already in memory (the
  // disk-cached `cli-hub list --json`, 103 rows incl. description) and
  // `cli-hub search` only greps THAT SAME catalogue. MEASURED (build machine):
  // search 1,070 ms per exec, and the 3 budgeted execs cost ~3.2 s of EVERY
  // engine.init() (warm probe after #5243: Canva 3,144 ms, Keynote 1,028 ms,
  // Numbers 1,193 ms). Answer from the catalogue with zero subprocess; when
  // the catalogue is loaded and nothing correlates, the exec cannot add a hit.
  try {
    const catalogue = await fetchTemplateList();
    if (catalogue.length) {
      const local = _catalogueScan(catalogue, normalizeAppName(q));
      if (local) return local;
      return null;
    }
  } catch (err) {
    const _t = _tregTrail("searchTemplate", err);
    if (_t) logger.warn(_t);
  }

  try {
    await _ensureHubBin();
    const safeQ = q.replace(/["'`$\\]/g, "").slice(0, 60);
    if (!safeQ) return null;

    const { stdout } = await execAsync(`"${CLI_HUB_BIN}" search ${safeQ} 2>/dev/null`, { timeout: 8000 });
    const hit = String(stdout || "").match(/^\s{2,}([a-z0-9][a-z0-9._-]*)\s+\[/m);
    if (!hit) return null;

    const name = hit[1];
    // Plausibility guard (2026-12-19): `cli-hub search` returns ANY fuzzy hit —
    // MEASURED: search "Notes" → first hit "notebooklm" (the query is only a
    // mid-word substring). Accepting it makes probeApp probe+install an
    // unrelated CLI for 3 min. Require the hit name to correlate with the
    // query: equal, a prefix of one another, or the query contains the name.
    const nq = normalizeAppName(appName);
    const nn = normalizeAppName(name);
    const plausible = nn === nq || nn.startsWith(nq) || nq.startsWith(nn) || nq.includes(nn);
    if (!plausible) return null;

    const templates = await fetchTemplateList();
    const canonical = templates.find((t) => t.name === name);
    return canonical || { name, display_name: name, description: "" };
  } catch (err) {
    const _t = _tregTrail("searchTemplate", err);
    if (_t) logger.warn(_t);
    return null;
  }
}

/**
 * Get the capabilities (action map) for a template.
 * Uses the template's entry point CLI with --json flag.
 *
 * @param {object} template - Template entry from cli-hub list
 * @returns {Promise<object>} Capability map compatible with APP_CAPABILITY_MAP format
 */
async function getTemplateCapabilities(template) {
  const entryPoint = template.entry_point || `cli-anything-${template.name}`;

  // P0 FIX: entry points live inside the pipx venv but are NOT on PATH
  // (cli-hub install puts them in ~/Library/Application Support/pipx/venvs/
  //  cli-anything-hub/bin/ without symlinking to ~/.local/bin).
  // Resolve to the absolute venv path when the bare name isn't on PATH.
  let resolvedEntry = entryPoint;
  try {
    await execAsync(_IS_WIN ? `where ${entryPoint} >nul 2>&1` : `command -v ${entryPoint} >/dev/null 2>&1`);
  } catch (err) {
    const _t = _tregTrail("getTemplateCapabilities/entry-probe", err);
    if (_t) logger.warn(_t);
    const os = require("os");
    const venvBin = _IS_WIN
      ? path.join(os.homedir(), "pipx", "venvs", "cli-anything-hub", "Scripts", entryPoint + ".exe")
      : path.join(
          os.homedir(),
          "Library",
          "Application Support",
          "pipx",
          "venvs",
          "cli-anything-hub",
          "bin",
          entryPoint,
        );
    try {
      if (fs.existsSync(venvBin)) resolvedEntry = `"${venvBin}"`;
    } catch (err) {
      // fall back to bare name
      const _t = _tregTrail("getTemplateCapabilities/venv-stat", err);
      if (_t) logger.warn(_t);
    }
  }

  // Build a method:"cli-template" capability entry
  // The actual execution delegates to the CLI binary with --json output
  return {
    method: "cli-template",
    cliEntryPoint: resolvedEntry,
    templateName: template.name,
    actions: {
      // Generic actions that work with all cli-anything templates
      help: () => `${entryPoint} --help`,
      list_commands: () => `${entryPoint} --json help`,
      version: () => `${entryPoint} --version`,
    },
    actionMeta: {
      help: {
        description: `Show all available commands for ${template.display_name}`,
        params: [],
      },
      list_commands: {
        description: `List all commands in JSON format for ${template.display_name}`,
        params: [],
      },
      version: {
        description: `Get ${template.display_name} version info`,
        params: [],
      },
    },
    description: template.description || `${template.display_name} via cli-anything harness`,
    category: template.category,
    version: template.version,
    // Custom executor: pass through any action to the CLI
    customExecutor: async (action, params) => {
      const flag = template._source === "harness" ? "--json" : "";
      const paramStr = Object.entries(params || {})
        .map(([k, v]) => `--${k} ${typeof v === "string" ? `"${v}"` : v}`)
        .join(" ");
      return `${entryPoint} ${flag} ${action} ${paramStr}`.trim();
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// AUTO-INSTALL (P0): When a template exists for a probed app but its CLI
// harness is not installed, YOY auto-installs it via `cli-hub install <name>`.
// Safety: only installs from cli-hub's own registry (lookupTemplate already
// restricts to official templates), has an env kill-switch, one retry per
// template per 30 min, and a per-template in-flight lock to avoid duplicate
// concurrent installs.
// ─────────────────────────────────────────────────────────────────────────────
const AUTO_INSTALL_DISABLED = process.env.YOY_DISABLE_CLI_AUTO_INSTALL === "1";
const _installAttempts = new Map(); // templateName → { t, ok } (last attempt)
const _installInFlight = new Map(); // templateName → Promise (dedupe concurrent)
const INSTALL_RETRY_MS = 30 * 60 * 1000; // retry at most every 30 min on failure

/**
 * Auto-install a cli-anything template CLI harness via `cli-hub install`.
 * @param {string} templateName - sanitized template name from lookupTemplate
 * @returns {Promise<boolean>} true if installed (or already was)
 */
async function autoInstallTemplate(templateName) {
  const safe = String(templateName || "").replace(/[^a-z0-9\-_]/gi, "");
  if (!safe || AUTO_INSTALL_DISABLED) return false;

  // Skip if we recently tried and failed (prevents retry loops)
  const last = _installAttempts.get(safe);
  if (last && !last.ok && Date.now() - last.t < INSTALL_RETRY_MS) return false;

  // Per-template in-flight lock — concurrent probes of the same app dedupe
  if (_installInFlight.has(safe)) return _installInFlight.get(safe);

  const p = (async () => {
    try {
      // PEP 668: `cli-hub install` shells out to `pip install`. On Homebrew /
      // OS-managed Python the interpreter is marked externally-managed and pip
      // refuses instantly ("error: externally-managed-environment"), so EVERY
      // auto-install died before downloading anything. PIP_BREAK_SYSTEM_PACKAGES
      // is pip's documented override; PIP_USER keeps the install in the user
      // site (~/Library/Python/<X.Y>) so the system Python stays untouched.
      await _ensureHubBin();
      const { stdout } = await execAsync(`"${CLI_HUB_BIN}" install ${safe} 2>&1`, {
        // 2026-12-19: installs are now fired from probeApp WITHOUT awaiting, so
        // this budget is the real completion window — MEASURED 2–6 min for
        // four harnesses (13:33–13:44). 180 s killed every install mid-pip.
        timeout: 600000, // 10 min — background pip install
        maxBuffer: 1024 * 1024,
        env: { ...process.env, PIP_BREAK_SYSTEM_PACKAGES: "1", PIP_USER: "1" },
      });
      const ok = await isCLITemplateInstalled(safe); // ground-truth verify
      _installAttempts.set(safe, { t: Date.now(), ok });
      if (global.YOY_DEBUG)
        logger.info(
          `[template-registry] Auto-install "${safe}": ${ok ? "OK" : "install ran but verify failed"} (out: ${String(stdout).slice(0, 200)})`,
        );
      return ok;
    } catch (err) {
      _installAttempts.set(safe, { t: Date.now(), ok: false });
      if (global.YOY_DEBUG) logger.warn(`[template-registry] Auto-install "${safe}" failed: ${err.message}`);
      return false;
    } finally {
      _installInFlight.delete(safe);
    }
  })();

  _installInFlight.set(safe, p);
  return p;
}

/**
 * Check if an app has a cli-anything template available.
 * This is the Tier 0 check — called before APP_CAPABILITY_MAP.
 *
 * @param {string} appName
 * @returns {Promise<object|null>} Capabilities if template exists, null otherwise
 */
async function probeApp(appName) {
  const hubOk = await isHubAvailable();
  if (!hubOk) return null;

  const template = await lookupTemplate(appName);
  if (!template) return null;

  // Check if the template CLI is installed
  let installed = await isCLITemplateInstalled(template.name);
  if (!installed) {
    // P0: auto-install the harness instead of skipping (was: log + return null).
    // MEASURED (2026-12-19): a real `cli-hub install` takes 2–6 min (4 harnesses
    // landed 13:33–13:44) while the awaited budget was 180 s → probeApp stalled
    // 3 min (Notes: 192 s) and STILL returned null. So: kick the install off in
    // the background and answer now — a later probe picks it up once pip
    // finishes. Never block a capability probe on a package download.
    autoInstallTemplate(template.name).catch(() => {});
    return null;
  }

  // Template found and installed — return capabilities
  return getTemplateCapabilities(template);
}

/**
 * Get a human-readable summary of all installed cli-anything templates.
 * For debugging / health dashboard.
 */
async function getInstalledSummary() {
  const hubOk = await isHubAvailable();
  if (!hubOk) return { available: false, count: 0, templates: [] };

  const templates = await fetchTemplateList();
  const installed = [];

  for (const t of templates) {
    const isInstalled = await isCLITemplateInstalled(t.name);
    if (isInstalled) {
      installed.push({
        name: t.name,
        display_name: t.display_name,
        category: t.category,
        entry_point: t.entry_point,
      });
    }
  }

  return { available: true, count: installed.length, templates: installed };
}

module.exports = {
  probeApp,
  // [#925 F11 fix 2026-11-08] `getInstalledCLISet` is the batch entry-point probe
  // that app-control/index.js capability routing calls as `tr.getInstalledCLISet()`.
  // It was defined but never exported, so every `use_app { capability: ... }` call
  // died in the catch as "tr.getInstalledCLISet is not a function".
  getInstalledCLISet,
};
