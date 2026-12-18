#!/usr/bin/env node
/**
 * Sync knip `entry` list from renderer HTML <script src> tags.
 *
 * Root cause fix (2026-11-02, W31x dead-code audit): knip v6 has no HTML plugin,
 * so renderer JS files loaded only via <script defer src="js/x.js"> in
 * index.html/login.html/pricing.html were reported as "unused files" — a FALSE
 * POSITIVE class that caused dead-code batch1 to wrongly delete 7 live files
 * (restored in 40acbea33). This script extracts every local script src from
 * every renderer HTML file and merges them into package.json -> knip.entry.
 *
 * Why explicit entries instead of a broad `src/renderer/js/*.js` glob:
 * a glob would also mark genuinely dead renderer files as live and hide them
 * from future audits. Entries are derived from real HTML references only.
 *
 * Run after adding any new <script src> to an HTML file:
 *     node scripts/sync-knip-entries.cjs
 * Then verify: npx knip --no-progress
 *
 * Ported from scripts/sync-knip-entries.py because .gitignore excludes *.py.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..");
const PKG = path.join(REPO, "package.json");
const RENDERER = path.join(REPO, "src", "renderer");

const HTML_SCRIPT_RE = /<script[^>]*\bsrc="([^"]+\.js)"/gi;

function main() {
  const pkgRaw = fs.readFileSync(PKG, "utf8");
  const pkg = JSON.parse(pkgRaw);
  pkg.knip = pkg.knip || {};
  pkg.knip.entry = pkg.knip.entry || [];
  const entry = pkg.knip.entry;

  const found = new Set();
  const htmlFiles = fs
    .readdirSync(RENDERER)
    .filter((f) => f.toLowerCase().endsWith(".html"))
    .sort();

  for (const html of htmlFiles) {
    const htmlPath = path.join(RENDERER, html);
    const text = fs.readFileSync(htmlPath, "utf8");
    let m;
    HTML_SCRIPT_RE.lastIndex = 0;
    while ((m = HTML_SCRIPT_RE.exec(text)) !== null) {
      const src = m[1];
      if (/^https?:/i.test(src) || src.startsWith("//")) continue; // CDN / external
      const abs = path.resolve(path.dirname(htmlPath), src);
      const rel = path.relative(REPO, abs).split(path.sep).join("/");
      found.add(rel);
    }
  }

  const existing = new Set(entry);
  const added = [...found].filter((f) => !existing.has(f)).sort();

  entry.push(...added);
  entry.sort();

  const missingOnDisk = entry.filter(
    (e) => !e.includes("*") && !fs.existsSync(path.join(REPO, e))
  );

  fs.writeFileSync(PKG, JSON.stringify(pkg, null, 2) + "\n", "utf8");

  console.log(`HTML-SCRIPT-ENTRIES=${found.size}`);
  console.log(`ADDED=${added.length}`);
  for (const a of added) console.log(`  + ${a}`);
  if (missingOnDisk.length) {
    console.log(`WARN-ENTRY-NOT-ON-DISK=${missingOnDisk.length}`);
    for (const m of missingOnDisk) console.log(`  ! ${m}`);
  }
  return 0;
}

process.exit(main());
