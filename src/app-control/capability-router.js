/**
 * capability-router.js — YOY Capability-First App Router (Phase 2)
 * ─────────────────────────────────────────────────────────────────────────────
 * Bridges cli-hub's 5 capability matrices (S1-S5: video-creation, image-design,
 * 3d-cad, game-development, knowledge-research) into YOY's app-control engine.
 *
 * PROBLEM IT SOLVES:
 *   Before: use_app required an exact app name. If you wanted "video editing",
 *   you had to guess which app (kdenlive? shotcut? ffmpeg?).
 *
 *   After: use_app { capability: "video editing" } → router resolves the intent
 *   to the best INSTALLED harness with a scored match, then delegates.
 *
 * FLOW:
 *   1. On demand: `cli-hub matrix list --json` → 5 matrices (lazy, cached 10 min)
 *   2. Match query against matrix + capability IDs + keywords
 *   3. Cross-reference installed harnesses (from template-registry)
 *   4. Return ranked [{ app, matrix, capability, score, cliEntryPoint }]
 *
 * INTEGRATION: AppControlEngine calls routeCapability() when use_app receives
 * a `capability` param instead of an `app` param.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const { exec } = require("child_process");
const { promisify } = require("util");
const execAsync = promisify(exec);
const path = require("path");
const logger = require("../runtime/logger.js");
// [win-review POST117] Bundled safety net: without this, machines lacking cli-hub
// (every fresh install) got [] from fetchMatrices -> use_app {capability} silently no-op'd.
const { getFallbackMatrices } = require("./capability-matrix-fallback.js");

const _IS_WIN = process.platform === "win32";
const CLI_HUB_BIN =
  process.env.CLI_HUB_BIN ||
  (_IS_WIN
    ? path.join(process.env.USERPROFILE || "", ".local", "bin", "cli-hub.exe")
    : path.join(process.env.HOME || process.env.USERPROFILE || "", ".local/bin/cli-hub"));

// Cache matrices (refreshed every 10 min)
let _matricesCache = null;
let _matricesCacheTime = 0;
const CACHE_TTL = 10 * 60 * 1000;

// ── Keyword → capability intent hints (used to score text queries) ──────────
const INTENT_KEYWORDS = {
  // video
  "video edit": ["composite.assemble", "video.search", "package.encode"],
  "video editing": ["composite.assemble", "package.encode"],
  "edit video": ["composite.assemble", "package.encode"],
  "make video": ["visual.generate", "composite.assemble", "script.storyboard"],
  "create video": ["visual.generate", "script.storyboard"],
  "screen record": ["visual.capture"],
  "record screen": ["visual.capture"],
  record: ["visual.capture", "audio.capture"],
  transcribe: ["text.transcribe"],
  caption: ["text.caption"],
  subtitle: ["text.caption", "text.transcribe"],
  thumbnail: ["package.thumbnail"],
  voiceover: ["audio.synthesize"],
  "text to speech": ["audio.synthesize"],
  music: ["music.generate", "music.search"],
  // image
  "edit image": ["visual.edit.raster"],
  "edit photo": ["visual.edit.raster"],
  photoshop: ["visual.edit.raster"],
  "generate image": ["visual.generate"],
  "make logo": ["visual.edit.vector"],
  logo: ["visual.edit.vector"],
  vector: ["visual.edit.vector"],
  svg: ["visual.edit.vector"],
  icon: ["visual.edit.vector"],
  mockup: ["visual.mockup"],
  "ui design": ["visual.mockup"],
  wireframe: ["visual.mockup"],
  diagram: ["visual.diagram"],
  flowchart: ["visual.diagram"],
  upscale: ["visual.upscale"],
  "remove background": ["visual.edit.raster"],
  // 3d / cad
  "3d model": ["model.mesh", "model.parametric", "export.engine"],
  "3d": ["model.mesh", "render.offline"],
  cad: ["model.parametric"],
  "3d print": ["fabricate.slice"],
  "3d printing": ["fabricate.slice"],
  sculpt: ["model.sculpt"],
  texture: ["material.texture"],
  render: ["render.offline", "render.preview"],
  "game engine": ["game.engine"],
  game: ["game.engine", "asset.3d"],
  sprite: ["asset.2d"],
  // research / knowledge
  research: ["research.search", "research.retrieve"],
  "take notes": ["knowledge.note"],
  notes: ["knowledge.note"],
  note: ["knowledge.note"],
  citation: ["research.reference"],
  bibliography: ["research.reference"],
};

/**
 * Fetch all capability matrices as structured JSON.
 * @returns {Promise<Array>} Array of matrix objects (or [] on failure)
 */
async function fetchMatrices() {
  const now = Date.now();
  if (_matricesCache && now - _matricesCacheTime < CACHE_TTL) {
    return _matricesCache;
  }
  try {
    // NOTE: no "2>/dev/null" redirect — that is POSIX-only and breaks Windows cmd.
    // exec captures stderr anyway; failures throw into the catch below.
    const { stdout } = await execAsync(`"${CLI_HUB_BIN}" matrix list --json`, { timeout: 10000, windowsHide: true });
    const parsed = JSON.parse(stdout);
    // matrix list returns [{ name, display_name, clis: [...], capabilities: [...] }]
    const matrices = Array.isArray(parsed) ? parsed : [];
    _matricesCache = matrices.length ? matrices : getFallbackMatrices();
    _matricesCacheTime = now;
    return _matricesCache;
  } catch (err) {
    // [win-review POST117] cli-hub absent/broken -> bundled fallback, NOT [] (silent no-op bug)
    if (global.YOY_DEBUG)
      logger.warn(`[capability-router] cli-hub unavailable, using bundled fallback matrices: ${err.message}`);
    _matricesCache = getFallbackMatrices();
    _matricesCacheTime = now;
    return _matricesCache;
  }
}

