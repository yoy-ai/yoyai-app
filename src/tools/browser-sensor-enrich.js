/**
 * YOY Browser Sensor — Enrichment layer (p28-u005, ported to macOS p29-u003) [PLATFORM: CROSS-PLATFORM - pure CDP, zero platform API]
 *
 * Sits ON TOP of browser-sensor-core.js discover() output (win32/mac discovery halves both feed it). Adds two things
 * per tab without changing the core pipeline:
 *
 *   1. THUMBNAIL  attach to the tab's own WS endpoint and run
 *                 Page.captureScreenshot (jpeg, small). Saved to disk —
 *                 only the file PATH enters the LLM context, never base64.
 *   2. CAPABILITY annotate what YOY can actually do with each tab:
 *                 canInteract, actions[], restricted reason.
 *
 * Safety: still read-only. Enrichment never navigates, clicks or focuses.
 * Every per-tab failure degrades (thumb=null + warning), never throws.
 */

const fs = require("fs");
const path = require("path");
const { defaultThumbDir } = require("./browser-thumb-dir");

const SPECIAL_SCHEMES = [
  "chrome:",
  "edge:",
  "brave:",
  "vivaldi:",
  "about:",
  "devtools:",
  "chrome-extension:",
  "view-source:",
];

/**
 * Pure: what can YOY do with this tab? Driven only by the tab object.
 * http/https pages are fully interactive; browser-internal pages get an
 * honest annotation instead of a fake "interactive".
 */
function capabilitiesForTab(tab) {
  const url = String((tab && tab.url) || "");
  const type = String((tab && tab.type) || "page");
  let scheme = "";
  try {
    scheme = new URL(url).protocol.toLowerCase();
  } catch (err) {
    // Malformed URL is NOT the same failure as "unknown scheme": the old
    // `scheme = ""` fallback fell through to `unknown scheme ""`, which told
    // the caller the wrong thing and destroyed the parse error entirely.
    return {
      canInteract: false,
      restricted: true,
      reason: `unparseable URL (${String((err && err.message) || err).slice(0, 160)}): ${url.slice(0, 120)}`,
      actions: [],
    };
  }

  if (type !== "page") {
    return { canInteract: false, restricted: true, reason: `target type "${type}" is not a page`, actions: [] };
  }
  if (!url) {
    return { canInteract: false, restricted: true, reason: "no URL (unloaded tab)", actions: [] };
  }
  if (scheme === "devtools:" || url.startsWith("chrome-extension:") || url.startsWith("view-source:")) {
    return {
      canInteract: false,
      restricted: true,
      reason: "devtools/extension targets reject CDP page commands",
      actions: [],
    };
  }
  if (
    scheme.startsWith("chrome") ||
    scheme === "edge:" ||
    scheme === "brave:" ||
    scheme === "vivaldi:" ||
    scheme === "about:"
  ) {
    return {
      canInteract: true,
      restricted: true,
      reason: "browser-internal page: navigate/observe OK, scripted DOM access may be refused",
      actions: ["observe", "navigate"],
    };
  }
  if (scheme === "http:" || scheme === "https:") {
    const isPdf = /\.pdf($|\?)/i.test(url) || /\/docs\/viewer/i.test(url);
    return {
      canInteract: true,
      restricted: false,
      reason: isPdf ? "web page (PDF viewer: click/observe only, typing has no DOM)" : "normal web page",
      actions: isPdf ? ["observe", "click", "screenshot"] : ["navigate", "click", "type", "screenshot", "evaluate"],
    };
  }
  return {
    canInteract: false,
    restricted: true,
    reason: `unknown scheme "${scheme}"`,
    actions: [],
  };
}

/**
 * Attach to ONE tab and grab a jpeg thumbnail.
 * `captureFn(wsUrl|httpPort, tab)` is injected for testability.
 * Returns { thumb: absolutePath|null, warning: string|null }.
 */
