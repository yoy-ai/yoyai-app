"use strict";
/**
 * Safari lane-governor pin (Gap-3, Wave 3 2026-11-11)
 * ---------------------------------------------------------------
 * WHY: Safari was the LAST browser lane with zero arbitration and zero audit.
 * Before this change the Safari lane could not answer "which window, which tab,
 * which login" and re-navigating opened a second tab on the same site.
 *
 * CONTRACT PINNED HERE (no real osascript — same cp.execFile seam as
 * safari-actions.test.js):
 *   1. listTabs() enumerates live windows/tabs with `safari-w{N}-t{M}` ids —
 *      the exact id shape lane-governor.browserOf()/rawIdOf() understand.
 *   2. navigate() asks the governor FIRST and, on a same-origin hit, drives
 *      THAT tab (windows[winIdx].tabs[tabIdx]) instead of the front tab.
 *   3. The governed reuse is recorded in the shared tab-governor log with
 *      lane:"safari" — so the audit question is answerable.
 *   4. Doctrine — fail-open: a governor/listing failure must NEVER break
 *      navigation (falls through to the original front-tab JXA).
 */
const cp = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

// lane-governor captures _LOG at MODULE LOAD, so the path must exist before
// anything requires it. One fixed path per test file, cleaned per test.
const auditLog = path.join(os.tmpdir(), `yoy-tab-governor-pin-${process.pid}.log`);
process.env.YOY_TAB_GOVERNOR_LOG = auditLog;

const fakeTable = [];
let lastScripts = [];
const origExec = cp.execFile;

beforeEach(() => {
  fakeTable.length = 0;
  lastScripts = [];
  delete process.env.YOY_DISABLE_LANE_GOVERNOR;
  try {
    fs.unlinkSync(auditLog);
  } catch (_) {
    /* nothing to clean */
  }
  cp.execFile = (bin, args, opts, cb) => {
    const script = String(args[3] || args[1] || "");
    lastScripts.push(script);
    for (const f of fakeTable) {
      if (f.match.test(script)) {
        if (f.err) return process.nextTick(() => cb(new Error(f.err), ""));
        return process.nextTick(() => cb(null, f.out));
      }
    }
    return process.nextTick(() => cb(new Error("no-fake"), ""));
  };
});

afterEach(() => {
  cp.execFile = origExec;
  delete process.env.YOY_DISABLE_LANE_GOVERNOR;
  try {
    fs.unlinkSync(auditLog);
  } catch (_) {
    /* best-effort */
  }
});

function runningSafari() {
  fakeTable.push({ match: /to version/, out: "17.6" });
}

