#!/usr/bin/env node
/**
 * release-preflight.js — one command, every go-live gate, no guessing.
 *
 * WHY THIS EXISTS
 * ---------------
 * The certification audit found 7 gates at zero. Worse, nobody could tell WHICH
 * of them were blocked by code and which were blocked by credentials, so each
 * run re-derived the same list by hand and inevitably missed something.
 *
 * This script is the single source of truth for "can we ship?". It checks every
 * gate, classifies each failure as CODE (we fix) or CREDENTIAL (boss fixes), and
 * exits non-zero if anything blocks a release.
 *
 * USAGE
 *   node scripts/release-preflight.js
 *   node scripts/release-preflight.js --json     machine-readable
 *   node scripts/release-preflight.js --quiet    only failures
 *
 * EXIT
 *   0 = every gate green, safe to tag
 *   1 = at least one blocker
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const JSON_OUT = process.argv.includes("--json");
const QUIET = process.argv.includes("--quiet");

// RELEASE_TOKEN is not an Apple credential, but it belongs in this list: it is
// a repo secret the release workflow cannot publish without. The workflow runs
// in the private dev repo and GITHUB_TOKEN is scoped to THAT repo only, so
// creating the Release in yoy-ai/yoyai-app needs a token that can write there.
const REQUIRED_GH_SECRETS = [
  "MAC_CERT_P12_BASE64",
  "MAC_CERT_PASSWORD",
  "KEYCHAIN_PASSWORD",
  "APPLE_ID",
  "APPLE_APP_SPECIFIC_PASSWORD",
  "APPLE_TEAM_ID",
  "RELEASE_TOKEN",
];

const results = [];
function gate(name, ok, detail, owner) {
  results.push({ name, ok: !!ok, detail: String(detail), owner: ok ? null : owner || "code" });
}

function sh(cmd) {
  try {
    return execSync(cmd, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch (_) {
    return null;
  }
}

function readJson(p) {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (_) {
    return null;
  }
}

// ---------------------------------------------------------------- 1. manifest
const pkg = readJson(path.join(ROOT, "package.json")) || {};
const version = pkg.version || "0.0.0";
const pub = (pkg.build && pkg.build.publish) || [];
const ghPub = (Array.isArray(pub) ? pub : [pub]).find(
  (p) => p && p.provider === "github" && p.owner && p.repo
);

gate(
  "version declared",
  !!pkg.version,
  pkg.version ? `v${version}` : "package.json has no version field",
  "code"
);

// ------------------------------------------------------- 2. publish target
gate(
  "publish target is the official org",
  !!(ghPub && ghPub.owner === "yoy-ai" && ghPub.repo === "yoyai-app"),
  ghPub ? `${ghPub.owner}/${ghPub.repo}` : "build.publish has no github provider",
  "code"
);

// --------------------------------------------------------- 3. update wiring
function fileHas(rel, needle) {
  try {
    return fs.readFileSync(path.join(ROOT, rel), "utf8").includes(needle);
  } catch (_) {
    return false;
  }
}

gate(
  "renderer loads the update notifier",
  fileHas("src/renderer/index.html", "update-notifier.js"),
  "script tag present in src/renderer/index.html",
  "code"
);
// The updater wiring binds a local `on` alias to updater.on(...) (settle-once
// bookkeeping needs the wrapper), so grepping for the literal "autoUpdater.on"
// reported a false negative. Verify the CONTRACT instead — and stricter than one
// token: every renderer channel the preload exposes must be emitted by the
// main-side wiring, and that wiring must reach updater.on.
const UPDATE_CHANNELS = ["update-available", "update-progress", "update-downloaded", "update-error"];
const autoUpdateSrc = (() => {
  try {
    return fs.readFileSync(path.join(ROOT, "src/main/whenready-autoupdate.js"), "utf8");
  } catch (_) {
    return "";
  }
})();
const updaterBound = /updater\.on\s*\(/.test(autoUpdateSrc);
const missingCh = UPDATE_CHANNELS.filter((c) => !autoUpdateSrc.includes('"' + c + '"'));
gate(
  "main process emits update IPC",
  updaterBound && missingCh.length === 0,
  missingCh.length
    ? "never emitted: " + missingCh.join(", ")
    : updaterBound
      ? "all 4 update channels emitted via updater.on(...)"
      : "no updater.on(...) binding in whenready-autoupdate.js",
  "code"
);
gate(
  "updater reads config, not a hardcoded fork",
  !/const\s+GH_BASE\s*=\s*["']https:\/\/github\.com\/mr173andy/.test(
    fs.readFileSync(path.join(ROOT, "src/runtime/whisper-model-manager.js"), "utf8")
  ),
  "whisper asset host resolved from package.json",
  "code"
);

// ------------------------------------------------- 3b. whisper runtime staged
// resources/whisper/ is gitignored (.gitignore:155) — a clean checkout carries
// ZERO whisper binaries. Windows stages them via `prepare:whisper-win` inside
// build/release:win; macOS has no such hook, so a clean-checkout DMG would
// ship with no STT at all. Fail loudly here instead of shipping silently.
const macWhisperCli = path.join(ROOT, "resources", "whisper", "mac-arm64", "whisper-cli");
const macWhisperLib = path.join(ROOT, "resources", "whisper", "mac-arm64", "libwhisper.1.dylib");
const macWhisperOk = fs.existsSync(macWhisperCli) && fs.existsSync(macWhisperLib);
gate(
  "mac whisper runtime staged",
  process.platform !== "darwin" || macWhisperOk,
  macWhisperOk
    ? "resources/whisper/mac-arm64/{whisper-cli,libwhisper.1.dylib} present"
    : "missing resources/whisper/mac-arm64/{whisper-cli,libwhisper.1.dylib} — run: npm run prepare:speech (clean checkout ships NO macOS STT)",
  "code"
);

// ----------------------------------------------------- 4. notarization creds
const notaryProfile = process.env.NOTARY_PROFILE || sh(
  "security find-generic-password -s YOY_NOTARY -w 2>/dev/null || true"
);
const hasAppleId = !!(process.env.APPLE_ID && process.env.APPLE_APP_SPECIFIC_PASSWORD);
gate(
  "notarization credentials available",
  !!(notaryProfile || hasAppleId),
  notaryProfile
    ? "keychain profile YOY_NOTARY found"
    : hasAppleId
    ? "APPLE_ID + app-specific password in env"
    : "no YOY_NOTARY keychain item and no APPLE_ID env — DMG can never be notarized",
  "credential"
);

// ----------------------------------------------------------- 5. signing cert
const certOut = sh(
  'security find-identity -v -p codesigning 2>/dev/null | grep "Developer ID Application" | head -1'
);
gate(
  "Developer ID signing identity",
  !!certOut,
  certOut || "no Developer ID Application identity in keychain",
  "credential"
);

// ------------------------------------------------------------ 6. artifacts
const distDir = path.join(ROOT, "dist");
let artifacts = [];
try {
  artifacts = fs
    .readdirSync(distDir)
    .filter((f) => /\.(dmg|zip)$/i.test(f) && !f.startsWith("."));
} catch (_) {
  artifacts = [];
}
gate(
  "built artifacts on disk",
  artifacts.length > 0,
  artifacts.length ? artifacts.join(", ") : "dist/ has no .dmg or .zip — nothing to ship",
  "code"
);

// --------------------------------------------------------------- 7. feed
const feedDir = path.join(distDir, "feed");
const manifestPath = path.join(feedDir, "latest-mac.yml");
let feedState = "missing";
let feedDetail = "dist/feed/latest-mac.yml not generated";
try {
  const manifest = fs.readFileSync(manifestPath, "utf8");
  if (manifest.includes("PENDING-RELEASE")) {
    feedState = "placeholder";
    feedDetail = "manifest still contains PENDING-RELEASE — clients would download garbage";
  } else {
    const asset = (manifest.match(/^\s*path:\s*(\S+)/m) || [])[1];
    if (!asset) {
      feedState = "malformed";
      feedDetail = "manifest has no path: entry";
    } else if (!fs.existsSync(path.join(distDir, asset))) {
      feedState = "dead-link";
      feedDetail = `manifest points at ${asset}, which is not in dist/`;
    } else {
      feedState = "ok";
      feedDetail = `manifest → ${asset} (present)`;
    }
  }
} catch (_) {
  /* keep defaults */
}
gate("update feed manifest is shippable", feedState === "ok", feedDetail, "code");

