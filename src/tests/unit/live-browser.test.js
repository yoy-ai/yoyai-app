/**
 * live-browser.test.js — W3–W5 session-bridge acceptance test.
 *
 * Proves the previously-orphaned modules (browser-registry, browser-attach,
 * consent-guard) are now composed into ONE runtime entry (live-browser.js):
 *   - lists every known browser (read-only)
 *   - readTabs on an UNKNOWN browser returns a structured error (never throws)
 *   - readTabs on a NON-CDP browser (Safari/Firefox) returns NON_CDP_BROWSER
 *   - attachToLiveBrowser on a dead port returns a structured, actionable failure
 *   - gateAction: reads allowed, writes need consent
 *   - withProfileUnchanged proves a profile dir is byte-identical before/after
 */
import { describe, it, expect } from "vitest";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import liveBrowser from "../../tools/live-browser.js";

describe("live-browser — registry composition", () => {
  it("lists every known browser with availability + profile", () => {
    const list = liveBrowser.listBrowsers();
    expect(Array.isArray(list)).toBe(true);
    expect(list.length).toBeGreaterThanOrEqual(8);
    for (const b of list) {
      expect(b).toHaveProperty("key");
      expect(b).toHaveProperty("name");
      expect(b).toHaveProperty("cdpCapable");
      expect(b).toHaveProperty("installed");
    }
  });

  it("readTabs on an unknown browser returns a structured error (never throws)", async () => {
    const r = await liveBrowser.readTabs("netscape-navigator");
    expect(r.ok).toBe(false);
    expect(r.code).toBe("UNKNOWN_BROWSER");
    expect(Array.isArray(r.available)).toBe(true);
  });

  it("readTabs on Safari/Firefox reports NON_CDP_BROWSER with a next step", async () => {
    const r = await liveBrowser.readTabs("Firefox");
    // Firefox is non-CDP by design — either not installed or non-CDP, never throws.
    expect(r.ok).toBe(false);
    expect(["NON_CDP_BROWSER", "NOT_INSTALLED"]).toContain(r.code);
    expect(typeof r.nextStep).toBe("string");
  });
});

describe("live-browser — read-only attach", () => {
  it("attachToLiveBrowser on a dead port returns actionable failure (never throws)", async () => {
    const r = await liveBrowser.attachToLiveBrowser(59331, "127.0.0.1");
    expect(r.ok).toBe(false);
    expect(r.readOnly).toBe(true);
    expect(typeof r.nextStep).toBe("string");
  });

  it("withProfileUnchanged proves a profile dir is byte-identical before/after", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-profile-"));
    fs.writeFileSync(path.join(dir, "Cookies"), "opaque");
    const out = await liveBrowser.withProfileUnchanged(dir, async () => "done");
    expect(out.profileUntouched).toBe(true);
    expect(out.result).toBe("done");
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("live-browser — consent gate", () => {
  it("allows a read action without consent", () => {
    const d = liveBrowser.gateAction("listTabs");
    expect(d.allowed).toBe(true);
    expect(d.kind).toBe("read");
  });

  it("refuses a write action without consent, allows it with consent", () => {
    const denied = liveBrowser.gateAction("click", false);
    expect(denied.allowed).toBe(false);
    expect(denied.code).toBe("CONSENT_REQUIRED");
    const allowed = liveBrowser.gateAction("click", true);
    expect(allowed.allowed).toBe(true);
  });

  it("treats an unknown action as fail-safe (requires consent)", () => {
    const d = liveBrowser.gateAction("frobnicate");
    expect(d.allowed).toBe(false);
    expect(d.kind).toBe("unknown");
  });
});
