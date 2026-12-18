/**
 * deliverables-recent.js — [2026-11-11 LEVEL B of the report-storm fix]
 *
 * Problem: a restarted / scheduled-fired session had NO visibility of
 * deliverables already shipped for the same topic, so every fresh session
 * reflexively produced another "completion report" (4 near-identical AME
 * reports landed within 30 minutes on 2026-11-10, titles different enough
 * to bypass the G2 token-overlap gate).
 *
 * Fix: at scheduler fire time, arm-fire-family.js injects a
 * RECENT DELIVERABLES block (this module) into the task prompt, so the LLM
 * sees what already exists BEFORE it decides to create anything.
 *
 * Zero deps. Best-effort by contract — any failure returns [].
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

/**
 * List deliverables recorded in the last `hours` hours across all manifests.
 * @param {number} hours lookback window (default 24)
 * @returns {Array<{title: string, path: string, at: string, ageH: number}>}
 */
function _listRecentDeliverables(hours = 24) {
  try {
    const override = process.env.YOY_DELIVERABLE_MANIFEST_DIR;
    const dir = override || path.join(os.homedir(), "YOY", "shared-knowledge", "deliverable-manifests");
    const now = Date.now();
    const out = [];
    const entries = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
    for (const f of entries) {
      let m = null;
      try {
        m = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      } catch (_) {
        continue;
      }
      const files = Array.isArray(m.files) ? m.files : [];
      for (const f2 of files) {
        const t = Date.parse(f2.at || 0);
        if (!Number.isFinite(t)) continue;
        const ageH = (now - t) / 36e5;
        if (ageH >= 0 && ageH <= hours) {
          out.push({
            title: String(f2.title || m.topic || "untitled").slice(0, 100),
            path: String(f2.path || "unknown"),
            at: f2.at,
            ageH: Math.round(ageH * 10) / 10,
          });
        }
      }
    }
    out.sort((a, b) => b.ageH - a.ageH); // oldest first so newest lands nearest the prompt tail
    if (out.length > 10) return out.slice(-10); // cap at the 10 most recent
    return out;
  } catch (_) {
    return []; // best-effort: dedup context is advisory only
  }
}

module.exports = { _listRecentDeliverables };