// ------------------------------------------------------------ 8. git clean
const dirty = sh("git status --porcelain");
const dirtyCount = dirty ? dirty.split("\n").filter(Boolean).length : 0;
gate(
  "working tree clean",
  dirtyCount === 0,
  dirtyCount === 0 ? "clean" : `${dirtyCount} uncommitted path(s)`,
  "code"
);

// ------------------------------------------------------ 9. Actions secrets
const missing = REQUIRED_GH_SECRETS.filter((s) => !process.env[s]);
gate(
  "GitHub Actions secrets checklist",
  missing.length === 0,
  missing.length === 0
    ? "all required secrets present in this environment"
    : `set in repo settings → secrets: ${missing.join(", ")}`,
  "credential"
);

// ------------------------------------------------------------ 10. platform
const winCert = (pkg.build && pkg.build.win && pkg.build.win.certificateFile) || null;
gate(
  "Windows code signing configured",
  !!winCert || !!process.env.WIN_CERT_FILE,
  winCert || "no build.win.certificateFile — Windows builds ship unsigned",
  "credential"
);

// ---------------------------------------------------------------- report
const blockers = results.filter((r) => !r.ok);
const codeBlockers = blockers.filter((b) => b.owner === "code");
const credBlockers = blockers.filter((b) => b.owner === "credential");

if (JSON_OUT) {
  console.log(JSON.stringify({ version, results, blockers: blockers.length }, null, 2));
} else {
  console.log(`\nYOY RELEASE PREFLIGHT — v${version}`);
  console.log("=".repeat(64));
  for (const r of results) {
    if (QUIET && r.ok) continue;
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}`);
    console.log(`      ${r.detail}`);
  }
  console.log("=".repeat(64));
  if (blockers.length === 0) {
    console.log("VERDICT: READY — all gates green, safe to tag.\n");
  } else {
    console.log(`VERDICT: BLOCKED — ${blockers.length} gate(s) failing`);
    if (codeBlockers.length) {
      console.log(`  CODE       (I can fix):     ${codeBlockers.map((b) => b.name).join(", ")}`);
    }
    if (credBlockers.length) {
      console.log(`  CREDENTIAL (boss must give): ${credBlockers.map((b) => b.name).join(", ")}`);
    }
    console.log("");
  }
}

process.exit(blockers.length === 0 ? 0 : 1);
