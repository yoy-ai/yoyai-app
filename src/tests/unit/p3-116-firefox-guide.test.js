/**
 * [P3-116 2026-10-30 fleet audit] The Firefox lane had no guide layer.
 *
 * `src/tools/firefox-remote.js` fails open on purpose ("we NEVER launch
 * Firefox"), so when the Remote Agent is absent every firefox_control action
 * returns the bare token `firefox-remote-not-running`. The Safari lane solved
 * exactly this in P3-12 (`SAFARI_GUIDE` → `message`); the Firefox branch was
 * never given one, so the token reached the model alone — 26 characters with no
 * next step, and a retry structurally cannot change the answer.
 *
 * Live fleet evidence (2 rows / 14h window, both macs-mac-mini / Fay):
 *   2026-10-30T05:56:30Z  firefox_control | list_tabs → firefox-remote-not-running
 *   2026-10-30T06:33:54Z  firefox_control | list_tabs → firefox-remote-not-running
 * — the identical call 37 minutes later, i.e. the first answer taught her
 * nothing. Same white-turn shape as P3-12's 4× safari_control rows.
 *
 * Pinned here:
 *  1. a bare code gains an instruction that names a next STEP (start Firefox on
 *     the agent port, or move to the Chrome lane) and says retrying cannot work
 *  2. `error` / `code` stay byte-identical — telemetry, repeat-guard and the
 *     failure-log row signatures must not drift (P3-12 contract)
 *  3. the analogous firefox-only codes are covered (no tab, bad url, sensing up
 *     but WS dead, navigate rejected) because they are the same dead end
 *  4. detail after the code (`firefox-list-failed: HTTP 500`) is quoted, never
 *     swallowed
 *  5. a SUCCESS result is byte-identical — no message key is invented
 *  6. an unknown error is NOT decorated (no blanket append), so this cannot
 *     mask a code we have not thought about
 */
const firefoxRemote = require("../../tools/firefox-remote");
const { ToolExecutor } = require("../../tool-executor");

const orig = {
  detect: firefoxRemote.detect,
  listTabs: firefoxRemote.listTabs,
  navigateTab: firefoxRemote.navigateTab,
  findSameOriginTab: firefoxRemote.findSameOriginTab,
  activateTab: firefoxRemote.activateTab,
};

afterEach(() => {
  Object.assign(firefoxRemote, orig);
});

function stubNotRunning() {
  firefoxRemote.listTabs = async () => ({ ok: false, error: "firefox-remote-not-running" });
  firefoxRemote.findSameOriginTab = async () => ({ ok: false, error: "firefox-remote-not-running" });
}

async function run(action, extra = {}) {
  const ex = new ToolExecutor();
  return ex._browserGovernance("firefox_control", { action, ...extra });
}

describe("P3-116 — firefox_control failures carry a next step, not just a code", () => {
  test("list_tabs with no Remote Agent: error byte-identical, message names the fix", async () => {
    stubNotRunning();
    const r = await run("list_tabs");
    expect(r.ok).toBe(false);
    expect(r.error).toBe("firefox-remote-not-running"); // contract: unchanged
    expect(typeof r.message).toBe("string");
    expect(r.message).toContain("cannot succeed"); // retrying is futile
    expect(r.message).toContain("--start-debugging-server 9223"); // concrete fix
    expect(r.message).toContain("Chrome lane"); // alternative route
  });

  test("get_state and navigate reach the same guidance (every exit is wrapped)", async () => {
    stubNotRunning();
    for (const action of ["get_state", "navigate"]) {
      const r = await run(action, action === "navigate" ? { url: "https://example.com" } : {});
      expect(r.error).toBe("firefox-remote-not-running");
      expect(r.message).toContain("--start-debugging-server 9223");
    }
  });

  test("running but empty: no-firefox-tab says to open a tab", async () => {
    firefoxRemote.findSameOriginTab = async () => ({ ok: false, error: "no-same-origin-tab" });
    firefoxRemote.listTabs = async () => ({ ok: true, tabs: [] });
    const r = await run("navigate", { url: "https://example.com" });
    expect(r.error).toBe("no-firefox-tab");
    expect(r.message).toMatch(/no page tab open/i);
    expect(r.message).toMatch(/open one/i);
  });

  test("bad-url and activate-without-tabId are explained, not bare", async () => {
    const bad = await run("navigate", { url: "example.com" });
    expect(bad.error).toBe("bad-url");
    expect(bad.message).toContain("absolute http(s) URL");

    firefoxRemote.activateTab = async () => ({ ok: true });
    const noId = await run("activate", {});
    expect(noId.error).toBe("activate requires tabId");
    expect(noId.message).toContain("list_tabs");
  });

  test("sensing up / WebSocket dead is separated from 'not running'", async () => {
    firefoxRemote.listTabs = async () => ({ ok: true, tabs: [{ id: "t1", url: "https://example.com" }] });
    firefoxRemote.findSameOriginTab = async () => ({ ok: false, error: "no-same-origin-tab" });
    firefoxRemote.navigateTab = async () => ({ ok: false, error: "ws-timeout" });
    const r = await run("navigate", { url: "https://example.com" });
    expect(r.ok).toBe(false);
    expect(r.error).toBe("ws-timeout");
    expect(r.message).toContain("list_tabs"); // sensing still works
    expect(r.message).not.toContain("--start-debugging-server"); // do NOT claim it's not running
  });

  test("detail after the code is quoted, never swallowed", async () => {
    firefoxRemote.listTabs = async () => ({ ok: false, error: "firefox-list-failed: HTTP 500" });
    const r = await run("list_tabs");
    expect(r.error).toBe("firefox-list-failed: HTTP 500");
    expect(r.message).toContain("HTTP 500");
    expect(r.message).toContain("Chrome lane");
  });

  test("a SUCCESS result is byte-identical — no message key is invented", async () => {
    firefoxRemote.listTabs = async () => ({ ok: true, tabs: [{ id: "t1", url: "https://a.example" }] });
    const r = await run("list_tabs");
    expect(r).toEqual({ ok: true, tabs: [{ id: "t1", url: "https://a.example" }], count: 1 });
    expect("message" in r).toBe(false);
  });

  test("unknown error is not decorated (no blanket append)", async () => {
    firefoxRemote.listTabs = async () => ({ ok: false, error: "some-brand-new-transport-error" });
    const r = await run("list_tabs");
    expect(r.error).toBe("some-brand-new-transport-error");
    expect("message" in r).toBe(false);
  });
});
