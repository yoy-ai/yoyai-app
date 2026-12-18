/**
 * Weekly Learning Briefing — YOY Proactive AI (P1-a, 2026-08-23)
 *
 * Closes the learning loop: scan 7 days of daily logs + dci/learning/ lessons, fire ONE
 * YAR.run() prompt, save dci/briefings/YYYY-Www.md, broadcast through the same executionFn
 * pipeline as the morning briefing. NOT an hourly check: a 60s tick acting only Monday 09:00
 * Sydney, and the digest file IS the once-per-week guard. Never throws — each degradation
 * leaves one bounded debug trail.
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");
const logger = require("../logger.js");

// ── Module refs ───────────────────────────────────────────────────────────
let _config = null;
let _executionFn = null; // The YAR.run() wrapper passed from relay.js
let _dataDir = null;
let _briefingTimer = null;

// ── Bounded scan-trail: one line per degradation site, ever ────────────────
const _scanWarned = new Set();
function _scanWarnOnce(site, msg) {
  if (_scanWarned.has(site)) return;
  _scanWarned.add(site);
  logger.debug("[WeeklyBriefing] " + site + ": " + msg);
}

/** Single owner: unknown throwable -> log-safe string (replaces 6 inline copies). */
function _errText(err) {
  return err?.message ? err.message : String(err);
}

/** ISO week key like "2026-W34" (used for filename + once-per-week guard) */
function _isoWeekKey(d = new Date()) {
  const date = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = date.getUTCDay() || 7; // Mon=1..Sun=7
  date.setUTCDate(date.getUTCDate() + 4 - dayNum); // Thursday of this ISO week
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((date - yearStart) / 86400000 + 1) / 7);
  return date.getUTCFullYear() + "-W" + String(weekNo).padStart(2, "0");
}

/** Resolve dirs from dataDir — mirrors dci-index.js conventions */
function _dirs() {
  if (!_dataDir) return null;
  const memories = getPath("memoryDci", _dataDir);
  return {
    dailyLog: path.join(memories, "daily"), // real logs (93 files, P0-fixed path)
    learning: path.join(memories, "learning"), // per-user lessons (P0-fixed write target)
    briefings: path.join(memories, "briefings"),
  };
}

/** Single owner for the digest file path (guard + write + status must agree) */
function _weeklyDigestPath(dirs, weekKey) {
  return path.join(dirs.briefings, weekKey + ".md");
}

/** Single owner: readdir -> [] + ONE bounded trail (replaces 2 inline wrappers). */
function _readDirSafe(dir, site) {
  try {
    return fs.readdirSync(dir);
  } catch (err) {
    _scanWarnOnce(site, _errText(err));
    return [];
  }
}

/** Collect: last-7-days daily log filenames + lessons added in last 7 days */
function _collectWeek() {
  const dirs = _dirs();
  if (!dirs) return { dailyLogs: [], lessons: [] };
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
  const sinceYmd = new Date(cutoff).toISOString().slice(0, 10);

  // daily logs are named by date (2026-08-22.md / .jsonl); ISO dates compare
  // lexically, so slice(0,10) >= sinceYmd is the original date comparison.
  // best-effort probe: unreadable/missing daily-log dir means an empty week for
  // this source only — the digest still builds from lessons, so continuing is safe.
  const dailyLogs = _readDirSafe(dirs.dailyLog, "daily-log scan")
    .filter((f) => /^\d{4}-\d{2}-\d{2}/.test(f) && f.slice(0, 10) >= sinceYmd)
    .map((f) => path.join(dirs.dailyLog, f));

  // best-effort probe: no learning dir yet (fresh install) = no lessons.
  const lessons = _readDirSafe(dirs.learning, "learning scan")
    .filter((f) => f.endsWith(".md"))
    .map((f) => path.join(dirs.learning, f))
    // optional per-file probe: file vanished between readdir and stat — safe to
    // ignore: skip it, the rest of the week's lessons still collect.
    .filter((p) => {
      try {
        return fs.statSync(p).mtimeMs >= cutoff;
      } catch (err) {
        _scanWarnOnce("lesson stat " + path.basename(p), _errText(err));
        return false;
      }
    });

  return { dailyLogs: dailyLogs.sort(), lessons: lessons.sort() };
}

/**
 * Wire refs. Called from RoutineAgent.init() / relay.js — same as morning briefing.
 */
function initWeeklyBriefing({ config, executionFn, dataDir }) {
  _config = config || null;
  _executionFn = executionFn || null;
  _dataDir = dataDir || null;
  _scheduleNextWeekly();
  logger.debug("[WeeklyBriefing] Initialized (P1-a learning loop)");
}

/** Single owner for timer teardown: clear AND null, so no caller leaves a stale id. */
function _stopTimer() {
  if (_briefingTimer) clearInterval(_briefingTimer);
  _briefingTimer = null;
}

function updateWeeklyBriefingConfig(config) {
  _config = config;
  _stopTimer();
  _scheduleNextWeekly();
}

