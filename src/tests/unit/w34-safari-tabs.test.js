import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const cascadeSrc = require("node:fs").readFileSync(
  require("node:path").resolve(__dirname, "../../tools/browser-cascade.js"),
  "utf8",
);
const watcherSrc = require("node:fs").readFileSync(
  require("node:path").resolve(__dirname, "../../tools/browser-tab-watcher.js"),
  "utf8",
);
const toolsSrc =
  require("node:fs").readFileSync(require("node:path").resolve(__dirname, "../../runtime/sdk/tool-defs.js"), "utf8") +
  // AME Cycle 15 (2026-10-18): defs split into 7 family packs — concat all
  ["core", "perception", "browser", "desktop", "documents", "knowledge", "platform"]
    .map((n) =>
      require("node:fs").readFileSync(
        require("node:path").resolve(__dirname, "../../runtime/sdk/tool-defs-" + n + ".js"),
        "utf8",
      ),
    )
    .join("");

describe("W34 Safari tab management (cascade)", () => {
  it("A1: listTabs + setActiveTab JXA cases exist in AppleScript adapter", () => {
    // Quote-agnostic: implementation uses double quotes (prettier), tests must not
    // pin on a single quote style — that produced false regressions on reformat.
    expect(cascadeSrc).toMatch(/case\s+["']listTabs["']/);
    expect(cascadeSrc).toMatch(/case\s+["']setActiveTab["']/);
    expect(cascadeSrc).toContain("SAFARI-TABS");
  });
  it("A2: navigate implements same-origin tab-reuse policy for Safari (W1 parity)", () => {
    expect(cascadeSrc).toContain("reuse-same-origin");
    expect(cascadeSrc).toContain("SAFARI-TAB-REUSE");
    // JXA reuse scan must check ALL tabs, not just the front document
    const m = cascadeSrc.match(/reuseJxa[\s\S]{0,1200}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("for (let i = 0; i < tabs.length; i++)");
  });
  it("A3: public API exposes listTabs/setActiveTab (interface parity with CDP)", () => {
    expect(cascadeSrc).toContain("async listTabs()");
    expect(cascadeSrc).toContain("async setActiveTab(index)");
  });
  it("A4: tab-reuse falls back to legacy front-document policy on JXA failure", () => {
    // fall-through comment preserved after the try/catch
    expect(cascadeSrc).toContain("fall through to legacy AppleScript policy");
  });
});

describe("W34 Safari unified sense (watcher)", () => {
  it("B1: SafariTabWatcher subclass exists and reuses diff engine", () => {
    expect(watcherSrc).toContain("class SafariTabWatcher extends BrowserTabWatcher");
    expect(watcherSrc).toContain("SAFARI-SENSE");
    // must override ONLY the fetch — diff logic (_tick) is inherited untouched
    const body = watcherSrc.slice(watcherSrc.indexOf("class SafariTabWatcher"));
    expect(body).not.toContain("_tick()");
  });
  it("B2: fetch is fail-open and never auto-launches Safari (zero Apple Events)", () => {
    const body = watcherSrc.slice(watcherSrc.indexOf("class SafariTabWatcher"));
    // [2026-11-09 STORM FIX] sensing must go through System Events (AX) only —
    // any Apple Event to Safari raises it to the front (the popup-storm root
    // cause). Pin: no Application('Safari') anywhere in the Safari fetch.
    expect(body).toContain("Application('System Events')");
    expect(body).not.toContain("Application('Safari')");
    expect(body).not.toContain("open location");
    expect(body).toContain("timeout: 4000");
  });
  it("B3: safariWatcher singleton exported", () => {
    expect(watcherSrc).toContain("const safariWatcher = new SafariTabWatcher()");
    expect(watcherSrc).toMatch(/module\.exports[\s\S]*safariWatcher/);
  });
  it("C1: SDK unified action starts BOTH watchers (chrome + safari)", () => {
    const m = toolsSrc.match(/W32: unified perception[\s\S]{0,900}/);
    expect(m).toBeTruthy();
    expect(m[0]).toContain("safariWatcher");
    expect(m[0]).toContain("if (!safariWatcher.isRunning()) safariWatcher.start()");
  });
});
