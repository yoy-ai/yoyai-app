/**
 * [P3-7 2026-10-27] browserMode="user" ("Your Browser") must not strand the
 * web_* family.
 *
 * Before this fix `_webBrowser` sent EVERY web tool to the OS/AppleScript lane,
 * which implements only navigate/get_text/screenshot/click/type. The other 22
 * declared tools answered `Tool 'x' not yet supported in OS Browser mode.` in
 * ~3ms, while the tool prompt advertises web_agent_start as the primary lane.
 * Fleet evidence: Eric 2026-10-26 14:25:37Z + 14:33:53Z (Google app-password
 * login) — two white turns, zero progress, 3ms "failures".
 *
 * Contract locked here:
 *   1. the five OS-capable actions still go to the real browser (no regression),
 *   2. every other web tool falls through to the YOY-browser lane that already
 *      implements it, and the result SAYS which lane ran (never pretend it drove
 *      the user's real browser),
 *   3. no tool in the routed set can come back with the dead-end message.
 */
const fs = require("fs");
const path = require("path");

const BC_PATH = require.resolve(path.resolve(__dirname, "../../runtime/browser-controller.js"));
const WB_PATH = require.resolve(path.resolve(__dirname, "../../tools/web-browser.js"));
const EXECUTOR_SRC = path.resolve(__dirname, "../../tool-executor.js");

// [re-anchor 2026-12-24] +web_select: dropdown primitive implemented in _webBrowserOS
const OS_TOOLS = ["web_navigate", "web_get_text", "web_screenshot", "web_click", "web_type", "web_select"];

function loadExecutorWithWebMixin() {
  const { applyWebMixin } = require("../../tool-handlers/web-tools.js");
  class FakeExecutor {}
  applyWebMixin(FakeExecutor);
  return FakeExecutor;
}

function makeInstance(FE, config) {
  const inst = Object.create(FE.prototype);
  inst.loadConfig = () => config;
  // [2026-12-24 re-anchor LANE-WORKFLOW] browserMode:"user" is now an ALLOWANCE: the OS
  // lane is entered only when the turn is pinned user (control_user_browser). These
  // cases exercise the user-lane routing, so pin it like the meta-tool would.
  if (config && config.security && config.security.browserMode === "user") inst._browserLanePin = "user";
  return inst;
}

function patchModule(modPath, mods) {
  const mod = require(modPath);
  const orig = {};
  for (const [k, v] of Object.entries(mods)) {
    orig[k] = mod[k];
    mod[k] = v;
  }
  return () => {
    for (const [k, v] of Object.entries(orig)) mod[k] = v;
  };
}

/** Counts which lane served each call. */
function harness({ osResult, yoyResult } = {}) {
  const calls = { os: [], yoy: [] };
  const restoreBC = patchModule(BC_PATH, {
    isAvailable: () => true,
    navigate: async (url) => {
      calls.os.push("web_navigate");
      return osResult || { ok: true, url, browser: "Chrome" };
    },
    getText: async () => {
      calls.os.push("web_get_text");
      return { ok: true, text: "hello" };
    },
    screenshot: async () => {
      calls.os.push("web_screenshot");
      return { ok: true, path: "/tmp/shot.png" };
    },
    click: async (sel) => {
      calls.os.push("web_click");
      return { ok: true, selector: sel };
    },
    typeText: async (sel, text) => {
      calls.os.push("web_type");
      return { ok: true, selector: sel, text };
    },
    selectOption: async (sel, opts) => {
      calls.os.push("web_select");
      return { ok: true, selector: sel, ...(opts || {}) };
    },
  });
  const restoreWB = patchModule(WB_PATH, {
    setBrowserAgentCallbacks: () => {},
    runTool: async (toolName, args) => {
      calls.yoy.push({ toolName, args });
      return yoyResult || { ok: true, tool: toolName, echo: args };
    },
  });
  return {
    calls,
    restore: () => {
      restoreBC();
      restoreWB();
    },
  };
}

function userConfig() {
  return { security: { browserMode: "user", browserControl: true } };
}

/** Every web tool that tool-executor routes into _webBrowser (source of truth). */
function routedWebTools() {
  const src = fs.readFileSync(EXECUTOR_SRC, "utf8");
  const names = new Set();
  const re = /^\s*case "(web_[a-z_]+)":/gm;
  let m;
  while ((m = re.exec(src))) names.add(m[1]);
  // web_search / web_fetch are not browser tools — they have their own cases.
  names.delete("web_search");
  names.delete("web_fetch");
  return [...names].sort();
}

test("P3-7: the routed set is the full 33-tool family (guard against silent shrinkage)", () => {
  const tools = routedWebTools();
  // [BU-gap U2 re-anchor 2026-11-29] 27 → 28: web_agent_downloads added
  // (G11 browser-use downloads() mirror, observation-only ledger).
  // [re-anchor 2026-12-18] 28 → 29: web_agent_extract added (cell-loop one-call extraction).
  // [re-anchor 2026-12-19] 29 -> 30: web_agent_batch added (cell-loop Phase 2).
  // [re-anchor 2026-12-24] 30 -> 31: web_select added (dropdown primitive, Your Browser (OS) lane).
  // [re-anchor 2026-12-24] 31 -> 32: web_upload added (file-input attach, no OS dialog).
  // [re-anchor 2026-12-24] 32 -> 33: web_drag_drop added (trusted drag & drop, viewport CSS px).
  expect(tools.length).toBe(33);
  for (const t of OS_TOOLS) expect(tools).toContain(t);
  expect(tools).toContain("web_agent_start");
});