function _scheduleNextWeekly() {
  _stopTimer();

  // Weekly briefing rides along whenever proactive AI is on — no separate
  // toggle needed (it's the learning loop, not a user-facing feature).
  const enabled = _config?.proactive?.morningBriefing?.enabled;
  if (!enabled) {
    logger.debug("[WeeklyBriefing] Proactive AI disabled — skipping");
    return;
  }

  _briefingTimer = setInterval(() => {
    try {
      const now = new Date();
      // Monday = start of ISO week. Fire 09:00 local.
      if (now.getDay() !== 1) return;
      if (now.getHours() !== 9 || now.getMinutes() !== 0) return;
      const weekKey = _isoWeekKey(now);
      const dirs = _dirs();
      if (!dirs) return;
      // Once-per-week guard
      if (fs.existsSync(_weeklyDigestPath(dirs, weekKey))) return;
      triggerWeeklyBriefing();
    } catch (err) {
      // non-fatal timer guard — safe to ignore: never throw in setInterval.
      // Bounded trail keeps the failure visible without spamming.
      logger.debug("[WeeklyBriefing] timer tick error: " + _errText(err));
    }
  }, 60000);

  logger.debug("[WeeklyBriefing] Watching for Monday 09:00 (learning digest)");
}

/**
 * Build the weekly learning digest prompt. The LLM reads the files itself
 * via read_file (full fidelity, no context stuffing).
 */
function _buildWeeklyPrompt(dailyLogs, lessons) {
  const userName = _config?.personality?.userName || "the user";
  return [
    "Weekly Learning Briefing for " + userName + " (" + _isoWeekKey() + ")",
    "",
    "You are generating the weekly learning digest. Read these source files with read_file():",
    "",
    "## Daily logs (past 7 days):",
    ...(dailyLogs.length > 0 ? dailyLogs.map((p) => "- " + p) : ["- (none found — note this in the digest]"]),
    "",
    "## New lessons this week (dci/learning):",
    ...(lessons.length > 0 ? lessons.map((p) => "- " + p) : ["- (none found]"]),
    "",
    "Produce a digest in this structure:",
    "1. **Week at a glance** — 3-5 bullets of what happened",
    "2. **Lessons learned** — distilled insights (not transcripts), each one actionable",
    "3. **Recurring themes/pain points** — anything that came up 2+ times",
    "4. **Recommended focus for next week** — based on the patterns",
    "",
    "Keep it under 600 words. Be specific, cite dates. Write in the same language the logs use.",
  ].join("\n");
}

/**
 * Fire the weekly briefing. Result is saved to dci/briefings/ + returned.
 */
async function triggerWeeklyBriefing() {
  if (!_executionFn) {
    logger.debug("[WeeklyBriefing] No executionFn — cannot run");
    return { success: false, error: "No execution function wired" };
  }
  const weekKey = _isoWeekKey();
  logger.debug("[WeeklyBriefing] Firing weekly learning briefing (" + weekKey + ")...");
  try {
    const dirs = _dirs();
    fs.mkdirSync(dirs.briefings, { recursive: true });
    const { dailyLogs, lessons } = _collectWeek();
    const prompt = _buildWeeklyPrompt(dailyLogs, lessons);
    const result = await _executionFn({
      id: "weekly-briefing-" + weekKey,
      label: "Weekly Learning Briefing",
      prompt: prompt,
      task: prompt,
      message: "Weekly Learning Briefing (" + weekKey + ")",
    });
    // Persist digest (LLM's reply text) — this file is ALSO the once-per-week guard
    const body =
      typeof result === "string" ? result : result?.content || result?.text || JSON.stringify(result, null, 2);
    const header = `# Weekly Learning Digest — ${weekKey}\n\n_Generated: ${new Date().toISOString()} · Sources: ${dailyLogs.length} daily logs, ${lessons.length} lessons_\n\n`;
    const digestPath = _weeklyDigestPath(dirs, weekKey);
    fs.writeFileSync(digestPath, header + body, "utf8");
    logger.debug("[WeeklyBriefing] ✅ Digest saved: " + digestPath);
    return { success: true, weekKey, savedTo: digestPath };
  } catch (err) {
    logger.debug("[WeeklyBriefing] Failed: " + _errText(err));
    return { success: false, error: _errText(err) };
  }
}

function getWeeklyBriefingStatus() {
  const dirs = _dirs();
  if (!dirs) return { enabled: false, dataDir: null };
  const weekKey = _isoWeekKey();
  return {
    enabled: !!_config?.proactive?.morningBriefing?.enabled,
    dataDir: _dataDir,
    thisWeekDone: fs.existsSync(_weeklyDigestPath(dirs, weekKey)),
    briefingsDir: dirs.briefings,
  };
}

module.exports = {
  initWeeklyBriefing,
  updateWeeklyBriefingConfig,
  triggerWeeklyBriefing,
  getWeeklyBriefingStatus,
  shutdown: _stopTimer,
};
