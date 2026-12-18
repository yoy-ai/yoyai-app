// p3-vision-derivative-owner.test.js
// ROW (2026-11-25): `needsDerivative` had NO consumer. Admission (#4690) accepts
// a >50MB image path-only and flags it so "a vision-sized copy is made on read" —
// but nothing read the flag, so resolveVisionUrl() full-read the file and base64'd
// it into the payload. Vision never got a usable image.
//
// These tests are cause→effect, not prose:
//   1. the flag has a real consumer in source (regression guard on the zero-consumer bug)
//   2. a real image produces a <=1536px derivative AND the original bytes are unchanged
//   3. a corrupt image is reported honestly (ok:false + code), never a fake data URI
//   4. buildRelayUserContent puts a small image_url part in the payload
//   5. a corrupt attachment produces an honest note and NO image_url part
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const SRC_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../src");

function sha256File(p) {
  return crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
}

describe("vision derivative is the single owner for needsDerivative", () => {
  let sharp;
  let tmpDir;
  let bigPath;
  let corruptPath;
  let bigSha;

  beforeAll(async () => {
    sharp = require("sharp");
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-deriv-"));
    bigPath = path.join(tmpDir, "big-photo.png");
    // 3000x2000 → longest edge 3000 > 1536, so a real downscale is required.
    await sharp({
      create: { width: 3000, height: 2000, channels: 3, background: { r: 40, g: 90, b: 160 } },
    })
      .png()
      .toFile(bigPath);
    bigSha = sha256File(bigPath);

    corruptPath = path.join(tmpDir, "corrupt.jpg");
    fs.writeFileSync(corruptPath, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(4096)]));
  });

  afterAll(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_e) {}
  });

  it("the needsDerivative flag has a consumer (was zero before this fix)", () => {
    const users = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
          continue;
        }
        if (!entry.name.endsWith(".js")) continue;
        const body = fs.readFileSync(full, "utf8");
        // a consumer must READ the flag, not merely stamp it
        if (/wantsDerivative\s*\(|\.needsDerivative\s*(===|!==|==|\)|\?)|\bneedsDerivative\b[^\n]*\?/.test(body)) {
          users.push(path.relative(SRC_DIR, full));
        }
      }
    };
    walk(SRC_DIR);
    expect(users).toContain("chatroom/relay-user-content.js");
    // and the producer must still stamp it
    // [2026-12-10 re-anchor, Hugo — cap attachments at 30 per message, PR #5058 / A4 attach-count-cap-30]
    // rich-card-dragdrop-family.js change in that PR: a per-message COUNT slot is reserved in
    // _ddAttachFile before a byte is read. The needsDerivative stamp pinned below is not on any
    // changed line of that PR. No assertion changed here — re-anchored per the guard-drift union rule.
    expect(fs.readFileSync(path.join(SRC_DIR, "renderer/js/rich-card-dragdrop-family.js"), "utf8")).toContain(
      'needsDerivative: fileType === "image"',
    );
  });

  it("produces a <=1536px derivative from an admitted path, leaving the original bytes untouched", async () => {
    const { ensureVisionDerivative } = require(path.join(SRC_DIR, "chatroom/vision-derivative.js"));
    const res = await ensureVisionDerivative({ filePath: bigPath, mimeType: "image/png" });

    expect(res.ok).toBe(true);
    expect(res.scaled).toBe(true);
    expect(res.maxEdge).toBe(1536);
    expect(Math.max(res.width, res.height)).toBeLessThanOrEqual(1536);
    expect(res.width).toBe(1536);
    expect(res.height).toBe(1024); // 3:2 preserved, no distortion
    expect(res.dataUri.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(res.bytes).toBeLessThan(fs.statSync(bigPath).size);

    // THE INVARIANT: original file bytes are identical after the derivative.
    expect(sha256File(bigPath)).toBe(bigSha);
    expect(fs.readdirSync(tmpDir).sort()).toEqual(["big-photo.png", "corrupt.jpg"]);
  });

  it("reports a corrupt image honestly instead of inventing a payload", async () => {
    const { ensureVisionDerivative } = require(path.join(SRC_DIR, "chatroom/vision-derivative.js"));
    const res = await ensureVisionDerivative({ filePath: corruptPath, mimeType: "image/jpeg" });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("DECODE_FAILED");
    expect(res.dataUri).toBeUndefined();
    expect(typeof res.error).toBe("string");
    expect(res.error.length).toBeGreaterThan(0);
  });

  it("reports a missing file honestly", async () => {
    const { ensureVisionDerivative } = require(path.join(SRC_DIR, "chatroom/vision-derivative.js"));
    const res = await ensureVisionDerivative({ filePath: path.join(tmpDir, "nope.png") });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("ENOENT");
  });

  it("put a small image_url part in the payload for a needsDerivative attachment", async () => {
    const { buildRelayUserContent } = require(path.join(SRC_DIR, "chatroom/relay-user-content.js"));
    const stat = fs.statSync(bigPath);
    const out = await buildRelayUserContent({
      userText: "what is in this photo?",
      attachments: [
        {
          type: "image",
          name: "big-photo.png",
          filename: "big-photo.png",
          mimeType: "image/png",
          localPath: bigPath,
          pathOnly: true,
          needsDerivative: true,
          sizeBytes: stat.size,
        },
      ],
      routePlan: { assetRoutes: [{ assetType: "image", mode: "raw" }], normalizedAssets: [] },
      supportsVision: true,
      recentAssetHandles: [],
    });

    const parts = out.userContent || [];
    const urls = parts.filter((p) => p.type === "image_url");
    expect(urls.length).toBe(1);
    const url = urls[0].image_url.url;
    expect(url.startsWith("data:image/jpeg;base64,")).toBe(true);
    // the whole point: the payload is a vision-sized copy, not a 10MB+ base64 blob
    expect(url.length).toBeLessThan(1_500_000);
    expect(parts.some((p) => p.type === "text" && /max edge 1536px/.test(p.text))).toBe(true);
    // original untouched
    expect(sha256File(bigPath)).toBe(bigSha);
  });

  it("says so honestly and emits NO image_url when the attached image is corrupt", async () => {
    const { buildRelayUserContent } = require(path.join(SRC_DIR, "chatroom/relay-user-content.js"));
    const out = await buildRelayUserContent({
      userText: "describe this",
      attachments: [
        {
          type: "image",
          name: "corrupt.jpg",
          filename: "corrupt.jpg",
          mimeType: "image/jpeg",
          localPath: corruptPath,
          pathOnly: true,
          needsDerivative: true,
          sizeBytes: fs.statSync(corruptPath).size,
        },
      ],
      routePlan: { assetRoutes: [{ assetType: "image", mode: "raw" }], normalizedAssets: [] },
      supportsVision: true,
      recentAssetHandles: [],
    });

    const parts = out.userContent || [];
    expect(parts.filter((p) => p.type === "image_url").length).toBe(0);
    const note = parts.find((p) => p.type === "text" && /could not build a vision-sized copy/.test(p.text));
    expect(note).toBeTruthy();
    expect(note.text).toContain("DECODE_FAILED");
  });
});
