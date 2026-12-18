// ─── Token stats file logger (desktop path) ────────────────────────────────
// Mirrors engine.js _logTokenStats — same JSONL dir, same schema, path="desktop".
// Fire-and-forget; errors swallowed; zero impact on response quality.
const _tokenStatsDir = (() => {
  try {
    const appData = process.env.APPDATA || require("os").homedir();
    const dir = require("path").join(appData, "yoyai", "qa", "token-stats");
    require("fs").mkdirSync(dir, { recursive: true });
    return dir;
  } catch (e) {
    return null;
  }
})();


// [AME batch130 port 2026-11-01 — rewritten for the new logger location]
// Retention sweep: consumers read by explicit day only (relay-slash-commands
// single day; stage-stats-lib max 3 days back), so >90d files have zero
// consumers. One file/day forever = unbounded growth with no reader. Delete
// strictly-named YYYY-MM-DD.jsonl older than 90d; cap 400/run; 6h throttle;
// best-effort never-throws (same swallow contract).
const _TS_RETENTION_DAYS = 90;
const _TS_SWEEP_THROTTLE_MS = 6 * 60 * 60 * 1000;
let _tsLastSweep = 0;
function _sweepOldTokenStats() {
  if (Date.now() - _tsLastSweep < _TS_SWEEP_THROTTLE_MS) return;
  _tsLastSweep = Date.now();
  try {
    const fsMod = require("fs");
    const pathMod = require("path");
    const names = fsMod.readdirSync(_tokenStatsDir);
    const cutoff = new Date(Date.now() - _TS_RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const doomed = names.filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n) && n.slice(0, 10) < cutoff).slice(0, 400);
    for (const n of doomed) { try { fsMod.unlinkSync(pathMod.join(_tokenStatsDir, n)); } catch (_) { /* best-effort unlink; a concurrently-removed file is expected — skip */ } }
  } catch (_) { /* best-effort retention sweep — optional cleanup, non-fatal by contract */ }
}

function _logTokenStats(stats) {
  if (!_tokenStatsDir) return;
  try {
    _sweepOldTokenStats();
    const today = new Date().toISOString().slice(0, 10);
    const file = require("path").join(_tokenStatsDir, today + ".jsonl");
    const line = JSON.stringify({ ts: Date.now(), path: "desktop", ...stats }) + "\n";
    require("fs").appendFileSync(file, line, "utf8");
  } catch (e) {
    /* swallow — optional fire-and-forget telemetry, safe to ignore — never break AI call for logging */
  }
}
module.exports = { _logTokenStats };