// Each JXA script shape gets ONE unambiguous marker so the fakes never
// shadow each other (all three contain Application('Safari')).
const LISTING = /tabs\.push\(/; // listTabs enumeration
const REUSE = /currentTab=t/; // governor-driven tab reuse
const FRONT = /var w=app\.windows\(\)\[0\]/; // original front-tab navigate

function auditLines() {
  try {
    return fs.readFileSync(auditLog, "utf8").split("\n").filter(Boolean);
  } catch (_) {
    return [];
  }
}

// fresh module per test — safari-actions caches the probe result briefly
function freshSafari() {
  for (const p of [require.resolve("../../tools/safari-actions")]) delete require.cache[p];
  return require("../../tools/safari-actions");
}

describe("Safari lane-governor (Gap-3) — listing", () => {
  test("listTabs enumerates windows+tabs with safari-w{N}-t{M} ids", async () => {
    runningSafari();
    fakeTable.push({
      match: LISTING,
      out: JSON.stringify({
        ok: true,
        tabs: [
          {
            id: "safari-w0-t0",
            url: "https://a.example/1",
            title: "A1",
            type: "page",
            browser: "safari",
            tabIndex: 0,
            winIdx: 0,
          },
          {
            id: "safari-w0-t1",
            url: "https://a.example/2",
            title: "A2",
            type: "page",
            browser: "safari",
            tabIndex: 1,
            winIdx: 0,
          },
        ],
      }),
    });

    const safari = freshSafari();
    const r = await safari.listTabs();
    expect(r.ok).toBe(true);
    expect(r.tabs).toHaveLength(2);
    expect(r.tabs.map((t) => t.id)).toEqual(["safari-w0-t0", "safari-w0-t1"]);
    for (const t of r.tabs) {
      expect(t.id).toMatch(/^safari-w\d+-t\d+$/);
      expect(t.browser).toBe("safari");
    }
  });

  test("listTabs never auto-launches: not running -> explicit code", async () => {
    fakeTable.push({ match: /to version/, err: "execution error: Application isn’t running. (-600)" });
    const safari = freshSafari();
    const r = await safari.listTabs();
    expect(r.ok).toBe(false);
    expect(r.code).toBe("safari-not-running");
  });
});

describe("Safari lane-governor (Gap-3) — navigate arbitration", () => {
  test("same-origin tab already open -> governor reuse drives THAT tab, not the front tab", async () => {
    runningSafari();
    fakeTable.push({
      match: LISTING,
      out: JSON.stringify({
        ok: true,
        tabs: [
          {
            id: "safari-w0-t0",
            url: "https://other.example/x",
            title: "Other",
            type: "page",
            browser: "safari",
            tabIndex: 0,
            winIdx: 0,
          },
          {
            id: "safari-w0-t1",
            url: "https://example.com/old",
            title: "Example",
            type: "page",
            browser: "safari",
            tabIndex: 1,
            winIdx: 0,
          },
        ],
      }),
    });
    fakeTable.push({
      match: REUSE,
      out: JSON.stringify({ ok: true, url: "https://example.com/new", via: "governor-reuse", tabId: "safari-w0-t1" }),
    });

    const safari = freshSafari();
    const r = await safari.navigate("https://example.com/new");

    expect(r.ok).toBe(true);
    expect(r.via).toBe("governor-reuse");

    const reuseScript = lastScripts.find((s) => REUSE.test(s));
    expect(reuseScript).toBeTruthy();
    // window 0, tab 1 is the tab the governor picked — NOT windows()[0] front tab
    expect(reuseScript).toContain("wins[0]");
    expect(reuseScript).toContain("ts[1]");

    const lines = auditLines();
    expect(lines.some((l) => l.includes("[lane-reused]") && l.includes('"lane":"safari"'))).toBe(true);
  });

  test("no same-origin tab -> front-tab navigate still happens and is audited as created", async () => {
    runningSafari();
    fakeTable.push({ match: LISTING, out: JSON.stringify({ ok: true, tabs: [] }) });
    fakeTable.push({
      match: FRONT,
      out: JSON.stringify({ ok: true, url: "https://brand-new.example/" }),
    });

    const safari = freshSafari();
    const r = await safari.navigate("https://brand-new.example/");

    expect(r.ok).toBe(true);
    expect(lastScripts.some((s) => FRONT.test(s))).toBe(true);

    const lines = auditLines();
    expect(lines.some((l) => l.includes("[lane-created]") && l.includes('"lane":"safari"'))).toBe(true);
  });

  test("FAIL-OPEN: listing blows up -> navigation still succeeds on the front tab", async () => {
    runningSafari();
    // no fake for LISTING -> execFile errors "no-fake" -> governor path degrades
    fakeTable.push({
      match: FRONT,
      out: JSON.stringify({ ok: true, url: "https://still-works.example/" }),
    });

    const safari = freshSafari();
    const r = await safari.navigate("https://still-works.example/");

    expect(r.ok).toBe(true);
    expect(r.url).toBe("https://still-works.example/");
  });

  test("kill switch: YOY_DISABLE_LANE_GOVERNOR=1 -> plain front-tab navigate, no audit lines", async () => {
    process.env.YOY_DISABLE_LANE_GOVERNOR = "1";
    runningSafari();
    fakeTable.push({ match: LISTING, out: JSON.stringify({ ok: true, tabs: [] }) });
    fakeTable.push({
      match: FRONT,
      out: JSON.stringify({ ok: true, url: "https://kill-switch.example/" }),
    });

    const safari = freshSafari();
    const r = await safari.navigate("https://kill-switch.example/");

    expect(r.ok).toBe(true);
    expect(auditLines()).toHaveLength(0);
  });
});
