"use strict";
/**
 * build-info.js — Build identity at runtime (version + git commit hash + drift).
 *
 * WHY: This week's biggest operational problem was "the fix is pushed but the
 * running app never loaded it" — every process ran code from before the fixes.
 * Tests/lint/CI were green while the user saw zero change. The fix is to make
 * the running commit VISIBLE: at startup the app now records and displays its
 * exact build (version + short hash + drift vs origin/main), so deploy lag is
 * never invisible again.
 *
 * Behaviour:
 *  - dev  (git repo present): hash from `git rev-parse --short HEAD`
 *  - packaged (no git):       hash from YOY_BUILD_HASH env, else "no-git"
 *  - drift: compared against the LOCAL origin/main ref only (no network call)
 *
 * Non-fatal by design: never throws, returns "unknown"/"no-git" on failure.
 */

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

/**
 * Resolve the app root (the directory containing package.json).
 * Tries, in order: repo root relative to this file, packaged resources, cwd.
 * @returns {string}
 */
function resolveAppRoot() {
  const candidates = [];
  try {
    candidates.push(path.resolve(__dirname, "..", "..")); // src/runtime -> app root
  } catch (_e) {
    /* best-effort: candidate push is optional — skip this root on failure */
  }
  if (process.resourcesPath) candidates.push(process.resourcesPath);
  if (process.cwd()) candidates.push(process.cwd());

  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    } catch (_e) {
      /* best-effort probe — keep trying the next candidate */
    }
  }
  return process.cwd();
}

/**
 * Run a git command, returning trimmed stdout or null on any failure.
 * @param {string[]} args
 * @param {string} cwd
 * @returns {string|null}
 */
function runGit(args, cwd) {
  try {
    return execFileSync("git", args, { windowsHide: true,
      cwd,
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch (_e) {
    return null;
  }
}

let _cached = null;

/**
 * Get build identity. Cached after first call.
 * @returns {{version:string, hash:string, branch:string, behind:number|null, ahead:number|null, startedAt:string}}
 */
function getBuildInfo() {
  if (_cached) return _cached;

  const appRoot = resolveAppRoot();

  let version = "unknown";
  try {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(appRoot, "package.json"), "utf8")
    );
    if (pkg && typeof pkg.version === "string") version = pkg.version;
  } catch (_e) {
    /* expected fallback — keep default "unknown" on unreadable package.json */
  }

  const hash =
    process.env.YOY_BUILD_HASH ||
    runGit(["rev-parse", "--short", "HEAD"], appRoot) ||
    "no-git";

  const branch =
    runGit(["rev-parse", "--abbrev-ref", "HEAD"], appRoot) || "unknown";

  // Drift vs the LOCAL origin/main ref — no network fetch, so it is cheap.
  let behind = null;
  let ahead = null;
  const counts = runGit(
    ["rev-list", "--left-right", "--count", "origin/main...HEAD"],
    appRoot
  );
  if (counts) {
    const parts = counts.split(/\s+/);
    const parsedBehind = parseInt(parts[0], 10);
    const parsedAhead = parseInt(parts[1], 10);
    if (Number.isFinite(parsedBehind)) behind = parsedBehind;
    if (Number.isFinite(parsedAhead)) ahead = parsedAhead;
  }

  _cached = {
    version,
    hash,
    branch,
    behind,
    ahead,
    startedAt: new Date().toISOString(),
  };
  return _cached;
}

/**
 * One-line human string, e.g. "YOY v1.6.0 · 63e8f28" or with drift warning.
 * @returns {string}
 */
function formatBuildLine() {
  const info = getBuildInfo();
  let line = `YOY v${info.version} · ${info.hash}`;
  if (info.behind != null && info.behind > 0) {
    line += ` · ⚠️ behind origin by ${info.behind} commit${
      info.behind > 1 ? "s" : ""
    } — restart to load latest`;
  }
  return line;
}

/**
 * Compact tag for telemetry/logs: "v1.6.0+63e8f28". Semver build metadata.
 * @returns {string}
 */
function releaseTag() {
  const info = getBuildInfo();
  return `v${info.version}+${info.hash}`;
}


/**
 * Clear the build-info cache so the next getBuildInfo() re-reads git.
 * Used by auto-restart boot verification (hash may have changed after relaunch).
 */
function refresh() {
  _cached = null;
}

module.exports = {
  getBuildInfo,
  refresh,
  formatBuildLine,
  releaseTag,
  resolveAppRoot,
};
