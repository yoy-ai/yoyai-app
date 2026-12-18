#!/usr/bin/env node
"use strict";
/**
 * V6 P4-b — backfill a topic archive from the DCI corpus.
 *
 * Usage:
 *   node scripts/backfill-archive.js --agent ~/YOY/Fay --topic home --dry-run
 *   node scripts/backfill-archive.js --agent ~/YOY/Fay --topic home
 *
 * Safety: dry-run first. Without --dry-run the archive is APPENDED to (never
 * rewritten) and dedup makes repeat runs no-ops.
 */

const path = require("path");
const fs = require("fs");

function arg(name, def) {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return def;
  const v = process.argv[i + 1];
  return v && !v.startsWith("--") ? v : true;
}

const agentDir = String(arg("agent", process.env.YOY_AGENT_DIR || path.join(require("os").homedir(), "YOY", "Fay")));
const topicId = String(arg("topic", "home"));
const dryRun = !!arg("dry-run", false);
const beforeTsArg = arg("before-ts", null);
const maxMessages = Number(arg("max", 0)) || 0;

const sdk = path.join(__dirname, "..", "src", "runtime", "sdk");
const backfill = require(path.join(sdk, "archive-backfill.js"));

let paths;
try {
  paths = require(path.join(__dirname, "..", "src", "runtime", "paths.js"));
} catch (e) {
  paths = null;
}

const topicsRoot = paths ? paths.getPath("topics", agentDir) : path.join(agentDir, "topics");

const corpusDir = path.join(agentDir, "dci-corpus");
const corpusFiles = ["desktop.jsonl", "telegram.jsonl", "yoy-link.jsonl"]
  .map((f) => path.join(corpusDir, f))
  .filter((f) => fs.existsSync(f));

if (corpusFiles.length === 0) {
  console.error(`[backfill] no corpus files under ${corpusDir}`);
  process.exit(2);
}

let beforeTs = 0;
if (beforeTsArg && beforeTsArg !== true) {
  const parsed = Date.parse(String(beforeTsArg));
  if (!Number.isFinite(parsed)) {
    console.error(`[backfill] --before-ts not a date: ${beforeTsArg}`);
    process.exit(2);
  }
  beforeTs = parsed;
}

console.log(`[backfill] agent=${agentDir}`);
console.log(`[backfill] topicsRoot=${topicsRoot} topic=${topicId} dryRun=${dryRun}`);
console.log(`[backfill] corpus=${corpusFiles.length} file(s) beforeTs=${beforeTs ? new Date(beforeTs).toISOString() : "(all)"}`);

const report = backfill.backfillFromCorpus({
  topicsRoot,
  topicId,
  corpusFiles,
  beforeTs: beforeTs || undefined,
  dryRun,
  maxMessages,
});

console.log(JSON.stringify(report, null, 2));

if (report.error) {
  console.error(`[backfill] FAILED: ${report.error}`);
  process.exit(1);
}

if (dryRun) {
  console.log(`[backfill] DRY RUN — would build ${report.messagesBuilt} messages. Re-run without --dry-run to write.`);
} else {
  console.log(`[backfill] DONE — appended ${report.appended}, duplicates skipped ${report.skippedDuplicates}, archive now ${report.totalArchiveLines} lines`);
}
