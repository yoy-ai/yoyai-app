#!/usr/bin/env node
/**
 * Prepare the Windows Whisper runtime for a clean release build.
 *
 * The large ggml model is downloaded on first run by whisper-model-manager.
 * This script only stages the official whisper-cli.exe runtime binary into
 * resources/whisper/win-x64 so a clean checkout can build a working NSIS
 * installer without relying on an HQ-only untracked resources directory.
 */

const fs = require("fs");
const path = require("path");
const https = require("https");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT_DIR = path.join(ROOT, "resources", "whisper", "win-x64");
const BINARY = path.join(OUT_DIR, "whisper-cli.exe");
const RELEASES_API = "https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=30";
const ASSET_NAMES = ["whisper-bin-win-cpu-x64.zip", "whisper-bin-x64.zip"];

function httpsJson(url) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers: { "User-Agent": "YOY-Windows-Build" } }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error(`GitHub release API HTTP ${response.statusCode}`));
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    });
    request.on("error", reject);
  });
}

function download(url, destination) {
  return new Promise((resolve, reject) => {
    if (fs.existsSync(destination)) return resolve();
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    const tmp = `${destination}.download`;
    const request = https.get(url, { headers: { "User-Agent": "YOY-Windows-Build" } }, (response) => {
      if ([301, 302, 307, 308].includes(response.statusCode)) {
        response.resume();
        return download(response.headers.location, destination).then(resolve, reject);
      }
      if (response.statusCode !== 200) {
        response.resume();
        return reject(new Error(`Whisper runtime download failed: HTTP ${response.statusCode}`));
      }
      const output = fs.createWriteStream(tmp);
      response.pipe(output);
      output.on("finish", () => {
        output.close(() => {
          fs.renameSync(tmp, destination);
          resolve();
        });
      });
      output.on("error", reject);
    });
    request.on("error", (error) => {
      try { fs.rmSync(tmp, { force: true }); } catch (_) {}
      reject(error);
    });
  });
}

function extractArchive(archive) {
  const tempDir = path.join(OUT_DIR, ".extract");
  fs.mkdirSync(tempDir, { recursive: true });
  if (process.platform === "win32") {
    execFileSync("powershell.exe", [
      "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
      "-Command", `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${tempDir}' -Force`,
    ], { stdio: "inherit" });
  } else {
    execFileSync("unzip", ["-oq", archive, "-d", tempDir], { stdio: "inherit" });
  }
  const candidates = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.toLowerCase() === "whisper-cli.exe") candidates.push(full);
    }
  };
  walk(tempDir);
  if (!candidates.length) throw new Error("Official archive did not contain whisper-cli.exe");
  // [FIX 2026-09-23 DLL-DEPLOY] whisper-cli.exe depends on sibling DLLs
  // (ggml.dll, ggml-cpu-*.dll, SDL2.dll, whisper.dll...). Deploying the exe
  // alone caused STATUS_DLL_NOT_FOUND (0xC0000135) on end-user machines.
  // Copy the ENTIRE directory containing whisper-cli.exe instead.
  const srcDir = path.dirname(candidates[0]);
  for (const entry of fs.readdirSync(srcDir)) {
    const from = path.join(srcDir, entry);
    if (fs.statSync(from).isFile()) fs.copyFileSync(from, path.join(OUT_DIR, entry));
  }
  fs.copyFileSync(candidates[0], BINARY); // ensure exe timestamp is newest
  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
}

async function resolveAsset() {
  const releases = await httpsJson(RELEASES_API);
  const ordered = [
    ...releases.filter((release) => !release.prerelease && !release.draft),
    ...releases.filter((release) => release.prerelease && !release.draft),
  ];
  for (const release of ordered) {
    const asset = (release.assets || []).find((candidate) => ASSET_NAMES.includes(candidate.name));
    if (asset) return { tag: release.tag_name, url: asset.browser_download_url, name: asset.name };
  }
  throw new Error("No official Windows x64 whisper-cli asset found in the latest releases");
}

async function main() {
  if (process.platform !== "win32" && process.env.FORCE_WINDOWS_SPEECH !== "1") {
    console.log("[whisper-win] Non-Windows build: skip Windows runtime preparation");
    return;
  }
  if (fs.existsSync(BINARY)) {
    console.log(`[whisper-win] Already staged: ${BINARY}`);
    return;
  }
  const asset = await resolveAsset();
  const archive = path.join(OUT_DIR, asset.name);
  console.log(`[whisper-win] Downloading official ${asset.tag}/${asset.name}...`);
  await download(asset.url, archive);
  extractArchive(archive);
  console.log(`[whisper-win] Staged ${BINARY}`);
}

main().catch((error) => {
  console.error(`[whisper-win] ${error.message}`);
  process.exit(1);
});
