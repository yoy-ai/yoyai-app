/**
 * W1110-A109 — PIN: browser-sensor-enrich error paths must stay visible.
 *
 * Two silent-catch defects fixed in this lane (census 1046 -> 1044):
 *  A) capabilitiesForTab(): `new URL()` failure used to set scheme="" and fall
 *     through to `unknown scheme ""` — wrong diagnosis, error destroyed.
 *  B) captureTabThumbnail(): blank-capture cleanup used `catch (_) {}`, so a
 *     failed unlink left an invisible jpg residue in thumbDir.
 *
 * These pins fail if either defect ever regresses.
 */
import { describe, test, expect, vi, afterEach } from "vitest";
import fs from "fs";
import { capabilitiesForTab, captureTabThumbnail } from "../../tools/browser-sensor-enrich.js";
import { mkTmpDir } from "../helpers/tmp-dir.js";

const tmpDir = () => mkTmpDir("bse-pin-");

// Single owner for the malformed-URL fixture: A109-1 and A109-2 must diagnose the
// SAME unparseable input, or A109-2 can pass on a URL A109-1 never exercised.
const malformedUrl = () => ({ type: "page", url: "http://[bad ipv6" });

// Single owner for the blank-capture rig: 10 decoded bytes sits under the 200-byte
// "blank" floor, and each call gets its own thumbDir so residue stays attributable.
const blankCapture = (targetId) => {
  const dir = tmpDir();
  const tiny = Buffer.alloc(10, 1).toString("base64");
  return {
    dir,
    tab: { targetId, url: "https://example.com", type: "page" },
    opts: { thumbDir: dir, captureFn: async () => tiny },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("W1110-A109 capabilitiesForTab: malformed URL has its own diagnosis", () => {
  test("A109-1 unparseable URL reports 'unparseable URL', never 'unknown scheme'", () => {
    const c = capabilitiesForTab(malformedUrl());
    expect(c.canInteract).toBe(false);
    expect(c.restricted).toBe(true);
    expect(c.reason).toMatch(/unparseable URL/i);
    // The old misleading collapse must be gone.
    expect(c.reason).not.toMatch(/unknown scheme/i);
  });

  test("A109-2 the parse error message survives into the reason (not a bare sentinel)", () => {
    const c = capabilitiesForTab(malformedUrl());
    // Node's own message is surfaced, so the cause is diagnosable from the report.
    expect(c.reason).toMatch(/Invalid URL|Failed to parse URL|Invalid IPv6/i);
    // Bounded: user-supplied URL text cannot flood the report.
    expect(c.reason.length).toBeLessThanOrEqual(400);
  });

  test("A109-3 valid http(s) and browser-internal URLs are unaffected (no regression)", () => {
    const web = capabilitiesForTab({ type: "page", url: "https://example.com/a" });
    expect(web.canInteract).toBe(true);
    expect(web.actions).toContain("type");

    const internal = capabilitiesForTab({ type: "page", url: "chrome://settings/" });
    expect(internal.canInteract).toBe(true);
    expect(internal.restricted).toBe(true);
  });
});

describe("W1110-A109 captureTabThumbnail: blank-capture cleanup is never silent", () => {
  test("A109-4 blank capture removed successfully -> plain blank warning, no residue left", async () => {
    const { dir, tab, opts } = blankCapture("t1");
    const r = await captureTabThumbnail(tab, opts);

    expect(r.thumb).toBe(null);
    expect(r.warning).toBe("capture too small (blank?)");
    expect(r.warning).not.toMatch(/cleanup failed/i);
    expect(fs.readdirSync(dir)).toHaveLength(0);
  });

  test("A109-5 blank capture cleanup FAILS -> warning carries 'cleanup failed' + residue path", async () => {
    const { dir, tab, opts } = blankCapture("t2");

    const realUnlink = fs.unlinkSync;
    vi.spyOn(fs, "unlinkSync").mockImplementation((p) => {
      if (String(p).endsWith(".jpg")) {
        const err = new Error("EBUSY: resource busy, unlink blocked");
        err.code = "EBUSY";
        throw err;
      }
      return realUnlink(p);
    });

    const r = await captureTabThumbnail(tab, opts);

    expect(r.thumb).toBe(null);
    expect(r.warning).toMatch(/capture too small/i);
    // The whole point of the fix: the caller now learns cleanup failed...
    expect(r.warning).toMatch(/cleanup failed/i);
    // ...and where the orphan file is.
    expect(r.warning).toMatch(/residue at .*\.jpg/);
    // The real error cause survives too (bounded).
    expect(r.warning).toMatch(/EBUSY/);
  });
});
