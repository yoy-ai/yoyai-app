/**
 * Bible §5 pin (2026-11-09 silent-catch sweep) — document-images.
 * L30 EMPTY + L185 SILENT were fixed on branch fix/docimages-silent-catch:
 *   - _resolveDocKey() catch now counts keyResolveFailures + warn-once
 *   - resolveDocImages() per-query catch now counts resolveFailures + warn-once
 * Fail-open semantics must NOT change: placeholder still stripped, zero image.
 * Mock convention per #1395/#1396: capture original BEFORE vi.spyOn on the
 * same module object (calling the spy inside the mock recurses).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import path from "path";
import fs from "fs";
import os from "os";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const factory = require2("../../ai/image-enrichment/document-images.js");
const httpsMod = require2("https");
const telemetryMod = require2("../../ai/image-enrichment/telemetry.js");

function makeResolver({ fsOverride, pixabaySearch }) {
  return factory.createDocumentImageResolver({
    fs: fsOverride || fs,
    https: httpsMod,
    path,
    pixabaySearch: pixabaySearch || (async () => ({ hits: [] })),
    hardFilter: (h) => Boolean(h && h.webformatURL),
    downloadToTemp: async (u) => "/tmp/fake-" + String(u).split("/").pop(),
  });
}

describe("doc-images silent-catch pins (Bible §5, 2026-11-09)", () => {
  let warnSpy;
  let zeroCalls;
  let recOrig;

  beforeEach(() => {
    delete process.env.PIXABAY_API_KEY; // force the key-file path
    zeroCalls = [];
    recOrig = telemetryMod.recordZeroImage; // capture BEFORE spy (#1395/#1396)
    vi.spyOn(telemetryMod, "recordZeroImage").mockImplementation((reason, kind, q) => {
      zeroCalls.push({ reason, kind, q });
    });
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    telemetryMod.recordZeroImage.mockRestore();
    // restore real method even if a test replaced it mid-flight
    if (telemetryMod.recordZeroImage !== recOrig) telemetryMod.recordZeroImage = recOrig;
    warnSpy.mockRestore();
  });

  it("key-file read failure: warns once, counts every failure, stays fail-open (no-key)", async () => {
    const fsThrow = {
      existsSync: () => {
        throw new Error("EACCES: key file unreadable");
      },
      readFileSync: () => {
        throw new Error("not reached");
      },
    };
    const r = makeResolver({ fsOverride: fsThrow });
    const out1 = await r.resolveDocImages("A\n\nIMAGE_QUERY[mount fuji japan]\n\nB");
    // fail-open: placeholder stripped, zero image, surrounding content intact
    expect(out1).not.toContain("IMAGE_QUERY[");
    expect(out1).not.toContain("![");
    expect(out1).toContain("A");
    expect(out1).toContain("B");
    // telemetry saw the no-key reason
    expect(zeroCalls.some((c) => c.reason === "no-key")).toBe(true);
    // warn-once fired with the failure message
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toContain("cannot read the key file ~/.config/yoy/.env.pixabay");
    expect(String(warnSpy.mock.calls[0][1])).toContain("EACCES");

    // second resolve: counter keeps counting but warn stays once
    await r.resolveDocImages("IMAGE_QUERY[kyoto temple japan]");
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("per-query pipeline failure: resolveFailures counts, warns once, placeholder stripped", async () => {
    const boom = async () => {
      throw new Error("pixabay network down");
    };
    // Hermetic (2026-11-09): this case previously relied on the machine having a
    // real ~/.config/yoy/.env.pixabay — with no key file the resolver
    // early-exits "no-key" and the per-query catch is never reached (red on CI).
    // Inject a key-file fs exactly like the fsThrow case above.
    const fsKeyed = {
      existsSync: () => true,
      readFileSync: () => "PIXABAY_API_KEY=test-key-123\n",
    };
    const r = makeResolver({ fsOverride: fsKeyed, pixabaySearch: boom });
    const out = await r.resolveDocImages("X\n\nIMAGE_QUERY[mount fuji japan]\n\nY\n\nIMAGE_QUERY[kyoto temple japan]");
    // fail-open: both placeholders stripped, no image
    expect(out).not.toContain("IMAGE_QUERY[");
    expect(out).not.toContain("![");
    expect(out).toContain("X");
    expect(out).toContain("Y");
    // telemetry error reason recorded for BOTH failed queries
    const errs = zeroCalls.filter((c) => c.reason === "error");
    expect(errs.length).toBe(2);
    expect(errs[0].q).toBe("pixabay network down"); // source passes e.message, not q
    // warn-once despite two failures
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(String(warnSpy.mock.calls[0][0])).toContain("query resolution failed");
    expect(String(warnSpy.mock.calls[0][1])).toBe("mount fuji japan");
  });
});
