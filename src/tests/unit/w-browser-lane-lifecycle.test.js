"use strict";
/**
 * w-browser-lane-lifecycle — [2026-12-24 LANE-WORKFLOW, Boss directive]
 *
 * One workflow for every web tool:
 *   • default lane = YOY backend (Playwright) — research / reading / internal work
 *   • the user's real browser is entered ONLY by calling control_user_browser in
 *     this turn (pin = "user"); the pin dies with the turn
 *   • tools that drive the user's browser (safari_control / firefox_control /
 *     browser_trusted_input / browser_render_control / browser_bridge /
 *     web_attach_live / web_open_logged_in) refuse while the turn is pinned to
 *     the backend lane instead of silently reaching the user's Chrome/Safari
 *   • open_url is a READ tool: default open_browser=false; it only shows a page
 *     in the desktop browser inside the user lane (and never headless)
 *   • no guidance string tells the agent to `open -a Safari` any more
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const { ToolExecutor } = require("../../tool-executor");

describe("1. the lane pin lives for ONE turn", () => {
  it("setAbortSignal (run start) clears a pin left by the previous turn", () => {
    const ex = new ToolExecutor();
    ex.setBrowserLanePin("user");
    expect(ex._browserLanePin).toBe("user");
    ex.setAbortSignal(new AbortController().signal, {});
    expect(ex._browserLanePin).toBeNull();
  });

  it("source: the reset sits in setAbortSignal (written once per run start)", () => {
    const src = read("src/tool-handlers/executor-execute-family.js");
    const i = src.indexOf("setAbortSignal(signal, owner = null) {");
    expect(i).toBeGreaterThan(0);
    expect(src.slice(i, i + 700)).toMatch(/this\._browserLanePin = null/);
  });
});

describe("2. user-lane governance family refuses under the backend pin", () => {
  it("safari_control → lane-mismatch while pinned yoy", async () => {
    const ex = new ToolExecutor();
    ex.setBrowserLanePin("yoy");
    const r = await ex._browserGovernance("safari_control", { action: "get_state" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("lane-mismatch");
    expect(r.error).toMatch(/control_user_browser/);
  });

  it("browser_trusted_input / browser_render_control / browser_bridge / firefox_control too", async () => {
    const ex = new ToolExecutor();
    ex.setBrowserLanePin("yoy");
    for (const t of ["firefox_control", "browser_trusted_input", "browser_render_control", "browser_bridge"]) {
      const r = await ex._browserGovernance(t, {});
      expect(r.code).toBe("lane-mismatch");
    }
  });

  it("unpinned (fresh turn) is NOT lane-blocked", async () => {
    const safari = require("../../tools/safari-actions");
    const orig = safari.getState;
    safari.getState = async () => ({ ok: true, url: "https://x.test", title: "X" });
    try {
      const ex = new ToolExecutor();
      const r = await ex._browserGovernance("safari_control", { action: "get_state" });
      expect(r.ok).toBe(true);
    } finally {
      safari.getState = orig;
    }
  });
});

describe("3. user-session tools (web_attach_live / web_open_logged_in) refuse under the backend pin", () => {
  it("web_attach_live → lane-mismatch while pinned yoy", async () => {
    const ex = new ToolExecutor();
    ex.setBrowserLanePin("yoy");
    const r = await ex._webBrowser("web_attach_live", { port: 9222 });
    expect(r.success).toBe(false);
    expect(r.code).toBe("lane-mismatch");
    expect(r.error).toMatch(/control_user_browser/);
  });
});

describe("4. open_url only opens a desktop browser inside the user lane", () => {
  it("executor default is silent and the desktop open needs the user-lane pin", () => {
    const src = read("src/tool-handlers/file-ops-url-media.js");
    expect(src).toMatch(/prototype\._openUrl = async function \(url, openBrowser = false\)/);
    const guardLine = src.split("\n").find((l) => l.includes("openBrowser !== false &&"));
    expect(guardLine).toBeTruthy();
    expect(guardLine).toMatch(/this\._browserLanePin === "user"/);
    expect(guardLine).toMatch(/isHeadless\(\)/);
  });

  it("behaviour: open_url with openBrowser=true does NOT shell out to `open` without the user lane", async () => {
    const fs = require("fs");
    const cp = require("child_process");
    const origExecFile = cp.execFile;
    const calls = [];
    cp.execFile = (cmd, args, ...rest) => {
      if (cmd === "open") calls.push(args);
      return origExecFile.call(cp, cmd, args, ...rest);
    };
    try {
      const { applyUrlMediaMixin } = require("../../tool-handlers/file-ops-url-media.js");
      class FE {}
      applyUrlMediaMixin(FE);
      const ex = Object.create(FE.prototype);
      ex.loadConfig = () => ({ security: { browserMode: "user" } });
      global.fetch = async () => ({ ok: true, headers: { get: () => "text/plain" }, text: async () => "hi" });
      // backend / unpinned turn
      const r = await ex._openUrl("https://example.com/page", true);
      expect(r.success).toBe(true);
      expect(calls.length).toBe(0);
    } finally {
      cp.execFile = origExecFile;
    }
  });
});

describe("5. no guidance string tells the agent to launch Safari", () => {
  it("safari-window-guide.js and browser-governance-tools.js carry no `open -a Safari` remedy", () => {
    for (const rel of ["src/tools/safari-window-guide.js", "src/tool-handlers/browser-governance-tools.js"]) {
      const code = read(rel)
        .split("\n")
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)) // ignore comments (history notes)
        .join("\n");
      expect(code).not.toMatch(/open -a Safari/);
    }
  });
});