test("P3-7: web_agent_start in Your-Browser mode no longer dead-ends (Eric 2026-10-26 case)", async () => {
  const h = harness();
  try {
    const FE = loadExecutorWithWebMixin();
    const r = await FE.prototype._webBrowser.call(makeInstance(FE, userConfig()), "web_agent_start", {
      headless: false,
      url: "https://accounts.google.com/signin",
    });
    expect(r.success).toBe(true);
    expect(r.error).toBeUndefined();
    expect(JSON.stringify(r)).not.toMatch(/not yet supported in OS Browser mode/);
    // It really reached the YOY-browser lane (the lane that implements it)…
    expect(h.calls.yoy).toHaveLength(1);
    expect(h.calls.yoy[0].toolName).toBe("web_agent_start");
    expect(h.calls.yoy[0].args.url).toBe("https://accounts.google.com/signin");
    // …and the AppleScript lane never ran.
    expect(h.calls.os).toHaveLength(0);
    // Honest labelling: the agent must not think it drove the user's real browser.
    expect(r.lane).toBe("yoy-browser");
    expect(r.note).toMatch(/Ran in YOY Browser \(isolated\)/);
    expect(r.note).toMatch(/Your Browser mode supports: /);
  } finally {
    h.restore();
  }
});

test("P3-7: every routed web tool reaches a lane that implements it in Your-Browser mode", async () => {
  const h = harness();
  try {
    const FE = loadExecutorWithWebMixin();
    const inst = makeInstance(FE, userConfig());
    const tools = routedWebTools();
    for (const tool of tools) {
      const before = { os: h.calls.os.length, yoy: h.calls.yoy.length };
      const r = await FE.prototype._webBrowser.call(inst, tool, {
        url: "https://example.test",
        selector: "#x",
        text: "t",
      });
      expect(r).toBeTruthy();
      // No dead-end text in either wording (old contract or the new defensive one).
      expect(JSON.stringify(r)).not.toMatch(/not yet supported in OS Browser mode/);
      expect(JSON.stringify(r)).not.toMatch(/has no "Your Browser" \(OS\) implementation/);
      const served = OS_TOOLS.includes(tool)
        ? h.calls.os.length - before.os === 1 && h.calls.yoy.length === before.yoy
        : h.calls.yoy.length - before.yoy === 1;
      expect({ tool, served }).toEqual({ tool, served: true });
      expect(r.success).toBe(true);
    }
  } finally {
    h.restore();
  }
});

test("P3-7: the five OS-capable actions still drive the real browser (no regression)", async () => {
  const h = harness();
  try {
    const FE = loadExecutorWithWebMixin();
    const inst = makeInstance(FE, userConfig());
    const results = {};
    for (const tool of OS_TOOLS) {
      results[tool] = await FE.prototype._webBrowser.call(inst, tool, {
        url: "https://x.test",
        selector: "#a",
        text: "hi",
      });
    }
    expect(h.calls.os.sort()).toEqual([...OS_TOOLS].sort());
    expect(h.calls.yoy).toHaveLength(0);
    for (const tool of OS_TOOLS) {
      expect(results[tool].success).toBe(true);
      expect(results[tool].lane).toBeUndefined(); // no misleading lane note
      expect(results[tool].note).toBeUndefined();
    }
  } finally {
    h.restore();
  }
});

test("P3-7: a failing YOY-browser fallback keeps success:false + real error, still labels the lane", async () => {
  const h = harness({ yoyResult: { ok: false, error: "playwright chromium not installed" } });
  try {
    const FE = loadExecutorWithWebMixin();
    const r = await FE.prototype._webBrowser.call(makeInstance(FE, userConfig()), "web_agent_scroll", {
      direction: "down",
    });
    expect(r.success).toBe(false);
    expect(r.error).toBe("playwright chromium not installed");
    expect(r.lane).toBe("yoy-browser");
  } finally {
    h.restore();
  }
});

test("P3-7: isolated / auto modes are untouched (no lane note, pre-existing routing)", async () => {
  const h = harness();
  try {
    const FE = loadExecutorWithWebMixin();
    const isolated = await FE.prototype._webBrowser.call(
      makeInstance(FE, { security: { browserMode: "isolated" } }),
      "web_agent_start",
      { url: "https://example.test" },
    );
    expect(isolated.success).toBe(true);
    expect(isolated.lane).toBeUndefined();
    expect(h.calls.yoy).toHaveLength(1);
    expect(h.calls.os).toHaveLength(0);
  } finally {
    h.restore();
  }
});

test("P3-7: direct OS-lane call for an unsupported tool gives an actionable message, not a dead end", async () => {
  const h = harness();
  try {
    const FE = loadExecutorWithWebMixin();
    const inst = makeInstance(FE, userConfig());
    const r = await FE.prototype._webBrowserOS.call(inst, "web_agent_start", { url: "https://x.test" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/no "Your Browser" \(OS\) implementation/);
    expect(r.error).toMatch(/Supported in Your Browser mode: web_navigate/);
    expect(r.error).toMatch(/web_agent_\* session tools/);
  } finally {
    h.restore();
  }
});