/**
 * Build a flat capability index: capabilityId → { matrix, id, intent, clis }
 */
async function buildCapabilityIndex() {
  const matrices = await fetchMatrices();
  const index = [];
  for (const m of matrices) {
    for (const cap of m.capabilities || []) {
      index.push({
        capabilityId: cap.id,
        intent: cap.intent || "",
        matrixName: m.name,
        matrixDisplay: m.display_name || m.name,
        clis: m.clis || [],
        providers: cap.providers || [],
      });
    }
  }
  return index;
}

/**
 * Score a text query against a capability entry.
 * Returns 0-100 score.
 */
function scoreCapability(query, cap) {
  const q = String(query || "")
    .toLowerCase()
    .trim();
  if (!q) return 0;

  let score = 0;

  // 1. Exact capability id token match (e.g. "video" in "video.search")
  const idParts = cap.capabilityId.split(".");
  for (const part of idParts) {
    if (q.includes(part) || part.includes(q)) score += 30;
  }

  // 2. Intent keywords match
  for (const [kw, targets] of Object.entries(INTENT_KEYWORDS)) {
    if (q.includes(kw) && targets.includes(cap.capabilityId)) {
      score += 60;
    }
  }

  // 3. Matrix display name match
  const md = cap.matrixDisplay.toLowerCase();
  if (q.includes(md) || md.includes(q)) score += 25;

  // 4. Capability intent text keyword overlap
  const intentWords = new Set(
    (cap.intent || "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 3),
  );
  const qWords = q.split(/[^a-z0-9]+/).filter((w) => w.length > 3);
  for (const qw of qWords) {
    if (intentWords.has(qw)) score += 8;
  }

  return Math.min(100, score);
}

/**
 * Route a capability query to the best matching capability + app.
 * @param {string} query - e.g. "video editing", "make a logo", "transcribe audio"
 * @param {function} isInstalled - async (cliName) => boolean, to filter to installed harnesses.
 *   MAY return a Set for O(1) batch lookups (recommended — avoids per-CLI exec).
 * @returns {Promise<Array>} Ranked matches [{ capabilityId, matrixName, cliEntryPoint, app, score }]
 */
async function routeCapability(query, isInstalled) {
  const index = await buildCapabilityIndex();
  if (!index.length) return [];

  // Single owner for install probes (batch Set + per-CLI): one bounded warn-once
  // instead of two silent catches that degraded to "not installed" — routing then
  // proceeded on a false negative, surfacing later as a wrong recommendation.
  let _probeWarned = false;
  const probeInstall = async (cli) => {
    try {
      const r = await (cli === undefined ? isInstalled() : isInstalled(cli));
      return cli === undefined ? (r instanceof Set ? r : null) : r;
    } catch (err) {
      if (!_probeWarned) {
        _probeWarned = true;
        logger.warn(
          `[capability-router] install probe failed (${cli === undefined ? "batch" : cli}); treating as not installed: ${err && err.message}`,
        );
      }
      return cli === undefined ? null : false;
    }
  };

  const installSet = isInstalled ? await probeInstall() : null;
  const installCache = new Map();
  const isInstalledCached = async (cli) => {
    if (installSet) return installSet.has(cli);
    if (installCache.has(cli)) return installCache.get(cli);
    const installed = isInstalled ? await probeInstall(cli) : false;
    installCache.set(cli, installed);
    return installed;
  };

  const scored = [];
  for (const cap of index) {
    const score = scoreCapability(query, cap);
    if (score <= 0) continue;

    // For each candidate CLI in this capability's matrix, check install status
    const candidates = [];
    for (const cli of cap.clis) {
      const cliEntryPoint = `cli-anything-${cli}`;
      const installed = await isInstalledCached(cli);
      candidates.push({ cli, cliEntryPoint, installed });
    }

    scored.push({
      capabilityId: cap.capabilityId,
      intent: cap.intent,
      matrixName: cap.matrixName,
      matrixDisplay: cap.matrixDisplay,
      score,
      candidates,
    });
  }

  // Sort: highest score first, installed-first tiebreak
  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const aInst = a.candidates.some((c) => c.installed) ? 1 : 0;
    const bInst = b.candidates.some((c) => c.installed) ? 1 : 0;
    return bInst - aInst;
  });

  return scored.slice(0, 8);
}

/**
 * Format router result for AI consumption.
 */
function formatRouteResult(results) {
  if (!results.length) return null;
  const lines = ["🎯 Capability routing results (ranked):", ""];
  for (const r of results) {
    const installed = r.candidates.filter((c) => c.installed);
    const notInstalled = r.candidates.filter((c) => !c.installed);
    lines.push(`  [${r.score}] ${r.capabilityId} (${r.matrixDisplay})`);
    if (installed.length) {
      lines.push(`       ✅ Installed: ${installed.map((c) => c.cliEntryPoint).join(", ")}`);
    }
    if (notInstalled.length) {
      lines.push(
        `       📦 Available: ${notInstalled
          .slice(0, 4)
          .map((c) => c.cli)
          .join(", ")}${notInstalled.length > 4 ? "…" : ""}`,
      );
    }
  }
  lines.push("");
  lines.push(
    'To use: { "app": "<app name>", "action": "<command>", "args": "..." } — or install a missing harness with: cli-hub install <name>',
  );
  return lines.join("\n");
}

module.exports = {
  routeCapability,
  formatRouteResult,
};
