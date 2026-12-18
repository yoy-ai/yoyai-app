/** p28-u005 — Sensor enrichment: per-tab thumbnails + capability annotation. */
import { describe, test, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import {
  capabilitiesForTab,
  captureTabThumbnail,
  enrichReport,
  formatEnriched,
} from "../../tools/browser-sensor-enrich.js";

describe("p28-u005 capability annotation (pure)", () => {
  test("C1 normal https page is fully interactive", () => {
    const c = capabilitiesForTab({ type: "page", url: "https://example.com/x?y=1" });
    expect(c.canInteract).toBe(true);
    expect(c.restricted).toBe(false);
    expect(c.actions).toContain("navigate");
    expect(c.actions).toContain("click");
    expect(c.actions).toContain("type");
  });

  test("C2 browser-internal page: observe/navigate OK but restricted", () => {
    const c = capabilitiesForTab({ type: "page", url: "chrome://settings/" });
    expect(c.canInteract).toBe(true);
    expect(c.restricted).toBe(true);
    expect(c.actions).toEqual(["observe", "navigate"]);
  });

  test("C3 devtools and extension targets refuse interaction", () => {
    expect(capabilitiesForTab({ type: "page", url: "devtools://devtools/bundled" }).canInteract).toBe(false);
    expect(capabilitiesForTab({ type: "page", url: "chrome-extension://abc/popup.html" }).canInteract).toBe(false);
  });

  test("C4 a web PDF is click/observe only — typing has no DOM", () => {
    const c = capabilitiesForTab({ type: "page", url: "https://x.com/doc.pdf" });
    expect(c.canInteract).toBe(true);
    expect(c.actions).toEqual(["observe", "click", "screenshot"]);
  });

  test("C5 non-page targets and unloaded tabs are never interactive", () => {
    expect(capabilitiesForTab({ type: "iframe", url: "https://x.com" }).canInteract).toBe(false);
    expect(capabilitiesForTab({ type: "page", url: "" }).canInteract).toBe(false);
  });
});

describe("p28-u005 thumbnail capture (injected)", () => {
  const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "p28-thumbs-"));
  const JPEG = Buffer.alloc(1200, 7).toString("base64"); // > blank threshold

  test("T1 valid capture writes a real file and returns its path", async () => {
    const d = dir();
    const res = await captureTabThumbnail({ targetId: "T-abc" }, { thumbDir: d, captureFn: async () => JPEG });
    expect(res.thumb).toBeTruthy();
    expect(fs.existsSync(res.thumb)).toBe(true);
    expect(fs.statSync(res.thumb).size).toBeGreaterThan(200);
  });

  test("T2 blank capture guard: tiny output is deleted, warning surfaced", async () => {
    const d = dir();
    const res = await captureTabThumbnail(
      { targetId: "T-abc" },
      { thumbDir: d, captureFn: async () => Buffer.alloc(50).toString("base64") },
    );
    expect(res.thumb).toBeNull();
    expect(res.warning).toMatch(/too small/);
    expect(fs.readdirSync(d).length).toBe(0);
  });

  test("T3 capture failure degrades to thumb=null + warning, never throws", async () => {
    const d = dir();
    const res = await captureTabThumbnail(
      { targetId: "T-abc" },
      {
        thumbDir: d,
        captureFn: async () => {
          throw new Error("target closed");
        },
      },
    );
    expect(res.thumb).toBeNull();
    expect(res.warning).toMatch(/target closed/);
  });
});

describe("p28-u005 enrichReport", () => {
  const JPEG = Buffer.alloc(1200, 9).toString("base64");
  const report = (nTabs = 3) => ({
    ok: true,
    browsers: [
      {
        name: "Chrome",
        debugPort: 9222,
        pid: 100,
        tabs: Array.from({ length: nTabs }, (_, i) => ({
          targetId: `t${i}`,
          title: `T${i}`,
          url: `https://s${i}.com`,
          type: "page",
        })),
      },
    ],
    warnings: [],
  });

  test("E1 annotates every tab", async () => {
    const r = await enrichReport(report(), { captureFn: null });
    expect(r.browsers[0].tabs.every((t) => t.capabilities && t.capabilities.actions.length)).toBe(true);
    expect(r.browsers[0].tabs.every((t) => t.capabilities.restricted === false)).toBe(true);
  });

  test("E2 respects maxThumbs cap (3 tabs, cap 2 → exactly 2 shots)", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "p28-enrich-"));
    const r = await enrichReport(report(3), { thumbDir: d, maxThumbs: 2, captureFn: async () => JPEG });
    expect(r.browsers[0].tabs.filter((t) => t.thumbPath).length).toBe(2);
  });

  test("E3 capture failures land in report warnings, report stays ok", async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "p28-enrich-"));
    const r = await enrichReport(report(1), {
      thumbDir: d,
      captureFn: async () => {
        throw new Error("boom");
      },
    });
    expect(r.ok).toBe(true);
    expect(r.warnings.join(" ")).toMatch(/boom/);
  });

  test("E4 malformed input never throws", async () => {
    expect(await enrichReport(null, {})).toBeNull();
    expect((await enrichReport({}, {})).browsers).toBeUndefined();
  });
});

test("F1 formatEnriched renders OK/RESTRICTED + thumb path", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "p28-fmt-"));
  const r = await enrichReport(
    {
      ok: true,
      browsers: [
        {
          name: "Edge",
          debugPort: 9333,
          tabs: [
            { targetId: "a", title: "Docs", url: "https://d.com", type: "page" },
            { targetId: "b", title: "Flags", url: "edge://flags", type: "page" },
          ],
        },
      ],
    },
    { thumbDir: d, captureFn: async () => Buffer.alloc(1200, 1).toString("base64") },
  );
  const text = formatEnriched(r);
  expect(text).toMatch(/\[OK\] Docs/);
  expect(text).toMatch(/RESTRICTED.*edge:\/\/flags/);
});
