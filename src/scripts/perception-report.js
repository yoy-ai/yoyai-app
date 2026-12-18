#!/usr/bin/env node
/**
 * perception-report.js — turn the governor audit log into the number that was
 * previously unmeasurable: how much of our perception was pixels?
 *
 * The governor writes one ndjson row per perception event (hit/record/expired/
 * invalidate) to $YOY_PERCEPTION_GOVERNOR_LOG (default: tmpdir). This script
 * reads that file and prints:
 *
 *   - how many perceptions came from each rung of the ladder
 *   - pixelShare  = (vision + screenshot) / total   ← the habit being fixed
 *   - the top actions that invalidated perception (where we move most)
 *
 * Usage:
 *   node src/scripts/perception-report.js [path-to-ndjson]
 *
 * Exit code is 0 even on an empty log — a missing log means "no perception yet",
 * not an error.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

const file =
  process.argv[2] ||
  process.env.YOY_PERCEPTION_GOVERNOR_LOG ||
  path.join(os.tmpdir(), "yoy-perception-governor.ndjson");

function fail(msg) {
  console.error(msg);
  process.exit(0); // no log is a valid state, never a crash
}

if (!fs.existsSync(file))
  fail(
    `No perception audit log yet at ${file}\n(That means nothing has perceived since the governor was wired — not an error.)`,
  );

let raw;
try {
  raw = fs.readFileSync(file, "utf8");
} catch (e) {
  fail(`Cannot read ${file}: ${e.message}`);
}

const rows = raw
  .split("\n")
  .filter(Boolean)
  .map((line) => {
    try {
      return JSON.parse(line);
    } catch (_) {
      return null;
    }
  })
  .filter(Boolean);

if (!rows.length) fail(`Log at ${file} has no valid rows yet.`);

const bySource = { dom: 0, a11y: 0, vision: 0, screenshot: 0 };
const invalidations = {};
let hits = 0;
let expired = 0;
let avoided = 0; // captures refused because structured state was already fresh
let pixelNeeds = 0; // captures that declared a genuine pixel need

for (const r of rows) {
  if (r.kind === "record" && r.source in bySource) bySource[r.source] += 1;
  if (r.kind === "hit") hits += 1;
  if (r.kind === "expired") expired += 1;
  if (r.kind === "deferred-screenshot") avoided += 1;
  if (r.kind === "pixel-need-declared") pixelNeeds += 1;
  if (r.kind === "invalidate") {
    const k = r.reason || "action";
    invalidations[k] = (invalidations[k] || 0) + 1;
  }
}

const total = bySource.dom + bySource.a11y + bySource.vision + bySource.screenshot;
const pixel = bySource.vision + bySource.screenshot;
const pct = (n) => (total ? ((n / total) * 100).toFixed(1) : "0.0");

console.log("── YOY Perception Report ─────────────────────────────");
console.log(`log: ${file}`);
console.log(`rows: ${rows.length}\n`);
console.log("Source ladder (cheapest first):");
console.log(`  dom        ${String(bySource.dom).padStart(5)}   ${pct(bySource.dom)}%   0 image tokens`);
console.log(`  a11y       ${String(bySource.a11y).padStart(5)}   ${pct(bySource.a11y)}%   0 image tokens`);
console.log(`  vision     ${String(bySource.vision).padStart(5)}   ${pct(bySource.vision)}%   image tokens`);
console.log(`  screenshot ${String(bySource.screenshot).padStart(5)}   ${pct(bySource.screenshot)}%   full capture`);
console.log("");
console.log(`PIXEL SHARE: ${pct(pixel)}%   (target: as low as possible — 0% means every answer came text-first)`);
console.log(`cache hits: ${hits}   expired: ${expired}`);
console.log(
  `captures avoided: ${avoided}   declared pixel needs: ${pixelNeeds}   (avoided = the enforcement working; pixel needs = genuine canvas/visual reads)`,
);
console.log("");
const topInv = Object.entries(invalidations)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 8);
if (topInv.length) {
  console.log("Top invalidating actions (where the screen changes most):");
  for (const [reason, n] of topInv) console.log(`  ${String(n).padStart(5)}  ${reason}`);
} else {
  console.log("No invalidations recorded yet.");
}
