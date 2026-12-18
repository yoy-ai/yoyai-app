#!/usr/bin/env node
/**
 * relay-image-roundtrip-electron.cjs — runs relay-image-bytes-roundtrip.test.js inside a REAL Electron.
 *
 * Why: preprocessImage() (src/chatroom/relay-asset-helpers.js) uses Electron nativeImage. Under plain node
 * that symbol is missing, the call throws into its catch, and the function returns its input untouched —
 * so a node-only run reports green no matter what the encoder does.
 *
 * How: Electron is launched with scripts/_relay-image-roundtrip-electron-main.cjs as the APP ENTRY.
 * ELECTRON_RUN_AS_NODE must NOT be set — it turns Electron into a plain node process and nativeImage
 * disappears again (that was the first version of this launcher; every real measurement got skipped).
 *
 * Exit code is the test file's exit code. If Electron cannot be launched the launcher exits 2, never 0.
 *
 * Usage: node scripts/relay-image-roundtrip-electron.cjs
 */
const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");

const repoRoot = path.resolve(__dirname, "..");
const mainEntry = path.join(__dirname, "_relay-image-roundtrip-electron-main.cjs");

let bin;
try {
  bin = require("electron"); // string: path to the Electron executable inside node_modules
} catch (e) {
  console.error("[relay-image-roundtrip-electron] electron is not installed:", e.message);
  process.exit(2);
}
if (typeof bin !== "string" || !fs.existsSync(bin)) {
  console.error("[relay-image-roundtrip-electron] electron binary not found at:", bin);
  process.exit(2);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE; // must run as a real Electron app so nativeImage exists

const res = spawnSync(bin, [mainEntry], { cwd: repoRoot, stdio: "inherit", env });

if (res.error) {
  console.error("[relay-image-roundtrip-electron] failed to launch Electron:", res.error.message);
  process.exit(2);
}
const status = res.status === null ? 2 : res.status;
console.log("[relay-image-roundtrip-electron] electron exited", status);
process.exit(status);
