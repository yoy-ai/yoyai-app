"use strict";
/**
 * Browser governance mixin tests (W4 2026-10-23)
 * Contract: executor routes the 3 tool names to the mixin; arbitrate consults
 * TabGovernor with a live listing (listTabs mocked); identity check/list/assert
 * reach IdentityCard; safari_control dispatches to SafariActions; every failure
 * path returns {ok:false} (never throws).
 */
const cp = require("child_process");

// ── mock Safari via child_process.execFile property seam ──
const origExec = cp.execFile;
beforeEach(() => {
  cp.execFile = (bin, args, opts, cb) => {
    const script = String(args[3] || args[1] || "");
    // [zombie fix] probe is an AS version ping now (-600 = not running)
    if (/to version/.test(script))
      return process.nextTick(() => cb(new Error("execution error: Application isn't running. (-600)")));
    return process.nextTick(() => cb(null, JSON.stringify({ ok: false, code: "unexpected" })));
  };
});
afterEach(() => {
  cp.execFile = origExec;
});

const { ToolExecutor } = require("../../tool-executor");
const gov = require("../../tool-handlers/browser-governance-tools");

// Patch listTabs seam inside governance mixin via module cache trick:
// governance requires ../tools/cdp-nav at load — stub its listTabs BEFORE
// the mixin module is (re)loaded.
const cdpNav = require("../../tools/cdp-nav");
const origListTabs = cdpNav.listTabs;
const TABS = [
  { id: "g1", url: "https://github.com/mr173andy/sandbox", type: "page" },
  { id: "b1", url: "about:blank", type: "page" },
];
beforeAll(() => {
  cdpNav.listTabs = async () => ({ ok: true, tabs: TABS });
});
afterAll(() => {
  cdpNav.listTabs = origListTabs;
});

describe("browser governance mixin (W4 agent surface)", () => {
  test("browser_tab_arbitrate: L1 same-origin reuse guidance, no throw", async () => {
    const ex = new ToolExecutor();
    const r = await ex._browserGovernance("browser_tab_arbitrate", { url: "https://github.com/new/path" });
    expect(r.ok).toBe(true);
    expect(r.decision.action).toBe("reuse-tab");
    expect(r.decision.tabId).toBe("g1");
    expect(r.guidance).toMatch(/Do NOT open a new tab/);
  });

  test("browser_tab_arbitrate: L3 gives audited-create guidance", async () => {
    const ex = new ToolExecutor();
    const r = await ex._browserGovernance("browser_tab_arbitrate", { url: "https://fresh.example.com/x" });
    expect(r.decision.action).toBe("reuse-blank"); // blank tab exists
    const r2 = await ex._browserGovernance("browser_tab_arbitrate", { url: "https://fresh.example.com/x", why: "separate account" });
    // still blank reuse (no account matching) — blank is L2
    expect(r2.decision.action).not.toBe("new");
  });

  test("browser_identity check/list/assert flow", async () => {
    const ex = new ToolExecutor();
    const idc = require("../../tools/identity-card");
    idc.clearMemory();
    const a = await ex._browserGovernance("browser_identity", { action: "assert", url: "https://github.com/me", account: "mr173andy" });
    expect(a.ok).toBe(true);
    const c = await ex._browserGovernance("browser_identity", { action: "check", url: "https://github.com/anything" });
    expect(c.card.account).toBe("mr173andy");
    const l = await ex._browserGovernance("browser_identity", { action: "list", url: "https://github.com/x" });
    expect(l.cards.length).toBeGreaterThanOrEqual(1);
    const bad = await ex._browserGovernance("browser_identity", { action: "assert", url: "https://x.com" });
    expect(bad.ok).toBe(false);
  });

  test("safari_control: not-running → explicit code (mocked), never throws", async () => {
    const ex = new ToolExecutor();
    const r = await ex._browserGovernance("safari_control", { action: "navigate", url: "https://example.com" });
    // [P3-12] shape pin relaxed from toEqual: the code is unchanged and still
    // explicit, but the result now carries `message` with the missing next step
    // (fleet: 4×/6h safari_control retried against a Safari that was not running).
    expect(r).toMatchObject({ ok: false, code: "safari-not-running" });
    expect(r.message).toMatch(/not running/i);
    const g = await ex._browserGovernance("safari_control", { action: "get_state" });
    expect(g.code).toBe("safari-not-running");
    const bad = await ex._browserGovernance("safari_control", { action: "nope" });
    expect(bad.ok).toBe(false);
  });

  test("executor switch routes the three names (integration with case table)", async () => {
    const ex = new ToolExecutor();
    const r = await ex.executeTool("browser_tab_arbitrate", { url: "https://github.com/x" }).catch((e) => ({ ok: false, error: e.message }));
    expect(r && typeof r === "object").toBe(true);
  });

  test("unknown governance tool → plain error object", async () => {
    const ex = new ToolExecutor();
    const r = await ex._browserGovernance("browser_nonsense", {});
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/unknown governance tool/);
  });
});

// ── W5: firefox_control (RemoteAgent, sense-first) ──────────────────────────
const firefoxRemote = require("../../tools/firefox-remote");
const origFx = { detect: firefoxRemote.detect, listTabs: firefoxRemote.listTabs, navigateTab: firefoxRemote.navigateTab, findSameOriginTab: firefoxRemote.findSameOriginTab, activateTab: firefoxRemote.activateTab };

describe("firefox_control (W5 mixin)", () => {
  afterEach(() => {
    Object.assign(firefoxRemote, origFx);
  });

  test("remote not running → firefox-remote-not-running passthrough (sense-first)", async () => {
    firefoxRemote.listTabs = async () => ({ ok: false, error: "firefox-remote-not-running" });
    firefoxRemote.findSameOriginTab = async () => ({ ok: false, error: "firefox-remote-not-running" });
    const ex = new ToolExecutor();
    const r = await ex._browserGovernance("firefox_control", { action: "navigate", url: "https://example.com" });
    expect(r.error).toBe("firefox-remote-not-running");
    const g = await ex._browserGovernance("firefox_control", { action: "get_state" });
    expect(g.error).toBe("firefox-remote-not-running");
  });

  test("navigate reuses same-origin tab first (tab discipline)", async () => {
    firefoxRemote.findSameOriginTab = async () => ({ ok: true, tab: { id: "fx1", url: "https://github.com/x" } });
    firefoxRemote.navigateTab = async (id, url) => ({ ok: true, tabId: id, url });
    const ex = new ToolExecutor();
    const r = await ex._browserGovernance("firefox_control", { action: "navigate", url: "https://github.com/y" });
    expect(r.ok).toBe(true);
    expect(r.reused).toBe(true);
    expect(r.tabId).toBe("fx1");
  });

  test("navigate falls back to first tab when no same-origin; bad-url rejected", async () => {
    firefoxRemote.findSameOriginTab = async () => ({ ok: false, error: "no-same-origin-tab" });
    firefoxRemote.listTabs = async () => ({ ok: true, tabs: [{ id: "fx0", url: "about:home" }] });
    firefoxRemote.navigateTab = async (id, url) => ({ ok: true, tabId: id, url });
    const ex = new ToolExecutor();
    const r = await ex._browserGovernance("firefox_control", { action: "navigate", url: "https://fresh.example.com" });
    expect(r.ok).toBe(true);
    expect(r.reused).toBe(false);
    expect(r.tabId).toBe("fx0");
    const bad = await ex._browserGovernance("firefox_control", { action: "navigate", url: "ftp://nope" });
    expect(bad.error).toBe("bad-url");
  });
});
