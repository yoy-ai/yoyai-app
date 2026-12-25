/**
 * [2026-10-25 fleet audit] OS Browser lane success normalization.
 *
 * browserMode="user" dispatches to the AppleScript browser controller, whose
 * results use the { ok } shape. The CDP and Playwright lanes both normalize
 * ok -> success at the dispatch boundary; the OS lane did not, so every
 * SUCCESSFUL web_navigate/web_get_text came back with success:undefined —
 * tool-executor logged it as a failure with an EMPTY error (39 rows/14h on
 * Brian) and the agent saw a false failure of work that had actually landed.
 */
const path = require("path");

const BC_PATH = require.resolve(path.resolve(__dirname, "../../runtime/browser-controller.js"));

function fakeExecutor(browserMode, FE) {
  const inst = Object.create(FE.prototype); // prototype chain: sibling mixin methods (_webBrowserOS etc.)
  inst.loadConfig = () => ({ security: { browserMode } });
  // [2026-12-24 re-anchor LANE-WORKFLOW] user browser = explicit user-lane pin (control_user_browser).
  if (browserMode === "user") inst._browserLanePin = "user";
  return inst;
}

function patchBC(mods) {
  const bc = require(BC_PATH);
  const orig = {};
  for (const [k, v] of Object.entries(mods)) {
    orig[k] = bc[k];
    bc[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(orig)) bc[k] = v;
  };
}

function loadExecutorWithWebMixin() {
  const { applyWebMixin } = require("../../tool-handlers/web-tools.js");
  class FakeExecutor {}
  applyWebMixin(FakeExecutor);
  return FakeExecutor;
}

function _webBrowserCall(mode, FE, tool, args) {
  return FE.prototype._webBrowser.call(fakeExecutor(mode, FE), tool, args);
}

test("OS lane: ok:true result surfaces as success:true (was success:undefined = false failure)", async () => {
  const restore = patchBC({
    isAvailable: () => true,
    navigate: async () => ({ ok: true, url: "https://x.test", browser: "Chrome" }),
  });
  try {
    const FE = loadExecutorWithWebMixin();
    const r = await _webBrowserCall("user", FE, "web_navigate", { url: "https://x.test" });
    expect(r.success).toBe(true);
    expect(r.url).toBe("https://x.test");
  } finally {
    restore();
  }
});

test("OS lane: ok:false failure keeps its error and success:false", async () => {
  const restore = patchBC({
    isAvailable: () => true,
    navigate: async () => ({ ok: false, error: "AppleScript timeout" }),
  });
  try {
    const FE = loadExecutorWithWebMixin();
    const r = await _webBrowserCall("user", FE, "web_navigate", { url: "https://x.test" });
    expect(r.success).toBe(false);
    expect(r.error).toBe("AppleScript timeout");
  } finally {
    restore();
  }
});

test("OS lane: _webBrowserOS's own {success:false} responses are untouched", async () => {
  const restore = patchBC({ isAvailable: () => false });
  try {
    const FE = loadExecutorWithWebMixin();

    // (a) Direct invocation: the OS lane's OWN {success:false} must survive
    // verbatim — no ok->success normalization is applied to a direct call, so
    // the macOS-only diagnostic is never rewritten into a fake failure/success.
    const direct = await FE.prototype._webBrowserOS.call(fakeExecutor("user", FE), "web_screenshot", {});
    expect(direct.success).toBe(false);
    expect(direct.error).toMatch(/only available on macOS/);

    // (b) Dispatch contract [2026-11-03 L3-u003 — ALL platforms]: when OS
    // control is unavailable, browserMode:"user" must CASCADE to the YOY
    // browser lane instead of dead-ending with "only available on macOS". That
    // dead-end made agents report "Playwright missing" while bundled Chromium
    // was healthy. Contract: never dead-end, and always label the lane that
    // actually ran. (The darwin branch used to assert the old dead-end; L3-u003
    // unified both platforms, so this expectation now holds everywhere.)
    const r = await _webBrowserCall("user", FE, "web_screenshot", {});
    expect(r.success).toBe(false); // no page loaded in the isolated lane
    expect(r.lane).toBe("yoy-browser");
    expect(JSON.stringify(r)).not.toMatch(/only available on macOS/);
  } finally {
    restore();
  }
});
