// src/tests/unit/cn-fallback-feed-url-resolves.test.js
//
// [Fay 2026-12-13] The GFW fallback feed must resolve to a manifest that EXISTS.
//
// WHY THIS EXISTS
// ---------------
// dual-updater.js sets CHINA_MIRROR_URL and switchToChinaMirror() hands it to
// electron-updater as provider "generic". electron-updater does NOT treat that
// string as a file — it treats it as a DIRECTORY BASE:
//
//     GenericProvider.getLatestVersion()
//       channelUrl = newUrlFromBase(getChannelFilename(channel),
//                                   newBaseUrl(this.configuration.url))
//
// and newBaseUrl() force-appends a trailing slash:
//
//     function newBaseUrl(url) {
//       const result = new URL(url);
//       if (!result.pathname.endsWith("/")) result.pathname += "/";
//       return result;
//     }
//
// So a base URL is always a directory and the manifest always resolves as
// <base>/<channel>.yml. That is why the shipped value must be the DIRECTORY
// ("https://nindeai.cn/updates"), not a file-looking path.
//
// With the file-looking value ("https://nindeai.cn/updates/latest") the forced
// trailing slash turns the LAST segment into a directory and the request becomes:
//
//     https://nindeai.cn/updates/latest/latest.yml        -> 404 (measured 2026-12-13)
//     https://nindeai.cn/updates/latest/latest-mac.yml    -> 404
//     https://nindeai.cn/updates/latest/latest-linux.yml  -> 404
//
// while the real manifests are published at the /updates/ root:
//
//     https://nindeai.cn/updates/latest.yml               -> 200 (measured 2026-12-13)
//
// Net effect: a China user whose GitHub checks fail 3x is switched to a fallback
// feed that cannot serve ANY platform — the fallback exists only as a log line.
// This test pins the RESOLVED url to the real publish location, so the duplicated
// segment cannot come back and cannot be "fixed" by editing the server instead.
//
// Hermetic by design: no network. It reads the shipped constant out of
// dual-updater.js and runs it through electron-updater's own resolvers, so the
// assertion tracks the library's real URL-joining behaviour rather than a guess.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const DUAL = path.join(REPO, "src/runtime/dual-updater.js");

// electron-updater's own helpers — the exact functions GenericProvider calls.
// (CJS; the /out/util module is pure and does not require electron.)
const requireCjs = createRequire(import.meta.url);
const euUtil = requireCjs("electron-updater/out/util");

/** Read the shipped constant, failing loudly if it moves or is renamed. */
function shippedMirrorUrl() {
  const src = fs.readFileSync(DUAL, "utf8");
  const m = src.match(/const\s+CHINA_MIRROR_URL\s*=\s*"([^"]+)"/);
  if (!m) {
    throw new Error(
      "CHINA_MIRROR_URL not found in src/runtime/dual-updater.js — if it was renamed, " +
        "update this test rather than deleting it; the resolved-URL contract still matters.",
    );
  }
  return m[1];
}

/** The absolute URL electron-updater will GET for a given manifest filename. */
function resolvedManifestUrl(mirrorUrl, channelFile) {
  const base = euUtil.newBaseUrl(mirrorUrl);
  return euUtil.newUrlFromBase(channelFile, base).href;
}

// The three manifests electron-updater asks for, one per platform.
const CHANNEL_FILES = ["latest.yml", "latest-mac.yml", "latest-linux.yml"];

describe("China fallback feed — the resolved URL must be a real publish path", () => {
  it("H0: the shipped mirror URL is a directory, not a file-looking path", () => {
    const mirror = shippedMirrorUrl();

    // A generic-provider base is a DIRECTORY. A trailing "latest" segment is the
    // signature of treating it as a file, which the forced trailing slash then
    // turns into a bogus subdirectory.
    expect(
      mirror.endsWith("/latest"),
      `CHINA_MIRROR_URL ends with "/latest" (${mirror}). electron-updater forces a ` +
        "trailing slash, so this resolves to <url>/latest.yml = /updates/latest/latest.yml, " +
        "which 404s. Point it at the directory the manifests are published to, e.g. " +
        '"https://nindeai.cn/updates".',
    ).toBe(false);
  });

  it("H1: every platform manifest resolves under /updates/, with no duplicated segment", () => {
    const mirror = shippedMirrorUrl();

    for (const file of CHANNEL_FILES) {
      const resolved = resolvedManifestUrl(mirror, file);
      const expected = "https://nindeai.cn/updates/" + file;

      expect(
        resolved,
        `generic-provider request for ${file} resolved to ${resolved} but the manifest is ` +
          `published at ${expected} — this client would get a 404`,
      ).toBe(expected);

      // Explicit anti-regression on the exact failure shape.
      expect(
        resolved.includes("/latest/latest"),
        `${file} resolves with a duplicated "/latest/latest" segment: ${resolved}`,
      ).toBe(false);
    }
  });

  it("H2: resolution is stable for a channel-suffixed base (guards a future 'latest/' edit)", () => {
    // Whatever the constant is, the resolver must never silently produce a
    // directory that swallows the channel filename. This pins the library
    // behaviour the fix depends on, so an electron-updater upgrade that changes
    // newBaseUrl() shows up here as a failure instead of in the field.
    const base = euUtil.newBaseUrl("https://nindeai.cn/updates");
    expect(base.href).toBe("https://nindeai.cn/updates/");
    expect(euUtil.newUrlFromBase("latest.yml", base).href).toBe("https://nindeai.cn/updates/latest.yml");
  });
});
