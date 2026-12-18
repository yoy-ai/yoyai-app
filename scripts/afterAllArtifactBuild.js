/**
 * afterAllArtifactBuild.js — electron-builder hook that refuses to hand over an app that cannot run.
 *
 * WHY (2026-12-02): 1.7.0 built, signed, verified, and died on launch ("Unable to find helper app").
 * Appending the smoke test to `build:mac` would only help people who build with that script; putting
 * it BEFORE publish is the part that matters — a broken artifact must never reach a release. This hook
 * runs after the bundle exists and before publishing, so `--publish always` cannot push a dead build.
 *
 * Throws on failure, which aborts the build with a non-zero exit.
 */
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

exports.default = async function afterAllArtifactBuild(context) {
  const outDir = (context && context.outDir) || path.join(__dirname, "..", "dist");
  const smoke = path.join(__dirname, "smoke-packaged-app.js");
  // Second boot matters: a fresh-profile launch can pass while a returning user's app is broken
  // (bad persisted config, migration that only runs once, SingletonLock left behind). Same profile twice.
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-gate-profile-"));
  const runSmoke = (label) => {
    console.log(`  • smoke         ${label} packaged app from ${outDir}`);
    try {
      const out = execFileSync(process.execPath, [smoke, "--dir", outDir, "--userdata", profile], {
        encoding: "utf8",
        timeout: 180000,
      });
      const line = out.split("\n").find((l) => l.includes("SMOKE OK")) || out.trim().split("\n").pop();
      console.log(`  • smoke         PASS (${label}) — ${line}`);
    } catch (e) {
      const detail = (e && (e.stdout || e.stderr)) || (e && e.message) || "unknown";
      throw new Error(
        `SMOKE TEST FAILED (${label}) — the packaged app did not launch or rendered nothing. ` +
          "Refusing to finish the build (and therefore refusing to publish).\n" +
          String(detail).trim(),
      );
    }
  };
  try {
    runSmoke("first boot");
    runSmoke("second boot");
  } finally {
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {}
  }
  return [];
};
