#!/usr/bin/env node
/**
 * generate-update-feed.js — build the China-mirror generic update feed.
 *
 * WHY THIS EXISTS
 * ---------------
 * dual-updater.js falls back to a *generic* provider pointed at
 * https://nindeai.cn/updates/latest when GitHub is unreachable (users behind the
 * GFW). A generic provider needs a file named exactly as electron-updater looks
 * it up for the running platform. That file never existed, so the fallback
 * always got a 404 (or, worse, the SPA index.html with the PENDING-RELEASE
 * placeholder baked in) and no China user could ever update.
 *
 * PER-PLATFORM NAMES (the contract this script must honour)
 * --------------------------------------------------------
 * electron-updater resolves the generic feed by platform:
 *     mac   -> latest-mac.yml
 *     win   -> latest.yml
 *     linux -> latest-linux.yml
 *
 * [Fay 2026-12-13] This script used to be mac-ONLY: it looked at
 * /^latest(-mac)?\.ya?ml$/i, picked ONE candidate, and wrote it out
 * unconditionally as "latest-mac.yml". Two defects followed:
 *   1. latest-linux.yml was never even matched, so the Linux feed was
 *      unbuildable.
 *   2. A Windows-only dist/ (latest.yml -> .exe) was published AS
 *      latest-mac.yml, i.e. a mac client was handed a .exe URL, while the
 *      real Windows feed (latest.yml) was dropped entirely. The bundle
 *      self-check still printed PASS because it only re-read the file it had
 *      just renamed.
 * Filenames are now authoritative and every discovered platform manifest is
 * emitted under its OWN canonical name. electron-builder emits
 * latest-mac.yml for mac targets (see below), so mac behaviour is unchanged.
 *
 * electron-builder already writes the per-platform manifests into dist/.
 * This script converts them into a *self-contained bundle* that can be
 * rsync'd / uploaded to the mirror root verbatim:
 *
 *   dist/feed/
 *     latest-mac.yml / latest.yml / latest-linux.yml   <- manifests clients read
 *     <artifacts>                                     <- the files they point at
 *     SHA256SUMS.txt                                  <- integrity list
 *
 * Usage:
 *   node scripts/generate-update-feed.js                # writes dist/feed
 *   node scripts/generate-update-feed.js --out dist/feed
 *   node scripts/generate-update-feed.js --dist /tmp/d  # read manifests from here
 *   node scripts/generate-update-feed.js --verify dist/feed   # sanity-check a bundle
 *
 * Exit codes: 0 = bundle valid, 1 = manifest missing/incomplete (never publish).
 */

"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const DIST = path.resolve(ROOT, arg("--dist", path.join(ROOT, "dist")));
const OUT = path.resolve(ROOT, arg("--out", path.join(ROOT, "dist", "feed")));
const VERIFY_ONLY = process.argv.includes("--verify") ? path.resolve(process.argv[process.argv.indexOf("--verify") + 1] || OUT) : null;

/**
 * Canonical manifest name per platform — exactly what electron-updater asks
 * for. Order is only used for log readability.
 */
const PLATFORM_MANIFESTS = ["latest-mac.yml", "latest.yml", "latest-linux.yml"];

function log(msg) {
  console.log(`[feed] ${msg}`);
}

function fail(msg) {
  console.error(`[feed] FATAL: ${msg}`);
  process.exit(1);
}

/** Minimal YAML reader: we only need the file list, version and sha512 values. */
function parseManifest(text) {
  const out = { version: null, files: [] };
  const lines = text.split(/\r?\n/);
  let current = null;
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line) continue;
    const verMatch = /^version:\s*(.+)$/.exec(line);
    if (verMatch) { out.version = verMatch[1].trim(); continue; }
    const urlMatch = /^\s*-\s*url:\s*(.+)$/.exec(line);
    if (urlMatch) { current = { url: urlMatch[1].trim() }; out.files.push(current); continue; }
    const kv = /^\s+(sha512|size|path):\s*(.+)$/.exec(line);
    if (kv && current) { current[kv[1]] = kv[2].trim(); continue; }
    const topKv = /^(path|sha512):\s*(.+)$/.exec(line);
    if (topKv && !current) { out[topKv[1]] = topKv[2].trim(); }
  }
  return out;
}

function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

function verifyManifest(manifestText, baseDir) {
  const parsed = parseManifest(manifestText);
  const problems = [];

  if (!parsed.version) problems.push("manifest has no version field");
  if (!parsed.files.length && !parsed.path) problems.push("manifest lists no files");
  if (manifestText.includes("PENDING-RELEASE")) {
    problems.push("manifest still contains the PENDING-RELEASE placeholder — clients would download garbage");
  }

  const referenced = parsed.files.length ? parsed.files.map((f) => f.url) : [parsed.path];
  for (const rel of referenced) {
    if (!rel) continue;
    const abs = path.join(baseDir, rel);
    if (!fs.existsSync(abs)) {
      problems.push(`referenced artifact missing from bundle: ${rel}`);
      continue;
    }
    const size = fs.statSync(abs).size;
    if (size < 1024) problems.push(`artifact suspiciously small (${size} bytes): ${rel}`);
  }
  return { parsed, problems, referenced };
}

