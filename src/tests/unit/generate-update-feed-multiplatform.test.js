// src/tests/unit/generate-update-feed-multiplatform.test.js
//
// [Fay 2026-12-13] China-mirror update feed must be generated for EVERY platform.
//
// WHY THIS EXISTS
// ---------------
// dual-updater.js:11 points the GFW fallback at https://nindeai.cn/updates/latest
// and switchToChinaMirror() sets provider "generic" (L135-141). electron-updater
// then requests, per platform:
//     mac   -> latest-mac.yml
//     win   -> latest.yml
//     linux -> latest-linux.yml
//
// scripts/generate-update-feed.js only ever produced latest-mac.yml, so the
// Windows and Linux fallback feeds were never buildable at all. Worse, the
// candidate regex /^latest(-mac)?\.ya?ml$/i matches "latest.yml" too, and the
// writer unconditionally emitted it as "latest-mac.yml" — i.e. a Windows
// manifest (.exe payload) could be published AS the mac feed. A mac client
// would then be handed a URL to a .exe and fail the download.
//
// These tests pin the per-platform contract:
//   * each platform manifest is emitted under its OWN canonical name
//   * a Windows-only dist/ never yields a latest-mac.yml
//   * mac-only behaviour is unchanged (back-compat)
//   * the PENDING-RELEASE placeholder guard still fails closed

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// src/tests/unit -> repo root
const SCRIPT = path.resolve(HERE, "../../../scripts/generate-update-feed.js");

const SHA = "a".repeat(86) + "==";

/** A >1024-byte artifact — verifyManifest() rejects anything smaller. */
function artifact(dir, name) {
  fs.writeFileSync(path.join(dir, name), Buffer.alloc(4096, 0x41));
  return name;
}

function manifest(version, file, extraLines = "") {
  return [
    `version: ${version}`,
    "files:",
    `  - url: ${file}`,
    `    sha512: ${SHA}`,
    "    size: 4096",
    `path: ${file}`,
    `sha512: ${SHA}`,
    "releaseDate: '2026-12-09T23:13:35.000Z'",
    extraLines,
  ]
    .filter((l) => l !== "")
    .join("\n");
}

function writeManifest(dir, name, text) {
  fs.writeFileSync(path.join(dir, name), text + "\n");
}

function runFeed(distDir, outDir) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, "--dist", distDir, "--out", outDir], {
      encoding: "utf8",
      stdio: "pipe",
    });
    return { status: 0, stdout };
  } catch (err) {
    return {
      status: err.status === undefined ? 1 : err.status,
      stdout: `${err.stdout || ""}${err.stderr || ""}`,
    };
  }
}

let tmp;
let dist;
let out;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "feed-mp-"));
  dist = path.join(tmp, "dist");
  out = path.join(tmp, "feed");
  fs.mkdirSync(dist, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("generate-update-feed — per-platform manifests", () => {
  it("emits a Windows-only manifest as latest.yml and NEVER as latest-mac.yml", () => {
    const exe = artifact(dist, "YOY-Setup-1.7.1.exe");
    writeManifest(dist, "latest.yml", manifest("1.7.1", exe));

    const res = runFeed(dist, out);

    expect(res.status).toBe(0);
    // The whole point: a .exe manifest must not masquerade as the mac feed.
    expect(fs.existsSync(path.join(out, "latest-mac.yml"))).toBe(false);
    expect(fs.existsSync(path.join(out, "latest.yml"))).toBe(true);
    expect(fs.readFileSync(path.join(out, "latest.yml"), "utf8")).toContain(exe);
  });

  it("emits mac and Windows manifests side by side", () => {
    const dmg = artifact(dist, "YOY-1.7.1.dmg");
    const exe = artifact(dist, "YOY-Setup-1.7.1.exe");
    writeManifest(dist, "latest-mac.yml", manifest("1.7.1", dmg));
    writeManifest(dist, "latest.yml", manifest("1.7.1", exe));

    const res = runFeed(dist, out);

    expect(res.status).toBe(0);
    expect(fs.existsSync(path.join(out, "latest-mac.yml"))).toBe(true);
    expect(fs.existsSync(path.join(out, "latest.yml"))).toBe(true);

    // No cross-contamination: each manifest must reference its own artifact.
    expect(fs.readFileSync(path.join(out, "latest-mac.yml"), "utf8")).toContain(dmg);
    expect(fs.readFileSync(path.join(out, "latest-mac.yml"), "utf8")).not.toContain(exe);
    expect(fs.readFileSync(path.join(out, "latest.yml"), "utf8")).toContain(exe);
    expect(fs.readFileSync(path.join(out, "latest.yml"), "utf8")).not.toContain(dmg);

    // Both payloads must actually be present in the bundle.
    expect(fs.existsSync(path.join(out, dmg))).toBe(true);
    expect(fs.existsSync(path.join(out, exe))).toBe(true);
  });

  it("discovers a Linux manifest as latest-linux.yml", () => {
    const appimage = artifact(dist, "YOY-1.7.1.AppImage");
    writeManifest(dist, "latest-linux.yml", manifest("1.7.1", appimage));

    const res = runFeed(dist, out);

    expect(res.status).toBe(0);
    expect(fs.existsSync(path.join(out, "latest-linux.yml"))).toBe(true);
    expect(fs.readFileSync(path.join(out, "latest-linux.yml"), "utf8")).toContain(appimage);
    expect(fs.existsSync(path.join(out, appimage))).toBe(true);
  });

  it("keeps mac-only builds working exactly as before (back-compat)", () => {
    const dmg = artifact(dist, "YOY-1.7.1.dmg");
    writeManifest(dist, "latest-mac.yml", manifest("1.7.1", dmg));

    const res = runFeed(dist, out);

    expect(res.status).toBe(0);
    expect(fs.existsSync(path.join(out, "latest-mac.yml"))).toBe(true);
    expect(fs.existsSync(path.join(out, dmg))).toBe(true);
    expect(fs.existsSync(path.join(out, "SHA256SUMS.txt"))).toBe(true);
  });

  it("still fails closed on the PENDING-RELEASE placeholder", () => {
    artifact(dist, "PENDING-RELEASE.yaml");
    writeManifest(
      dist,
      "latest.yml",
      manifest("1.6.0", "PENDING-RELEASE.yaml").replace(`sha512: ${SHA}`, "sha512: PENDING-RELEASE"),
    );

    const res = runFeed(dist, out);

    expect(res.status).not.toBe(0);
    expect(res.stdout).toMatch(/PENDING-RELEASE/);
  });

  it("fails closed when no manifest of any platform is present", () => {
    const res = runFeed(dist, out);

    expect(res.status).not.toBe(0);
    expect(res.stdout).toMatch(/latest-mac\.yml|latest\.yml|latest-linux\.yml/);
  });
});
