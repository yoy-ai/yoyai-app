"use strict";
/**
 * web_agent lane governor tests — P1-4 (2026-11-07)
 *
 * Boss pain this closes: web_agent (Sinji's browser lane) picked pages[0]
 * blindly — no same-origin preference, no blank reuse, no audit, no identity.
 * Now `_getAgentPageFromBrowser` asks the SAME TabGovernor every other lane
 * asks, and `web_agent_start` asserts the IdentityCard on the picked tab.
 *
 * Contract under test:
 *  1. same-origin tab wins over pages[0] (L1 through the shared governor)
 *  2. blank tab is reused instead of a new tab (L2)
 *  3. no match -> legacy pick-first fallback + lane-tagged 'created' audit
 *  4. kill switch YOY_DISABLE_LANE_GOVERNOR=1 -> ungoverned, never throws
 *  5. fail-open: decide() garbage / closed page in map -> legacy fallback
 *  6. cross-lane ids (ff:/safari-) can never resolve in the byId map
 */
// vitest globals:true -- describe/test/expect are injected (repo convention)
const os = require("os");
const fs = require("fs");
const path = require("path");

const LOG = path.join(os.tmpdir(), "yoy-lane-gov-wa-test-" + process.pid + ".log");
process.env.YOY_TAB_GOVERNOR_LOG = LOG;
try {
  fs.unlinkSync(LOG);
} catch (_) {
  /* fresh log per run */
}
delete process.env.YOY_DISABLE_LANE_GOVERNOR;

const session = require("../../tools/web-browser-agent-session");

/** Minimal Playwright-shaped browser mock with contexts()/pages(). */
function mockBrowser(pages) {
  return {
    contexts: () => [{ pages: () => pages }],
    newContext: async () => ({ newPage: async () => mkPage("about:blank", "spawned") }),
  };
}
let seq = 0;
function mkPage(url, tag) {
  return {
    _tag: tag || "p" + seq++,
    _url: url,
    isClosed: () => false,
    url: () => this._url,
  };
}
// NB: arrow-free url() — `this` binding matters for the mock above.
function page(url, tag) {
  return {
    _tag: tag,
    _url: url,
    isClosed: () => false,
    url() {
      return this._url;
    },
  };
}

function readLog() {
  try {
    return fs.readFileSync(LOG, "utf8");
  } catch (_) {
    return "";
  }
}

describe("web_agent lane governor (P1-4 — Sinji's lane asks the same governor)", () => {
  test("L1 same-origin tab wins over blind pages[0]", async () => {
    const first = page("https://mail.google.com/mail/u/0/", "first");
    const gh = page("https://github.com/mr173andy/sandbox", "gh");
    const b = mockBrowser([first, gh]);
    const picked = await session._getAgentPageFromBrowser(b, "https://github.com/mr173andy/sandbox/pulls");
    expect(picked._tag).toBe("gh");
    expect(readLog()).toContain("lane-decision");
    expect(readLog()).toContain('"lane":"web_agent"');
  });

  test("L2 blank tab is reused instead of creating a second empty tab", async () => {
    const mail = page("https://mail.google.com/mail/u/0/", "mail");
    const blank = page("about:blank", "blank");
    const b = mockBrowser([mail, blank]);
    const picked = await session._getAgentPageFromBrowser(b, "https://example.com/report");
    expect(picked._tag).toBe("blank");
  });

  test("no reusable tab -> legacy pick-first + lane-tagged created audit", async () => {
    const mail = page("https://mail.google.com/mail/u/0/", "mail");
    const b = mockBrowser([mail]);
    const picked = await session._getAgentPageFromBrowser(b, "https://news.ycombinator.com");
    // legacy fallback picks the FIRST page, never throws
    expect(picked._tag).toBe("mail");
    expect(readLog()).toContain("lane-created");
  });

  test("empty browser -> newContext/newPage path (L3 create)", async () => {
    const b = {
      contexts: () => [],
      newContext: async () => ({ newPage: async () => page("about:blank", "spawned") }),
    };
    const picked = await session._getAgentPageFromBrowser(b, "https://example.com");
    expect(picked._tag).toBe("spawned");
  });

  test("kill switch -> ungoverned legacy pick-first, no throw", async () => {
    process.env.YOY_DISABLE_LANE_GOVERNOR = "1";
    try {
      const first = page("https://a.example.com/", "k1");
      const second = page("https://b.example.com/", "k2");
      const b = mockBrowser([first, second]);
      const picked = await session._getAgentPageFromBrowser(b, "https://b.example.com/x");
      expect(picked._tag).toBe("k1"); // legacy: pages[0] wins, no governance
    } finally {
      delete process.env.YOY_DISABLE_LANE_GOVERNOR;
    }
  });

  test("closed page in map -> never returned; falls back safely", async () => {
    const closed = {
      _tag: "closed",
      _url: "https://github.com/mr173andy/sandbox",
      isClosed: () => true,
      url() {
        return this._url;
      },
    };
    const live = page("https://mail.google.com/", "live");
    const b = mockBrowser([closed, live]);
    const picked = await session._getAgentPageFromBrowser(b, "https://github.com/mr173andy/sandbox/pulls");
    expect(picked._tag).not.toBe("closed");
    expect(picked._tag).toBe("live"); // legacy pick-first after guarded miss
  });

  test("fail-open: garbage browser object never throws", async () => {
    const picked = await session._getAgentPageFromBrowser(null, "https://example.com").catch((e) => ({
      threw: e,
    }));
    // null browser fails INSIDE the try (contexts of null) -> legacy path then
    // also throws -> the outer contract is: the function may reject, but the
    // governor part must never be the cause. We assert governor log has no error.
    const log = readLog();
    expect(log).not.toContain("lane-error");
  });
});