/**
 * Find every platform manifest electron-builder emitted in `dir`.
 * `.yaml` spellings are accepted and normalised to the canonical `.yml` name,
 * because that is what the updater fetches.
 */
function discoverManifests(dir) {
  const entries = fs.existsSync(dir) ? fs.readdirSync(dir) : [];
  const byLower = new Map(entries.map((e) => [e.toLowerCase(), e]));
  const found = [];
  for (const canonical of PLATFORM_MANIFESTS) {
    const yamlVariant = canonical.replace(/\.yml$/i, ".yaml");
    const hit = byLower.get(canonical.toLowerCase()) || byLower.get(yamlVariant.toLowerCase());
    if (hit) found.push({ name: canonical, src: path.join(dir, hit) });
  }
  return found;
}

function build() {
  if (!fs.existsSync(DIST)) fail(`${DIST} does not exist — run the build first (npm run release:mac)`);

  const manifests = discoverManifests(DIST);
  if (!manifests.length) {
    fail(
      `no update manifest in ${DIST}. electron-builder emitted none of ${PLATFORM_MANIFESTS.join(", ")}, so the updater would 404.`,
    );
  }

  // Validate every manifest BEFORE writing anything — a rejected manifest must
  // never leave a half-written bundle behind on the mirror.
  const plans = [];
  for (const m of manifests) {
    const text = fs.readFileSync(m.src, "utf8");
    const { parsed, problems, referenced } = verifyManifest(text, DIST);
    if (problems.length) fail(`manifest ${m.name} rejected:\n  - ${problems.join("\n  - ")}`);
    plans.push({ name: m.name, text, parsed, referenced });
  }

  fs.mkdirSync(OUT, { recursive: true });

  const copied = new Set();
  for (const plan of plans) {
    // Filenames are authoritative: never rename a manifest across platforms.
    fs.writeFileSync(path.join(OUT, plan.name), plan.text);
    log(`${plan.name} -> ${path.join(OUT, plan.name)} (version ${plan.parsed.version})`);

    for (const rel of plan.referenced) {
      if (!rel) continue;
      const base = path.basename(rel);
      if (copied.has(base)) continue;
      const src = path.join(DIST, rel);
      const dest = path.join(OUT, base);
      fs.copyFileSync(src, dest);
      copied.add(base);
      log(`artifact -> ${base} (${(fs.statSync(dest).size / 1048576).toFixed(1)} MB)`);
    }
  }
  if (!copied.size) fail("no artifacts copied — bundle would be useless");

  // SHA256SUMS so a human (or another script) can verify the mirror independently
  const sums = [...copied]
    .sort()
    .map((f) => `${sha256File(path.join(OUT, f))}  ${f}`)
    .join("\n");
  fs.writeFileSync(path.join(OUT, "SHA256SUMS.txt"), sums + "\n");
  log(`wrote SHA256SUMS.txt for ${copied.size} artifact(s)`);

  // Upload hints — printed so CI logs tell the operator exactly what to do
  log("bundle ready. Publish it to the mirror root:");
  log(`  rsync -av ${path.relative(ROOT, OUT)}/ <nindeai.cn-host>:/path/to/updates/`);
  log("  (clients fetch latest-mac.yml / latest.yml / latest-linux.yml per platform)");

  // Final self-check against what we just wrote — EVERY manifest, not just one.
  for (const plan of plans) {
    const finalText = fs.readFileSync(path.join(OUT, plan.name), "utf8");
    const final = verifyManifest(finalText, OUT);
    if (final.problems.length) fail(`bundle self-check failed for ${plan.name}:\n  - ${final.problems.join("\n  - ")}`);
  }
  log(`bundle self-check: PASS (${plans.map((p) => p.name).join(", ")})`);
}

function verifyOnly(dir) {
  const manifests = discoverManifests(dir);
  if (!manifests.length) {
    fail(`no update manifest (${PLATFORM_MANIFESTS.join(", ")}) found in ${dir}`);
  }
  for (const m of manifests) {
    const { parsed, problems } = verifyManifest(fs.readFileSync(m.src, "utf8"), dir);
    if (problems.length) fail(`bundle INVALID (${m.name}):\n  - ${problems.join("\n  - ")}`);
    log(`bundle VALID — ${m.name}: version ${parsed.version}, ${parsed.files.length} file entry/entries`);
  }
}

if (VERIFY_ONLY) verifyOnly(VERIFY_ONLY);
else build();