async function captureTabThumbnail(tab, opts) {
  const thumbDir = opts.thumbDir;
  const captureFn = opts.captureFn;
  try {
    if (!thumbDir) return { thumb: null, warning: "no thumbDir configured" };
    fs.mkdirSync(thumbDir, { recursive: true });
    const safeName =
      String(tab.targetId || "tab")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 24) || "tab";
    const outPath = path.join(thumbDir, `${Date.now()}-${safeName}.jpg`);
    const b64 = await captureFn(tab); // injected — returns jpeg base64 or throws
    if (!b64 || typeof b64 !== "string") return { thumb: null, warning: "capture returned nothing" };
    fs.writeFileSync(outPath, Buffer.from(b64, "base64"));
    const size = fs.statSync(outPath).size;
    if (size < 200) {
      // A real viewport jpeg is never this small; blank capture guard.
      // If the blank file cannot be removed the caller MUST learn about it:
      // every blank capture otherwise leaves an invisible jpg residue in
      // thumbDir (Date.now()-named, so it accumulates and never self-heals).
      try {
        fs.unlinkSync(outPath);
      } catch (err) {
        return {
          thumb: null,
          warning: `capture too small (blank?) and cleanup failed, residue at ${outPath}: ${String((err && err.message) || err).slice(0, 160)}`,
        };
      }
      return { thumb: null, warning: "capture too small (blank?)" };
    }
    return { thumb: outPath, warning: null };
  } catch (e) {
    return { thumb: null, warning: `thumbnail failed: ${(e && e.message) || e}` };
  }
}

/**
 * Enrich a full sensor report in place (and return it).
 * options:
 *   thumbDir   — where thumbnails are written (default: <dataRoot>/browser-sensor/thumbs)
 *   maxThumbs  — cap per browser (default 6) so a 40-tab browser is not shot 40×
 *   captureFn  — async (tab) => base64 jpeg (injected; production impl in tool wiring)
 */
async function enrichReport(report, options = {}) {
  const opts = {
    thumbDir: options.thumbDir || defaultThumbDir(),
    maxThumbs: options.maxThumbs || 6,
    captureFn: options.captureFn || null,
  };
  const warnings = [];
  if (!report || !Array.isArray(report.browsers)) return report;

  for (const b of report.browsers) {
    let shot = 0;
    for (const tab of b.tabs || []) {
      tab.capabilities = capabilitiesForTab(tab);
      if (tab.capabilities.canInteract && opts.captureFn && shot < opts.maxThumbs && tab.type === "page") {
        const res = await captureTabThumbnail(tab, opts);
        if (res.thumb) {
          tab.thumbPath = res.thumb;
          shot += 1;
        }
        if (res.warning) warnings.push(`port ${b.debugPort} tab "${(tab.title || "").slice(0, 40)}": ${res.warning}`);
      }
    }
  }
  if (warnings.length) report.warnings = [...(report.warnings || []), ...warnings];
  return report;
}

/** Token-cheap text view including capability tags. */
function formatEnriched(report) {
  const r = report || {};
  if (!r.browsers || !r.browsers.length) return "No CDP-reachable browsers found.";
  const lines = [];
  for (const b of r.browsers) {
    lines.push(`${b.name} (port ${b.debugPort})`);
    for (const t of b.tabs || []) {
      const cap = t.capabilities || {};
      const tag = cap.restricted ? "RESTRICTED" : "OK";
      const thumb = t.thumbPath ? ` thumb=${t.thumbPath}` : "";
      const why = cap.reason ? ` (${cap.reason})` : "";
      lines.push(`  [${tag}] ${t.title || "(untitled)"} — ${t.url}${thumb}${why}`);
    }
  }
  return lines.join("\n");
}

module.exports = { capabilitiesForTab, captureTabThumbnail, enrichReport, formatEnriched, SPECIAL_SCHEMES };
