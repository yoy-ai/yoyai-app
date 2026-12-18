#!/usr/bin/env node
/**
 * ame-repin.mjs — recompute a lineage pin (bytes / lines / sha256) from the
 * test's OWN rebuild output and rewrite the constants in place.
 *
 * WHY
 * Lineage pins assert "head + parts reassembles the pre-cut monolith exactly".
 * Part files legitimately evolve after the cut (new feature zones, sweep
 * behaviour changes, provider-lineup edits), so the reconstruction target
 * drifts. Re-basing must never be a guess: this tool takes the rebuild output
 * the test itself produces, derives the three constants from it, and prints a
 * full attribution diff (old -> new per constant) before writing.
 *
 * USAGE
 *   node scripts/ame-repin.mjs --test <test file> --dump <rebuild dump file> [--write]
 *
 * The dump is produced by running the test with a DUMP_TO append (see
 * scripts/ame-repin.sh) or by any harness that writes rebuildPreCut().rebuilt.
 */
import fs from "fs";
import crypto from "crypto";

const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const testPath = get("--test");
const dumpPath = get("--dump");
const write = args.includes("--write");

if (!testPath || !dumpPath) {
  console.error("usage: ame-repin.mjs --test <test.js> --dump <rebuilt.txt> [--write]");
  process.exit(2);
}

const rebuilt = fs.readFileSync(dumpPath, "utf8");
const bytes = Buffer.byteLength(rebuilt, "utf8");
const lines = (rebuilt.match(/\n/g) || []).length;
const sha = crypto.createHash("sha256").update(rebuilt, "utf8").digest("hex");

let src = fs.readFileSync(testPath, "utf8");
const found = { bytes: null, lines: null, sha: null };
const RE_BYTES = /(const PRE_CUT_BYTES = )(\d+)(;)/;
const RE_LINES = /(const PRE_CUT_LINES = )(\d+)(;)/;
const RE_SHA = /(const PRE_CUT_SHA256 = ")([0-9a-f]{64})(")/;

const mB = src.match(RE_BYTES), mL = src.match(RE_LINES), mS = src.match(RE_SHA);
if (mB) found.bytes = Number(mB[2]);
if (mL) found.lines = Number(mL[2]);
if (mS) found.sha = mS[2];

const rows = [
  ["PRE_CUT_BYTES", found.bytes, bytes, found.bytes === bytes ? "same" : (bytes - found.bytes >= 0 ? "+" : "") + (bytes - found.bytes)],
  ["PRE_CUT_LINES", found.lines, lines, found.lines === lines ? "same" : (lines - found.lines >= 0 ? "+" : "") + (lines - found.lines)],
  ["PRE_CUT_SHA256", found.sha, sha, found.sha === sha ? "same" : "changed"],
];
console.log(`\n=== ${testPath.split("/").pop()} ===`);
for (const [k, o, n, d] of rows) console.log(`  ${k.padEnd(16)} ${String(o).padStart(7)} -> ${String(n).padStart(7)}  (${d})`);

if (write) {
  if (mB) src = src.replace(RE_BYTES, `$1${bytes}$3`);
  if (mL) src = src.replace(RE_LINES, `$1${lines}$3`);
  if (mS) src = src.replace(RE_SHA, `$1${sha}$3`);
  fs.writeFileSync(testPath, src);
  console.log("  WRITTEN");
} else {
  console.log("  (dry run — pass --write)");
}
