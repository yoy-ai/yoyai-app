"use strict";
/**
 * V6 P4-b — DCI corpus -> archive backfill.
 *
 * WHY THIS EXISTS
 * ---------------
 * The append-only archive only starts when V6 P1 shipped (for `home` that is
 * 2026-11-04T13:57Z). Every turn older than that survives today only as a
 * folded summary blob inside history.json, so `recall_original` cannot reach the
 * original text. The DCI corpus (dci-corpus/*.jsonl) still holds those turns
 * verbatim as {timestamp, user, assistant} pairs — this module replays them into
 * the archive so the full history becomes recoverable.
 *
 * DESIGN CONSTRAINTS (do not break these)
 * ---------------------------------------
 * 1. The archive stays APPEND-ONLY. We never rewrite or reorder the file. Older
 *    records are appended at the end; `readArchive()` sorts by `ts`, so the
 *    physical position in the file is irrelevant.
 * 2. Dedup is delegated to `appendToArchive()` (sha1 over role+ts+text), which
 *    means re-running the backfill is a no-op instead of a duplicate storm.
 * 3. Nothing is deleted: the existing live records are untouched.
 * 4. Text is normalised through `projection.textOnly()` so images/binary can
 *    never enter the archive (same guard as the live path).
 */

const fs = require("fs");
const projection = require("./history-projection");
const logger = require("../logger");

function _numTs(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * One corpus row ({timestamp, user, assistant}) -> two archive messages.
 * The assistant message is stamped ts+1 so the user->assistant order survives
 * the archive's stable ts sort.
 */
function corpusRowToMessages(row) {
  const out = [];
  if (!row) return out;
  const ts = _numTs(Date.parse(row.timestamp));
  if (!ts) return out;
  const user = projection.textOnly(row.user || "");
  const assistant = projection.textOnly(row.assistant || "");
  if (user) out.push({ ts, timestamp: ts, role: "user", type: null, text: user });
  if (assistant) out.push({ ts: ts + 1, timestamp: ts + 1, role: "assistant", type: null, text: assistant });
  return out;
}

function _readCorpusFile(file) {
  const rows = [];
  let bad = 0;
  try {
    const raw = fs.readFileSync(file, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        rows.push(JSON.parse(line));
      } catch (_e) {
        bad++;
      }
    }
  } catch (_e) {
    return { rows, bad, error: "unreadable" };
  }
  return { rows, bad, error: null };
}

/**
 * Replay corpus rows into a topic archive.
 *
 * @param {object} opts
 * @param {string} opts.topicsRoot  topics root (paths.getPath("topics", dataDir))
 * @param {string} opts.topicId     topic id, e.g. "home"
 * @param {string[]} opts.corpusFiles  absolute paths to *.jsonl corpus files
 * @param {number} [opts.beforeTs]  only backfill rows strictly older than this
 * @param {boolean} [opts.dryRun]   convert + count but never write
 * @param {number} [opts.maxMessages] hard cap on messages handed to the archive
 */
function backfillFromCorpus(opts = {}) {
  const topicsRoot = String(opts.topicsRoot || "").trim();
  const topicId = String(opts.topicId || "").trim();
  const files = Array.isArray(opts.corpusFiles) ? opts.corpusFiles : [];
  const beforeTs = _numTs(opts.beforeTs) || Infinity;
  const dryRun = !!opts.dryRun;
  const maxMessages = Number.isInteger(opts.maxMessages) ? opts.maxMessages : 0;

  const report = {
    topicId,
    files: [],
    rowsRead: 0,
    rowsSkippedByTime: 0,
    messagesBuilt: 0,
    appended: 0,
    skippedDuplicates: 0,
    dryRun,
    error: null,
  };

  if (!topicsRoot || !topicId) {
    report.error = "missing-topicsRoot-or-topicId";
    return report;
  }
  if (files.length === 0) {
    report.error = "no-corpus-files";
    return report;
  }

  const messages = [];
  for (const f of files) {
    const { rows, bad, error } = _readCorpusFile(f);
    report.files.push({ file: f, rows: rows.length, badLines: bad, error });
    if (error) continue;
    for (const row of rows) {
      report.rowsRead++;
      const ts = _numTs(Date.parse(row.timestamp));
      if (!ts || ts >= beforeTs) {
        report.rowsSkippedByTime++;
        continue;
      }
      const built = corpusRowToMessages(row);
      for (const m of built) messages.push(m);
    }
  }

  messages.sort((a, b) => a.ts - b.ts || String(a.role).localeCompare(String(b.role)));
  const capped = maxMessages > 0 ? messages.slice(0, maxMessages) : messages;
  report.messagesBuilt = capped.length;

  if (dryRun) return report;

  const res = projection.appendToArchive(topicsRoot, topicId, capped);
  report.appended = res && res.appended ? res.appended : 0;
  report.skippedDuplicates = res && res.skipped ? res.skipped : 0;
  report.totalArchiveLines = res && res.total ? res.total : 0;
  if (res && res.ok === false) report.error = res.reason || "append-failed";
  logger.info(
    `[V6/backfill] topic=${topicId} rows=${report.rowsRead} built=${report.messagesBuilt} ` +
      `appended=${report.appended} dup=${report.skippedDuplicates} total=${report.totalArchiveLines || "?"}`,
  );
  return report;
}

module.exports = { corpusRowToMessages, backfillFromCorpus };
