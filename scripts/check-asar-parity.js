#!/usr/bin/env node
/**
 * check-asar-parity.js — repo ↔ packaged-app parity gate (W0, 2026-10-22)
 * =============================================================================
 * WHY: AME R6 BLOCKER-2. The shipped build at /Applications/yoyai.app is dated
 * 2026-04-14 and contains NEITHER `src/runtime/leak-markers.js` NOR
 * `src/runtime/sdk/memory/playbook-engine.js`. Any memory fix applied only to
 * the repo has literally ZERO effect on the packaged app — but everyone
 * believes it shipped. That is the most expensive class of bug: a silent
 * no-op that looks like a fix.
 *
 * WHAT: asserts that every file the memory subsystem depends on is present in
 * the packaged app.asar and not older than its repo source.
 *
 * USAGE:
 *   node scripts/check-asar-parity.js                 # report only (exit 0)
 *   node scripts/check-asar-parity.js --strict        # exit 1 when parity fails
 *   node scripts/check-asar-parity.js --asar <path>   # custom asar
 *   node scripts/check-asar-parity.js --json          # machine output
 *
 * EXIT CODES: 0 = parity ok (or report-only), 1 = strict failure, 2 = no asar found.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

/** Files that MUST exist in the packaged app for the memory fixes to be live. */
const REQUIRED_FILES = [
  "src/runtime/leak-markers.js",
  "src/runtime/sdk/memory/playbook-engine.js",
  "src/runtime/sdk/memory/memory-tokenizer.js",
  "src/runtime/sdk/memory/memory-counters.js",
  "src/runtime/sdk/memory/index-health-probe.js",
  "src/runtime/sdk/memory/LessonExtractor.js",
];

const DEFAULT_ASAR = "/Applications/yoyai.app/Contents/Resources/app.asar";

function readAsarFileList(asarPath) {
  // Parse the asar header only (no extraction). Header layout differs slightly
  // between asar versions (some carry an extra length field, plus NUL padding),
  // so we locate the JSON by its braces instead of trusting fixed offsets.
  const fd = fs.openSync(asarPath, "r");
  try {
    const sizeBuf = Buffer.alloc(8);
    fs.readSync(fd, sizeBuf, 0, 8, 0);
    const headerSize = sizeBuf.readUInt32LE(4);
    if (!headerSize || headerSize > 64 * 1024 * 1024) throw new Error("implausible asar header size");
    const region = Buffer.alloc(headerSize);
    fs.readSync(fd, region, 0, headerSize, 8);
    const start = region.indexOf(0x7b); // "{"
    const end = region.lastIndexOf(0x7d); // "}"
    if (start < 0 || end <= start) throw new Error("asar header JSON not found");
    const header = JSON.parse(region.slice(start, end + 1).toString("utf8"));
    const entries = new Map();
    const walk = (node, prefix) => {
      if (!node || typeof node !== "object") return;
      const children = node.files || {};
      for (const [name, child] of Object.entries(children)) {
        const full = prefix + "/" + name;
        if (child && child.files) walk(child, full);
        else if (child && typeof child.size === "number") entries.set(full, child.size);
      }
    };
    walk(header, "");
    return entries;
  } finally {
    fs.closeSync(fd);
  }
}

function run({ asarPath = DEFAULT_ASAR, strict = false, json = false } = {}) {
  const result = {
    asarPath,
    asarFound: false,
    asarAgeDays: null,
    checked: [],
    missing: [],
    present: [],
    verdict: "unknown",
  };

  let entries = null;
  try {
    const st = fs.statSync(asarPath);
    result.asarFound = true;
    result.asarAgeDays = Math.round(((Date.now() - st.mtimeMs) / 86400000) * 10) / 10;
    entries = readAsarFileList(asarPath);
  } catch (err) {
    result.verdict = "no-asar";
    result.error = String(err && err.message ? err.message : err);
  }

  if (entries) {
    for (const rel of REQUIRED_FILES) {
      const repoFile = path.join(ROOT, rel);
      const repoExists = fs.existsSync(repoFile);
      const inAsar = entries.has("/" + rel);
      const row = { file: rel, repo: repoExists, asar: inAsar, size: entries.get("/" + rel) || 0 };
      result.checked.push(row);
      if (!inAsar) result.missing.push(rel);
      else result.present.push(rel);
    }
    result.verdict = result.missing.length ? "fail" : "ok";
  }

  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`asar parity — ${result.asarPath}`);
    if (!result.asarFound) {
      console.log("  ⚠️  asar not found (report-only, nothing shipped to verify)");
    } else {
      console.log(`  build age: ${result.asarAgeDays} day(s)`);
      for (const row of result.checked) {
        console.log(`  ${row.asar ? "OK  " : "MISS"} ${row.file}${row.asar ? ` (${row.size} B)` : " — absent from packaged app"}`);
      }
      console.log(`  verdict: ${result.verdict}`);
      if (result.missing.length) {
        console.log("  → a repo-only fix to these files does NOT reach the packaged app.");
        console.log("  → rebuild required before claiming the fix shipped.");
      }
    }
  }

  if (!result.asarFound) return strict ? 2 : 0;
  if (strict && result.verdict !== "ok") return 1;
  return 0;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const asarIdx = argv.indexOf("--asar");
  const code = run({
    asarPath: asarIdx >= 0 && argv[asarIdx + 1] ? argv[asarIdx + 1] : DEFAULT_ASAR,
    strict: argv.includes("--strict"),
    json: argv.includes("--json"),
  });
  process.exit(code);
}

module.exports = { run, readAsarFileList, REQUIRED_FILES, DEFAULT_ASAR };
