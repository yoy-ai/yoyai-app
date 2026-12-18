#!/usr/bin/env node
/**
 * prepare-gh.js — bundle GitHub CLI into YOY installer (all platforms).
 * Pattern: whisper-win (build-time download, repo stays clean of binaries).
 * Downloads official gh binaries from cli/cli releases into resources/gh/<platform>/
 * Platforms: darwin-arm64 (Apple Silicon), darwin-amd64 (Intel), win-x64 (Windows)
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const https = require("https");

const RES = path.join(__dirname, "..", "resources", "gh");
const GH_VERSION = "2.101.0";
const RELEASE_BASE = `https://github.com/cli/cli/releases/download/v${GH_VERSION}`;

const TARGETS = [
  { dir: "darwin-arm64", url: `${RELEASE_BASE}/gh_${GH_VERSION}_macOS_arm64.zip`, inner: `gh_${GH_VERSION}_macOS_arm64/bin/gh` },
  { dir: "darwin-amd64", url: `${RELEASE_BASE}/gh_${GH_VERSION}_macOS_amd64.zip`, inner: `gh_${GH_VERSION}_macOS_amd64/bin/gh` },
  { dir: "win-x64", url: `${RELEASE_BASE}/gh_${GH_VERSION}_windows_amd64.zip`, inner: `bin/gh.exe` },
];

function download(url, dest) {
  return new Promise((resolve, reject) => {
    const follow = (u, redirects) => {
      if (redirects > 5) return reject(new Error("too many redirects"));
      https.get(u, { headers: { "User-Agent": "yoy-ai-builder" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return follow(res.headers.location, redirects + 1);
        }
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode} for ${u}`));
        const f = fs.createWriteStream(dest);
        res.pipe(f);
        f.on("finish", () => f.close(resolve));
        f.on("error", reject);
      }).on("error", reject);
    };
    follow(url, 0);
  });
}

function unzip(zip, dest) {
  if (process.platform === "win32") execSync(`powershell -c "Expand-Archive -Force '${zip}' '${dest}'"`);
  else execSync(`ditto -x -k "${zip}" "${dest}"`);
}

async function main() {
  fs.mkdirSync(RES, { recursive: true });
  const results = [];
  for (const t of TARGETS) {
    const outDir = path.join(RES, t.dir);
    const marker = path.join(outDir, ".gh-ok");
    if (fs.existsSync(marker)) {
      results.push(`${t.dir}: cached`);
      continue;
    }
    const tmpZip = path.join(RES, `gh_${t.dir}.zip`);
    process.stdout.write(`${t.dir}: downloading... `);
    await download(t.url, tmpZip);
    fs.rmSync(outDir, { recursive: true, force: true });
    fs.mkdirSync(outDir, { recursive: true });
    unzip(tmpZip, outDir);
    const bin = path.join(outDir, t.inner);
    if (!fs.existsSync(bin)) throw new Error(`gh binary not found at ${bin} after extract`);
    fs.chmodSync(bin, 0o755);
    fs.rmSync(tmpZip, { force: true });
    fs.writeFileSync(marker, GH_VERSION);
    results.push(`${t.dir}: OK (${GH_VERSION})`);
  }
  console.log(results.join("\n"));
  console.log("GH_BUNDLED_OK");
}

main().catch((e) => { console.error("GH_PREPARE_FAILED:", e.message); process.exit(1); });
