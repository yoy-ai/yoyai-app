#!/usr/bin/env node
/**
 * dna-hub-backfill-scan.js — P2 [2026-12-05]
 *
 * ONE-SHOT backfill audit: run the lesson-admission-gate criteria against
 * the shared learning hub (~ 16K files) that pre-dates the gate. The gate
 * only filters NEW writes; this script reports what already slipped in
 * (READ-ONLY — writes a report, moves nothing).
 *
 * Usage: node scripts/ops/dna-hub-backfill-scan.js [--hub <dir>] [--limit N]
 */
"use strict";
const fs = require("fs");
const path = require("path");
const { admitLesson, substantiveText } = require("../../src/runtime/sdk/memory/lesson-admission-gate");

const ROOT = path.resolve(__dirname, "..", "..");
const HUB = process.argv.includes("--hub")
  ? process.argv[process.argv.indexOf("--hub") + 1]
  : "/Users/macmini1/YOY/internal-docs/learning";
const LIMIT = process.argv.includes("--limit")
  ? parseInt(process.argv[process.argv.indexOf("--limit") + 1], 10)
  : Infinity;

function main() {
  if (!fs.existsSync(HUB)) {
    console.error(`hub not found: ${HUB}`);
    process.exit(2);
  }
  const outPath = path.join(ROOT, "resources", "yoy-dna", "hub-backfill-report.json");
  const files = fs.readdirSync(HUB).filter((f) => f.endsWith(".md"));
  const capped = files.slice(0, LIMIT);
  const reject = [];
  const admit = { count: 0, byReason: {} };
  for (const f of capped) {
    // Preserve test-worker bypass semantics: this is an audit, so force-gate.
    const raw = fs.readFileSync(path.join(HUB, f), "utf8");
    const saved = { JEST_WORKER_ID: process.env.JEST_WORKER_ID, VITEST: process.env.VITEST };
    delete process.env.JEST_WORKER_ID; delete process.env.VITEST;
    const verdict = admitLesson({ key: f, value: raw, title: f, kind: "lesson", source: "backfill-scan" });
    process.env.JEST_WORKER_ID = saved.JEST_WORKER_ID; process.env.VITEST = saved.VITEST;
    if (verdict.admit) { admit.count++; admit.byReason[verdict.reason] = (admit.byReason[verdict.reason] || 0) + 1; }
    else reject.push({ file: f, reason: verdict.reason, bodyChars: verdict.bodyChars });
  }
  const summary = {
    scanned: capped.length, total: files.length,
    admitted: admit.count, rejected: reject.length,
    admitReasons: admit.byReason,
    rejectByReason: reject.reduce((m, r) => (m[r.reason] = (m[r.reason] || 0) + 1, m), {}),
    generatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(outPath, JSON.stringify({ summary, reject }, null, 2));
  console.log(`scanned ${summary.scanned}/${summary.total} files`);
  console.log(`admitted: ${summary.admitted}  rejected: ${summary.rejected}`);
  console.log(`reject reasons: ${JSON.stringify(summary.rejectByReason)}`);
  console.log(`report: ${outPath}`);
}
main();
