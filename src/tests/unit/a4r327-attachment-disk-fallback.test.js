import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const { buildRelayUserContent } = require("../../chatroom/relay-user-content.js");

// A4 row327 — extraction-in-flight must not silently downgrade the attachment
// to a label-only note (bytes never reach the model). When extraction.text has
// not landed yet but the file is persisted on disk, the relay user-content
// builder must fall back to reading the bytes from disk (text-like files only,
// same degraded-mode pattern as resolveVisionUrl). Binary attachments keep
// waiting for the real extraction pipeline — raw PDF bytes in a prompt are noise.

const MARKER = "A4R327-DISK-FALLBACK-MARKER";

describe("A4 row327 attachment disk fallback", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "a4r327-"));
  afterAll(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  });

  function buildInput(filePath, name, mimeType) {
    return {
      userText: "please read the attached file and quote its marker",
      attachments: [{ type: "file", name, mimeType, size: 64, path: filePath }],
      routePlan: {
        assetRoutes: [],
        normalizedAssets: [
          {
            id: "asset-r327",
            name,
            assetType: "text",
            source: { channel: "desktop" },
            extraction: {}, // THE RACE: extraction object exists, text not landed
          },
        ],
      },
      preflight: null,
      supportsVision: false,
      recentAssetHandles: [],
    };
  }

  function resultContent(result) {
    return result.imageMode === "raw" && typeof result.userContent === "string"
      ? result.userContent
      : JSON.stringify(result.userContent);
  }

  it("T1: extraction in-flight + text file on disk => inline FILE block carries the marker", async () => {
    const f = path.join(tmpDir, "atr-r327.txt");
    fs.writeFileSync(f, "RIDGE " + MARKER + " ridge\n", "utf8");
    const content = resultContent(await buildRelayUserContent(buildInput(f, "atr-r327.txt", "text/plain")));
    expect(content).toContain(MARKER);
    expect(content).toContain("--- FILE 1: atr-r327.txt");
  });

  it("T2: file absent on disk => label-only note preserved (no crash)", async () => {
    const f = path.join(tmpDir, "missing.txt");
    const content = resultContent(await buildRelayUserContent(buildInput(f, "missing.txt", "text/plain")));
    expect(content).toContain("[Attached file: missing.txt");
    expect(content).not.toContain(MARKER);
  });

  it("T3: binary suffix (pdf) extraction in-flight => label-only (no raw bytes in prompt)", async () => {
    const f = path.join(tmpDir, "doc.pdf");
    fs.writeFileSync(f, "%PDF-1.4 fake " + MARKER, "utf8");
    const content = resultContent(await buildRelayUserContent(buildInput(f, "doc.pdf", "application/pdf")));
    expect(content).toContain("[Attached file: doc.pdf");
    expect(content).not.toContain(MARKER);
  });
});
