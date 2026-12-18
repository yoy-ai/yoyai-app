"use strict";
/**
 * TabGovernor tests (P0 2026-10-23)
 * Boss pain: agents open new tabs when an existing/blank tab would do.
 * Contract: arbitrate() L1→L2→L3; leases respected; creations audited;
 * registry sync prunes dead tabs; guardNewTab blocks factory when reusable.
 */
// vitest globals:true — describe/test/expect are injected (repo convention)
const os = require("os");
const fs = require("fs");

// isolate the audit log per run so append assertions are deterministic
process.env.YOY_TAB_GOVERNOR_LOG = `${os.tmpdir()}/yoy-tab-governor-test-${process.pid}.log`;
// force:true == "delete if present": a missing log is the normal first run, not an
// error to swallow. A real (EACCES/EBUSY) failure now surfaces instead of vanishing.
fs.rmSync(process.env.YOY_TAB_GOVERNOR_LOG, { force: true });

const governor = require("../../tools/tab-governor");

const TABS = [
  { id: "t1", url: "https://mail.google.com/mail/u/0/#inbox", type: "page" },
  { id: "t2", url: "https://github.com/mr173andy/sandbox", type: "page" },
  { id: "t3", url: "about:blank", type: "page" },
  { id: "t4", url: "chrome://newtab/", type: "page" },
  { id: "b1", url: "chrome-extension://abc/_generated_background_page.html", type: "background_page" },
];

describe("TabGovernor (P0 — tab discipline engine)", () => {
  test("L1: same-origin tab is reused, exact path beats origin-only", () => {
    const d = governor.arbitrate({ wantUrl: "https://github.com/mr173andy/sandbox/pulls", tabs: TABS });
    expect(d.action).toBe("reuse-tab");
    expect(d.tabId).toBe("t2");
    expect(d.exact).toBe(false); // path differs → origin match
    const e = governor.arbitrate({ wantUrl: "https://github.com/mr173andy/sandbox", tabs: TABS });
    expect(e.exact).toBe(true);
  });

  test("L2: blank placeholder reused instead of creating a 2nd blank", () => {
    const d = governor.arbitrate({ wantUrl: "https://news.ycombinator.com", tabs: TABS });
    // no HN origin among pages → blank t3 exists → reuse-blank
    expect(d.action).toBe("reuse-blank");
    expect(d.tabId).toBe("t3");
  });

  test("L3: creation allowed only when nothing reusable — reason returned", () => {
    const onlyBg = governor.arbitrate({ wantUrl: "https://example.com", tabs: [TABS[4]] });
    expect(onlyBg.action).toBe("new");
    expect(onlyBg.reason).toMatch(/^L3/);
  });

  test("lease: foreign session cannot reuse a leased tab", () => {
    governor.syncFromListing(TABS);
    expect(governor.lease("t2", "agentA").ok).toBe(true);
    const d = governor.arbitrate({ wantUrl: "https://github.com/other", tabs: TABS, session: "agentB" });
    expect(d.tabId).not.toBe("t2"); // leased to agentA → skipped
    const mine = governor.arbitrate({ wantUrl: "https://github.com/other", tabs: TABS, session: "agentA" });
    expect(mine.tabId).toBe("t2"); // owner may still reuse
    governor.release("t2", "agentA");
  });

  test("excludeId: current tab can be excluded when caller explicitly wants another", () => {
    const d = governor.arbitrate({ wantUrl: "https://mail.google.com/", tabs: TABS, excludeId: "t1" });
    expect(d.tabId).not.toBe("t1");
  });

  test("syncFromListing prunes closed tabs and preserves leases", () => {
    governor.syncFromListing(TABS);
    governor.lease("t1", "agentA");
    governor.syncFromListing(TABS.slice(1)); // t1 closed
    const st = governor.stats();
    expect(st.tracked).toBe(4); // t2 t3 t4 b1
    const gone = governor.lease("t1", "agentB");
    expect(gone.ok).toBe(false);
  });

  test("guardNewTab: factory NOT called when a blank tab is reusable; audit line written", async () => {
    let called = 0;
    const res = await governor.guardNewTab(
      { wantUrl: "https://fresh.example.com", why: "test-blank-exists", tabs: TABS },
      async () => {
        called++;
        return { targetId: "new1" };
      },
    );
    expect(called).toBe(0);
    expect(res.action).toBe("reuse-blank");
    const log = fs.readFileSync(process.env.YOY_TAB_GOVERNOR_LOG, "utf8");
    expect(log).toContain("creation-blocked");
    expect(log).toContain("test-blank-exists");
  });

  test("guardNewTab: factory called + audited when L3 is justified", async () => {
    let called = 0;
    const res = await governor.guardNewTab(
      { wantUrl: "https://only.example.com", why: "no-blank-no-origin", tabs: [TABS[4]] },
      async () => {
        called++;
        return { targetId: "new2" };
      },
    );
    expect(called).toBe(1);
    expect(res.action).toBe("new");
    const log = fs.readFileSync(process.env.YOY_TAB_GOVERNOR_LOG, "utf8");
    expect(log).toContain("no-blank-no-origin");
  });

  test("L0: identity-aware pick wins when wantAccount matches a login card", async () => {
    process.env.YOY_DATA_DIR = os.tmpdir() + "/tg-idcard-" + process.pid;
    const idc = require("../../tools/identity-card");
    idc.clearMemory();
    idc.recordCard("https://github.com/a", { loginOk: true, account: "alice", markers: ["m"] });
    const d = governor.arbitrate({ wantUrl: "https://github.com/anything", tabs: TABS, wantAccount: "alice" });
    expect(d.action).toBe("reuse-tab");
    expect(d.reason).toMatch(/^L0-identity identity:alice/);
    // no matching card → silent degrade to normal L1 (no throw, no L0)
    const d2 = governor.arbitrate({ wantUrl: "https://mail.google.com/x", tabs: TABS, wantAccount: "nobody" });
    expect(d2.reason).not.toMatch(/^L0/);
  });

  test("internal/blank regexes match the browser-use PR#29 placeholder family", () => {
    expect(governor._BLANK_RE.test("about:blank")).toBe(true);
    expect(governor._BLANK_RE.test("chrome://newtab")).toBe(true);
    expect(governor._BLANK_RE.test("chrome://new-tab-page/")).toBe(true);
    expect(governor._BLANK_RE.test("https://example.com")).toBe(false);
  });
});
