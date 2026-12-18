#!/usr/bin/env node
/**
 * audit-lesson-evidence.js — [2026-10-28] Boss directive: production hard gate
 * Scans shared learning repositories for garbage lesson evidence ("[object Object]")
 * so that corrupted evidence writers are DETECTED even when they live outside
 * this repo (e.g. legacy runtime layers). Exit 1 when garbage found → CI/cron alert.
 *
 * Background: LessonExtractor.js (L245,L318) and OutcomeLearning.js (_evidenceToText)
 * both have safe serialization since 2026-09-19/20, yet shared lesson files emitted
 * "Evidence[block_run]: [object Object]" on 2026-10-28 — proving an external writer
 * with the old bug is still active. This audit makes that visible until the writer
 * is migrated to the fixed path.
 *
 * Usage: node scripts/audit-lesson-evidence.js [--paths dir1,dir2] [--write-report file]
 */
const fs = require("fs");
const path = require("path");

const DEFAULT_PATHS = [
  "/Users/macmini1/YOY/internal-docs/learning",
  path.join(process.env.HOME || "", "YOY/GraceRoy/profile/memories/dci/learning"),
];
const GARBAGE_PATTERNS = [
  { name: "object-object", re: /\[object Object\]/g },
  { name: "undefined-evidence", re: /Evidence\[[^\]]*\]:\s*undefined/g },
  { name: "empty-evidence", re: /Evidence\[[^\]]*\]:\s*$/gm },
];
const MAX_FILE_BYTES = 2 * 1024 * 1024; // skip huge files
const RECENT_DAYS = 14; // only files touched recently matter for "active writer"

function listMdFiles(dir) {
  const out = [];
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...listMdFiles(p));
      else if (e.isFile() && e.name.endsWith(".md")) out.push(p);
    }
  } catch (_) { /* unreadable dir — skip */ }
  return out;
}

function main() {
  const argPaths = (() => {
    const i = process.argv.indexOf("--paths");
    if (i > -1 && process.argv[i + 1]) return process.argv[i + 1].split(",").map((s) => s.trim());
    return null;
  })();
  const reportIdx = process.argv.indexOf("--write-report");
  const reportFile = reportIdx > -1 ? process.argv[reportIdx + 1] : null;

  const roots = argPaths || DEFAULT_PATHS;
  const cutoff = Date.now() - RECENT_DAYS * 86400_000;
  const findings = [];
  const scanned = { files: 0, recent: 0 };

  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    for (const f of listMdFiles(root)) {
      scanned.files++;
      let st;
      try { st = fs.statSync(f); } catch (_) { continue; }
      const isRecent = st.mtimeMs >= cutoff;
      if (!isRecent) continue; // historical garbage is known; active writer is the target
      scanned.recent++;
      if (st.size > MAX_FILE_BYTES) continue;
      let text;
      try { text = fs.readFileSync(f, "utf8"); } catch (_) { continue; }
      for (const { name, re } of GARBAGE_PATTERNS) {
        const matches = text.match(re);
        if (matches && matches.length) {
          findings.push({ file: f, pattern: name, count: matches.length, mtime: st.mtime.toISOString() });
        }
      }
    }
  }

  const summary = {
    scannedTotal: scanned.files,
    scannedRecent14d: scanned.recent,
    garbageFindings: findings.length,
    byPattern: findings.reduce((a, f) => ((a[f.pattern] = (a[f.pattern] || 0) + f.count), a), {}),
    files: findings.slice(0, 20),
    generatedAt: new Date().toISOString(),
  };

  if (reportFile) {
    try { fs.writeFileSync(reportFile, JSON.stringify(summary, null, 2)); } catch (_) {}
  }
  console.log(JSON.stringify(summary, null, 2));
  process.exit(findings.length ? 1 : 0);
}

main();
