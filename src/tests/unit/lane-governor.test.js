"use strict";
/**
 * LaneGovernor tests — G3 coverage seam (P0-3, 2026-11-07)
 *
 * Boss pain this closes: Safari / Firefox / Playwright / OS lanes opened and
 * reused tabs with ZERO audit and ZERO identity awareness, so nothing could
 * answer "which browser / which tab / which login", and the "keeps opening new
 * tabs, doesn't know what it's doing" spiral had no data trail.
 *
 * Contract under test:
 *  1. every lane gets L1 same-origin reuse through the SAME governor
 *  2. the decision names the owning browser and strips the lane prefix
 *  3. blank placeholder -> reuse-blank (never a second empty tab)
 *  4. no match -> 'new' (lane may create, and the reason is explicit)
 *  5. kill switch disables governance without throwing
 *  6. fail-open: garbage input never throws, never blocks navigation
 *  7. every decision lands in the shared audit log, tagged with the lane
 */
// vitest globals:true -- describe/test/expect are injected (repo convention)
const os = require("os");
const fs = require("fs");
const path = require("path");

const LOG = path.join(os.tmpdir(), "yoy-lane-gov-test-" + process.pid + ".log");
process.env.YOY_TAB_GOVERNOR_LOG = LOG;
try {
  fs.unlinkSync(LOG);
} catch (_) {
  /* fresh log per run */
}
delete process.env.YOY_DISABLE_LANE_GOVERNOR;

const lg = require("../../tools/lane-governor");

const SAFARI_MAIL = {
  id: "safari-w0-t1",
  url: "https://mail.google.com/mail/u/0/",
  title: "Inbox",
  browser: "safari",
};
const SAFARI_BLANK = { id: "safari-w0-t2", url: "about:blank", title: "Blank", browser: "safari" };
const FF_GH = {
  id: "ff:4242",
  url: "https://github.com/mr173andy/sandbox",
  title: "sandbox",
  browser: "firefox",
};

function readLog() {
  try {
    return fs.readFileSync(LOG, "utf8");
  } catch (_) {
    return "";
  }
}

describe("LaneGovernor (P0-3 — every lane asks the same governor)", () => {
  test("L1 same-origin hit in the FIREFOX lane -> firefox decision with raw id", () => {
    const d = lg.decide({
      lane: "applescript",
      wantUrl: "https://github.com/mr173andy/sandbox/pulls",
      tabs: [FF_GH],
      why: "navigate",
    });
    expect(d.governed).toBe(true);
    expect(d.action).toBe("reuse-tab");
    expect(d.browser).toBe("firefox");
    expect(d.tabId).toBe("ff:4242");
    expect(d.rawId).toBe("4242");
    expect(d.reason).toMatch(/^L1-/);
  });

  test("L1 same-origin hit in the SAFARI lane -> safari decision, id unchanged", () => {
    const d = lg.decide({
      lane: "applescript",
      wantUrl: "https://mail.google.com/mail/u/1/",
      tabs: [SAFARI_MAIL],
      why: "navigate",
    });
    expect(d.action).toBe("reuse-tab");
    expect(d.browser).toBe("safari");
    expect(d.tabId).toBe("safari-w0-t1");
    expect(d.rawId).toBe("safari-w0-t1");
  });

  test("L2 blank placeholder is reused instead of a second empty tab", () => {
    const d = lg.decide({
      lane: "playwright",
      wantUrl: "https://example.com/report",
      tabs: [SAFARI_MAIL, SAFARI_BLANK],
      why: "new page",
    });
    expect(d.action).toBe("reuse-blank");
    expect(d.tabId).toBe("safari-w0-t2");
  });

  test("no match -> 'new', with an explicit reason", () => {
    const d = lg.decide({
      lane: "web_agent",
      wantUrl: "https://news.ycombinator.com",
      tabs: [SAFARI_MAIL, FF_GH],
      why: "user asked",
    });
    expect(d.governed).toBe(true);
    expect(d.action).toBe("new");
    expect(d.reused).toBe(false);
    expect(d.reason).toBe("L3-no-reusable-tab");
  });

  test("excluded tab is never reused (caller explicitly wants ANOTHER tab)", () => {
    const d = lg.decide({
      lane: "applescript",
      wantUrl: "https://mail.google.com/mail/u/0/",
      tabs: [SAFARI_MAIL],
      excludeId: "safari-w0-t1",
      why: "second view",
    });
    expect(d.action).not.toBe("reuse-tab");
  });

  test("kill switch -> governance off, lane behaves exactly as before, no throw", () => {
    process.env.YOY_DISABLE_LANE_GOVERNOR = "1";
    const d = lg.decide({
      lane: "applescript",
      wantUrl: "https://mail.google.com/",
      tabs: [SAFARI_MAIL],
      why: "navigate",
    });
    expect(d.governed).toBe(false);
    expect(d.action).toBe("new");
    expect(d.reason).toBe("kill-switch");
    delete process.env.YOY_DISABLE_LANE_GOVERNOR;
  });

  test("fail-open: garbage input never throws, never blocks navigation", () => {
    for (const bad of [undefined, null, {}, { tabs: "nope" }, { tabs: [null, 3, {}] }]) {
      const d = lg.decide(bad);
      expect(d.action).toBe("new");
      expect(typeof d.governed).toBe("boolean");
    }
  });

  test("audit trail is written and tagged with the lane", () => {
    lg.decide({ lane: "playwright", wantUrl: "https://audit-probe.test/x", tabs: [], why: "probe" });
    lg.auditCreate({ lane: "playwright", wantUrl: "https://audit-probe.test/x", why: "probe" });
    const log = readLog();
    expect(log).toMatch(/\[lane-decision\].*"lane":"playwright"/);
    expect(log).toMatch(/\[lane-created\].*"why":"probe"/);
  });

  test("normalize drops id-less entries and keeps browser attribution", () => {
    const out = lg.normalize([{ id: "ff:1", url: "https://a.test" }, null, { url: "https://b.test" }]);
    expect(out.length).toBe(1);
    expect(out[0].id).toBe("ff:1");
    expect(out[0].browser).toBe("firefox");
  });
});
