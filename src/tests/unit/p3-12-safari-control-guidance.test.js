/**
 * [P3-12 2026-10-27 fleet audit] safari_control returned a bare status code.
 *
 * Fleet (6h): 4× "safari_control | browser-not-running" on Brian —
 * `{ ok:false, code:"safari-not-running" }` with no next step, so the natural
 * model reaction is to call safari_control again. The code is the contract
 * (callers and tests key off it) — the fix only attaches the missing
 * instruction as `message`.
 */
const { ToolExecutor } = require("../../tool-executor.js");

describe("P3-12 safari_control guidance", () => {
  const safari = require("../../tools/safari-actions.js");
  let ex;
  const orig = {};
  beforeEach(() => {
    ex = new ToolExecutor();
    for (const k of ["navigate", "getState", "doJs", "activate"]) orig[k] = safari[k];
    safari.navigate = async () => ({ ok: false, code: "safari-not-running" });
    safari.getState = async () => ({ ok: false, code: "safari-not-running" });
  });
  afterEach(() => {
    for (const k of Object.keys(orig)) safari[k] = orig[k];
  });

  test("safari-not-running keeps the code and explains what to do", async () => {
    const r = await ex._browserGovernance("safari_control", { action: "navigate", url: "https://example.com" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("safari-not-running");
    expect(typeof r.message).toBe("string");
    expect(r.message).toMatch(/not running/i);
    // [2026-12-24 re-anchor] LANE-WORKFLOW: guidance points at the backend Playwright lane
    // (automate_browser) / control_user_browser — never "open -a Safari" (that launched Safari).
    expect(r.message).toMatch(/automate_browser/);
    expect(r.message).toMatch(/control_user_browser/);
    expect(r.message).not.toMatch(/open -a Safari/);
    expect(r.message).toMatch(/Repeating this call/i);
  });

  test("get_state gets the same guidance (not just navigate)", async () => {
    const r = await ex._browserGovernance("safari_control", { action: "get_state" });
    expect(r.code).toBe("safari-not-running");
    expect(r.message).toMatch(/automate_browser/);
    expect(r.message).not.toMatch(/open -a Safari/);
  });

  test("unknown action lists the valid ones", async () => {
    const r = await ex._browserGovernance("safari_control", { action: "click_button" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/unknown safari action/);
    expect(r.message).toMatch(/navigate|get_state|do_js|activate/);
  });

  test("successful results are returned untouched (no message injected)", async () => {
    safari.getState = async () => ({ ok: true, url: "https://x.test", title: "X" });
    const r = await ex._browserGovernance("safari_control", { action: "get_state" });
    expect(r).toEqual({ ok: true, url: "https://x.test", title: "X" });
    expect(r.message).toBeUndefined();
  });

  test("only known codes are annotated (no message invented for unknown ones)", async () => {
    safari.getState = async () => ({ ok: false, code: "something-new" });
    const r = await ex._browserGovernance("safari_control", { action: "get_state" });
    expect(r.message).toBeUndefined();
    expect(r.code).toBe("something-new");
  });

  // [2026-12-24 re-anchor] -600 now points at the backend lane / user lane, not "open -a Safari".
  test("osascript -600 is translated to the backend-lane guidance", async () => {
    safari.getState = async () => ({ ok: false, code: "jxa-failed", error: "Application isn't running. (-600)" });
    const r = await ex._browserGovernance("safari_control", { action: "get_state" });
    expect(r.code).toBe("jxa-failed");
    expect(r.message).toMatch(/automate_browser|control_user_browser|Automation permission/);
    expect(r.message).not.toMatch(/open -a Safari/);
  });
});
