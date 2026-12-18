/**
 * bu-gap-u2-downloads-list.test.js — [BU-gap U2] additive download ledger + enumeration.
 *
 * RED-first acceptance: on pristine main (no downloads-list.js) dl === null →
 * D1 fails; D2/D3/D5 also fail (module contract missing). After the unit lands
 * (module + tools wiring) all green. ZERO edits to existing guard behaviour —
 * U2 is observation-only, locked by D1's negative source pins.
 */
"use strict";

const path = require("path");
const fs = require("fs");

const WBT = path.resolve(__dirname, "../../tools/web-browser-agent-tools.js");
const WT = path.resolve(__dirname, "../../tools/web-browser-agent-tasks.js");
const DL = path.resolve(__dirname, "../../tools/downloads-list.js");

let dl = null;
try {
  const m = require("../../tools/downloads-list.js");
  if (m && typeof m.armBrowserDownloadLedger === "function") dl = m;
} catch (e) {
  dl = null;
}

const hasFile = (p) => fs.existsSync(p);
const src = (p) => (hasFile(p) ? fs.readFileSync(p, "utf8") : "");

function makeFakePage() {
  const handlers = new Map();
  return {
    page: {
      on(ev, fn) {
        handlers.set(ev, fn);
        return this;
      },
      off() {
        return this;
      },
    },
    handlers,
  };
}

describe("BU-gap U2: downloads ledger + enumeration (additive, zero-touch)", () => {
  test("D1 module exists with additive contract + zero-touch source pins", () => {
    expect(hasFile(DL)).toBe(true);
    expect(dl).not.toBeNull();
    expect(typeof dl.listAgentDownloads).toBe("function");
    expect(typeof dl.__downloadsLedgerResetForTests).toBe("function");
    expect(typeof dl.__downloadsLedgerStats).toBe("function");

    // D4 — observation-only: no download-behavior mutation surface anywhere
    const s = src(DL);
    expect(s.includes("setDownloadBehavior")).toBe(false);
    expect(s.includes("cancelDownload")).toBe(false);
    expect(s.includes("armDownloadGuard")).toBe(false);
    expect(s.includes(".abort(")).toBe(false);

    // D5 — agent-tools wiring present (additive require + arming + tool)
    const t = src(WBT);
    expect(t).toContain('require("./downloads-list")');
    expect(t).toContain("web_agent_downloads");

    // D6 — no regression of existing silent-catch sentinels in tasks part
    const k = src(WT);
    expect(k).toMatch(/catch \(e\) \{\s*\/\* non-fatal: per-monitor failure recorded in results and returned to the caller \*\/\s*results\.push\(\{ id: monitor\.id, url: monitor\.url, error: e\.message \}\);/);
  });

  test("D2 ledger records a Playwright download event and enumerates it", () => {
    expect(dl).not.toBeNull();
    dl.__downloadsLedgerResetForTests();
    const { page, handlers } = makeFakePage();
    expect(dl.armBrowserDownloadLedger(page)).toBe(true);
    handlers.get("download")({
      url: () => "https://example.com/report.pdf",
      suggestedFilename: () => "report.pdf",
    });
    const r = dl.listAgentDownloads();
    expect(r.ok).toBe(true);
    expect(r.count).toBe(1);
    expect(r.downloads[0].url).toBe("https://example.com/report.pdf");
    expect(r.downloads[0].suggestedFilename).toBe("report.pdf");
    expect(String(r.guidance)).toMatch(/CHECK this list before clicking/i);
  });

  test("D3 ring buffer caps at 50 entries (memory bounded)", () => {
    dl.__downloadsLedgerResetForTests();
    const { page, handlers } = makeFakePage();
    dl.armBrowserDownloadLedger(page);
    const fire = handlers.get("download");
    for (let i = 0; i < 55; i += 1) {
      fire({ url: () => `https://example.com/f${i}.bin`, suggestedFilename: () => `f${i}.bin` });
    }
    const r = dl.listAgentDownloads();
    expect(r.count).toBe(50);
    expect(r.downloads[49].url).toBe("https://example.com/f54.bin");
    expect(r.downloads[0].url).toBe("https://example.com/f5.bin");
  });

  test("D7 arm is idempotent per page; broken page never throws out", () => {
    dl.__downloadsLedgerResetForTests();
    const brokenPage = {
      get on() {
        throw new Error("broken accessor");
      },
    };
    let r;
    expect(() => {
      r = dl.armBrowserDownloadLedger(brokenPage);
    }).not.toThrow();
    expect(r).toBe(false);
    // arming a healthy page twice must not double-register
    const { page, handlers } = makeFakePage();
    expect(dl.armBrowserDownloadLedger(page)).toBe(true);
    expect(dl.armBrowserDownloadLedger(page)).toBe(false);
    expect(typeof handlers.get("download")).toBe("function");
  });
});
