// hq-config-loader.js — YOY_BUILD_CONFIG parsing for HQ builds
// [2026-11-01] Extracted from the main.js inline block: BOM-strip + FAIL-LOUD.
//
// WHY fail-loud: a broken YOY_BUILD_CONFIG used to fall back SILENTLY to the
// standard-product data root. Incident 2026-11-01 (Jason, 02:41-05:58): a
// UTF-8 BOM written by a PowerShell edit made JSON.parse throw, the app fell
// back, and the agent ran on Felix Ho's LIVE data root (C:\YOY) for 3h15m —
// runtime state churned under another user's tree. An HQ instance with an
// unreadable config must STOP THE BOOT, never borrow another data root.
// Standard product (no env var) is 100% unaffected: loadHqConfig("") → null.

const fs = require("fs");
const path = require("path");
const os = require("os");

function loadHqConfig(envValue) {
  if (!envValue) {
    // [2026-12-24 HEADLESS LANE] standard product is never headless — clear any inherited env.
    require("../runtime/headless-mode").setHeadlessFromConfig(null);
    return null;
  }
  let raw;
  try {
    raw = fs.readFileSync(envValue, "utf8");
  } catch (e) {
    throw new Error(
      `[HQ] build config file unreadable (${envValue}): ${e.message} — refusing to fall back to the standard data root (2026-11-01 Felix-Ho incident rule)`,
    );
  }
  // PowerShell 5.1 `Out-File -Encoding utf8` / Set-Content write a UTF-8 BOM;
  // JSON.parse rejects it. Strip before parsing (config stays byte-untouched).
  const cleaned = String(raw).replace(/^\uFEFF/, "");
  let cfg;
  try {
    cfg = JSON.parse(cleaned);
  } catch (e) {
    throw new Error(
      `[HQ] build config is not valid JSON (${envValue}): ${e.message} — refusing to fall back to the standard data root (2026-11-01 Felix-Ho incident rule)`,
    );
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    throw new Error(
      `[HQ] build config must be a JSON object (${envValue}) — refusing to fall back to the standard data root`,
    );
  }
  // Resolve ~ in dataRoot for Mac HQ builds (e.g. ~/YOY-Charles → /Users/x/YOY-Charles)
  if (typeof cfg.dataRoot === "string" && cfg.dataRoot.startsWith("~")) {
    cfg.dataRoot = path.join(os.homedir(), cfg.dataRoot.slice(1));
  }
  // [2026-12-24 HEADLESS LANE] one boot contract: headless:true → YOY_HEADLESS=1.
  // Done here (not in main.js) so the flag is live for every consumer of the config
  // and main.js keeps its size ratchet.
  require("../runtime/headless-mode").setHeadlessFromConfig(cfg);
  return cfg;
}

module.exports = { loadHqConfig };
