/**
 * CN mirror deploy — PLATFORM BREADTH lock (Fay, 2026-12-13 launch cycle).
 *
 * WHY THIS EXISTS — measured live 2026-12-13 07:0x AEDT:
 *   https://nindeai.cn/updates/latest-mac.yml    => 404 (NoSuchKey)
 *   https://nindeai.cn/updates/latest.yml        => 200 but a DEAD Oct-2026
 *                                                   placeholder (version 1.6.0,
 *                                                   path: PENDING-RELEASE.yaml)
 *   https://nindeai.cn/updates/latest-linux.yml  => 404
 *
 * scripts/generate-update-feed.js was already fixed (1969f063a) to emit every
 * platform manifest electron-builder produces, honouring the electron-updater
 * contract: mac -> latest-mac.yml, win -> latest.yml, linux -> latest-linux.yml.
 *
 * But the LAST MILE was still macOS-only. scripts/deploy-china-mirror.sh:
 *   - `die`d unconditionally when dist/feed/latest-mac.yml was absent, so a
 *     Windows-only bundle could never be published at all;
 *   - only ever grepped/matched the .dmg/.zip artifact, so a .exe feed failed
 *     the "manifest names no artifact" gate even when it was perfectly valid;
 *   - cache-busted only latest-mac.yml on the remote, so a freshly synced
 *     latest.yml could sit behind CDN TTL forever.
 *
 * Net effect: the Windows feed could never be deployed by automation, and a
 * Windows client behind the GFW kept reading a manifest older than every
 * shipped build. Both the generator and the deployer must honour the SAME
 * platform contract, or the mirror is half-alive.
 *
 * These gates are BEHAVIOURAL — they execute the real script against synthetic
 * feed directories. No network, so CI never depends on nindeai.cn.
 *
 *   P1  a Windows-only feed (latest.yml + .exe) is publishable
 *   P2  a macOS-only feed (latest-mac.yml + .dmg) still is — no regression
 *   P3  a Linux-only feed (latest-linux.yml + .AppImage) is publishable
 *   P4  an empty feed is still refused
 *   P5  PENDING placeholders are refused on EVERY platform, not just mac
 *   P6  a manifest pointing at a missing artifact is refused on every platform
 */

import { describe, it, expect } from "vitest";
import { spawnSync } from "child_process";
import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..", "..", "..");
const DEPLOY_SCRIPT = path.join(ROOT, "scripts", "deploy-china-mirror.sh");

const manifestFor = (url, sha512, version = "1.7.1") =>
  [
    `version: ${version}`,
    "files:",
    `  - url: ${url}`,
    `    sha512: ${sha512}`,
    "    size: 8",
    `path: ${url}`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-13T00:00:00.000Z'",
    "",
  ].join("\n");

/** Build a throw-away feed dir. entries: { <filename>: <content> } */
function makeFeed(entries, { shaFrom = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cnfeed-"));
  for (const [name, content] of Object.entries(entries)) {
    fs.writeFileSync(path.join(dir, name), content);
  }
  const sha = (name) =>
    createHash("sha512")
      .update(fs.readFileSync(path.join(dir, name)))
      .digest("base64");
  return { dir, sha, shaFrom };
}

/** Run the deploy script in --dry-run against a feed dir. No network. */
function dryRun(feedDir) {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), "cntarget-"));
  const res = spawnSync("bash", [DEPLOY_SCRIPT, "--target", target, "--feed-dir", feedDir, "--dry-run"], {
    encoding: "utf8",
    timeout: 60_000,
  });
  return {
    status: res.status,
    stdout: res.stdout || "",
    stderr: res.stderr || "",
    all: `${res.stdout || ""}${res.stderr || ""}`,
    target,
  };
}

describe("CN mirror deploy publishes EVERY platform manifest", () => {
  it("P1: a Windows-only feed (latest.yml + .exe) is publishable", () => {
    const artifact = "YOY-Setup-1.7.1.exe";
    const feed = makeFeed({ [artifact]: "windows-bytes\n" });
    fs.writeFileSync(path.join(feed.dir, "latest.yml"), manifestFor(artifact, feed.sha(artifact)));

    const r = dryRun(feed.dir);
    expect(r.status, `Windows-only feed must be publishable; script exited ${r.status}.\n${r.all}`).toBe(0);
    expect(r.all).toMatch(/latest\.yml/);
  });

  it("P2: a macOS-only feed (latest-mac.yml + .dmg) is still publishable", () => {
    const artifact = "YOY-1.7.1-arm64.dmg";
    const feed = makeFeed({ [artifact]: "mac-bytes\n" });
    fs.writeFileSync(path.join(feed.dir, "latest-mac.yml"), manifestFor(artifact, feed.sha(artifact)));

    const r = dryRun(feed.dir);
    expect(r.status, `macOS feed must keep working.\n${r.all}`).toBe(0);
    expect(r.all).toMatch(/latest-mac\.yml/);
  });

  it("P3: a Linux-only feed (latest-linux.yml + .AppImage) is publishable", () => {
    const artifact = "YOY-1.7.1.AppImage";
    const feed = makeFeed({ [artifact]: "linux-bytes\n" });
    fs.writeFileSync(path.join(feed.dir, "latest-linux.yml"), manifestFor(artifact, feed.sha(artifact)));

    const r = dryRun(feed.dir);
    expect(r.status, `Linux feed must be publishable.\n${r.all}`).toBe(0);
    expect(r.all).toMatch(/latest-linux\.yml/);
  });

  it("P4: an empty feed is still refused", () => {
    const feed = makeFeed({});
    const r = dryRun(feed.dir);
    expect(r.status, "an empty feed must never be uploaded").not.toBe(0);
    expect(r.all).toMatch(/no update manifest/i);
  });

  it("P5: PENDING placeholders are refused on EVERY platform", () => {
    for (const [manifest, artifact] of [
      ["latest.yml", "YOY-Setup-1.7.1.exe"],
      ["latest-linux.yml", "YOY-1.7.1.AppImage"],
    ]) {
      const feed = makeFeed({ [artifact]: "bytes\n" });
      fs.writeFileSync(path.join(feed.dir, manifest), manifestFor("PENDING-RELEASE.yaml", "PENDING-RELEASE"));
      const r = dryRun(feed.dir);
      expect(r.status, `${manifest} with a PENDING placeholder must be refused`).not.toBe(0);
      expect(r.all).toMatch(/PENDING/i);
    }
  });

  it("P6: a manifest naming a missing artifact is refused on every platform", () => {
    const feed = makeFeed({}); // artifact deliberately absent
    fs.writeFileSync(path.join(feed.dir, "latest.yml"), manifestFor("YOY-Setup-1.7.1.exe", "AAAAAAAA"));
    const r = dryRun(feed.dir);
    expect(r.status, "manifest pointing at air must be refused").not.toBe(0);
    expect(r.all).toMatch(/YOY-Setup-1\.7\.1\.exe/);
  });
});
